// The page's remaining Kubernetes writes, made as the caller (step C4b).
//
// Before C4b the page made these through Steve, and Rancher already impersonated the person for them;
// so moving them here buys one road for the page's writes and a narrower surface, not identity. What
// it costs is trust: this process may act as anyone (impersonate.mjs), so every write it learns is code
// in the cluster's trust base. Each is therefore as narrow as the page's use of it:
//
//   - one resource, one verb, one kind of object behind it, in the one namespace that object lives in;
//   - the body sent on is built here from a few named fields of the request, never passed through, and
//     each field is checked before anything is sent;
//   - the object's name is checked: the person's own secret store, the agent pod's one credential, a
//     cloud credential's name, an Installation this product made;
//   - of the query, only `dryRun=All` is passed on, so a dry run stays one;
//   - every call is made through impersonate.mjs's client, so the apiserver authorizes the person a
//     second time for the object itself, and its 403 is theirs.
//
// A refusal made here is never a 404 or a 503: the page takes those two as "ui-aggregator-api is not
// there" and makes the write the old way, which would route around the refusal. And a failure the
// apiserver answered for the object is marked (UI_AGG_ANSWERED_BY), so its 404 (the object is gone)
// is shown rather than read as an absent aggregator.

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_NAMESPACE, UI_AGG_ANSWERED_BY,
  UI_AGG_SECRET_STORES, UI_AGG_CLOUD_CREDENTIALS, UI_AGG_PROPAGATE, UI_AGG_AGENT_CREDENTIALS, UI_AGG_RANCHER_CREDENTIALS, UI_AGG_INSTALLATIONS,
  UI_AGG_AGENTS_NAMESPACE, UI_AGG_CLOUD_NAMESPACE,
} from './names.mjs';
import { uiAggStatus } from './documents.mjs';
import { uiAggFieldManager } from './workspace-scale.mjs';
import { uiAggOwnerName } from './owner-name.mjs';

/** The most of a request body read: a Secret holds at most 1 MiB, and these bodies are a part of one. */
export const UI_AGG_KUBE_BODY_LIMIT = 1024 * 1024;

/** A name the apiserver takes (RFC 1123 label), and a Secret's data key. */
const UI_AGG_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const UI_AGG_DATA_KEY = /^[-._a-zA-Z0-9]{1,253}$/;
const UI_AGG_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The Apps Plus finalizer a teardown waits under, which dev-api takes off once the Bundles are gone. */
const UI_AGG_CLEANUP = 'appsplus.io/cleanup';

const uiAggSecrets = (namespace) => `/api/v1/namespaces/${ namespace }/secrets`;
const uiAggB64 = (text) => Buffer.from(String(text), 'utf8').toString('base64');
const uiAggBad = (code, reason, message) => ({ status: code, body: uiAggStatus(code, reason, message) });
const uiAggInvalid = (message) => uiAggBad(422, 'Invalid', message);
const uiAggIsObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * A person's secret store: `PATCH secretstores/<owner>` with `{ data: { <key>: <base64> | null } }`,
 * the keys that change and null for one to clear, as a merge patch of `dev-secrets-<owner>`'s data; a
 * store that is not there yet is made with the keys that are set. Only the person whose principal names
 * the store may write it: `<owner>` must be one of their principals, named as the page names its store
 * (owner-name.mjs), so this road reaches no one else's tokens.
 *
 * Their principals are the ones the front proxy forwarded and `local://<user>`. Rancher forwards only
 * the principals of the provider the session was made with: a person who signed in with GitHub arrives
 * with `github_user://…` alone, while the page names the store after the first of the user's
 * principalIds, `local://<user>` for a local user with GitHub linked. Every Rancher user has that local
 * principal, and `<user>` is the user the apiserver authenticated, so it is the person's own.
 */
