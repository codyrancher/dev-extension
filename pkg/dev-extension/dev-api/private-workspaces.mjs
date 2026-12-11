// The private workspace kind (multi-user phase 3, P3.10; designs/multi-user/phase3-plan.md 2.9, spec 2.8, N3.1, N3.4).
//
// A private workspace is a folder in its person's home and a record in their namespace, and nothing else: no
// namespace, pod, tools or AppInstance of its own. Its tree is `<home>/<name>/work`, which the person's agent pod sees
// at `/workspace/<name>/work`. Its conversations run in that pod, in that folder, with no shell prefix, since there is
// no workspace pod to tunnel into, and their ids are `h-<name>-<n>` (conversation-id.mjs), which never read as a
// workspace's. The first is `hooks`, made when the person's pod starts and listed by nothing until hooks ship
// (design 3.7).
//
// Only its person reaches one: the record is read in the caller's own namespace, never across namespaces, whoever
// the caller is.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `privateWorkspace` or
// `PRIVATE_WORKSPACE_`.
import { personIdNamespace } from '../person-id.mjs';

/** The label every record carries, and what lists them. */
export const PRIVATE_WORKSPACE_KIND = { key: 'dev.rancher.io/kind', value: 'private-workspace' };
/** The hooks workspace, the one every person has. */
export const PRIVATE_WORKSPACE_HOOKS = 'hooks';
/** A record's name is `workspace-<name>`. */
export const PRIVATE_WORKSPACE_PREFIX = 'workspace-';

/** A name as a workspace's is: a Kubernetes name of up to 40 characters, which also fits the id's `h-<name>`. */
const PRIVATE_WORKSPACE_NAME = /^[a-z0-9]([-a-z0-9]{0,38}[a-z0-9])?$/;

function privateWorkspaceFail(status, message) {
  return Object.assign(new Error(message), { status });
}

/** The name, or '' for one that is not a private workspace's. */
export function privateWorkspaceName(name) {
  const text = String(name ?? '');

  return PRIVATE_WORKSPACE_NAME.test(text) ? text : '';
}

/** The tree as the person's agent pod sees it. */
export function privateWorkspaceTree(name) {
  return `/workspace/${ name }/work`;
}

/** The record of `name` for Rancher user `userId`: a ConfigMap in their namespace. Null for a name or user that is not one. */
export function privateWorkspaceBody(userId, name, at = new Date().toISOString()) {
  const namespace = personIdNamespace(String(userId || ''));

  if (!namespace || !privateWorkspaceName(name)) {
    return null;
  }

  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace,
      name:   `${ PRIVATE_WORKSPACE_PREFIX }${ name }`,
      labels: { [PRIVATE_WORKSPACE_KIND.key]: PRIVATE_WORKSPACE_KIND.value, 'app.kubernetes.io/managed-by': 'dev-api' },
    },
    data: { name, tree: privateWorkspaceTree(name), made: at },
  };
}

/**
 * `userId`'s private workspaces, `[{ name, tree, made }]` by name, from a list of ConfigMaps: only records in their
 * own namespace, with the label, named for the name they hold. Anything else in the list is nobody's here.
 */
export function privateWorkspaceList(items, userId) {
  const namespace = personIdNamespace(String(userId || ''));

  if (!namespace) {
    return [];
  }

  return (items || []).filter((c) => c?.metadata?.namespace === namespace && c.metadata.labels?.[PRIVATE_WORKSPACE_KIND.key] === PRIVATE_WORKSPACE_KIND.value)
    .map((c) => ({ name: privateWorkspaceName(c.data?.name), record: String(c.metadata.name || ''), made: String(c.data?.made || '') }))
    .filter((w) => w.name && w.record === `${ PRIVATE_WORKSPACE_PREFIX }${ w.name }`)
    .map(({ name, made }) => ({ name, tree: privateWorkspaceTree(name), made }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Where `userId`'s records are listed: their own namespace, by the label. '' for someone with no namespace. */
export function privateWorkspaceListPath(userId) {
  const namespace = personIdNamespace(String(userId || ''));

  return namespace ? `/api/v1/namespaces/${ namespace }/configmaps?labelSelector=${ encodeURIComponent(`${ PRIVATE_WORKSPACE_KIND.key }=${ PRIVATE_WORKSPACE_KIND.value }`) }` : '';
}

/**
 * The private workspace a `POST /conversations` body asks for, '' for none; a 400 for a name that is not one, or for a
 * body that names a workspace too.
 */
export function privateWorkspaceAsked(body) {
  const asked = body && typeof body === 'object' ? body.private : undefined;

  if (asked === undefined || asked === null || asked === '') {
    return '';
  }
  const name = privateWorkspaceName(asked);

  if (!name) {
    throw privateWorkspaceFail(400, `"${ String(asked).slice(0, 60) }" is not a private workspace's name.`);
  }
  if (body.workspace) {
    throw privateWorkspaceFail(400, 'A conversation is a workspace\'s or a private workspace\'s, not both.');
  }

  return name;
}

/** Whether `id` is a conversation of private workspace `name` as sessions.sh makes one: `h-<name>[_<location>]-<n>`. */
export function privateWorkspaceOwnsId(name, id) {
  const text = String(id || '');
  const base = `h-${ name }`;

  return !!privateWorkspaceName(name) && text.startsWith(base) && /^(_[a-z0-9]([a-z0-9-]*[a-z0-9])?)?-\d+$/.test(text.slice(base.length));
}
