// external-services-api: every outside service the Dev extension uses, and the tokens it uses them
// with. Written by the extension into a ConfigMap and run as a Deployment in dev-system (api.ts,
// ensureExternalServicesApi; the objects are ext-api-install.mjs); this file is the source, packed by
// scripts/gen-ext-api.mjs into ext-api.generated.ts.
//
// Step B1 of the data-model refactor (agents/docs/data-model/refactor-plan.md) made it, for GitHub: the
// token, the client, the GitHub store and the writes a page makes all moved here from dev-api, which
// now reaches GitHub only through this service and follows its change stream to push what moved to
// the pages. Step B2 moved Jira and Confluence and their tokens the same way. Step B3 gave the
// workspaces' git and gh their GitHub credentials from here, asked for when needed, rather than a
// token written into each workspace.
//
// This file only wires it up: what reads the outside world (fetch, the apiserver, the disk) and the
// HTTP server. What it does is in the modules beside it, which the tests run against fakes:
//   - github-service.mjs      the token, the client, the store, CI, Dependabot, the change stream;
//   - jira-service.mjs        Jira's token, one REST call, an attachment's bytes either way;
//   - confluence-service.mjs  Confluence's token, its search, its pages, its REST API, read-only;
//   - credential-service.mjs  a workspace's GitHub credentials, for its git and gh, as its owner, and
//                             (multi-user P1.6a, for a command that carries its proof) its owner's Rancher token;
//   - person-store.mjs        whose store a call's token comes from, and where their GitHub store is kept
//                             (multi-user phase 2: one named person per call, one GitHub store per person);
//   - caller-auth.mjs         who may call (a TokenReview of the caller's ServiceAccount token);
//   - ext-http.mjs            the routes, and the guard that no answer carries a token;
//   - ext-openapi.mjs         the routes as an OpenAPI document.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { failure, githubService, ghSecretValue } from './github-service.mjs';
import { jiraService } from './jira-service.mjs';
import { confluenceService } from './confluence-service.mjs';
import {
  devSettings, devSettingsFrom, devSettingsUse, devSettingsReader,
} from '../dev-settings.mjs';
import {
  credentialService, credGithubProofMode, CRED_COLLABORATOR_ROLE, CRED_VIEWER_ROLE,
} from './credential-service.mjs';
import { proofKeyParse, PROOF_KEY_MOUNT } from '../workspace-proof.mjs';
import {
  personIdOf, personIdNamespace, PERSON_ID_TOKEN_SECRET,
} from '../person-id.mjs';
import { connectionCheckService } from './connection-check.mjs';
import { extPersonStoresFor, extPersonGithub } from './person-store.mjs';
import { callerAuth, CALLER_AUTH_ALLOWED } from './caller-auth.mjs';
import { extHttpHandler } from './ext-http.mjs';
import { EXT_OPENAPI } from './ext-openapi.mjs';
import { callCounter, k8sCall, shapeOf } from '../call-counter.mjs';

const PORT = Number(process.env.PORT || 8080);
const ROOT = 'https://kubernetes.default.svc';
const SA = '/var/run/secrets/kubernetes.io/serviceaccount';
/** Where the store's items are kept: the hostPath dev-api kept them on, so nothing was lost in the move. */
const STORE_DIR = process.env.GITHUB_STORE_DIR || '/github-store/items';
/**
 * Where Jira and Confluence are: the cluster's `jiraBase` and `confluenceBase` settings (dev-settings.mjs), with the
 * names dev-api read before step B2 (DEV_JIRA_BASE, DEV_CONFLUENCE_BASE) winning, so a Deployment that set them still
 * points the same way. Unset, neither is connected.
 */
devSettingsUse(devSettingsFrom({}, process.env));

const hostOf = (base) => {
  try {
    return base ? new URL(base).host : '';
  } catch {
    return '';
  }
};

/*
 * Every call this process makes, counted by kind a minute at a time and served on GET
 * /system/calls, as dev-api counts its own: since step B1 the `github:*` calls are counted here,
 * where they are made, and since B2 `jira:*` and `confluence:*` too; dev-api's count of all of
 * them is its calls to this service.
 */
const outboundCalls = callCounter();
const fetchUncounted = globalThis.fetch;
/** Whose request is being served: ext-http.mjs runs each in it, and each person's GitHub store runs its loops in it. */
const asking = new AsyncLocalStorage();

/*
 * The people (multi-user phase 2, P2.5, person-store.mjs): each call's token from the store of the one person it
 * names, their GitHub store in their own folder, and each GitHub, Jira and Confluence call counted by person (I4).
 * Made before anything here calls out, so the first count finds it.
 */
