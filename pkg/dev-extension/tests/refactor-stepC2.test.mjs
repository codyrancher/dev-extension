// Step C2 of the data-model refactor: ui-aggregator-api makes its first change as the caller
// (agents/docs/data-model/refactor-plan.md, "Step C").
//
// What is checked here:
//   - the Impersonate-* headers are built from the identity the front proxy vouched for on the request,
//     exactly, and from nothing a body, a query or another header says; an identity that was not
//     vouched for (a copy, a literal), a service account, system:masters and an extra the process does
//     not forward are refused before anything is sent;
//   - over real TLS, end to end: a stop is one PATCH of the workspace's Deployment's scale, as the
//     caller, with a body this process made, seen by a fake apiserver; without the front proxy's
//     identity nothing reaches it; the apiserver's 403 is passed through, and its refusal of the
//     impersonation itself is a 503;
//   - the subresource: discovery lists it as the apiserver lists deployments/scale; get, update and
//     patch, replicas 0 or 1, the workspace's own namespace, dry runs kept dry;
//   - the RBAC bodies: impersonation of exactly what is forwarded, and workspaces/scale aggregated into
//     admin and edit;
//   - every impersonated call logged and counted in /status;
//   - the page: a stop goes through the aggregator, and through dev-api only on a 404 or a 503, and
//     says which in window.__devCalls.writes();
//   - the size budget, and that dev-api and external-services-api carry none of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_NAME, UI_AGG_SCALERS, UI_AGG_FORWARDED_EXTRAS, UI_AGG_CALLERS,
} from '../ui-aggregator-api/names.mjs';
import { uiAggKeyPair, uiAggCertificate, uiAggKeyPem } from '../ui-aggregator-api/x509.mjs';
import { uiAggFrontProxyConfig, uiAggIdentity, uiAggVouched } from '../ui-aggregator-api/front-proxy.mjs';
import { uiAggResourceList, uiAggAnswer } from '../ui-aggregator-api/documents.mjs';
import { uiAggIssue } from '../ui-aggregator-api/serving-cert.mjs';
import { uiAggImpersonation, uiAggCallerClient } from '../ui-aggregator-api/impersonate.mjs';
import {
  uiAggScale, uiAggScaleTarget, uiAggScaleChange, uiAggFieldManager, UI_AGG_BODY_LIMIT,
} from '../ui-aggregator-api/workspace-scale.mjs';
import { uiAggregator } from '../ui-aggregator-api/aggregator.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import { uiAggWriteOr, uiAggAbsent, UI_AGG_ABSENT } from '../ui-aggregator-write.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { c3Share, C3_SCATTERED } from './c3-share.mjs';
import { c4Share, C4_SCATTERED } from './c4-share.mjs';
import { c4bShare, C4B_SCATTERED } from './c4b-share.mjs';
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
import { afterP5bShare, AFTER_P5B_SCATTERED } from './after-p5b-share.mjs';
import { MU_P1 } from './multiuser-p1-share.mjs';
import { MU_P2 } from './multiuser-p2-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const DAY = 86_400_000;
const NS = 'dev-system';
const SVC_NAME = `${ UI_AGG_NAME }.${ NS }.svc`;
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const SCALE = `${ BASE }/namespaces/dev-ws1/workspaces/ws1/scale`;
const DEPLOYMENT_SCALE = '/apis/apps/v1/namespaces/dev-ws1/deployments/dev-ws1/scale';
const AUTH_PATH = '/api/v1/namespaces/kube-system/configmaps/extension-apiserver-authentication';

// ── Certificates and the front proxy, as in refactor-stepC1.test.mjs ────────────────────────────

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
const forged = makeClient(makeCa('k3s-request-header-ca'), 'system:auth-proxy');

function authData(extra = {}) {
  return {
    'requestheader-allowed-names':        '["system:auth-proxy"]',
    'requestheader-client-ca-file':       frontCa.pem,
    'requestheader-extra-headers-prefix': '["X-Remote-Extra-"]',
    'requestheader-group-headers':        '["X-Remote-Group"]',
    'requestheader-username-headers':     '["X-Remote-User"]',
    ...extra,
  };
}

const config = uiAggFrontProxyConfig(authData());
const handshake = { hasCertificate: true, authorized: true, commonName: 'system:auth-proxy' };

/** The person, as Rancher impersonates them to the apiserver and its front proxy forwards them (C1, read live). */
const person = {
  'X-Remote-User':                 'user-abc12',
  'X-Remote-Group':                ['system:authenticated', 'system:cattle:authenticated', 'github_org://1, with a comma'],
  'X-Remote-Extra-Principalid':    ['local://user-abc12', 'github_user://583231'],
  'X-Remote-Extra-Username':       'admin',
  'X-Remote-Extra-Requesthost':    'rancher.example.com',
  'X-Remote-Extra-Requesttokenid': 'token-abcde',
};

/** Headers as Node's server hands them over (`headersDistinct`): lower-case names, a list per name. */
function distinct(headers) {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), [].concat(value)]));
}

/** An identity the front proxy vouched for, made the one way the process makes them. */
function vouched(headers = person, conf = config) {
  return uiAggIdentity(handshake, distinct(headers), conf);
}

const me = vouched();

// ── A fake apiserver for the calls made as the caller, over real TLS ─────────────────────────────

