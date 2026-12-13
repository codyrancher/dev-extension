// Step C1 of the data-model refactor: ui-aggregator-api, a Kubernetes aggregated API that knows who is
// calling, as a process of its own (agents/docs/data-model/refactor-plan.md, "Step C").
//
// What is checked here:
//   - the front proxy's authentication over real TLS handshakes with real certificates: the allowed
//     name, a certificate from the wrong CA, a name not allowed, no certificate, no username, and the
//     front proxy's CA rotating;
//   - the discovery documents, as the aggregator's availability check and discovery fallback read them;
//   - whoami, as JSON and as kubectl's Table;
//   - the TLS material: made once, shared by two processes, renewed under the same CA, a CA replaced
//     with the old one still trusted, and the APIService's caBundle kept to it;
//   - readiness and the state the page gates on, both answered without the front proxy;
//   - the install bodies, what the page owns of each, and the order the page writes them in;
//   - the page's client and the Settings line a check reads;
//   - that dev-api carries none of it, what the process imports, and the three size budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_APISERVICE, UI_AGG_NAME, UI_AGG_TLS_SECRET, UI_AGG_PORT, UI_AGG_SERVICE_PORT, UI_AGG_CALLERS, UI_AGG_READY_PATH, UI_AGG_STATE_PATH,
} from '../ui-aggregator-api/names.mjs';
import {
  uiAggKeyPair, uiAggCertificate, uiAggKeyPem, uiAggParseCert, uiAggPemBlocks,
} from '../ui-aggregator-api/x509.mjs';
import { uiAggFrontProxyConfig, uiAggIdentity } from '../ui-aggregator-api/front-proxy.mjs';
import {
  uiAggAnswer, uiAggResourceList, uiAggGroupDocument,
} from '../ui-aggregator-api/documents.mjs';
import {
  uiAggDnsNames, uiAggTlsPlan, uiAggIssue, uiAggCaBundle, uiAggFromSecret, uiAggSecretData, UI_AGG_SERVING_RENEW_DAYS,
} from '../ui-aggregator-api/serving-cert.mjs';
import { uiAggregator, uiAggReadiness, UI_AGG_TICK_MS, UI_AGG_RETRY_MS } from '../ui-aggregator-api/aggregator.mjs';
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
import {
  uiAggregatorObjects, uiAggMerge, UI_AGG_OWNED, UI_AGG_AUTH_READER,
} from '../ui-aggregator-install.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const DAY = 86_400_000;
const NS = 'dev-system';
const SVC_NAME = `${ UI_AGG_NAME }.${ NS }.svc`;
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const SECRET_PATH = `/api/v1/namespaces/${ NS }/secrets/${ UI_AGG_TLS_SECRET }`;
const APISVC_PATH = `/apis/apiregistration.k8s.io/v1/apiservices/${ UI_AGG_APISERVICE }`;
const AUTH_PATH = '/api/v1/namespaces/kube-system/configmaps/extension-apiserver-authentication';

// ── Test certificates ─────────────────────────────────────────────────────────────────────────

