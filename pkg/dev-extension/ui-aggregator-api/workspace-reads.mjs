// The workspace list and the workspaces' statuses as resources of the group (step C3): the first of
// the page's reads of dev-api to move behind ui-aggregator-api, and the most read.
//
//   GET /apis/<group>/<version>/workspaces                        every workspace, from dev-api's /registrar
//   GET /apis/<group>/<version>/namespaces/dev-<name>/workspaces  the one in that namespace
//   GET /apis/<group>/<version>/namespaces/dev-<name>/workspaces/<name>
//   the same three for `workspacestatuses`, from dev-api's /workspaces/status
//
// Both are namespaced, in the workspace's own `dev-<name>`, as C2's workspaces/scale is, so a role in a
// workspace's namespace can grant reading it as one grants scaling it; the page lists across namespaces.
// The apiserver authorizes the person (`list workspaces.<group>`, or `get` with a name) before it
// forwards anything, and the answer is dev-api's, read over HTTP as this caller (dev-api.mjs).
//
// The shapes keep dev-api's documents whole, so the page translates nothing but the envelope: a List
// whose `items` are one object per workspace with `metadata.name` and `metadata.namespace`, and dev-api's
// row (or status, with its rev, gen and error) as the object's `status`, since all of it is observed
// and none of it can be written here. What dev-api says about the document rather than about any one
// workspace - the registrar's rev, changedAt and checkedAt; the statuses' at, checkedAt, holder and
// error, and since step 9 the stored stages of workspaces that have gone - is the List's `metadata`.
// No resourceVersion: dev-api's rev starts again when it restarts, and a resourceVersion that can go
// backwards would mislead a client that keeps one.
//
// Read-only and unwatchable on purpose (discovery says get and list, documents.mjs): a write is 405, a
// watch is 405, and a selector this cannot honour is a 400 rather than an answer that ignored it.

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_WORKSPACES, UI_AGG_WORKSPACE_KIND, UI_AGG_STATUSES, UI_AGG_STATUS_KIND, UI_AGG_WORKSPACE_PREFIX,
} from './names.mjs';
import { uiAggStatus } from './documents.mjs';
import { uiAggOwnerName } from './owner-name.mjs';

const UI_AGG_READ_PATH = new RegExp(`^/apis/${ UI_AGG_GROUP.replace(/\./g, '\\.') }/${ UI_AGG_VERSION }(?:/namespaces/([^/]+))?/(${ UI_AGG_WORKSPACES }|${ UI_AGG_STATUSES })(?:/([^/]+))?/?$`);

/** Each resource: what it is called, its kind, dev-api's path, and how to read dev-api's answer. */
const UI_AGG_READS = {
  [UI_AGG_WORKSPACES]: {
    kind:  UI_AGG_WORKSPACE_KIND,
    path:  '/registrar',
    rows:  (doc) => (Array.isArray(doc?.workspaces) ? doc.workspaces.map((row) => [row?.name, row]) : null),
    about: (doc) => ({ rev: Number(doc.rev) || 0, changedAt: String(doc.changedAt || ''), checkedAt: String(doc.checkedAt || '') }),
  },
  [UI_AGG_STATUSES]: {
    kind:  UI_AGG_STATUS_KIND,
    path:  '/workspaces/status',
    rows:  (doc) => (doc?.statuses && typeof doc.statuses === 'object' ? Object.entries(doc.statuses) : null),
    // `stages` (step 9): the stored stage of each workspace that has gone, as dev-api's document has it.
    about: (doc) => ({
      at: String(doc.at || ''), checkedAt: String(doc.checkedAt || ''), holder: String(doc.holder || ''), error: String(doc.error || ''), ...(doc.stages ? { stages: doc.stages } : {}),
    }),
  },
};

/** The resource, namespace and name a path addresses, when it is one of these; else null. */
export function uiAggReadTarget(path) {
  const match = UI_AGG_READ_PATH.exec(String(path || ''));

  if (!match) {
    return null;
  }
  const decode = (part) => {
    try {
      return decodeURIComponent(part || '');
    } catch {
      return part || '';
    }
  };

  return { resource: match[2], namespace: decode(match[1]), name: decode(match[3]) };
}

/** A creation time as Kubernetes writes one (no fraction), or nothing when there is none to give. */
function uiAggCreated(at) {
  const t = Date.parse(at || '');

  return Number.isFinite(t) ? { creationTimestamp: new Date(t).toISOString().replace(/\.\d+Z$/, 'Z') } : {};
}

/**
 * dev-api's document as the resource's List, or null when it is not the document it should be. A
 * workspace's namespace is the one its row names, else `dev-<name>`, as everything else finds it.
 */