function scaleOf(call) {
  return {
    status: 200,
    body:   {
      kind: 'Scale', apiVersion: 'autoscaling/v1', metadata: { name: 'dev-ws1', namespace: 'dev-ws1', resourceVersion: '43' }, spec: { replicas: call.body?.spec?.replicas ?? 1 }, status: { replicas: 1, selector: 'app=dev-ws1' },
    },
  };
}

async function fakeApiserver(answer = scaleOf) {
  const material = uiAggIssue('ca', {}, Date.now(), ['kubernetes.default.svc']);
  const seen = [];
  const server = https.createServer({ key: material['tls.key'], cert: material['tls.crt'] }, (req, res) => {
    const chunks = [];

    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, 'https://kubernetes.default.svc');
      const call = {
        method: req.method, path: url.pathname, query: url.search, headers: req.headersDistinct, body: text ? JSON.parse(text) : null,
      };

      seen.push(call);
      const { status, body } = answer(call);

      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    root:  `https://127.0.0.1:${ server.address().port }`,
    tls:   { ca: material['ca.crt'], servername: 'kubernetes.default.svc' },
    seen,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

/** The process's own apiserver client (its TLS Secret, the front proxy's settings), as in C1's tests. */
function fakeKube() {
  const objects = new Map([[AUTH_PATH, { kind: 'ConfigMap', data: authData(), metadata: { resourceVersion: '1' } }]]);
  const fail = (status) => Object.assign(new Error(`${ status }`), { status });

  async function kube(at, init = {}) {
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
  }

  return { kube };
}

/** The service, serving, with its calls as a caller going to `apiserver`. */
async function serving(apiserver, lines = []) {
  const agg = uiAggregator({
    kube: fakeKube().kube, log: (line) => lines.push(line), port: 0, host: '127.0.0.1', version: '0.3.788', apiserver: apiserver.root, apiserverTls: apiserver.tls, token: () => 'sa-token',
  });

  await agg.tick();
  const state = agg.status();

  assert.equal(state.serving, true, state.lastError);

  return { agg, port: state.port, ca: Buffer.from(state.caBundle, 'base64').toString('utf8') };
}

/** One request to the service over a new TLS connection, as the apiserver's aggregator would send it. */
function ask(port, ca, {
  at = SCALE, method = 'GET', client = proxy, headers = person, body = null, contentType = 'application/merge-patch+json',
} = {}) {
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

// ── The impersonation headers ───────────────────────────────────────────────────────────────────

test('the impersonation headers are the vouched identity, exactly: the user, a line per group, the uid, a line per extra value', () => {
  assert.ok(uiAggVouched(me));
  assert.deepEqual(uiAggImpersonation(me), {
    headers: {
      'Impersonate-User':                'user-abc12',
      'Impersonate-Group':               ['system:authenticated', 'system:cattle:authenticated', 'github_org://1, with a comma'],
      'Impersonate-Extra-principalid':   ['local://user-abc12', 'github_user://583231'],
      'Impersonate-Extra-username':      ['admin'],
      'Impersonate-Extra-requesthost':   ['rancher.example.com'],
      'Impersonate-Extra-requesttokenid': ['token-abcde'],
    },
  });
  // A uid, where the apiserver publishes a uid header (k3s 1.36 does not yet).
  const withUid = vouched({ ...person, 'X-Remote-Uid': 'uid-1' }, uiAggFrontProxyConfig(authData({ 'requestheader-uid-headers': '["X-Remote-Uid"]' })));

  assert.equal(uiAggImpersonation(withUid).headers['Impersonate-Uid'], 'uid-1');
  assert.equal(uiAggImpersonation(me).headers['Impersonate-Uid'], undefined);
});

test('only an identity the front proxy vouched for is acted as, and it cannot be changed afterwards', () => {
  // A copy has the same fields and is not the object the front proxy's request made; nor is a literal.
  for (const stranger of [{ ...me }, structuredClone(me), JSON.parse(JSON.stringify(me)), { user: { username: 'user-abc12', groups: [], extra: {} }, frontProxy: 'system:auth-proxy' }, null, undefined, {}]) {
    assert.deepEqual(uiAggImpersonation(stranger), { refused: 'no-identity', detail: '' });
  }
  // A refusal from the front proxy is not an identity either.
  assert.equal(uiAggImpersonation(uiAggIdentity({ hasCertificate: false }, distinct(person), config)).refused, 'no-identity');
  assert.equal(uiAggImpersonation(uiAggIdentity(handshake, distinct({ 'X-Remote-Group': 'system:masters' }), config)).refused, 'no-identity');
  // Frozen all the way down: nothing that handles the request can make it someone else.
  assert.throws(() => {
    me.user.username = 'root';
  }, TypeError);
  assert.throws(() => {
    me.user = { username: 'root' };
  }, TypeError);
  assert.throws(() => me.user.groups.push('system:masters'), TypeError);
  assert.throws(() => me.user.extra.username.push('root'), TypeError);
  assert.throws(() => {
    me.user.extra.principalid = ['root'];
  }, TypeError);
  assert.equal(me.user.username, 'user-abc12');
});

test('a service account, a member of system:masters and an extra it does not forward are refused before anything is sent', () => {
  assert.deepEqual(uiAggImpersonation(vouched({ 'X-Remote-User': 'system:serviceaccount:dev-ws1:default', 'X-Remote-Group': 'system:serviceaccounts' })), { refused: 'service-account', detail: 'system:serviceaccount:dev-ws1:default' });
  assert.equal(uiAggImpersonation(vouched({ 'X-Remote-User': 'system:admin', 'X-Remote-Group': ['system:masters', 'system:authenticated'] })).refused, 'system-masters');
  assert.deepEqual(uiAggImpersonation(vouched({ ...person, 'X-Remote-Extra-Authentication.kubernetes.io%2Fcredential-id': 'X509SHA256=ab' })), { refused: 'extra-not-forwarded', detail: 'authentication.kubernetes.io/credential-id' });
  // What Rancher sends is what is forwarded (read live in C1), and nothing else.
  assert.deepEqual(UI_AGG_FORWARDED_EXTRAS, ['principalid', 'requesthost', 'requesttokenid', 'username']);
});

// ── End to end, over TLS ────────────────────────────────────────────────────────────────────────

test('a stop is one PATCH of the Deployment\'s scale as the caller, whatever the body, the query or other headers claim', async() => {
  const apiserver = await fakeApiserver();
  const lines = [];
  const { agg, port, ca } = await serving(apiserver, lines);

  try {
    const answer = await ask(port, ca, {
      at:      `${ SCALE }?as=root&impersonate-user=root&fieldManager=evil&user=root`,
      method:  'PATCH',
      headers: {
        ...person, 'Impersonate-User': 'root', 'Impersonate-Group': 'system:masters', 'Impersonate-Extra-Username': 'root',
      },
      body: {
        spec:        { replicas: 0, template: { spec: { containers: [] } } },
        metadata:    { labels: { evil: 'yes' }, annotations: { 'x': 'y' } },
        status:      { replicas: 9 },
        user:        'root',
        impersonate: { user: 'root', groups: ['system:masters'] },
      },
    });

    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.kind, 'Scale');
    assert.equal(answer.body.metadata.name, 'ws1', 'named for the workspace');
    assert.equal(answer.body.spec.replicas, 0);
    assert.equal(apiserver.seen.length, 1);
    const [call] = apiserver.seen;

    assert.equal(call.method, 'PATCH');
    assert.equal(call.path, DEPLOYMENT_SCALE);
    assert.equal(call.query, '?fieldManager=ui-aggregator-api%3Auser-abc12', 'nothing of the request\'s query');
    assert.deepEqual(call.body, { spec: { replicas: 0 } }, 'a body made here, nothing else of the request\'s');
    assert.deepEqual(call.headers['content-type'], ['application/merge-patch+json']);
    assert.deepEqual(call.headers.authorization, ['Bearer sa-token'], 'the process\'s own account');
    assert.deepEqual(call.headers['impersonate-user'], ['user-abc12']);
    assert.deepEqual(call.headers['impersonate-group'], ['system:authenticated', 'system:cattle:authenticated', 'github_org://1, with a comma'], 'a line per group, the comma inside its group');
    assert.deepEqual(call.headers['impersonate-extra-principalid'], ['local://user-abc12', 'github_user://583231']);
    assert.deepEqual(call.headers['impersonate-extra-username'], ['admin']);
    assert.deepEqual(call.headers['impersonate-extra-requesthost'], ['rancher.example.com']);
    assert.deepEqual(call.headers['impersonate-extra-requesttokenid'], ['token-abcde']);
    assert.equal(call.headers['impersonate-uid'], undefined);
    assert.deepEqual(Object.keys(call.headers).filter((name) => name.startsWith('impersonate-')).sort(), ['impersonate-extra-principalid', 'impersonate-extra-requesthost', 'impersonate-extra-requesttokenid', 'impersonate-extra-username', 'impersonate-group', 'impersonate-user']);

    // Logged with who, what and the answer; counted in /status, which names no one.
    const state = await ask(port, ca, { at: '/status', client: null, headers: {} });

    assert.equal(state.body.impersonated.writes, 1);
    assert.equal(state.body.impersonated.reads, 0);
    assert.deepEqual(state.body.impersonated.byStatus, { 200: 1 });
    assert.equal(state.body.impersonated.lastWrite.what, `PATCH ${ DEPLOYMENT_SCALE } (patch replicas 0)`);
    assert.equal(state.body.impersonated.lastWrite.status, 200);
    assert.doesNotMatch(JSON.stringify(state.body.impersonated), /user-abc12/);
    const logged = lines.filter((line) => line.startsWith('as '));

    assert.equal(logged.length, 1);
    assert.match(logged[0], new RegExp(`^as user-abc12: PATCH ${ DEPLOYMENT_SCALE } \\(patch replicas 0\\) answered 200 in \\d+ ms$`));
  } finally {
    await agg.stop();
    await apiserver.close();
  }
});

test('no identity, no call: without the front proxy, with a forged certificate, with no user, or as an identity it refuses, nothing reaches the apiserver', async() => {
  const apiserver = await fakeApiserver();
  const lines = [];
  const { agg, port, ca } = await serving(apiserver, lines);
  const stop = { method: 'PATCH', body: { spec: { replicas: 0 } } };

  try {
    assert.equal((await ask(port, ca, { ...stop, client: null })).status, 401, 'no certificate (the apiserver\'s service proxy)');
    assert.equal((await ask(port, ca, { ...stop, client: forged })).status, 401, 'another CA');
    assert.equal((await ask(port, ca, { ...stop, headers: { 'X-Remote-Group': 'system:masters' } })).status, 401, 'no user');
    const account = await ask(port, ca, { ...stop, headers: { 'X-Remote-User': 'system:serviceaccount:dev-ws1:default', 'X-Remote-Group': 'system:serviceaccounts' } });

    assert.equal(account.status, 403);
    assert.match(account.body.message, /does not act as service accounts/);
    const masters = await ask(port, ca, { ...stop, headers: { 'X-Remote-User': 'system:admin', 'X-Remote-Group': 'system:masters' } });

    assert.equal(masters.status, 403);
    assert.match(masters.body.message, /never acts as a member of system:masters/);
    const stray = await ask(port, ca, { ...stop, headers: { ...person, 'X-Remote-Extra-Scopes': 'all' } });

    assert.equal(stray.status, 403);
    assert.match(stray.body.message, /forwards only the extras principalid, requesthost, requesttokenid, username.*\(scopes\)/);
    assert.equal(apiserver.seen.length, 0, 'nothing was sent');
    const state = agg.status();

    assert.deepEqual(state.impersonated.refused, { 'service-account': 1, 'system-masters': 1, 'extra-not-forwarded': 1 });
    assert.equal(state.impersonated.writes, 0);
    assert.equal(lines.filter((line) => line.startsWith('refused to act as ')).length, 3);
    // The client itself, handed an identity that was not vouched for, sends nothing either.
    const asCaller = uiAggCallerClient({ root: apiserver.root, tls: apiserver.tls, token: () => 'sa-token' });

    for (const stranger of [{ ...me }, { user: { username: 'admin', groups: [], extra: {} }, frontProxy: 'system:auth-proxy' }, undefined]) {
      const answer = await asCaller(stranger, { method: 'PATCH', path: DEPLOYMENT_SCALE, body: { spec: { replicas: 0 } } });

      assert.equal(answer.status, 403);
      assert.match(answer.body.message, /acts only as a caller the apiserver's front proxy named/);
    }
    // Nor does the route, handed one directly.
    const direct = await uiAggScale({
      method: 'PATCH', target: { namespace: 'dev-ws1', name: 'ws1' }, query: new URLSearchParams(), contentType: 'application/merge-patch+json', text: '{"spec":{"replicas":0}}', identity: { ...me }, asCaller,
    });

    assert.equal(direct.status, 403);
    assert.equal(apiserver.seen.length, 0);
  } finally {
    await agg.stop();
    await apiserver.close();
  }
});

test('the apiserver\'s 403 is the person\'s and is passed through; its refusal of the impersonation itself is a 503; an unreachable apiserver a 502', async() => {
  const forbidden = 'deployments.apps "dev-ws1" is forbidden: User "user-abc12" cannot patch resource "deployments/scale" in API group "apps" in the namespace "dev-ws1"';
  const notAllowedToImpersonate = 'users "user-abc12" is forbidden: User "system:serviceaccount:dev-system:ui-aggregator-api" cannot impersonate resource "users" in API group "" at the cluster scope';
  let next = forbidden;
  const apiserver = await fakeApiserver(() => ({
    status: 403,
    body:   {
      kind: 'Status', apiVersion: 'v1', status: 'Failure', message: next, reason: 'Forbidden', code: 403,
    },
  }));
  const { agg, port, ca } = await serving(apiserver);

  try {
    const refused = await ask(port, ca, { method: 'PATCH', body: { spec: { replicas: 0 } } });

    assert.equal(refused.status, 403);
    assert.equal(refused.body.message, forbidden, 'the apiserver\'s words, naming the person');
    next = notAllowedToImpersonate;
    const unready = await ask(port, ca, { method: 'PATCH', body: { spec: { replicas: 0 } } });

    assert.equal(unready.status, 503);
    assert.equal(unready.body.reason, 'ServiceUnavailable');
    assert.match(unready.body.message, /may not act as its callers yet.*cannot impersonate resource "users"/);
    assert.deepEqual(agg.status().impersonated.byStatus, { 403: 1, 503: 1 });
  } finally {
    await agg.stop();
    await apiserver.close();
  }
  // Closed: nothing answers there now.
  const gone = uiAggCallerClient({ root: apiserver.root, tls: apiserver.tls, token: () => 'sa-token' });
  const answer = await gone(me, { method: 'PATCH', path: DEPLOYMENT_SCALE, body: { spec: { replicas: 0 } } });

  assert.equal(answer.status, 502);
  assert.match(answer.body.message, /could not reach the apiserver/);
});

// ── The subresource ─────────────────────────────────────────────────────────────────────────────

test('discovery lists workspaces/scale as the apiserver lists deployments/scale, under a parent with a kind', () => {
  const list = uiAggResourceList();

  assert.equal(list.groupVersion, UI_AGG_GROUP_VERSION);
  // The parent's verbs are C3's (get and list, refactor-stepC3.test.mjs); C2 needs it listed with its kind.
  assert.deepEqual(list.resources.slice(1, 3).map((r) => ({ ...r, verbs: r.name === 'workspaces' ? [] : r.verbs })), [
    {
      name: 'workspaces', singularName: 'workspace', namespaced: true, kind: 'Workspace', verbs: [],
    },
    {
      name: 'workspaces/scale', singularName: '', namespaced: true, group: 'autoscaling', version: 'v1', kind: 'Scale', verbs: ['get', 'patch', 'update'],
    },
  ]);
  // Every resource has a kind (a parent without one fails a client's discovery of the whole group);
  // no resource can be watched, deleted or created, so no controller that sweeps "everything" asks it.
  // Since C4a a subresource may be created and deleted (devapis/proxy, the page's writes to dev-api):
  // the sweeping controllers skip subresources, and it says neither list, watch nor deletecollection.
  assert.ok(list.resources.every((r) => r.kind && Array.isArray(r.verbs)));
  // Since C4b a resource may be created (ranchercredentials) or deleted (installations, cluster-scoped,
  // where the namespace controller does not look): none says list or watch, which the garbage collector
  // and quota need, and none that is namespaced says delete.
  assert.ok(list.resources.filter((r) => !r.name.includes('/')).every((r) => !r.verbs.some((verb) => ['watch', 'deletecollection'].includes(verb)) && !(r.namespaced && r.verbs.includes('delete')) && !(r.verbs.includes('list') && r.verbs.some((verb) => ['create', 'delete'].includes(verb)))));
  assert.ok(list.resources.every((r) => !r.verbs.some((verb) => ['watch', 'deletecollection'].includes(verb)) && !(r.name.includes('/') && r.verbs.includes('list'))));
  // The documents answer the same list on the wire, and a scale path without a caller is a 401 like any other.
  assert.deepEqual(uiAggAnswer({
    method: 'GET', path: BASE, query: new URLSearchParams(), identity: me,
  }).body, list);
  assert.equal(uiAggAnswer({
    method: 'PATCH', path: SCALE, query: new URLSearchParams(), identity: { refused: 'no-certificate' },
  }).status, 401);
});

test('the scale\'s path: the workspace\'s own namespace and name, and nothing else', () => {
  assert.deepEqual(uiAggScaleTarget(SCALE), { namespace: 'dev-ws1', name: 'ws1' });
  assert.deepEqual(uiAggScaleTarget(`${ SCALE }/`), { namespace: 'dev-ws1', name: 'ws1' });
  assert.equal(uiAggScaleTarget(`${ BASE }/namespaces/dev-ws1/workspaces/ws1`), null);
  assert.equal(uiAggScaleTarget(`${ BASE }/namespaces/dev-ws1/workspaces/ws1/status`), null);
  assert.equal(uiAggScaleTarget(`/apis/apps/v1/namespaces/dev-ws1/deployments/dev-ws1/scale`), null);
  assert.equal(uiAggScaleTarget(SCALE.replace(UI_AGG_GROUP, UI_AGG_GROUP.replace(/\./g, 'x'))), null, 'the dots in the group are dots');
  assert.equal(uiAggFieldManager('user-abc12'), 'ui-aggregator-api:user-abc12');
  assert.equal(uiAggFieldManager('a\u0000bé'), 'ui-aggregator-api:a_b_');
  assert.equal(uiAggFieldManager('x'.repeat(300)).length, 128);
});

test('get, update and patch, replicas 0 or 1, in the workspace\'s namespace; everything else is refused before a call', async() => {
  const calls = [];
  const asCaller = async(identity, request) => {
    calls.push({ identity, ...request });

    return scaleOf(request);
  };
  const scale = (over = {}) => uiAggScale({
    method: 'PATCH', target: { namespace: 'dev-ws1', name: 'ws1' }, query: new URLSearchParams(), contentType: 'application/merge-patch+json', text: '{"spec":{"replicas":0}}', identity: me, asCaller, ...over,
  });

  // get: the Deployment's scale, read as the caller, named for the workspace.
  const got = await scale({ method: 'GET', text: '' });

  assert.equal(got.status, 200);
  assert.equal(got.body.metadata.name, 'ws1');
  assert.deepEqual(calls.pop(), { identity: me, method: 'GET', path: DEPLOYMENT_SCALE });
  // update: a Scale, conditional on its resourceVersion, sent as the same merge patch.
  const put = await scale({ method: 'PUT', contentType: 'application/json', text: JSON.stringify({ kind: 'Scale', metadata: { name: 'ws1', resourceVersion: '42' }, spec: { replicas: 1 } }) });

  assert.equal(put.status, 200);
  assert.deepEqual(calls.pop().body, { metadata: { resourceVersion: '42' }, spec: { replicas: 1 } });
  // patch: merge, and strategic (the same thing for a Scale, and kubectl patch's default).
  assert.equal((await scale()).status, 200);
  assert.deepEqual(calls.pop(), {
    identity: me, method: 'PATCH', path: `${ DEPLOYMENT_SCALE }?fieldManager=ui-aggregator-api%3Auser-abc12`, contentType: 'application/merge-patch+json', body: { spec: { replicas: 0 } }, note: 'patch replicas 0',
  });
  assert.equal((await scale({ contentType: 'application/strategic-merge-patch+json; charset=utf-8' })).status, 200);
  calls.pop();
  // A dry run stays one; nothing else of the query is passed on.
  await scale({ query: new URLSearchParams('dryRun=All&fieldManager=evil&as=root') });
  assert.equal(calls.pop().path, `${ DEPLOYMENT_SCALE }?fieldManager=ui-aggregator-api%3Auser-abc12&dryRun=All`);

  const refused = [
    [{ query: new URLSearchParams('dryRun=Some') }, 400],
    [{ contentType: 'application/json-patch+json', text: '[{"op":"replace","path":"/spec/replicas","value":0}]' }, 415],
    [{ contentType: 'application/apply-patch+yaml' }, 415],
    [{ method: 'PUT', contentType: 'application/merge-patch+json' }, 415],
    [{ method: 'PUT', contentType: 'application/json', text: JSON.stringify({ metadata: { name: 'other' }, spec: { replicas: 0 } }) }, 400],
    [{ text: '{"spec":{"replicas":2}}' }, 422],
    [{ text: '{"spec":{"replicas":"0"}}' }, 422],
    [{ text: '{"metadata":{"labels":{"a":"b"}}}' }, 422],
    [{ text: 'not json' }, 400],
    [{ text: '[0]' }, 400],
    [{ method: 'DELETE' }, 405],
    [{ method: 'POST' }, 405],
    [{ target: { namespace: 'default', name: 'ws1' } }, 404],
    [{ target: { namespace: 'dev-ws2', name: 'ws1' } }, 404],
    [{ target: { namespace: 'dev-WS1', name: 'WS1' } }, 404],
  ];

  for (const [over, status] of refused) {
    const answer = await scale(over);

    assert.equal(answer.status, status, JSON.stringify(over));
    assert.equal(answer.body.kind, 'Status');
  }
  assert.equal(calls.length, 0, 'no refused request reached the apiserver');
  assert.deepEqual(uiAggScaleChange('patch', 'application/merge-patch+json', '{"spec":{"replicas":1},"metadata":{"resourceVersion":7}}', 'ws1'), { replicas: 1, resourceVersion: '' }, 'a resourceVersion that is not a string is no condition');
});

test('a body over the limit is a 413 and is not sent on; a get is counted as a read', async() => {
  const apiserver = await fakeApiserver();
  const { agg, port, ca } = await serving(apiserver);

  try {
    const big = await ask(port, ca, { method: 'PATCH', body: JSON.stringify({ spec: { replicas: 0 }, pad: 'x'.repeat(UI_AGG_BODY_LIMIT) }) });

    assert.equal(big.status, 413);
    assert.equal(apiserver.seen.length, 0);
    const got = await ask(port, ca, {});

    assert.equal(got.status, 200);
    assert.equal(got.body.metadata.name, 'ws1');
    assert.equal(apiserver.seen[0].method, 'GET');
    assert.deepEqual(apiserver.seen[0].headers['impersonate-user'], ['user-abc12'], 'a read is made as the caller too');
    assert.equal(agg.status().impersonated.reads, 1);
    assert.equal(agg.status().impersonated.writes, 0);
  } finally {
    await agg.stop();
    await apiserver.close();
  }
});

// ── RBAC ────────────────────────────────────────────────────────────────────────────────────────

const objects = uiAggregatorObjects({ namespace: NS });

test('the RBAC bodies: the process may impersonate users, groups, uids and exactly the extras it forwards; workspaces/scale is bound to no one (aggregated into admin and edit until P1.5)', () => {
  assert.deepEqual(objects.clusterRole.rules, [
    {
      apiGroups: ['apiregistration.k8s.io'], resources: ['apiservices'], resourceNames: [`${ UI_AGG_VERSION }.${ UI_AGG_GROUP }`], verbs: ['get', 'patch'],
    },
    { apiGroups: [''], resources: ['users', 'groups'], verbs: ['impersonate'] },
    { apiGroups: ['authentication.k8s.io'], resources: ['uids', 'userextras/principalid', 'userextras/requesthost', 'userextras/requesttokenid', 'userextras/username'], verbs: ['impersonate'] },
  ]);
  // The process's own account is the only subject the impersonation is bound to, and never service accounts.
  assert.deepEqual(objects.clusterRoleBinding.subjects, [{ kind: 'ServiceAccount', name: UI_AGG_NAME, namespace: NS }]);
  const all = Object.values(objects).filter((o) => o && o.kind);
  const impersonating = all.filter((o) => (o.rules || []).some((r) => r.verbs.includes('impersonate')));

  assert.deepEqual(impersonating.map((o) => o.metadata.name), [UI_AGG_NAME]);
  assert.doesNotMatch(JSON.stringify(objects.clusterRole), /serviceaccounts|"\*"/);
  // Who may ask for a workspace's scale: aggregated into admin and edit, which already grant deployments/scale.
  assert.deepEqual(objects.scalersRole, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRole',
    // Aggregated into admin and edit until P1.5 (multiuser-p1-no-aggregation.test.mjs).
    metadata:   { name: UI_AGG_SCALERS, labels: { app: UI_AGG_NAME } },
    rules: [{ apiGroups: [UI_AGG_GROUP], resources: ['workspaces/scale'], verbs: ['get', 'patch', 'update'] }],
  });
  assert.ok(!all.some((o) => o.roleRef?.name === UI_AGG_SCALERS), 'bound to no one of its own');
  assert.equal(objects.callersRole.metadata.name, UI_AGG_CALLERS, 'whoami is still everyone\'s');
  // Installed with the other roles, kept current as they are, before the Deployment.
  const api = read('api.ts');
  const install = api.slice(api.indexOf('export async function ensureUiAggregatorApi('), api.indexOf('\n}\n', api.indexOf('export async function ensureUiAggregatorApi(')));

  assert.match(install, /await ensureVersioned\('rbac\.authorization\.k8s\.io\.clusterroles', null, UI_AGG_SCALERS, objects\.scalersRole, 'rules', base\);/);
  assert.ok(install.indexOf('objects.callersBinding,') < install.indexOf('objects.scalersRole,') && install.indexOf('objects.scalersRole,') < install.indexOf('objects.deployment,'));
  assert.ok(install.indexOf('objects.clusterRole,') < install.indexOf('objects.deployment,'), 'the impersonation lands in the same pass, before the Deployment');
});

// ── The process: the one path that acts as someone ───────────────────────────────────────────────

test('the process acts as someone in one place: headers built only in uiAggImpersonation, called only from the scale\'s route, entered only with a vouched identity', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const fnSlice = (text, head) => text.slice(text.indexOf(head), text.indexOf('\n}\n', text.indexOf(head)));
  const builder = fnSlice(shipped, 'function uiAggImpersonation(');
  const route = fnSlice(shipped, 'async function uiAggScale(');

  for (const match of shipped.matchAll(/impersonate-/gi)) {
    const at = match.index;

    assert.ok(at > shipped.indexOf(builder) && at < shipped.indexOf(builder) + builder.length, `an Impersonate- header outside uiAggImpersonation: ${ shipped.slice(at - 60, at + 40) }`);
  }
  // Two in the scale's route, and since C4b one more: the one function every write of C4b's makes its
  // calls through (kube-writes.mjs, uiAggKubeWrite), entered the same way (tests/refactor-stepC4b.test.mjs).
  assert.equal((shipped.match(/await asCaller\(identity,/g) || []).length, 3);
  assert.equal((route.match(/await asCaller\(identity,/g) || []).length, 2, 'both in the scale\'s route');
  assert.equal((fnSlice(shipped, 'async function uiAggKubeWrite(').match(/await asCaller\(identity,/g) || []).length, 1, 'and C4b\'s one');
  // The route is entered only when the front proxy named someone; the client checks the identity again.
  const aggregator = read('ui-aggregator-api/aggregator.mjs');

  assert.match(aggregator, /const target = identity\.user \? uiAggScaleTarget\(url\.pathname\) : null;/);
  assert.equal((aggregator.match(/scaleRoute\(/g) || []).length, 2, 'defined once, called once');
  assert.match(fnSlice(read('ui-aggregator-api/impersonate.mjs'), 'export function uiAggImpersonation('), /if \(!uiAggVouched\(identity\)/);
  // The process's own client cannot carry an Impersonate- header: its headers are its own whatever it is handed.
  assert.match(read('ui-aggregator-api/server.mjs'), /\.\.\.init,\n\s+headers: \{\n\s+authorization: {2}`Bearer \$\{ token\(\) \}`,/);
});

// ── The page ────────────────────────────────────────────────────────────────────────────────────

test('the page falls back to dev-api only when the aggregator answers 404 or 503, and notes which path stopped it', async() => {
  const run = async(failure) => {
    const notes = [];
    let aggregatorCalls = 0;
    let fallbackCalls = 0;
    const outcome = await uiAggWriteOr({
      action:        'stop',
      name:          'ws1',
      viaAggregator: async() => {
        aggregatorCalls++;
        if (failure) {
          throw Object.assign(new Error(failure.message || `HTTP ${ failure.status }`), { status: failure.status });
        }
      },
      viaFallback: async() => {
        fallbackCalls++;
      },
      note: (n) => notes.push(n),
      now:  () => Date.UTC(2026, 10, 15),
    }).catch((e) => ({ threw: e }));

    return {
      outcome, notes, aggregatorCalls, fallbackCalls,
    };
  };

  const ok = await run(null);

  assert.equal(ok.outcome, 'ui-aggregator-api');
  assert.equal(ok.fallbackCalls, 0);
  assert.deepEqual(ok.notes, [{
    action: 'stop', name: 'ws1', path: 'ui-aggregator-api', status: 200, why: '', at: '2026-11-15T00:00:00.000Z',
  }]);
  for (const status of [404, 503]) {
    const absent = await run({ status, message: 'the server could not find the requested resource' });

    assert.equal(absent.outcome, 'dev-api', `${ status }`);
    assert.equal(absent.fallbackCalls, 1);
    assert.equal(absent.notes[0].path, 'dev-api');
    assert.match(absent.notes[0].why, new RegExp(`^ui-aggregator-api answered ${ status }: `));
  }
  for (const status of [403, 401, 409, 422, 500, 502, 504, undefined]) {
    const said = await run({ status, message: 'deployments.apps "dev-ws1" is forbidden' });

    assert.equal(said.outcome.threw?.status, status, `${ status } is thrown`);
    assert.equal(said.fallbackCalls, 0, `${ status } is not routed around`);
    assert.equal(said.notes[0].path, 'ui-aggregator-api');
  }
  assert.deepEqual(UI_AGG_ABSENT, [404, 503]);
  assert.equal(uiAggAbsent({ status: 503 }), true);
  assert.equal(uiAggAbsent(new Error('no status')), false);
  // The fallback's own failure is the caller's to see.
  await assert.rejects(uiAggWriteOr({
    action: 'stop', name: 'ws1', viaAggregator: async() => Promise.reject(Object.assign(new Error('gone'), { status: 404 })), viaFallback: async() => Promise.reject(new Error('dev-api said no')),
  }), /dev-api said no/);
});

test('the page stops through the aggregator, as the person, through Rancher\'s proxy; a start stays with dev-api; window.__devCalls.writes() says which path', () => {
  const client = read('ui-aggregator.ts');
  const api = read('api.ts');
  const calls = read('page-calls.ts');
  const fnSlice = (text, head) => text.slice(text.indexOf(head), text.indexOf('\n}\n', text.indexOf(head)));

  assert.match(client, /return `\/apis\/\$\{ UI_AGG_GROUP \}\/\$\{ UI_AGG_VERSION \}\/namespaces\/\$\{ workspaceNamespace\(name\) \}\/\$\{ UI_AGG_WORKSPACES \}\/\$\{ encodeURIComponent\(name\) \}\/\$\{ UI_AGG_SCALE \}`;/);
  const scale = fnSlice(client, 'export function scaleWorkspace(');

  assert.match(scale, /devFetch\(`\$\{ clusterBase\('local'\) \}\$\{ workspaceScalePath\(name\) \}`/, 'Rancher\'s proxy, which carries who the person is');
  assert.match(scale, /method: {4}'PATCH'/);
  assert.match(scale, /'Content-Type': 'application\/merge-patch\+json'/);
  assert.match(scale, /body: {6}JSON\.stringify\(\{ spec: \{ replicas \} \}\)/);
  assert.doesNotMatch(client, /services\/http:dev-api/);
  assert.match(fnSlice(client, 'export function stopWorkspace('), /uiAggWriteOr\(\{\s+action: 'stop', name, viaAggregator: \(\) => scaleWorkspace\(name, 0\), viaFallback: fallback, note: notePageWrite,/);
  // api.ts: the start is dev-api's; the stop is the aggregator's with dev-api's route as the fallback.
  const running = fnSlice(api, 'export async function setWorkspaceRunning(');

  assert.match(running, /if \(running \|\| reason\) \{\s+await setWorkspaceRunningVia\(name, running, \{ reason \}\);\s+\} else \{\s+const \{ stopWorkspace \} = await import\('\.\/ui-aggregator'\);\s+await stopWorkspace\(name, \(\) => setWorkspaceRunningVia\(name, false\)\);/);
  assert.match(running, /forgetPod\(workspaceNamespace\(name\)\);/);
  // Every stop the page makes is that function: the list, the detail page's restart, the idle spin-down.
  assert.match(read('pages/Workspaces.vue'), /setWorkspaceRunning\(workspace\.name, false\)/);
  assert.match(read('pages/WorkspaceDetail.vue'), /await setWorkspaceRunning\(this\.wsName, false\);/);
  // The idle stop was the third (workspace-status.ts, autoStopIdle) until step 11 moved it to dev-api,
  // which stops a workspace nobody is using with its own account, as it ends a tool's lease.
  assert.doesNotMatch(read('workspace-status.ts'), /setWorkspaceRunning\(/);
  // dev-api's /running route is reached from one place: the fallback (and the start) in workspace-service.ts.
  const pageFiles = [
    ...fs.readdirSync(path.join(here, '..')).filter((f) => /\.ts$/.test(f) && !f.endsWith('.generated.ts')),
    ...['pages', 'components'].flatMap((dir) => fs.readdirSync(path.join(here, '..', dir), { recursive: true }).filter((f) => /\.(vue|ts)$/.test(f)).map((f) => `${ dir }/${ f }`)),
  ];

  assert.deepEqual(pageFiles.filter((f) => /\/running`/.test(read(f))), ['workspace-service.ts']);
  // Which path: kept for window.__devCalls.writes() and counted as write:<action> via <path>.
  assert.match(calls, /w\.__devCalls = \{ report: \(minutes = 5\) => counter\.report\(minutes\), writes: \(\) => writes\.slice\(\),/);
  assert.match(fnSlice(calls, 'export function notePageWrite('), /counter\.count\(`write:\$\{ write\.action \} via \$\{ write\.path \}`\);/);
});

// ── Sizes ───────────────────────────────────────────────────────────────────────────────────────

test('the size budget holds, and dev-api and external-services-api carry none of it', () => {
  const shipped = (file, name) => {
    const s = read(file);

    return JSON.parse(s.slice(s.indexOf(`export const ${ name } = `) + `export const ${ name } = `.length, s.lastIndexOf(';')));
  };
  const aggSource = shipped('ui-aggregator-api.generated.ts', 'UI_AGG_SERVER');
  const extSource = shipped('ext-api.generated.ts', 'EXT_API_SERVER');
  const devSource = devApiSource();

  // 70 KB since C4a, 80 KB since C4b (tests/ui-aggregator-api-size.test.mjs says why).
  // 92 KB since C5 (tests/ui-aggregator-api-size.test.mjs says why).
  assert.ok(JSON.stringify({ 'server.mjs': aggSource, version: '0.0.0' }).length - MU_P1.aggregator - MU_P2.aggregator < 92_000, 'ui-aggregator-api');
  assert.ok(JSON.stringify({ 'server.mjs': extSource, version: '0.0.0' }).length < 350_000, 'external-services-api');
  assert.ok(devApiAsSent() < 900_000, 'dev-api');
  // As B4c left it, but for C3's caller gate, C4a's callers' writes and C4b's automation writes, which
  // are measured out (tests/c3-share.mjs, tests/c4-share.mjs, tests/c4b-share.mjs).
  assert.ok(devSource.length - c3Share(devSource) - C3_SCATTERED - c4Share(devSource) - C4_SCATTERED - c4bShare(devSource) - C4B_SCATTERED - c5Share(devSource) - C5_SCATTERED - step9Share(devSource) - STEP9_SCATTERED - step10Share(devSource) - STEP10_SCATTERED - step11Share(devSource) - STEP11_SCATTERED - step12Share(devSource) - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= 760_471, `dev-api ships at ${ devSource.length }, as B4c left it`);
  assert.ok(!devSource.includes('uiAgg') && !extSource.includes('uiAgg'));
  for (const name of ['function uiAggImpersonation(', 'function uiAggCallerClient(', 'async function uiAggScale(', 'function uiAggVouched(', 'function uiAggReadBody(']) {
    assert.ok(aggSource.includes(name), name);
  }
});
