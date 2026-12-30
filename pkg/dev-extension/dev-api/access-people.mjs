// People & access API, workbench-user ClusterRoleBindings, and S18 revocation loop
// (multi-user phase 5, P5.3; designs/multi-user/phase5-plan.md §2.3, §3 P5.3).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `accessPeople` or `ACCESS_PEOPLE_`.
import {
  personIdCanonical, personIdNamespace, personIdOf, personIdValid, PERSON_ID_RECORD,
} from '../person-id.mjs';
import {
  personProjectBackingNamespace, personProjectEnsure, PERSON_PROJECT_KIND, PERSON_PROJECT_CLUSTER,
} from './person-project.mjs';
import { PERSON_RECORD_KEY, PERSON_RECORD_NOT_REMOVED } from './person-record.mjs';
import { PERSON_POD_EXEC } from './person-pod.mjs';
import { COLLAB_EXEC_KIND } from './collab-exec.mjs';
import { projectMembersCallerRole, projectMembersRolesOver, projectMembersRoleTake } from './project-members.mjs';

export const ACCESS_PEOPLE_CLUSTER_ROLE = 'workbench-user';
export const ACCESS_PEOPLE_CRB_USER_PREFIX = 'workbench-user-u-';
export const ACCESS_PEOPLE_CRB_GROUP_PREFIX = 'workbench-user-g-';
export const ACCESS_PEOPLE_KIND_USER = 'workbench-access-user';
export const ACCESS_PEOPLE_KIND_GROUP = 'workbench-access-group';
export const ACCESS_PEOPLE_REVOKE_EVERY_MS = 60_000;

const ACCESS_PEOPLE_CRB_API = '/apis/rbac.authorization.k8s.io/v1/clusterrolebindings';

function accessPeopleFail(status, message) {
  return Object.assign(new Error(message), { status });
}

function accessPeopleIsStatus(err, code) {
  return Number(err?.status ?? err?.statusCode ?? err?.code) === code;
}

/** Whether a Rancher user object is an internal system account (e.g. `system://local` or "System account for ..."). */
export function accessPeopleIsSystemAccount(user) {
  if (!user || typeof user !== 'object') {
    return false;
  }
  const principals = Array.isArray(user.principalIds) ? user.principalIds : [];

  if (principals.some((p) => String(p || '').startsWith('system://'))) {
    return true;
  }
  const label = String(user.displayName || user.name || '');

  return label.startsWith('System account for ');
}

/** Build a map from canonical owner / userId to human display name from Rancher users and person records. */
export function accessPeopleOwnerDisplayNames({ users = [], records = [] } = {}) {
  const map = new Map();

  for (const u of users || []) {
    const uid = String(u?.metadata?.name || '').trim();
    const label = String(u?.displayName || u?.name || u?.username || '').trim();

    if (uid && label) {
      map.set(uid, label);
      const canonical = personIdCanonical(uid);

      if (canonical) {
        map.set(canonical, label);
      }
    }
  }
  for (const r of records || []) {
    const label = String(r?.displayName || '').trim();

    if (!label) {
      continue;
    }
    const owner = String(r?.owner || '').trim();
    const uid = String(r?.userId || '').trim();

    if (owner) {
      map.set(owner, label);
    }
    if (uid) {
      map.set(uid, label);
      const canonical = personIdCanonical(uid);

      if (canonical) {
        map.set(canonical, label);
      }
    }
  }

  return map;
}

/** Resolve a workspace owner string to a human display name, falling back to `owner` when unknown. */
export function accessPeopleResolveOwnerDisplayName(owner, { users = [], records = [], map = null } = {}) {
  const key = String(owner || '').trim();

  if (!key) {
    return '';
  }
  const lookup = map instanceof Map ? map : accessPeopleOwnerDisplayNames({ users, records });

  if (lookup.has(key)) {
    return lookup.get(key);
  }
  const uid = personIdOf(key, { items: users });

  if (uid && lookup.has(uid)) {
    return lookup.get(uid);
  }

  return key;
}

/** Deterministic ClusterRoleBinding name for a user's `workbench-user` grant. */
export function accessPeopleUserCrbName(userId) {
  return `${ ACCESS_PEOPLE_CRB_USER_PREFIX }${ String(userId || '').toLowerCase().replace(/[^a-z0-9-]/g, '-') }`.slice(0, 63).replace(/-+$/, '');
}

/** Deterministic ClusterRoleBinding name for a Rancher group's `workbench-user` grant. */
export function accessPeopleGroupCrbName(groupId, hash) {
  const raw = String(groupId || '').trim();
  const digest = typeof hash === 'function' ? String(hash(raw)).slice(0, 16) : raw.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);

  return `${ ACCESS_PEOPLE_CRB_GROUP_PREFIX }${ digest }`.slice(0, 63);
}

