// Step C1 of the data-model refactor: ui-aggregator-api, a Kubernetes aggregated API served from
// dev-api's process, that knows who is calling (docs/data-model/refactor-plan.md, "Step C").
//
// What is checked here:
//   - the front proxy's authentication over real TLS handshakes with real certificates: the allowed
//     name, a certificate from the wrong CA, a name not allowed, no certificate, no username, and the
//     front proxy's CA rotating;
//   - the discovery documents, as the aggregator's availability check and discovery fallback read them;
//   - whoami, as JSON and as kubectl's Table;
//   - the TLS material: made once, shared by two processes, renewed under the same CA, a CA replaced
//     with the old one still trusted, and the APIService's caBundle kept to it;
//   - the install bodies, what the page owns of each, and the order the page writes them in;
//   - the page's client and the Settings line a check reads;
//   - the boundary between the module and dev-api, and the size budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_APISERVICE, UI_AGG_NAME, UI_AGG_TLS_SECRET, UI_AGG_PORT, UI_AGG_SERVICE_PORT, UI_AGG_CALLERS,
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
import { uiAggregator } from '../ui-aggregator-api/aggregator.mjs';
import {
  uiAggregatorObjects, uiAggMerge, UI_AGG_OWNED, UI_AGG_AUTH_READER,
} from '../ui-aggregator-install.mjs';
import { c1Share, C1_SCATTERED, B4C_DEV_API } from './c1-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const DAY = 86_400_000;
const NS = 'dev-system';
const SVC_NAME = `${ UI_AGG_NAME }.${ NS }.svc`;
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const SECRET_PATH = `/api/v1/namespaces/${ NS }/secrets/${ UI_AGG_TLS_SECRET }`;
const APISVC_PATH = `/apis/apiregistration.k8s.io/v1/apiservices/${ UI_AGG_APISERVICE }`;
const AUTH_PATH = '/api/v1/namespaces/kube-system/configmaps/extension-apiserver-authentication';
const SERVICE_PATH = `/api/v1/namespaces/${ NS }/services/${ UI_AGG_NAME }`;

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

// ── A fake apiserver, as dev-api's k8s() behaves ──────────────────────────────────────────────

function fakeKube({ service = true, apiService = null, auth = authData(), refuse = {} } = {}) {
  const objects = new Map();
  const calls = [];
  let rv = 1;
  const keep = (at, obj) => objects.set(at, { ...obj, metadata: { ...(obj.metadata || {}), resourceVersion: String(rv++) } });
  const fail = (status, message) => Object.assign(new Error(`${ status } ${ message }`), { status });

  if (service) {
    keep(SERVICE_PATH, { kind: 'Service', metadata: { name: UI_AGG_NAME, namespace: NS } });
  }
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
    kube: k.kube, log: quiet, port: 0, host: '127.0.0.1', ...options,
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
  'X-Remote-User':              'user-r4mdd',
  'X-Remote-Group':             ['system:authenticated', 'system:cattle:authenticated', 'github_org://1, with a comma'],
  'X-Remote-Extra-Principalid': 'local://user-r4mdd',
  'X-Remote-Extra-Username':    'admin',
  'X-Remote-Extra-Request%2Fhost': 'rancher.ourhome.dev',
};

async function caOf(agg) {
  return Buffer.from((await agg.status()).caBundle, 'base64').toString('utf8');
}

// ── The group ─────────────────────────────────────────────────────────────────────────────────