async function uiAggSecretStore({ name, body, identity, as }) {
  const principals = [...(identity.user.extra?.principalid || []), `local://${ identity.user.username }`];

  if (!principals.some((principal) => uiAggOwnerName(principal) === name)) {
    return uiAggBad(403, 'Forbidden', `a secret store is written only by its own person: ${ name } is not one of ${ identity.user.username }'s principals`);
  }
  const data = body?.data;

  if (!uiAggIsObject(data) || !Object.keys(data).length) {
    return uiAggInvalid('data: the keys that change, each a base64 value or null to clear it');
  }
  for (const [key, value] of Object.entries(data)) {
    if (!UI_AGG_DATA_KEY.test(key) || (value !== null && (typeof value !== 'string' || !UI_AGG_BASE64.test(value)))) {
      return uiAggInvalid(`data.${ key }: a key of letters, digits, '-', '_' and '.', with a base64 value or null`);
    }
  }
  const at = uiAggSecrets(UI_AGG_NAMESPACE);
  const metadata = { namespace: UI_AGG_NAMESPACE, name: `dev-secrets-${ name }`, labels: { 'dev.rancher.io/kind': 'secrets', 'dev.rancher.io/owner': name } };
  const merge = () => as({
    method: 'PATCH', path: `${ at }/${ metadata.name }`, merge: true, body: { metadata: { labels: metadata.labels }, data }, note: `${ Object.keys(data).length } keys`,
  });
  let answer = await merge();

  if (answer.status === 404) {
    answer = await as({
      method: 'POST', path: at, body: { apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata, data: Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null)) }, note: 'create',
    });
    // Another tab made it between the two: merge into theirs, as the first call would have.
    answer = answer.status === 409 ? await merge() : answer;
  }

  return answer;
}

/**
 * Whether a cloud credential is copied into the Rancher instances made from now on:
 * `PATCH cloudcredentials/<id>/propagate` with `{ spec: { propagate: true | false } }`, as a merge patch
 * of one annotation on Rancher's own Secret in cattle-global-data, and nothing else of it. The page used
 * to send the whole Secret back, the credential's data included, to change that one annotation.
 */
function uiAggPropagate({ name, body, as }) {
  const on = body?.spec?.propagate;

  if (!/^cc-[a-z0-9]{1,60}$/.test(name)) {
    return uiAggBad(400, 'BadRequest', `${ name } is not a cloud credential's name (cc-...)`);
  }
  if (typeof on !== 'boolean') {
    return uiAggInvalid('spec.propagate: true or false');
  }

  return as({
    method: 'PATCH', path: `${ uiAggSecrets(UI_AGG_CLOUD_NAMESPACE) }/${ name }`, merge: true, body: { metadata: { annotations: { 'dev.rancher.io/propagate-to-instances': on ? 'true' : null } } }, note: `propagate ${ on }`,
  });
}

/**
 * The Rancher token the agent pod's panes act with: `PUT agentcredentials/agent-credential` with
 * `{ spec: { token, user, tokenId } }`, written whole into the one Secret the pod reads, replacing what
 * was there (the later tab's token is the right one; the other is revoked by the page) or made when it
 * is not. The token is never logged.
 */
async function uiAggAgentCredential({ name, body, as }) {
  const { token, user = '', tokenId = '' } = body?.spec || {};

  if (name !== 'agent-credential') {
    return uiAggBad(400, 'BadRequest', 'the agent pod reads one credential, agent-credential');
  }
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(token) || ![user, tokenId].every((v) => typeof v === 'string' && /^[\w:.@-]{0,128}$/.test(v))) {
    return uiAggInvalid('spec: token (printable, at most 512), user and tokenId (names, at most 128)');
  }
  const at = uiAggSecrets(UI_AGG_AGENTS_NAMESPACE);
  const secret = {
    apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { namespace: UI_AGG_AGENTS_NAMESPACE, name, labels: { app: 'agent' } }, data: { token: uiAggB64(token), user: uiAggB64(user), tokenId: uiAggB64(tokenId) },
  };
  // Unconditional, as a Secret's update may be: whichever tab writes last is the one that should win.
  const replace = () => as({
    method: 'PUT', path: `${ at }/${ name }`, body: secret, note: 'replace',
  });
  let answer = await replace();

  if (answer.status === 404) {
    answer = await as({
      method: 'POST', path: at, body: secret, note: 'create',
    });
    answer = answer.status === 409 ? await replace() : answer;
  }

  return answer;
}

/**
 * A Rancher instance's agent credential: `POST ranchercredentials` with `{ metadata: { name }, spec:
 * { token } }`, made as the Secret `rancher-<name>` in dev-agents that a pane reads. Made once, as the
 * page always made it: an existing one is the apiserver's 409.
 */
