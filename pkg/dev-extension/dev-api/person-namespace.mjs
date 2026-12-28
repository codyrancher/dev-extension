// A person's private namespace and the one Rancher token their workspaces run on (multi-user P1.6, spec 2.2 and S6).
//
// Until P1.6 every workspace's `.env` and `.kube/config` held a non-expiring Rancher token of its owner's, on a disk
// every workspace pod mounts. Now the person has one token, kept in a Secret of their own private namespace,
// `dev-u-<Rancher user id>/workspace-token`, and a workspace's commands ask external-services-api for it when they need
// it (ext-api/credential-service.mjs). The namespace is in no project, so no project role reaches it (S16); phase 2
// puts the person's other private things beside the token.
//
// Who reads it: external-services-api's account, through a Role here that grants `get` on that one Secret by name and
// nothing else, bound to that account in this namespace alone. So the service reads a named person's token and
// cannot list anybody's (S18's shape). dev-api writes it, as the cluster's own service; whose token it is, and that
// the writer may hand it over, is the caller's to check before it calls in here (dev-api/server.mjs).
//
// Phase 2 (plan 2.1) keeps the person's secret store and person record here too. The same Role then lets the service
// `get` the store and the record, each by name. A second Role, `person-reader`, is the person's own: bound to their
// Rancher user, it lets their page get, list and watch the ConfigMaps here (their layout, later their hooks), get their
// store by name and open their browser's desktop, and nothing else. Nobody else is bound to either (S25), and neither
// grants a write of an object: every one here is dev-api's, made after its own check.
//
// What needs dev-api's ClusterRole (api.ts): `create` on namespaces; `create` on Roles; `get` and `update` on these
// Roles and RoleBindings by name, and `create` and `delete` on RoleBindings. `update` on Secrets comes with its `edit`
// binding. No `escalate` or `bind`: it holds every right the two Roles grant (tests/multiuser-p2-dev-api-rbac.test.mjs).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `personNamespace` or
// `PERSON_NAMESPACE_`. The apiserver is handed in (`k8s(path, init)`, throwing with `status`), as everywhere else.
import {
  personIdNamespace, PERSON_ID_TOKEN_SECRET, PERSON_ID_TOKEN_SHAPE, PERSON_ID_STORE_SECRET, PERSON_ID_RECORD,
} from '../person-id.mjs';

/**
 * The Role, and its binding, that let external-services-api read the token, the store and the record, each by name.
 * Named for the first of them, which was all it read in phase 1; renaming it would leave the old one behind.
 */
export const PERSON_NAMESPACE_READER = 'workspace-token-reader';
/** The Role, and its binding, that let the person themselves read here (plan 2.1). */
export const PERSON_NAMESPACE_PERSON_READER = 'person-reader';
/**
 * Their browser's desktop as its address names it (person-browser.mjs, `desktopPath`): the apiserver holds a Role's
 * `resourceNames` against the path's own text, scheme and port included. No other port or service opens with it.
 */
