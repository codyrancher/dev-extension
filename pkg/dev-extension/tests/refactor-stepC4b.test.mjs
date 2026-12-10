// Step C4b of the data-model refactor: the page's remaining Kubernetes writes, outside installation,
// become narrow writes ui-aggregator-api makes as the person (agents/docs/data-model/refactor-plan.md,
// "C4b, as built"), and an automation's definition becomes dev-api's to write.
//
// What is checked here:
//   - discovery: the five resources, each with its one verb, and none a sweeping controller asks for;
//   - the guard: a write is made only for the person the front proxy named on the request, over real
//     TLS, and nothing the request says about who (a forged header, a body, a query) reaches the
//     apiserver; without the front proxy's certificate nothing is sent;
//   - the narrowing of each: the namespace, the name (the person's own store, the agent pod's one
//     credential, a cloud credential, an Installation this product made), the fields, the body this
//     process builds, dry runs kept dry, and refusals that are never a 404 or a 503;
//   - what comes back: the object's name and never its data; the apiserver's failures marked as its own,
//     and the process's own not;
//   - the page: each write through the aggregator, through Steve only on a 404 or a 503 the apiserver
//     did not answer, noted in window.__devCalls.writes(); a 403 shown;
//   - dev-api: an automation's definition saved and removed, naming the writer, and the routes;
//   - the RBAC body, the owner rule shared with the page, and the sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_NAME, UI_AGG_KUBE_WRITERS, UI_AGG_ANSWERED_BY,
} from '../ui-aggregator-api/names.mjs';
import { uiAggKeyPair, uiAggCertificate, uiAggKeyPem } from '../ui-aggregator-api/x509.mjs';
import { uiAggFrontProxyConfig, uiAggIdentity } from '../ui-aggregator-api/front-proxy.mjs';
import { uiAggResourceList, uiAggAnswer } from '../ui-aggregator-api/documents.mjs';
import { uiAggIssue } from '../ui-aggregator-api/serving-cert.mjs';
import { uiAggregator } from '../ui-aggregator-api/aggregator.mjs';
import { uiAggCallerClient } from '../ui-aggregator-api/impersonate.mjs';
import { uiAggKubeTarget, uiAggKubeWrite, UI_AGG_KUBE_BODY_LIMIT } from '../ui-aggregator-api/kube-writes.mjs';
import { uiAggOwnerName } from '../ui-aggregator-api/owner-name.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import { uiAggKubePath, uiAggKubeAbsent, uiAggKubeWriteOr } from '../ui-aggregator-write.mjs';
import {
  automationWritesFor, automationWriteBody, automationWriteNameOk, AUTOMATION_WRITE_BY,
} from '../dev-api/automation-writes.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { c4bShare, C4B_SCATTERED, C4A_DEV_API } from './c4b-share.mjs';
import { c5Share, C5_SCATTERED } from './c5-share.mjs';
import { step9Share, STEP9_SCATTERED } from './step9-share.mjs';
import { step10Share, STEP10_SCATTERED } from './step10-share.mjs';
import { step11Share, STEP11_SCATTERED } from './step11-share.mjs';
import { step12Share, STEP12_SCATTERED } from './step12-share.mjs';
import { step13Share, STEP13_SCATTERED } from './step13-share.mjs';
import { step14Share, STEP14_SCATTERED } from './step14-share.mjs';
import { step17Share, STEP17_SCATTERED } from './step17-share.mjs';
import { step21Share, STEP21_SCATTERED } from './step21-share.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import {
  afterP5bShare, AFTER_P5B_SCATTERED, afterP5bExtShare, AFTER_P5B_EXT_SCATTERED,
} from './after-p5b-share.mjs';
import { MU_P1 } from './multiuser-p1-share.mjs';
import { MU_P2 } from './multiuser-p2-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const fnSlice = (text, head) => text.slice(text.indexOf(head), text.indexOf('\n}\n', text.indexOf(head)));
const DAY = 86_400_000;
const NS = 'dev-system';
const SVC_NAME = `${ UI_AGG_NAME }.${ NS }.svc`;
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const AUTH_PATH = '/api/v1/namespaces/kube-system/configmaps/extension-apiserver-authentication';
const OWNER = 'local---user-abc12';
const STORE = `${ BASE }/namespaces/dev-system/secretstores/${ OWNER }`;
const PROPAGATE = `${ BASE }/namespaces/cattle-global-data/cloudcredentials/cc-abc12/propagate`;
const AGENT = `${ BASE }/namespaces/dev-agents/agentcredentials/agent-credential`;
const RANCHERS = `${ BASE }/namespaces/dev-agents/ranchercredentials`;
const INSTALL = `${ BASE }/installations/preview-lte-c4b`;
const MERGE = 'application/merge-patch+json';

// ── Certificates and the front proxy, as in refactor-stepC2.test.mjs ────────────────────────────

function makeCa(commonName) {
  const pair = uiAggKeyPair();
  const now = Date.now();

  return {
    commonName,
    ...pair,
    pem: uiAggCertificate({
      commonName, publicKey: pair.publicKey, signingKey: pair.privateKey, usage: 'ca', notBefore: now - DAY, notAfter: now + 3650 * DAY,
    }),
  };
}

function makeClient(ca, commonName) {
  const pair = uiAggKeyPair();
  const now = Date.now();

  return {
    cert: uiAggCertificate({
      commonName, publicKey: pair.publicKey, signingKey: ca.privateKey, issuer: { commonName: ca.commonName, publicKey: ca.publicKey }, usage: 'client', notBefore: now - DAY, notAfter: now + 365 * DAY,
    }),
    key: uiAggKeyPem(pair.privateKey),
  };
}

const frontCa = makeCa('k3s-request-header-ca');
const proxy = makeClient(frontCa, 'system:auth-proxy');
const forgedProxy = makeClient(makeCa('k3s-request-header-ca'), 'system:auth-proxy');
const authData = {
  'requestheader-allowed-names':        '["system:auth-proxy"]',
  'requestheader-client-ca-file':       frontCa.pem,
  'requestheader-extra-headers-prefix': '["X-Remote-Extra-"]',
  'requestheader-group-headers':        '["X-Remote-Group"]',
  'requestheader-username-headers':     '["X-Remote-User"]',
};
const config = uiAggFrontProxyConfig(authData);
const handshake = { hasCertificate: true, authorized: true, commonName: 'system:auth-proxy' };

/** The person, as Rancher impersonates them to the apiserver and its front proxy forwards them (C1, read live). */
const person = {
  'X-Remote-User':                 'user-abc12',
  'X-Remote-Group':                ['system:authenticated', 'system:cattle:authenticated'],
  'X-Remote-Extra-Principalid':    ['local://user-abc12', 'github_user://583231'],
  'X-Remote-Extra-Username':       'admin',
  'X-Remote-Extra-Requesthost':    'rancher.example.com',
  'X-Remote-Extra-Requesttokenid': 'token-abcde',
};
const distinct = (headers) => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), [].concat(value)]));
const vouched = (headers = person) => uiAggIdentity(handshake, distinct(headers), config);
const me = vouched();

// ── A fake apiserver holding objects, over real TLS, for the calls made as the caller ─────────────

/**
 * The objects by path, and what each call did: GET, a merge patch (null removes a key), a JSON patch
 * (test and add), PUT, POST to a collection and DELETE, each answering as the apiserver does.
 * `refuse(call)` answers a Status instead, for the 403s and 409s.
 */
function apiserverState(objects = {}, refuse = () => null) {
  const store = new Map(Object.entries(structuredClone(objects)));
  const seen = [];
  let rv = 100;
  const status = (code, reason, message) => ({ status: code, body: { kind: 'Status', apiVersion: 'v1', status: 'Failure', code, reason, message } });
  const merge = (to, patch) => {
    const out = { ...(to || {}) };

    for (const [key, value] of Object.entries(patch)) {
      if (value === null) {
        delete out[key];
      } else {
        out[key] = value && typeof value === 'object' && !Array.isArray(value) ? merge(out[key], value) : value;
      }
    }

    return out;
  };

  function answer(call) {
    seen.push(call);
    const refused = refuse(call);

    if (refused) {
      return refused;
    }
    const object = store.get(call.path);

    if (call.method === 'GET') {
      return object ? { status: 200, body: object } : status(404, 'NotFound', `${ call.path } not found`);
    }
    if (call.method === 'POST') {
      const at = `${ call.path }/${ call.body.metadata.name }`;

      if (store.has(at)) {
        return status(409, 'AlreadyExists', `${ at } already exists`);
      }
      store.set(at, { ...call.body, metadata: { ...call.body.metadata, resourceVersion: String(rv++) } });

      return { status: 201, body: store.get(at) };
    }
    if (!object) {
      return status(404, 'NotFound', `${ call.path } not found`);
    }
    if (call.method === 'PATCH' && Array.isArray(call.body)) {
      const next = structuredClone(object);

      for (const op of call.body) {
        if (op.op === 'test' && next.metadata.resourceVersion !== op.value) {
          return status(422, 'Invalid', 'the test failed');
        }
        if (op.op === 'add' && op.path === '/metadata/finalizers') {
          next.metadata.finalizers = op.value;
        }
      }
      store.set(call.path, { ...next, metadata: { ...next.metadata, resourceVersion: String(rv++) } });

      return { status: 200, body: store.get(call.path) };
    }
    if (call.method === 'PATCH') {
      store.set(call.path, { ...merge(object, call.body), metadata: { ...merge(object.metadata, call.body.metadata || {}), resourceVersion: String(rv++) } });

      return { status: 200, body: store.get(call.path) };
    }
    if (call.method === 'PUT') {
      store.set(call.path, { ...call.body, metadata: { ...call.body.metadata, resourceVersion: String(rv++) } });

      return { status: 200, body: store.get(call.path) };
    }
    if (call.method === 'DELETE') {
      store.delete(call.path);

      return { status: 200, body: object };
    }

    return status(405, 'MethodNotAllowed', call.method);
  }

  return { store, seen, answer };
}