function uiAggRancherCredential({ body, as }) {
  const name = body?.metadata?.name;
  const token = body?.spec?.token;

  if (typeof name !== 'string' || !/^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/.test(name) || typeof token !== 'string' || !/^[A-Za-z0-9]{16,128}$/.test(token)) {
    return uiAggInvalid('metadata.name: a Rancher\'s name (at most 32); spec.token: 16 to 128 letters and digits');
  }

  return as({
    method:  'POST',
    path:    uiAggSecrets(UI_AGG_AGENTS_NAMESPACE),
    body:    {
      apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { namespace: UI_AGG_AGENTS_NAMESPACE, name: `rancher-${ name }`, labels: { 'dev.rancher.io/kind': 'rancher-agent-credential', 'dev.rancher.io/rancher': name } }, data: { token: uiAggB64(`dev-agent:${ token }`) },
    },
    note:    'create',
  });
}

/**
 * Removing an Installation this product made: `DELETE installations/<name>`. Only one that carries the
 * product's mark for itself: the workspace label naming it (a workspace or a share), the app label
 * naming it (rancher-master), or the kind label of a Rancher instance. Apps Plus tears an Installation
 * down under its cleanup finalizer, so that is put on first when it is missing (a JSON patch that adds
 * to the list and holds only while the object is unchanged), and then it is deleted.
 */
async function uiAggUninstall({ name, as }) {
  if (!UI_AGG_LABEL.test(name)) {
    return uiAggBad(400, 'BadRequest', `${ name } is not an Installation's name`);
  }
  const at = `/apis/appsplus.io/v1alpha1/appinstances/${ name }`;
  const got = await as({ method: 'GET', path: at });
  const meta = got.body?.metadata || {};
  const labels = meta.labels || {};

  if (got.status !== 200) {
    return got;
  }
  if (labels['dev.rancher.io/workspace'] !== name && labels['dev.rancher.io/app'] !== name && labels['dev.rancher.io/kind'] !== 'rancher') {
    return uiAggBad(403, 'Forbidden', `ui-aggregator-api removes only the Installations this product makes, and ${ name } carries none of its labels`);
  }
  const finalizers = meta.finalizers || [];

  if (!finalizers.includes(UI_AGG_CLEANUP) && !meta.deletionTimestamp) {
    const held = await as({
      method: 'PATCH', path: at, json: true, body: [{ op: 'test', path: '/metadata/resourceVersion', value: meta.resourceVersion }, { op: 'add', path: '/metadata/finalizers', value: [...finalizers, UI_AGG_CLEANUP] }], note: 'the cleanup finalizer',
    });

    if (held.status >= 300) {
      return held;
    }
  }

  return as({ method: 'DELETE', path: at, note: 'delete' });
}

/** Each resource: where it lives ('' is cluster-scoped), its one method, its kind, and what it does. */
const UI_AGG_KUBE_WRITES = {
  [UI_AGG_SECRET_STORES]:                                    { namespace: UI_AGG_NAMESPACE, method: 'PATCH', kind: 'SecretStore', make: uiAggSecretStore },
  [`${ UI_AGG_CLOUD_CREDENTIALS }/${ UI_AGG_PROPAGATE }`]:   { namespace: UI_AGG_CLOUD_NAMESPACE, method: 'PATCH', kind: 'CloudCredentialPropagation', make: uiAggPropagate },
  [UI_AGG_AGENT_CREDENTIALS]:                                { namespace: UI_AGG_AGENTS_NAMESPACE, method: 'PUT', kind: 'AgentCredential', make: uiAggAgentCredential },
  [UI_AGG_RANCHER_CREDENTIALS]:                              { namespace: UI_AGG_AGENTS_NAMESPACE, method: 'POST', kind: 'RancherCredential', make: uiAggRancherCredential },
  [UI_AGG_INSTALLATIONS]:                                    { namespace: '', method: 'DELETE', kind: 'Installation', make: uiAggUninstall },
};

const UI_AGG_KUBE_PATH = new RegExp(`^/apis/${ UI_AGG_GROUP.replace(/\./g, '\\.') }/${ UI_AGG_VERSION }/(?:namespaces/([^/]+)/)?([a-z]+)(?:/([^/]+)(?:/([a-z]+))?)?/?$`);

