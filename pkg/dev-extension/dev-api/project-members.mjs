// Project membership resolver, RoleBinding/exec-pod sync, and revocation/downgrade loop
// (multi-user phase 6, P6.1; designs/multi-user/phase6-plan.md §2.1, §3 P6.1, N2.3, N2.7, N2.8, N2.9, N2.10, N3.2, N3.3).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `projectMembers` or `PROJECT_MEMBERS_`.
import {
  personIdCanonical, personIdNamespace, personIdOf, personIdValid, PERSON_ID_RECORD,
} from '../person-id.mjs';
import { personRecordParse } from './person-record.mjs';
import {
  personProjectBackingNamespace, personProjectBindingBody, personProjectIsExcludedNamespace, PERSON_PROJECT_ANNOTATION, PERSON_PROJECT_KIND, PERSON_PROJECT_CLUSTER,
} from './person-project.mjs';
import {
  personPodExecRole, personPodExecBinding, personPodNamespace, personPodRules, PERSON_POD_EXEC,
} from './person-pod.mjs';
import { PRIVATE_WORKSPACE_KIND, PRIVATE_WORKSPACE_HOOKS } from './private-workspaces.mjs';
import { workspaceClassHere } from './workspace-class.mjs';
import {
  collabExecCloseHome, collabExecEnsure, collabExecLike, collabExecRemove, collabExecWho, COLLAB_EXEC_KIND, COLLAB_EXEC_WHO,
} from './collab-exec.mjs';

export const PROJECT_MEMBERS_SYNC_EVERY_MS = 60_000;
export const PROJECT_MEMBERS_ENDED_FILE = 'ended-by-share.json';
export const PROJECT_MEMBERS_BELL_FILE = 'share-bell.json';

export const PROJECT_MEMBERS_ROLE_MAP = {
  'workbench-owner':        'owner',
  'workbench-collaborator': 'collaborator',
  'workbench-viewer':       'viewer',
  'project-member':         'stock-member',
  'project-owner':          'stock-owner',
  'read-only':              'stock-readonly',
};

export const PROJECT_MEMBERS_STOCK_ROLES = new Set(['stock-member', 'stock-owner', 'stock-readonly']);

function projectMembersIsStatus(err, code) {
  return Number(err?.status ?? err?.statusCode ?? err?.code) === code;
}

/** Workbench's own roles. Any other in a project was given there in Rancher, by hand, and is not ours to take. */
const PROJECT_MEMBERS_OURS = ['owner', 'collaborator', 'viewer'];

/** Classify a Rancher ProjectRoleTemplateBinding's `roleTemplateName`. */
export function projectMembersClassifyRole(roleTemplateName) {
  return PROJECT_MEMBERS_ROLE_MAP[String(roleTemplateName || '').trim()] || 'other';
}

/**
 * Resolve all non-owner PRTBs of one person's project.
 * - `workbench-collaborator` -> `'collaborator'`
 * - `workbench-viewer` -> `'viewer'`
 * - legacy stock roles (`project-member`, `project-owner`, `read-only`) -> recorded in `stockRoles`
 *   with effective Workbench `role: 'none'` (zero Workbench access, S13, surfaced for N2.10).
 */
export function projectMembersResolveBindings({
  ownerUserId, prtbs = [], projectId = '', backingNamespace = '', ownerState = 'active',
}) {
  const ownerId = String(ownerUserId || '').trim();
  const owner = ownerId ? personIdCanonical(ownerId) : '';
  const byUser = new Map();
  let shared = false;

  for (const prtb of prtbs || []) {
    if (!prtb || prtb?.metadata?.deletionTimestamp) {
      continue;
    }
    const uid = String(prtb.userName || '').trim();
    const roleTemplateName = String(prtb.roleTemplateName || '').trim();

    const kind = projectMembersClassifyRole(roleTemplateName);

    // Also one that names no user yet: a group, or somebody Rancher makes the user of when they first come.
    shared ||= uid !== ownerId && (kind === 'collaborator' || kind === 'viewer');
    if (!uid || !roleTemplateName) {
      continue;
    }

    // Exclude the project owner's own owner bindings from the members list (N2.10).
    if (uid === ownerId && (kind === 'owner' || kind === 'stock-owner')) {
      continue;
    }
    if (!byUser.has(uid)) {
      byUser.set(uid, {
        userId:     uid,
        owner:      personIdValid(uid) ? personIdCanonical(uid) : '',
        role:       'none',
        stockRoles: [],
        bindings:   [],
      });
    }
    const entry = byUser.get(uid);

    entry.bindings.push({
      name:             String(prtb.metadata?.name || ''),
      namespace:        String(prtb.metadata?.namespace || ''),
      roleTemplateName,
      kind,
    });
    if (kind === 'collaborator') {
      entry.role = 'collaborator';
    } else if (kind === 'viewer' && entry.role !== 'collaborator') {
      entry.role = 'viewer';
    } else if (PROJECT_MEMBERS_STOCK_ROLES.has(kind)) {
      entry.stockRoles.push({
        kind,
        roleTemplateName,
        bindingName: String(prtb.metadata?.name || ''),
        namespace:   String(prtb.metadata?.namespace || ''),
      });
    }
  }
  const members = [...byUser.values()].sort((a, b) => a.userId.localeCompare(b.userId));
  const collaborators = members.filter((m) => m.role === 'collaborator').map((m) => m.userId);
  const viewers = members.filter((m) => m.role === 'viewer').map((m) => m.userId);
  const stockMembers = members.filter((m) => m.stockRoles.length > 0);

  return {
    ownerUserId:      ownerId,
    owner,
    ownerState:       String(ownerState || 'active'),
    projectId:        String(projectId || ''),
    backingNamespace: String(backingNamespace || projectId || ''),
    members,
    collaborators,
    viewers,
    stockMembers,
    shared,
  };
}