async function fakeApiserver(state) {
  const material = uiAggIssue('ca', {}, Date.now(), ['kubernetes.default.svc']);
  const server = https.createServer({ key: material['tls.key'], cert: material['tls.crt'] }, (req, res) => {
    const chunks = [];

    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, 'https://kubernetes.default.svc');
      const { status, body } = state.answer({
        method: req.method, path: url.pathname, query: url.search, headers: req.headersDistinct, body: text ? JSON.parse(text) : null, text,
      });

      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    root:  `https://127.0.0.1:${ server.address().port }`,
    tls:   { ca: material['ca.crt'], servername: 'kubernetes.default.svc' },
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

/** The process's own apiserver client: the front proxy's settings and its TLS Secret. */
function fakeKube() {
  const objects = new Map([[AUTH_PATH, { kind: 'ConfigMap', data: authData, metadata: { resourceVersion: '1' } }]]);
  const fail = (status) => Object.assign(new Error(`${ status }`), { status });

  return async function kube(at, init = {}) {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === 'GET') {
      if (!objects.has(at)) {
        throw fail(404);
      }

      return structuredClone(objects.get(at));
    }
    if (method === 'POST') {
      objects.set(`${ at }/${ body.metadata.name }`, { ...body, metadata: { ...body.metadata, resourceVersion: '2' } });

      return body;
    }
    throw fail(405);
  };
}

/** The service, serving, with its calls as a caller going to `apiserver`. */
async function serving(apiserver, lines = []) {
  const agg = uiAggregator({
    kube: fakeKube(), log: (line) => lines.push(line), port: 0, host: '127.0.0.1', version: '0.3.791', apiserver: apiserver.root, apiserverTls: apiserver.tls, token: () => 'sa-token',
  });

  await agg.tick();
  const state = agg.status();

  assert.equal(state.serving, true, state.lastError);

  return { agg, port: state.port, ca: Buffer.from(state.caBundle, 'base64').toString('utf8') };
}

/** One request to the service over a new TLS connection, as the apiserver's aggregator would send it. */
function ask(port, ca, {
  at, method = 'PATCH', client = proxy, headers = person, body = null, contentType = MERGE,
}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = https.request({
      host:       '127.0.0.1',
      port,
      path:       at,
      method,
      ca,
      servername: SVC_NAME,
      agent:      false,
      headers:    {
        accept: 'application/json', ...(payload ? { 'content-type': contentType, 'content-length': payload.length } : {}), ...headers,
      },
      ...(client ? { cert: client.cert, key: client.key } : {}),
    }, (res) => {
      let text = '';

      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });

    req.on('error', reject);
    req.end(payload || undefined);
  });
}

/** A recording asCaller for the narrowing tests: what each call would send, and a scripted answer. */
function recorder(answer = () => ({ status: 200, body: { kind: 'Secret', metadata: { name: 'x' }, data: { GH_TOKEN: 'c2VjcmV0' } } })) {
  const calls = [];

  return {
    calls,
    asCaller: async(identity, request) => {
      calls.push({ identity, ...request });

      return answer(request, calls.length);
    },
  };
}

/** One write, as the route hands it to uiAggKubeWrite. */
function write(at, {
  method = 'PATCH', body = {}, contentType = method === 'PATCH' ? MERGE : 'application/json', query = '', identity = me, rec = recorder(),
} = {}) {
  return uiAggKubeWrite({
    method, target: uiAggKubeTarget(at), query: new URLSearchParams(query), contentType, text: body === null ? '' : JSON.stringify(body), identity, asCaller: rec.asCaller,
  });
}

// ── Discovery ───────────────────────────────────────────────────────────────────────────────────

test('discovery: the five writes, each with its one verb, after C4a\'s, and nothing a sweeping controller asks for', () => {
  const list = uiAggResourceList();
  const byName = Object.fromEntries(list.resources.map((r) => [r.name, r]));

  // Multi-user P1.7's installationvalues, then C5's streams, follow (refactor-stepC5.test.mjs).
  assert.deepEqual(list.resources.slice(6, 12), [
    {
      name: 'secretstores', singularName: 'secretstore', namespaced: true, kind: 'SecretStore', verbs: ['patch'],
    },
    {
      name: 'cloudcredentials', singularName: 'cloudcredential', namespaced: true, kind: 'CloudCredential', verbs: [],
    },
    {
      name: 'cloudcredentials/propagate', singularName: '', namespaced: true, kind: 'CloudCredentialPropagation', verbs: ['patch'],
    },
    {
      name: 'agentcredentials', singularName: 'agentcredential', namespaced: true, kind: 'AgentCredential', verbs: ['update'],
    },
    {
      name: 'ranchercredentials', singularName: 'ranchercredential', namespaced: true, kind: 'RancherCredential', verbs: ['create'],
    },
    {
      name: 'installations', singularName: 'installation', namespaced: false, kind: 'Installation', verbs: ['delete'],
    },
  ]);
  // The garbage collector and quota need list and watch; the namespace controller picks namespaced
  // resources that say delete. None of C4b's is any of those.
  for (const r of list.resources) {
    assert.ok(!r.verbs.includes('list') || !r.verbs.some((v) => ['create', 'delete', 'watch'].includes(v)), r.name);
    assert.ok(!r.verbs.includes('watch') && !r.verbs.includes('deletecollection'), r.name);
    assert.ok(!(r.namespaced && !r.name.includes('/') && r.verbs.includes('delete')), r.name);
  }
  assert.equal(byName.installations.namespaced, false);
  // The documents serve the same list, and a write's path without a caller is a 401 like any other.
  assert.deepEqual(uiAggAnswer({
    method: 'GET', path: BASE, query: new URLSearchParams(), identity: me,
  }).body, list);
  assert.equal(uiAggAnswer({
    method: 'PATCH', path: STORE, query: new URLSearchParams(), identity: { refused: 'no-certificate' },
  }).status, 401);
});

test('the path: each resource where its object lives; anything else is not one of these', () => {
  assert.deepEqual(uiAggKubeTarget(STORE), { namespace: 'dev-system', resource: 'secretstores', name: OWNER });
  assert.deepEqual(uiAggKubeTarget(PROPAGATE), { namespace: 'cattle-global-data', resource: 'cloudcredentials/propagate', name: 'cc-abc12' });
  assert.deepEqual(uiAggKubeTarget(AGENT), { namespace: 'dev-agents', resource: 'agentcredentials', name: 'agent-credential' });
  assert.deepEqual(uiAggKubeTarget(RANCHERS), { namespace: 'dev-agents', resource: 'ranchercredentials', name: '' });
  assert.deepEqual(uiAggKubeTarget(INSTALL), { namespace: '', resource: 'installations', name: 'preview-lte-c4b' });
  for (const at of [
    `${ BASE }/namespaces/dev-ws1/workspaces/ws1/scale`, `${ BASE }/namespaces/dev-system/devapis/workspaces/proxy/x`, `${ BASE }/whoami`, `${ BASE }/namespaces/dev-system/secrets/x`,
    `${ BASE }/namespaces/cattle-global-data/cloudcredentials/cc-abc12`, `${ BASE }/namespaces/x/cloudcredentials/cc-abc12/other`, '/apis/other.group/v1alpha1/installations/x', `${ BASE }/namespaces/dev-system/constructor`,
  ]) {
    assert.equal(uiAggKubeTarget(at), null, at);
  }
});

// ── The guard, over real TLS ────────────────────────────────────────────────────────────────────