test('the group is a DNS subdomain of a domain the owner controls, not Rancher\'s, and the APIService is named <version>.<group>', () => {
  assert.match(UI_AGG_GROUP, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/);
  assert.ok(UI_AGG_GROUP.length <= 253);
  assert.doesNotMatch(UI_AGG_GROUP, /(^|\.)(cattle\.io|rancher\.io|k8s\.io|kubernetes\.io)$/);
  assert.match(UI_AGG_GROUP, /\.ourhome\.dev$/);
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
    'x-remote-user':                   ['', 'user-r4mdd', 'second'],
    'x-remote-uid':                    ['uid-1'],
    'x-remote-group':                  ['system:authenticated', ' ', 'github_org://1, with a comma'],
    'x-remote-extra-principalid':      ['local://user-r4mdd', 'github_user://55104481'],
    'x-remote-extra-request%2fhost':   ['rancher.ourhome.dev'],
    'x-remote-extra-':                 ['ignored: no key'],
    'x-other':                         ['nothing'],
  };
  const { user, frontProxy } = uiAggIdentity(tls, headers, config);

  assert.equal(user.username, 'user-r4mdd');
  assert.equal(user.uid, 'uid-1');
  assert.deepEqual(user.groups, ['system:authenticated', 'github_org://1, with a comma'], 'a comma in a group is not a second group');
  assert.deepEqual(user.extra, { principalid: ['local://user-r4mdd', 'github_user://55104481'], 'request/host': ['rancher.ourhome.dev'] });
  assert.equal(frontProxy, 'system:auth-proxy');
  // Each refusal, in the order the authenticator checks.
  assert.deepEqual(uiAggIdentity(tls, headers, null), { refused: 'no-front-proxy' });
  assert.deepEqual(uiAggIdentity({ hasCertificate: false }, headers, config), { refused: 'no-certificate' });
  assert.deepEqual(uiAggIdentity({ ...tls, authorized: false }, headers, config), { refused: 'untrusted' });
  assert.deepEqual(uiAggIdentity({ ...tls, commonName: 'front-proxy-client' }, headers, config), { refused: 'name-not-allowed' });
  assert.deepEqual(uiAggIdentity(tls, { 'x-remote-group': ['a'] }, config), { refused: 'no-username' });
  // An empty allowed-names list allows any name the CA signed, as Kubernetes does.
  const anyName = uiAggFrontProxyConfig({ ...authData(), 'requestheader-allowed-names': '[]' });

  assert.equal(uiAggIdentity({ ...tls, commonName: 'front-proxy-client' }, headers, anyName).user.username, 'user-r4mdd');
});

// ── Discovery and whoami ──────────────────────────────────────────────────────────────────────

const aggregatorIdentity = { user: { username: 'system:kube-aggregator', groups: ['system:masters'], extra: {} }, frontProxy: 'system:auth-proxy' };
const answer = (at, extra = {}) => uiAggAnswer({
  method: 'GET', path: at, query: new URLSearchParams(), accept: 'application/json', identity: aggregatorIdentity, ...extra,
});