/**
 * The roles in one person's project that must go because the access to Workbench of `removed` (user ids) was: each of
 * theirs, and in the project of an owner among them each collaborator's, who is a viewer from then on (design 8.4) by
 * `instead`, made first. Rancher itself asks these roles, for a command in a pod too, whatever Workbench says of them.
 * `lost` is whose access it is, `own` the owner's own role.
 */
export function projectMembersRolesOver({
  ownerUserId, projectId, backingNamespace, prtbs, removed,
}) {
  const ours = prtbs.map((b) => ({ ...b, kind: projectMembersClassifyRole(b.roleTemplateName) })).filter((b) => b.userName && !b.metadata.deletionTimestamp && PROJECT_MEMBERS_OURS.includes(b.kind));
  const viewers = ours.filter((b) => b.kind === 'viewer').map((b) => b.userName);

  return ours.filter((b) => removed.has(b.userName) || (b.kind === 'collaborator' && removed.has(ownerUserId))).map(({ userName, kind, metadata: { name } }) => ({
    at:      `/apis/management.cattle.io/v3/namespaces/${ backingNamespace }/projectroletemplatebindings`,
    name,
    kind,
    projectId,
    ownerUserId,
    userId:  userName,
    own:     userName === ownerUserId,
    lost:    removed.has(userName) ? userName : ownerUserId,
    instead: removed.has(userName) || viewers.includes(userName) ? null : personProjectBindingBody({
      projectId, prtbNamespace: backingNamespace, userId: userName, roleTemplateName: 'workbench-viewer',
    }),
  }));
}

/** Take one of them away: whether it was still there. */
export async function projectMembersRoleTake(k8s, { at, name, instead }) {
  if (instead) {
    await k8s(at, { method: 'POST', body: JSON.stringify(instead) }).catch((e) => (projectMembersIsStatus(e, 409) ? null : Promise.reject(e)));
  }

  return k8s(`${ at }/${ name }`, { method: 'DELETE' }).then(() => true, (e) => (projectMembersIsStatus(e, 404) ? false : Promise.reject(e)));
}

/**
 * The same for whoever lost their access before a removal took their roles in other people's projects (0.3.1073 and
 * earlier). Only by a record that was read and says so, read once more before each: somebody given access again
 * meanwhile, and shared with again, keeps that. The count is said before the first write, one at a time, and the first
 * refusal ends it until the next look, which comes to that one last (`kept.refused`).
 */
export async function projectMembersRolesTake({
  k8s, memberships, kept, log,
}) {
  const plan = projectMembersKnown(memberships) ? [...memberships.byOwner.values()].flatMap((entry) => entry.over) : [];

  if (!plan.length) {
    return;
  }
  const last = ({ projectId, name }) => Number(kept.refused.has(`${ projectId } ${ name }`));

  log(`${ plan.length } role(s) to take away in people's projects: ${ plan.filter((r) => !r.instead).length } of somebody without access to Workbench, ${ plan.filter((r) => r.instead).length } of who works for an owner without it, a viewer from now on`);
  for (const role of plan.sort((a, b) => last(a) - last(b))) {
    const what = `${ role.userId }'s role ${ role.kind } in project ${ role.projectId }`;

    try {
      if (personRecordParse(await k8s(`/api/v1/namespaces/${ personIdNamespace(role.lost) }/configmaps/${ PERSON_ID_RECORD }`))?.state !== 'removed') {
        log(`${ what } stays: ${ role.lost } is no longer recorded as removed`);
        continue;
      }
      await projectMembersRoleTake(k8s, role);
      kept.refused.delete(`${ role.projectId } ${ role.name }`);
      log(`${ what } is ${ role.instead ? 'a viewer\'s' : 'gone' } now`);
    } catch (e) {
      kept.refused.add(`${ role.projectId } ${ role.name }`);
      log(`${ what } could not be taken away, and the rest waits for the next look: ${ e?.message || e }`);

      return;
    }
  }
}

/**
 * Every binding to a project of `clusterName`, by the project it names: Rancher takes one made by hand in another
 * project's namespace too, where the S28 policy cannot tell whose project it is for (V70).
 */
async function projectMembersBindings(k8s, clusterName) {
  const byProject = new Map();
  let next = '';

  do {
    const page = await k8s(`/apis/management.cattle.io/v3/projectroletemplatebindings?limit=500${ next && `&continue=${ encodeURIComponent(next) }` }`);

    for (const prtb of page?.items || []) {
      const [cluster, projectId] = String(prtb?.projectName || '').split(':');

      if (cluster === clusterName) {
        byProject.set(projectId, byProject.get(projectId) || []).get(projectId).push(prtb);
      }
    }
    next = String(page?.metadata?.continue || '');
  } while (next);

  return byProject;
}

/**
 * Load the bindings of every person's project.
 * Returns `{ byOwner, byOwnerUserId, loadedAt, complete, failed }`. `records` has those whose access to Workbench was
 * removed too: an owner's `ownerState` comes from theirs, a member who has none is no member by Workbench's roles, and
 * `over` is what is left of those to take away (projectMembersRolesOver).
 *
 * A read that fails is not a membership: taken as no bindings, one timeout ended every collaborator's conversations in
 * that owner's workspaces and told them they had been removed. So `previous` (the last load) stands when one fails, with
 * `complete` false and what could not be read in `failed`.
 */