const people = extPersonStoresFor({
  k8s,
  personOf,
  hash: (text) => crypto.createHash('sha256').update(text).digest('hex'),
  dir:  STORE_DIR,
});

function keyOfCall(method, url) {
  let u;

  try {
    u = new URL(url);
  } catch {
    return 'other:unparsed';
  }
  if (`${ u.protocol }//${ u.host }` === ROOT) {
    return `k8s:${ k8sCall(method, `${ u.pathname }${ u.search }`) || `${ method } ${ shapeOf(u.pathname) }` }`;
  }
  if (u.hostname === 'api.github.com') {
    return u.pathname === '/graphql' ? 'github:graphql' : `github:rest ${ method }`;
  }
  // By the hosts this process was pointed at rather than by name, so a Jira somewhere else is
  // still counted as Jira. An attachment's bytes are on Jira's host and are a Jira call too.
  if (u.host && u.host === hostOf(devSettings().jiraBase)) {
    return `jira:rest ${ method }`;
  }
  if (u.host && u.host === hostOf(devSettings().confluenceBase)) {
    return `confluence:rest ${ method }`;
  }

  return `http:${ u.hostname }`;
}

async function countedFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input?.url || String(input);
  const method = String(init?.method || input?.method || 'GET').toUpperCase();
  const key = keyOfCall(method, url);

  outboundCalls.count(key);
  // A person's service is counted by whose call it is: a store's loops run as its person (person-store.mjs).
  if (/^(?:github|jira|confluence):/.test(key)) {
    people.called(key.split(':')[0], String(asking.getStore()?.owner || '')).catch(() => {});
  }
  const response = await fetchUncounted(input, init);

  // A conditional read the far end answered from its cache: still a call, but a cheap one.
  if (response.status === 304) {
    outboundCalls.count(`${ key.split(':')[0] }:304`);
  }

  return response;
}

/** This pod's own token, read again each time: the kubelet rotates the projected file. */
function ownToken() {
  return fs.readFileSync(`${ SA }/token`, 'utf8').trim();
}

async function k8s(apiPath, init = {}) {
  const response = await countedFetch(`${ ROOT }${ apiPath }`, {
    ...init,
    headers: { authorization: `Bearer ${ ownToken() }`, 'content-type': 'application/json', ...(init.headers || {}) },
  });
  const text = await response.text();
  let body = {};

  try {
    body = text ? JSON.parse(text) : {};
  } catch { /* the status says what went wrong */ }
  if (!response.ok) {
    throw Object.assign(new Error(`${ response.status } from ${ apiPath }${ body.message ? `: ${ body.message }` : '' }`), { status: response.status });
  }

  return body;
}

/** The cluster's settings (dev-system/dev-settings), read now and every DEV_SETTINGS_HOLD_MS after; a failed read keeps the last. */
const settingsRefresh = devSettingsReader({ get: (p) => k8s(p), env: process.env });

settingsRefresh().catch(() => {});
setInterval(() => settingsRefresh().catch(() => {}), 30_000).unref?.();

/*
 * One GitHub store per person (multi-user phase 2, P2.5, person-store.mjs's extPersonGithub): their items in their own
 * folder, their own loops, `me`, pending reviews and concerns. Every call a person's store makes, its loops' included,
 * runs as them, so it is made with their token and counted as theirs. `service` is what the routes call.
 */
const service = extPersonGithub({
  people,
  asking: () => asking.getStore() || {},
  make:   (owner, dir) => {
    const as = () => ({ ...(asking.getStore() || {}), owner });

    return githubService({
      fetch:  (input, init) => asking.run(as(), () => countedFetch(input, init)),
      store:  (asked, fresh) => people.storeOf(asked, fresh),
      asking: as,
      fs,
      path,
      dir,
    });
  },
});

// Jira and Confluence read the person's store by the same rule, through the same reads.
const jira = jiraService({
  fetch:  countedFetch,
  store:  people.storeOf,
  asking: () => asking.getStore() || {},
  base:   () => devSettings().jiraBase,
});
const confluence = confluenceService({
  fetch:  countedFetch,
  store:  people.storeOf,
  asking: () => asking.getStore() || {},
  base:   () => devSettings().confluenceBase,
});

const unreadSaid = new Set();

/**
 * A read that failed says neither yes nor no: taken as "no member", collaborators' commands ran with no credentials at
 * all (V85). Whoever asked is told to ask again, nothing is held, and the log has each cause once, without a name.
 */