test('the guard: the person the front proxy named, and only them, whatever the request says; without the front proxy nothing is sent', async() => {
  const state = apiserverState({ [`/api/v1/namespaces/dev-system/secrets/dev-secrets-${ OWNER }`]: { kind: 'Secret', metadata: { name: `dev-secrets-${ OWNER }`, namespace: NS, labels: {} }, data: { GH_TOKEN: 'b2xk' } } });
  const apiserver = await fakeApiserver(state);
  const lines = [];
  const { agg, port, ca } = await serving(apiserver, lines);

  try {
    // Forged everything: who in the headers, a body that names another store, namespace and type,
    // and a query asking for something else. Only the front proxy's person and the data's keys count.
    const answer = await ask(port, ca, {
      at:      `${ STORE }?fieldManager=root&dryRun=All&labelSelector=x`,
      headers: {
        ...person, 'Impersonate-User': 'root', 'Impersonate-Group': 'system:masters', authorization: 'Bearer forged',
      },
      body: {
        metadata: { name: 'dev-secrets-someone', namespace: 'kube-system', labels: { evil: 'yes' } }, type: 'kubernetes.io/service-account-token', data: { GH_TOKEN: 'bmV3' }, stringData: { X: 'y' },
      },
    });

    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(answer.body, {
      kind: 'SecretStore', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: OWNER, namespace: NS }, dryRun: true,
    }, 'the name, never the data');
    assert.equal(state.seen.length, 1);
    const [call] = state.seen;

    assert.equal(call.method, 'PATCH');
    assert.equal(call.path, `/api/v1/namespaces/dev-system/secrets/dev-secrets-${ OWNER }`);
    assert.equal(call.query, '?fieldManager=ui-aggregator-api%3Auser-abc12&dryRun=All');
    assert.equal(call.headers['content-type'][0], MERGE);
    assert.deepEqual(call.body, { metadata: { labels: { 'dev.rancher.io/kind': 'secrets', 'dev.rancher.io/owner': OWNER } }, data: { GH_TOKEN: 'bmV3' } });
    assert.deepEqual(call.headers['impersonate-user'], ['user-abc12']);
    assert.deepEqual(call.headers['impersonate-group'], ['system:authenticated', 'system:cattle:authenticated']);
    assert.deepEqual(call.headers['impersonate-extra-principalid'], ['local://user-abc12', 'github_user://583231']);
    assert.deepEqual(call.headers.authorization, ['Bearer sa-token'], 'the pod\'s own token, impersonating');
    // Logged with who and what, never a value; counted as an impersonated write.
    assert.ok(lines.some((line) => /^as user-abc12: PATCH \/api\/v1\/namespaces\/dev-system\/secrets\/dev-secrets-local---user-abc12 \(1 keys \(dry run\)\) answered 200 in \d+ ms$/.test(line)), lines.join('\n'));
    assert.ok(!lines.some((line) => /bmV3|b2xk/.test(line)));
    assert.equal(agg.status().impersonated.writes, 1);
    assert.doesNotMatch(JSON.stringify(agg.status()), /user-abc12|bmV3/, '/status names no one and holds no value');
    // No front proxy certificate, another CA's, or no user: 401, and the apiserver never asked.
    for (const over of [{ client: null }, { client: forgedProxy }, { headers: { 'X-Remote-Group': 'system:authenticated' } }]) {
      const refused = await ask(port, ca, { at: STORE, body: { data: { GH_TOKEN: 'bmV3' } }, ...over });

      assert.equal(refused.status, 401, JSON.stringify(over));
    }
    assert.equal(state.seen.length, 1, 'nothing more reached the apiserver');
    // A person whose principals do not name the store: refused here, as a 403, and nothing sent.
    const someone = await ask(port, ca, { at: STORE, headers: { ...person, 'X-Remote-User': 'u-other', 'X-Remote-Extra-Principalid': 'local://u-other' }, body: { data: { GH_TOKEN: 'bmV3' } } });

    assert.equal(someone.status, 403);
    assert.match(someone.body.message, /a secret store is written only by its own person: local---user-abc12 is not one of u-other's principals/);
    assert.equal(state.seen.length, 1);
    // Signed in with GitHub: Rancher forwards that provider's principal alone, and the store the page names
    // after the user's first principal (local://user-abc12) is still theirs.
    const github = await ask(port, ca, { at: STORE, headers: { ...person, 'X-Remote-Extra-Principalid': 'github_user://583231', 'X-Remote-Extra-Username': 'octocat' }, body: { data: { GH_TOKEN: 'bmV3' } } });

    assert.equal(github.status, 200, JSON.stringify(github.body));
    assert.equal(state.seen.length, 2);
    assert.equal(state.seen[1].path, `/api/v1/namespaces/dev-system/secrets/dev-secrets-${ OWNER }`);
    // And u-other signed in with GitHub is no closer to user-abc12's store.
    const otherGithub = await ask(port, ca, { at: STORE, headers: { ...person, 'X-Remote-User': 'u-other', 'X-Remote-Extra-Principalid': 'github_user://1' }, body: { data: { GH_TOKEN: 'bmV3' } } });

    assert.equal(otherGithub.status, 403);
    assert.equal(state.seen.length, 2);
    // A service account, or a member of system:masters, is not acted as (impersonate.mjs): nothing sent.
    for (const who of [{ 'X-Remote-User': 'system:serviceaccount:dev-system:x' }, { 'X-Remote-Group': ['system:masters'] }]) {
      const refused = await ask(port, ca, { at: STORE, headers: { ...person, ...who }, body: { data: { GH_TOKEN: 'bmV3' } } });

      assert.equal(refused.status, 403);
      assert.ok(!refused.body[UI_AGG_ANSWERED_BY], 'the process\'s own refusal is not the apiserver\'s');
    }
    assert.equal(state.seen.length, 2);
    // A body over the limit: 413, nothing sent.
    const big = await ask(port, ca, { at: STORE, body: { data: { GH_TOKEN: 'A'.repeat(UI_AGG_KUBE_BODY_LIMIT) } } });

    assert.equal(big.status, 413);
    assert.equal(state.seen.length, 2);
  } finally {
    await agg.stop();
    await apiserver.close();
  }
});