/** Build a `workbench-user` ClusterRoleBinding manifest for a User or Group subject. */
export function accessPeopleCrbBody({
  name, kind, subjectKind, subjectName, displayName = '',
}) {
  return {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRoleBinding',
    metadata:   {
      name,
      labels: {
        'app.kubernetes.io/part-of': 'dev-extension',
        'dev.rancher.io/kind':       kind,
        ...(subjectKind === 'User' ? { 'dev.rancher.io/user': subjectName } : {}),
      },
      annotations: {
        ...(subjectKind === 'Group' ? { 'dev.rancher.io/group': subjectName } : {}),
        ...(displayName ? { 'dev.rancher.io/display-name': String(displayName) } : {}),
      },
    },
    roleRef: {
      apiGroup: 'rbac.authorization.k8s.io',
      kind:     'ClusterRole',
      name:     ACCESS_PEOPLE_CLUSTER_ROLE,
    },
    subjects: [{
      apiGroup: 'rbac.authorization.k8s.io',
      kind:     subjectKind,
      name:     subjectName,
    }],
  };
}

async function accessPeopleUpsertCrb(k8s, body) {
  const name = body.metadata.name;
  const itemUrl = `${ ACCESS_PEOPLE_CRB_API }/${ name }`;
  const existing = await k8s(itemUrl).catch((e) => (accessPeopleIsStatus(e, 404) ? null : Promise.reject(e)));

  if (!existing?.metadata?.name) {
    try {
      await k8s(ACCESS_PEOPLE_CRB_API, { method: 'POST', body: JSON.stringify(body) });

      return { created: true };
    } catch (e) {
      if (!accessPeopleIsStatus(e, 409)) {
        throw e;
      }
      const latest = await k8s(itemUrl).catch((err) => (accessPeopleIsStatus(err, 404) ? null : Promise.reject(err)));

      if (!latest?.metadata?.name) {
        await k8s(ACCESS_PEOPLE_CRB_API, { method: 'POST', body: JSON.stringify(body) });

        return { created: true };
      }
      await k8s(itemUrl, {
        method: 'PUT',
        body:   JSON.stringify({ ...body, metadata: { ...body.metadata, resourceVersion: latest.metadata?.resourceVersion } }),
      });

      return { created: false };
    }
  }
  try {
    await k8s(itemUrl, {
      method: 'PUT',
      body:   JSON.stringify({ ...body, metadata: { ...body.metadata, resourceVersion: existing.metadata?.resourceVersion } }),
    });

    return { created: false };
  } catch (e) {
    if (!accessPeopleIsStatus(e, 404)) {
      throw e;
    }
    await k8s(ACCESS_PEOPLE_CRB_API, { method: 'POST', body: JSON.stringify(body) });

    return { created: true };
  }
}

/** Read all `workbench-user` ClusterRoleBindings for users and groups. */
export async function accessPeopleBindings(k8s) {
  const list = await k8s(`${ ACCESS_PEOPLE_CRB_API }?labelSelector=${ encodeURIComponent('app.kubernetes.io/part-of=dev-extension') }`);
  const userBindings = [];
  const groupBindings = [];

  for (const crb of list?.items || []) {
    if (crb?.metadata?.deletionTimestamp || crb?.roleRef?.name !== ACCESS_PEOPLE_CLUSTER_ROLE) {
      continue;
    }
    const kind = crb?.metadata?.labels?.['dev.rancher.io/kind'];

    for (const subj of crb?.subjects || []) {
      if (subj?.kind === 'User' && (kind === ACCESS_PEOPLE_KIND_USER || crb.metadata?.name?.startsWith(ACCESS_PEOPLE_CRB_USER_PREFIX))) {
        userBindings.push({
          userId: String(subj.name || ''), crbName: String(crb.metadata.name || ''), displayName: String(crb.metadata?.annotations?.['dev.rancher.io/display-name'] || ''),
        });
      } else if (subj?.kind === 'Group' && (kind === ACCESS_PEOPLE_KIND_GROUP || crb.metadata?.name?.startsWith(ACCESS_PEOPLE_CRB_GROUP_PREFIX))) {
        groupBindings.push({
          id:          String(crb.metadata?.annotations?.['dev.rancher.io/group'] || subj.name || ''),
          name:        String(crb.metadata?.annotations?.['dev.rancher.io/display-name'] || subj.name || ''),
          crbName:     String(crb.metadata.name || ''),
        });
      }
    }
  }

  return { userBindings, groupBindings };
}

/** The names of the Rancher groups in a user's UserAttribute, across the providers they sign in with. */
export function accessPeopleGroupsIn(attribute) {
  return Object.values(attribute?.GroupPrincipals || {})
    .flatMap((provider) => (provider?.items || []).map((group) => String(group?.metadata?.name || '')))
    .filter(Boolean);
}

/**
 * List people and groups with Workbench access (`GET /people`, `GET /access`), and whoever had it once: `records` is
 * every record, a removed person's too. `agentStateOf(record)` answers `running`, `starting`, `failing`, `stopped` or
 * `never`, and '' when it could not be told, which is left out.
 */