export async function projectMembersLoadAll({
  k8s, records = [], clusterName = PERSON_PROJECT_CLUSTER, previous = null,
}) {
  const kept = (failed) => ({
    byOwner:       new Map(previous?.byOwner || []),
    byOwnerUserId: new Map(previous?.byOwnerUserId || []),
    loadedAt:      String(previous?.loadedAt || ''),
    complete:      false,
    failed,
  });

  if (!Array.isArray(records)) {
    return kept(['records']);
  }
  const projectsPath = `/apis/management.cattle.io/v3/namespaces/${ clusterName }/projects?labelSelector=${ encodeURIComponent(`dev.rancher.io/kind=${ PERSON_PROJECT_KIND }`) }`;
  const [list, bindings] = await Promise.all([k8s(projectsPath), projectMembersBindings(k8s, clusterName)].map((read) => read.catch(() => null)));

  if (!list || !bindings) {
    return kept([...(list ? [] : ['projects']), ...(bindings ? [] : ['bindings'])]);
  }
  const recordByUser = new Map(records.map((r) => [String(r?.userId || ''), r]));
  const removed = new Set(records.filter((r) => r.state === 'removed').map((r) => r.userId));
  const byOwner = new Map();
  const byOwnerUserId = new Map();

  for (const project of list.items || []) {
    if (project?.metadata?.deletionTimestamp) {
      continue;
    }
    const ownerUserId = String(project?.metadata?.labels?.['dev.rancher.io/user'] || '').trim();

    if (!ownerUserId || !personIdValid(ownerUserId)) {
      continue;
    }
    const projectId = String(project?.metadata?.name || '').trim();
    const backingNamespace = personProjectBackingNamespace(project);

    if (!backingNamespace) {
      continue;
    }
    const rec = recordByUser.get(ownerUserId);
    // From another project's namespace only Rancher's own roles, to be shown: a Workbench role there gives no access,
    // since whoever may write in that project could give themselves one.
    const prtbs = (bindings.get(projectId) || []).filter((b) => b.metadata?.namespace === backingNamespace || PROJECT_MEMBERS_STOCK_ROLES.has(projectMembersClassifyRole(b.roleTemplateName)));
    const over = projectMembersRolesOver({ ownerUserId, projectId, backingNamespace, prtbs, removed });
    const resolved = projectMembersResolveBindings({
      ownerUserId,
      prtbs:            prtbs.filter((b) => !over.some((r) => r.lost === b.userName && r.name === b.metadata.name)),
      projectId,
      backingNamespace,
      ownerState:       rec?.state || 'active',
    });

    // The owner's own is given back before their record says so (accessPeopleGrantUser), and a removal has taken it.
    resolved.over = over.filter((r) => !r.own);
    if (resolved.owner) {
      byOwner.set(resolved.owner, resolved);
    }
    byOwnerUserId.set(ownerUserId, resolved);
  }

  return {
    byOwner, byOwnerUserId, loadedAt: new Date().toISOString(), complete: true, failed: [],
  };
}

/** A caller's Rancher user id: of the original agent's pod, whose place names nobody, its person's (caller-class.mjs). */
export function projectMembersCallerId(caller) {
  return String(caller?.userId || caller?.username || personIdOf(caller?.person) || '').trim();
}

/**
 * Resolve `caller`'s effective role on `workspace`:
 * `'owner' | 'collaborator' | 'viewer' | 'admin' | 'none'`.
 * - Private workspaces (`dev.rancher.io/kind=private-workspace` or `hooks`) return `'owner'` only for owner, else `'none'` (N3.2).
 * - Legacy stock roles grant zero Workbench access (`'none'`, S13).
 * - When `ownerState === 'removed'`, active collaborators downgrade to `'viewer'` (design.md §8.4).
 */
export function projectMembersCallerRole({
  caller, workspace, memberships, ownerState = '', isPrivate = false,
}) {
  const wsLabels = workspace?.labels || workspace?.metadata?.labels || {};
  const wsName = String(workspace?.name || workspace?.metadata?.name || '').trim();
  const priv = Boolean(
    isPrivate ||
    workspace?.private === true ||
    wsLabels[PRIVATE_WORKSPACE_KIND.key] === PRIVATE_WORKSPACE_KIND.value ||
    wsName === PRIVATE_WORKSPACE_HOOKS ||
    wsName.endsWith(`/${ PRIVATE_WORKSPACE_HOOKS }`),
  );
  const wsOwner = String(workspace?.owner || wsLabels['dev.rancher.io/owner'] || '').trim();
  const callerNames = new Set([
    ...(Array.isArray(caller?.names) ? caller.names : []),
    caller?.owner,
    caller?.username && personIdValid(caller.username) ? personIdCanonical(caller.username) : '',
  ].map((s) => String(s || '').trim()).filter(Boolean));
  const callerUid = projectMembersCallerId(caller);

  if (wsOwner && (callerNames.has(wsOwner) || (callerUid && callerUid === wsOwner))) {
    return 'owner';
  }
  if (priv) {
    return 'none';
  }
  const entry = (wsOwner && (memberships?.byOwner?.get(wsOwner) || memberships?.byOwnerUserId?.get(wsOwner))) || null;

  if (entry && callerUid) {
    const member = (entry.members || []).find((m) => m.userId === callerUid || (m.owner && callerNames.has(m.owner)));

    if (member) {
      const effectiveOwnerState = String(ownerState || entry.ownerState || 'active');

      if (member.role === 'collaborator') {
        return effectiveOwnerState === 'removed' ? 'viewer' : 'collaborator';
      }
      if (member.role === 'viewer') {
        return 'viewer';
      }
    }
  }
  if (caller?.admin === true) {
    return 'admin';
  }

  return 'none';
}