test('the guard: an identity the front proxy did not vouch for is not acted as, however it is shaped', async() => {
  const state = apiserverState({}, () => assert.fail('the apiserver was asked'));
  const apiserver = await fakeApiserver(state);
  const asCaller = uiAggCallerClient({ root: apiserver.root, tls: apiserver.tls, token: () => 'sa-token' });

  try {
    // A copy of the person, or a literal shaped like them: their principals pass this module's own
    // check, and the client still refuses, before anything is sent.
    const copy = JSON.parse(JSON.stringify(me));

    for (const identity of [copy, { ...me }, { user: { ...me.user }, frontProxy: 'system:auth-proxy' }]) {
      for (const [at, method, body] of [[STORE, 'PATCH', { data: { A: 'Yg==' } }], [INSTALL, 'DELETE', null], [AGENT, 'PUT', { spec: { token: 't' } }]]) {
        const answer = await uiAggKubeWrite({
          method, target: uiAggKubeTarget(at), query: new URLSearchParams(), contentType: method === 'PATCH' ? MERGE : 'application/json', text: body ? JSON.stringify(body) : '', identity, asCaller,
        });

        assert.equal(answer.status, 403, `${ method } ${ at }`);
        assert.match(answer.body.message, /acts only as a caller the apiserver's front proxy named on this request/);
      }
    }
    assert.equal(state.seen.length, 0);
  } finally {
    await apiserver.close();
  }
});

// ── The narrowing of each ───────────────────────────────────────────────────────────────────────

test('every write: its namespace, its one method, a dry run kept dry, its content type and a JSON object; refusals are never a 404 or a 503', async() => {
  const cases = [
    [STORE.replace('dev-system', 'kube-system'), {}, 400, new RegExp(`secretstores\\.${ UI_AGG_GROUP.replace(/\./g, '\\.') } are in dev-system, not kube-system`)],
    [`${ BASE }/namespaces/dev-system/installations/x`, { method: 'DELETE', body: null }, 400, /are cluster-scoped/],
    [STORE, { method: 'PUT' }, 405, /take PATCH on one object, not PUT/],
    [AGENT, { method: 'PATCH' }, 405, /take PUT on one object, not PATCH/],
    [`${ RANCHERS }/x`, { method: 'POST' }, 405, /take POST on the collection, not POST on one object/],
    [`${ BASE }/namespaces/dev-system/secretstores`, {}, 405, /take PATCH on one object/],
    [STORE, { query: 'dryRun=Server' }, 400, /dryRun=Server is not a dry run the apiserver takes/],
    [STORE, { contentType: 'application/json-patch+json' }, 415, /take application\/merge-patch\+json/],
    [STORE, { contentType: 'application/strategic-merge-patch+json' }, 415, /take application\/merge-patch\+json/],
    [AGENT, { method: 'PUT', contentType: MERGE }, 415, /take application\/json, not application\/merge-patch\+json/],
    [STORE, { body: [] }, 400, /not an object/],
  ];

  for (const [at, over, status, message] of cases) {
    const rec = recorder();
    const answer = await write(at, { ...over, rec });

    assert.equal(answer.status, status, `${ at } ${ JSON.stringify(over) }: ${ answer.body.message }`);
    assert.match(answer.body.message, message);
    assert.equal(rec.calls.length, 0, 'nothing sent');
    assert.ok(![404, 503].includes(answer.status));
  }
  const notJson = await uiAggKubeWrite({
    method: 'PATCH', target: uiAggKubeTarget(STORE), query: new URLSearchParams(), contentType: MERGE, text: '{', identity: me, asCaller: recorder().asCaller,
  });

  assert.equal(notJson.status, 400);
});

test('secretstores: only the person\'s own store, keys that are keys, base64 or null; a merge patch of the data, the store made when missing', async() => {
  // Each of the person's principals names a store they may write; no other does.
  for (const owner of ['local---user-abc12', 'github-user---583231']) {
    const rec = recorder();

    assert.equal((await write(`${ BASE }/namespaces/dev-system/secretstores/${ owner }`, { body: { data: { A: 'Yg==' } }, rec })).status, 200, owner);
    assert.equal(rec.calls[0].path.split('?')[0], `/api/v1/namespaces/dev-system/secrets/dev-secrets-${ owner }`);
  }
  for (const owner of ['user-abc12', 'anonymous', 'local---user-abc122', 'github-user---55104482']) {
    const rec = recorder();

    assert.equal((await write(`${ BASE }/namespaces/dev-system/secretstores/${ owner }`, { body: { data: { A: 'Yg==' } }, rec })).status, 403, owner);
    assert.equal(rec.calls.length, 0);
  }
  for (const body of [{}, { data: {} }, { data: [] }, { data: { 'a b': 'Yg==' } }, { data: { A: 'not base64!' } }, { data: { A: 1 } }, { data: { A: { x: 1 } } }, { data: { '': 'Yg==' } }]) {
    const rec = recorder();
    const answer = await write(STORE, { body, rec });

    assert.equal(answer.status, 422, JSON.stringify(body));
    assert.equal(rec.calls.length, 0);
  }
  // A clear is a null, which a merge patch removes; set keys are passed as they came.
  const rec = recorder();

  await write(STORE, { body: { data: { GH_TOKEN: 'bmV3', OLD: null, 'rancher.FIGMA_API_KEY': 'eA==' }, other: 'ignored' }, rec });
  assert.deepEqual(rec.calls[0].body, { metadata: { labels: { 'dev.rancher.io/kind': 'secrets', 'dev.rancher.io/owner': OWNER } }, data: { GH_TOKEN: 'bmV3', OLD: null, 'rancher.FIGMA_API_KEY': 'eA==' } });
  assert.equal(rec.calls[0].contentType, MERGE);
  // Not there yet: made with the keys that are set, and labelled; another tab's create in between is
  // merged into.
  const state = apiserverState();
  const made = recorder((request) => state.answer({ ...request, path: request.path.split('?')[0] }));
  const answer = await write(STORE, { body: { data: { GH_TOKEN: 'bmV3', OLD: null } }, rec: made });

  assert.equal(answer.status, 201);
  assert.deepEqual(made.calls.map((c) => c.method), ['PATCH', 'POST']);
  assert.deepEqual(state.store.get(`/api/v1/namespaces/dev-system/secrets/dev-secrets-${ OWNER }`), {
    apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { namespace: NS, name: `dev-secrets-${ OWNER }`, labels: { 'dev.rancher.io/kind': 'secrets', 'dev.rancher.io/owner': OWNER }, resourceVersion: '100' }, data: { GH_TOKEN: 'bmV3' },
  });
  const raced = recorder((request, n) => (n === 1 ? { status: 404, body: { kind: 'Status', code: 404 } } : n === 2 ? { status: 409, body: { kind: 'Status', code: 409 } } : { status: 200, body: {} }));

  assert.equal((await write(STORE, { body: { data: { A: 'Yg==' } }, rec: raced })).status, 200);
  assert.deepEqual(raced.calls.map((c) => c.method), ['PATCH', 'POST', 'PATCH']);
});

test('cloudcredentials/propagate: a cloud credential by name, a boolean, and one annotation patched, nothing else of the Secret', async() => {
  for (const [on, value] of [[true, 'true'], [false, null]]) {
    const rec = recorder();
    const answer = await write(PROPAGATE, { body: { spec: { propagate: on }, data: { stolen: 'eA==' }, metadata: { annotations: { other: 'x' } } }, rec });

    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body.metadata, { name: 'cc-abc12', namespace: 'cattle-global-data' });
    assert.equal(rec.calls.length, 1);
    assert.equal(rec.calls[0].method, 'PATCH');
    assert.equal(rec.calls[0].path, '/api/v1/namespaces/cattle-global-data/secrets/cc-abc12?fieldManager=ui-aggregator-api%3Auser-abc12');
    assert.deepEqual(rec.calls[0].body, { metadata: { annotations: { 'dev.rancher.io/propagate-to-instances': value } } });
  }
  for (const [at, body, status] of [
    [PROPAGATE.replace('cc-abc12', 'my-secret'), { spec: { propagate: true } }, 400],
    [PROPAGATE.replace('cc-abc12', 'cc-ABC'), { spec: { propagate: true } }, 400],
    [PROPAGATE, { spec: { propagate: 'true' } }, 422],
    [PROPAGATE, { propagate: true }, 422],
  ]) {
    const rec = recorder();

    assert.equal((await write(at, { body, rec })).status, status, `${ at } ${ JSON.stringify(body) }`);
    assert.equal(rec.calls.length, 0);
  }
  // A credential that is gone is the apiserver's 404, marked as its own so the page shows it.
  const gone = await write(PROPAGATE, { body: { spec: { propagate: true } }, rec: recorder(() => ({ status: 404, body: { kind: 'Status', code: 404, message: 'secrets "cc-abc12" not found' } })) });

  assert.equal(gone.status, 404);
  assert.equal(gone.body[UI_AGG_ANSWERED_BY], 'apiserver');
});

test('agentcredentials: the agent pod\'s one credential, written whole from its three values, replaced or made', async() => {
  const spec = { token: 'token-abcde:s3cr3t', user: 'user-abc12', tokenId: 'token-abcde' };
  const b64 = (text) => Buffer.from(text).toString('base64');
  const secret = {
    apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { namespace: 'dev-agents', name: 'agent-credential', labels: { app: 'agent' } }, data: { token: b64(spec.token), user: b64(spec.user), tokenId: b64(spec.tokenId) },
  };
  const rec = recorder();
  const answer = await write(AGENT, {
    method: 'PUT', body: { spec: { ...spec, extra: 'x' }, metadata: { name: 'other', labels: { evil: 'yes' } }, type: 'kubernetes.io/service-account-token' }, rec,
  });

  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body, { kind: 'AgentCredential', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'agent-credential', namespace: 'dev-agents' } });
  assert.equal(rec.calls.length, 1);
  assert.equal(rec.calls[0].method, 'PUT');
  assert.equal(rec.calls[0].path, '/api/v1/namespaces/dev-agents/secrets/agent-credential?fieldManager=ui-aggregator-api%3Auser-abc12');
  assert.deepEqual(rec.calls[0].body, secret);
  assert.doesNotMatch(rec.calls[0].note, /s3cr3t/);
  // Not there: made; made by another tab meanwhile: replaced.
  const made = recorder((request, n) => (n === 1 ? { status: 404, body: { code: 404 } } : n === 2 ? { status: 409, body: { code: 409 } } : { status: 200, body: {} }));

  assert.equal((await write(AGENT, { method: 'PUT', body: { spec }, rec: made })).status, 200);
  assert.deepEqual(made.calls.map((c) => `${ c.method } ${ c.path.split('?')[0] }`), [
    'PUT /api/v1/namespaces/dev-agents/secrets/agent-credential', 'POST /api/v1/namespaces/dev-agents/secrets', 'PUT /api/v1/namespaces/dev-agents/secrets/agent-credential',
  ]);
  assert.deepEqual(made.calls[1].body, secret);
  for (const [at, body, status] of [
    [AGENT.replace('agent-credential', 'rancher-x'), { spec }, 400],
    [AGENT.replace('dev-agents', 'dev-system'), { spec }, 400],
    [AGENT, { spec: { ...spec, token: '' } }, 422],
    [AGENT, { spec: { ...spec, token: 'a b' } }, 422],
    [AGENT, { spec: { ...spec, token: 'x'.repeat(513) } }, 422],
    [AGENT, { spec: { ...spec, user: 'a/b' } }, 422],
    [AGENT, { token: spec.token }, 422],
  ]) {
    const none = recorder();

    assert.equal((await write(at, { method: 'PUT', body, rec: none })).status, status, `${ at } ${ JSON.stringify(body) }`);
    assert.equal(none.calls.length, 0);
  }
});