export async function accessPeopleList({
  k8s, users = [], records = [], instances = [], isAdmin = async() => false, agentStateOf = async() => '',
}) {
  const { userBindings, groupBindings } = await accessPeopleBindings(k8s);
  const directSet = new Set(userBindings.map((b) => b.userId));
  // One an Undo put back (`restored`) is nobody's yet, neither given nor removed.
  const recordById = new Map((records || []).filter((r) => r.state !== 'restored').map((r) => [String(r.userId || ''), r]));
  const userById = new Map((users || []).map((u) => [String(u?.metadata?.name || ''), u]));
  const nameOf = (id) => String(userById.get(id)?.displayName || userById.get(id)?.username || id);
  const agentStates = new Map(await Promise.all([...recordById].map(async([id, r]) => [id, await agentStateOf(r)])));
  const wsCounts = new Map();

  for (const inst of instances || []) {
    const owner = String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || '');

    if (owner) {
      wsCounts.set(owner, (wsCounts.get(owner) || 0) + 1);
    }
  }
  const ids = new Set([...directSet, ...recordById.keys()]);

  for (const u of users || []) {
    const uid = String(u?.metadata?.name || '');

    if (uid && !accessPeopleIsSystemAccount(u) && await isAdmin(uid)) {
      ids.add(uid);
    }
  }
  const primaryGroup = groupBindings[0] || null;
  const people = [];

  for (const userId of [...ids].sort()) {
    const u = userById.get(userId);

    if (accessPeopleIsSystemAccount(u)) {
      continue;
    }
    const rec = recordById.get(userId);
    const admin = await isAdmin(userId);
    // Workbench goes by the record, so one that says removed is, until giving access has written it too.
    const direct = directSet.has(userId) && rec?.state !== 'removed';
    const owner = personIdCanonical(userId);
    const access = admin ? 'admin' : direct ? 'direct' : rec?.state === 'active' ? 'group' : 'none';
    const state = admin || direct || rec?.state === 'active' ? 'active' : 'removed';
    const displayName = String(rec?.displayName || u?.displayName || u?.name || u?.username || userId);
    const removedKinds = new Set(Array.isArray(rec?.oldCopiesRemoved) ? rec.oldCopiesRemoved : []);
    const oldCopies = Array.isArray(rec?.oldCopies) ? rec.oldCopies.filter((c) => c && !removedKinds.has(c.kind)) : [];

    people.push({
      userId,
      owner,
      username:        String(u?.username || userId),
      name:            displayName,
      displayName,
      admin,
      access,
      state,
      ...(access === 'group' && primaryGroup ? { groupName: primaryGroup.name } : {}),
      ...(agentStates.get(userId) !== '' ? { agentState: agentStates.get(userId) || 'never' } : {}),
      projectId:       String(rec?.projectId || ''),
      ...(rec?.projectId ? { projectName: `Workbench: ${ displayName }` } : {}),
      workspacesCount: wsCounts.get(owner) || 0,
      ...(rec?.givenBy ? { givenBy: nameOf(rec.givenBy) } : {}),
      ...(rec?.givenAt ? { givenOn: rec.givenAt } : {}),
      ...(rec?.removedBy ? { removedBy: nameOf(rec.removedBy) } : {}),
      ...(rec?.removedAt ? { removedOn: rec.removedAt } : {}),
      ...(oldCopies.length ? { oldCopies } : {}),
    });
  }

  return {
    people, group: primaryGroup, users: people, groups: groupBindings,
  };
}

/** Give a Rancher user Workbench access (`POST /people`, `POST /access/users`): bind `workbench-user`, ensure person record & Rancher project. */
export async function accessPeopleGrantUser({
  k8s, userId, displayName = '', users = null, actorUserId = '', ensurePerson = null,
}) {
  const uid = String(userId || '').trim();

  if (!personIdValid(uid)) {
    throw accessPeopleFail(400, `"${ uid }" is not a valid Rancher user id.`);
  }
  let resolvedDisplayName = String(displayName || '').trim();

  if (!resolvedDisplayName && Array.isArray(users)) {
    const u = users.find((x) => String(x?.metadata?.name || '') === uid);

    resolvedDisplayName = String(u?.displayName || u?.name || u?.username || '').trim();
  }
  if (!resolvedDisplayName) {
    const u = await k8s(`/apis/management.cattle.io/v3/users/${ uid }`).catch(() => null);

    resolvedDisplayName = String(u?.displayName || u?.name || u?.username || '').trim();
  }
  const crbName = accessPeopleUserCrbName(uid);
  const body = accessPeopleCrbBody({
    name: crbName, kind: ACCESS_PEOPLE_KIND_USER, subjectKind: 'User', subjectName: uid, displayName: resolvedDisplayName,
  });

  await accessPeopleUpsertCrb(k8s, body);
  if (typeof ensurePerson === 'function') {
    await ensurePerson({ userId: uid, displayName: resolvedDisplayName });
  }
  const project = await personProjectEnsure({
    k8s, userId: uid, displayName: resolvedDisplayName,
  });

  // Last, onto their record if they have one: Workbench refuses them while it says they were removed.
  await accessPeoplePatchRecord(k8s, uid, {
    projectId: project.projectId, state: 'active', ...PERSON_RECORD_NOT_REMOVED, ...(actorUserId ? { givenBy: String(actorUserId), givenAt: new Date().toISOString() } : {}),
  }).catch((e) => {
    throw accessPeopleFail(502, `Their access is not given yet: it could not be written on their record (${ e?.message || e }). Give it again to finish.`);
  });

  return {
    ok: true, userId: uid, owner: personIdCanonical(uid), crbName, project,
  };
}