/** Whether who shares with whom was read this time: what stands from an earlier read takes nothing from anybody. */
function projectMembersKnown(memberships) {
  return !memberships.failed?.length;
}

function projectMembersOwnerOf(inst) {
  return String(inst?.metadata.labels?.['dev.rancher.io/owner'] || '').trim();
}

/**
 * Which of the workspaces called `names` `person` may not work in though they are there: another's, who does not have
 * them as a collaborator. Never one that is going, one of an owner who is no Rancher user by name, or any while the
 * members could not be read, since none of those says that anything was taken away.
 */
export function projectMembersLost({
  person, names, memberships, instances = [],
}) {
  const asked = new Set(names);

  return instances.filter((inst) => {
    const owner = projectMembersOwnerOf(inst);

    return asked.has(inst.metadata.name) && inst.metadata.labels?.['dev.rancher.io/workspace'] && !inst.metadata.deletionTimestamp && personIdOf(owner) && projectMembersKnown(memberships) &&
      !['owner', 'collaborator'].includes(projectMembersCallerRole({ caller: { ...person, username: person.userId }, workspace: inst, memberships }));
  }).map((inst) => inst.metadata.name);
}

/**
 * Whether an AppInstance is a shareable workspace owned by `ownerCanonical`: a workspace on this cluster
 * (workspace-class.mjs), not private, not being deleted, and not in a namespace kept out of projects.
 */
function projectMembersIsSharedWorkspace(inst, ownerCanonical) {
  const name = String(inst?.metadata?.name || '').trim();

  if (!workspaceClassHere(inst) || name === PRIVATE_WORKSPACE_HOOKS || inst.metadata.deletionTimestamp) {
    return false;
  }
  const labels = inst.metadata.labels;

  if (labels[PRIVATE_WORKSPACE_KIND.key] === PRIVATE_WORKSPACE_KIND.value || personProjectIsExcludedNamespace(inst.spec.namespace)) {
    return false;
  }

  return String(labels['dev.rancher.io/owner'] || '').trim() === ownerCanonical;
}

/**
 * The workspace a namespace is one of, `{ inst, owner, tool }`, `tool` '' for its own; null for any other. By its labels
 * and its name together: `dev-a-e2e` is a tool's of the workspace `a`, and may be the workspace `a-e2e`'s, somebody else's.
 */
function projectMembersWorkspaceOf({ metadata: { name, labels = {} } }, workspaces) {
  const of = labels['dev.rancher.io/tool-of'];
  const tool = of ? String(labels['dev.rancher.io/tool']) : '';
  const inst = workspaces.get(of || labels['dev.rancher.io/workspace']);
  const owner = projectMembersOwnerOf(inst);

  return owner && name === `dev-${ inst.metadata.name }${ tool && `-${ tool }` }` ? { inst, owner, tool } : null;
}

/** What the project a namespace names is: 'ours' (Workbench's), 'chosen' by somebody, 'gone', or 'unread'. */
async function projectMembersProjectIs(k8s, annotation) {
  const [cluster, name = cluster] = annotation.split(':');

  return k8s(`/apis/management.cattle.io/v3/namespaces/${ encodeURIComponent(cluster) }/projects/${ encodeURIComponent(name) }`).then(
    (p) => (p.metadata.deletionTimestamp ? 'gone' : p.metadata.labels?.['dev.rancher.io/kind'] === PERSON_PROJECT_KIND ? 'ours' : 'chosen'),
    (e) => (projectMembersIsStatus(e, 404) ? 'gone' : 'unread'),
  );
}

/**
 * Put workspaces' namespaces, and their tools', into their owner's Rancher project: only there does Rancher give the
 * owner, and whoever they share with, their rights. Outside it they can't open, pause or share their workspace (V74).
 *
 * Only for an owner who needs it: who is no administrator (`isAdmin`, null while that can't be told), or who shares. A
 * project somebody chose for a namespace stays, which is said once (`kept.left`). `makeProject` gives an owner without
 * one theirs, only when every project was read (`complete`), since one that was not looks the same.
 *
 * The count is said before the first write. One at a time, and the first refusal ends it until the next look, which
 * comes to that one last (`kept.refused`).
 */
