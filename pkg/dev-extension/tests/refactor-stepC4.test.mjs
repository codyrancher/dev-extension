// Step C4a of the data-model refactor: the page's writes to dev-api go through ui-aggregator-api, which
// tells dev-api who the person is, and dev-api records them where each write is recorded
// (docs/data-model/refactor-plan.md, "Step C").
//
// What is checked here:
//   - discovery: `devapis` as a verbless parent with its kind, and `devapis/proxy` listed as the
//     apiserver lists `services/proxy`, writes only;
//   - the allowlist: every write the page makes to dev-api is in it, every entry is a route dev-api
//     serves, and nothing else passes; the path, the namespace and the verb are checked before dev-api
//     is asked;
//   - end to end over real TLS: the front proxy's person reaches a dev-api running the real gate as
//     the caller, with the body, query and content type as sent, and nothing the request says about
//     who; without the front proxy nothing is forwarded;
//   - what comes back: dev-api's own failures marked as its own, and which failures mean the write
//     never reached dev-api (503) and which mean it may have been made (502, 504);
//   - dev-api: the caller recorded on the stage store's records, a person's preferences, a submitted
//     comment, a review run and a workspace's setup, and never a `by` the request carries;
//   - the page: devFetch sends every write to dev-api through the aggregator, falls back to the
//     service proxy only when the write never reached dev-api, and notes which road each took; the
//     stage store and preferences go to dev-api first and are written through Steve only while
//     dev-api's routes are absent;
//   - every write site in the page, each the install step's, the aggregator's, dev-api's, or a named
//     exception with its reason (Rancher's token API, the fallbacks, step 11's reconcilers, and since C4b
//     Apps Plus's store models, the downstream writes and the builder Job); none left for C4b to move;
//   - the RBAC, and the sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAME, UI_AGG_WRITERS, UI_AGG_READERS, UI_AGG_ANSWERED_BY,
} from '../ui-aggregator-api/names.mjs';
import { uiAggKeyPair, uiAggCertificate, uiAggKeyPem } from '../ui-aggregator-api/x509.mjs';
import { uiAggFrontProxyConfig, uiAggIdentity } from '../ui-aggregator-api/front-proxy.mjs';
import { uiAggResourceList, uiAggAnswer } from '../ui-aggregator-api/documents.mjs';
import { uiAggregator } from '../ui-aggregator-api/aggregator.mjs';
import { uiAggDevApiClient, UI_AGG_CALLER_REFUSED } from '../ui-aggregator-api/dev-api.mjs';
import {
  UI_AGG_DEV_API_WRITES, uiAggDevApiAllowed, uiAggDevApiTarget, uiAggDevApiWrite,
} from '../ui-aggregator-api/dev-api-writes.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import { uiAggDevApiUrl, uiAggDevApiWriteOr, uiAggDevApiAbsent } from '../ui-aggregator-write.mjs';
import { callerIdentityGate } from '../dev-api/caller-identity.mjs';
import {
  callerWriteName, callerWriteStamp, callerWritePrefs, callerWritesFor, CALLER_WRITE_PREFS_BY,
} from '../dev-api/caller-writes.mjs';
import { setupSummary } from '../dev-api/workspace-setup.mjs';
import { stageWriteRouteFor } from '../dev-api/stage-writes.mjs';
import { prefsWritesFor } from '../dev-api/prefs-writes.mjs';
import { reviewDocKeyed } from '../dev-api/review-docs.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { c4Share, C4_SCATTERED, C3_DEV_API } from './c4-share.mjs';
import { c4bShare, C4B_SCATTERED } from './c4b-share.mjs';
import { c5Share, C5_SCATTERED } from './c5-share.mjs';
import { step9Share, STEP9_SCATTERED } from './step9-share.mjs';
import { step10Share, STEP10_SCATTERED } from './step10-share.mjs';
import { step11Share, STEP11_SCATTERED } from './step11-share.mjs';
import { step12Share, STEP12_SCATTERED } from './step12-share.mjs';
import { step13Share, STEP13_SCATTERED } from './step13-share.mjs';
import { step14Share, STEP14_SCATTERED } from './step14-share.mjs';
import { step17Share, STEP17_SCATTERED } from './step17-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(pkg, file), 'utf8');
const fnSlice = (text, head) => text.slice(text.indexOf(head), text.indexOf('\n}\n', text.indexOf(head)));
const DAY = 86_400_000;
const NS = 'dev-system';
const SVC_NAME = `${ UI_AGG_NAME }.${ NS }.svc`;
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const DEVAPIS = `${ BASE }/namespaces/${ NS }/devapis`;
const AUTH_PATH = '/api/v1/namespaces/kube-system/configmaps/extension-apiserver-authentication';
const SERVICE_PROXY = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';

// ── Certificates and the front proxy, as in refactor-stepC3.test.mjs ────────────────────────────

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
  'X-Remote-User':                 'user-r4mdd',
  'X-Remote-Group':                ['system:authenticated', 'system:cattle:authenticated'],
  'X-Remote-Extra-Principalid':    ['local://user-r4mdd', 'github_user://55104481'],
  'X-Remote-Extra-Username':       'admin',
  'X-Remote-Extra-Requesthost':    'rancher.ourhome.dev',
  'X-Remote-Extra-Requesttokenid': 'token-abcde',
};
const personAsSent = {
  username: 'user-r4mdd',
  groups:   ['system:authenticated', 'system:cattle:authenticated'],
  extra:    {
    principalid: ['local://user-r4mdd', 'github_user://55104481'], username: ['admin'], requesthost: ['rancher.ourhome.dev'], requesttokenid: ['token-abcde'],
  },
};
const distinct = (headers) => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), [].concat(value)]));
const vouched = (headers = person) => uiAggIdentity(handshake, distinct(headers), config);
const decodeCaller = (value) => JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));

// ── A cluster: the apiserver mints and reviews tokens; dev-api runs the real gate and C4a's routes ──

/** A review as the apiserver answers it, for tokens `token:<account>:<audience>:<n>` (refactor-stepC3.test.mjs). */
function reviewFake({ refuse = false } = {}) {
  return async(token, audience) => {
    const m = /^token:([^:]+:[^:]+:[^:]+:[^:]+):([^:]+):\d+$/.exec(token);

    if (refuse || !m || m[2] !== audience) {
      return { authenticated: false, error: 'invalid bearer token' };
    }

    return { authenticated: true, user: { username: m[1], groups: ['system:serviceaccounts'] }, audiences: [m[2]] };
  };
}

/** The process's apiserver client: the front proxy's settings, its TLS Secret, and minting its token. */
function fakeKube({ mintRefused = false } = {}) {
  const objects = new Map([[AUTH_PATH, { kind: 'ConfigMap', data: authData, metadata: { resourceVersion: '1' } }]]);
  const minted = [];
  const fail = (status, message) => Object.assign(new Error(`${ status } ${ message }`), { status });

  async function kube(at, init = {}) {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const token = /^\/api\/v1\/namespaces\/([^/]+)\/serviceaccounts\/([^/]+)\/token$/.exec(at);

    if (method === 'POST' && token) {
      if (mintRefused) {
        throw fail(403, `serviceaccounts "${ token[2] }" is forbidden: cannot create resource "serviceaccounts/token"`);
      }
      minted.push(at);

      return { kind: 'TokenRequest', status: { token: `token:system:serviceaccount:${ token[1] }:${ token[2] }:${ body.spec.audiences[0] }:${ minted.length }`, expirationTimestamp: new Date(Date.now() + 3_600_000).toISOString() } };
    }
    if (method === 'GET') {
      if (!objects.has(at)) {
        throw fail(404, 'not found');
      }

      return structuredClone(objects.get(at));
    }
    if (method === 'POST') {
      objects.set(`${ at }/${ body.metadata.name }`, { ...body, metadata: { ...body.metadata, resourceVersion: '2' } });

      return body;
    }
    throw fail(405, 'not here');
  }

  return { kube, minted };
}

/** A ConfigMap store for dev-api's own apiserver client, as callerWritesFor uses it. */
function configMaps(conflicts = 0) {
  const objects = new Map();
  const calls = [];
  let refuse = conflicts;

  async function k8s(at, init = {}) {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ at }`);
    if (method === 'GET') {
      if (!objects.has(at)) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return structuredClone(objects.get(at));
    }
    if (refuse > 0) {
      refuse -= 1;
      throw Object.assign(new Error('the object has been modified'), { status: 409 });
    }
    const body = JSON.parse(init.body);

    objects.set(method === 'POST' ? `${ at }/${ body.metadata.name }` : at, body);

    return body;
  }

  return { k8s, objects, calls };
}

/**
 * dev-api's port: the real gate (caller-identity.mjs) in front of everything, its refusal marked as
 * server.mjs marks it, `devCaller` on the request, C4a's prefs route from the real caller-writes.mjs
 * and step 13's by key from the real prefs-writes.mjs over one ConfigMap store in memory (its stage
 * store route went in step 10), and step 9's stage hold
 * over a stage store in memory; any other write is echoed. `answer(req, res, body)` replaces the
 * routes for a test that wants dev-api to say something else.
 */
async function fakeDevApi({ gate = callerIdentityGate({ review: reviewFake(), hash: (t) => `h:${ t }` }), answer = null } = {}) {
  const seen = [];
  const stages = {};
  const maps = configMaps();
  const writes = callerWritesFor({
    k8s:       maps.k8s,
    namespace: NS,
    failure:   (status, message) => Object.assign(new Error(message), { status }),
  });
  const byKey = prefsWritesFor({
    k8s:       maps.k8s,
    namespace: NS,
    failure:   (status, message) => Object.assign(new Error(message), { status }),
  });
  // Step 9's write of a stage held by hand, from the real stage-writes.mjs over the same store.
  const choose = stageWriteRouteFor({
    inputs: async() => ({
      kind: 'fix', derived: null, prev: null, repo: 'rancher/dashboard',
    }),
    write:   async(records) => Object.assign(stages, records),
    tick:    async(name) => ({ status: { name, manual: !!stages[name]?.manual }, refreshed: true }),
    failure: (status, message) => Object.assign(new Error(message), { status }),
  });
  const server = http.createServer(async(req, res) => {
    const chunks = [];

    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const verdict = await gate.check(req.headers);
    const reply = (status, doc) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(doc));
    };

    seen.push({
      method: req.method, url: req.url, headers: req.headers, body, verdict,
    });
    if (!verdict.ok) {
      return reply(verdict.status, { error: verdict.reason, [UI_AGG_CALLER_REFUSED]: true });
    }
    req.devCaller = verdict.caller;
    if (answer) {
      return answer(req, res, body);
    }
    const url = new URL(req.url, 'http://dev-api');
    const json = () => JSON.parse(body.toString('utf8') || '{}');

    try {
      const stage = /^\/workspaces\/([a-z0-9][a-z0-9-]{0,120})\/stage$/.exec(url.pathname);

      if (req.method === 'PUT' && stage) {
        return reply(200, await choose(stage[1], json(), req));
      }
      const prefs = /^\/prefs\/([a-z0-9][a-z0-9.-]{0,200})$/.exec(url.pathname);

      if (req.method === 'PUT' && prefs) {
        return reply(200, await writes.prefs(prefs[1], json(), req));
      }
      if (req.method === 'PATCH' && prefs) {
        return reply(200, await byKey.patch(prefs[1], json(), req));
      }
    } catch (e) {
      return reply(e.status || 500, { error: e.message });
    }
    reply(200, { ok: true, route: `${ req.method } ${ req.url }` });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url:   `http://127.0.0.1:${ server.address().port }`,
    seen,
    stages,
    maps,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

/** The service, serving, writing to dev-api at `devApiUrl`. */
async function serving({ devApiUrl, kube = fakeKube() } = {}) {
  const lines = [];
  const devApi = uiAggDevApiClient({ kube: kube.kube, url: devApiUrl });
  const agg = uiAggregator({
    kube: kube.kube, log: (line) => lines.push(line), port: 0, host: '127.0.0.1', version: '0.3.790', devApi,
  });

  await agg.tick();
  const state = agg.status();

  assert.equal(state.serving, true, state.lastError);

  return {
    agg, port: state.port, ca: Buffer.from(state.caBundle, 'base64').toString('utf8'), lines, kube, devApi,
  };
}

/** One request to the service over a new TLS connection, as the apiserver's aggregator would forward it. */
function ask(port, ca, {
  at, method = 'POST', client = proxy, headers = person, body = null, type = 'application/json',
}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = https.request({
      host:       '127.0.0.1',
      port,
      path:       at,
      method,
      ca,
      servername: SVC_NAME,
      agent:      false,
      headers:    {
        accept: 'application/json', ...(payload ? { 'content-type': type, 'content-length': payload.length } : {}), ...headers,
      },
      ...(client ? { cert: client.cert, key: client.key } : {}),
    }, (res) => {
      let text = '';

      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => {
        let parsed = text;

        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
        resolve({ status: res.statusCode, body: parsed });
      });
    });

    req.on('error', reject);
    req.end(payload || undefined);
  });
}