export function uiAggReadList(resource, doc) {
  const read = UI_AGG_READS[resource];
  const rows = read?.rows(doc);

  if (!rows) {
    return null;
  }
  const items = rows.filter(([name]) => typeof name === 'string' && name).map(([name, row]) => ({
    kind:       read.kind,
    apiVersion: UI_AGG_GROUP_VERSION,
    metadata:   {
      name, namespace: String(row?.namespace || `${ UI_AGG_WORKSPACE_PREFIX }${ name }`), ...(resource === UI_AGG_WORKSPACES ? uiAggCreated(row?.createdAt) : {}),
    },
    status: row,
  }));

  return {
    kind: `${ read.kind }List`, apiVersion: UI_AGG_GROUP_VERSION, metadata: read.about(doc), items,
  };
}

/** Canonical owner names that belong to `identity` (never empty/unowned). */
export function uiAggCallerOwners(id) {
  const u = String(id?.user?.username || '').trim();
  const ps = (id?.user?.extra?.principalid || []).map((p) => String(p || '').trim()).filter(Boolean);

  return new Set([...(u ? [`local://${ u }`] : []), ...ps].map(uiAggOwnerName));
}

const uiAggOwns = (owners, row) => {
  const o = String(row?.owner || '').trim();

  return !!o && owners.has(o);
};

/** Narrow a workspace or status List to the caller's own workspaces (never unowned or another person's). */
export function uiAggReadFilter(resource, list, owners, allowed = new Set()) {
  if (resource === UI_AGG_WORKSPACES) {
    return { ...list, items: list.items.filter((i) => uiAggOwns(owners, i?.status)) };
  }
  const st = list.metadata?.stages;
  const metadata = st && typeof st === 'object' ? { ...list.metadata, stages: Object.fromEntries(Object.entries(st).filter(([k]) => allowed.has(k))) } : list.metadata;

  return { ...list, metadata, items: list.items.filter((i) => allowed.has(i.metadata.name)) };
}

/**
 * Answer one read: `{ status, body }`. `target` is uiAggReadTarget's, `query` the URL's search
 * parameters, `identity` the front proxy's (which the client checks again), `devApi` dev-api.mjs's
 * client (or null when started without one), and `isAdmin` whether the caller is an administrator
 * (boolean or async predicate; defaults to false so non-admins never see unowned or other users' items).
 * dev-api not answering is a 503, so the page falls back to its old route; never the process's readiness.
 */
export async function uiAggRead({
  method, target, query, identity, devApi, isAdmin = false,
}) {
  const { resource, namespace, name } = target;
  const read = UI_AGG_READS[resource];
  const plural = `${ resource }.${ UI_AGG_GROUP }`;

  if (method !== 'GET' || ['1', 'true'].includes(query?.get?.('watch') || '')) {
    return { status: 405, body: uiAggStatus(405, 'MethodNotAllowed', `${ method }${ method === 'GET' ? ' (watch)' : '' } is not supported on ${ plural }: it can be read (get, list), not written or watched`) };
  }
  if (query?.get?.('labelSelector') || query?.get?.('fieldSelector')) {
    return { status: 400, body: uiAggStatus(400, 'BadRequest', `${ plural } cannot be selected from; list it whole`) };
  }
  if (name && !namespace) {
    return { status: 404, body: uiAggStatus(404, 'NotFound', `${ plural } is namespaced: a workspace called x is in the namespace ${ UI_AGG_WORKSPACE_PREFIX }x`) };
  }
  if (!devApi) {
    return { status: 503, body: uiAggStatus(503, 'ServiceUnavailable', `${ plural } is read from dev-api, and this process has no client for it`) };
  }
  let list;

  try {
    list = uiAggReadList(resource, await devApi.get(identity, read.path));
    if (list && !(typeof isAdmin === 'function' ? await isAdmin(identity) : isAdmin)) {
      const owners = uiAggCallerOwners(identity);
      const allowed = resource === UI_AGG_WORKSPACES ? undefined : new Set(((await devApi.get(identity, '/registrar'))?.workspaces || []).filter((r) => uiAggOwns(owners, r)).map((r) => String(r?.name || '')).filter(Boolean));

      list = uiAggReadFilter(resource, list, owners, allowed);
    }
  } catch (e) {
    return { status: 503, body: uiAggStatus(503, 'ServiceUnavailable', `${ plural } is read from dev-api, which could not be read: ${ e?.message || e }`) };
  }
  if (!list) {
    return { status: 503, body: uiAggStatus(503, 'ServiceUnavailable', `dev-api answered ${ read.path } without the document ${ plural } is made from`) };
  }
  const inNamespace = namespace ? list.items.filter((item) => item.metadata.namespace === namespace) : list.items;

  if (!name) {
    return { status: 200, body: { ...list, items: inNamespace } };
  }
  const one = inNamespace.find((item) => item.metadata.name === name);

  return one ? { status: 200, body: one } : {
    status: 404,
    body:   { ...uiAggStatus(404, 'NotFound', `${ plural } "${ name }" not found`), details: { name, group: UI_AGG_GROUP, kind: resource } },
  };
}