export async function projectMembersPlace({
  k8s, memberships, instances = [], namespaces = [], records = [], isAdmin, makeProject, kept, log,
}) {
  const workspaces = new Map(instances.map((inst) => [inst.metadata.name, inst]));
  const owners = new Map();
  const plan = new Map();

  // The owner's project, '' for one still to be made, null for an owner who needs none.
  const projectOf = async(owner) => {
    const entry = memberships.byOwner.get(owner);
    const record = memberships.complete ? (records || []).find((r) => r.state !== 'removed' && personIdCanonical(r.userId) === owner) : null;

    if ((!entry && !record) || (!entry?.shared && await isAdmin(entry?.ownerUserId || record.userId) !== false)) {
      return null;
    }

    // One that could not be finished as it was made is there too, so that is gone on with.
    return entry && !kept.refused.has(owner) ? `${ PERSON_PROJECT_CLUSTER }:${ entry.projectId }` : '';
  };

  for (const namespace of namespaces) {
    const { name, annotations = {}, deletionTimestamp } = namespace.metadata;
    const now = annotations[PERSON_PROJECT_ANNOTATION] || '';

    if (deletionTimestamp) {
      continue;
    }
    // A person's own tool, put in their project by an earlier release, where whoever they share with could reach it (S16).
    if (personProjectIsExcludedNamespace(name)) {
      if (now && await projectMembersProjectIs(k8s, now) === 'ours') {
        plan.set(name, { to: null });
      }
      continue;
    }
    const { inst, owner } = projectMembersWorkspaceOf(namespace, workspaces) || {};

    if (!owner || !projectMembersIsSharedWorkspace(inst, owner)) {
      continue;
    }
    if (!owners.has(owner)) {
      owners.set(owner, await projectOf(owner));
    }
    const to = owners.get(owner);

    if (to === null || (now && now === to)) {
      continue;
    }
    const is = now ? await projectMembersProjectIs(k8s, now) : 'gone';

    if (is === 'gone' || is === 'ours') {
      plan.set(name, { to, owner });
    } else if (is === 'chosen' && !kept.left.has(`${ name } ${ now }`)) {
      kept.left.add(`${ name } ${ now }`);
      log(`${ name } is left in ${ now }, the Rancher project somebody chose for it`);
    }
  }
  if (!plan.size) {
    return;
  }
  const places = [...plan.values()].map(({ to, owner }) => (to === null ? 'out of any project' : to ? `into ${ to }` : `into a new project for ${ owner }`));

  log(`${ plan.size } namespace(s) to move: ${ [...new Set(places)].map((place) => `${ places.filter((p) => p === place).length } ${ place }`).join(', ') }`);
  const last = ([name, { owner }]) => Number(kept.refused.has(name) || kept.refused.has(owner));

  for (const [name, { owner, to }] of [...plan].sort((a, b) => last(a) - last(b))) {
    let trying = owner;

    try {
      if (to === '' && !owners.get(owner)) {
        owners.set(owner, `${ PERSON_PROJECT_CLUSTER }:${ await makeProject(records.find((r) => personIdCanonical(r.userId) === owner)) }`);
      }
      const project = to === null ? null : owners.get(owner);

      trying = name;
      // Rancher copies the annotation to a label of the same name, and leaves that behind when the annotation goes.
      await k8s(`/api/v1/namespaces/${ name }`, {
        method: 'PATCH', body: JSON.stringify({ metadata: { annotations: { [PERSON_PROJECT_ANNOTATION]: project }, ...(project ? {} : { labels: { [PERSON_PROJECT_ANNOTATION]: null } }) } }),
      });
      kept.refused.delete(owner);
      kept.refused.delete(name);
      log(`${ name } is ${ project ? `in ${ project }` : 'in no Rancher project' } now`);
    } catch (e) {
      kept.refused.add(trying);
      log(`${ name } could not be moved, and the rest waits for the next look: ${ e?.message || e }`);

      return;
    }
  }
}

const PROJECT_MEMBERS_RBAC = '/apis/rbac.authorization.k8s.io/v1';

/**
 * Let the agents that run commands in a workspace into its namespaces, and nobody else's: its owner's, which without it
 * can't run one command there (V78), into the workspace's own and those of the tools commands are run in (`execTools`, by
 * kind), and each collaborator's into the workspace's own. In a project or not, and whoever the owner is, except the
 * person with the original agent, whose pod needs no leave. On a shared workspace's namespace it says whose commands run in
 * which pod (collabExecWho), by which the apiserver keeps a collaborator's out of the owner's (V98).
 *
 * Who was let in before stays while who the workspace is shared with can't be read, and nothing changes without the
 * records. As with projectMembersPlace, the count is said before the first write, one at a time, and the first refusal
 * ends it until the next look, which comes to that one last. Whoever is to go goes first.
 */