/** The Rancher project of a person who has none, made and named in their record as a grant does; answers its id. */
export async function accessPeopleProjectMade({ k8s, userId, displayName = '' }) {
  const { projectId } = await personProjectEnsure({ k8s, userId, displayName });

  await accessPeoplePatchRecord(k8s, userId, { projectId }).catch(() => null);

  return projectId;
}

/** `fields` written on a person's record, read again when somebody else wrote it in between; false for no record. */
async function accessPeoplePatchRecord(k8s, userId, fields, tries = 3) {
  const ns = personIdNamespace(userId);
  const url = `/api/v1/namespaces/${ ns }/configmaps/${ PERSON_ID_RECORD }`;
  const cm = await k8s(url).catch((e) => (accessPeopleIsStatus(e, 404) ? null : Promise.reject(e)));

  if (!cm?.data?.[PERSON_RECORD_KEY]) {
    return false;
  }
  const parsed = JSON.parse(cm.data[PERSON_RECORD_KEY]);
  const next = { ...parsed, ...fields };

  try {
    await k8s(url, {
      method: 'PUT',
      body:   JSON.stringify({ ...cm, data: { ...(cm.data || {}), [PERSON_RECORD_KEY]: `${ JSON.stringify(next, null, 2) }\n` } }),
    });
  } catch (e) {
    if (!accessPeopleIsStatus(e, 409) || tries <= 1) {
      throw e;
    }

    return accessPeoplePatchRecord(k8s, userId, fields, tries - 1);
  }

  return true;
}

/**
 * S18 revocation: scale down a revoked user's agent, browser, and workspace Deployments to 0, and take away their
 * `workbench-user` CRB, Workbench's roles in everybody's project and their agent's leave in others' workspaces, without
 * touching any tree data or PVCs. Given access again, they have none of what others shared with them.
 * `unfinished` names what could not be done: until it is empty the person is not recorded as removed. `workedFor` is whose
 * collaborator they were until now, `[{ ownerUserId, ended }]` with how many of their conversations ended there.
 */