function makeCa(commonName, now = Date.now()) {
  const pair = uiAggKeyPair();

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

/** The front proxy's CA as k3s publishes it, a client certificate it signed with the allowed name, one with another name, and a forgery: the same name from another CA of the same name. */
const frontCa = makeCa('k3s-request-header-ca');
const proxy = makeClient(frontCa, 'system:auth-proxy');
const otherName = makeClient(frontCa, 'someone-else');
const forgerCa = makeCa('k3s-request-header-ca');
const forged = makeClient(forgerCa, 'system:auth-proxy');

/** extension-apiserver-authentication's data, shaped as the live cluster's (k3s v1.36). */
function authData(ca = frontCa.pem) {
  return {
    'client-ca-file':                     makeCa('k3s-client-ca').pem,
    'requestheader-allowed-names':        '["system:auth-proxy"]',
    'requestheader-client-ca-file':       ca,
    'requestheader-extra-headers-prefix': '["X-Remote-Extra-"]',
    'requestheader-group-headers':        '["X-Remote-Group"]',
    'requestheader-username-headers':     '["X-Remote-User"]',
  };
}

// ── A fake apiserver, as the process's kube() behaves ────────────────────────────────────────────

function fakeKube({ apiService = null, auth = authData(), refuse = {} } = {}) {
  const objects = new Map();
  const calls = [];
  let rv = 1;
  const keep = (at, obj) => objects.set(at, { ...obj, metadata: { ...(obj.metadata || {}), resourceVersion: String(rv++) } });
  const fail = (status, message) => Object.assign(new Error(`${ status } ${ message }`), { status });

  keep(AUTH_PATH, { kind: 'ConfigMap', data: auth });
  if (apiService) {
    keep(APISVC_PATH, apiService);
  }

  async function kube(at, init = {}) {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ at }`);
    await new Promise((resolve) => setImmediate(resolve));
    if (refuse[method]) {
      throw fail(refuse[method], `${ method } refused`);
    }
    const body = init.body ? JSON.parse(init.body) : null;
    const live = objects.get(at);

    if (method === 'GET') {
      if (!live) {
        throw fail(404, 'not found');
      }

      return structuredClone(live);
    }
    if (method === 'POST') {
      const made = `${ at }/${ body.metadata.name }`;

      if (objects.has(made)) {
        throw fail(409, 'already exists');
      }
      keep(made, body);

      return structuredClone(objects.get(made));
    }
    if (!live) {
      throw fail(404, 'not found');
    }
    if (method === 'PUT') {
      if (body.metadata.resourceVersion !== live.metadata.resourceVersion) {
        throw fail(409, 'the object has been modified');
      }
      keep(at, body);
    } else {
      keep(at, { ...live, spec: { ...live.spec, ...body.spec } });
    }

    return structuredClone(objects.get(at));
  }

  return { kube, objects, calls };
}

const quiet = () => {};

async function started(k, options = {}) {
  const agg = uiAggregator({
    kube: k.kube, log: quiet, port: 0, host: '127.0.0.1', version: '0.3.786', ...options,
  });

  await agg.tick();

  return agg;
}

/** One request over a new TLS connection, verifying the server against `ca` as the aggregator does. */
function ask(port, {
  path: at = `${ BASE }/whoami`, client = null, headers = {}, ca, servername = SVC_NAME, accept = 'application/json',
} = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port, path: at, method: 'GET', ca, servername, agent: false, headers: { accept, ...headers }, ...(client ? { cert: client.cert, key: client.key } : {}),
    }, (res) => {
      let text = '';
      const peer = res.socket.getPeerCertificate();

      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text), served: peer?.fingerprint256 }));
    });

    req.on('error', reject);
    req.end();
  });
}

const person = {
  'X-Remote-User':              'user-abc12',
  'X-Remote-Group':             ['system:authenticated', 'system:cattle:authenticated', 'github_org://1, with a comma'],
  'X-Remote-Extra-Principalid': 'local://user-abc12',
  'X-Remote-Extra-Username':    'admin',
  'X-Remote-Extra-Request%2Fhost': 'rancher.example.com',
};

function caOf(agg) {
  return Buffer.from(agg.status().caBundle, 'base64').toString('utf8');
}

// ── The group ─────────────────────────────────────────────────────────────────────────────────

test('the group is a DNS subdomain of a domain the owner controls, not Rancher\'s, and the APIService is named <version>.<group>', () => {
  assert.match(UI_AGG_GROUP, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/);
  assert.ok(UI_AGG_GROUP.length <= 253);
  assert.doesNotMatch(UI_AGG_GROUP, /(^|\.)(cattle\.io|rancher\.io|k8s\.io|kubernetes\.io)$/);
  assert.match(UI_AGG_GROUP, /^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/);
  assert.equal(UI_AGG_APISERVICE, `${ UI_AGG_VERSION }.${ UI_AGG_GROUP }`);
  assert.equal(UI_AGG_GROUP_VERSION, `${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`);
  // The groups the live cluster served when the name was chosen (GET /apis, 2026-11-15): none is it.
  const live = ['addons.cluster.x-k8s.io', 'appsplus.io', 'ext.cattle.io', 'ui.cattle.io', 'management.cattle.io', 'fleet.cattle.io', 'policies.kubewarden.io'];

  assert.ok(!live.includes(UI_AGG_GROUP));
});

// ── Certificates ──────────────────────────────────────────────────────────────────────────────

test('the certificates it writes parse, chain, name the Service and carry the usages a Go client checks', () => {
  const now = Date.now();
  const material = uiAggIssue('ca', {}, now, uiAggDnsNames(NS));
  const ca = uiAggParseCert(material['ca.crt']);
  const leaf = uiAggParseCert(material['tls.crt']);

  assert.equal(ca.ca, true);
  assert.equal(leaf.ca, false);
  assert.ok(leaf.checkIssued(ca) && leaf.verify(ca.publicKey));
  assert.ok(leaf.checkPrivateKey(crypto.createPrivateKey(material['tls.key'])));
  assert.ok(ca.checkPrivateKey(crypto.createPrivateKey(material['ca.key'])));
  assert.equal(leaf.checkHost(SVC_NAME), SVC_NAME);
  assert.deepEqual(leaf.keyUsage, ['1.3.6.1.5.5.7.3.1'], 'serverAuth');
  assert.deepEqual(uiAggParseCert(proxy.cert).keyUsage, ['1.3.6.1.5.5.7.3.2'], 'clientAuth');
  assert.ok(Math.abs(Date.parse(ca.validTo) - (now + 3650 * DAY)) < 2000);
  assert.ok(Math.abs(Date.parse(leaf.validTo) - (now + 365 * DAY)) < 2000);
  assert.ok(Date.parse(leaf.validFrom) < now, 'backdated against clock skew');
  // Past 2049 the time is a GeneralizedTime, which a parser reads as the same instant.
  const far = uiAggParseCert(uiAggCertificate({
    commonName: 'far', publicKey: frontCa.publicKey, signingKey: frontCa.privateKey, usage: 'ca', notBefore: now, notAfter: Date.UTC(2086, 0, 2, 3, 4, 5),
  }));

  assert.equal(Date.parse(far.validTo), Date.UTC(2086, 0, 2, 3, 4, 5));
});

// ── The front proxy ───────────────────────────────────────────────────────────────────────────

test('the front proxy\'s settings are read from the ConfigMap as the apiserver publishes them', () => {
  const config = uiAggFrontProxyConfig(authData());

  assert.deepEqual(config.allowedNames, ['system:auth-proxy']);
  assert.deepEqual(config.usernameHeaders, ['x-remote-user']);
  assert.deepEqual(config.groupHeaders, ['x-remote-group']);
  assert.deepEqual(config.extraPrefixes, ['x-remote-extra-']);
  assert.deepEqual(config.uidHeaders, []);
  assert.equal(config.ca, frontCa.pem);
  assert.equal(uiAggFrontProxyConfig({ ...authData(), 'requestheader-client-ca-file': '' }), null, 'no CA, no front proxy');
  assert.equal(uiAggFrontProxyConfig({ ...authData(), 'requestheader-username-headers': '[]' }), null, 'no username header, no front proxy');
  assert.equal(uiAggFrontProxyConfig(undefined), null);
});

test('the identity is the first username, every group line and the extras, as the request-header authenticator reads them', () => {
  const config = uiAggFrontProxyConfig({ ...authData(), 'requestheader-uid-headers': '["X-Remote-Uid"]' });
  const tls = { hasCertificate: true, authorized: true, commonName: 'system:auth-proxy' };
  const headers = {
    'x-remote-user':                   ['', 'user-abc12', 'second'],
    'x-remote-uid':                    ['uid-1'],
    'x-remote-group':                  ['system:authenticated', ' ', 'github_org://1, with a comma'],
    'x-remote-extra-principalid':      ['local://user-abc12', 'github_user://583231'],
    'x-remote-extra-request%2fhost':   ['rancher.example.com'],
    'x-remote-extra-':                 ['ignored: no key'],
    'x-other':                         ['nothing'],
  };
  const { user, frontProxy } = uiAggIdentity(tls, headers, config);

  assert.equal(user.username, 'user-abc12');
  assert.equal(user.uid, 'uid-1');
  assert.deepEqual(user.groups, ['system:authenticated', 'github_org://1, with a comma'], 'a comma in a group is not a second group');
  assert.deepEqual(user.extra, { principalid: ['local://user-abc12', 'github_user://583231'], 'request/host': ['rancher.example.com'] });
  assert.equal(frontProxy, 'system:auth-proxy');
  // Each refusal, in the order the authenticator checks.
  assert.deepEqual(uiAggIdentity(tls, headers, null), { refused: 'no-front-proxy' });
  assert.deepEqual(uiAggIdentity({ hasCertificate: false }, headers, config), { refused: 'no-certificate' });
  assert.deepEqual(uiAggIdentity({ ...tls, authorized: false }, headers, config), { refused: 'untrusted' });
  assert.deepEqual(uiAggIdentity({ ...tls, commonName: 'front-proxy-client' }, headers, config), { refused: 'name-not-allowed' });
  assert.deepEqual(uiAggIdentity(tls, { 'x-remote-group': ['a'] }, config), { refused: 'no-username' });
  // An empty allowed-names list allows any name the CA signed, as Kubernetes does.
  const anyName = uiAggFrontProxyConfig({ ...authData(), 'requestheader-allowed-names': '[]' });

  assert.equal(uiAggIdentity({ ...tls, commonName: 'front-proxy-client' }, headers, anyName).user.username, 'user-abc12');
});

// ── Discovery and whoami ──────────────────────────────────────────────────────────────────────

const aggregatorIdentity = { user: { username: 'system:kube-aggregator', groups: ['system:masters'], extra: {} }, frontProxy: 'system:auth-proxy' };
const answer = (at, extra = {}) => uiAggAnswer({
  method: 'GET', path: at, query: new URLSearchParams(), accept: 'application/json', identity: aggregatorIdentity, ...extra,
});

test('discovery: the APIResourceList kubectl api-resources lists, the APIGroup, and a 406 for the aggregated document', () => {
  const list = answer(BASE);

  assert.equal(list.status, 200);
  // Since C2 the list also carries workspaces and their scale, checked in refactor-stepC2.test.mjs.
  assert.deepEqual({ ...list.body, resources: list.body.resources.slice(0, 1) }, {
    kind:         'APIResourceList',
    apiVersion:   'v1',
    groupVersion: UI_AGG_GROUP_VERSION,
    resources:    [{
      name: 'whoami', singularName: 'whoami', namespaced: false, kind: 'WhoAmI', verbs: ['get', 'list'],
    }],
  });
  assert.deepEqual(answer(`${ BASE }/`).body, uiAggResourceList(), 'a trailing slash is the same path');
  assert.deepEqual(answer(`/apis/${ UI_AGG_GROUP }`).body, {
    kind: 'APIGroup', apiVersion: 'v1', name: UI_AGG_GROUP, versions: [{ groupVersion: UI_AGG_GROUP_VERSION, version: UI_AGG_VERSION }], preferredVersion: { groupVersion: UI_AGG_GROUP_VERSION, version: UI_AGG_VERSION },
  });
  // What the aggregator's discovery manager sends (discovery.AcceptV2): refused, so it falls back to the list above.
  const v2 = answer('/apis', { accept: 'application/json;g=apidiscovery.k8s.io;v=v2;as=APIGroupDiscoveryList' });

  assert.equal(v2.status, 406);
  assert.equal(v2.body.kind, 'Status');
  assert.deepEqual(answer('/apis').body, { kind: 'APIGroupList', apiVersion: 'v1', groups: [uiAggGroupDocument()] });
});

test('whoami answers the caller as a WhoAmI, or as the Table kubectl get asks for; nothing else is served', () => {
  const user = {
    username: 'user-abc12', groups: ['system:authenticated', 'system:cattle:authenticated'], extra: { username: ['admin'] },
  };
  const identity = { user, frontProxy: 'system:auth-proxy' };
  const doc = answer(`${ BASE }/whoami`, { identity });

  assert.equal(doc.status, 200);
  assert.deepEqual(doc.body, {
    kind: 'WhoAmI', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'user-abc12' }, status: { userInfo: user, frontProxy: 'system:auth-proxy' },
  });
  const table = answer(`${ BASE }/whoami`, { identity, accept: 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json;as=Table;v=v1beta1;g=meta.k8s.io,application/json' });

  assert.equal(table.body.kind, 'Table');
  assert.deepEqual(table.body.columnDefinitions.map((c) => c.name), ['Username', 'Groups']);
  assert.deepEqual(table.body.rows[0].cells, ['user-abc12', 'system:authenticated,system:cattle:authenticated']);
  assert.equal(answer(`${ BASE }/whoami/someone`).status, 404);
  assert.equal(answer(`${ BASE }/others`).status, 404);
  assert.equal(answer('/healthz').status, 404);
  assert.equal(answer(`${ BASE }/whoami`, { method: 'POST' }).status, 405);
  assert.equal(answer(`${ BASE }/whoami`, { query: new URLSearchParams('watch=true') }).status, 405);
  // A refusal is a 401 Status whatever was asked, discovery included.
  const refused = uiAggAnswer({
    method: 'GET', path: BASE, query: new URLSearchParams(), identity: { refused: 'no-certificate' },
  });

  assert.equal(refused.status, 401);
  assert.equal(refused.body.reason, 'Unauthorized');
  assert.match(refused.body.message, /no client certificate.*call it through the apiserver/);
});

// ── Over TLS, end to end ──────────────────────────────────────────────────────────────────────

test('over real TLS: the front proxy\'s certificate and headers are a caller; no certificate, the wrong CA, a name not allowed or no user are refused', async() => {
  const k = fakeKube();
  const agg = await started(k);

  try {
    const state = await agg.status();

    assert.equal(state.serving, true, state.lastError);
    const ca = await caOf(agg);
    const port = state.port;

    // The person, as the aggregator forwards them.
    const me = await ask(port, { client: proxy, headers: person, ca });

    assert.equal(me.status, 200);
    assert.equal(me.body.kind, 'WhoAmI');
    assert.equal(me.body.status.userInfo.username, 'user-abc12');
    assert.deepEqual(me.body.status.userInfo.groups, ['system:authenticated', 'system:cattle:authenticated', 'github_org://1, with a comma']);
    assert.deepEqual(me.body.status.userInfo.extra, { principalid: ['local://user-abc12'], username: ['admin'], 'request/host': ['rancher.example.com'] });
    assert.equal(me.body.status.frontProxy, 'system:auth-proxy');

    // The availability check, as remote_available_controller.go sends it: 2xx or the APIService is down.
    const check = await ask(port, { path: BASE, client: proxy, headers: { 'X-Remote-User': 'system:kube-aggregator', 'X-Remote-Group': 'system:masters' }, ca });

    assert.equal(check.status, 200);
    assert.equal(check.body.kind, 'APIResourceList');
    const v2 = await ask(port, { path: '/apis', client: proxy, headers: { 'X-Remote-User': 'system:kube-aggregator', 'X-Remote-Group': 'system:masters' }, ca, accept: 'application/json;g=apidiscovery.k8s.io;v=v2;as=APIGroupDiscoveryList' });

    assert.equal(v2.status, 406);

    // A direct caller, or the apiserver's services proxy (which presents no certificate), with any headers it likes.
    const bare = await ask(port, { headers: person, ca });

    assert.equal(bare.status, 401);
    assert.match(bare.body.message, /no client certificate/);
    const forgery = await ask(port, { client: forged, headers: person, ca });

    assert.equal(forgery.status, 401);
    assert.match(forgery.body.message, /not signed by the front proxy's CA/);
    const stranger = await ask(port, { client: otherName, headers: person, ca });

    assert.equal(stranger.status, 401);
    assert.match(stranger.body.message, /not one of requestheader-allowed-names/);
    const nobody = await ask(port, { client: proxy, headers: { 'X-Remote-Group': 'system:masters' }, ca });

    assert.equal(nobody.status, 401);
    assert.match(nobody.body.message, /named no user/);

    const after = await agg.status();

    assert.equal(after.answered, 3);
    assert.deepEqual(after.refused, {
      'no-certificate': 1, untrusted: 1, 'name-not-allowed': 1, 'no-username': 1,
    });
    assert.equal(after.lastRefusal.why, 'no-username');
    assert.deepEqual(after.frontProxy.allowedNames, ['system:auth-proxy']);
    assert.doesNotMatch(JSON.stringify(after), /PRIVATE KEY/, 'no key in the status');
  } finally {
    await agg.stop();
  }
});

test('the serving certificate verifies as the aggregator dials it, <service>.<namespace>.svc, against the caBundle and nothing else', async() => {
  const k = fakeKube();
  const agg = await started(k);

  try {
    const { port } = await agg.status();
    const ca = await caOf(agg);

    assert.equal((await ask(port, { client: proxy, headers: person, ca })).status, 200);
    await assert.rejects(ask(port, {
      client: proxy, headers: person, ca, servername: 'kubernetes.default.svc',
    }), /altnames|Hostname/);
    await assert.rejects(ask(port, { client: proxy, headers: person, ca: frontCa.pem }), /self-signed|unable to (verify|get)/);
  } finally {
    await agg.stop();
  }
});

test('a rotated front proxy CA is read again after the first refusal it causes', async() => {
  const k = fakeKube();
  const agg = await started(k);

  try {
    const { port } = await agg.status();
    const ca = await caOf(agg);
    const rotated = makeCa('k3s-request-header-ca');
    const rotatedProxy = makeClient(rotated, 'system:auth-proxy');

    k.objects.set(AUTH_PATH, { kind: 'ConfigMap', metadata: { resourceVersion: '99' }, data: authData(rotated.pem) });
    const before = k.calls.filter((c) => c === `GET ${ AUTH_PATH }`).length;

    assert.equal((await ask(port, { client: rotatedProxy, headers: person, ca })).status, 401);
    for (let i = 0; i < 50 && k.calls.filter((c) => c === `GET ${ AUTH_PATH }`).length === before; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await ask(port, { client: rotatedProxy, headers: person, ca })).status, 200);
    assert.equal((await ask(port, { client: proxy, headers: person, ca })).status, 401, 'the old CA is no longer trusted');
    // At most once a minute: a second untrusted caller does not read it again.
    const reads = k.calls.filter((c) => c === `GET ${ AUTH_PATH }`).length;

    await ask(port, { client: forged, headers: person, ca });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(k.calls.filter((c) => c === `GET ${ AUTH_PATH }`).length, reads);
  } finally {
    await agg.stop();
  }
});

// ── TLS material ──────────────────────────────────────────────────────────────────────────────

test('readiness: Ready only while serving TLS with a trusted certificate and not stopping, answered without the front proxy', async() => {
  assert.deepEqual(uiAggReadiness({ serving: false, lastError: '403 from /api/v1/...' }), { ready: false, why: 'not serving yet: 403 from /api/v1/...' });
  assert.deepEqual(uiAggReadiness({ serving: true, trusted: null }), { ready: true, why: '' }, 'no APIService yet is fine');
  assert.deepEqual(uiAggReadiness({ serving: true, trusted: true }), { ready: true, why: '' });
  assert.equal(uiAggReadiness({ serving: true, trusted: false }).ready, false);
  assert.deepEqual(uiAggReadiness({ serving: true, trusted: true, draining: true }), { ready: false, why: 'stopping' });

  // A process whose rights have not landed is not serving, and looks again soon rather than in ten minutes.
  const denied = fakeKube({ refuse: { GET: 403 } });
  const waiting = uiAggregator({
    kube: denied.kube, log: quiet, port: 0, host: '127.0.0.1',
  });

  await waiting.tick();
  assert.equal(waiting.status().serving, false);
  assert.equal(waiting.status().ready, false);
  assert.match(waiting.status().why, /not serving yet: 403/);
  assert.equal(waiting.nextTickMs(), UI_AGG_RETRY_MS);

  const k = fakeKube();
  const agg = await started(k);

  try {
    assert.equal(agg.nextTickMs(), UI_AGG_TICK_MS);
    const { port } = agg.status();
    const ca = await caOf(agg);
    // The kubelet's probe: HTTPS, no client certificate.
    const ready = await ask(port, { path: UI_AGG_READY_PATH, ca });

    assert.equal(ready.status, 200);
    assert.deepEqual(ready.body, { ready: true, why: '' });
    // The page's read through the service proxy: no client certificate either.
    const state = await ask(port, { path: UI_AGG_STATE_PATH, ca });

    assert.equal(state.status, 200);
    assert.equal(state.body.ready, true);
    assert.equal(state.body.release, '0.3.786');
    assert.equal(Buffer.from(state.body.caBundle, 'base64').toString('utf8'), uiAggFromSecret(k.objects.get(SECRET_PATH))['ca.crt']);
    assert.doesNotMatch(JSON.stringify(state.body), /PRIVATE KEY/);
    // Every other path still needs the front proxy, and a write to the two is not one of them.
    assert.equal((await ask(port, { path: `${ BASE }/whoami`, ca })).status, 401);
    assert.equal((await ask(port, { path: '/readyz/x', ca })).status, 401);
    // A stop: not Ready at once, still answering.
    agg.drain();
    const stopping = await ask(port, { path: UI_AGG_READY_PATH, ca });

    assert.equal(stopping.status, 503);
    assert.deepEqual(stopping.body, { ready: false, why: 'stopping' });
    assert.equal((await ask(port, { client: proxy, headers: person, ca })).status, 200);
  } finally {
    await agg.stop();
  }
});

test('the Secret is made once; two processes starting together (a rolling update) end up serving the same CA', async() => {
  const k = fakeKube();
  const one = uiAggregator({
    kube: k.kube, log: quiet, port: 0, host: '127.0.0.1',
  });
  const two = uiAggregator({
    kube: k.kube, log: quiet, port: 0, host: '127.0.0.1',
  });

  try {
    await Promise.all([one.tick(), two.tick()]);
    const posts = k.calls.filter((c) => c === `POST /api/v1/namespaces/${ NS }/secrets`);

    assert.equal(posts.length, 2, 'both tried');
    const secret = k.objects.get(SECRET_PATH);

    assert.equal(secret.type, 'kubernetes.io/tls');
    assert.deepEqual(Object.keys(secret.data).sort(), ['ca.crt', 'ca.key', 'tls.crt', 'tls.key']);
    assert.equal(secret.metadata.labels.app, UI_AGG_NAME);
    const stored = uiAggFromSecret(secret)['ca.crt'];

    assert.equal(await caOf(one), stored);
    assert.equal(await caOf(two), stored, 'the loser of the race serves the winner\'s CA');
    // Each serves a certificate the shared bundle verifies.
    for (const agg of [one, two]) {
      assert.equal((await ask((await agg.status()).port, { client: proxy, headers: person, ca: stored })).status, 200);
    }
    // A second look changes nothing.
    const writes = k.calls.filter((c) => !c.startsWith('GET')).length;

    await one.tick();
    assert.equal(k.calls.filter((c) => !c.startsWith('GET')).length, writes);
  } finally {
    await one.stop();
    await two.stop();
  }
});

test('a serving certificate near its end is renewed under the same CA, and the listener takes it without the caBundle changing', async() => {
  const now = Date.now();
  const material = uiAggIssue('ca', {}, now - 340 * DAY, uiAggDnsNames(NS));
  const k = fakeKube({ apiService: { kind: 'APIService', spec: { caBundle: Buffer.from(material['ca.crt']).toString('base64') } } });

  k.objects.set(SECRET_PATH, { kind: 'Secret', type: 'kubernetes.io/tls', metadata: { name: UI_AGG_TLS_SECRET, resourceVersion: '50' }, data: uiAggSecretData(material) });
  assert.equal(uiAggTlsPlan(material, now, uiAggDnsNames(NS)).action, 'serving');
  const agg = await started(k);

  try {
    const after = uiAggFromSecret(k.objects.get(SECRET_PATH));

    assert.equal(after['ca.crt'], material['ca.crt'], 'the same CA');
    assert.notEqual(after['tls.crt'], material['tls.crt'], 'a new serving certificate');
    assert.ok(Date.parse(uiAggParseCert(after['tls.crt']).validTo) > now + (UI_AGG_SERVING_RENEW_DAYS + 200) * DAY);
    assert.ok(!k.calls.includes(`PATCH ${ APISVC_PATH }`), 'the caBundle names the CA, which did not change');
    const reply = await ask((await agg.status()).port, { client: proxy, headers: person, ca: material['ca.crt'] });

    assert.equal(reply.status, 200);
    assert.equal(reply.served, uiAggParseCert(after['tls.crt']).fingerprint256, 'the listener serves the new one');
    assert.equal((await agg.status()).renewed.action, 'serving');
  } finally {
    await agg.stop();
  }
});

test('a CA near its end is replaced, the old one stays in the bundle while valid, and the APIService is told before the new certificate is served', async() => {
  const now = Date.now();
  const old = uiAggIssue('ca', {}, now - 3400 * DAY, uiAggDnsNames(NS));
  const plan = uiAggTlsPlan(old, now, uiAggDnsNames(NS));

  assert.equal(plan.action, 'ca');
  assert.match(plan.why, /the CA ends/);
  const k = fakeKube({ apiService: { kind: 'APIService', spec: { caBundle: Buffer.from(old['ca.crt']).toString('base64') } } });

  k.objects.set(SECRET_PATH, { kind: 'Secret', type: 'kubernetes.io/tls', metadata: { name: UI_AGG_TLS_SECRET, resourceVersion: '50' }, data: uiAggSecretData(old) });
  const agg = await started(k);

  try {
    const now2 = uiAggFromSecret(k.objects.get(SECRET_PATH));

    assert.notEqual(now2['ca.crt'], old['ca.crt']);
    assert.equal(now2['ca-previous.crt'], old['ca.crt']);
    const bundle = Buffer.from(k.objects.get(APISVC_PATH).spec.caBundle, 'base64').toString('utf8');

    assert.deepEqual(uiAggPemBlocks(bundle), [now2['ca.crt'], old['ca.crt']], 'new first, old still trusted');
    const order = k.calls.filter((c) => c.startsWith('PUT') || c.startsWith('PATCH'));

    assert.deepEqual(order, [`PUT ${ SECRET_PATH }`, `PATCH ${ APISVC_PATH }`]);
    assert.equal((await ask((await agg.status()).port, { client: proxy, headers: person, ca: bundle })).status, 200);
  } finally {
    await agg.stop();
  }
  // An expired previous CA leaves the bundle.
  const expired = { ...uiAggIssue('ca', {}, now, uiAggDnsNames(NS)), 'ca-previous.crt': old['ca.crt'] };

  assert.equal(uiAggPemBlocks(uiAggCaBundle(expired, now + 400 * DAY)).length, 1);
});

test('a Secret that was deleted is made again with the APIService\'s CA kept in the bundle; a caBundle that drifted is put back', async() => {
  const now = Date.now();
  const lost = uiAggIssue('ca', {}, now, uiAggDnsNames(NS));
  const k = fakeKube({ apiService: { kind: 'APIService', spec: { caBundle: Buffer.from(lost['ca.crt']).toString('base64') } } });
  const agg = await started(k);

  try {
    const made = uiAggFromSecret(k.objects.get(SECRET_PATH));

    assert.equal(made['ca-previous.crt'], lost['ca.crt'], 'whatever still serves from the old CA stays trusted');
    // Someone sets the caBundle to something else: the next look puts it back.
    k.objects.set(APISVC_PATH, { ...k.objects.get(APISVC_PATH), spec: { caBundle: Buffer.from(frontCa.pem).toString('base64') } });
    await agg.tick();
    assert.deepEqual(uiAggPemBlocks(Buffer.from(k.objects.get(APISVC_PATH).spec.caBundle, 'base64').toString('utf8')), [made['ca.crt'], lost['ca.crt']]);
    // And a bundle that matches is not written.
    const patches = k.calls.filter((c) => c.startsWith('PATCH')).length;

    await agg.tick();
    assert.equal(k.calls.filter((c) => c.startsWith('PATCH')).length, patches);
  } finally {
    await agg.stop();
  }
});

test('a caBundle it may not set is said, the listener starts anyway, and the pod is not Ready', async() => {
  const k = fakeKube({ apiService: { kind: 'APIService', spec: { caBundle: '' } }, refuse: { PATCH: 403 } });
  const agg = await started(k);

  try {
    const state = await agg.status();

    assert.equal(state.serving, true);
    assert.match(state.lastError, /could not set the APIService's caBundle/);
    assert.equal(state.apiService.trusted, false);
    // Serving, but with nothing the APIService trusts: not Ready, so the Service does not route to it.
    assert.equal(state.ready, false);
    assert.equal((await ask(state.port, { path: UI_AGG_READY_PATH, ca: caOf(agg) })).status, 503);
  } finally {
    await agg.stop();
  }
});

// ── The install ───────────────────────────────────────────────────────────────────────────────

const objects = uiAggregatorObjects({ namespace: NS });

test('the install bodies: its own account and Deployment, rights narrowed to its own objects, whoami for everyone, the Service and the APIService', () => {
  const own = [{ kind: 'ServiceAccount', name: UI_AGG_NAME, namespace: NS }];

  assert.deepEqual(objects.serviceAccount.metadata, { namespace: NS, name: UI_AGG_NAME, labels: { app: UI_AGG_NAME } });
  // The TLS Secret's two rules; C3's token for dev-api after them is checked in refactor-stepC3.test.mjs.
  assert.deepEqual(objects.role.rules.slice(0, 2), [
    { apiGroups: [''], resources: ['secrets'], verbs: ['create'] },
    {
      apiGroups: [''], resources: ['secrets'], resourceNames: [UI_AGG_TLS_SECRET], verbs: ['get', 'update'],
    },
  ]);
  assert.deepEqual(objects.roleBinding.subjects, own);
  assert.deepEqual(objects.authReaderBinding.metadata, { namespace: 'kube-system', name: UI_AGG_AUTH_READER, labels: { app: UI_AGG_NAME } });
  assert.deepEqual(objects.authReaderBinding.roleRef, { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'extension-apiserver-authentication-reader' });
  assert.deepEqual(objects.authReaderBinding.subjects, own);
  // Its own APIService by name; the impersonation C2 added after it is checked in refactor-stepC2.test.mjs.
  assert.deepEqual(objects.clusterRole.rules[0], {
    apiGroups: ['apiregistration.k8s.io'], resources: ['apiservices'], resourceNames: [UI_AGG_APISERVICE], verbs: ['get', 'patch'],
  });
  assert.deepEqual(objects.clusterRoleBinding.subjects, own);
  assert.deepEqual(objects.callersRole.rules, [{ apiGroups: [UI_AGG_GROUP], resources: ['whoami'], verbs: ['get', 'list'] }]);
  assert.equal(objects.callersRole.metadata.name, UI_AGG_CALLERS);
  assert.deepEqual(objects.callersBinding.subjects, [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'Group', name: 'system:authenticated' }]);

  // The Deployment: one replica, a surge and never an unavailable one, Ready by HTTPS on the serving port.
  const { spec } = objects.deployment;
  const pod = spec.template.spec;
  const container = pod.containers[0];

  assert.equal(spec.replicas, 1);
  assert.deepEqual(spec.strategy, { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } });
  assert.deepEqual(spec.selector.matchLabels, { app: UI_AGG_NAME });
  assert.equal(pod.serviceAccountName, UI_AGG_NAME);
  assert.equal(container.image, 'node:24');
  assert.deepEqual(container.command, ['node', '/seed/server.mjs']);
  assert.deepEqual(container.ports, [{ name: 'https', containerPort: UI_AGG_PORT }]);
  assert.deepEqual(container.readinessProbe, { httpGet: { scheme: 'HTTPS', path: UI_AGG_READY_PATH, port: 'https' }, periodSeconds: 5 });
  assert.equal(container.livenessProbe, undefined, 'a liveness probe would restart a pod that is only slow, which is an outage');
  assert.deepEqual(pod.volumes, [{ name: 'seed', configMap: { name: UI_AGG_NAME } }]);
  assert.ok(container.env.some((e) => e.name === 'NODE_EXTRA_CA_CERTS'));
  assert.deepEqual(objects.service.spec, { type: 'ClusterIP', selector: { app: UI_AGG_NAME }, ports: [{ name: 'https', port: 443, targetPort: 'https' }] });
  const apiService = objects.apiService('Q0E=');

  assert.deepEqual(apiService, {
    apiVersion: 'apiregistration.k8s.io/v1',
    kind:       'APIService',
    metadata:   { name: UI_AGG_APISERVICE, labels: { app: UI_AGG_NAME } },
    spec:       {
      group: UI_AGG_GROUP, version: UI_AGG_VERSION, service: { namespace: NS, name: UI_AGG_NAME, port: 443 }, caBundle: 'Q0E=', groupPriorityMinimum: 100, versionPriority: 100,
    },
  });
  // Every object is labelled; none is dev-api's or grants delegation; no PodDisruptionBudget. (C2 grants
  // impersonation, on purpose, to the process's own ClusterRole only: refactor-stepC2.test.mjs.)
  const all = Object.values({ ...objects, apiService }).filter((o) => o && o.kind);
  const text = JSON.stringify(all);

  assert.ok(all.every((o) => o.metadata.labels.app === UI_AGG_NAME));
  assert.doesNotMatch(text, /dev-api|auth-delegator|tokenreviews|subjectaccessreviews|insecureSkipTLSVerify|PodDisruptionBudget/);
  assert.doesNotMatch(text, /"\*"/, 'no wildcard');
});

test('what the page owns of each object ignores what the apiserver defaults and the caBundle the process keeps', () => {
  const liveService = {
    metadata: { resourceVersion: '3' },
    spec:     {
      clusterIP: '10.43.1.2', clusterIPs: ['10.43.1.2'], type: 'ClusterIP', sessionAffinity: 'None', selector: { app: UI_AGG_NAME }, ports: [{ name: 'https', protocol: 'TCP', port: 443, targetPort: 'https' }],
    },
  };

  assert.deepEqual(UI_AGG_OWNED.service(liveService), UI_AGG_OWNED.service(objects.service));
  assert.notDeepEqual(UI_AGG_OWNED.service({ spec: { ...liveService.spec, ports: [{ name: 'https', port: 443, targetPort: 8443 }] } }), UI_AGG_OWNED.service(objects.service));
  const merged = uiAggMerge('service', liveService, objects.service);

  assert.equal(merged.spec.clusterIP, '10.43.1.2', 'the clusterIP is kept');
  assert.equal(merged.metadata.resourceVersion, '3');
  // Rules in the apiserver's key order compare the same.
  const reordered = { rules: objects.role.rules.map((r) => Object.fromEntries(Object.entries(r).reverse())) };

  assert.deepEqual(UI_AGG_OWNED.rules(reordered), UI_AGG_OWNED.rules(objects.role));
  // The APIService: another caBundle is not a change; a moved port is.
  const wanted = objects.apiService('V0FOVEVE');
  const live = { metadata: { resourceVersion: '9' }, spec: { ...wanted.spec, caBundle: 'TElWRQ==' }, status: {} };

  assert.deepEqual(UI_AGG_OWNED.apiService(live), UI_AGG_OWNED.apiService(wanted));
  assert.notDeepEqual(UI_AGG_OWNED.apiService({ spec: { ...live.spec, service: { ...live.spec.service, port: 8443 } } }), UI_AGG_OWNED.apiService(wanted));
  assert.notDeepEqual(UI_AGG_OWNED.apiService({ spec: { ...live.spec, insecureSkipTLSVerify: true } }), UI_AGG_OWNED.apiService(wanted));
  assert.equal(uiAggMerge('apiService', live, wanted).spec.caBundle, 'TElWRQ==', 'the process\'s caBundle is kept');
  assert.equal(uiAggMerge('apiService', { ...live, spec: { ...live.spec, caBundle: '' } }, wanted).spec.caBundle, 'V0FOVEVE', 'an empty one is mended');
  assert.equal(uiAggMerge('apiService', { ...live, spec: { ...live.spec, insecureSkipTLSVerify: true } }, wanted).spec.insecureSkipTLSVerify, false);
});

test('the page installs in order: its source (rolled only on a write that landed), the cheap read, rights, the Deployment, the Service, and the APIService only once a Ready pod of this release serves it', () => {
  const api = read('api.ts');
  const fn = (name) => api.slice(api.indexOf(name), api.indexOf('\n}\n', api.indexOf(name)));
  const ensureDev = fn('export async function ensureWorkspaceApi(');
  const install = fn('export async function ensureUiAggregatorApi(');
  const gate = fn('async function ensureUiAggregatorApiService(');
  const versioned = fn('async function ensureVersioned(');

  // On local only, after dev-api's own objects, which do not wait on it.
  assert.ok(ensureDev.indexOf('ensureUiAggregatorApi()') > ensureDev.indexOf("ensure('services', namespace, API_NAME"));
  assert.match(ensureDev, /if \(!cluster \|\| cluster === DEFAULT_CLUSTER\) \{\s+await ensureUiAggregatorApi\(\)\.catch/);
  // Its own source ConfigMap, through the helper every service's source goes through, rolled only when the write landed.
  assert.match(install, /if \(await ensureSourceConfigMap\(base, namespace, UI_AGG_NAME, objects\.labels, \{ 'server\.mjs': UI_AGG_SERVER, version: OUR_VERSION \}\)\) \{\s+await rollDeployment\(namespace, UI_AGG_NAME, base\);\s+\}/);
  assert.match(api, /import \{ UI_AGG_SERVER \} from '\.\/ui-aggregator-api\.generated';/);
  // The cheap read after the source: an APIService stamped by this release or a later one ends it.
  assert.ok(install.indexOf('ensureSourceConfigMap(') < install.indexOf('apiregistration.k8s.io.apiservices/'));
  // Live dev's Phase 5c: a later stamp ends it unless the release pin names this release (api.ts pinnedHere);
  // Phase 5 refreshes admission policies before returning when stamped === OUR_VERSION.
  assert.match(install, /laterThan\(stamped, OUR_VERSION\) && !pinnedHere\(\)\) \{\s+return;\s+\}\s+if \(live && stamped === OUR_VERSION\) \{[\s\S]*?return;/);
  const order = ['objects.serviceAccount,', 'objects.role,', 'objects.roleBinding,', 'objects.authReaderBinding,', 'objects.clusterRole,', 'objects.clusterRoleBinding,', 'objects.callersRole,', 'objects.callersBinding,', 'objects.deployment,', 'objects.service,', 'ensureUiAggregatorApiService(objects, base)'];

  for (let i = 1; i < order.length; i++) {
    assert.ok(install.indexOf(order[i - 1]) > 0 && install.indexOf(order[i - 1]) < install.indexOf(order[i]), `${ order[i - 1] } before ${ order[i] }`);
  }
  // The gate: the process's own state through the apiserver's service proxy (a Ready endpoint, no
  // front proxy), ready, a caBundle, and this release or a later one, before the APIService is written.
  assert.match(gate, /services\/https:\$\{ UI_AGG_NAME \}:\$\{ UI_AGG_SERVICE_PORT \}\/proxy\$\{ UI_AGG_STATE_PATH \}/);
  assert.ok(gate.indexOf('if (!served?.ready || !served.caBundle || !current)') < gate.indexOf("ensureVersioned('apiregistration.k8s.io.apiservices'"));
  // Live dev's Phase 5c: a later release's pod does not count under a pin naming this release (api.ts pinnedHere).
  assert.match(gate, /release === OUR_VERSION \|\| \(?laterThan\(release, OUR_VERSION\)(?: && !pinnedHere\(\)\))?/);
  assert.match(gate, /objects\.apiService\(served\.caBundle\)/);
  assert.match(gate, /UI_AGG_RETRY_S\[uiAggRetries\+\+\]/, 'asked again a bounded number of times');
  assert.doesNotMatch(install + gate, /http:dev-api|PROXIED_API/, 'dev-api is not asked');
  // A later release's object is left alone; only a 404 is "missing".
  assert.match(versioned, /stamped && laterThan\(stamped, OUR_VERSION\)/);
  assert.match(versioned, /if \(e\?\.status !== 404\)/);
});

// ── The page ──────────────────────────────────────────────────────────────────────────────────

test('the page asks whoami through Rancher\'s proxy to the apiserver, not dev-api\'s service proxy, and Settings shows it behind a testid', () => {
  const client = read('ui-aggregator.ts');

  assert.match(client, /devFetch\(`\$\{ clusterBase\('local'\) \}\$\{ WHOAMI_PATH \}`/);
  assert.match(client, /WHOAMI_PATH = `\/apis\/\$\{ UI_AGG_GROUP \}\/\$\{ UI_AGG_VERSION \}\/\$\{ UI_AGG_WHOAMI \}`/);
  assert.doesNotMatch(client, /services\/http:dev-api/);
  const settings = read('pages/Settings.vue');

  assert.match(settings, /data-testid="settings-whoami"\s+:data-state="whoamiState"\s+:data-username="whoami \? whoami\.username : ''"/);
  assert.match(settings, /data-testid="settings-about"/);
  assert.match(settings, /import \{ whoami as askWhoami \} from '\.\.\/ui-aggregator';/);
  // A failure is said on the line, never thrown into the page.
  assert.match(settings, /async readWhoami\(\) \{\s+try \{[\s\S]*?\} catch \(e\) \{\s+this\.whoami = null;\s+this\.whoamiError = e\.message \|\| String\(e\);/);
  // No other call moved in C1: the group's names are the install's and the client's, and only Settings uses the client.
  const pageFiles = [
    ...fs.readdirSync(path.join(here, '..')).filter((f) => /\.ts$/.test(f) && !f.endsWith('.generated.ts')),
    ...['pages', 'components'].flatMap((dir) => fs.readdirSync(path.join(here, '..', dir), { recursive: true }).filter((f) => /\.(vue|ts)$/.test(f)).map((f) => `${ dir }/${ f }`)),
  ];
  const naming = pageFiles.filter((f) => /ui-aggregator-api\/names\.mjs/.test(read(f)) || read(f).includes(UI_AGG_GROUP));
  const calling = pageFiles.filter((f) => /from '\.\.?\/ui-aggregator'/.test(read(f)));

  // Since C4b also the modules whose Kubernetes writes it makes as the person (the plan's C4b).
  // Since the onboarding work also the one that asks whether its APIService is there (install-readiness.ts, the setup row;
  // install-gate.ts asked it too, for a non-admin's card, until 2026-11-30), and the two that name it to an administrator
  // (the setup card and DevShell's banner).
  // Since P2 the setup modules that read and remove it by name (install-setup.ts, install-remove.ts, install-state.ts's row
  // link); the setup card names it through install-objects.mjs, generated from the aggregator's own objects. And the one
  // that asks the cluster which of its two groups it uses (install-names.ts).
  assert.deepEqual(naming.sort(), ['api.ts', 'apps.ts', 'install-names.ts', 'install-readiness.ts', 'install-remove.ts', 'install-setup.ts', 'install-state.ts', 'ranchers.ts', 'ui-aggregator.ts']);
  assert.deepEqual(calling, ['pages/Settings.vue']);
});

// ── The boundary, and the sizes ───────────────────────────────────────────────────────────────

test('the process is its own: dev-api carries none of it, its entry imports the service, dev-api\'s client and fs, and its modules only their siblings', () => {
  const dir = path.join(here, '..', 'ui-aggregator-api');
  const entry = fs.readFileSync(path.join(dir, 'server.mjs'), 'utf8');

  for (const file of fs.readdirSync(dir).filter((f) => f !== 'server.mjs')) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const imports = [...text.matchAll(/^import[\s\S]*?from '([^']+)';$/gm)].map((m) => m[1]);

    assert.ok(imports.every((from) => /^\.\/[\w-]+\.mjs$/.test(from)), `${ file } imports only its siblings: ${ imports }`);
    // node:http since C4a: dev-api.mjs writes to dev-api with it, since fetch stops waiting after five minutes.
    for (const builtin of text.matchAll(/getBuiltinModule\('([^']+)'\)/g)) {
      assert.ok(['node:crypto', 'node:https', 'node:http'].includes(builtin[1]), builtin[1]);
    }
  }
  // Since C3 the entry also builds dev-api's HTTP client (dev-api.mjs), which it hands the service.
  assert.deepEqual([...entry.matchAll(/^import[\s\S]*?from '([^']+)';$/gm)].map((m) => m[1]), ['node:fs', './aggregator.mjs', './dev-api.mjs']);
  assert.match(entry, /process\.once\('SIGTERM', \(\) => \{\s+service\.drain\(\);\s+setTimeout\(\(\) => process\.exit\(0\), 5000\);/);
  // Since C3 dev-api names the aggregator as the one caller whose claim of a person it believes
  // (dev-api/caller-identity.mjs) and counts its requests under that name; none of its code is in dev-api.
  assert.doesNotMatch(read('dev-api/server.mjs'), /uiAgg|ui-aggregator-api\//);
  assert.doesNotMatch(read('dev-api/caller-identity.mjs'), /uiAgg|import /);
  assert.doesNotMatch(read('ext-api/server.mjs'), /ui-aggregator|uiAgg/);
});

test('the three size budgets hold, and dev-api did not grow', () => {
  const shipped = (file, name) => {
    const s = read(file);

    return JSON.parse(s.slice(s.indexOf(`export const ${ name } = `) + `export const ${ name } = `.length, s.lastIndexOf(';')));
  };
  const devSource = devApiSource();
  const extSource = shipped('ext-api.generated.ts', 'EXT_API_SERVER');
  const aggSource = shipped('ui-aggregator-api.generated.ts', 'UI_AGG_SERVER');

  // Since dev-api went behind a loader, its PUT carries the loader and the gzipped server rather than
  // the server itself (tests/dev-api-size.test.mjs), and that is what the budget is about.
  assert.ok(devApiAsSent() < 900_000, 'dev-api');
  assert.ok(JSON.stringify({ 'server.mjs': extSource, version: '0.0.0' }).length < 350_000, 'external-services-api');
  // 70 KB since C4a, 80 KB since C4b (tests/ui-aggregator-api-size.test.mjs says why).
  // 92 KB since C5 (tests/ui-aggregator-api-size.test.mjs says why).
  assert.ok(JSON.stringify({ 'server.mjs': aggSource, version: '0.0.0' }).length - MU_P1.aggregator - MU_P2.aggregator < 92_000, 'ui-aggregator-api');
  assert.ok(!devSource.includes('uiAgg') && !extSource.includes('uiAgg'), 'neither carries any of it');
  // Step B4c shipped dev-api at 760,471 bytes; C1 adds nothing to it. C3's caller gate, C4a's callers'
  // writes and C4b's automation writes are measured out (tests/c3-share.mjs, tests/c4-share.mjs,
  // tests/c4b-share.mjs).
  assert.ok(devSource.length - c3Share(devSource) - C3_SCATTERED - c4Share(devSource) - C4_SCATTERED - c4bShare(devSource) - C4B_SCATTERED - c5Share(devSource) - C5_SCATTERED - step9Share(devSource) - STEP9_SCATTERED - step10Share(devSource) - STEP10_SCATTERED - step11Share(devSource) - STEP11_SCATTERED - step12Share(devSource) - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= 760_471, `dev-api ships at ${ devSource.length }`);
  for (const name of ['function uiAggregator(', 'function uiAggIdentity(', 'function uiAggAnswer(', 'function uiAggCertificate(', 'function uiAggTlsPlan(', 'function uiAggReadiness(', 'async function kube(']) {
    assert.ok(aggSource.includes(name), name);
  }
  // Three since C2: node:crypto (x509.mjs), node:https for the listener (aggregator.mjs) and for the calls
  // made as a caller (impersonate.mjs); four since C4a, node:http for the writes to dev-api (dev-api.mjs).
  assert.equal((aggSource.match(/process\.getBuiltinModule\(/g) || []).length, 4, 'the modules take their builtins without an import');
});

test('agents-api, external-services-api\'s version and the agent pod\'s hashed files are as they were', () => {
  const file = (name) => crypto.createHash('sha256').update(fs.readFileSync(path.join(here, '..', name))).digest('hex');

  assert.match(read('seed/agent/state-api.mjs'), /^const VERSION = 3;$/m);
  // 6 since onboarding P3's credential check, its one new route; 7 since multi-user P1.6a's redeem route; 8 since
  // multi-user phase 2's one named person per call (tests/refactor-stepB4c.test.mjs holds it there).
  assert.match(read('ext-api/ext-http.mjs'), /EXT_HTTP_VERSION = 8\b/);
  assert.equal(file('seed/agent/boot.sh'), '0111b73f26c4b9c0f379ff25d907ca7594803dd1eacdb4763dfd2e6618eaa111');
  // terminal-tools.sh rolls no pod since 2026-12-07 (agent.ts agentBootVersion); multi-user P3.2 added TOOLS_SHARED to it.
  assert.equal(file('seed/terminal-tools.sh'), 'd3b6170bef3057f336f5b699886651e0be4d7c0544b746a63ab3c2fd0bda8e92');
  assert.equal(file('seed/tmux.conf'), '83dcb71db9ace93ae97854d30091623eb0c4de08c14509f7ad3013e350bc3d31');
});
