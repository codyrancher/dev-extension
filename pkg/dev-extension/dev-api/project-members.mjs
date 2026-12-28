// Project membership resolver, RoleBinding/exec-pod sync, and revocation/downgrade loop
// (multi-user phase 6, P6.1; designs/multi-user/phase6-plan.md §2.1, §3 P6.1, N2.3, N2.7, N2.8, N2.9, N2.10, N3.2, N3.3).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `projectMembers` or `PROJECT_MEMBERS_`.
import {
  personIdCanonical, personIdValid,
} from '../person-id.mjs';
import {
  personProjectBackingNamespace, personProjectIsExcludedNamespace, PERSON_PROJECT_ANNOTATION, PERSON_PROJECT_KIND, PERSON_PROJECT_CLUSTER,
} from './person-project.mjs';
import {
  personPodExecRole, personPodExecBinding, PERSON_POD_EXEC,
} from './person-pod.mjs';
import { PRIVATE_WORKSPACE_KIND, PRIVATE_WORKSPACE_HOOKS } from './private-workspaces.mjs';
import { workspaceClassHere } from './workspace-class.mjs';
import {
  collabExecEnsure, collabExecRemove, collabExecWorkspaceImage, COLLAB_EXEC_KIND,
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

/** Classify a Rancher ProjectRoleTemplateBinding's `roleTemplateName`. */
export function projectMembersClassifyRole(roleTemplateName) {
  return PROJECT_MEMBERS_ROLE_MAP[String(roleTemplateName || '').trim()] || 'other';
}

/**
 * Resolve all non-owner PRTBs in one person's project `backingNamespace`.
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
 * Load all active person-project PRTBs from each project's `backingNamespace`.
 * Returns `{ byOwner, byOwnerUserId, loadedAt, complete, failed }`.
 *
 * A read that fails is not a membership: taken as no bindings, one timeout ended every collaborator's conversations in
 * that owner's workspaces and told them they had been removed. So `previous` (the last load) stands for what could not
 * be read (`failed`, and `complete` false): all of it without the records (null) or the projects, else that owner's entry.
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
  let list;

  try {
    list = await k8s(projectsPath);
  } catch {
    return kept(['projects']);
  }
  const recordByUser = new Map(records.map((r) => [String(r?.userId || ''), r]));
  const byOwner = new Map();
  const byOwnerUserId = new Map();
  const failed = [];

  for (const project of list?.items || []) {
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
    let prtbList;

    try {
      prtbList = await k8s(`/apis/management.cattle.io/v3/namespaces/${ backingNamespace }/projectroletemplatebindings`);
    } catch {
      const had = previous?.byOwnerUserId?.get(ownerUserId);

      failed.push(ownerUserId);
      if (had) {
        if (had.owner) {
          byOwner.set(had.owner, had);
        }
        byOwnerUserId.set(ownerUserId, had);
      }
      continue;
    }
    const rec = recordByUser.get(ownerUserId);
    const resolved = projectMembersResolveBindings({
      ownerUserId,
      prtbs:            prtbList?.items || [],
      projectId,
      backingNamespace,
      ownerState:       rec?.state || 'active',
    });

    if (resolved.owner) {
      byOwner.set(resolved.owner, resolved);
    }
    byOwnerUserId.set(ownerUserId, resolved);
  }

  return {
    byOwner, byOwnerUserId, loadedAt: new Date().toISOString(), complete: !failed.length, failed,
  };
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
  const callerUid = String(caller?.userId || caller?.username || '').trim();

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

    return entry ? `${ PERSON_PROJECT_CLUSTER }:${ entry.projectId }` : '';
  };

  for (const { metadata: { name, labels = {}, annotations = {}, deletionTimestamp } } of namespaces) {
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
    const tool = labels['dev.rancher.io/tool-of'];
    const inst = workspaces.get(tool || labels['dev.rancher.io/workspace']);
    const owner = String(inst?.metadata.labels['dev.rancher.io/owner'] || '');

    if (!owner || !projectMembersIsSharedWorkspace(inst, owner) || name !== (tool ? `dev-${ tool }-${ labels['dev.rancher.io/tool'] }` : `dev-${ inst.metadata.name }`)) {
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
      at:        String(at || new Date().toISOString()),
    };
  }
  projectMembersWriteJson(fs, path, file, next);

  return next;
}

/** Format bell item copy for removal, downgrade, or owner-removed events (design.md §8.2–8.4). */
export function projectMembersBellText({ kind, ownerName, endedCount = 0 }) {
  const who = String(ownerName || 'The owner');
  const n = Math.max(0, Number(endedCount) || 0);
  const convWord = n === 1 ? 'conversation' : 'conversations';
  const transWord = n === 1 ? 'transcript' : 'transcripts';

  if (kind === 'downgraded') {
    return n > 0
      ? `${ who } made you a viewer of their workspaces. Your ${ n } ${ convWord } in them ended; you keep the ${ transWord }.`
      : `${ who } made you a viewer of their workspaces.`;
  }
  if (kind === 'owner-removed') {
    return `${ who } no longer has access to Workbench. Their workspaces are kept, and you can read them.`;
  }

  return n > 0
    ? `${ who } removed you from their workspaces. Your ${ n } ${ convWord } in them ended; you keep the ${ transWord }.`
    : `${ who } removed you from their workspaces.`;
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

/** Exec Role in `dev-<ws>` granting `get`/`list` on `deployments` and `pods` plus `create` on `pods/exec`. */
export function projectMembersExecRole(namespace) {
  const base = personPodExecRole(namespace);

  return {
    ...base,
    rules: [
      { apiGroups: [''], resources: ['pods'], verbs: ['get', 'list'] },
      { apiGroups: ['apps'], resources: ['deployments'], verbs: ['get', 'list'] },
      { apiGroups: [''], resources: ['pods/exec'], verbs: ['create'] },
    ],
  };
}

async function projectMembersEnsureExecAccess(k8s, namespace, userId) {
  const role = projectMembersExecRole(namespace);
  const binding = personPodExecBinding(namespace, userId);

  if (!binding) {
    return false;
  }
  await k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ namespace }/roles`, {
    method: 'POST', body: JSON.stringify(role),
  }).catch((e) => (projectMembersIsStatus(e, 409)
    ? k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ namespace }/roles/${ role.metadata.name }`, {
      method: 'PATCH', body: JSON.stringify({ rules: role.rules }),
    }).catch(() => null)
    : Promise.reject(e)));
  const created = await k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ namespace }/rolebindings`, {
    method: 'POST', body: JSON.stringify(binding),
  }).then(() => true, (e) => (projectMembersIsStatus(e, 409) ? false : Promise.reject(e)));

  return created;
}

async function projectMembersDeleteExecBinding(k8s, namespace, userId) {
  const name = `${ PERSON_POD_EXEC }-${ userId }`;

  return k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ namespace }/rolebindings/${ name }`, { method: 'DELETE' })
    .then(() => true, (e) => (projectMembersIsStatus(e, 404) ? false : Promise.reject(e)));
}