// ── What the page writes to dev-api: one sample per write, as the page builds its route ─────────

/**
 * Every write the page makes to dev-api, as `[METHOD, route]` with sample values where the page puts
 * a name, a number or an id. The static test below holds each page site to one of these; the
 * allowlist must take each, and dev-api must serve each.
 */
const PAGE_DEV_API_WRITES = [
  ['POST', '/conversations'], ['POST', '/conversations/refresh'], ['PATCH', '/conversations/p-lte-c4-1'], ['DELETE', '/conversations/agent-3'],
  ['POST', '/conversations/agent_lte-c4-2/start'], ['POST', '/conversations/agent-3/type'], ['POST', '/conversations/agent-3/keys'], ['POST', '/conversations/agent-3/thinking'],
  ['POST', '/conversations/agent-3/image'], ['POST', '/conversations/agent-3/fork'], ['POST', '/conversations/agent-3/queue'], ['POST', '/conversations/agent-3/context'],
  ['POST', '/workspaces'], ['PUT', '/workspaces/lte-c4/stage'], ['DELETE', '/workspaces/lte-c4'], ['PUT', '/workspaces/lte-c4/role'], ['POST', '/workspaces/lte-c4/setup/retry'],
  ['POST', '/workspaces/lte-c4/prepare'], ['POST', '/workspaces/lte-c4/running'], ['POST', '/workspaces/lte-c4/rancher-token'], ['POST', '/workspaces/lte-c4/status/refresh'],
  // Since step 11: a tab's claim on a token's mint, and a workspace page saying it is shown.
  ['POST', '/workspaces/lte-c4/rancher-token/claim'], ['POST', '/workspaces/issue-c4/presence'],
  // Since step 14 a review's routes name its repository (`/my-work/pr/<owner>/<name>/<n>/...`), and its submit is one write.
  ['POST', '/my-work/pr/rancher/dashboard/19838/comments'], ['PUT', '/my-work/pr/rancher/dashboard/19838/comments/4'],
  ['DELETE', '/my-work/pr/harvester/harvester-ui-extension/19838/comments/4'], ['POST', '/my-work/pr/rancher/dashboard/19838/review-run'],
  ['POST', '/my-work/pr/rancher/dashboard/19838/upload'], ['PUT', '/my-work/pr/rancher/dashboard/19838/reply-drafts/9'],
  ['DELETE', '/my-work/pr/rancher/dashboard/19838/reply-drafts/9'], ['POST', '/my-work/pr/rancher/dashboard/19838/review/submit'], ['POST', '/my-work/queue/refresh'],
  ['PUT', '/my-work/dependabot/reviews/1201'], ['DELETE', '/my-work/dependabot/reviews/1201'], ['POST', '/my-work/jira/SURE-1234/apply'], ['POST', '/my-work/jira/SURE-1234/attach'],
  ['PUT', '/my-work/jira/SURE-1234/recommendation'], ['POST', '/my-work/jira/SURE-1234/recommendation/dismiss'], ['POST', '/my-work/jira/SURE-1234/run/triage'],
  ['POST', '/github/write'], ['POST', '/github/refresh'],
  ['POST', '/automations/events/poll'], ['PUT', '/automations/mutes'], ['PUT', '/automations/team'], ['POST', '/automations/runs/rabcdefghij12/stop'],
  ['POST', '/automations/review-mine/run'], ['DELETE', '/automations/review-mine/runs'], ['PUT', '/automations/review-mine'], ['DELETE', '/automations/review-mine'],
  ['POST', '/tools/lte-c4/dev-server'], ['POST', '/tools/lte-c4/dev-server/renew'], ['DELETE', '/tools/lte-c4/dev-server'],
  ['POST', '/vpn/login'], ['POST', '/vpn/logout'], ['POST', '/vpn/dismiss'], ['PUT', '/rancher-master'], ['DELETE', '/rancher-master'],
  ['PUT', '/focus'], ['PUT', '/skills/my-pr-review'], ['POST', '/skills/my-pr-review/reset'], ['PUT', '/prompts/review'], ['DELETE', '/prompts/review'],
  // Since step 13 a person's preferences by key, in place of C4a's whole-field PUT.
  ['PATCH', '/prefs/github-user---55104481'],
  ['POST', '/strata/notes'], ['PUT', '/strata/notes/n_1'], ['DELETE', '/strata/notes/n_1'], ['POST', '/strata/notes/n_1/restore'], ['POST', '/strata/notes/n_1/labels'],
  ['DELETE', '/strata/notes/n_1/labels/l_1'], ['POST', '/strata/notes/n_1/line-labels'], ['POST', '/strata/notes/n_1/images'], ['POST', '/strata/labels'],
  ['PUT', '/strata/labels/l_1'], ['DELETE', '/strata/labels/l_1'], ['DELETE', '/strata/line-labels/ll_1'], ['DELETE', '/strata/images/i_1'], ['POST', '/strata/backup'],
];