test('ranchercredentials: an instance\'s agent credential, made once as rancher-<name> from the name and the token', async() => {
  const token = 'a'.repeat(54);
  const rec = recorder(() => ({ status: 201, body: {} }));
  const answer = await write(RANCHERS, {
    method: 'POST', body: { metadata: { name: 'r1', namespace: 'kube-system', labels: { evil: 'yes' } }, spec: { token }, stringData: { other: 'x' } }, rec,
  });

  assert.equal(answer.status, 201);
  assert.deepEqual(answer.body, { kind: 'RancherCredential', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'r1', namespace: 'dev-agents' } });
  assert.equal(rec.calls[0].method, 'POST');
  assert.equal(rec.calls[0].path, '/api/v1/namespaces/dev-agents/secrets?fieldManager=ui-aggregator-api%3Auser-abc12');
  assert.deepEqual(rec.calls[0].body, {
    apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { namespace: 'dev-agents', name: 'rancher-r1', labels: { 'dev.rancher.io/kind': 'rancher-agent-credential', 'dev.rancher.io/rancher': 'r1' } }, data: { token: Buffer.from(`dev-agent:${ token }`).toString('base64') },
  });
  // An existing one is the apiserver's 409, passed through and marked: made once, as the page always did.
  const exists = await write(RANCHERS, { method: 'POST', body: { metadata: { name: 'r1' }, spec: { token } }, rec: recorder(() => ({ status: 409, body: { kind: 'Status', code: 409, message: 'already exists' } })) });

  assert.equal(exists.status, 409);
  assert.equal(exists.body[UI_AGG_ANSWERED_BY], 'apiserver');
  for (const body of [{ metadata: { name: 'R1' }, spec: { token } }, { metadata: { name: 'a'.repeat(33) }, spec: { token } }, { metadata: { name: 'r1' }, spec: { token: 'short' } }, { metadata: { name: 'r1' }, spec: { token: `${ token }:x` } }, { spec: { token } }]) {
    const none = recorder();

    assert.equal((await write(RANCHERS, { method: 'POST', body, rec: none })).status, 422, JSON.stringify(body));
    assert.equal(none.calls.length, 0);
  }
});

test('installations: only one this product made; the cleanup finalizer put on while unchanged, then the delete; a dry run stays dry', async() => {
  const at = '/apis/appsplus.io/v1alpha1/appinstances/preview-lte-c4b';
  const instance = (labels, extra = {}) => ({
    [at]: {
      apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', metadata: { name: 'preview-lte-c4b', resourceVersion: '7', labels, finalizers: ['other/keep'], ...extra }, spec: {},
    },
  });
  const run = async(objects, query = '') => {
    const state = apiserverState(objects);
    const rec = recorder((request) => state.answer({ ...request, path: request.path.split('?')[0], query: request.path.split('?')[1] || '' }));
    const answer = await write(INSTALL, {
      method: 'DELETE', body: null, query, rec,
    });

    return { answer, state, rec };
  };
  // A share (the workspace label naming it): the finalizer added beside the others, with a test of
  // the resourceVersion, then the delete; both as the caller.
  const share = await run(instance({ 'dev.rancher.io/workspace': 'preview-lte-c4b' }));

  assert.equal(share.answer.status, 200, JSON.stringify(share.answer.body));
  assert.deepEqual(share.answer.body, { kind: 'Installation', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'preview-lte-c4b' } });
  assert.deepEqual(share.rec.calls.map((c) => c.method), ['GET', 'PATCH', 'DELETE']);
  assert.deepEqual(share.rec.calls[1].body, [{ op: 'test', path: '/metadata/resourceVersion', value: '7' }, { op: 'add', path: '/metadata/finalizers', value: ['other/keep', 'appsplus.io/cleanup'] }]);
  assert.equal(share.rec.calls[1].contentType, 'application/json-patch+json');
  assert.equal(share.rec.calls[0].path, at, 'a read takes no field manager');
  assert.equal(share.rec.calls[2].path, at, 'nor a delete');
  assert.ok(!share.state.store.has(at));
  // rancher-master (the app label naming it) and a Rancher instance (its kind), with the finalizer on
  // already: just the delete.
  for (const labels of [{ 'dev.rancher.io/app': 'preview-lte-c4b' }, { 'dev.rancher.io/kind': 'rancher' }]) {
    const done = await run(instance(labels, { finalizers: ['appsplus.io/cleanup'] }));

    assert.equal(done.answer.status, 200);
    assert.deepEqual(done.rec.calls.map((c) => c.method), ['GET', 'DELETE']);
  }
  // Already going: just the delete again.
  assert.deepEqual((await run(instance({ 'dev.rancher.io/workspace': 'preview-lte-c4b' }, { deletionTimestamp: '2026-11-15T00:00:00Z' }))).rec.calls.map((c) => c.method), ['GET', 'DELETE']);
  // Not this product's: refused, nothing changed.
  for (const labels of [{}, { 'dev.rancher.io/workspace': 'other' }, { 'dev.rancher.io/app': 'rancher-master' }, { 'dev.rancher.io/kind': 'secrets' }]) {
    const other = await run(instance(labels));

    assert.equal(other.answer.status, 403, JSON.stringify(labels));
    assert.match(other.answer.body.message, /removes only the Installations this product makes/);
    assert.deepEqual(other.rec.calls.map((c) => c.method), ['GET']);
    assert.ok(other.state.store.has(at));
  }
  // Gone already: the apiserver's 404, marked, so the page does not take it for an absent aggregator.
  const gone = await run({});

  assert.equal(gone.answer.status, 404);
  assert.equal(gone.answer.body[UI_AGG_ANSWERED_BY], 'apiserver');
  // Changed between the read and the patch: the test fails, the delete is not made.
  const raced = apiserverState(instance({ 'dev.rancher.io/workspace': 'preview-lte-c4b' }));
  const racing = recorder((request, n) => {
    if (n === 2) {
      raced.store.get(at).metadata.resourceVersion = '8';
    }

    return raced.answer({ ...request, path: request.path.split('?')[0] });
  });
  const lost = await write(INSTALL, { method: 'DELETE', body: null, rec: racing });

  assert.equal(lost.status, 422);
  assert.deepEqual(racing.calls.map((c) => c.method), ['GET', 'PATCH']);
  assert.ok(raced.store.has(at));
  // A dry run: every write asked as one, so nothing is changed.
  const dry = await run(instance({ 'dev.rancher.io/workspace': 'preview-lte-c4b' }), 'dryRun=All');

  assert.deepEqual(dry.rec.calls.map((c) => `${ c.method } ${ c.path.split('?')[1] || '' }`), ['GET ', 'PATCH fieldManager=ui-aggregator-api%3Auser-abc12&dryRun=All', 'DELETE dryRun=All']);
  assert.equal(dry.answer.body.dryRun, true);
  // Not a name: refused before anything is read.
  const rec = recorder();

  assert.equal((await write(`${ BASE }/installations/Bad_Name`, { method: 'DELETE', body: null, rec })).status, 400);
  assert.equal(rec.calls.length, 0);
});

test('what comes back: the apiserver\'s failures marked as its own; the process\'s own answers (it may not impersonate yet, it could not reach the apiserver) not', async() => {
  const answers = [
    [{ status: 403, body: { kind: 'Status', code: 403, message: 'secrets "dev-secrets-x" is forbidden: User "user-abc12" cannot patch resource "secrets"' } }, 'apiserver'],
    [{ status: 503, body: { kind: 'Status', code: 503, message: 'the server is currently unable to handle the request' } }, 'apiserver'],
    [{ status: 422, body: { kind: 'Status', code: 422, message: 'invalid' } }, 'apiserver'],
    [{ status: 503, body: { kind: 'Status', code: 503, message: 'ui-aggregator-api may not act as its callers yet (its ClusterRole lacks impersonate): x' } }, undefined],
    [{ status: 403, body: { kind: 'Status', code: 403, message: 'ui-aggregator-api never acts as a member of system:masters, which no authorizer checks; make this change directly (x)' } }, undefined],
    [{ status: 502, body: { kind: 'Status', code: 502, message: 'could not reach the apiserver: ECONNREFUSED' } }, undefined],
  ];

  for (const [given, by] of answers) {
    const answer = await write(PROPAGATE, { body: { spec: { propagate: true } }, rec: recorder(() => structuredClone(given)) });

    assert.equal(answer.status, given.status);
    assert.equal(answer.body[UI_AGG_ANSWERED_BY], by, given.body.message);
    assert.equal(answer.body.message, given.body.message);
  }
});

