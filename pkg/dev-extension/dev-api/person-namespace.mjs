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
// What needs dev-api's ClusterRole: `create` on namespaces (held), `get`, `create` and `update` on Roles and
// RoleBindings, and `update` on Secrets (handoffs/p1-6.md).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `personNamespace` or
// `PERSON_NAMESPACE_`. The apiserver is handed in (`k8s(path, init)`, throwing with `status`), as everywhere else.
import {
  personIdNamespace, PERSON_ID_TOKEN_SECRET, PERSON_ID_TOKEN_SHAPE,
} from '../person-id.mjs';

/** The Role, and its binding, that let external-services-api read the token and only the token. */
export const PERSON_NAMESPACE_READER = 'workspace-token-reader';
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
 * The objects of user `userId`'s private namespace, as written: the namespace (no project), and the Role and
 * RoleBinding letting `reader` (`{ namespace, name }`, external-services-api's ServiceAccount) `get` the token.
 * Throws for something that is not a user id.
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
        apiGroups: [''], resourceNames: [PERSON_ID_TOKEN_SECRET], resources: ['secrets'], verbs: ['get'],
      }],
    },
    roleBinding: {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind:       'RoleBinding',
      metadata:   { namespace, name: PERSON_NAMESPACE_READER, labels },
      roleRef:    { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: PERSON_NAMESPACE_READER },
      subjects:   [{ kind: 'ServiceAccount', name: reader.name, namespace: reader.namespace }],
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

/**
 * The namespace and the reader's Role and binding, made or put right. Refuses a namespace of that name that is in a
 * project or says it is somebody else's: a token written there could be read by the project's members. Answers
 * `{ namespace, wrote }`, `wrote` naming what it had to write ([] when all was in place).
 */
export async function personNamespaceEnsure({
  k8s, userId, owner = '', reader,
}) {
  const objects = personNamespaceObjects({ userId, owner, reader });
  const name = objects.namespace.metadata.name;
  const wrote = [];
  const held = await personNamespaceGet(k8s, `/api/v1/namespaces/${ name }`);

  if (!held) {
    await k8s('/api/v1/namespaces', { method: 'POST', body: JSON.stringify(objects.namespace) });
    wrote.push('namespace');
  } else if (held.metadata?.annotations?.[PERSON_NAMESPACE_PROJECT]) {
    throw Object.assign(new Error(`${ name } is in a project (${ held.metadata.annotations[PERSON_NAMESPACE_PROJECT] }), where its members could read a token; nothing is kept there.`), { status: 409 });
  } else if (held.metadata?.labels?.['dev.rancher.io/user'] !== userId) {
    throw Object.assign(new Error(`${ name } is there and is not marked as ${ userId }'s private namespace; nothing is kept there.`), { status: 409 });
  }

  const rbac = `/apis/rbac.authorization.k8s.io/v1/namespaces/${ name }`;
  // Compared with keys sorted: the apiserver hands a rule's keys back in its own order.
  const same = (a, b) => personNamespaceCanon(a) === personNamespaceCanon(b);

  for (const [kind, plural, body, fields] of [['role', 'roles', objects.role, ['rules']], ['roleBinding', 'rolebindings', objects.roleBinding, ['roleRef', 'subjects']]]) {
    const was = await personNamespaceGet(k8s, `${ rbac }/${ plural }/${ PERSON_NAMESPACE_READER }`);

    if (!was) {
      await k8s(`${ rbac }/${ plural }`, { method: 'POST', body: JSON.stringify(body) });
      wrote.push(kind);
    } else if (!fields.every((field) => same(was[field], body[field]))) {
      // A binding's roleRef cannot change in place; it never differs unless somebody edited it, and then it is replaced.
      if (kind === 'roleBinding' && !same(was.roleRef, body.roleRef)) {
        await k8s(`${ rbac }/${ plural }/${ PERSON_NAMESPACE_READER }`, { method: 'DELETE' });
        await k8s(`${ rbac }/${ plural }`, { method: 'POST', body: JSON.stringify(body) });
      } else {
        await k8s(`${ rbac }/${ plural }/${ PERSON_NAMESPACE_READER }`, { method: 'PUT', body: JSON.stringify({ ...body, metadata: { ...body.metadata, resourceVersion: was.metadata?.resourceVersion } }) });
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