test('discovery: the APIResourceList kubectl api-resources lists, the APIGroup, and a 406 for the aggregated document', () => {
  const list = answer(BASE);

  assert.equal(list.status, 200);
  assert.deepEqual(list.body, {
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
    username: 'user-r4mdd', groups: ['system:authenticated', 'system:cattle:authenticated'], extra: { username: ['admin'] },
  };
  const identity = { user, frontProxy: 'system:auth-proxy' };
  const doc = answer(`${ BASE }/whoami`, { identity });

  assert.equal(doc.status, 200);
  assert.deepEqual(doc.body, {
    kind: 'WhoAmI', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'user-r4mdd' }, status: { userInfo: user, frontProxy: 'system:auth-proxy' },
  });
  const table = answer(`${ BASE }/whoami`, { identity, accept: 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json;as=Table;v=v1beta1;g=meta.k8s.io,application/json' });

  assert.equal(table.body.kind, 'Table');
  assert.deepEqual(table.body.columnDefinitions.map((c) => c.name), ['Username', 'Groups']);
  assert.deepEqual(table.body.rows[0].cells, ['user-r4mdd', 'system:authenticated,system:cattle:authenticated']);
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
    assert.equal(me.body.status.userInfo.username, 'user-r4mdd');
    assert.deepEqual(me.body.status.userInfo.groups, ['system:authenticated', 'system:cattle:authenticated', 'github_org://1, with a comma']);
    assert.deepEqual(me.body.status.userInfo.extra, { principalid: ['local://user-r4mdd'], username: ['admin'], 'request/host': ['rancher.ourhome.dev'] });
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

test('nothing is made or served until the page has installed the Service, and removing it stops the listener', async() => {
  const k = fakeKube({ service: false });
  const agg = await started(k);
  const state = await agg.status();

  assert.equal(state.installed, false);
  assert.equal(state.serving, false);
  assert.equal(state.caBundle, '');
  assert.deepEqual(k.calls, [`GET ${ SERVICE_PATH }`], 'one GET, no Secret, no listener');

  const on = fakeKube();
  const running = await started(on);

  assert.equal((await running.status()).serving, true);
  on.objects.delete(SERVICE_PATH);
  await running.tick();
  assert.equal((await running.status()).serving, false);
  assert.equal((await running.status()).installed, false);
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

test('a caBundle it may not set is said, and the listener starts anyway', async() => {
  const k = fakeKube({ apiService: { kind: 'APIService', spec: { caBundle: '' } }, refuse: { PATCH: 403 } });
  const agg = await started(k);

  try {
    const state = await agg.status();

    assert.equal(state.serving, true);
    assert.match(state.lastError, /could not set the APIService's caBundle/);
    assert.equal(state.apiService.trusted, false);
  } finally {
    await agg.stop();
  }
});

test('the status the page reads names the CA it creates the APIService with, and asking with ensure looks again when not serving', async() => {
  const k = fakeKube({ service: false });
  let clock = Date.now();
  const agg = uiAggregator({
    kube: k.kube, log: quiet, port: 0, host: '127.0.0.1', now: () => clock,
  });

  try {
    await agg.tick();
    assert.equal((await agg.status({ ensure: true })).serving, false, 'asked again within ten seconds: no second look');
    k.objects.set(SERVICE_PATH, { kind: 'Service', metadata: { resourceVersion: '7' } });
    clock += 11_000;
    const state = await agg.status({ ensure: true });

    assert.equal(state.serving, true, state.lastError);
    assert.equal(state.installed, true);
    assert.equal(Buffer.from(state.caBundle, 'base64').toString('utf8'), uiAggFromSecret(k.objects.get(SECRET_PATH))['ca.crt']);
    assert.equal(state.group, UI_AGG_GROUP);
    assert.equal(state.service, `${ NS }/${ UI_AGG_NAME }:${ UI_AGG_SERVICE_PORT }`);
    assert.equal(state.apiService.exists, false);
    assert.ok(state.ca.sha256 && state.certificate.notAfter);
  } finally {
    await agg.stop();
  }
});

// ── The install ───────────────────────────────────────────────────────────────────────────────

const objects = uiAggregatorObjects({ namespace: NS, devApi: 'dev-api', devApiLabels: { app: 'dev-api' } });

test('the install bodies: a Service to dev-api\'s HTTPS port, the auth reader, its own rights, whoami for everyone, and the APIService', () => {
  assert.deepEqual(objects.service.spec, { type: 'ClusterIP', selector: { app: 'dev-api' }, ports: [{ name: 'https', port: 443, targetPort: UI_AGG_PORT }] });
  assert.deepEqual(objects.role.rules, [
    { apiGroups: [''], resources: ['secrets'], verbs: ['create'] },
    {
      apiGroups: [''], resources: ['secrets'], resourceNames: [UI_AGG_TLS_SECRET], verbs: ['get', 'update'],
    },
    {
      apiGroups: [''], resources: ['services'], resourceNames: [UI_AGG_NAME], verbs: ['get'],
    },
  ]);
  const devApi = [{ kind: 'ServiceAccount', name: 'dev-api', namespace: NS }];

  assert.deepEqual(objects.roleBinding.subjects, devApi);
  assert.deepEqual(objects.authReaderBinding.metadata, { namespace: 'kube-system', name: UI_AGG_AUTH_READER, labels: { app: UI_AGG_NAME } });
  assert.deepEqual(objects.authReaderBinding.roleRef, { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'extension-apiserver-authentication-reader' });
  assert.deepEqual(objects.authReaderBinding.subjects, devApi);
  assert.deepEqual(objects.clusterRole.rules, [{
    apiGroups: ['apiregistration.k8s.io'], resources: ['apiservices'], resourceNames: [UI_AGG_APISERVICE], verbs: ['get', 'patch'],
  }]);
  assert.deepEqual(objects.clusterRoleBinding.subjects, devApi);
  assert.deepEqual(objects.callersRole.rules, [{ apiGroups: [UI_AGG_GROUP], resources: ['whoami'], verbs: ['get', 'list'] }]);
  assert.equal(objects.callersRole.metadata.name, UI_AGG_CALLERS);
  assert.deepEqual(objects.callersBinding.subjects, [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'Group', name: 'system:authenticated' }]);
  const apiService = objects.apiService('Q0E=');

  assert.deepEqual(apiService, {
    apiVersion: 'apiregistration.k8s.io/v1',
    kind:       'APIService',
    metadata:   { name: UI_AGG_APISERVICE, labels: { app: UI_AGG_NAME } },
    spec:       {
      group: UI_AGG_GROUP, version: UI_AGG_VERSION, service: { namespace: NS, name: UI_AGG_NAME, port: 443 }, caBundle: 'Q0E=', groupPriorityMinimum: 100, versionPriority: 100,
    },
  });
  // Every object is labelled; none grants delegation or impersonation (writes as the caller are C2's).
  const all = Object.values({ ...objects, apiService }).filter((o) => o && o.kind);
  const text = JSON.stringify(all);

  assert.ok(all.every((o) => o.metadata.labels.app === UI_AGG_NAME));
  assert.doesNotMatch(text, /auth-delegator|impersonate|tokenreviews|subjectaccessreviews|insecureSkipTLSVerify/);
  assert.doesNotMatch(text, /"\*"/, 'no wildcard');
});

test('what the page owns of each object ignores what the apiserver defaults and the caBundle dev-api keeps', () => {
  const liveService = {
    metadata: { resourceVersion: '3' },
    spec:     {
      clusterIP: '10.43.1.2', clusterIPs: ['10.43.1.2'], type: 'ClusterIP', sessionAffinity: 'None', selector: { app: 'dev-api' }, ports: [{ name: 'https', protocol: 'TCP', port: 443, targetPort: 8443 }],
    },
  };

  assert.deepEqual(UI_AGG_OWNED.service(liveService), UI_AGG_OWNED.service(objects.service));
  assert.notDeepEqual(UI_AGG_OWNED.service({ spec: { ...liveService.spec, ports: [{ name: 'https', port: 443, targetPort: 9443 }] } }), UI_AGG_OWNED.service(objects.service));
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
  assert.equal(uiAggMerge('apiService', live, wanted).spec.caBundle, 'TElWRQ==', 'dev-api\'s caBundle is kept');
  assert.equal(uiAggMerge('apiService', { ...live, spec: { ...live.spec, caBundle: '' } }, wanted).spec.caBundle, 'V0FOVEVE', 'an empty one is mended');
  assert.equal(uiAggMerge('apiService', { ...live, spec: { ...live.spec, insecureSkipTLSVerify: true } }, wanted).spec.insecureSkipTLSVerify, false);
});

test('the page installs in order: the cheap read, rights, the Service, and the APIService only once dev-api serves it', () => {
  const api = read('api.ts');
  const fn = (name) => api.slice(api.indexOf(name), api.indexOf('\n}\n', api.indexOf(name)));
  const ensureDev = fn('export async function ensureWorkspaceApi(');
  const install = fn('export async function ensureUiAggregatorApi(');
  const service = fn('async function ensureUiAggregatorApiService(');
  const versioned = fn('async function ensureVersioned(');

  // After dev-api's own objects, and on local only.
  assert.ok(ensureDev.indexOf('ensureUiAggregatorApi()') > ensureDev.indexOf("ensure('services', namespace, API_NAME"));
  assert.match(ensureDev, /if \(!cluster \|\| cluster === DEFAULT_CLUSTER\) \{\s+await ensureUiAggregatorApi\(\)\.catch/);
  // The source write still decides the roll (tests/dev-api-size.test.mjs holds the helper); nothing here rolls.
  assert.doesNotMatch(install + service, /rollDeployment|rollWorkspaceApi|ensureSourceConfigMap/);
  // The cheap read first: an APIService stamped by this release or a later one ends it.
  assert.match(install, /apiregistration\.k8s\.io\.apiservices\/\$\{ UI_AGG_APISERVICE \}[\s\S]*?stamped === OUR_VERSION \|\| laterThan\(stamped, OUR_VERSION\)\)\) \{\s+return;/);
  const order = ['objects.role,', 'objects.roleBinding,', 'objects.authReaderBinding,', 'objects.clusterRole,', 'objects.clusterRoleBinding,', 'objects.callersRole,', 'objects.callersBinding,', 'objects.service,', 'ensureUiAggregatorApiService(objects, base)'];

  for (let i = 1; i < order.length; i++) {
    assert.ok(install.indexOf(order[i - 1]) > 0 && install.indexOf(order[i - 1]) < install.indexOf(order[i]), `${ order[i - 1] } before ${ order[i] }`);
  }
  // The APIService waits for dev-api's word, and takes its caBundle from it.
  assert.ok(service.indexOf('if (!served?.serving || !served.caBundle)') < service.indexOf("ensureVersioned('apiregistration.k8s.io.apiservices'"));
  assert.match(service, /\$\{ UI_AGG_STATUS_PATH \}\?ensure=1/);
  assert.match(service, /objects\.apiService\(served\.caBundle\)/);
  assert.match(service, /UI_AGG_RETRY_S\[uiAggRetries\+\+\]/, 'asked again a bounded number of times');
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
  const naming = pageFiles.filter((f) => /ui-aggregator-api\/names\.mjs|ui\.dev-extension\.ourhome\.dev/.test(read(f)));
  const calling = pageFiles.filter((f) => /from '\.\.?\/ui-aggregator'/.test(read(f)));

  assert.deepEqual(naming.sort(), ['api.ts', 'ui-aggregator.ts']);
  assert.deepEqual(calling, ['pages/Settings.vue']);
});

// ── The boundary, and the sizes ───────────────────────────────────────────────────────────────

test('the module reaches dev-api through nothing but what server.mjs hands its factory', () => {
  const dir = path.join(here, '..', 'ui-aggregator-api');
  const server = read('dev-api/server.mjs');

  for (const file of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const imports = [...text.matchAll(/^import[\s\S]*?from '([^']+)';$/gm)].map((m) => m[1]);

    assert.ok(imports.every((from) => /^\.\/[\w-]+\.mjs$/.test(from)), `${ file } imports only its siblings: ${ imports }`);
    assert.doesNotMatch(text, /\b(hubPublish|WORKSPACES_ROOT|agentsApi|extServices|outboundCalls|githubCall|automation|registrar)\b/, `${ file } names nothing of dev-api's`);
    for (const builtin of text.matchAll(/getBuiltinModule\('([^']+)'\)/g)) {
      assert.ok(['node:crypto', 'node:https'].includes(builtin[1]), builtin[1]);
    }
  }
  assert.match(server, /^import \{ uiAggregator, UI_AGG_TICK_MS \} from '\.\.\/ui-aggregator-api\/aggregator\.mjs';$/m);
  assert.match(server, /const uiAggregatorApi = uiAggregator\(\{ kube: k8s, log: \(line\) => console\.log\(`\[ui-aggregator-api\] \$\{ line \}`\) \}\);/);
  assert.deepEqual([...server.matchAll(/uiAggregatorApi\.(\w+)\(/g)].map((m) => m[1]), ['status', 'tick', 'tick'], 'dev-api uses its status and its tick, nothing else');
});

test('both size budgets hold, and C1\'s pieces are what dev-api grew by', () => {
  const shipped = (file, name) => {
    const s = read(file);

    return JSON.parse(s.slice(s.indexOf(`export const ${ name } = `) + `export const ${ name } = `.length, s.lastIndexOf(';')));
  };
  const devSource = shipped('dev-api.generated.ts', 'DEV_API_SERVER');
  const extSource = shipped('ext-api.generated.ts', 'EXT_API_SERVER');
  const dev = JSON.stringify({ 'server.mjs': devSource }).length;
  const ext = JSON.stringify({ 'server.mjs': extSource, version: '0.0.0' }).length;

  assert.ok(dev < 900_000, `dev-api as the PUT carries it: ${ dev }`);
  assert.ok(ext < 350_000, `external-services-api as the PUT carries it: ${ ext }`);
  for (const name of ['function uiAggregator(', 'function uiAggIdentity(', 'function uiAggAnswer(', 'function uiAggCertificate(', 'function uiAggTlsPlan(']) {
    assert.ok(devSource.includes(name), name);
  }
  assert.ok(!extSource.includes('uiAgg'), 'external-services-api did not change');
  assert.equal((devSource.match(/process\.getBuiltinModule\(/g) || []).length, 2, 'no import of a builtin was added to the bundle');
  const share = c1Share(devSource);

  assert.ok(share > 20_000 && share < 34_000, `C1's pieces: ${ share } bytes`);
  assert.ok(devSource.length - share < B4C_DEV_API + C1_SCATTERED, `dev-api ships at ${ devSource.length }, ${ share } of it C1's pieces`);
});

test('agents-api, external-services-api\'s version and the agent pod\'s hashed files are as they were', () => {
  const file = (name) => crypto.createHash('sha256').update(fs.readFileSync(path.join(here, '..', name))).digest('hex');

  assert.match(read('seed/agent/state-api.mjs'), /^const VERSION = 3;$/m);
  assert.match(read('ext-api/ext-http.mjs'), /EXT_HTTP_VERSION = 5\b/);
  assert.equal(file('seed/agent/boot.sh'), '0111b73f26c4b9c0f379ff25d907ca7594803dd1eacdb4763dfd2e6618eaa111');
  assert.equal(file('seed/terminal-tools.sh'), 'd7e12f1e6f9922fe5679d25cf8acb43db9d63ace8363e40350d6df8755d56ae1');
  assert.equal(file('seed/tmux.conf'), '83dcb71db9ace93ae97854d30091623eb0c4de08c14509f7ad3013e350bc3d31');
});