export async function accessPeopleRevokeWorkloads({
  k8s, userId, instances = async() => [], conversationsOf = async() => [], clusterName = PERSON_PROJECT_CLUSTER,
}) {
  const uid = String(userId || '').trim();
  const workedFor = [];
  // Read before their pod stops, which is what ends them.
  const running = await conversationsOf(uid).catch(() => null) || [];
  const owner = personIdCanonical(uid);
  const userNs = personIdNamespace(uid);
  const scaledDown = [];
  const removedBindings = [];
  const unfinished = [];
  const scaleZero = async(ns, name) => {
    const at = `/apis/apps/v1/namespaces/${ ns }/deployments/${ name }`;

    try {
      const dep = await k8s(at).catch((e) => (accessPeopleIsStatus(e, 404) ? null : Promise.reject(e)));

      if (dep && Number(dep?.spec?.replicas ?? 1) !== 0) {
        await k8s(at, { method: 'PATCH', body: JSON.stringify({ spec: { replicas: 0 } }) });
        scaledDown.push(`${ ns }/${ name }`);
      }
    } catch {
      unfinished.push(`${ ns }/${ name }`);
    }
  };

  if (userNs) {
    await scaleZero(userNs, 'agent');
    await scaleZero(userNs, 'browser');
  }
  const allInstances = typeof instances === 'function' ? await instances().catch(() => void unfinished.push('their workspaces')) : instances;

  for (const inst of allInstances || []) {
    if (String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || '') !== owner) {
      continue;
    }
    const wsName = String(inst?.metadata?.labels?.['dev.rancher.io/workspace'] || inst?.metadata?.name || '');
    const wsNs = String(inst?.spec?.namespace || (wsName ? `dev-${ wsName }` : ''));

    if (wsNs && wsName) {
      await scaleZero(wsNs, `dev-${ wsName }`);
    }
  }
  // Remove user's workbench-user ClusterRoleBinding if present.
  const crbName = accessPeopleUserCrbName(uid);
  const deletedCrb = await k8s(`${ ACCESS_PEOPLE_CRB_API }/${ crbName }`, { method: 'DELETE' })
    .then(() => true)
    .catch((e) => (accessPeopleIsStatus(e, 404) ? false : Promise.reject(e)));

  if (deletedCrb) {
    removedBindings.push(`ClusterRoleBinding/${ crbName }`);
  }
  // One that is gone is done with.
  const failed = (what) => (e) => {
    if (!accessPeopleIsStatus(e, 404)) {
      unfinished.push(what);
    }

    return null;
  };
  // Workbench's roles in everybody's project, theirs too, and who works in theirs a viewer: Rancher asks these alone.
  const projects = (await k8s(`/apis/management.cattle.io/v3/namespaces/${ clusterName }/projects?labelSelector=${ encodeURIComponent(`dev.rancher.io/kind=${ PERSON_PROJECT_KIND }`) }`).catch(failed('their roles in people\'s projects')))?.items || [];

  for (const project of projects) {
    const projectId = project.metadata.name;
    const backingNamespace = personProjectBackingNamespace(project);
    const prtbs = (await k8s(`/apis/management.cattle.io/v3/namespaces/${ backingNamespace }/projectroletemplatebindings`).catch(failed(`the roles in project ${ projectId }`)))?.items || [];

    for (const role of projectMembersRolesOver({
      ownerUserId: project.metadata.labels?.['dev.rancher.io/user'], projectId, backingNamespace, prtbs, removed: new Set([uid]),
    })) {
      if (await projectMembersRoleTake(k8s, role).catch(failed(`${ role.userId === uid ? 'their' : `${ role.userId }'s` } role in project ${ projectId }`))) {
        removedBindings.push(`ProjectRoleTemplateBinding/${ backingNamespace }/${ role.name }`);
        if (role.userId === uid && role.kind === 'collaborator' && role.ownerUserId) {
          const theirs = (allInstances || []).filter((inst) => inst.metadata.labels?.['dev.rancher.io/owner'] === personIdCanonical(role.ownerUserId)).map((inst) => inst.metadata.name);

          workedFor.push({ ownerUserId: role.ownerUserId, ended: running.filter((c) => theirs.includes(c.workspace)).length });
        }
      }
    }
  }
  // Their agent's leave to run commands in workspaces, by its name whoever made it, and the pods their commands run in.
  for (const [what, api, resource, query, theirs] of [
    ['where their agent may run commands', 'rbac.authorization.k8s.io', 'rolebindings', '', (o) => o.metadata.name === `${ PERSON_POD_EXEC }-${ uid }`],
    ['the pods their commands run in', 'apps', 'deployments', `?labelSelector=${ encodeURIComponent(`dev.rancher.io/kind=${ COLLAB_EXEC_KIND },dev.rancher.io/user=${ uid }`) }`, () => true],
  ]) {
    for (const { metadata: { namespace, name } } of ((await k8s(`/apis/${ api }/v1/${ resource }${ query }`).catch(failed(what)))?.items || []).filter(theirs)) {
      if (await k8s(`/apis/${ api }/v1/namespaces/${ namespace }/${ resource }/${ name }`, { method: 'DELETE' }).then(() => true).catch(failed(`${ namespace }/${ name }`))) {
        removedBindings.push(`${ resource }/${ namespace }/${ name }`);
      }
    }
  }

  return {
    userId: uid, scaledDown, removedBindings, unfinished, workedFor,
  };
}

/** What an owner's bell says of `member`, a collaborator of theirs who lost their access to Workbench (Q82). */
export function accessPeopleLostNotice({
  member, name, ownerUserId, ended, at = new Date().toISOString(),
}) {
  const gone = `${ name } no longer has access to Workbench`;

  return {
    id:    `access-lost-${ member }-${ Date.parse(at) }`,
    kind:  'access-lost',
    member,
    owner: personIdCanonical(ownerUserId),
    at,
    text:  ended ? `${ gone }. Their ${ ended === 1 ? 'conversation' : `${ ended } conversations` } in your workspaces ended, and what they changed there stays.`
      : `${ gone }, so they are no longer in your workspaces.`,
  };
}

/** Remove a user's direct Workbench access (`DELETE /access/users/:id`) with self-lockout / last-admin protection. */
export async function accessPeopleRevokeUser({
  k8s, userId, actorUserId = '', actorName = '', reason = '', isAdmin = async() => false, adminCount = async() => 1, instances = async() => [], conversationsOf,
  tellOwners = async() => {},
}) {
  const uid = String(userId || '').trim();

  if (!personIdValid(uid)) {
    throw accessPeopleFail(400, `"${ uid }" is not a valid Rancher user id.`);
  }
  if (actorUserId && String(actorUserId) === uid) {
    throw accessPeopleFail(409, 'You cannot remove your own Workbench access.');
  }
  if (await isAdmin(uid)) {
    const count = await adminCount().catch(() => 1);

    throw accessPeopleFail(409, count <= 1
      ? 'Cannot remove the last administrator\'s Workbench access.'
      : 'Administrators always have Workbench access and cannot be removed here.');
  }
  const { unfinished, workedFor, ...result } = await accessPeopleRevokeWorkloads({
    k8s, userId: uid, instances, conversationsOf,
  });

  // Also of a removal that has to be finished: these roles are gone, and the next try finds none to tell of.
  await tellOwners(uid, workedFor.filter(({ ownerUserId }) => ownerUserId !== String(actorUserId)));
  // Who and why also of one still to finish: the sweep may be what finishes it, and it knows neither.
  const said = {
    removedBy: String(actorUserId), removedByName: String(actorName), removedReason: String(reason).trim(), ...(unfinished.length ? {} : { state: 'removed', removedAt: new Date().toISOString() }),
  };
  const kept = await accessPeoplePatchRecord(k8s, uid, said).then(() => true, () => false);

  if (unfinished.length) {
    throw accessPeopleFail(502, `Their access is removed, but this is still to be stopped or taken away: ${ unfinished.join(', ') }. Remove them again to finish.`);
  }
  if (!kept) {
    throw accessPeopleFail(502, 'Their access is removed, but that and the reason could not be saved. Remove them again to finish.');
  }

  return { ok: true, ...result };
}

/** Give a Rancher group Workbench access (`POST /access/groups`). */
export async function accessPeopleGrantGroup({
  k8s, groupId, displayName = '', hash,
}) {
  const gid = String(groupId || '').trim();

  if (!gid) {
    throw accessPeopleFail(400, 'Group id is required.');
  }
  const crbName = accessPeopleGroupCrbName(gid, hash);
  const body = accessPeopleCrbBody({
    name: crbName, kind: ACCESS_PEOPLE_KIND_GROUP, subjectKind: 'Group', subjectName: gid, displayName: displayName || gid,
  });

  await accessPeopleUpsertCrb(k8s, body);

  return {
    ok: true, id: gid, name: displayName || gid, crbName,
  };
}

/** Remove a Rancher group's Workbench access (`DELETE /access/groups/:id`) and trigger revocation sweep. */
export async function accessPeopleRevokeGroup({
  k8s, groupId, hash, sweepRevocations = null,
}) {
  const gid = String(groupId || '').trim();

  if (!gid) {
    throw accessPeopleFail(400, 'Group id is required.');
  }
  const { groupBindings } = await accessPeopleBindings(k8s);
  const match = groupBindings.find((g) => g.id === gid || g.crbName === gid);
  const crbName = match ? match.crbName : accessPeopleGroupCrbName(gid, hash);

  await k8s(`${ ACCESS_PEOPLE_CRB_API }/${ crbName }`, { method: 'DELETE' })
    .catch((e) => (accessPeopleIsStatus(e, 404) ? null : Promise.reject(e)));
  const swept = typeof sweepRevocations === 'function' ? await sweepRevocations().catch(() => null) : null;

  return {
    ok: true, id: match?.id || gid, crbName, ...(swept ? { swept } : {}),
  };
}

/** Replace the configured Rancher group for Workbench access (`PUT /people/group`). */
export async function accessPeopleSetGroup({
  k8s, groupId, displayName = '', hash, sweepRevocations = null,
}) {
  const gid = String(groupId || '').trim();

  if (!gid) {
    throw accessPeopleFail(400, 'Group id is required.');
  }
  const { groupBindings } = await accessPeopleBindings(k8s);
  const granted = await accessPeopleGrantGroup({
    k8s, groupId: gid, displayName, hash,
  });
  let replaced = false;

  for (const prev of groupBindings) {
    if (prev.crbName && prev.crbName !== granted.crbName) {
      await k8s(`${ ACCESS_PEOPLE_CRB_API }/${ prev.crbName }`, { method: 'DELETE' }).catch((e) => (accessPeopleIsStatus(e, 404) ? null : Promise.reject(e)));
      replaced = true;
    }
  }
  const swept = replaced && typeof sweepRevocations === 'function' ? await sweepRevocations().catch(() => null) : null;

  return { ...granted, ...(swept ? { swept } : {}) };
}

/** Remove every configured Rancher group for Workbench access (`DELETE /people/group`). */
export async function accessPeopleClearGroup({ k8s, sweepRevocations = null }) {
  const { groupBindings } = await accessPeopleBindings(k8s);
  const removed = [];

  for (const g of groupBindings) {
    if (g.crbName) {
      await k8s(`${ ACCESS_PEOPLE_CRB_API }/${ g.crbName }`, { method: 'DELETE' }).catch((e) => (accessPeopleIsStatus(e, 404) ? null : Promise.reject(e)));
      removed.push(g.id || g.crbName);
    }
  }
  const swept = typeof sweepRevocations === 'function' ? await sweepRevocations().catch(() => null) : null;

  return { ok: true, removed, ...(swept ? { swept } : {}) };
}

/** Stop one person's agent pod with a required reason (`POST /people/:id/stop-agent`). */
export async function accessPeopleStopAgent({
  k8s, userId, actorUserId = '', reason = '', record = null, audit = null,
}) {
  const uid = String(userId || '').trim();
  const why = String(reason || '').trim();

  if (!personIdValid(uid)) {
    throw accessPeopleFail(400, `"${ uid }" is not a valid Rancher user id.`);
  }
  if (!why) {
    throw accessPeopleFail(400, 'A non-empty reason is required to stop a person\'s agent.');
  }
  const podRef = String(record?.agentPod || '');
  const [ns, name] = podRef.includes('/') ? podRef.split('/') : [personIdNamespace(uid), 'agent'];
  const dep = await k8s(`/apis/apps/v1/namespaces/${ ns }/deployments/${ name }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
  let stopped = false;

  if (dep && Number(dep?.spec?.replicas ?? 1) !== 0) {
    await k8s(`/apis/apps/v1/namespaces/${ ns }/deployments/${ name }`, {
      method: 'PATCH',
      body:   JSON.stringify({ spec: { replicas: 0 } }),
    });
    stopped = true;
  }
  await accessPeoplePatchRecord(k8s, uid, {
    stoppedBy: actorUserId, stoppedReason: why, stoppedAt: new Date().toISOString(),
  }).catch(() => null);
  if (typeof audit === 'function') {
    audit({
      actor: actorUserId, targetOwner: personIdCanonical(uid), action: 'POST /people/:id/stop-agent', resource: `${ ns }/${ name }`, reason: why,
    });
  }

  return {
    ok: true, userId: uid, target: `${ ns }/${ name }`, stopped,
  };
}

/** Remove a removed person's kept data with a required reason (`DELETE /people/:id/data`). */
export async function accessPeopleRemoveData({
  k8s, userId, actorUserId = '', reason = '', record = null, isAdmin = async() => false, instances = async() => [], audit = null,
}) {
  const uid = String(userId || '').trim();
  const why = String(reason || '').trim();

  if (!personIdValid(uid)) {
    throw accessPeopleFail(400, `"${ uid }" is not a valid Rancher user id.`);
  }
  if (!why) {
    throw accessPeopleFail(400, 'A non-empty reason is required to remove a person\'s data.');
  }
  if (await isAdmin(uid) || record?.state === 'active') {
    throw accessPeopleFail(409, 'Remove this person\'s access before removing their data.');
  }
  const owner = personIdCanonical(uid);
  const removed = [];
  const allInstances = typeof instances === 'function' ? await instances() : (instances || []);

  for (const inst of allInstances || []) {
    if (String(inst?.metadata?.labels?.['dev.rancher.io/owner'] || '') !== owner) {
      continue;
    }
    const wsName = String(inst?.metadata?.name || '');

    if (wsName) {
      await k8s(`/apis/appsplus.io/v1alpha1/appinstances/${ wsName }`, { method: 'DELETE' }).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
      removed.push(`workspace/${ wsName }`);
    }
  }
  const userNs = personIdNamespace(uid);

  if (userNs) {
    await k8s(`/api/v1/namespaces/${ userNs }`, { method: 'DELETE' }).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
    removed.push(`namespace/${ userNs }`);
  }
  if (typeof audit === 'function') {
    audit({
      actor: actorUserId, targetOwner: owner, action: 'DELETE /people/:id/data', resource: userNs || uid, reason: why,
    });
  }

  return { ok: true, userId: uid, removed };
}

/** Remove one old copy from an adopted person's record (`DELETE /people/:id/old-copies/:kind`). */
export async function accessPeopleRemoveOldCopy({ k8s, userId, kind }) {
  const uid = String(userId || '').trim();
  const k = String(kind || '').trim();

  if (!personIdValid(uid)) {
    throw accessPeopleFail(400, `"${ uid }" is not a valid Rancher user id.`);
  }
  if (!/^[a-z0-9-]{1,40}$/.test(k)) {
    throw accessPeopleFail(400, `"${ k }" is not a valid old-copy kind.`);
  }
  const ns = personIdNamespace(uid);
  const url = `/api/v1/namespaces/${ ns }/configmaps/${ PERSON_ID_RECORD }`;
  const cm = await k8s(url).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

  if (cm?.data?.[PERSON_RECORD_KEY]) {
    const parsed = JSON.parse(cm.data[PERSON_RECORD_KEY]);
    const prev = Array.isArray(parsed.oldCopiesRemoved) ? parsed.oldCopiesRemoved : [];
    const next = { ...parsed, oldCopiesRemoved: [...new Set([...prev, k])] };

    await k8s(url, {
      method: 'PUT',
      body:   JSON.stringify({ ...cm, data: { ...(cm.data || {}), [PERSON_RECORD_KEY]: `${ JSON.stringify(next, null, 2) }\n` } }),
    });
  }

  return { ok: true, userId: uid, kind: k };
}

/**
 * S18 periodic revocation sweep (60 s interval + immediate on group removal):
 * scales down workloads and removes Workbench bindings for any user who no longer has Workbench access: `hasAccess`
 * answers false. Null, or a failure, is what could not be told.
 */
export async function accessPeopleRevocationSweep({
  k8s, records = [], hasAccess = async() => true, instances = async() => [], conversationsOf, tellOwners = async() => {}, log = () => {},
}) {
  const revoked = [];
  const untold = [];
  let checked = 0;

  for (const rec of records || []) {
    const uid = String(rec?.userId || '').trim();

    if (!uid) {
      continue;
    }
    checked += 1;
    const allowed = await hasAccess(uid).catch(() => null);

    if (allowed !== false) {
      untold.push(...(allowed === null ? [uid] : []));
      continue;
    }
    const res = await accessPeopleRevokeWorkloads({
      k8s, userId: uid, instances, conversationsOf,
    });

    // Recorded last, and only once all of it is stopped: the next sweep looks at active people alone.
    if (rec.state === 'active' && !res.unfinished.length) {
      await accessPeoplePatchRecord(k8s, uid, { state: 'removed', removedAt: new Date().toISOString() }).catch(() => null);
    }

    if (res.scaledDown.length || res.removedBindings.length || rec.state === 'active') {
      revoked.push(res);
      log(`revoked ${ uid }: scaled=${ res.scaledDown.join(',') || 'none' } bindings=${ res.removedBindings.join(',') || 'none' }`);
    }
  }

  // Last, when it is known who of the owners lost theirs in the same sweep: those are told nothing.
  for (const { userId, workedFor } of revoked) {
    await tellOwners(userId, workedFor.filter(({ ownerUserId }) => !revoked.some((r) => r.userId === ownerUserId)));
  }
  if (untold.length) {
    log(`whether ${ untold.join(', ') } may still use Workbench could not be told, so they keep what they have until the next look`);
  }

  return { checked, revoked };
}

/** Search Rancher users by query substring (`GET /access/rancher-users?q=`). */
export function accessPeopleSearchRancherUsers({ users = [], query = '', limit = 25 }) {
  const q = String(query || '').trim().toLowerCase();
  const max = Math.max(1, Math.min(100, Number(limit) || 25));
  const out = [];

  for (const u of users || []) {
    const id = String(u?.metadata?.name || '');

    if (!id || accessPeopleIsSystemAccount(u)) {
      continue;
    }
    const username = String(u?.username || '');
    const displayName = String(u?.displayName || u?.name || username || id);

    if (q && ![id, username, displayName].some((f) => f.toLowerCase().includes(q))) {
      continue;
    }
    out.push({
      id, username, displayName, enabled: u?.enabled !== false,
    });
    if (out.length >= max) {
      break;
    }
  }

  return { users: out };
}

/** Search Rancher groups by query substring (`GET /access/rancher-groups?q=`). */
export function accessPeopleSearchRancherGroups({ groups = [], query = '', limit = 25 }) {
  const q = String(query || '').trim().toLowerCase();
  const max = Math.max(1, Math.min(100, Number(limit) || 25));
  const out = [];

  for (const g of groups || []) {
    const id = String(g?.id || g?.metadata?.name || '');

    if (!id) {
      continue;
    }
    const name = String(g?.name || g?.displayName || id);
    const provider = String(g?.provider || (id.includes('://') ? id.split('://')[0] : 'local'));

    if (q && ![id, name, provider].some((f) => f.toLowerCase().includes(q))) {
      continue;
    }
    out.push({
      id, name, provider, detail: provider,
    });
    if (out.length >= max) {
      break;
    }
  }

  return { groups: out };
}

/** Restore a removed Rancher user's Workbench access (`POST /people/:id/restore`): bind `workbench-user` and ensure their project (`workbench-owner` only). */
export async function accessPeopleRestoreUser(opts) {
  return accessPeopleGrantUser(opts);
}

/**
 * Filter a `/registrar` response so non-admins see their own workspaces plus non-private workspaces
 * shared with them via Rancher project membership (`collaborator` / `viewer`), never unowned,
 * private (N3.2), or other users' unshared workspaces.
 */
export function accessPeopleFilterRegistrar(doc, {
  caller = null, person = null, memberships = null, ownerNames = null, users = [], records = [],
} = {}) {
  if (caller?.admin === true) {
    return doc;
  }
  const mine = new Set([person?.owner, caller?.owner, ...(caller?.names || [])].filter(Boolean));
  const namesMap = ownerNames instanceof Map ? ownerNames : ((users?.length || records?.length) ? accessPeopleOwnerDisplayNames({ users, records }) : null);
  const workspaces = [];

  for (const ws of doc?.workspaces || []) {
    const wsOwner = String(ws?.owner || '').trim();

    if (!wsOwner) {
      continue;
    }
    if (mine.has(wsOwner)) {
      workspaces.push(ws);
      continue;
    }
    if (!memberships || ws?.preview === true || ws?.app === 'rancher-share') {
      continue;
    }
    const shareRole = projectMembersCallerRole({ caller, workspace: ws, memberships });

    if (shareRole !== 'collaborator' && shareRole !== 'viewer') {
      continue;
    }
    const entry = memberships?.byOwner?.get(wsOwner) || memberships?.byOwnerUserId?.get(wsOwner) || null;

    // An administrator's reason is said to those who may start it again, and a viewer may not.
    const { pausedBy, ...row } = ws;

    workspaces.push({
      ...row,
      ...(pausedBy && shareRole === 'collaborator' ? { pausedBy } : {}),
      shareRole,
      ownerDisplayName: accessPeopleResolveOwnerDisplayName(wsOwner, { users, records, map: namesMap }),
      ownerRemoved:     entry?.ownerState === 'removed',
    });
  }

  return { ...doc, workspaces };
}

/** Self-check answer for `GET /access/check` (available to any authenticated Rancher user). */
export function accessPeopleCheck({ caller, record = null, groupName = '' }) {
  const authenticated = Boolean(caller && caller.class !== 'unproven');
  const admin = caller?.admin === true;
  const access = authenticated && (admin || caller?.user === true || caller?.class === 'service');
  const userId = String(caller?.username || record?.userId || '');
  const owner = String((caller?.names || [])[0] || record?.owner || (userId ? personIdCanonical(userId) : ''));

  return {
    authenticated,
    allowed:   access,
    access,
    admin,
    userId,
    owner,
    removed:   !access && record?.state === 'removed',
    groupName: String(groupName || record?.groupName || ''),
    accessVia: admin ? 'admin' : access ? (record?.state === 'active' ? 'direct' : 'group') : 'none',
  };
}