function extUnread(what, e) {
  const cause = `${ what } could not be read (${ e?.status || 'no answer' })`;

  if (!unreadSaid.has(cause)) {
    unreadSaid.add(cause);
    console.error(`[external-services-api] ${ cause }`);
  }
  throw failure(503, `${ cause }; ask again.`);
}

/*
 * A workspace's git and gh, since step B3: whose workspace the caller is is read off its Installation
 * (cluster-scoped, `get` only: the ClusterRole `external-services-api-installations`), and the token
 * is the GitHub service's, for that owner, from the same cache - so the same rule picks it and the
 * same guard keeps it out of every other answer.
 */

/*
 * Rancher's users, read only for an owner that is not a local principal (whose id is in its name), and
 * held a minute. An owner none of them is has no token; one looked for after a failed read is asked for again.
 */
let usersHeld = { at: 0, value: null, failed: null };

async function personOf(owner) {
  const local = personIdOf(owner);

  if (local || !owner) {
    return local;
  }
  if (Date.now() - usersHeld.at > 60_000) {
    // One failed read keeps the users known before it, and is made again in a few seconds: held as nobody, it left
    // every such owner with no token for a minute.
    let failed = null;
    const read = await k8s('/apis/management.cattle.io/v3/users').catch((e) => {
      failed = e;
    });

    usersHeld = { at: Date.now() - (read ? 0 : 55_000), value: read || usersHeld.value, failed };
  }
  const userId = personIdOf(owner, usersHeld.value);

  // A cluster that has no such type (404) has no such users.
  if (!userId && usersHeld.failed && usersHeld.failed.status !== 404) {
    extUnread('Rancher\'s users', usersHeld.failed);
  }

  return userId;
}

/*
 * Multi-user P1.6: the owner's Rancher token from their private namespace, by name, which a Role there
 * lets this account `get` and nothing else (dev-api/person-namespace.mjs). Read only for a request whose
 * proof holds (credential-service.mjs).
 */
async function rancherTokenOf(owner) {
  const namespace = personIdNamespace(await personOf(owner));

  if (!namespace) {
    return '';
  }
  const secret = await k8s(`/api/v1/namespaces/${ namespace }/secrets/${ PERSON_ID_TOKEN_SECRET }`).catch((e) => ([403, 404].includes(e.status) ? null : Promise.reject(e)));

  return secret?.data?.token ? Buffer.from(secret.data.token, 'base64').toString('utf8').trim() : '';
}

/*
 * The proof key (multi-user P1.6a): dev-system/dev-proof-key, which dev-api makes and this pod mounts read-only,
 * optional, so a pod started before it exists comes up and refuses every proof until the kubelet fills the mount.
 * Read again every 30 s, which is how a rotation arrives.
 */
let extProofKeys = null;

function extProofKeysRead() {
  const read = (name) => {
    try {
      return fs.readFileSync(path.join(PROOF_KEY_MOUNT, name));
    } catch {
      return null;
    }
  };

  extProofKeys = proofKeyParse({ current: read('current'), previous: read('previous') });
}

extProofKeysRead();
setInterval(extProofKeysRead, 30_000).unref?.();

/** Whether git, gh and whoami refuse a command with no proof (P1.6b): the release's mode, or the one set by hand. */
const GITHUB_PROOF = credGithubProofMode(process.env);
const MEMBER_CHECK_MS = 5_000;
const nsProjectHeld = new Map();
const prtbHeld = new Map();
const cachePut = (map, key, value) => {
  if (map.size >= 512) {
    map.delete(map.keys().next().value);
  }
  map.set(key, { at: Date.now(), value });

  return value;
};

async function workspaceProject(workspace) {
  const held = nsProjectHeld.get(workspace);

  if (held && Date.now() - held.at < MEMBER_CHECK_MS) {
    return held.value;
  }
  const ns = await k8s(`/api/v1/namespaces/dev-${ encodeURIComponent(workspace) }`).catch((e) => (e.status === 404 ? null : extUnread('A workspace\'s namespace', e)));
  const kind = String(ns?.metadata?.labels?.['dev.rancher.io/kind'] || '');
  const ann = kind === 'private-workspace' ? '' : String(ns?.metadata?.annotations?.['field.cattle.io/projectId'] || '').trim();

  return cachePut(nsProjectHeld, workspace, /^([a-z0-9-]+):([a-z0-9-]+)$/.test(ann) ? ann : '');
}