/** dev-api's routes, as server.mjs declares them: the table, and the imperative routes before it (as tests/openapi.test.mjs reads them). */
function devApiRoutes() {
  const server = read('dev-api/server.mjs');
  const table = [...server.matchAll(/\['(GET|POST|PUT|PATCH|DELETE)', \/\^([^/]*(?:\\\/[^/]*)*)\/[a-z]*,/g)]
    .map((m) => ({ method: m[1], pattern: new RegExp(`^${ m[2].replace(/\\\//g, '/') }`) }));
  // The one imperative write route the page uses: a conversation's image, which is bytes rather than JSON.
  const image = /const conversationImageTo = \/\^(.*?)\/\.exec\(url\.pathname\);\n\n\s+if \(conversationImageTo && req\.method === 'POST'\)/.exec(server);

  assert.ok(image, 'the image route is where it was');

  return [...table, { method: 'POST', pattern: new RegExp(`^${ image[1].replace(/\\\//g, '/') }`) }];
}

// ── Discovery ───────────────────────────────────────────────────────────────────────────────────

test('discovery: devapis is a parent with its kind and no verbs, devapis/proxy is listed as the apiserver lists services/proxy, writes only', async() => {
  const byName = Object.fromEntries(uiAggResourceList().resources.map((r) => [r.name, r]));

  assert.deepEqual(byName.devapis, {
    name: 'devapis', singularName: 'devapi', namespaced: true, kind: 'DevAPI', verbs: [],
  });
  assert.deepEqual(byName['devapis/proxy'], {
    name: 'devapis/proxy', singularName: '', namespaced: true, kind: 'DevAPIProxyOptions', verbs: ['create', 'delete', 'patch', 'update'],
  });
  // Nothing a sweeping controller could list, watch or delete as a collection.
  for (const r of uiAggResourceList().resources) {
    assert.ok(!r.verbs.includes('watch') && !r.verbs.includes('deletecollection'), r.name);
    assert.ok(!r.name.includes('/') || !r.verbs.includes('list'), r.name);
  }
  // Over the wire, as the APIService's availability check reads it, with a dev-api that must not be asked.
  const devApi = { get: async() => assert.fail('discovery asked dev-api'), write: async() => assert.fail('discovery wrote to dev-api'), report: () => ({}) };
  const kube = fakeKube();
  const agg = uiAggregator({
    kube: kube.kube, log: () => {}, port: 0, host: '127.0.0.1', devApi,
  });

  await agg.tick();
  const state = agg.status();

  try {
    const ca = Buffer.from(state.caBundle, 'base64').toString('utf8');
    const availability = await ask(state.port, ca, { at: BASE, method: 'GET', headers: { 'X-Remote-User': 'system:kube-aggregator', 'X-Remote-Group': 'system:masters' } });

    assert.equal(availability.status, 200);
    assert.deepEqual(availability.body, uiAggResourceList());
    // A read through the proxy is not a write: 405, and dev-api is not asked.
    const get = await ask(state.port, ca, { at: `${ DEVAPIS }/workspaces/proxy/status`, method: 'GET' });

    assert.equal(get.status, 405);
    const ready = await new Promise((resolve) => https.get({
      host: '127.0.0.1', port: state.port, path: '/readyz', ca, servername: SVC_NAME, agent: false,
    }, (res) => resolve(res.statusCode)));

    assert.equal(ready, 200, 'readiness asks nothing of dev-api');
  } finally {
    await agg.stop();
  }
});

// ── The allowlist and the path ──────────────────────────────────────────────────────────────────

test('the allowlist: every write the page makes to dev-api is in it, every entry is a route dev-api serves, and nothing else passes', () => {
  for (const [method, route] of PAGE_DEV_API_WRITES) {
    assert.ok(uiAggDevApiAllowed(method, route), `${ method } ${ route } is forwarded`);
  }
  // Each entry is one the page uses, so nothing is listed that the page does not write.
  for (const entry of UI_AGG_DEV_API_WRITES) {
    assert.ok(PAGE_DEV_API_WRITES.some(([method, route]) => entry.methods.includes(method) && entry.pattern.test(route)), `${ entry.methods } ${ entry.pattern } is a write the page makes`);
  }
  // And dev-api serves each, for that method: a review's keyed path by the number-only route its handler
  // serves it with (step 14, reviewDocKeyed).
  const routes = devApiRoutes();

  for (const [method, route] of PAGE_DEV_API_WRITES) {
    const served = reviewDocKeyed(route)?.path || route;

    assert.ok(routes.some((r) => r.method === method && r.pattern.test(served)), `dev-api serves ${ method } ${ route }`);
  }
  // What is not the page's to write through here: reads, the agents' own routes, dev-api's system
  // routes, routes the page does not use, and paths that only look like one.
  for (const [method, route] of [
    ['GET', '/registrar'], ['GET', '/conversations'], ['POST', '/registrar'], ['POST', '/system/calls'], ['POST', '/conversations/ring'],
    ['DELETE', '/conversations/agent-3/queue'], ['POST', '/conversations/agent-3/start/again'], ['POST', '/conversations/../system/calls'],
    ['POST', '/workspaces/lte-c4/address-feedback'], ['PATCH', '/workspaces/lte-c4/role'], ['POST', '/workspaces/stages'], ['GET', '/workspaces/stages'],
    // Since step 9 the page holds one workspace's stage; the store's merge is an older page's, by the service proxy.
    ['PUT', '/workspaces/stages'], ['POST', '/workspaces/lte-c4/stage'], ['PUT', '/workspaces/lte-c4/stages'],
    ['POST', '/jira/rest/api/2/issue/SURE-1/transitions'], ['POST', '/agents/review-mine/trigger'], ['POST', '/vpn/request'], ['PUT', '/focus/cards/x'],
    // Since step 13 an older tab's whole-field PUT of the preferences goes by the service proxy.
    ['PUT', '/prefs/github-user---55104481'], ['PATCH', '/prefs/'], ['PATCH', '/prefs/Me'],
    ['PUT', '/prefs/'], ['PUT', '/prefs/Me'], ['POST', '/strata/notes/n_1/labels/l_1/x'], ['DELETE', '/my-work/jira/changes'], ['POST', '/my-work/pr/1/review'],
    // Starting a review is a script's, keyed or not; a submit has its own path.
    ['POST', '/my-work/pr/rancher/dashboard/1/review'], ['POST', '/my-work/pr/rancher/dashboard/1/submit'],
  ]) {
    assert.ok(!uiAggDevApiAllowed(method, route), `${ method } ${ route } is not forwarded`);
  }
});

test('the path: devapis/<area>/proxy/<rest> in dev-system is dev-api\'s /<area>/<rest>; another namespace, a read, a route not listed or no client is answered before dev-api is asked', async() => {
  assert.deepEqual(uiAggDevApiTarget(`${ DEVAPIS }/workspaces/proxy/lte-c4/running`), { namespace: NS, path: '/workspaces/lte-c4/running' });
  assert.deepEqual(uiAggDevApiTarget(`${ DEVAPIS }/rancher-master/proxy`), { namespace: NS, path: '/rancher-master' });
  assert.deepEqual(uiAggDevApiTarget(`${ BASE }/namespaces/dev-x/devapis/conversations/proxy`), { namespace: 'dev-x', path: '/conversations' });
  for (const at of [`${ DEVAPIS }/proxy`, `${ BASE }/devapis/workspaces/proxy/x`, `${ DEVAPIS }/Work/proxy/x`, `/apis/other.group/${ UI_AGG_VERSION }/namespaces/${ NS }/devapis/x/proxy`, `${ DEVAPIS }/workspaces/scale`]) {
    assert.equal(uiAggDevApiTarget(at), null, at);
  }
  const never = { write: async() => assert.fail('dev-api was asked') };
  const answer = (method, at, devApi = never) => uiAggDevApiWrite({
    method, target: uiAggDevApiTarget(at), identity: vouched(), devApi,
  });

  assert.equal((await answer('POST', `${ BASE }/namespaces/dev-x/devapis/workspaces/proxy/lte-c4/running`)).status, 404);
  assert.equal((await answer('GET', `${ DEVAPIS }/workspaces/proxy/lte-c4/running`)).status, 405);
  const unlisted = await answer('POST', `${ DEVAPIS }/system/proxy/calls`);

  assert.equal(unlisted.status, 404);
  assert.match(unlisted.body.message, /POST \/system\/calls is not a write ui-aggregator-api forwards to dev-api/);
  assert.equal((await answer('POST', `${ DEVAPIS }/workspaces/proxy/lte-c4/running`, null)).status, 503);
});

// ── End to end ──────────────────────────────────────────────────────────────────────────────────

test('end to end: a write reaches dev-api as the front proxy\'s person, with its body, query and content type as sent, and nothing the request says about who', async() => {
  const devApi = await fakeDevApi();
  const { agg, port, ca, lines } = await serving({ devApiUrl: devApi.url });

  try {
    const forged = Buffer.from(JSON.stringify({ username: 'someone-else', groups: ['system:masters'], extra: {} })).toString('base64url');
    const answer = await ask(port, ca, {
      at:      `${ DEVAPIS }/workspaces/proxy/lte-c4/running?wait=1`,
      headers: {
        ...person, 'x-dev-caller': forged, authorization: 'Bearer forged', 'Impersonate-User': 'someone-else',
      },
      body: { running: false, by: 'someone-else' },
    });

    assert.equal(answer.status, 200);
    assert.deepEqual(answer.body, { ok: true, route: 'POST /workspaces/lte-c4/running?wait=1' }, 'dev-api\'s answer, as it gave it');
    assert.equal(devApi.seen.length, 1);
    const [got] = devApi.seen;

    assert.equal(got.method, 'POST');
    assert.equal(got.url, '/workspaces/lte-c4/running?wait=1');
    assert.deepEqual(JSON.parse(got.body.toString('utf8')), { running: false, by: 'someone-else' }, 'the body as sent: dev-api decides what in it counts');
    assert.equal(got.headers['content-type'], 'application/json');
    assert.deepEqual(decodeCaller(got.headers['x-dev-caller']), personAsSent, 'the front proxy\'s person, not the forged header');
    assert.equal(got.headers.authorization, 'Bearer token:system:serviceaccount:dev-system:ui-aggregator-api:dev-api:1');
    assert.ok(!Object.keys(got.headers).some((name) => name.startsWith('impersonate-')));
    assert.equal(got.verdict.caller.username, 'user-r4mdd');
    assert.equal(got.verdict.caller.via, 'ui-aggregator-api');
    // Logged with who; counted without.
    assert.ok(lines.some((line) => /^for user-r4mdd: POST \/workspaces\/lte-c4\/running answered 200 in \d+ ms$/.test(line)), lines.join('\n'));
    const state = agg.status();

    assert.equal(state.forwarded.writes, 1);
    assert.deepEqual(state.forwarded.byStatus, { 200: 1 });
    assert.equal(state.forwarded.lastWrite.what, 'POST /workspaces/lte-c4/running');
    assert.ok(!JSON.stringify(state).includes('user-r4mdd'), '/status names no one');

    // A conversation's image: bytes, with their type and query, untouched.
    const bytes = Buffer.from([...Array(256).keys()]);
    const image = await ask(port, ca, {
      at: `${ DEVAPIS }/conversations/proxy/agent-3/image?name=shot.png`, body: bytes, type: 'application/octet-stream',
    });

    assert.equal(image.status, 200);
    assert.deepEqual(devApi.seen[1].body, bytes);
    assert.equal(devApi.seen[1].headers['content-type'], 'application/octet-stream');
    assert.equal(devApi.seen[1].url, '/conversations/agent-3/image?name=shot.png');
    // A delete with its query; the token minted once for all three.
    assert.equal((await ask(port, ca, { at: `${ DEVAPIS }/workspaces/proxy/lte-c4?tree=1`, method: 'DELETE' })).status, 200);
    assert.equal(devApi.seen[2].method, 'DELETE');
    assert.equal(devApi.seen[2].url, '/workspaces/lte-c4?tree=1');
  } finally {
    await agg.stop();
    await devApi.close();
  }
});

test('no write without the front proxy: no certificate, a forged one or no user is a 401 and dev-api is never asked; nor does the client send for an identity it did not vouch for', async() => {
  const devApi = await fakeDevApi();
  const { agg, port, ca, kube } = await serving({ devApiUrl: devApi.url });
  const at = `${ DEVAPIS }/workspaces/proxy/lte-c4/running`;

  try {
    assert.equal((await ask(port, ca, { at, client: null, body: { running: false } })).status, 401);
    assert.equal((await ask(port, ca, { at, client: forgedProxy, body: { running: false } })).status, 401);
    assert.equal((await ask(port, ca, { at, headers: { 'X-Remote-Group': 'system:authenticated' }, body: { running: false } })).status, 401);
    assert.equal(devApi.seen.length, 0);
    assert.equal(agg.status().forwarded.writes, 0);
    // A copy of a vouched identity is not one: refused before a token is minted or anything sent.
    const client = uiAggDevApiClient({ kube: kube.kube, url: devApi.url });
    const copy = JSON.parse(JSON.stringify(vouched()));
    const refused = await client.write(copy, { method: 'POST', path: '/workspaces/lte-c4/running', from: Readable.from([]) });

    assert.equal(refused.status, 403);
    assert.equal(devApi.seen.length, 0);
    assert.equal(kube.minted.length, 0);
  } finally {
    await agg.stop();
    await devApi.close();
  }
});

test('what comes back: dev-api\'s own failures marked as its own; never reached, refused by its gate or without a token is a 503; reached and silent a 504; too long a 413', async() => {
  const said = {
    '/workspaces/lte-c4/running': [404, { error: 'No such path.' }],
    '/conversations/agent-3/queue': [503, { error: 'agents-api is not answering' }],
    '/workspaces/lte-c4/role': [409, { error: 'lte-c4 is being deleted.' }],
    '/strata/backup': [500, 'not json'],
  };
  const devApi = await fakeDevApi({
    answer: (req, res) => {
      const [status, body] = said[req.url];

      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    },
  });
  const { agg, port, ca } = await serving({ devApiUrl: devApi.url });

  try {
    for (const [route, [status, body]] of Object.entries(said)) {
      const [, area, ...rest] = route.split('/');
      const answer = await ask(port, ca, { at: `${ DEVAPIS }/${ area }/proxy/${ rest.join('/') }`, method: route.endsWith('role') ? 'PUT' : 'POST', body: {} });

      assert.equal(answer.status, status, route);
      assert.equal(answer.body[UI_AGG_ANSWERED_BY], 'dev-api', `${ route }: marked as dev-api's own answer`);
      assert.equal(answer.body.error, typeof body === 'string' ? body : body.error, `${ route }: with dev-api's own words`);
      assert.equal(uiAggDevApiAbsent({ status: answer.status, [UI_AGG_ANSWERED_BY]: answer.body[UI_AGG_ANSWERED_BY] }), false, `${ route }: the page shows it`);
    }
  } finally {
    await agg.stop();
    await devApi.close();
  }

  // dev-api not there at all: never reached, so a 503 the page may send again by the service proxy.
  const gone = await fakeDevApi();

  await gone.close();
  const down = await serving({ devApiUrl: gone.url });

  try {
    const answer = await ask(down.port, down.ca, { at: `${ DEVAPIS }/workspaces/proxy/lte-c4/running`, body: {} });

    assert.equal(answer.status, 503);
    assert.equal(answer.body.kind, 'Status');
    assert.equal(answer.body[UI_AGG_ANSWERED_BY], undefined);
    assert.match(answer.body.message, /dev-api could not be reached for POST \/workspaces\/lte-c4\/running \(ECONNREFUSED\), so nothing was sent/);
    assert.equal(uiAggDevApiAbsent({ status: 503 }), true);
  } finally {
    await down.agg.stop();
  }

  // dev-api's gate not taking the caller: no handler ran, so a 503; and a 401 drops the token.
  const refusing = await fakeDevApi({ gate: callerIdentityGate({ review: reviewFake({ refuse: true }), hash: (t) => `h:${ t }` }) });
  const kube = fakeKube();
  const client = uiAggDevApiClient({ kube: kube.kube, url: refusing.url });

  try {
    const first = await client.write(vouched(), { method: 'POST', path: '/workspaces/lte-c4/running', from: Readable.from([Buffer.from('{}')]) });

    assert.equal(first.status, 503);
    assert.match(first.body.message, /dev-api would not take the caller from ui-aggregator-api, so it did not run POST \/workspaces\/lte-c4\/running/);
    await client.write(vouched(), { method: 'POST', path: '/workspaces/lte-c4/running', from: Readable.from([Buffer.from('{}')]) });
    assert.equal(kube.minted.length, 2, 'the refused token was not used again');
  } finally {
    await refusing.close();
  }

  // No token to send: nothing sent, a 503.
  const noToken = uiAggDevApiClient({ kube: fakeKube({ mintRefused: true }).kube, url: 'http://127.0.0.1:9' });
  const unminted = await noToken.write(vouched(), { method: 'POST', path: '/vpn/logout', from: Readable.from([]) });

  assert.equal(unminted.status, 503);
  assert.match(unminted.body.message, /could not mint a token for dev-api.*so POST \/vpn\/logout was not sent/);

  // Reached and silent: the write may have been made, so a 504 the page shows and does not send again.
  const silent = await fakeDevApi({ answer: () => {} });
  const quiet = uiAggDevApiClient({ kube: fakeKube().kube, url: silent.url });

  try {
    const answer = await quiet.write(vouched(), {
      method: 'POST', path: '/workspaces/lte-c4/prepare', from: Readable.from([Buffer.from('{}')]), waitMs: 200,
    });

    assert.equal(answer.status, 504);
    assert.match(answer.body.message, /was reached for POST \/workspaces\/lte-c4\/prepare and did not answer .*may or may not have been made/);
    assert.equal(uiAggDevApiAbsent({ status: 504 }), false);
    // Too long: refused, and not made (the connection to dev-api is cut before its body ends).
    const long = await quiet.write(vouched(), {
      method: 'POST', path: '/strata/notes/n_1/images', from: Readable.from([Buffer.alloc(64), Buffer.alloc(64)]), limit: 100,
    });

    assert.equal(long.status, 413);
  } finally {
    await silent.close();
  }
});

// ── dev-api records the caller ──────────────────────────────────────────────────────────────────

test('dev-api records the caller where each write is recorded, and never a `by` the request carries', async() => {
  assert.equal(callerWriteName({ devCaller: { username: 'user-r4mdd', via: 'ui-aggregator-api' } }), 'user-r4mdd');
  assert.equal(callerWriteName({}), '');
  assert.deepEqual(callerWriteStamp({ stage: 'review', by: 'someone-else' }, 'user-r4mdd'), { stage: 'review', by: 'user-r4mdd' });
  assert.deepEqual(callerWriteStamp({ stage: 'review', by: 'someone-else' }, ''), { stage: 'review' }, 'nobody known: no name at all');
  // The stage records' merge (callerWriteStages, PUT /workspaces/stages) went in step 10, a release
  // after step 9's PUT /workspaces/<name>/stage took its place; only the prefs route is left here.
  const failure = (status, message) => Object.assign(new Error(message), { status });

  assert.deepEqual(Object.keys(callerWritesFor({ k8s: null, namespace: NS, failure })), ['prefs']);

  // A person's preferences: made with its labels when missing, merged by field, the writer annotated.
  const maps = configMaps();
  const prefs = callerWritesFor({ k8s: maps.k8s, namespace: NS, failure });
  const at = `/api/v1/namespaces/${ NS }/configmaps/dev-prefs-me`;

  assert.deepEqual(await prefs.prefs('me', { cli: 'agy' }, { devCaller: { username: 'user-r4mdd' } }), { prefs: { cli: 'agy' } });
  assert.deepEqual(maps.objects.get(at).metadata, {
    namespace: NS, name: 'dev-prefs-me', labels: { 'dev.rancher.io/kind': 'prefs', 'dev.rancher.io/owner': 'me' }, annotations: { [CALLER_WRITE_PREFS_BY]: 'user-r4mdd' },
  });
  maps.objects.get(at).metadata.annotations.other = 'kept';
  assert.deepEqual(await prefs.prefs('me', { defaultRancher: 'https://b' }, {}), { prefs: { cli: 'agy', defaultRancher: 'https://b' } });
  assert.deepEqual(maps.objects.get(at).metadata.annotations, { other: 'kept' }, 'a write by nobody known names nobody');
  await assert.rejects(prefs.prefs('me', ['x'], {}), (e) => e.status === 400);
  // Two tabs at once: read, merge and write again on a 409, three times at most.
  const busy = configMaps(2);
  const retried = callerWritesFor({ k8s: busy.k8s, namespace: NS, failure });

  assert.deepEqual(await retried.prefs('me', { cli: '' }, {}), { prefs: { cli: '' } });
  assert.equal(busy.calls.filter((c) => c.startsWith('GET')).length, 3);
  await assert.rejects(callerWritesFor({ k8s: configMaps(3).k8s, namespace: NS, failure }).prefs('me', {}, {}), (e) => e.status === 409);
  assert.deepEqual(callerWritePrefs({ data: { 'prefs.json': 'not json' }, metadata: { name: 'dev-prefs-me' } }, { cli: 'agy' }, { who: '' }).prefs, { cli: 'agy' }, 'a stored text that does not parse is no preferences, as the page read it');

  // End to end: through the aggregator the person is recorded; by dev-api's service proxy, nobody.
  const devApi = await fakeDevApi();
  const { agg, port, ca } = await serving({ devApiUrl: devApi.url });

  try {
    // Since step 9 a stage is held through PUT /workspaces/<name>/stage; the store's merge is no
    // longer forwarded (an older page's goes by the service proxy, below).
    const held = await ask(port, ca, { at: `${ DEVAPIS }/workspaces/proxy/lte-c4/stage`, method: 'PUT', body: { stage: 'review', by: 'someone-else' } });

    assert.equal(held.status, 200);
    assert.equal(devApi.stages['lte-c4'].by, 'user-r4mdd');
    assert.equal(devApi.stages['lte-c4'].manual, true);
    const merged = await ask(port, ca, { at: `${ DEVAPIS }/workspaces/proxy/stages`, method: 'PUT', body: { records: { 'lte-c4': { stage: 'code' } } } });

    assert.equal(merged.status, 404);
    assert.equal(devApi.stages['lte-c4'].stage, 'review', 'not forwarded, not written');
    // Since step 13 the page's preferences go by key; C4a's whole-field PUT is not forwarded (an older
    // tab's goes by the service proxy, below).
    const put = await ask(port, ca, { at: `${ DEVAPIS }/prefs/proxy/me`, method: 'PUT', body: { cli: 'agy' } });

    assert.equal(put.status, 404);
    assert.equal(devApi.maps.objects.get(at), undefined, 'not forwarded, not written');
    const saved = await ask(port, ca, { at: `${ DEVAPIS }/prefs/proxy/me`, method: 'PATCH', body: { ops: [{ op: 'set', path: 'cli', value: 'agy' }] } });

    assert.deepEqual(saved.body, { prefs: { cli: 'agy' }, tries: 1 });
    assert.equal(devApi.maps.objects.get(at).metadata.annotations[CALLER_WRITE_PREFS_BY], 'user-r4mdd');
    const direct = await fetch(`${ devApi.url }/prefs/me`, { method: 'PUT', body: JSON.stringify({ cli: 'claude' }) });

    assert.equal(direct.status, 200);
    assert.equal(devApi.maps.objects.get(at).metadata.annotations[CALLER_WRITE_PREFS_BY], undefined, 'a write that claims nobody records nobody');
  } finally {
    await agg.stop();
    await devApi.close();
  }
});

test('dev-api\'s wiring: the gate\'s refusal marked, every believed write logged, `by` on the setup, the review run and a submitted comment, the two routes and their spec', () => {
  const server = read('dev-api/server.mjs');
  const handler = server.slice(server.indexOf('const server = http.createServer(async(req, res) => {'), server.indexOf("server.on('upgrade',"));

  assert.match(handler, /return send\(res, vouched\.status, \{ error: vouched\.reason, callerRefused: true \}\);/);
  assert.match(handler, /req\.devCaller = vouched\.caller;\s+inboundCalls\.count\([^\n]+\n\s+\/\/[^\n]+\n\s+if \(vouched\.caller && req\.method !== 'GET'\) \{\s+console\.log\(`\[dev-api\] \$\{ vouched\.caller\.username \} via \$\{ vouched\.caller\.via \}: \$\{ req\.method \} \$\{ url\.pathname \}`\);/);
  assert.equal(UI_AGG_CALLER_REFUSED, 'callerRefused', 'the aggregator reads the field dev-api writes');
  // The workspace's setup: who asked for it last, and served with the setup (GET /workspaces/<n>/setup and its push).
  assert.equal(setupSummary({ name: 'lte-c4', by: 'user-r4mdd' }).by, 'user-r4mdd');
  assert.ok(!('by' in setupSummary({ name: 'lte-c4' })), 'nobody known: no name at all');
  assert.match(fnSlice(server, 'async function workspaceRequest('), /const record = live \? before : newSetup\(asked, \{ name, created, context: identityContext\(identityOf\(instance \|\| \{ name \}\)\) \}\);\n\s+const by = callerWriteName\(req\);\n\n[^\n]+\n\s+if \(by\) \{\n\s+record\.by = by;\n\s+\}/);
  // A comment submitted with a review, and the review's run (written to its repository's document since step 14).
  assert.match(server, /\['PUT', \/\^\\\/my-work\\\/pr\\\/\(\\d\+\)\\\/comments\\\/\(\\d\+\)\$\/, async\(m, url, body, req\) => \{[\s\S]*?const by = body\.submitted_at \? callerWriteName\(req\) : '';\n\n\s+if \(by\) \{\n\s+existing\.submitted_by = by;\n\s+\} else \{\n\s+delete existing\.submitted_by;/);
  assert.match(server, /\['POST', \/\^\\\/my-work\\\/pr\\\/\(\\d\+\)\\\/review-run\$\/, async\(m, url, body, req\) => \{[\s\S]*?\.\.\.\(callerWriteName\(req\) \? \{ by: callerWriteName\(req\) \} : \{\}\),\n\s+\};\n\n\s+await writeReview\(repo, num, 'run\.json', run\);/);
  // The prefs route and the spec that documents it. The stage store's merge beside it stayed a release
  // after step 9 for a page on an older release, and went in step 10.
  assert.match(server, /\['PUT', \/\^\\\/prefs\\\/\(\[a-z0-9\]\[a-z0-9\.-\]\{0,200\}\)\$\/, async\(m, url, body, req\) => callerWrites\.prefs\(m\[1\], body, req\)\],/);
  assert.doesNotMatch(server, /\/\^\\\/workspaces\\\/stages\$\/|callerWrites\.stages|'\/workspaces\/stages': \{/);
  // Step 13's writer by key follows it (tests/refactor-step13.test.mjs).
  assert.match(server, /const callerWrites = callerWritesFor\(\{ k8s, namespace: NAMESPACE, failure \}\);\n(\/\*[\s\S]*?\*\/\nconst prefsWrites = prefsWritesFor\(\{\n[^\n]+\n\}\);\n)?\nconst routes = \[/);
  assert.match(fnSlice(server, 'async function writeDerivedStages('), /wsStatus\.stored = written\.merged;[\s\S]*return written\.merged;/);
  assert.match(server, /'\/prefs\/\{owner\}': \{\n\s+put: \{\n\s+operationId: 'writePrefs',/);
  // Shipped: the module inlined, and the aggregator's code still none of dev-api's.
  const shipped = devApiSource();

  assert.ok(!shipped.includes('function callerWriteStages('));
  for (const name of ['function callerWritesFor(', 'function callerWritePrefs(', "const CALLER_WRITE_PREFS_BY = 'dev.rancher.io/written-by';"]) {
    assert.ok(shipped.includes(name), name);
  }
  assert.ok(!shipped.includes('uiAgg'));
  assert.doesNotMatch(read('dev-api/caller-writes.mjs'), /^import /m);
});

// ── The page ────────────────────────────────────────────────────────────────────────────────────

test('the page\'s URL: a write on dev-api\'s service proxy is the same route on the aggregator\'s devapis/proxy, query and all; nothing else is', () => {
  assert.deepEqual(uiAggDevApiUrl(`${ SERVICE_PROXY }/workspaces/lte-c4/prepare?force=1`), {
    url: `/k8s/clusters/local${ DEVAPIS }/workspaces/proxy/lte-c4/prepare?force=1`, route: '/workspaces/lte-c4/prepare',
  });
  assert.deepEqual(uiAggDevApiUrl(`${ SERVICE_PROXY }/conversations`), { url: `/k8s/clusters/local${ DEVAPIS }/conversations/proxy`, route: '/conversations' });
  assert.deepEqual(uiAggDevApiUrl(`${ SERVICE_PROXY }/strata/notes?store=test`), { url: `/k8s/clusters/local${ DEVAPIS }/strata/proxy/notes?store=test`, route: '/strata/notes' });
  for (const url of [
    '/k8s/clusters/c-m-abc/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/workspaces',
    '/k8s/clusters/local/v1/configmaps/dev-system/dev-workspace-stages',
    `/k8s/clusters/local${ BASE }/namespaces/dev-lte-c4/workspaces/lte-c4/scale`,
    `${ SERVICE_PROXY }`, `${ SERVICE_PROXY }/`, '/v3/tokens',
  ]) {
    assert.equal(uiAggDevApiUrl(url), null, url);
  }
  // Every page write's route maps to one the aggregator takes, and back.
  for (const [method, route] of PAGE_DEV_API_WRITES) {
    const mapped = uiAggDevApiUrl(`${ SERVICE_PROXY }${ route }`);

    assert.equal(mapped.route, route);
    const target = uiAggDevApiTarget(mapped.url.replace('/k8s/clusters/local', ''));

    assert.deepEqual(target, { namespace: NS, path: route });
    assert.ok(uiAggDevApiAllowed(method, target.path));
  }
});

test('the page writes to dev-api through the aggregator, by the service proxy only when the write never reached dev-api, and notes each', async() => {
  const run = async(failure, fallbackFails = null) => {
    const notes = [];
    const calls = { aggregator: 0, fallback: 0 };
    const outcome = await uiAggDevApiWriteOr({
      method:        'POST',
      route:         '/workspaces/lte-c4/running',
      viaAggregator: async() => {
        calls.aggregator++;
        if (failure) {
          throw Object.assign(new Error(failure.message || `HTTP ${ failure.status }`), { status: failure.status, ...(failure.devApi ? { [UI_AGG_ANSWERED_BY]: 'dev-api' } : {}) });
        }

        return { name: 'lte-c4', running: false };
      },
      viaFallback: async() => {
        calls.fallback++;
        if (fallbackFails) {
          throw Object.assign(new Error(fallbackFails), { status: 503 });
        }

        return { name: 'lte-c4', running: false, via: 'service proxy' };
      },
      note: (n) => notes.push(n),
      now:  () => Date.UTC(2026, 10, 15),
    }).catch((e) => ({ threw: e }));

    return { outcome, notes, calls };
  };
  const ok = await run(null);

  assert.deepEqual(ok.outcome, { name: 'lte-c4', running: false }, 'dev-api\'s answer, to the caller');
  assert.deepEqual(ok.notes, [{
    action: 'POST /workspaces/{name}/running', name: '/workspaces/lte-c4/running', path: 'ui-aggregator-api', status: 200, why: '', at: '2026-11-15T00:00:00.000Z',
  }]);
  // Never reached dev-api: the group not served, an older pod, the APIService unavailable, dev-api unreachable.
  for (const status of [404, 503]) {
    const absent = await run({ status, message: 'the server could not find the requested resource' });

    assert.equal(absent.outcome.via, 'service proxy', `${ status }`);
    assert.equal(absent.calls.fallback, 1);
    assert.equal(absent.notes[0].path, 'dev-api');
    assert.match(absent.notes[0].why, new RegExp(`^ui-aggregator-api answered ${ status }: `));
  }
  // dev-api's own 404 and 503, and every other answer: shown, never sent again by the other road.
  for (const failure of [{ status: 404, devApi: true, message: 'No such path.' }, { status: 503, devApi: true, message: 'agents-api is not answering' }, { status: 403 }, { status: 401 }, { status: 409 }, { status: 502 }, { status: 504 }, { status: undefined }]) {
    const shown = await run(failure);

    assert.equal(shown.outcome.threw?.status, failure.status, JSON.stringify(failure));
    assert.equal(shown.calls.fallback, 0, `${ JSON.stringify(failure) } is not sent again`);
    assert.equal(shown.notes[0].path, 'ui-aggregator-api');
  }
  const both = await run({ status: 503 }, 'no endpoints available for service "dev-api"');

  assert.match(both.outcome.threw.message, /no endpoints available/);
});

/**
 * api.ts's devFetch, run for real (node's type stripping) with a fetch that answers as the cluster
 * would: the aggregator's devapis/proxy, dev-api's service proxy, Steve and Norman.
 */
async function devFetchRig() {
  const api = read('api.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devfetch-'));
  const decl = (name) => new RegExp(`^const ${ name } = [^\\n]+;$`, 'm').exec(api)[0];

  fs.writeFileSync(path.join(dir, 'devfetch.ts'), [
    `import { uiAggDevApiUrl, uiAggDevApiWriteOr } from ${ JSON.stringify(pathToFileURL(path.join(pkg, 'ui-aggregator-write.mjs')).href) };`,
    `import { UI_AGG_ANSWERED_BY } from ${ JSON.stringify(pathToFileURL(path.join(pkg, 'ui-aggregator-api', 'names.mjs')).href) };`,
    'type Json = any;',
    decl('COMING_BACK'), 'const RETRY_PAUSE_MS = [0];', decl('PROXIED_API'),
    'const csrfHeader = () => ({ \'X-Api-Csrf\': \'csrf\' });',
    'const notePageWrite = (write) => globalThis.devFetchRig.notes.push(write);',
    'const fetch = (url, init) => globalThis.devFetchRig.fetch(url, init);',
    fnSlice(api, 'export async function devFetch(') + '\n}\n',
  ].join('\n'));
  const it = { notes: [], calls: [], answer: () => [200, {}] };

  globalThis.devFetchRig = {
    notes: it.notes,
    fetch: async(url, init) => {
      it.calls.push({ url, method: init.method || 'GET', body: init.body, headers: init.headers });
      const [status, body] = it.answer(url, init);

      return {
        ok: status >= 200 && status < 300, status, json: async() => (typeof body === 'string' ? JSON.parse(body) : body),
      };
    },
  };
  const mod = await import(pathToFileURL(path.join(dir, 'devfetch.ts')).href);

  fs.rmSync(dir, { recursive: true, force: true });

  return { it, devFetch: mod.devFetch };
}

test('devFetch sends each of the page\'s writes to dev-api through the aggregator, falls back only when it never reached dev-api, and leaves every other request alone', async() => {
  const { it, devFetch } = await devFetchRig();
  const reset = (answer) => {
    it.calls.length = 0;
    it.notes.length = 0;
    it.answer = answer;
  };

  for (const [method, route] of PAGE_DEV_API_WRITES) {
    const url = `${ SERVICE_PROXY }${ route }?x=1`;
    const aggregated = uiAggDevApiUrl(url).url;
    const body = method === 'DELETE' ? undefined : JSON.stringify({ sample: route });

    // Through the aggregator: one request, the same method, body and CSRF header, dev-api's answer back.
    reset(() => [200, { done: route }]);
    assert.deepEqual(await devFetch(url, { method, ...(body ? { body } : {}) }), { done: route });
    assert.deepEqual(it.calls.map((c) => [c.url, c.method, c.body]), [[aggregated, method, body]], route);
    assert.equal(it.calls[0].headers['X-Api-Csrf'], 'csrf');
    assert.deepEqual(it.notes.map((n) => [n.name, n.path]), [[route, 'ui-aggregator-api']]);
    // The APIService not available (kube-aggregator answers text): the service proxy, as before C4a.
    reset((u) => (u === aggregated ? [503, '{}'] : [200, { via: 'service proxy' }]));
    assert.deepEqual(await devFetch(url, { method, ...(body ? { body } : {}) }), { via: 'service proxy' });
    assert.deepEqual(it.calls.map((c) => c.url), [aggregated, url]);
    assert.deepEqual(it.notes.map((n) => n.path), ['dev-api']);
  }
  // dev-api's own 404 through the aggregator: thrown with the mark, and not sent again.
  reset(() => [404, { error: 'No such path.', [UI_AGG_ANSWERED_BY]: 'dev-api' }]);
  await assert.rejects(devFetch(`${ SERVICE_PROXY }/workspaces/lte-c4/running`, { method: 'POST', body: '{}' }), (e) => e.status === 404 && e[UI_AGG_ANSWERED_BY] === 'dev-api' && e.message === 'No such path.');
  assert.equal(it.calls.length, 1);
  // The person's 403: shown, not routed around through dev-api's own account.
  reset(() => [403, { kind: 'Status', message: 'devapis.ui.dev-extension.ourhome.dev "workspaces" is forbidden' }]);
  await assert.rejects(devFetch(`${ SERVICE_PROXY }/workspaces/lte-c4/running`, { method: 'POST', body: '{}' }), (e) => e.status === 403 && /forbidden/.test(e.message));
  assert.equal(it.calls.length, 1);
  // Not forwarded: a read of dev-api, a write to Steve or Norman, the aggregator's own scale, another cluster's dev-api.
  for (const [url, method] of [
    [`${ SERVICE_PROXY }/registrar`, 'GET'], ['/k8s/clusters/local/v1/configmaps', 'POST'], ['/v3/tokens', 'POST'],
    [`/k8s/clusters/local${ BASE }/namespaces/dev-lte-c4/workspaces/lte-c4/scale`, 'PATCH'], ['/k8s/clusters/c-m-abc/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/workspaces', 'POST'],
  ]) {
    reset(() => [200, {}]);
    await devFetch(url, { method });
    assert.deepEqual(it.calls.map((c) => c.url), [url], url);
    assert.equal(it.notes.length, 0);
  }
  delete globalThis.devFetchRig;
});

// stages.ts, which C4a sent to dev-api's PUT /workspaces/stages with Steve as its fallback, went in
// step 9: the page's one stage write is PUT /workspaces/<name>/stage, through devFetch like every
// write here (refactor-step9.test.mjs runs it).

test('the page\'s wiring: devFetch forwards, the error says whose a failure was, prefs and stages go to dev-api first, and window.__devCalls.writes() says which road', () => {
  const api = read('api.ts');
  const devFetch = fnSlice(api, 'export async function devFetch(');

  assert.match(devFetch, /const forward = write && !direct \? uiAggDevApiUrl\(path\) : null;\n\n\s+if \(forward\) \{\n\s+return uiAggDevApiWriteOr\(\{\n\s+method: {8}String\(rest\.method\)\.toUpperCase\(\),\n\s+route: {9}forward\.route,\n\s+viaAggregator: \(\) => devFetch\(forward\.url, \{ \.\.\.init, direct: true \}\),\n\s+viaFallback: {3}\(\) => devFetch\(path, \{ \.\.\.init, direct: true \}\),\n\s+note: {10}notePageWrite,/);
  assert.match(devFetch, /\{ status: resp\.status, \.\.\.\(data\?\.\[UI_AGG_ANSWERED_BY\] \? \{ \[UI_AGG_ANSWERED_BY\]: data\[UI_AGG_ANSWERED_BY\] \} : \{\}\) \}\);/);
  // Since step 13 the preferences are one PATCH by key through devFetch, and nothing writes them through
  // Steve: a whole field merged from a tab's copy is the lost update step 13 removed.
  const prefs = fnSlice(read('prefs.ts'), 'export async function patchPrefs(');

  assert.match(read('prefs.ts'), /const DEV_API_PREFS = `\$\{ BASE \}\/api\/v1\/namespaces\/\$\{ DEV_SYSTEM_NAMESPACE \}\/services\/http:dev-api:8080\/proxy\/prefs\/`;/);
  assert.match(prefs, /await devFetch\(`\$\{ DEV_API_PREFS \}\$\{ owner \}`, \{ method: 'PATCH', body: JSON\.stringify\(\{ ops \}\) \}\);/);
  assert.doesNotMatch(read('prefs.ts'), /method: '(PUT|POST)'|notePageWrite/);
  // Since step 9 a stage is held through dev-api's PUT /workspaces/<name>/stage, with no Steve fallback.
  assert.match(fnSlice(read('workspace-status.ts'), 'async function writeStage('), /await devApi\(`\/workspaces\/\$\{ name \}\/stage`, \{ method: 'PUT', body: JSON\.stringify\(\{ stage \}\) \}\);/);
  const calls = read('page-calls.ts');

  assert.match(calls, /path: 'ui-aggregator-api' \| 'dev-api' \| 'steve';/);
  assert.match(calls, /const WRITES_KEPT = 50;/);
  assert.match(calls, /writes: \(\) => writes\.slice\(\)/);
  // No page code writes to dev-api's service proxy with its own fetch: devFetch is the one road there.
  const files = pageFiles();

  for (const file of files) {
    const text = read(file);

    assert.doesNotMatch(text.replace(fnSlice(api, 'export async function devFetch('), ''), /\bfetch\([^)]*dev-api:8080[^)]*\{[^}]*method:\s*'(POST|PUT|PATCH|DELETE)'/, file);
  }
});

// ── Every write site in the page ────────────────────────────────────────────────────────────────

/**
 * The page's own code: what the browser runs. Not the services (dev-api, ext-api, ui-aggregator-api,
 * the seeds, certs/control.mjs, which runs in the cluster's certificate pod), not the files that run in
 * a pod (vpn-pod.mjs, workspace-credential.mjs, automation-scripts.mjs), and not the call counter.
 */
function pageFiles() {
  const skipDirs = new Set(['node_modules', 'dev-api', 'ext-api', 'ui-aggregator-api', 'seed', 'agent-seed', 'tests', 'builder', 'certs', 'assets', 'l10n', 'design', 'cards']);
  const skipFiles = new Set(['vpn-pod.mjs', 'workspace-credential.mjs', 'automation-scripts.mjs', 'call-counter.mjs', 'page-calls.ts', 'lte.ts']);
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(pkg, dir), { withFileTypes: true })) {
      const rel = dir ? `${ dir }/${ entry.name }` : entry.name;

      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|mjs|js|vue)$/.test(entry.name) && !/\.generated\.ts$|\.d\.ts$|config\.js$/.test(entry.name) && !skipFiles.has(entry.name)) {
        out.push(rel);
      }
    }
  };

  walk('');

  return out.sort();
}

/** A line that writes: a method in a request, a GitHub or Strata helper's method, or a store model saved or removed. */
const WRITE_SITE = /method:\s*'(POST|PUT|PATCH|DELETE)'|(?<!includes)\(\s*'(POST|PUT|PATCH|DELETE)'\s*,|,\s*'(POST|PUT|PATCH|DELETE)'\s*[,)]|\b(?:instance|bundle|existing|app|created|super)\.(?:save|remove)\(|backupNow: \(\) => devFetch/;
const ENCLOSING = [/^(?:export )?(?:async )?function\*? (\w+)/, /^\s*(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::\s*[^{=]+)?\{\s*$/, /^\s*(\w+):\s*(?:async\s*)?\(/, /^(?:export )?const (\w+) = (?:async\s*)?\(/];
// The roads a C4b write is handed (uiAggKubeWriteOr's options) are arguments, not functions of their
// own: a site in one is its enclosing function's.
const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'viaAggregator', 'viaSteve']);

/** Every write site in the page, by `file:enclosing function`, with how many there are in each. */
function pageWriteSites() {
  const sites = {};

  for (const file of pageFiles()) {
    const lines = read(file).split('\n');

    lines.forEach((line, i) => {
      if (!WRITE_SITE.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line)) {
        return;
      }
      let name = '';

      for (let j = i; j >= 0 && !name; j--) {
        for (const pattern of ENCLOSING) {
          const m = pattern.exec(lines[j]);

          if (m && !NOT_A_NAME.has(m[1])) {
            name = m[1];
            break;
          }
        }
      }
      const key = `${ file }:${ name || '?' }`;

      sites[key] = (sites[key] || 0) + 1;
    });
  }

  return sites;
}

/*
 * Where each of the page's write sites goes. Allowed: `install` (the install step, which stays in the
 * browser by the owner's decision), `aggregator` (a resource of ui-aggregator-api's, made there as the
 * person: C2's scale and C4b's writes), and `dev-api` (a write to dev-api, which devFetch sends through
 * the aggregator's devapis/proxy). Every other site is a named exception, with its reason in EXCEPTIONS.
 * A site in two of these is listed with both. Since C4b nothing is left to move (the plan's "C4b, as
 * built" has the decision for each write C4b planned).
 */
const EXCEPTIONS = {
  'norman':       'Rancher\'s token API, minted with the person\'s session: the partition\'s one exception',
  'fallback':     'the write as the page made it before C4a or C4b, taken only while the aggregator (or dev-api\'s route for it) is not there to ask',
  'reconciler':   'the browser\'s reconcilers of the Installations that provision a cluster (every Rancher), which step 11 left to the browser because only the Apps Plus model writes a provisioning cluster and tears it down; dev-api renders and releases every other',
  'apps-plus':    'an Apps Plus store model\'s save, which is an install and its render together (the model\'s reconcile writes the Fleet Bundle, and for a Rancher the provisioning Cluster) of an App\'s arbitrary manifests or an Installation\'s arbitrary values: no narrow body exists. Since step 11 dev-api renders every Installation that provisions no cluster again on its own events, so such a save\'s render is a person\'s own, which dev-api then finds already made and only stamps',
  'downstream':   'a write on a downstream cluster, which the local aggregator cannot reach',
  'trusted-code': 'a Job with a host mount of the node\'s workspaces, tuned with the build: as an aggregator resource its pod template would join the cluster\'s trust base and every tuning would roll the process, for a write Rancher already makes as the person',
};
const SITES = {
  'agent-defs.ts:deleteAgent':                        ['dev-api'],
  'agent-defs.ts:deleteAgentViaSteve':                ['fallback', 'dev-api'],
  'agent-defs.ts:runAutomation':                      ['dev-api'],
  'agent-defs.ts:saveAgent':                          ['dev-api'],
  'agent-defs.ts:saveAgentViaSteve':                  ['fallback'],
  'agent.ts:carryCredentialOver':                     ['install'],
  'agent.ts:endAgentSession':                         ['dev-api'],
  'agent.ts:forkAgentSession':                        ['dev-api'],
  'agent.ts:queueSessionPrompt':                      ['dev-api'],
  'agent.ts:renameAgentSession':                      ['dev-api'],
  'agent.ts:retireStudioAgent':                       ['install'],
  'agent.ts:stageSessionContext':                     ['dev-api'],
  'api.ts:ensure':                                    ['install'],
  'api.ts:ensureGithubBrowser':                       ['install'],
  'api.ts:ensureRules':                               ['install'],
  'api.ts:ensureSourceConfigMap':                     ['install'],
  'api.ts:ensureVersioned':                           ['install'],
  'api.ts:reconcileApiMounts':                        ['install'],
  'api.ts:rollDeployment':                            ['install'],
  'api.ts:saveSecrets':                               ['aggregator'],
  'api.ts:saveSecretsViaSteve':                       ['fallback'],
  'api.ts:setCloudCredentialPropagate':               ['aggregator'],
  'api.ts:setCloudCredentialPropagateViaSteve':       ['fallback'],
  'apps-plus.ts:ensureAppsPlusCrds':                  ['install'],
  'apps.ts:createWorkspaceInstance':                  ['apps-plus'],
  'apps.ts:deleteInstance':                           ['aggregator', 'fallback'],
  'apps.ts:deleteWorkspaceInstance':                  ['aggregator', 'fallback'],
  'apps.ts:ensureCleanupFinalizer':                   ['fallback'],
  'apps.ts:ensureDefaultApp':                         ['install'],
  'apps.ts:removeInstallation':                       ['aggregator'],
  'apps.ts:stampRendered':                            ['reconciler'],
  'automations.ts:pollNow':                           ['dev-api'],
  'automations.ts:setMutes':                          ['dev-api'],
  'automations.ts:setTeam':                           ['dev-api'],
  'automations.ts:stopRun':                           ['dev-api'],
  'certs.ts:ensureCertController':                    ['install'],
  'certs.ts:ensureOn':                                ['install'],
  'components/BuilderPanel.vue:createApp':            ['apps-plus'],
  'components/BuilderPanel.vue:save':                 ['apps-plus'],
  'conversations.ts:createConversation':              ['dev-api'],
  'conversations.ts:forkConversation':                ['dev-api'],
  'conversations.ts:pressConversationKeys':           ['dev-api'],
  'conversations.ts:refreshConversations':            ['dev-api'],
  'conversations.ts:setConversationThinking':         ['dev-api'],
  'conversations.ts:startConversationPane':           ['dev-api'],
  'conversations.ts:typeIntoConversation':            ['dev-api'],
  'conversations.ts:writeConversationImage':          ['dev-api'],
  'credential.ts:mintToken':                          ['norman'],
  'credential.ts:replaceSecret':                      ['fallback'],
  'credential.ts:revokeOthers':                       ['norman'],
  'credential.ts:writeSecret':                        ['aggregator'],
  'credential.ts:writeSecretViaSteve':                ['fallback'],
  'ensure.ts:replaceIfStale':                         ['install'],
  'focus.ts:saveFocusConfig':                         ['dev-api'],
  'github-store.ts:markReady':                        ['dev-api'],
  'github-store.ts:refreshGithub':                    ['dev-api'],
  'github-store.ts:setBoardStatus':                   ['dev-api'],
  'github-store.ts:writeGithub':                      ['dev-api'],
  'github.ts:assignToMe':                             ['dev-api'],
  'github.ts:describePr':                             ['dev-api'],
  'github.ts:refreshMyWorkQueue':                     ['dev-api'],
  'github.ts:removeReviewers':                        ['dev-api'],
  'github.ts:requestReviewers':                       ['dev-api'],
  'github.ts:rerunFailed':                            ['dev-api'],
  'jira.ts:amendJiraRecommendation':                  ['dev-api'],
  'jira.ts:attachToJira':                             ['dev-api'],
  'jira.ts:dismissJiraRecommendation':                ['dev-api'],
  'jira.ts:jiraApply':                                ['dev-api'],
  'models/appsplus.io.app.js:save':                   ['apps-plus'],
  'models/appsplus.io.appinstance.js:applyClusterDocument': ['reconciler'],
  'models/appsplus.io.appinstance.js:pruneBundles':   ['reconciler'],
  'models/appsplus.io.appinstance.js:save':           ['apps-plus'],
  'models/appsplus.io.appinstance.js:writeBundle':    ['reconciler'],
  'pod.ts:createIfAbsent':                            ['install'],
  'prefs.ts:patchPrefs':                              ['dev-api'],
  'previews.ts:mintShareToken':                       ['norman'],
  'previews.ts:rebuildPreview':                       ['downstream'],
  'previews.ts:retargetPreview':                      ['apps-plus'],
  'rancher-master.ts:controlRancherMaster':           ['downstream'],
  'rancher-master.ts:installRancherMaster':           ['apps-plus', 'dev-api'],
  'rancher-master.ts:removeRancherMaster':            ['dev-api'],
  'ranchers.ts:createRancherInstance':                ['apps-plus'],
  'ranchers.ts:deleteRancherInstance':                ['aggregator', 'fallback'],
  'ranchers.ts:ensureRancherHosts':                   ['reconciler'],
  'ranchers.ts:storeAgentBearer':                     ['aggregator'],
  'ranchers.ts:storeAgentBearerViaSteve':             ['fallback'],
  'reviews.ts:addComment':                            ['dev-api'],
  'reviews.ts:approveAndMerge':                       ['dev-api'],
  'reviews.ts:approvePr':                             ['dev-api'],
  'reviews.ts:approveWithNothing':                    ['dev-api'],
  'reviews.ts:attachToPr':                            ['dev-api'],
  'reviews.ts:closeDependabotReview':                 ['dev-api'],
  'reviews.ts:commentOnPr':                           ['dev-api'],
  'reviews.ts:deleteComment':                         ['dev-api'],
  'reviews.ts:deleteReviewComment':                   ['dev-api'],
  'reviews.ts:discardReplyDraft':                     ['dev-api'],
  'reviews.ts:editReviewComment':                     ['dev-api'],
  'reviews.ts:mergePr':                               ['dev-api'],
  'reviews.ts:refreshDependabotReview':               ['dev-api'],
  'reviews.ts:replyToComment':                        ['dev-api'],
  'reviews.ts:reviewWithBody':                        ['dev-api'],
  'reviews.ts:setReviewRun':                          ['dev-api'],
  'reviews.ts:startDependabotReview':                 ['dev-api'],
  'reviews.ts:startJiraTriage':                       ['dev-api'],
  'reviews.ts:submitReview':                          ['dev-api'],
  'reviews.ts:updateComment':                         ['dev-api'],
  'reviews.ts:updateReplyDraft':                      ['dev-api'],
  'skills.ts:resetPromptTemplate':                    ['dev-api'],
  'skills.ts:resetSkill':                             ['dev-api'],
  'skills.ts:savePromptTemplate':                     ['dev-api'],
  'skills.ts:saveSkill':                              ['dev-api'],
  'strata/api.ts:addLineLabel':                       ['dev-api'],
  'strata/api.ts:addNoteLabel':                       ['dev-api'],
  'strata/api.ts:backupNow':                          ['dev-api'],
  'strata/api.ts:createLabel':                        ['dev-api'],
  'strata/api.ts:createNote':                         ['dev-api'],
  'strata/api.ts:deleteImage':                        ['dev-api'],
  'strata/api.ts:deleteLabel':                        ['dev-api'],
  'strata/api.ts:deleteNote':                         ['dev-api'],
  'strata/api.ts:removeLineLabel':                    ['dev-api'],
  'strata/api.ts:removeNoteLabel':                    ['dev-api'],
  'strata/api.ts:restoreNote':                        ['dev-api'],
  'strata/api.ts:updateLabel':                        ['dev-api'],
  'strata/api.ts:updateNote':                         ['dev-api'],
  'strata/api.ts:uploadImage':                        ['dev-api'],
  'tools.ts:createWorkspaceTool':                     ['dev-api'],
  'tools.ts:removeWorkspaceTool':                     ['dev-api'],
  'tools.ts:renewTool':                               ['dev-api'],
  'tools.ts:startTool':                               ['dev-api'],
  'tools.ts:stopTool':                                ['dev-api'],
  'ui-aggregator.ts:scaleWorkspace':                  ['aggregator'],
  'vpn.ts:vpnDismiss':                                ['dev-api'],
  'vpn.ts:vpnLogin':                                  ['dev-api'],
  'vpn.ts:vpnLogout':                                 ['dev-api'],
  'workspace-service.ts:deleteWorkspaceVia':          ['dev-api'],
  'workspace-service.ts:handRancherToken':            ['norman', 'dev-api'],
  'workspace-service.ts:prepareWorkspaceNow':         ['dev-api'],
  'workspace-service.ts:requestWorkspace':            ['dev-api'],
  'workspace-service.ts:retrySetup':                  ['dev-api'],
  'workspace-service.ts:sayShowing':                  ['dev-api'],
  'workspace-service.ts:setWorkspaceRoleVia':         ['dev-api'],
  'workspace-service.ts:setWorkspaceRunningVia':      ['dev-api'],
  'workspace-status.ts:serverRefresh':                ['dev-api'],
  'workspace-status.ts:writeStage':                   ['dev-api'],
  'workspace-tools.ts:startBuilder':                  ['trusted-code'],
};

/** How a function reaches dev-api: one of the page's dev-api helpers, each of which is devFetch to dev-api's service proxy. */
const DEV_API_ROAD = /\b(?:devApi|api|call|conversationApi|writeGithub|gh|rest)(?:<[^>]*>)?\(|DEV_API|devApiUrl|strataPath|proxy\/prefs\//;

/** How a function reaches ui-aggregator-api's resources made as the person: C2's scale, C4b's writes. */
const AGGREGATOR_ROAD = /workspaceScalePath\(name\)|uiAggKubePath\(|removeInstallation\(/;

/** The function a line is in, as pageWriteSites names it. */
function enclosingName(lines, i) {
  for (let j = i; j >= 0; j--) {
    for (const pattern of ENCLOSING) {
      const m = pattern.exec(lines[j]);

      if (m && !NOT_A_NAME.has(m[1])) {
        return m[1];
      }
    }
  }

  return '';
}

test('every write site in the page is the install step\'s, the aggregator\'s, or dev-api\'s (which devFetch sends through the aggregator), or a named exception with its reason; none is left to move', () => {
  const found = pageWriteSites();
  const unclassified = Object.keys(found).filter((key) => !SITES[key]);
  const stale = Object.keys(SITES).filter((key) => !found[key]);

  assert.deepEqual(unclassified, [], 'a write site the page has and this table does not: say where it goes');
  assert.deepEqual(stale, [], 'a site this table lists that the page no longer has');
  const kinds = new Set(['install', 'aggregator', 'dev-api', ...Object.keys(EXCEPTIONS)]);

  for (const reason of Object.values(EXCEPTIONS)) {
    assert.ok(reason.length > 40, 'each exception says why');
  }
  for (const [key, where] of Object.entries(SITES)) {
    assert.ok(where.every((kind) => kinds.has(kind)), key);
    const [file, name] = key.split(':');
    const text = read(file);
    const at = text.search(new RegExp(`(?:function\\*? |^\\s*(?:async\\s+)?|^\\s*|const )${ name }\\b`, 'm'));
    // To the function's own closing brace, alone on its line: a type in its signature closes with `} &`.
    const body = text.slice(at, text.indexOf('\n}\n', at) + 2);

    if (where.includes('dev-api')) {
      assert.match(body, DEV_API_ROAD, `${ key } reaches dev-api through devFetch`);
    }
    if (where.includes('aggregator')) {
      assert.match(body, AGGREGATOR_ROAD, `${ key } reaches the aggregator`);
    }
    if (where.length === 1 && where[0] === 'dev-api') {
      assert.doesNotMatch(body, /\/v1\/|\/v3\/|\/apis\/|\.save\(|\.remove\(\)/, `${ key } writes nothing but dev-api`);
    }
    if (where.length === 1 && where[0] === 'aggregator') {
      assert.doesNotMatch(body, /\/v1\/|\/v3\/|\.save\(|\.remove\(\)/, `${ key } writes nothing but through the aggregator`);
    }
    // A fallback that is a function of its own is reached only as the fallback: as the road through
    // Steve that uiAggKubeWriteOr or viaDevApiOrSteve takes, or from another fallback.
    if (where.length === 1 && where[0] === 'fallback' && file !== 'prefs.ts') {
      const lines = text.split('\n');
      const calls = lines.map((line, i) => [line, i]).filter(([line]) => new RegExp(`\\b${ name }\\(`).test(line) && !new RegExp(`function ${ name }\\(`).test(line));

      assert.ok(calls.length, `${ key } is called`);
      for (const [line, i] of calls) {
        const caller = `${ file }:${ enclosingName(lines, i) }`;

        assert.ok(/viaSteve|OrSteve\(|removeInstallation\(/.test(lines.slice(Math.max(0, i - 3), i + 1).join('\n')) || SITES[caller]?.includes('fallback'), `${ key } is called only as a fallback: ${ line.trim() }`);
      }
    }
  }
  // Nothing is left for C4b: what it planned is moved, routed to dev-api, or an exception named above
  // (the plan's "C4b, as built").
  assert.deepEqual(Object.entries(SITES).filter(([, where]) => where.includes('c4b')), []);
  const by = (kind) => Object.entries(SITES).filter(([, where]) => where.includes(kind)).map(([key]) => key);

  assert.deepEqual(by('apps-plus'), [
    'apps.ts:createWorkspaceInstance', 'components/BuilderPanel.vue:createApp', 'components/BuilderPanel.vue:save', 'models/appsplus.io.app.js:save',
    'models/appsplus.io.appinstance.js:save', 'previews.ts:retargetPreview', 'rancher-master.ts:installRancherMaster', 'ranchers.ts:createRancherInstance',
  ]);
  assert.deepEqual(by('downstream'), ['previews.ts:rebuildPreview', 'rancher-master.ts:controlRancherMaster']);
  assert.deepEqual(by('trusted-code'), ['workspace-tools.ts:startBuilder']);
  assert.deepEqual(by('aggregator'), [
    'api.ts:saveSecrets', 'api.ts:setCloudCredentialPropagate', 'apps.ts:deleteInstance', 'apps.ts:deleteWorkspaceInstance', 'apps.ts:removeInstallation',
    'credential.ts:writeSecret', 'ranchers.ts:deleteRancherInstance', 'ranchers.ts:storeAgentBearer', 'ui-aggregator.ts:scaleWorkspace',
  ]);
  // Every route a dev-api site writes is one the aggregator forwards (the samples above stand for them);
  // C4b added an automation's save and removal, step 11 a token's claim and a workspace page's presence,
  // step 14 a review's submit.
  assert.equal(PAGE_DEV_API_WRITES.length, 77);
});

// ── RBAC ────────────────────────────────────────────────────────────────────────────────────────

test('the RBAC: writing through devapis/proxy is aggregated into edit and admin, as services/proxy is, and bound to no one; the process gains no right', () => {
  const objects = uiAggregatorObjects({ namespace: NS });

  assert.deepEqual(objects.writersRole, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRole',
    metadata:   {
      name:   UI_AGG_WRITERS,
      labels: { app: UI_AGG_NAME, 'rbac.authorization.k8s.io/aggregate-to-admin': 'true', 'rbac.authorization.k8s.io/aggregate-to-edit': 'true' },
    },
    rules: [{ apiGroups: [UI_AGG_GROUP], resources: ['devapis/proxy'], verbs: ['create', 'update', 'patch', 'delete'] }],
  });
  assert.equal(UI_AGG_WRITERS, 'ui-aggregator-api-devapis-writers');
  assert.ok(!objects.writersRole.metadata.labels['rbac.authorization.k8s.io/aggregate-to-view'], 'view writes nothing');
  const all = Object.values(objects).filter((o) => o && o.kind);

  assert.ok(!all.some((o) => o.roleRef?.name === UI_AGG_WRITERS), 'bound to no one of its own');
  // The process: impersonation as C2 left it, the Role as C3 left it; nothing new for the writes.
  assert.deepEqual(objects.clusterRole.rules.map((r) => r.verbs), [['get', 'patch'], ['impersonate'], ['impersonate']]);
  assert.equal(objects.role.rules.length, 3);
  // Installed with the other roles, kept current as they are, before the Deployment.
  const install = fnSlice(read('api.ts'), 'export async function ensureUiAggregatorApi(');

  assert.match(install, /await ensureVersioned\('rbac\.authorization\.k8s\.io\.clusterroles', null, UI_AGG_WRITERS, objects\.writersRole, 'rules', base\);/);
  assert.ok(install.indexOf('objects.readersRole,') < install.indexOf('objects.writersRole,') && install.indexOf('objects.writersRole,') < install.indexOf('objects.deployment,'));
  assert.ok(UI_AGG_WRITERS !== UI_AGG_READERS);
});

// ── The process, and the sizes ──────────────────────────────────────────────────────────────────

test('the process writes to dev-api from the forwarding route alone, and the size budgets hold', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  assert.equal((shipped.match(/devApi\.write\(/g) || []).length, 1, 'one call, in uiAggDevApiWrite');
  assert.match(fnSlice(shipped, 'function uiAggDevApiWrite('), /return devApi\.write\(identity, \{/);
  assert.match(read('ui-aggregator-api/aggregator.mjs'), /const write = identity\.user \? uiAggDevApiTarget\(url\.pathname\) : null;/);
  for (const name of ['function uiAggDevApiWrite(', 'function uiAggDevApiTarget(', 'function uiAggDevApiAllowed(', 'async function write(', 'async function forwardRoute(']) {
    assert.ok(shipped.includes(name), name);
  }
  // ui-aggregator-api: 70 KB since C4a, 80 KB since C4b and 92 KB since C5 (tests/ui-aggregator-api-size.test.mjs says
  // why); C3 left it at 53,216.
  assert.ok(agg < 92_000 && agg > 60_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  // dev-api: under its PUT budget, and grown by C4a's pieces alone (tests/c4-share.mjs).
  const devSource = devApiSource();
  const share = c4Share(devSource);

  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  // Step 10 took the stage store's route, its spec and its half of the module out of C4a's pieces.
  assert.ok(share > 3_000 && share < 8_000, `C4a's pieces of dev-api: ${ share } bytes`);
  // C4b's automation writes came after, measured out as this measures C4a's (tests/c4b-share.mjs).
  assert.ok(devSource.length - share - C4_SCATTERED - c4bShare(devSource) - C4B_SCATTERED - c5Share(devSource) - C5_SCATTERED - step9Share(devSource) - STEP9_SCATTERED - step10Share(devSource) - STEP10_SCATTERED - step11Share(devSource) - STEP11_SCATTERED - step12Share(devSource) - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED <= C3_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it C4a's`);
  // external-services-api is as B4c left it.
  const ext = read('ext-api.generated.ts');

  assert.ok(JSON.parse(ext.slice(ext.indexOf('= "') + 2, ext.lastIndexOf('";') + 1)).length <= 143_846);
});