export const PERSON_NAMESPACE_DESKTOP = 'http:browser:3000';
/** What a private namespace says it is. Phase 2's person record finds it by the same labels. */
export const PERSON_NAMESPACE_KIND = 'person';
/** The Secret's kind label. */
export const PERSON_NAMESPACE_TOKEN_KIND = 'workspace-token';
/** Rancher's project annotation: a namespace carrying it is in a project, where the project's members can read it. */
const PERSON_NAMESPACE_PROJECT = 'field.cattle.io/projectId';
/** A label value: an owner name longer than a label allows is kept in an annotation only. */
const PERSON_NAMESPACE_LABEL_VALUE = /^[A-Za-z0-9]([A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/;

function personNamespaceLabels(kind, userId, owner) {
  return {
    'dev.rancher.io/kind': kind,
    'dev.rancher.io/user': userId,
    ...(PERSON_NAMESPACE_LABEL_VALUE.test(owner) ? { 'dev.rancher.io/owner': owner } : {}),
  };
}

/**
 * The objects of user `userId`'s private namespace, as written: the namespace (no project); the Role and RoleBinding
 * letting `reader` (`{ namespace, name }`, external-services-api's ServiceAccount) `get` the token, the store and the
 * record; and the Role and RoleBinding letting the user read here. Throws for something that is not a user id.
 */
export function personNamespaceObjects({ userId, owner = '', reader }) {
  const namespace = personIdNamespace(userId);

  if (!namespace) {
    throw Object.assign(new Error(`"${ userId }" is not a Rancher user id, so it has no private namespace.`), { status: 400 });
  }
  const labels = personNamespaceLabels(PERSON_NAMESPACE_KIND, userId, owner);

  return {
    namespace: {
      apiVersion: 'v1',
      kind:       'Namespace',
      metadata:   { name: namespace, labels, annotations: { 'dev.rancher.io/owner-name': owner } },
    },
    role: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'Role',
      metadata:   { namespace, name: PERSON_NAMESPACE_READER, labels },
      rules:      [{
        apiGroups: [''], resourceNames: [PERSON_ID_TOKEN_SECRET, PERSON_ID_STORE_SECRET], resources: ['secrets'], verbs: ['get'],
      }, {
        apiGroups: [''], resourceNames: [PERSON_ID_RECORD], resources: ['configmaps'], verbs: ['get'],
      }],
    },
    roleBinding: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'RoleBinding',
      metadata:   { namespace, name: PERSON_NAMESPACE_READER, labels },
      roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: PERSON_NAMESPACE_READER },
      subjects:   [{ kind: 'ServiceAccount', name: reader.name, namespace: reader.namespace }],
    },
    // `kind: User` and the user id: the name Rancher impersonates the person as when their page reads through it.
    // The store by name and not every Secret, because the workspace token is here too, and it is the agent's to use.
    personRole: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'Role',
      metadata:   { namespace, name: PERSON_NAMESPACE_PERSON_READER, labels },
      rules:      [{
        apiGroups: [''], resources: ['configmaps'], verbs: ['get', 'list', 'watch'],
      }, {
        apiGroups: [''], resourceNames: [PERSON_ID_STORE_SECRET], resources: ['secrets'], verbs: ['get'],
      }, {
        apiGroups: [''], resourceNames: [PERSON_NAMESPACE_DESKTOP], resources: ['services/proxy'], verbs: ['get', 'create'],
      }],
    },
    personRoleBinding: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'RoleBinding',
      metadata:   { namespace, name: PERSON_NAMESPACE_PERSON_READER, labels },
      roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: PERSON_NAMESPACE_PERSON_READER },
      subjects:   [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: userId }],
    },
  };
}

/** The token's Secret, as written: the token, the Rancher it answers on, and when it was kept. */
export function personNamespaceTokenSecret({
  userId, owner = '', token, rancher = '', at = new Date().toISOString(),
}) {
  const b64 = (text) => Buffer.from(String(text), 'utf8').toString('base64');

  return {
    apiVersion: 'v1',
    kind:       'Secret',
    type:       'Opaque',
    metadata:   {
      namespace: personIdNamespace(userId), name: PERSON_ID_TOKEN_SECRET, labels: personNamespaceLabels(PERSON_NAMESPACE_TOKEN_KIND, userId, owner), annotations: { 'dev.rancher.io/kept-at': at },
    },
    data: { token: b64(token), rancher: b64(rancher) },
  };
}

function personNamespaceCanon(value) {
  if (Array.isArray(value)) {
    return `[${ value.map(personNamespaceCanon).join(',') }]`;
  }
  if (value && typeof value === 'object') {
    return `{${ Object.keys(value).sort().map((k) => `${ JSON.stringify(k) }:${ personNamespaceCanon(value[k]) }`).join(',') }}`;
  }

  return JSON.stringify(value ?? null);
}

/** A GET that answers null for 404. */
async function personNamespaceGet(k8s, path) {
  return k8s(path).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
}

/** A create that answers false when somebody made it first (409), which the caller then reads and checks. */
async function personNamespaceCreate(k8s, path, body) {
  return k8s(path, { method: 'POST', body: JSON.stringify(body) }).then(() => true, (e) => (e?.status === 409 ? false : Promise.reject(e)));
}

/**
 * The namespace and both readers' Roles and bindings, made or put right. Refuses a namespace of that name that is in a
 * project or says it is somebody else's: a token written there could be read by the project's members. Answers
 * `{ namespace, wrote }`, `wrote` naming what it had to write ([] when all was in place).
 */