/** Who a project is shared with. Rancher keeps that in a namespace named for the cluster and the project, or in an older one's for the project alone. */
async function projectBindings(projectKey) {
  const held = prtbHeld.get(projectKey);

  if (held && Date.now() - held.at < MEMBER_CHECK_MS) {
    return held.value;
  }
  const [cluster, project] = projectKey.split(':');
  // A namespace that isn't there lists as empty; a 404 is a cluster without this type, where nothing is shared.
  const read = (ns) => k8s(`/apis/management.cattle.io/v3/namespaces/${ encodeURIComponent(ns) }/projectroletemplatebindings`)
    .then((list) => list.items || [], (e) => (e.status === 404 ? [] : extUnread('Who a project is shared with', e)));
  const bindings = await read(`${ cluster }-${ project }`);

  return cachePut(prtbHeld, projectKey, bindings.length ? bindings : await read(project));
}

async function memberRoleOf(where, person) {
  if (!person || person === where.owner) {
    return person === where.owner ? 'owner' : 'none';
  }
  const projectKey = await workspaceProject(where.workspace);

  if (!projectKey) {
    return 'none';
  }
  const [bindings, userId] = await Promise.all([projectBindings(projectKey), personOf(person)]);
  let role = 'none';

  for (const b of bindings) {
    if (b?.metadata?.deletionTimestamp) {
      continue;
    }
    if (!((userId && b.userName === userId) || b.userPrincipalName === person || b.userName === person)) {
      continue;
    }
    if (b.roleTemplateName === CRED_COLLABORATOR_ROLE) {
      return 'collaborator';
    }
    if (b.roleTemplateName === CRED_VIEWER_ROLE) {
      role = 'viewer';
    }
  }

  return role;
}

const credentials = credentialService({
  installation: (name) => k8s(`/apis/appsplus.io/v1alpha1/appinstances/${ encodeURIComponent(name) }`).catch((e) => (e.status === 404 ? null : Promise.reject(e))),
  token:        (owner) => service.token(owner),
  viewer:       (owner) => asking.run({ owner }, () => service.viewer()),
  rancherToken: rancherTokenOf,
  proofKeys:    () => extProofKeys,
  crypto,
  githubProof:  () => GITHUB_PROOF,
  memberRole:   memberRoleOf,
});

/**
 * EXT_API_CALLERS replaces the allowlist when it names anybody. A workspace's own account is let in
 * beside it, for the credential routes alone (caller-auth.mjs, callerAuthWorkspace).
 */
const callers = (process.env.EXT_API_CALLERS || '').split(',').map((s) => s.trim()).filter(Boolean);

const auth = callerAuth({
  allowed: callers.length ? callers : CALLER_AUTH_ALLOWED,
  hash:    (token) => crypto.createHash('sha256').update(token).digest('hex'),
  review: async(token, audience) => (await k8s('/apis/authentication.k8s.io/v1/tokenreviews', {
    method: 'POST',
    body:   JSON.stringify({ apiVersion: 'authentication.k8s.io/v1', kind: 'TokenReview', spec: { token, audiences: [audience] } }),
  })).status,
});

// A credential checked with its provider before the page saves it (onboarding P3), and each day after.
const connections = connectionCheckService({ fetch: countedFetch, settings: () => devSettings(), stored: savedValue });

/** One key of the store of the person a call names, read fresh: a token replaced a moment ago must not be answered for by the last. */
async function savedValue(key) {
  const store = await people.storeOf(String(asking.getStore()?.owner || ''), true);

  // No store is not a store without the key: "nothing saved" would take a token that is there off its person's list.
  if (!store) {
    throw Object.assign(new Error('This person has no store to read.'), { status: 409 });
  }

  return ghSecretValue(store, key);
}

const server = http.createServer(extHttpHandler({
  service,
  jira,
  confluence,
  connections,
  auth,
  // What R1 borrowed, each 0 since R2, where the verifier reads it (pm S7).
  credentials: { ...credentials, report: () => ({ ...credentials.report(), borrowed: people.report() }) },
  // Each person's service calls beside the minute counts (I4): `byPerson` and `personless`.
  calls:       { report: (minutes) => ({ ...outboundCalls.report(minutes), ...people.calls() }) },
  asking,
  openapi: EXT_OPENAPI,
  log:     (line) => console.error(`[external-services-api] ${ line }`),
}));

server.listen(PORT, () => {
  console.log(`[external-services-api] listening on :${ PORT }`);
  service.start();
  // A release rolls this Deployment; the old process stops reading at once, so the two overlap
  // for as little as possible.
  process.once('SIGTERM', () => {
    service.stop();
    server.close();
    setTimeout(() => process.exit(0), 1_000).unref();
  });
});