// ── The page ────────────────────────────────────────────────────────────────────────────────────

test('the page\'s road: through the aggregator, through Steve only on a 404 or a 503 the apiserver did not answer, noted either way; a 403 shown', async() => {
  assert.equal(uiAggKubePath('secretstores', { namespace: 'dev-system', name: OWNER }), STORE);
  assert.equal(uiAggKubePath('cloudcredentials', { namespace: 'cattle-global-data', name: 'cc-abc12', sub: 'propagate' }), PROPAGATE);
  assert.equal(uiAggKubePath('ranchercredentials', { namespace: 'dev-agents' }), RANCHERS);
  assert.equal(uiAggKubePath('installations', { name: 'preview-lte-c4b' }), INSTALL);
  assert.equal(uiAggKubePath('installations', { name: 'a/b' }), `${ BASE }/installations/a%2Fb`);
  const run = async(failure) => {
    const notes = [];
    const calls = { aggregator: 0, steve: 0 };
    let outcome;

    try {
      outcome = await uiAggKubeWriteOr({
        action:        'patch secretstores',
        name:          OWNER,
        viaAggregator: async() => {
          calls.aggregator++;
          if (failure) {
            throw Object.assign(new Error(failure.message || 'no'), failure);
          }

          return { kind: 'SecretStore' };
        },
        viaSteve: async() => {
          calls.steve++;

          return { kind: 'Secret' };
        },
        note: (n) => notes.push(n),
        now:  () => Date.UTC(2026, 10, 15),
      });
    } catch (e) {
      outcome = e;
    }

    return { outcome, calls, notes };
  };
  const ok = await run(null);

  assert.deepEqual(ok.outcome, { kind: 'SecretStore' });
  assert.deepEqual(ok.calls, { aggregator: 1, steve: 0 });
  assert.deepEqual(ok.notes, [{
    action: 'patch secretstores', name: OWNER, path: 'ui-aggregator-api', status: 200, why: '', at: '2026-11-15T00:00:00.000Z',
  }]);
  for (const failure of [{ status: 404, message: 'the server could not find the requested resource' }, { status: 503, message: 'service unavailable' }]) {
    const absent = await run(failure);

    assert.deepEqual(absent.outcome, { kind: 'Secret' });
    assert.deepEqual(absent.calls, { aggregator: 1, steve: 1 });
    assert.equal(absent.notes[0].path, 'steve');
    assert.equal(absent.notes[0].status, failure.status);
    assert.match(absent.notes[0].why, new RegExp(`ui-aggregator-api answered ${ failure.status }`));
  }
  for (const failure of [
    { status: 404, message: 'secrets "cc-x" not found', [UI_AGG_ANSWERED_BY]: 'apiserver' }, { status: 503, message: 'x', [UI_AGG_ANSWERED_BY]: 'apiserver' },
    { status: 403, message: 'cannot patch' }, { status: 401 }, { status: 409 }, { status: 422 }, { status: 400 }, { status: 502 }, { status: 0, message: 'Failed to fetch' },
  ]) {
    const shown = await run(failure);

    assert.equal(shown.outcome.status, failure.status, JSON.stringify(failure));
    assert.equal(shown.calls.steve, 0, `${ JSON.stringify(failure) } is not routed around`);
    assert.equal(shown.notes[0].path, 'ui-aggregator-api');
  }
  assert.equal(uiAggKubeAbsent({ status: 404 }), true);
  assert.equal(uiAggKubeAbsent({ status: 404, [UI_AGG_ANSWERED_BY]: 'apiserver' }), false);
  assert.equal(uiAggKubeAbsent({ status: 404, [UI_AGG_ANSWERED_BY]: 'dev-api' }), false);
});