/** The resource, namespace and name a path addresses, when it is one of these; else null. */
export function uiAggKubeTarget(pathname) {
  const match = UI_AGG_KUBE_PATH.exec(String(pathname || ''));
  const resource = match && (match[4] ? `${ match[2] }/${ match[4] }` : match[2]);

  if (!match || !Object.hasOwn(UI_AGG_KUBE_WRITES, resource)) {
    return null;
  }
  let name = match[3] || '';

  try {
    name = decodeURIComponent(name);
  } catch {
    // A name that does not decode is checked as it came, and no resource takes one with a '%'.
  }

  return { namespace: match[1] || '', resource, name };
}

/**
 * Answer one request for these resources: `{ status, body }`. `target` is uiAggKubeTarget's, `query`
 * the URL's search parameters, `text` the body as read, `identity` the front proxy's (which asCaller
 * checks again), and `asCaller` impersonate.mjs's client. A success answers the object's name, never
 * the object: the Secrets behind these hold credentials.
 */
export async function uiAggKubeWrite({
  method, target, query, contentType, text, identity, asCaller,
}) {
  const { namespace, resource, name } = target;
  const write = UI_AGG_KUBE_WRITES[resource];
  const plural = `${ resource }.${ UI_AGG_GROUP }`;
  const dryRun = query?.get?.('dryRun') || '';

  if (namespace !== write.namespace) {
    return uiAggBad(400, 'BadRequest', write.namespace ? `${ plural } are in ${ write.namespace }, not ${ namespace || 'no namespace' }` : `${ plural } are cluster-scoped`);
  }
  // One verb each; a create names its object in the body, everything else on the path.
  if (method !== write.method || (method === 'POST') === !!name) {
    return uiAggBad(405, 'MethodNotAllowed', `${ plural } take ${ write.method } ${ write.method === 'POST' ? 'on the collection' : 'on one object' }, not ${ method }${ name ? ' on one object' : '' }`);
  }
  if (dryRun && dryRun !== 'All') {
    return uiAggBad(400, 'BadRequest', `dryRun=${ dryRun } is not a dry run the apiserver takes; it takes All`);
  }
  let body = null;

  if (method !== 'DELETE') {
    const type = String(contentType || '').split(';')[0].trim().toLowerCase();
    const takes = method === 'PATCH' ? 'application/merge-patch+json' : 'application/json';

    if (type !== takes) {
      return uiAggBad(415, 'UnsupportedMediaType', `${ plural } take ${ takes }, not ${ type || 'no content type' }`);
    }
    try {
      body = JSON.parse(String(text || ''));
    } catch {
      return uiAggBad(400, 'BadRequest', 'the body is not JSON');
    }
    if (!uiAggIsObject(body)) {
      return uiAggBad(400, 'BadRequest', 'the body is not an object');
    }
  }
  // Every call this write makes, as the caller: a write says who it was for and stays a dry run when
  // asked for one, and a failure the apiserver answered is marked as its own.
  const as = async({
    method: verb, path, merge, json, body: payload, note,
  }) => {
    const params = new URLSearchParams(verb === 'GET' ? {} : { ...(verb === 'DELETE' ? {} : { fieldManager: uiAggFieldManager(identity.user.username) }), ...(dryRun ? { dryRun } : {}) });
    const answer = await asCaller(identity, {
      method: verb, path: `${ path }${ params.size ? `?${ params }` : '' }`, body: payload, note: note && `${ note }${ dryRun ? ' (dry run)' : '' }`, contentType: merge ? 'application/merge-patch+json' : json ? 'application/json-patch+json' : 'application/json',
    });
    // asCaller's own refusals and its 503 (it may not impersonate yet) say ui-aggregator-api; its 502s
    // never reached an answer. Neither is the apiserver's.
    const own = answer.status === 502 || /^ui-aggregator-api /.test(String(answer.body?.message || ''));

    return answer.status < 300 || own ? answer : { ...answer, body: { ...answer.body, [UI_AGG_ANSWERED_BY]: 'apiserver' } };
  };
  const answer = await write.make({
    name, body, identity, as,
  });

  if (answer.status >= 300) {
    return answer;
  }

  return {
    status: answer.status,
    body:   {
      kind: write.kind, apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: name || body.metadata.name, ...(namespace ? { namespace } : {}) }, ...(dryRun ? { dryRun: true } : {}),
    },
  };
}