export async function projectMembersExecPlace({
  k8s, memberships, instances = [], namespaces = [], records, execTools = {}, kept, log,
}) {
  if (!records?.length) {
    return;
  }
  const workspaces = new Map(instances.map((inst) => [inst.metadata.name, inst]));
  const agents = new Map(records.filter((r) => r.state !== 'removed' && personPodNamespace(r)).flatMap((r) => [[r.owner, r.userId], [personIdCanonical(r.userId), r.userId]]));
  const plan = [];
  let held;

  try {
    held = (await k8s(`${ PROJECT_MEMBERS_RBAC }/rolebindings?labelSelector=${ encodeURIComponent('app.kubernetes.io/managed-by=dev-api') }`)).items
      .filter((rb) => rb.metadata.name.startsWith(`${ PERSON_POD_EXEC }-`) && !rb.metadata.deletionTimestamp);
  } catch (e) {
    log(`whose agents may run commands could not be read: ${ e?.message || e }`);

    return;
  }
  for (const namespace of namespaces) {
    const { inst, owner, tool } = projectMembersWorkspaceOf(namespace, workspaces) || {};

    if (!owner || (tool && !Object.hasOwn(execTools, tool)) || namespace.metadata.deletionTimestamp || inst.metadata.deletionTimestamp || !workspaceClassHere(inst)) {
      continue;
    }
    const ns = namespace.metadata.name;
    const at = `${ PROJECT_MEMBERS_RBAC }/namespaces/${ ns }`;
    const entry = memberships.byOwner.get(owner);
    const shared = entry && entry.ownerState !== 'removed' && !tool && projectMembersIsSharedWorkspace(inst, owner);
    const theirs = shared ? entry.collaborators : [];
    const wanted = new Map([agents.get(owner), ...theirs].map((uid) => personPodExecBinding(ns, uid)).filter(Boolean).map((rb) => [rb.metadata.name, rb]));
    const right = new Set();
    const said = namespace.metadata.annotations?.[COLLAB_EXEC_WHO] || '';
    // Once shared it always says whose it is: another owner of it would be refused by the name of the one before.
    const who = !tool && projectMembersKnown(memberships) && (said || theirs.length) ? collabExecWho(personIdOf(owner), theirs) : said;

    if (who !== said) {
      plan.push({
        ns, name: 'the list of whose commands run where', url: `/api/v1/namespaces/${ ns }`, method: 'PATCH', body: { metadata: { annotations: { [COLLAB_EXEC_WHO]: who } } },
      });
    }
    for (const { metadata: { name }, roleRef, subjects } of held.filter((rb) => rb.metadata.namespace === ns)) {
      const want = wanted.get(name);

      if (want && roleRef?.kind === 'Role' && roleRef.name === PERSON_POD_EXEC && subjects?.length === 1 && ['kind', 'name', 'namespace'].every((k) => subjects[0][k] === want.subjects[0][k])) {
        right.add(name);
      } else if (want || projectMembersKnown(memberships)) {
        plan.push({ out: true, ns, name, url: `${ at }/rolebindings/${ name }`, method: 'DELETE' });
      }
    }
    if (!wanted.size) {
      continue;
    }
    const role = personPodExecRole(ns);
    const live = await k8s(`${ at }/roles/${ PERSON_POD_EXEC }`).catch((e) => (projectMembersIsStatus(e, 404) ? null : e));

    if (live instanceof Error) {
      log(`${ ns }'s Role ${ PERSON_POD_EXEC } could not be read: ${ live.message }`);
      continue;
    }
    if (!live) {
      plan.push({ ns, name: PERSON_POD_EXEC, url: `${ at }/roles`, method: 'POST', body: role });
    } else if (personPodRules(live.rules) !== personPodRules(role.rules)) {
      plan.push({ ns, name: PERSON_POD_EXEC, url: `${ at }/roles/${ PERSON_POD_EXEC }`, method: 'PUT', body: { ...role, metadata: { ...role.metadata, resourceVersion: live.metadata.resourceVersion } } });
    }
    for (const [name, body] of wanted) {
      if (!right.has(name)) {
        plan.push({ ns, name, url: `${ at }/rolebindings`, method: 'POST', body });
      }
    }
  }
  if (!plan.length) {
    return;
  }
  log(`${ plan.length } change(s) to whose agents may run commands, in ${ new Set(plan.map(({ ns }) => ns)).size } namespace(s): ${ plan.filter(({ out }) => out).length } to take away`);
  const last = ({ ns, out }) => (kept.refused.has(`commands in ${ ns }`) ? 2 : out ? 0 : 1);

  for (const { ns, name, url, method, body, out } of plan.sort((a, b) => last(a) - last(b))) {
    const write = () => k8s(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

    try {
      await write().catch(async(e) => {
        if (!projectMembersIsStatus(e, out ? 404 : 409)) {
          throw e;
        }
        // Made by another look just now, or by hand: one without the label the list above asks for would never be taken away.
        if (body?.kind === 'RoleBinding' && (await k8s(`${ url }/${ name }`)).metadata.labels?.['app.kubernetes.io/managed-by'] !== 'dev-api') {
          await k8s(`${ url }/${ name }`, { method: 'DELETE' });
          await write();
        }
      });
      kept.refused.delete(`commands in ${ ns }`);
      log(`${ ns }: ${ name } ${ out ? 'is gone' : 'is there' } now`);
    } catch (e) {
      kept.refused.add(`commands in ${ ns }`);
      log(`${ ns }: ${ name } could not be ${ out ? 'taken away' : 'made' }, and the rest waits for the next look: ${ e?.message || e }`);

      return;
    }
  }
}

/**
 * Shared workspace tree names that `userId`'s agent pod should mount (N2.7, N3.3):
 * strictly non-private, non-excluded workspaces of owners where `userId` is an active `'collaborator'`
 * (and owner is not `'removed'`). Never includes `<owner>/hooks/` or any private workspace.
 */
export function projectMembersSharedTreesFor({ userId, memberships, instances = [] }) {
  const uid = String(userId || '').trim();

  if (!uid || !memberships?.byOwner) {
    return [];
  }
  const trees = new Set();

  for (const entry of memberships.byOwner.values()) {
    if (entry.ownerState === 'removed' || !entry.collaborators.includes(uid)) {
      continue;
    }
    for (const inst of instances || []) {
      if (projectMembersIsSharedWorkspace(inst, entry.owner)) {
        trees.add(String(inst.metadata.name));
      }
    }
  }

  return [...trees].sort();
}

function projectMembersReadJson(fs, file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function projectMembersWriteJson(fs, path, file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${ file }.tmp-${ process.pid }-${ Date.now() }`;

  fs.writeFileSync(tmp, `${ JSON.stringify(value, null, 2) }\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * Mark ended conversations in B's home with `endedByShare` metadata without ever deleting B's transcripts (N2.8).
 * Written to `<homeDir>/ended-by-share.json`.
 */
export function projectMembersMarkEndedTranscripts({
  fs, path, homeDir, conversations = [], kind, owner, ownerName, at = new Date().toISOString(),
}) {
  if (!fs || !path || !homeDir || !conversations.length) {
    return {};
  }
  const file = path.join(homeDir, PROJECT_MEMBERS_ENDED_FILE);
  const held = projectMembersReadJson(fs, file, {});
  const next = held && typeof held === 'object' && !Array.isArray(held) ? { ...held } : {};

  for (const conv of conversations) {
    const id = typeof conv === 'string' ? conv : String(conv?.id || '').trim();

    if (!id) {
      continue;
    }
    next[id] = {
      kind:      String(kind || 'removed'),
      owner:     String(owner || ''),
      ownerName: String(ownerName || owner || ''),
      workspace: typeof conv === 'string' ? '' : String(conv?.workspace || ''),
      // The pod's list has them no longer once it has ended, and the CLI is what its transcript is found by.
      ...(conv?.title ? { title: conv.title } : {}),
      ...(conv?.cli ? { cli: conv.cli } : {}),
      at:        String(at || new Date().toISOString()),
    };
  }
  projectMembersWriteJson(fs, path, file, next);

  return next;
}

/** What the bell tells somebody whose role in an owner's workspaces was taken away (design.md §8.2–8.4). `restarted` is their agent. */
export function projectMembersBellText({
  kind, ownerName, endedCount = 0, restarted = false,
}) {
  const who = String(ownerName || 'The owner');
  const n = Math.max(0, Number(endedCount) || 0);
  const gone = {
    downgraded:      `${ who } made you a viewer of their workspaces.`,
    'owner-removed': `${ who } no longer has access to Workbench. ${ n ? 'You can still see their workspaces, but not work in them.' : 'Their workspaces are kept, and you can still see them.' }`,
  }[kind] || `You're no longer in ${ who }'s workspaces.`;

  return [
    gone, n ? `Your ${ n === 1 ? 'conversation' : `${ n } conversations` } in them ended; you keep the ${ n === 1 ? 'transcript' : 'transcripts' }.` : '',
    restarted ? 'Your agent restarted, so anything else it was doing stopped.' : '',
  ].filter(Boolean).join(' ');
}

/** Append a share-revocation/downgrade bell item to B's home (`<homeDir>/share-bell.json`). */
export function projectMembersWriteBellItem({
  fs, path, homeDir, item,
}) {
  if (!fs || !path || !homeDir || !item) {
    return [];
  }
  const file = path.join(homeDir, PROJECT_MEMBERS_BELL_FILE);
  const prev = projectMembersReadJson(fs, file, []);
  const list = Array.isArray(prev) ? prev : [];
  const next = [item, ...list.filter((x) => x?.id !== item.id)].slice(0, 50);

  projectMembersWriteJson(fs, path, file, next);

  return next;
}

/** What `uid` may do in an owner's workspaces: 'collaborator', 'viewer' or 'none'. An owner without access has viewers alone (design 8.4). */
function projectMembersRoleIn(entry, uid) {
  const role = entry?.members.find((m) => m.userId === uid)?.role;

  return role === 'collaborator' ? (entry.ownerState === 'removed' ? 'viewer' : role) : role === 'viewer' ? role : 'none';
}

/**
 * Keep the pods collaborators' commands run in (collab-exec.mjs) those of the collaborators there are now, and see a role
 * that was taken away through: what its person runs in the owner's workspaces is ended, their transcripts stay theirs to
 * read (N2.8), the owner's trees leave their pod (`takeTrees`, whether it restarts for it), and they are told.
 *
 * Somebody whose access to Workbench was removed has no role left (projectMembersLoadAll), and no pod that runs. They are
 * told nothing here: they can't open Workbench, and no owner did it.
 *
 * A role counts as taken away once all of that but the trees is done (`kept.ending`): a list of conversations that is not
 * heard, or one that could not be ended, is said and tried again at the next look. Who works where they may not is found
 * by what they run as well as by comparing with the last look, so one that nobody looked at (dev-api was down, the
 * person's pod was) is seen through too. The original agent's pod is left out of that: its person works anywhere.
 *
 * `conversationsOf(person)` answers `[{ id, workspace }]`, or null while it can't be said; `endConversations(person, ids)`
 * `{ ended, why }`; `gate` says when a pod of theirs may be replaced (tree-links.mjs). Answers the `revocations` seen through now, and who is still `waiting`.
 */
export async function projectMembersSync({
  k8s, gate, fs = null, path = null, treesRoot = '', memberships, prevMemberships = null, instances = [], records = [], displayNameOf = (u) => u, homeOf = () => '',
  conversationsOf = async() => [], endConversations = async() => ({ ended: [], why: '' }), takeTrees = async() => {}, audit = () => {}, log = () => {},
  now = () => new Date().toISOString(), kept = { ending: new Map(), said: new Map() },
}) {
  const workspaces = new Map(instances.map((inst) => [inst.metadata.name, inst]));
  const { ending } = kept;
  // Each trouble once, and again when it is another: a look comes every minute.
  const trouble = (about, why) => {
    if (why && kept.said.get(about) !== why) {
      log(`${ about }, and is tried again at the next look: ${ why }`);
    }
    kept.said[why ? 'set' : 'delete'](about, why);
  };

  for (const inst of instances) {
    const { name } = inst.metadata;
    const entry = memberships.byOwner.get(projectMembersOwnerOf(inst));

    if (entry && entry.ownerState !== 'removed' && entry.collaborators.length && projectMembersIsSharedWorkspace(inst, entry.owner)) {
      const like = collabExecLike(k8s, name);
      let homes = true;

      for (const userId of entry.collaborators) {
        const { waits = true, why = '' } = await collabExecEnsure({
          k8s, workspace: name, userId, owner: entry.owner, like, gate,
        }).catch((e) => ({ why: e?.message || String(e) }));

        homes = homes && !waits;
        trouble(`the pod ${ userId }'s commands run in for ${ name } could not be made`, why);
      }
      // Not while one of them still has the owner's home for its own: git there would stop trusting the checkout.
      if (treesRoot && homes) {
        trouble(`the owner's home in ${ name } could not be closed to its collaborators`, await collabExecCloseHome({
          fs, path, root: treesRoot, workspace: name,
        }).then(() => '', (e) => e?.message || String(e)));
      }
    }
  }
  // All there are, not each owner's: a workspace may have another owner since, who shares with nobody.
  const pods = await k8s(`/apis/apps/v1/deployments?labelSelector=${ encodeURIComponent(`dev.rancher.io/kind=${ COLLAB_EXEC_KIND }`) }`).catch((e) => ({ why: e?.message || String(e) }));

  trouble('whose commands have a pod of their own could not be read', pods.why || '');
  for (const { metadata: { labels, namespace, deletionTimestamp } } of pods.items || []) {
    const userId = labels['dev.rancher.io/user'];
    const workspace = labels['dev.rancher.io/workspace'];
    const person = records.find((r) => r.userId === userId) || { userId };

    if (!deletionTimestamp && projectMembersLost({
      person, names: [workspace], memberships, instances,
    }).length) {
      const why = await collabExecRemove({
        k8s, workspace, namespace, userId,
      }).then(() => '', (e) => e?.message || String(e));

      trouble(`the pod ${ userId }'s commands ran in for ${ workspace } could not be removed`, why);
    }
  }

  const running = new Map();
  const due = (owner, uid, fromRole) => {
    const key = `${ owner } ${ uid }`;

    if (ending.get(key)?.fromRole !== 'collaborator') {
      ending.set(key, {
        owner, uid, fromRole, ended: [],
      });
    }
  };

  for (const [owner, prev] of prevMemberships?.byOwner || []) {
    for (const { userId } of prev.members) {
      const was = projectMembersRoleIn(prev, userId);
      const is = projectMembersRoleIn(memberships.byOwner.get(owner), userId);

      if (was !== is && was !== 'none' && is !== 'collaborator') {
        due(owner, userId, was);
      }
    }
  }
  for (const person of records) {
    const mine = await conversationsOf(person).catch(() => null);

    running.set(person.userId, mine);
    if (mine?.length && (person.state === 'removed' || personPodNamespace(person))) {
      for (const name of projectMembersLost({
        person, names: mine.map((c) => c.workspace), memberships, instances,
      })) {
        due(projectMembersOwnerOf(workspaces.get(name)), person.userId, 'collaborator');
      }
    }
  }

  const theirsIn = (owner, uid) => (running.get(uid) || []).filter((c) => projectMembersOwnerOf(workspaces.get(c.workspace)) === owner);
  const fresh = [...ending.values()].filter((one) => !one.said);

  if (fresh.length) {
    log(`${ fresh.length } role(s) in people's workspaces are taken away: ${ fresh.reduce((n, { owner, uid }) => n + theirsIn(owner, uid).length, 0) } conversation(s) to end`);
  }
  const revocations = [];

  for (const [key, one] of ending) {
    const { owner, uid, fromRole, ended } = one;

    one.said = true;
    const entry = memberships.byOwner.get(owner);
    const toRole = projectMembersRoleIn(entry, uid);

    // Given back meanwhile.
    if (toRole === 'collaborator' || toRole === fromRole) {
      ending.delete(key);
      continue;
    }
    if (!projectMembersKnown(memberships)) {
      continue;
    }
    const person = records.find((r) => r.userId === uid);
    const out = person?.state === 'removed';
    const theirs = `what ${ uid } runs in ${ owner }'s workspaces could not be ended`;
    let why = '';

    if (person && fromRole === 'collaborator') {
      const here = theirsIn(owner, uid);

      if (!running.get(uid)) {
        why = 'their conversations are not listed yet';
      } else if (here.length) {
        const done = await endConversations(person, here.map((c) => c.id)).catch((e) => ({ ended: [], why: e?.message || String(e) }));

        ended.push(...here.filter((c) => done.ended.includes(c.id) && !ended.some((e) => e.id === c.id)));
        why = done.why;
      }
      if (!out) {
        trouble(`${ owner }'s trees could not be taken out of ${ uid }'s agent`, await takeTrees(person).then((restarted) => {
          one.restarted = one.restarted || restarted;

          return '';
        }, (e) => e?.message || String(e)));
      }
    }
    const kind = toRole === 'none' ? 'removed' : entry.ownerState === 'removed' ? 'owner-removed' : 'downgraded';
    const ownerName = String(displayNameOf(personIdOf(owner), owner) || owner);
    const homeDir = homeOf(uid);
    const at = now();

    try {
      if (homeDir && fs && path) {
        projectMembersMarkEndedTranscripts({
          fs, path, homeDir, conversations: ended, kind, owner, ownerName, at,
        });
        if (!why && !out) {
          projectMembersWriteBellItem({
            fs,
            path,
            homeDir,
            item: {
              id: `share-${ kind }-${ owner }-${ Date.parse(at) || Date.now() }`, kind, owner, ownerName, fromRole, toRole, endedCount: ended.length, at, text: projectMembersBellText({
                kind, ownerName, endedCount: ended.length, restarted: one.restarted,
              }),
            },
          });
        }
      }
    } catch (e) {
      why = why || e?.message || String(e);
    }
    trouble(theirs, why);
    if (why) {
      continue;
    }
    ending.delete(key);
    const event = {
      action: 'share-revoke', kind, owner, ownerName, member: uid, fromRole, toRole, workspaces: [...workspaces.values()].filter((inst) => projectMembersIsSharedWorkspace(inst, owner)).map((inst) => inst.metadata.name), endedConversations: ended.map((c) => c.id), at,
    };

    audit(event);
    log(`${ kind } ${ uid } on ${ owner }'s workspaces: ended=${ ended.length }${ out && personPodNamespace(person) ? ', and what ran in their agent with it: they have no access to Workbench' : '' }`);
    revocations.push(event);
  }

  return { revocations, waiting: [...ending.values()].map(({ owner, uid }) => ({ owner, member: uid })) };
}