export async function personNamespaceEnsure({
  k8s, userId, owner = '', reader,
}) {
  const objects = personNamespaceObjects({ userId, owner, reader });
  const name = objects.namespace.metadata.name;
  const wrote = [];
  let held = await personNamespaceGet(k8s, `/api/v1/namespaces/${ name }`);

  if (!held && await personNamespaceCreate(k8s, '/api/v1/namespaces', objects.namespace)) {
    wrote.push('namespace');
  } else {
    // There already, or made by another call between the read and the create: checked the same either way.
    held ||= await personNamespaceGet(k8s, `/api/v1/namespaces/${ name }`);
    if (held?.metadata?.annotations?.[PERSON_NAMESPACE_PROJECT]) {
      throw Object.assign(new Error(`${ name } is in a project (${ held.metadata.annotations[PERSON_NAMESPACE_PROJECT] }), where its members could read a token; nothing is kept there.`), { status: 409 });
    } else if (held?.metadata?.labels?.['dev.rancher.io/user'] !== userId) {
      throw Object.assign(new Error(`${ name } is there and is not marked as ${ userId }'s private namespace; nothing is kept there.`), { status: 409 });
    }
  }

  const rbac = `/apis/rbac.authorization.k8s.io/v1/namespaces/${ name }`;
  // Compared with keys sorted: the apiserver hands a rule's keys back in its own order.
  const same = (a, b) => personNamespaceCanon(a) === personNamespaceCanon(b);

  // Each Role before its binding, so nobody is ever bound to a Role that is not there yet.
  for (const [kind, plural, body, fields] of [
    ['role', 'roles', objects.role, ['rules']],
    ['roleBinding', 'rolebindings', objects.roleBinding, ['roleRef', 'subjects']],
    ['personRole', 'roles', objects.personRole, ['rules']],
    ['personRoleBinding', 'rolebindings', objects.personRoleBinding, ['roleRef', 'subjects']],
  ]) {
    const at = `${ rbac }/${ plural }/${ body.metadata.name }`;
    let was = await personNamespaceGet(k8s, at);

    if (!was && await personNamespaceCreate(k8s, `${ rbac }/${ plural }`, body)) {
      wrote.push(kind);
      continue;
    }
    was ||= await personNamespaceGet(k8s, at);
    if (!fields.every((field) => same(was?.[field], body[field]))) {
      // A binding's roleRef cannot change in place; it never differs unless somebody edited it, and then it is replaced.
      if (plural === 'rolebindings' && !same(was.roleRef, body.roleRef)) {
        await k8s(at, { method: 'DELETE' });
        await k8s(`${ rbac }/${ plural }`, { method: 'POST', body: JSON.stringify(body) });
      } else {
        await k8s(at, { method: 'PUT', body: JSON.stringify({ ...body, metadata: { ...body.metadata, resourceVersion: was.metadata?.resourceVersion } }) });
      }
      wrote.push(kind);
    }
  }

  return { namespace: name, wrote };
}

/** The kept token of user `userId`: `{ token, rancher, at }`, or null when none is kept (or it is not a token's shape). */
export async function personNamespaceTokenRead({ k8s, userId }) {
  const namespace = personIdNamespace(userId);

  if (!namespace) {
    return null;
  }
  const secret = await personNamespaceGet(k8s, `/api/v1/namespaces/${ namespace }/secrets/${ PERSON_ID_TOKEN_SECRET }`);
  const text = (key) => (secret?.data?.[key] ? Buffer.from(secret.data[key], 'base64').toString('utf8').trim() : '');
  const token = text('token');

  return PERSON_ID_TOKEN_SHAPE.test(token) ? { token, rancher: text('rancher'), at: secret?.metadata?.annotations?.['dev.rancher.io/kept-at'] || '' } : null;
}

/**
 * Keep `token` (answering on `rancher`) as user `userId`'s workspace token: the namespace and its Role made first, then
 * the Secret written when it says anything else. Answers `{ namespace, changed }`. The caller has proven the person is
 * `userId` and the token theirs; nothing here can.
 */
export async function personNamespaceTokenWrite({
  k8s, userId, owner = '', token, rancher = '', reader, now = () => new Date().toISOString(),
}) {
  if (!PERSON_ID_TOKEN_SHAPE.test(String(token || ''))) {
    throw Object.assign(new Error('That is not a Rancher token, so it is not kept.'), { status: 400 });
  }
  const { namespace } = await personNamespaceEnsure({
    k8s, userId, owner, reader,
  });
  const body = personNamespaceTokenSecret({
    userId, owner, token, rancher, at: now(),
  });
  const path = `/api/v1/namespaces/${ namespace }/secrets`;
  const was = await personNamespaceGet(k8s, `${ path }/${ PERSON_ID_TOKEN_SECRET }`);

  if (!was) {
    await k8s(path, { method: 'POST', body: JSON.stringify(body) });

    return { namespace, changed: true };
  }
  if (was.data?.token === body.data.token && was.data?.rancher === body.data.rancher) {
    return { namespace, changed: false };
  }
  await k8s(`${ path }/${ PERSON_ID_TOKEN_SECRET }`, { method: 'PUT', body: JSON.stringify({ ...body, metadata: { ...body.metadata, resourceVersion: was.metadata?.resourceVersion } }) });

  return { namespace, changed: true };
}