test('the page\'s wiring: each moved write builds its path, sends the named fields, keeps the old road as viaSteve and notes it', () => {
  const api = read('api.ts');
  const save = fnSlice(api, 'export async function saveSecrets(');

  assert.match(save, /const data = Object\.fromEntries\(Object\.entries\(changes\)\.map\(\(\[key, value\]\) => \[key, value === '' \? null : encodeSecret\(value\)\]\)\);/);
  assert.match(save, /action:\s+`patch \$\{ UI_AGG_SECRET_STORES \}`,\n\s+name:\s+owner,\n\s+viaAggregator: \(\) => devFetch\(`\$\{ clusterBase\(DEFAULT_CLUSTER\) \}\$\{ uiAggKubePath\(UI_AGG_SECRET_STORES, \{ namespace: DEV_SYSTEM_NAMESPACE, name: owner \}\) \}`, \{\n\s+method: 'PATCH', headers: \{ 'Content-Type': 'application\/merge-patch\+json' \}, body: JSON\.stringify\(\{ data \}\),/);
  assert.match(save, /viaSteve: \(\) => saveSecretsViaSteve\(changes\),\n\s+note:\s+notePageWrite,/);
  assert.match(fnSlice(api, 'export async function setCloudCredentialPropagate('), /uiAggKubePath\(UI_AGG_CLOUD_CREDENTIALS, \{ namespace: UI_AGG_CLOUD_NAMESPACE, name: id, sub: UI_AGG_PROPAGATE \}\)[\s\S]*body: JSON\.stringify\(\{ spec: \{ propagate: on \} \}\)[\s\S]*viaSteve: \(\) => setCloudCredentialPropagateViaSteve\(id, on\)/);
  // The owner the page names its store after is the rule the aggregator checks it by.
  assert.match(api, /import \{ uiAggOwnerName \} from '\.\/ui-aggregator-api\/owner-name\.mjs';/);
  assert.match(api, /const sanitiseOwner = uiAggOwnerName;/);
  // Of the person's local principal since multi-user P2.1 (I2), which the aggregator adds to every session's own.
  assert.match(api, /secretOwner = user\?\.id \? sanitiseOwner\(`local:\/\/\$\{ user\.id \}`\) : '';/);
  assert.doesNotMatch(api, /function fingerprint\(|MAX_OWNER_LENGTH|migrateGithubToken|GITHUB_SECRET/);
  assert.doesNotMatch(read('pages/Settings.vue'), /migrateGithubToken/);
  const credential = read('credential.ts');

  assert.match(fnSlice(credential, 'async function writeSecret('), /uiAggKubePath\(UI_AGG_AGENT_CREDENTIALS, \{ namespace: AGENT_NS, name: AGENT_CREDENTIAL_SECRET \}\)[\s\S]*method: 'PUT', body: JSON\.stringify\(\{ spec: \{ token: minted\.token, user: minted\.userId, tokenId: minted\.id \} \}\)[\s\S]*viaSteve: \(\) => writeSecretViaSteve\(minted\)/);
  const ranchers = read('ranchers.ts');

  assert.match(fnSlice(ranchers, 'async function storeAgentBearer('), /uiAggKubePath\(UI_AGG_RANCHER_CREDENTIALS, \{ namespace: AGENT_NS \}\)[\s\S]*method: 'POST', body: JSON\.stringify\(\{ metadata: \{ name \}, spec: \{ token \} \}\)[\s\S]*viaSteve: \(\) => storeAgentBearerViaSteve\(name, token\)[\s\S]*\}\)\.catch\(\(\) => null\);/);
  assert.match(fnSlice(ranchers, 'export async function deleteRancherInstance('), /await removeInstallation\(name, \(\) => instance\.remove\(\)\);/);
  const apps = read('apps.ts');

  assert.match(fnSlice(apps, 'export function removeInstallation('), /viaAggregator: \(\) => devFetch\(`\$\{ clusterBase\('local'\) \}\$\{ uiAggKubePath\(UI_AGG_INSTALLATIONS, \{ name \}\) \}`, \{ method: 'DELETE' \}\),\n\s+viaSteve,\n\s+note:\s+notePageWrite,/);
  assert.match(fnSlice(apps, 'export async function deleteInstance('), /await removeInstallation\(name, async\(\) => \{\n\s+await ensureCleanupFinalizer\(name\)/);
  assert.match(fnSlice(apps, 'export async function deleteWorkspaceInstance('), /await removeInstallation\(name, async\(\) => \{[\s\S]*await ensureCleanupFinalizer\(name\)[\s\S]*instance\.remove\(\)/);
  // Every one is noted for window.__devCalls.writes(), with its road.
  for (const [file, head] of [['api.ts', 'export async function saveSecrets('], ['api.ts', 'export async function setCloudCredentialPropagate('], ['credential.ts', 'async function writeSecret('], ['ranchers.ts', 'async function storeAgentBearer('], ['apps.ts', 'export function removeInstallation(']]) {
    assert.match(fnSlice(read(file), head), /uiAggKubeWriteOr\(\{[\s\S]*note:\s+notePageWrite,/, `${ file } ${ head }`);
  }
  assert.match(read('page-calls.ts'), /path: 'ui-aggregator-api' \| 'dev-api' \| 'steve';/);
});

test('the page\'s automations: a definition saved and removed through dev-api, through Steve only while dev-api\'s route is absent; `team` is not a name', () => {
  const defs = read('agent-defs.ts');

  // Since multi-user P2.13 named by its owner (`byOwner`), and by its name alone on a dev-api before phase 2.
  assert.match(fnSlice(defs, 'export async function saveAgent('), /await viaDevApiOrSteve\('PUT \/automations\/\{name\}', def\.name, \(\) => byOwner\(def\.name, '', \(path\) => devApi\(path, \{ method: 'PUT', body: JSON\.stringify\(def\) \}\)\), \(\) => saveAgentViaSteve\(def\)\);/);
  assert.match(fnSlice(defs, 'export async function deleteAgent('), /await viaDevApiOrSteve\('DELETE \/automations\/\{name\}', name, \(\) => byOwner\(name, '', \(path\) => devApi\(path, \{ method: 'DELETE' \}\)\), \(\) => deleteAgentViaSteve\(name\)\);/);
  const fallback = fnSlice(defs, 'async function viaDevApiOrSteve(');

  assert.match(fallback, /if \(!\[404, 503\]\.includes\(Number\(e\?\.status\)\)\) \{\n\s+throw e;/);
  assert.match(fallback, /path: 'steve'/);
  // `defs` since step 10, which is dev-api's list of them (GET /automations/defs).
  assert.match(defs, /const RESERVED = new Set\(\['events', 'status', 'runs', 'mutes', 'team', 'defs'\]\);/);
  // Through the aggregator's devapis/proxy, which forwards them: both routes are on its allowlist.
  assert.ok(uiAggDevApiAllowed('PUT', '/automations/review-mine'));
  assert.ok(uiAggDevApiAllowed('DELETE', '/automations/review-mine'));
  assert.ok(!uiAggDevApiAllowed('PATCH', '/automations/review-mine'));
  assert.ok(!uiAggDevApiAllowed('PUT', '/automations/Review'));
});

// ── dev-api: an automation's definition ─────────────────────────────────────────────────────────

/** A ConfigMap store for dev-api's own apiserver client. */
function configMaps(objects = {}, conflicts = 0) {
  const store = new Map(Object.entries(structuredClone(objects)));
  const calls = [];
  let refuse = conflicts;

  async function k8s(at, init = {}) {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ at }`);
    if (method === 'GET') {
      if (!store.has(at)) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return structuredClone(store.get(at));
    }
    if (method === 'DELETE') {
      if (!store.delete(at)) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return {};
    }
    if (refuse > 0) {
      refuse -= 1;
      throw Object.assign(new Error('conflict'), { status: 409 });
    }
    const body = JSON.parse(init.body);

    store.set(method === 'POST' ? `${ at }/${ body.metadata.name }` : at, body);

    return body;
  }

  return { store, calls, k8s };
}

const CMS = '/api/v1/namespaces/dev-system/configmaps';
const failure = (status, message) => Object.assign(new Error(message), { status });

function automations(cms) {
  const seen = { forgot: 0, dropped: [] };
  const writes = automationWritesFor({
    k8s:        cms.k8s,
    namespace:  NS,
    failure,
    callerName: (req) => String(req?.devCaller?.username || ''),
    forget:     () => {
      seen.forgot += 1;
    },
    dropRuns: (name) => seen.dropped.push(name),
  });

  return { writes, seen };
}

test('dev-api saves a definition as the page did, names who wrote it, and forgets the definitions it held', async() => {
  const cms = configMaps();
  const { writes, seen } = automations(cms);
  const def = {
    name: 'review-mine', description: 'd', prompt: '/my-pr-review', triggers: [{ type: 'manual' }], enabled: true, createdAt: '', updatedAt: 'old',
  };
  const saved = await writes.save('review-mine', def, { devCaller: { username: 'user-abc12' } });
  const cm = cms.store.get(`${ CMS }/dev-agent-review-mine`);

  assert.equal(saved.automation.name, 'review-mine');
  assert.ok(saved.automation.createdAt && saved.automation.createdAt === saved.automation.updatedAt);
  assert.deepEqual(cm.metadata, {
    namespace: NS, name: 'dev-agent-review-mine', labels: { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': 'review-mine' }, annotations: { [AUTOMATION_WRITE_BY]: 'user-abc12' },
  });
  assert.deepEqual(JSON.parse(cm.data['agent.json']), saved.automation);
  assert.equal(AUTOMATION_WRITE_BY, 'dev.rancher.io/written-by');
  assert.equal(seen.forgot, 1);
  // Saved again by a write nobody is known for (the service proxy, an older tab): createdAt kept, the
  // writer removed rather than left naming the last person.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const again = await writes.save('review-mine', { ...def, enabled: false }, {});
  const after = cms.store.get(`${ CMS }/dev-agent-review-mine`);

  assert.equal(again.automation.createdAt, saved.automation.createdAt);
  assert.notEqual(again.automation.updatedAt, saved.automation.updatedAt);
  assert.equal(again.automation.enabled, false);
  assert.deepEqual(after.metadata.annotations, {});
  assert.deepEqual(cms.calls.filter((c) => !c.startsWith('GET')), [`POST ${ CMS }`, `PUT ${ CMS }/dev-agent-review-mine`]);
  // A 409 is tried again, twice; a third is the answer.
  const busy = configMaps({}, 2);

  assert.equal((await automations(busy).writes.save('review-mine', def, {})).automation.name, 'review-mine');
  await assert.rejects(automations(configMaps({}, 3)).writes.save('review-mine', def, {}), (e) => e.status === 409);
  // Not a name, a reserved word, or a body for another: 400, nothing written.
  for (const [name, body] of [['Review', def], ['team', { ...def, name: 'team' }], ['mutes', { ...def, name: 'mutes' }], ['x'.repeat(41), {}], ['review-mine', { ...def, name: 'other' }], ['review-mine', []], ['review-mine', null]]) {
    const none = configMaps();

    await assert.rejects(automations(none).writes.save(name, body, {}), (e) => e.status === 400, name);
    assert.deepEqual(none.calls, []);
  }
  assert.equal(automationWriteNameOk('review-mine'), true);
  assert.equal(automationWriteNameOk('team'), false);
  // A stored text that does not parse has no createdAt to keep.
  const body = automationWriteBody({ metadata: { name: 'dev-agent-x', annotations: { [AUTOMATION_WRITE_BY]: 'old' } }, data: { 'agent.json': '{' } }, { name: 'x' }, {
    namespace: NS, name: 'x', who: '', now: 'T',
  });

  assert.equal(body.stored.createdAt, 'T');
  assert.deepEqual(body.body.metadata.annotations, {});
});

test('dev-api removes a definition, what was kept beside it and its runs; a missing one is already removed', async() => {
  const cms = configMaps({ [`${ CMS }/dev-agent-review-mine`]: { metadata: {} }, [`${ CMS }/dev-agent-runs-review-mine`]: { metadata: {} } });
  const { writes, seen } = automations(cms);

  assert.deepEqual(await writes.remove('review-mine'), { ok: true });
  assert.equal(cms.store.size, 0);
  assert.deepEqual(cms.calls, [`DELETE ${ CMS }/dev-agent-review-mine`, `DELETE ${ CMS }/dev-agent-runs-review-mine`, `DELETE ${ CMS }/dev-agent-watch-review-mine`]);
  assert.deepEqual(seen.dropped, ['review-mine']);
  assert.equal(seen.forgot, 1);
  await assert.rejects(writes.remove('status'), (e) => e.status === 400);
  // Another failure is the answer, and the runs are kept for a removal that did not happen.
  const broken = configMaps();

  broken.k8s = async() => {
    throw failure(403, 'forbidden');
  };
  const sad = automations(broken);

  await assert.rejects(sad.writes.remove('review-mine'), (e) => e.status === 403);
  assert.deepEqual(sad.seen.dropped, []);
});

test('dev-api\'s wiring: the two routes after mutes and team, their spec, the module inlined, the runs\' drop shared', () => {
  const server = read('dev-api/server.mjs');
  const routes = server.slice(server.indexOf('const routes = ['));

  assert.ok(routes.indexOf("['PUT', /^\\/automations\\/mutes$/") < routes.indexOf("['PUT', /^\\/automations\\/([a-z0-9-]+)$/"));
  assert.ok(routes.indexOf("['PUT', /^\\/automations\\/team$/") < routes.indexOf("['PUT', /^\\/automations\\/([a-z0-9-]+)$/"));
  // Since multi-user P2.9 each in the caller's own scope, refused for someone with no record before Finish.
  assert.match(server, /\['PUT', \/\^\\\/automations\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m, url, body, req\) => automationWrites\.save\(m\[1\], body, req, \{ scope: people\.scope\(await personHere\(req, \{ write: true \}\)\) \}\), 'p'\],\n\s+\['DELETE', \/\^\\\/automations\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m, url, body, req\) => automationWrites\.remove\(m\[1\], \{ scope: people\.scope\(await personHere\(req, \{ write: true \}\)\) \}\), 'p'\],/);
  assert.match(server, /const automationWrites = automationWritesFor\(\{\n\s+k8s,\n\s+namespace:\s+NAMESPACE,\n\s+failure,\n\s+callerName: callerWriteName,\n\s+dropRuns:\s+dropAutoRuns,\n\s+forget:\s+\(\) => \{\n\s+auto\.defs\.at = 0;/);
  assert.match(server, /\['DELETE', \/\^\\\/automations\\\/\(\[a-z0-9-\]\+\)\\\/runs\$\/, async\(m\) => \{\n\s+dropAutoRuns\(m\[1\]\);/);
  assert.match(server, /'\/automations\/\{name\}': \{\n\s+parameters: \[\{[\s\S]*?put: \{\n\s+operationId: 'saveAutomation',[\s\S]*?delete: \{\n\s+operationId: 'deleteAutomation',/);
  const shipped = devApiSource();

  for (const name of ['function automationWritesFor(', 'function automationWriteBody(', "const AUTOMATION_WRITE_BY = 'dev.rancher.io/written-by';", 'function dropAutoRuns(']) {
    assert.ok(shipped.includes(name), name);
  }
  assert.doesNotMatch(read('dev-api/automation-writes.mjs'), /^import /m);
  assert.ok(!shipped.includes('uiAgg'));
});

// ── The owner rule, shared ──────────────────────────────────────────────────────────────────────

test('the owner rule: a principal named as the page has always named its store, in one module the page and the aggregator share', () => {
  assert.equal(uiAggOwnerName('local://user-abc12'), 'local---user-abc12');
  assert.equal(uiAggOwnerName('github_user://583231'), 'github-user---583231');
  assert.equal(uiAggOwnerName(''), 'anonymous');
  assert.equal(uiAggOwnerName('://'), 'anonymous');
  assert.equal(uiAggOwnerName('Local://User.Name-'), 'local---user.name');
  // A long principal keeps a fingerprint of the whole, so two that share forty characters do not
  // share a store; within the 63 a name may be, with `dev-secrets-`.
  const a = uiAggOwnerName(`activedirectory_user://CN=${ 'x'.repeat(40) },OU=a`);
  const b = uiAggOwnerName(`activedirectory_user://CN=${ 'x'.repeat(40) },OU=b`);

  assert.notEqual(a, b);
  assert.ok(a.length <= 40 && `dev-secrets-${ a }`.length <= 63, a);
  assert.match(a, /^activedirectory-user---cn-x{5}-[0-9a-z]{7,8}$/);
});

// ── RBAC ────────────────────────────────────────────────────────────────────────────────────────

test('the RBAC: the five writes (six since P1.7), each its one verb, bound to no one (aggregated into edit and admin until P1.5); the process gains no right', () => {
  const objects = uiAggregatorObjects({ namespace: NS });

  assert.deepEqual(objects.kubeWritersRole, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRole',
    // Aggregated into edit and admin until P1.5 (multiuser-p1-no-aggregation.test.mjs).
    metadata:   { name: UI_AGG_KUBE_WRITERS, labels: { app: UI_AGG_NAME } },
    rules: [
      { apiGroups: [UI_AGG_GROUP], resources: ['secretstores', 'cloudcredentials/propagate'], verbs: ['patch'] },
      { apiGroups: [UI_AGG_GROUP], resources: ['agentcredentials'], verbs: ['update'] },
      { apiGroups: [UI_AGG_GROUP], resources: ['ranchercredentials'], verbs: ['create'] },
      { apiGroups: [UI_AGG_GROUP], resources: ['installations'], verbs: ['delete'] },
      // Multi-user P1.7: an Installation's credential values (multiuser-p1-values-page.test.mjs).
      { apiGroups: [UI_AGG_GROUP], resources: ['installationvalues'], verbs: ['update'] },
    ],
  });
  assert.equal(UI_AGG_KUBE_WRITERS, 'ui-aggregator-api-kube-writers');
  // Each resource in discovery is granted exactly the verbs it serves.
  const served = Object.fromEntries(uiAggResourceList().resources.slice(6, 13).filter((r) => r.verbs.length).map((r) => [r.name, r.verbs]));
  const granted = {};

  for (const rule of objects.kubeWritersRole.rules) {
    for (const resource of rule.resources) {
      granted[resource] = rule.verbs;
    }
  }
  assert.deepEqual(granted, served);
  const all = Object.values(objects).filter((o) => o && o.kind);

  assert.ok(!all.some((o) => o.roleRef?.name === UI_AGG_KUBE_WRITERS), 'bound to no one of its own');
  // The process: impersonation as C2 left it, the Role as C3 left it, nothing new.
  assert.deepEqual(objects.clusterRole.rules, [
    {
      apiGroups: ['apiregistration.k8s.io'], resources: ['apiservices'], resourceNames: [`${ UI_AGG_VERSION }.${ UI_AGG_GROUP }`], verbs: ['get', 'patch'],
    },
    { apiGroups: [''], resources: ['users', 'groups'], verbs: ['impersonate'] },
    { apiGroups: ['authentication.k8s.io'], resources: ['uids', 'userextras/principalid', 'userextras/requesthost', 'userextras/requesttokenid', 'userextras/username'], verbs: ['impersonate'] },
  ]);
  assert.equal(objects.role.rules.length, 3);
  // Installed with the other roles, kept current as they are, after C4a's and before the Deployment.
  const install = fnSlice(read('api.ts'), 'export async function ensureUiAggregatorApi(');

  assert.match(install, /await ensureVersioned\('rbac\.authorization\.k8s\.io\.clusterroles', null, UI_AGG_KUBE_WRITERS, objects\.kubeWritersRole, 'rules', base\);/);
  assert.ok(install.indexOf('objects.writersRole,') < install.indexOf('objects.kubeWritersRole,') && install.indexOf('objects.kubeWritersRole,') < install.indexOf('objects.deployment,'));
});

// ── The process, and the sizes ──────────────────────────────────────────────────────────────────

test('the process makes C4b\'s calls through one function, entered only with a vouched identity, and the size budgets hold', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;
  const aggregator = read('ui-aggregator-api/aggregator.mjs');

  assert.match(aggregator, /const change = identity\.user \? uiAggKubeTarget\(url\.pathname\) : null;/);
  assert.equal((aggregator.match(/kubeWriteRoute\(/g) || []).length, 2, 'defined once, called once');
  assert.equal((fnSlice(shipped, 'async function uiAggKubeWrite(').match(/await asCaller\(identity,/g) || []).length, 1);
  for (const name of ['function uiAggSecretStore(', 'function uiAggPropagate(', 'function uiAggAgentCredential(', 'function uiAggRancherCredential(', 'function uiAggUninstall(', 'function uiAggOwnerName(']) {
    assert.ok(shipped.includes(name), name);
    // None calls the client itself: each is handed `as`, which is the one call.
    assert.doesNotMatch(fnSlice(shipped, name), /asCaller/, name);
  }
  // No new builtin, and the impersonation module as C2 left it.
  assert.equal((shipped.match(/process\.getBuiltinModule\(/g) || []).length, 4);
  assert.doesNotMatch(read('ui-aggregator-api/kube-writes.mjs'), /Impersonate-|getBuiltinModule/);
  // ui-aggregator-api: 80 KB since C4b and 92 KB since C5 (tests/ui-aggregator-api-size.test.mjs says why); C4a left it at 63,363.
  assert.ok(agg - MU_P1.aggregator - MU_P2.aggregator < 92_000 && agg > 70_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  // dev-api: under its PUT budget, and grown by C4b's pieces alone (tests/c4b-share.mjs).
  const devSource = devApiSource();
  const share = c4bShare(devSource);

  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  assert.ok(share > 3_500 && share < 6_500, `C4b's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - C4B_SCATTERED - c5Share(devSource) - C5_SCATTERED - step9Share(devSource) - STEP9_SCATTERED - step10Share(devSource) - STEP10_SCATTERED - step11Share(devSource) - STEP11_SCATTERED - step12Share(devSource) - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= C4A_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it C4b's`);
  // external-services-api is as B4c left it.
  const ext = read('ext-api.generated.ts');
  const extSource = JSON.parse(ext.slice(ext.indexOf('= "') + 2, ext.lastIndexOf('";') + 1));

  // But for the review threads read (tests/after-p5b-share.mjs).
  assert.ok(extSource.length - afterP5bExtShare(extSource) - AFTER_P5B_EXT_SCATTERED <= 143_846);
});