/**
 * Reconcile collaborator RBAC (`dev-agent-exec`), per-collaborator exec Deployments (`<ws>-u-<hash>`),
 * and revocation/downgrade handling across all person projects.
 */
export async function projectMembersSync({
  k8s,
  fs = null,
  path = null,
  memberships,
  prevMemberships = null,
  instances = [],
  displayNameOf = (u) => u,
  homeOf = () => '',
  listConversations = async() => [],
  endConversation = async() => true,
  audit = () => {},
  log = () => {},
  now = () => new Date().toISOString(),
}) {
  const result = {
    syncedOwners:       0,
    grantedBindings:    [],
    removedBindings:    [],
    ensuredDeployments: [],
    removedDeployments: [],
    revocations:        [],
  };
  const ownerEntries = memberships?.byOwner ? [...memberships.byOwner.values()] : [];
  const prevByOwner = prevMemberships?.byOwner || new Map();

  // An owner the last sync acted on and this load does not have: a read that succeeded left their project out (a failed
  // one keeps the entry), so their members went with it.
  for (const [owner, prev] of prevByOwner) {
    if (!memberships?.byOwner?.has(owner)) {
      ownerEntries.push({
        ...prev, members: [], collaborators: [], viewers: [], stockMembers: [],
      });
    }
  }

  for (const entry of ownerEntries) {
    result.syncedOwners += 1;
    const ownerWs = (instances || [])
      .filter((inst) => projectMembersIsSharedWorkspace(inst, entry.owner))
      .map((inst) => String(inst.metadata.name));
    const activeCollabs = entry.ownerState === 'removed' ? new Set() : new Set(entry.collaborators);

    // 1. Grant dev-agent-exec RoleBindings and ensure <ws>-u-<hash> Deployments for active collaborators.
    for (const ws of ownerWs) {
      const ns = `dev-${ ws }`;
      const wsImage = activeCollabs.size ? await collabExecWorkspaceImage(k8s, ws, ns) : '';

      for (const uid of activeCollabs) {
        const granted = await projectMembersEnsureExecAccess(k8s, ns, uid).catch(() => false);

        if (granted) {
          result.grantedBindings.push(`${ ns }/${ PERSON_POD_EXEC }-${ uid }`);
        }
        const ensured = await collabExecEnsure({
          k8s, workspace: ws, namespace: ns, userId: uid, owner: entry.owner, image: wsImage,
        }).catch(() => null);

        if (ensured?.created) {
          result.ensuredDeployments.push(`${ ns }/${ ensured.name }`);
        }
      }

      // 2. Remove stale dev-agent-exec RoleBindings and <ws>-u-<hash> Deployments for non-collaborators.
      const rbList = await k8s(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ ns }/rolebindings`).catch(() => ({ items: [] }));

      for (const rb of rbList?.items || []) {
        const rbName = String(rb?.metadata?.name || '');

        if (!rbName.startsWith(`${ PERSON_POD_EXEC }-`) || rb?.metadata?.deletionTimestamp) {
          continue;
        }
        const boundUid = rbName.slice(`${ PERSON_POD_EXEC }-`.length);

        if (boundUid && boundUid !== entry.ownerUserId && !activeCollabs.has(boundUid)) {
          const ok = await projectMembersDeleteExecBinding(k8s, ns, boundUid).catch(() => false);

          if (ok) {
            result.removedBindings.push(`${ ns }/${ rbName }`);
          }
        }
      }
      const depList = await k8s(`/apis/apps/v1/namespaces/${ ns }/deployments?labelSelector=${ encodeURIComponent(`dev.rancher.io/kind=${ COLLAB_EXEC_KIND }`) }`).catch(() => ({ items: [] }));

      for (const dep of depList?.items || []) {
        if (dep?.metadata?.deletionTimestamp) {
          continue;
        }
        const depUid = String(dep?.metadata?.labels?.['dev.rancher.io/user'] || '');

        if (depUid && !activeCollabs.has(depUid)) {
          const rm = await collabExecRemove({ k8s, workspace: ws, namespace: ns, userId: depUid }).catch(() => null);

          if (rm?.deleted) {
            result.removedDeployments.push(`${ ns }/${ rm.name }`);
          }
        }
      }
    }

    // 3. Detect revocation, downgrade, or owner-removed transitions and handle conversations, transcripts, audit, bell.
    const prev = prevByOwner.get(entry.owner);

    if (!prev) {
      continue;
    }
    const currByUser = new Map((entry.members || []).map((m) => [m.userId, m]));
    const ownerJustRemoved = prev.ownerState !== 'removed' && entry.ownerState === 'removed';

    for (const prevMember of prev.members || []) {
      const uid = prevMember.userId;
      const fromRole = prevMember.role;

      if (fromRole !== 'collaborator' && fromRole !== 'viewer') {
        continue;
      }
      const curr = currByUser.get(uid);
      const toRole = curr ? curr.role : 'none';
      let kind = '';

      if (ownerJustRemoved && fromRole === 'collaborator') {
        kind = 'owner-removed';
      } else if (fromRole === 'collaborator' && toRole === 'viewer') {
        kind = 'downgraded';
      } else if ((fromRole === 'collaborator' || fromRole === 'viewer') && toRole === 'none') {
        kind = 'removed';
      }
      if (!kind) {
        continue;
      }
      const at = now();
      const ownerName = String(displayNameOf(entry.ownerUserId, entry.owner) || entry.owner);
      const ended = [];

      if (fromRole === 'collaborator' && ownerWs.length) {
        const running = await listConversations(uid, ownerWs).catch(() => []);

        for (const conv of running || []) {
          const cid = typeof conv === 'string' ? conv : String(conv?.id || '').trim();

          if (!cid) {
            continue;
          }
          const ok = await endConversation(uid, cid).catch(() => false);

          if (ok !== false) {
            ended.push(typeof conv === 'string' ? { id: cid, workspace: '' } : { id: cid, workspace: String(conv.workspace || '') });
          }
        }
      }
      const homeDir = homeOf(uid);

      if (ended.length && homeDir && fs && path) {
        projectMembersMarkEndedTranscripts({
          fs, path, homeDir, conversations: ended, kind, owner: entry.owner, ownerName, at,
        });
      }
      if (homeDir && fs && path) {
        projectMembersWriteBellItem({
          fs,
          path,
          homeDir,
          item: {
            id:         `share-${ kind }-${ entry.owner }-${ Date.parse(at) || Date.now() }`,
            kind,
            owner:      entry.owner,
            ownerName,
            fromRole,
            toRole:     kind === 'owner-removed' ? 'viewer' : toRole,
            endedCount: ended.length,
            at,
            text:       projectMembersBellText({ kind, ownerName, endedCount: ended.length }),
          },
        });
      }
      const event = {
        action:             'share-revoke',
        kind,
        owner:              entry.owner,
        ownerName,
        member:             uid,
        fromRole,
        toRole:             kind === 'owner-removed' ? 'viewer' : toRole,
        workspaces:         ownerWs,
        endedConversations: ended.map((c) => c.id),
        at,
      };

      audit(event);
      log(`${ kind } ${ uid } on ${ entry.owner }'s workspaces: ended=${ ended.length }`);
      result.revocations.push(event);
    }
  }

  return result;
}
