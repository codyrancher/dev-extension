// Step C3 of the data-model refactor: the page's reads of dev-api go through ui-aggregator-api, the
// workspace list and the statuses first (agents/docs/data-model/refactor-plan.md, "Step C").
//
// What is checked here:
//   - the aggregator to dev-api: a token minted for dev-api's audience from the aggregator's own
//     account, and the person the front proxy vouched for in `x-dev-caller`; dev-api believes that
//     header only beside such a token of that account, and refuses it with no token, a forged one,
//     another audience's or another account's, while a request that claims nobody is served as before;
//   - end to end over real TLS: the front proxy's request, the aggregator, a dev-api that runs the real
//     gate, and what dev-api saw; a forged person in the request never reaches dev-api;
//   - the resources: dev-api's documents as Lists against fixtures, namespaced gets and lists, and
//     what a read that cannot be served answers;
//   - discovery: get and list, nothing a sweeping controller asks for, and never dev-api's to answer;
//   - dev-api down, slow or refusing: those routes answer 503, `/readyz` stays green;
//   - the page: the aggregator first, dev-api's route only on a 404 or a 503, the same documents either
//     way, which path served in `window.__devCalls.reads()`, and the "as of" semantics untouched;
//   - the RBAC, dev-api's inbound counts, and the size budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_NAME, UI_AGG_NAMESPACE, UI_AGG_READERS, UI_AGG_SCALERS,
} from '../ui-aggregator-api/names.mjs';
import { uiAggKeyPair, uiAggCertificate, uiAggKeyPem } from '../ui-aggregator-api/x509.mjs';
import { uiAggFrontProxyConfig, uiAggIdentity } from '../ui-aggregator-api/front-proxy.mjs';
import { uiAggResourceList, uiAggAnswer } from '../ui-aggregator-api/documents.mjs';
import { uiAggregator } from '../ui-aggregator-api/aggregator.mjs';
import {
  uiAggDevApiClient, uiAggCallerHeader, UI_AGG_DEV_API, UI_AGG_DEV_API_AUDIENCE, UI_AGG_CALLER_HEADER,
} from '../ui-aggregator-api/dev-api.mjs';
import {
  uiAggReadTarget, uiAggReadList, uiAggRead,
} from '../ui-aggregator-api/workspace-reads.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import {
  uiAggReadOr, uiAggRegistrarOf, uiAggStatusesOf, UI_AGG_WORKSPACES_PATH, UI_AGG_STATUSES_PATH,
} from '../ui-aggregator-read.mjs';
import {
  callerIdentityGate, callerIdentityDecode, CALLER_ID_HEADER, CALLER_ID_AUDIENCE, CALLER_ID_FROM,
} from '../dev-api/caller-identity.mjs';
import { newsOf } from '../dev-api/news.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { c3Share, C3_SCATTERED, C2_DEV_API } from './c3-share.mjs';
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
import {
  afterP5bShare, AFTER_P5B_SCATTERED, afterP5bExtShare, AFTER_P5B_EXT_SCATTERED,
} from './after-p5b-share.mjs';
import { MU_P1 } from './multiuser-p1-share.mjs';
import { MU_P2 } from './multiuser-p2-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const fnSlice = (text, head) => text.slice(text.indexOf(head), text.indexOf('\n}\n', text.indexOf(head)));
/** A function nested one level in (the service's own, inside uiAggregator), to its closing brace. */
const nestedSlice = (text, head) => text.slice(text.indexOf(head), text.indexOf('\n  }\n', text.indexOf(head)));
const DAY = 86_400_000;
const NS = 'dev-system';
const SVC_NAME = `${ UI_AGG_NAME }.${ NS }.svc`;
const BASE = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }`;
const AUTH_PATH = '/api/v1/namespaces/kube-system/configmaps/extension-apiserver-authentication';
const AGGREGATOR_ACCOUNT = `system:serviceaccount:${ NS }:${ UI_AGG_NAME }`;

// ── Fixtures: dev-api's two documents, as it serves them ─────────────────────────────────────────

/** GET /registrar: rows as dev-api builds them, one live, one downstream, one only a directory. */
const REGISTRAR = {
  rev:        7,
  changedAt:  '2026-11-15T10:00:00.000Z',
  checkedAt:  '2026-11-15T10:05:00.000Z',
  workspaces: [
    {
      name: 'lte-pr-19838', title: 'Review 19838', namespace: 'dev-lte-pr-19838', cluster: 'local', app: 'rancher-dashboard', port: 8005, scheme: 'https', preview: false, state: 'running', createdAt: '2026-11-14T16:21:33.123Z', image: 'node:24', replicas: 1, ready: 1, detail: '', role: 'review', repo: 'rancher/dashboard',
    },
    {
      name: 'issue-1202', title: 'Fix 1202', namespace: 'dev-issue-1202', cluster: 'c-m-abc', app: 'rancher-dashboard', port: 8005, scheme: 'https', preview: false, state: 'stopped', createdAt: '', image: '', replicas: 0, ready: 0, detail: '', role: 'fix', repo: '',
    },
    {
      name: 'old-one', title: '', namespace: 'dev-old-one', cluster: 'local', app: '', port: 8005, scheme: 'https', preview: false, state: 'stopped', createdAt: '2026-10-01T08:00:00.000Z', image: '', replicas: 0, ready: 0, detail: 'on disk; nothing running',
    },
  ],
};

/** GET /workspaces/status: versioned statuses, one with an error of its own. */
const STATUSES = {
  at:        '2026-11-15T10:04:00.000Z',
  checkedAt: '2026-11-15T10:05:10.000Z',
  holder:    'dev-api-7d9f8-abcde',
  error:     '',
  statuses:  {
    'lte-pr-19838': {
      agent: 'idle', label: 'Agent review', tone: 'waiting', title: 'Review 19838', links: [{ label: 'PR #19838', href: 'https://github.com/rancher/dashboard/pull/19838' }], kind: 'review', stage: 'agent', stageLabel: 'Agent review', reviewed: false, round: 1, pr: 19838, othersAt: 0, spokeAt: 0, readAt: 1763200000000, rev: 4, gen: 'uid-1', error: '',
    },
    'issue-1202': {
      agent: 'none', label: 'Code', tone: 'muted', title: 'Fix 1202', links: [], kind: 'fix', stage: 'code', stageLabel: 'Code', reviewed: false, round: 1, pr: 0, othersAt: 0, spokeAt: 0, readAt: 0, rev: 2, gen: 'uid-2', error: 'GitHub answered 502',
    },
  },
};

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
  'X-Remote-Group':                ['system:authenticated', 'system:cattle:authenticated', 'github_org://1, with a comma'],
  'X-Remote-Extra-Principalid':    ['local://user-abc12', 'github_user://583231'],
  'X-Remote-Extra-Username':       'admin',
  'X-Remote-Extra-Requesthost':    'rancher.example.com',
  'X-Remote-Extra-Requesttokenid': 'token-abcde',
};
const personAsSent = {
  username: 'user-abc12',
  groups:   ['system:authenticated', 'system:cattle:authenticated', 'github_org://1, with a comma'],
  extra:    {
    principalid: ['local://user-abc12', 'github_user://583231'], username: ['admin'], requesthost: ['rancher.example.com'], requesttokenid: ['token-abcde'],
  },
};

const distinct = (headers) => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), [].concat(value)]));
const vouched = (headers = person) => uiAggIdentity(handshake, distinct(headers), config);

// ── A cluster: the apiserver mints and reviews tokens; dev-api runs the real gate ─────────────────

/**
 * A minted token says whose it is and for which audience, as the apiserver's own would to a review:
 * `token:<account>:<audience>:<n>`. A review names an audience, and a token for another is not
 * authenticated, as the apiserver answers it.
 */
function reviewFake(calls = []) {
  return async(token, audience) => {
    calls.push({ token, audience });
    const m = /^token:([^:]+:[^:]+:[^:]+:[^:]+):([^:]+):\d+$/.exec(token);

    if (!m || m[2] !== audience) {
      return { authenticated: false, error: 'invalid bearer token' };
    }

    return { authenticated: true, user: { username: m[1], groups: ['system:serviceaccounts'] }, audiences: [m[2]] };
  };
}

const sha = (token) => `h:${ token }`;

/** The process's apiserver client: the front proxy's settings, its TLS Secret, and minting its token. */
function fakeKube({ mintRefused = false, lifeMs = 3_600_000 } = {}) {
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
      minted.push({ at, body });

      return { kind: 'TokenRequest', status: { token: `token:system:serviceaccount:${ token[1] }:${ token[2] }:${ body.spec.audiences[0] }:${ minted.length }`, expirationTimestamp: new Date(Date.now() + lifeMs).toISOString() } };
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

/**
 * dev-api's port, running the real gate (dev-api/caller-identity.mjs) in front of its two documents, as
 * server.mjs runs it in front of every route. `gate: false` is a dev-api from before C3, which checks nothing.
 */
async function fakeDevApi({
  gate = callerIdentityGate({ review: reviewFake(), hash: sha }), registrar = REGISTRAR, statuses = STATUSES, answer = null,
} = {}) {
  const seen = [];
  const server = http.createServer(async(req, res) => {
    const verdict = gate ? await gate.check(req.headers) : { ok: true, caller: null };

    seen.push({ path: req.url, headers: req.headers, verdict });
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (answer) {
      return answer(req, res);
    }
    if (!verdict.ok) {
      return reply(verdict.status, { error: verdict.reason });
    }
    const doc = { '/registrar': registrar, '/workspaces/status': statuses }[req.url];

    reply(doc ? 200 : 404, doc || { error: 'No such path.' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url:   `http://127.0.0.1:${ server.address().port }`,
    seen,
    gate,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

/** The service, serving, reading dev-api at `devApiUrl` (or with no client at all). */
async function serving({ devApiUrl, kube = fakeKube(), timeoutMs } = {}) {
  const lines = [];
  const devApi = devApiUrl === undefined ? null : uiAggDevApiClient({ kube: kube.kube, url: devApiUrl, ...(timeoutMs ? { timeoutMs } : {}) });
  const agg = uiAggregator({
    kube: kube.kube, log: (line) => lines.push(line), port: 0, host: '127.0.0.1', version: '0.3.789', devApi,
  });

  await agg.tick();
  const state = agg.status();

  assert.equal(state.serving, true, state.lastError);

  return {
    agg, port: state.port, ca: Buffer.from(state.caBundle, 'base64').toString('utf8'), lines, kube,
  };
}

/** One request to the service over a new TLS connection, as the apiserver's aggregator would send it. */
function ask(port, ca, {
  at = `${ BASE }/workspaces`, method = 'GET', client = proxy, headers = person,
} = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port, path: at, method, ca, servername: SVC_NAME, agent: false, headers: { accept: 'application/json', ...headers }, ...(client ? { cert: client.cert, key: client.key } : {}),
    }, (res) => {
      let text = '';

      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });

    req.on('error', reject);
    req.end();
  });
}

const decodeCaller = (value) => JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));

// ── dev-api's gate ────────────────────────────────────────────────────────────────────────────────

test('dev-api and the aggregator agree on the header, the audience and the one account believed', () => {
  assert.equal(CALLER_ID_HEADER, UI_AGG_CALLER_HEADER);
  assert.equal(CALLER_ID_HEADER, 'x-dev-caller');
  assert.equal(CALLER_ID_AUDIENCE, UI_AGG_DEV_API_AUDIENCE);
  assert.equal(CALLER_ID_AUDIENCE, 'dev-api');
  assert.equal(CALLER_ID_FROM, `system:serviceaccount:${ UI_AGG_NAMESPACE }:${ UI_AGG_NAME }`);
  assert.equal(UI_AGG_DEV_API, 'http://dev-api.dev-system.svc:8080');
});

test('dev-api believes a caller only beside the aggregator\'s token for its audience, and serves a request that claims nobody as before', async() => {
  const reviews = [];
  const gate = callerIdentityGate({ review: reviewFake(reviews), hash: sha });
  const claim = uiAggCallerHeader(vouched());
  const ours = `token:${ AGGREGATOR_ACCOUNT }:dev-api:1`;

  // Nothing claimed: nothing checked, served as nobody in particular (the agents, the fallback route).
  assert.deepEqual(await gate.check({}), { ok: true, caller: null });
  assert.deepEqual(await gate.check({ authorization: 'Bearer whatever' }), { ok: true, caller: null }, 'a token alone claims nobody and is not reviewed');
  assert.equal(reviews.length, 0);
  // The aggregator: believed, as the person it named.
  const believed = await gate.check({ authorization: `Bearer ${ ours }`, 'x-dev-caller': claim });

  assert.deepEqual(believed, { ok: true, caller: { ...personAsSent, via: 'ui-aggregator-api' } });
  assert.deepEqual(reviews, [{ token: ours, audience: 'dev-api' }], 'reviewed for dev-api\'s audience');
  // Forged and other callers.
  const refusals = [
    [{ 'x-dev-caller': claim }, 401, /has none/],
    [{ authorization: 'Basic abc', 'x-dev-caller': claim }, 401, /has none/],
    [{ authorization: 'Bearer forged', 'x-dev-caller': claim }, 401, /does not vouch/],
    [{ authorization: `Bearer token:${ AGGREGATOR_ACCOUNT }:external-services-api:1`, 'x-dev-caller': claim }, 401, /does not vouch/],
    [{ authorization: 'Bearer token:system:serviceaccount:dev-system:dev-api:dev-api:1', 'x-dev-caller': claim }, 403, /only from system:serviceaccount:dev-system:ui-aggregator-api, not system:serviceaccount:dev-system:dev-api/],
    [{ authorization: 'Bearer token:system:serviceaccount:dev-ws1:dev-workspace:dev-api:1', 'x-dev-caller': claim }, 403, /not system:serviceaccount:dev-ws1:dev-workspace/],
    [{ authorization: `Bearer ${ ours }`, 'x-dev-caller': 'not-json' }, 400, /not a person/],
    [{ authorization: `Bearer ${ ours }`, 'x-dev-caller': Buffer.from(JSON.stringify({ groups: ['system:masters'] })).toString('base64url') }, 400, /not a person/],
    [{ authorization: `Bearer ${ ours }`, 'x-dev-caller': '' }, 400, /not a person/],
  ];

  for (const [headers, status, why] of refusals) {
    const answer = await gate.check(headers);

    assert.equal(answer.ok, false, JSON.stringify(headers));
    assert.equal(answer.status, status, JSON.stringify(headers));
    assert.match(answer.reason, why);
    assert.equal(answer.caller, undefined, 'a refusal names nobody');
  }
  const report = gate.report();

  assert.equal(report.believed, 1);
  assert.equal(report.refused, refusals.length);
  assert.equal(report.from, AGGREGATOR_ACCOUNT);
  assert.doesNotMatch(JSON.stringify(report), /token:|user-abc12/, 'no token and no person in the report');
});

test('dev-api\'s gate holds a review a minute, a refusal ten seconds, and asks again after the apiserver could not be asked', async() => {
  let clock = Date.parse('2026-11-15T12:00:00Z');
  let down = true;
  const reviews = [];
  const review = reviewFake(reviews);
  const gate = callerIdentityGate({
    review: async(token, audience) => {
      if (down) {
        throw new Error('403 from /apis/authentication.k8s.io/v1/tokenreviews: cannot create resource "tokenreviews"');
      }

      return review(token, audience);
    },
    hash: sha,
    now:  () => clock,
  });
  const headers = { authorization: `Bearer token:${ AGGREGATOR_ACCOUNT }:dev-api:1`, 'x-dev-caller': uiAggCallerHeader(vouched()) };
  const other = { authorization: 'Bearer token:system:serviceaccount:dev-system:dev-api:dev-api:1', 'x-dev-caller': headers['x-dev-caller'] };

  // The seconds of a rollout before dev-api's right to review lands: 503, nothing remembered.
  assert.equal((await gate.check(headers)).status, 503);
  assert.equal((await gate.check(headers)).status, 503);
  assert.equal(gate.report().failed, 2);
  down = false;
  assert.equal((await gate.check(headers)).ok, true);
  assert.equal((await gate.check(headers)).ok, true);
  assert.equal(reviews.length, 1, 'one review for the minute');
  clock += 61_000;
  assert.equal((await gate.check(headers)).ok, true);
  assert.equal(reviews.length, 2, 'asked again after a minute');
  assert.equal((await gate.check(other)).status, 403);
  assert.equal((await gate.check(other)).status, 403);
  assert.equal(reviews.length, 3, 'a refusal is held');
  clock += 11_000;
  assert.equal((await gate.check(other)).status, 403);
  assert.equal(reviews.length, 4, 'and asked again after ten seconds');
  // The person in the header, and nothing else: a uid when there is one, extras as lists of strings.
  assert.deepEqual(callerIdentityDecode(Buffer.from(JSON.stringify({
    username: 'u', uid: 'x1', groups: [], extra: {}, admin: true,
  })).toString('base64url')), {
    username: 'u', uid: 'x1', groups: [], extra: {},
  });
  assert.equal(callerIdentityDecode(Buffer.from(JSON.stringify({ username: 'u', groups: [1] })).toString('base64url')), null);
  assert.equal(callerIdentityDecode(Buffer.from(JSON.stringify({ username: 'u', groups: [], extra: { a: 'b' } })).toString('base64url')), null);
});

// ── The aggregator's client for dev-api ─────────────────────────────────────────────────────────

/** A fetch that answers like dev-api and records what it was sent. */
function fetchFake(answers = () => ({ status: 200, body: REGISTRAR })) {
  const sent = [];
  const fetch = async(url, init) => {
    sent.push({ url, headers: init.headers });
    const { status, body } = answers(url, init, sent.length);

    return { ok: status >= 200 && status < 300, status, text: async() => JSON.stringify(body) };
  };

  return { fetch, sent };
}

test('the client mints its own account\'s token for dev-api\'s audience, sends it with the vouched person, and keeps it until near its end', async() => {
  let clock = Date.parse('2026-11-15T12:00:00Z');
  const k = fakeKube({ lifeMs: 3_600_000 });
  const kube = async(at, init) => {
    const answer = await k.kube(at, init);

    return answer.kind === 'TokenRequest' ? { ...answer, status: { ...answer.status, expirationTimestamp: new Date(clock + 3_600_000).toISOString() } } : answer;
  };
  const f = fetchFake();
  const client = uiAggDevApiClient({
    kube, fetch: f.fetch, url: 'http://dev-api.test', now: () => clock,
  });
  const me = vouched();

  // Two reads at once share one mint.
  const [a, b] = await Promise.all([client.get(me, '/registrar'), client.get(me, '/registrar')]);

  assert.deepEqual(a, REGISTRAR);
  assert.deepEqual(b, REGISTRAR);
  assert.equal(k.minted.length, 1);
  assert.deepEqual(k.minted[0], {
    at:   `/api/v1/namespaces/${ NS }/serviceaccounts/${ UI_AGG_NAME }/token`,
    body: {
      apiVersion: 'authentication.k8s.io/v1', kind: 'TokenRequest', spec: { audiences: ['dev-api'], expirationSeconds: 3600 },
    },
  });
  assert.equal(f.sent[0].url, 'http://dev-api.test/registrar');
  assert.equal(f.sent[0].headers.authorization, `Bearer token:${ AGGREGATOR_ACCOUNT }:dev-api:1`);
  assert.deepEqual(decodeCaller(f.sent[0].headers['x-dev-caller']), personAsSent, 'the vouched identity\'s user, exactly');
  // Kept until ten minutes before its end, then minted again.
  clock += 49 * 60_000;
  await client.get(me, '/registrar');
  assert.equal(k.minted.length, 1);
  clock += 2 * 60_000;
  await client.get(me, '/registrar');
  assert.equal(k.minted.length, 2);
  const report = client.report();

  assert.equal(report.calls, 4);
  assert.equal(report.ok, 4);
  assert.equal(report.minted, 2);
  assert.doesNotMatch(JSON.stringify(report), /token:|user-abc12/, 'no token and no person in /status');
});

test('the client sends only an identity the front proxy vouched for, and says why dev-api could not be read', async() => {
  const f = fetchFake();
  const client = uiAggDevApiClient({ kube: fakeKube().kube, fetch: f.fetch, url: 'http://dev-api.test' });
  const me = vouched();

  for (const stranger of [{ ...me }, structuredClone(me), { user: { username: 'root', groups: ['system:masters'], extra: {} } }, null]) {
    await assert.rejects(client.get(stranger, '/registrar'), /no caller the front proxy vouched for/);
  }
  assert.equal(f.sent.length, 0, 'nothing reached dev-api');
  // A minted token dev-api refused is dropped, so the next read mints afresh.
  const k = fakeKube();
  const refusing = fetchFake((url, init, n) => (n === 1 ? { status: 401, body: { error: 'The apiserver does not vouch for the token' } } : { status: 200, body: STATUSES }));
  const again = uiAggDevApiClient({ kube: k.kube, fetch: refusing.fetch, url: 'http://dev-api.test' });

  await assert.rejects(again.get(me, '/workspaces/status'), /dev-api answered \/workspaces\/status with 401: The apiserver does not vouch/);
  assert.deepEqual(await again.get(me, '/workspaces/status'), STATUSES);
  assert.equal(k.minted.length, 2);
  // A token that cannot be minted (the rights of a rollout not landed yet) is said, and nothing is sent.
  const unminted = uiAggDevApiClient({ kube: fakeKube({ mintRefused: true }).kube, fetch: f.fetch, url: 'http://dev-api.test' });

  await assert.rejects(unminted.get(me, '/registrar'), /could not mint a token for dev-api: 403 serviceaccounts "ui-aggregator-api" is forbidden/);
  assert.equal(f.sent.length, 0);
  assert.match(unminted.report().lastError, /could not mint/);
  // Not JSON, and a 5xx.
  const odd = uiAggDevApiClient({ kube: fakeKube().kube, fetch: fetchFake(() => ({ status: 503, body: { error: 'no endpoints available for service "dev-api"' } })).fetch, url: 'http://dev-api.test' });

  await assert.rejects(odd.get(me, '/registrar'), /with 503: no endpoints available/);
});

// ── End to end, over TLS ────────────────────────────────────────────────────────────────────────

test('end to end: the front proxy\'s request reads dev-api\'s list as the person, and dev-api believes it was the aggregator', async() => {
  const devApi = await fakeDevApi();
  const { agg, port, ca } = await serving({ devApiUrl: devApi.url });

  try {
    const list = await ask(port, ca, {
      at:      `${ BASE }/workspaces?labelSelector=&limit=500`,
      headers: { ...person, 'X-Dev-Caller': Buffer.from(JSON.stringify({ username: 'root', groups: ['system:masters'] })).toString('base64url'), Authorization: 'Bearer forged' },
    });

    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.deepEqual(list.body, JSON.parse(JSON.stringify(uiAggReadList('workspaces', REGISTRAR))));
    assert.equal(devApi.seen.length, 1);
    const [call] = devApi.seen;

    assert.equal(call.path, '/registrar');
    assert.equal(call.verdict.ok, true);
    assert.deepEqual(call.verdict.caller, { ...personAsSent, via: 'ui-aggregator-api' }, 'the person the front proxy named, not the one the request claimed');
    assert.match(call.headers.authorization, /^Bearer token:system:serviceaccount:dev-system:ui-aggregator-api:dev-api:\d+$/);
    // The statuses, the same way.
    const statuses = await ask(port, ca, { at: `${ BASE }/workspacestatuses` });

    assert.equal(statuses.status, 200);
    assert.deepEqual(statuses.body, JSON.parse(JSON.stringify(uiAggReadList('workspacestatuses', STATUSES))));
    assert.equal(devApi.seen[1].path, '/workspaces/status');
    assert.equal(devApi.gate.report().believed, 2);
    assert.deepEqual(agg.status().devApi.reads, { 200: 2 });
  } finally {
    await agg.stop();
    await devApi.close();
  }
});

test('end to end: without the front proxy\'s certificate, with a forged one, or with no user, dev-api is never asked; nor is a forged claim straight to dev-api believed', async() => {
  const devApi = await fakeDevApi();
  const { agg, port, ca } = await serving({ devApiUrl: devApi.url });

  try {
    for (const [options, why] of [[{ client: null }, /no client certificate/], [{ client: forgedProxy }, /not signed by the front proxy's CA|untrusted/], [{ headers: { 'X-Remote-Group': 'system:authenticated' } }, /named no user/]]) {
      const answer = await ask(port, ca, options);

      assert.equal(answer.status, 401, JSON.stringify(options));
      assert.match(answer.body.message, why);
    }
    assert.equal(devApi.seen.length, 0, 'nothing reached dev-api');
    // The same claim sent to dev-api directly, as anything in the pod network or the service proxy could.
    const claim = uiAggCallerHeader(vouched());
    const direct = async(headers) => {
      const response = await fetch(`${ devApi.url }/registrar`, { headers });

      return { status: response.status, body: await response.json() };
    };

    assert.equal((await direct({ 'x-dev-caller': claim })).status, 401);
    assert.equal((await direct({ 'x-dev-caller': claim, authorization: 'Bearer forged' })).status, 401);
    assert.equal((await direct({ 'x-dev-caller': claim, authorization: 'Bearer token:system:serviceaccount:dev-ws1:dev-workspace:dev-api:9' })).status, 403);
    // A request that claims nobody is served as before: the fallback route, the agents.
    const plain = await direct({});

    assert.equal(plain.status, 200);
    assert.deepEqual(plain.body, REGISTRAR);
    assert.equal(devApi.gate.report().believed, 0);
  } finally {
    await agg.stop();
    await devApi.close();
  }
});

test('an older dev-api that checks nothing still answers the aggregator: the rollout needs no order', async() => {
  const devApi = await fakeDevApi({ gate: false });
  const { agg, port, ca } = await serving({ devApiUrl: devApi.url });

  try {
    const list = await ask(port, ca, {});

    assert.equal(list.status, 200);
    assert.equal(list.body.items.length, 3);
  } finally {
    await agg.stop();
    await devApi.close();
  }
});

// ── dev-api down: those routes 503, readiness green ─────────────────────────────────────────────

test('dev-api down, slow or refusing makes the two reads 503 and nothing else: /readyz stays green, discovery and whoami answer', async() => {
  // Down: a port nothing listens on.
  const gone = await fakeDevApi();

  await gone.close();
  const down = await serving({ devApiUrl: gone.url });

  try {
    for (const at of [`${ BASE }/workspaces`, `${ BASE }/workspacestatuses`, `${ BASE }/namespaces/dev-old-one/workspaces/old-one`]) {
      const answer = await ask(down.port, down.ca, { at });

      assert.equal(answer.status, 503, at);
      assert.equal(answer.body.kind, 'Status');
      assert.equal(answer.body.reason, 'ServiceUnavailable');
      assert.match(answer.body.message, /is read from dev-api, which could not be read: fetch failed \(ECONNREFUSED\)/);
    }
    const ready = await ask(down.port, down.ca, { at: '/readyz', client: null, headers: {} });

    assert.equal(ready.status, 200);
    assert.deepEqual(ready.body, { ready: true, why: '' });
    assert.equal(down.agg.status().ready, true);
    assert.equal((await ask(down.port, down.ca, { at: BASE })).status, 200, 'discovery');
    assert.equal((await ask(down.port, down.ca, { at: `${ BASE }/whoami` })).status, 200, 'whoami');
    const state = down.agg.status();

    assert.equal(state.devApi.failed, 3);
    assert.deepEqual(state.devApi.reads, { 503: 3 });
    assert.match(state.devApi.lastError, /ECONNREFUSED/);
    // The clock looks again without asking dev-api.
    await down.agg.tick();
    assert.equal(down.agg.status().devApi.calls, 3);
  } finally {
    await down.agg.stop();
  }
  // Slow: an answer that never comes is a 503 after the client's timeout, not the apiserver's minute.
  const silent = await fakeDevApi({ answer: () => {} });
  const slow = await serving({ devApiUrl: silent.url, timeoutMs: 200 });

  try {
    const started = Date.now();
    const answer = await ask(slow.port, slow.ca, {});

    assert.equal(answer.status, 503);
    assert.match(answer.body.message, /dev-api did not answer \/registrar within 200 ms/);
    assert.ok(Date.now() - started < 2_000);
    assert.equal((await ask(slow.port, slow.ca, { at: '/readyz', client: null, headers: {} })).status, 200);
  } finally {
    await slow.agg.stop();
    await silent.close();
  }
  // Refusing (its gate could not review the token: the seconds before its RBAC lands) is a 503 too.
  const refusing = await fakeDevApi({ gate: callerIdentityGate({ review: async() => Promise.reject(new Error('forbidden')), hash: sha }) });
  const third = await serving({ devApiUrl: refusing.url });

  try {
    const answer = await ask(third.port, third.ca, {});

    assert.equal(answer.status, 503);
    assert.match(answer.body.message, /dev-api answered \/registrar with 503: The apiserver could not review/);
  } finally {
    await third.agg.stop();
    await refusing.close();
  }
  // A process started without the client says so, as a 503.
  const bare = await serving({});

  try {
    assert.equal((await ask(bare.port, bare.ca, {})).status, 503);
    assert.equal(bare.agg.status().devApi, null);
  } finally {
    await bare.agg.stop();
  }
});

// ── The resources ───────────────────────────────────────────────────────────────────────────────

test('the shapes: dev-api\'s documents as Lists, each workspace an object in its own namespace with dev-api\'s row or status as its status', () => {
  const workspaces = uiAggReadList('workspaces', REGISTRAR);

  assert.deepEqual(workspaces, {
    kind:       'WorkspaceList',
    apiVersion: UI_AGG_GROUP_VERSION,
    metadata:   { rev: 7, changedAt: '2026-11-15T10:00:00.000Z', checkedAt: '2026-11-15T10:05:00.000Z' },
    items:      [
      {
        kind: 'Workspace', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'lte-pr-19838', namespace: 'dev-lte-pr-19838', creationTimestamp: '2026-11-14T16:21:33Z' }, status: REGISTRAR.workspaces[0],
      },
      {
        kind: 'Workspace', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'issue-1202', namespace: 'dev-issue-1202' }, status: REGISTRAR.workspaces[1],
      },
      {
        kind: 'Workspace', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'old-one', namespace: 'dev-old-one', creationTimestamp: '2026-10-01T08:00:00Z' }, status: REGISTRAR.workspaces[2],
      },
    ],
  });
  const statuses = uiAggReadList('workspacestatuses', STATUSES);

  assert.deepEqual(statuses, {
    kind:       'WorkspaceStatusList',
    apiVersion: UI_AGG_GROUP_VERSION,
    metadata:   {
      at: STATUSES.at, checkedAt: STATUSES.checkedAt, holder: STATUSES.holder, error: '',
    },
    items: [
      {
        kind: 'WorkspaceStatus', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'lte-pr-19838', namespace: 'dev-lte-pr-19838' }, status: STATUSES.statuses['lte-pr-19838'],
      },
      {
        kind: 'WorkspaceStatus', apiVersion: UI_AGG_GROUP_VERSION, metadata: { name: 'issue-1202', namespace: 'dev-issue-1202' }, status: STATUSES.statuses['issue-1202'],
      },
    ],
  });
  // rev, gen and error ride along untouched; no resourceVersion (dev-api's rev restarts with it).
  assert.equal(statuses.items[1].status.error, 'GitHub answered 502');
  assert.equal(statuses.items[0].status.gen, 'uid-1');
  assert.equal(workspaces.metadata.resourceVersion, undefined);
  // A row's own namespace wins; a status has none and is in dev-<name>.
  assert.equal(uiAggReadList('workspaces', { ...REGISTRAR, workspaces: [{ name: 'x', namespace: 'elsewhere' }] }).items[0].metadata.namespace, 'elsewhere');
  // Not the document it should be: null (the route answers 503); a row without a name is left out.
  assert.equal(uiAggReadList('workspaces', { rev: 1 }), null);
  assert.equal(uiAggReadList('workspacestatuses', { at: '' }), null);
  assert.equal(uiAggReadList('workspaces', { workspaces: [{ title: 'nameless' }, null] }).items.length, 0);
});

test('the page gets dev-api\'s own documents back, key for key, so a poll and a pushed frame compare equal', () => {
  const overWire = (value) => JSON.parse(JSON.stringify(value));
  const registrar = uiAggRegistrarOf(overWire(uiAggReadList('workspaces', REGISTRAR)));
  const statuses = uiAggStatusesOf(overWire(uiAggReadList('workspacestatuses', STATUSES)));

  assert.equal(JSON.stringify(registrar), JSON.stringify(REGISTRAR), 'the same text, keys in the same order');
  assert.equal(JSON.stringify(statuses), JSON.stringify(STATUSES));
  assert.equal(newsOf(registrar), newsOf(REGISTRAR));
  assert.equal(newsOf(statuses), newsOf(STATUSES));
  // An empty list is an empty document, not a failure; a Status or anything else is not a list.
  assert.deepEqual(uiAggRegistrarOf({ items: [], metadata: {} }), {
    rev: 0, changedAt: '', checkedAt: '', workspaces: [],
  });
  assert.equal(uiAggRegistrarOf({ kind: 'Status', code: 503 }), null);
  assert.equal(uiAggStatusesOf(null), null);
  assert.equal(UI_AGG_WORKSPACES_PATH, `/apis/${ UI_AGG_GROUP }/v1alpha1/workspaces`);
  assert.equal(UI_AGG_STATUSES_PATH, `/apis/${ UI_AGG_GROUP }/v1alpha1/workspacestatuses`);
});

test('the paths, a workspace by name in its own namespace, and every read that is refused before dev-api is asked', async() => {
  assert.deepEqual(uiAggReadTarget(`${ BASE }/workspaces`), { resource: 'workspaces', namespace: '', name: '' });
  assert.deepEqual(uiAggReadTarget(`${ BASE }/namespaces/dev-ws1/workspacestatuses/ws1`), { resource: 'workspacestatuses', namespace: 'dev-ws1', name: 'ws1' });
  assert.deepEqual(uiAggReadTarget(`${ BASE }/namespaces/dev-ws1/workspaces/`), { resource: 'workspaces', namespace: 'dev-ws1', name: '' });
  for (const other of [`${ BASE }/namespaces/dev-ws1/workspaces/ws1/scale`, `${ BASE }/whoami`, `${ BASE }/workspacesx`, '/apis/other.group/v1alpha1/workspaces', `${ BASE }/namespaces/dev-ws1/workspaces/ws1/status`]) {
    assert.equal(uiAggReadTarget(other), null, other);
  }
  const me = vouched();
  const asked = [];
  const devApi = {
    get: async(identity, at) => {
      asked.push(at);

      return at === '/registrar' ? REGISTRAR : STATUSES;
    },
  };
  const readOf = (at, over = {}) => uiAggRead({
    method: 'GET', target: uiAggReadTarget(at), query: new URLSearchParams(), identity: me, devApi, ...over,
  });

  const one = await readOf(`${ BASE }/namespaces/dev-lte-pr-19838/workspaces/lte-pr-19838`);

  assert.equal(one.status, 200);
  assert.deepEqual(one.body, uiAggReadList('workspaces', REGISTRAR).items[0]);
  const inNamespace = await readOf(`${ BASE }/namespaces/dev-issue-1202/workspacestatuses`);

  assert.deepEqual(inNamespace.body.items.map((i) => i.metadata.name), ['issue-1202']);
  assert.equal((await readOf(`${ BASE }/namespaces/dev-nobody/workspaces`)).body.items.length, 0);
  const missing = await readOf(`${ BASE }/namespaces/dev-nobody/workspaces/nobody`);

  assert.equal(missing.status, 404);
  assert.equal(missing.body.message, `workspaces.${ UI_AGG_GROUP } "nobody" not found`);
  assert.equal((await readOf(`${ BASE }/namespaces/dev-issue-1202/workspaces/lte-pr-19838`)).status, 404, 'a name in another workspace\'s namespace');
  assert.equal(asked.length, 5);
  // Refused before dev-api is asked.
  const refused = [
    [`${ BASE }/workspaces`, { method: 'POST' }, 405],
    [`${ BASE }/workspaces`, { method: 'DELETE' }, 405],
    [`${ BASE }/namespaces/dev-x/workspaces/x`, { method: 'PATCH' }, 405],
    [`${ BASE }/workspaces`, { query: new URLSearchParams('watch=true') }, 405],
    [`${ BASE }/workspacestatuses`, { query: new URLSearchParams('watch=1') }, 405],
    [`${ BASE }/workspaces`, { query: new URLSearchParams('labelSelector=a%3Db') }, 400],
    [`${ BASE }/workspaces`, { query: new URLSearchParams('fieldSelector=metadata.name%3Dx') }, 400],
    [`${ BASE }/workspaces/x`, {}, 404],
  ];

  for (const [at, over, status] of refused) {
    const answer = await readOf(at, over);

    assert.equal(answer.status, status, `${ at } ${ JSON.stringify(over) }`);
    assert.equal(answer.body.kind, 'Status');
  }
  assert.equal(asked.length, 5, 'none of those reached dev-api');
  // dev-api answering something that is not the document: a 503 that says so.
  const odd = await readOf(`${ BASE }/workspaces`, { devApi: { get: async() => ({ error: 'nope' }) } });

  assert.equal(odd.status, 503);
  assert.match(odd.body.message, /dev-api answered \/registrar without the document/);
});

// ── Discovery ───────────────────────────────────────────────────────────────────────────────────

/** client-go's FilterSupportedVerbs with SupportsAllVerbs, as each controller calls it. */
const sweptBy = (verbs) => uiAggResourceList().resources.filter((r) => verbs.every((verb) => r.verbs.includes(verb))).map((r) => r.name);

test('discovery is honest and static: workspaces and workspacestatuses say get and list, nothing a sweeping controller asks for, and dev-api is never asked', async() => {
  const list = uiAggResourceList();
  const byName = Object.fromEntries(list.resources.map((r) => [r.name, r]));

  assert.deepEqual(byName.workspaces, {
    name: 'workspaces', singularName: 'workspace', namespaced: true, kind: 'Workspace', verbs: ['get', 'list'],
  });
  assert.deepEqual(byName.workspacestatuses, {
    name: 'workspacestatuses', singularName: 'workspacestatus', namespaced: true, kind: 'WorkspaceStatus', verbs: ['get', 'list'],
  });
  // C4a's devapis and devapis/proxy after C3's (refactor-stepC4.test.mjs checks them), C4b's writes
  // after those (refactor-stepC4b.test.mjs; secretstores went in multi-user P3.5), multi-user P1.7's
  // installationvalues after them (multiuser-p1-values-page.test.mjs), and C5's streams last (refactor-stepC5.test.mjs).
  assert.deepEqual(list.resources.map((r) => r.name), [
    'whoami', 'workspaces', 'workspaces/scale', 'workspacestatuses', 'devapis', 'devapis/proxy',
    'cloudcredentials', 'cloudcredentials/propagate', 'agentcredentials', 'ranchercredentials', 'installations',
    'installationvalues', 'streams', 'streams/proxy',
  ]);
  // The namespace controller deletes what says delete; the garbage collector watches what says delete,
  // list and watch; quota what says create, list, watch and delete. None of this group's resources: the
  // one that says delete since C4a is a subresource, which discovery's preferred resources leave out, and
  // C4b's is cluster-scoped, which the namespace controller does not look at, and says neither list nor
  // watch.
  assert.deepEqual(sweptBy(['delete']), ['devapis/proxy', 'installations']);
  assert.equal(uiAggResourceList().resources.find((r) => r.name === 'installations').namespaced, false);
  assert.deepEqual(sweptBy(['delete', 'list', 'watch']), []);
  assert.deepEqual(sweptBy(['create', 'list', 'watch', 'delete']), []);
  assert.deepEqual(sweptBy(['list', 'watch']), [], 'nor a cache that informs on everything it can watch (Steve\'s, Rancher\'s counts)');
  // Over the wire, as the APIService's availability check reads it, with a dev-api that must not be asked.
  const kube = fakeKube();
  const devApi = { get: async() => assert.fail('discovery asked dev-api'), report: () => ({}) };
  const agg = uiAggregator({
    kube: kube.kube, log: () => {}, port: 0, host: '127.0.0.1', devApi,
  });

  await agg.tick();
  const state = agg.status();
  const ca = Buffer.from(state.caBundle, 'base64').toString('utf8');

  try {
    const availability = await ask(state.port, ca, { at: BASE, headers: { 'X-Remote-User': 'system:kube-aggregator', 'X-Remote-Group': 'system:masters' } });

    assert.equal(availability.status, 200);
    assert.deepEqual(availability.body, list);
    assert.deepEqual(uiAggAnswer({
      method: 'GET', path: BASE, query: new URLSearchParams(), identity: vouched(),
    }).body, list);
  } finally {
    await agg.stop();
  }
});

// ── The page ────────────────────────────────────────────────────────────────────────────────────

test('the page reads through the aggregator, falls back to dev-api\'s route only on a 404 or a 503, and notes which path served', async() => {
  const run = async(failure, fallbackFails = null) => {
    const notes = [];
    const calls = { aggregator: 0, fallback: 0 };
    const outcome = await uiAggReadOr({
      resource:      'workspaces',
      viaAggregator: async() => {
        calls.aggregator++;
        if (failure) {
          throw Object.assign(new Error(failure.message || `HTTP ${ failure.status }`), { status: failure.status });
        }

        return uiAggRegistrarOf(uiAggReadList('workspaces', REGISTRAR));
      },
      viaFallback: async() => {
        calls.fallback++;
        if (fallbackFails) {
          throw Object.assign(new Error(fallbackFails.message), { status: fallbackFails.status });
        }

        return REGISTRAR;
      },
      note: (n) => notes.push(n),
      now:  () => Date.UTC(2026, 10, 15),
    }).catch((e) => ({ threw: e }));

    return { outcome, notes, calls };
  };

  const ok = await run(null);

  assert.deepEqual(ok.outcome, REGISTRAR);
  assert.equal(ok.calls.fallback, 0);
  assert.deepEqual(ok.notes, [{
    resource: 'workspaces', path: 'ui-aggregator-api', status: 200, why: '', at: '2026-11-15T00:00:00.000Z',
  }]);
  for (const status of [404, 503]) {
    const absent = await run({ status, message: status === 404 ? 'the server could not find the requested resource' : `workspaces.${ UI_AGG_GROUP } is read from dev-api, which could not be read` });

    assert.deepEqual(absent.outcome, REGISTRAR, `${ status }: the same document from dev-api's route`);
    assert.equal(absent.calls.fallback, 1);
    assert.equal(absent.notes[0].path, 'dev-api');
    assert.match(absent.notes[0].why, new RegExp(`^ui-aggregator-api answered ${ status }: `));
  }
  for (const status of [403, 401, 400, 500, 502, 504, undefined]) {
    const said = await run({ status, message: `workspaces.${ UI_AGG_GROUP } is forbidden: User "x" cannot list resource "workspaces"` });

    assert.equal(said.outcome.threw?.status, status, `${ status } is thrown`);
    assert.equal(said.calls.fallback, 0, `${ status } is not routed around`);
    assert.equal(said.notes[0].path, 'ui-aggregator-api');
    assert.match(said.notes[0].why, /forbidden|cannot list/);
  }
  // Both paths failing (dev-api down): the fallback's failure is what is thrown, and the note says both.
  const both = await run({ status: 503, message: 'dev-api could not be read' }, { status: 503, message: 'no endpoints available for service "dev-api"' });

  assert.match(both.outcome.threw.message, /no endpoints available/);
  assert.deepEqual(both.notes.map((n) => [n.path, n.status]), [['dev-api', 503]]);
  assert.match(both.notes[0].why, /^ui-aggregator-api answered 503: dev-api could not be read; then dev-api: no endpoints available/);
});

test('the page\'s wiring: both reads through Rancher\'s proxy to the group, dev-api\'s route as the fallback, the poll floor the same, and window.__devCalls.reads()', () => {
  const api = read('api.ts');
  const registrar = fnSlice(api, 'export function readRegistrarDoc(');
  const statuses = fnSlice(api, 'export function readWorkspaceStatusDoc(');

  assert.match(registrar, /viaAggregator: async\(\) => uiAggRegistrarOf\(await devFetch\(`\$\{ clusterBase\(DEFAULT_CLUSTER\) \}\$\{ UI_AGG_WORKSPACES_PATH \}`, \{ timeoutMs: 10_000 \}\)\),/);
  // dev-api's route by its one base URL since step 21 (DEV_API, the local cluster's service proxy).
  assert.match(registrar, /viaFallback: {3}\(\) => devFetch\(`\$\{ DEV_API \}\/registrar`, \{ timeoutMs: 10_000 \}\),/);
  assert.match(registrar, /note: {10}notePageRead,/);
  assert.match(statuses, /uiAggStatusesOf\(await devFetch\(`\$\{ clusterBase\(DEFAULT_CLUSTER\) \}\$\{ UI_AGG_STATUSES_PATH \}`/);
  assert.match(statuses, /\$\{ DEV_API \}\/workspaces\/status`\)/);
  // The registrar's read keeps its retries, its shared flight and its reason; only the read inside moved.
  const loop = fnSlice(api, 'function readRegistrar(');

  assert.match(loop, /for \(const pause of \[0, \.\.\.REGISTRAR_RETRY_MS\]\) \{[\s\S]*?const doc = await readRegistrarDoc\(\);\s+if \(doc && Array\.isArray\(doc\.workspaces\)\) \{\s+return doc;\s+\}\s+why = 'it answered without a list';\s+\} catch \(e\) \{\s+why = \(e as Error\)\?\.message \|\| String\(e\);/);
  assert.doesNotMatch(loop, /PROXIED_API/, 'no second route of its own');
  // The "as of" semantics are 0.3.777's, untouched: the 20 s quiet window, the retries, the reason.
  assert.match(api, /const REGISTRAR_QUIET_MS = 20_000;\nconst REGISTRAR_RETRY_MS = \[1_000, 3_000\];/);
  assert.match(fnSlice(api, 'export function registrarAsOf('), /const silent = registrarState\.failed && Date\.now\(\) - registrarState\.failedSince >= REGISTRAR_QUIET_MS;/);
  assert.match(fnSlice(api, 'export function registrarWhy('), /return registrarState\.failed \? registrarState\.why : '';/);
  assert.match(fnSlice(api, 'export async function listAllWorkspaces('), /const rows = takeRegistrar\(await readRegistrar\(\)\);[\s\S]*registrarState\.failedSince = registrarState\.failedSince \|\| Date\.now\(\);[\s\S]*const stored = await storedRegistrar\(\);/);
  // The statuses: every read of the document is the aggregator's (refresh, a POST, stays dev-api's until C4).
  const status = read('workspace-status.ts');

  assert.match(fnSlice(status, 'function serverStatuses('), /const answer = await readWorkspaceStatusDoc\(\)\.catch\(\(\) => null\);/);
  assert.doesNotMatch(status, /devApi\('\/workspaces\/status'\)/);
  assert.match(status, /watchPath\('\/workspaces\/status', takeServer, \{ every: 15000 \}\);/);
  // The hub's poll floor for both paths reads the same way; the frames stay on dev-api's socket (C5).
  const events = read('events.ts');

  assert.match(events, /const AGGREGATED_READS: Record<string, \(\) => Promise<Json>> = \{\s+'\/registrar': {9}\(\) => readRegistrarDoc\(\),\s+'\/workspaces\/status': \(\) => readWorkspaceStatusDoc\(\),\s+\};/);
  assert.match(events, /read: {6}opts\.read \|\| AGGREGATED_READS\[path\] \|\| \(\(\) => readPath\(path\)\),/);
  // Which path served: window.__devCalls.reads(), and `read:<resource> via <path>` in the report.
  const calls = read('page-calls.ts');

  // Since C5 `streams()` beside them (refactor-stepC5.test.mjs).
  assert.match(calls, /w\.__devCalls = \{ report: \(minutes = 5\) => counter\.report\(minutes\), writes: \(\) => writes\.slice\(\), reads: \(\) => reads\.slice\(\), streams: \(\) => streams\.slice\(\) \};/);
  assert.match(fnSlice(calls, 'export function notePageRead('), /counter\.count\(`read:\$\{ read\.resource \} via \$\{ read\.path \}`\);/);
  // The page's other reads of these two routes: none left but the fallback in api.ts and the frame's path.
  const pageFiles = [
    ...fs.readdirSync(path.join(here, '..')).filter((f) => /\.ts$/.test(f) && !f.endsWith('.generated.ts')),
    ...['pages', 'components'].flatMap((dir) => fs.readdirSync(path.join(here, '..', dir), { recursive: true }).filter((f) => /\.(vue|ts)$/.test(f)).map((f) => `${ dir }/${ f }`)),
  ];

  assert.deepEqual(pageFiles.filter((f) => /PROXIED_API \}\/registrar|DEV_API \}\/registrar|\/proxy\/registrar|devApi\('\/registrar'|devApi\('\/workspaces\/status'/.test(read(f))), ['api.ts']);
});

// ── RBAC ────────────────────────────────────────────────────────────────────────────────────────

test('the RBAC: the process may mint its own token; reading is bound to no one (aggregated into view, edit and admin until P1.5); dev-api may review tokens', () => {
  const objects = uiAggregatorObjects({ namespace: NS });

  assert.deepEqual(objects.role.rules[2], {
    apiGroups: [''], resources: ['serviceaccounts/token'], resourceNames: [UI_AGG_NAME], verbs: ['create'],
  });
  assert.equal(objects.role.rules.length, 3);
  assert.deepEqual(objects.readersRole, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRole',
    // Aggregated into view, edit and admin until P1.5 (multiuser-p1-no-aggregation.test.mjs).
    metadata:   { name: UI_AGG_READERS, labels: { app: UI_AGG_NAME } },
    rules: [{ apiGroups: [UI_AGG_GROUP], resources: ['workspaces', 'workspacestatuses'], verbs: ['get', 'list'] }],
  });
  const all = Object.values(objects).filter((o) => o && o.kind);

  assert.ok(!all.some((o) => o.roleRef?.name === UI_AGG_READERS), 'bound to no one of its own');
  assert.doesNotMatch(JSON.stringify(objects.readersRole), /watch|delete|create|"\*"/);
  // Installed with the other roles, kept current as they are, before the Deployment.
  const api = read('api.ts');
  const install = fnSlice(api, 'export async function ensureUiAggregatorApi(');

  assert.match(install, /await ensureVersioned\('rbac\.authorization\.k8s\.io\.clusterroles', null, UI_AGG_READERS, objects\.readersRole, 'rules', base\);/);
  assert.ok(install.indexOf('objects.scalersRole,') < install.indexOf('objects.readersRole,') && install.indexOf('objects.readersRole,') < install.indexOf('objects.deployment,'));
  assert.ok(install.indexOf('objects.role,') < install.indexOf('objects.deployment,'), 'the token\'s right lands with the Role, before the Deployment');
  // dev-api reviews the aggregator's token: create tokenreviews, in the key order the apiserver hands back.
  const devRules = fnSlice(api, 'export async function ensureWorkspaceApi(');

  assert.match(devRules, /\{ apiGroups: \['authentication\.k8s\.io'\], resources: \['tokenreviews'\], verbs: \['create'\] \},/);
  assert.ok(UI_AGG_SCALERS !== UI_AGG_READERS);
});

// ── dev-api ─────────────────────────────────────────────────────────────────────────────────────

test('dev-api asks the gate before any route, records the believed caller on the request, and counts who sent each request on /system/calls', () => {
  const server = read('dev-api/server.mjs');
  const handler = server.slice(server.indexOf('const server = http.createServer(async(req, res) => {'), server.indexOf("server.on('upgrade',"));
  const gate = handler.indexOf('const vouched = await callerIdentity.check(req.headers);');

  assert.ok(gate > 0 && gate < handler.indexOf('const eventStream = ') && gate < handler.indexOf('for (const [method, pattern, handler] of routes)'), 'before every route');
  assert.ok(handler.indexOf("if (req.method === 'OPTIONS')") < gate, 'a preflight carries no claim');
  // Since C4a the refusal says it was the gate's, so the aggregator knows no handler ran.
  assert.match(handler, /if \(!vouched\.ok\) \{\s+inboundCalls\.count\(`refused:\$\{ shape \}`\);\s+(?:\/\/[^\n]*\n\s+)*return send\(res, vouched\.status, \{ error: vouched\.reason, callerRefused: true \}\);\s+\}\s+req\.devCaller = vouched\.caller;\s+inboundCalls\.count\(`\$\{ vouched\.caller\?\.via \|\| 'direct' \}:\$\{ shape \}`\);/);
  assert.match(server, /import \{ callerIdentityGate \} from '\.\/caller-identity\.mjs';/);
  assert.match(server, /review: async\(token, audience\) => \(await k8s\('\/apis\/authentication\.k8s\.io\/v1\/tokenreviews', \{[\s\S]*?spec: \{ token, audiences: \[audience\] \}/);
  // Step 10 added the informer's counters after the gate's.
  // Step 10 added the informer's line, step 11 the renders, step 12 the lease and the writes passed on.
  assert.match(server, /return \{ \.\.\.outboundCalls\.report\(minutes\), inbound: inboundCalls\.report\(minutes\), callers: callerIdentity\.report\(\)(, informer: kube\.report\(\))?(, renders: renderReport\(\))?(, lease: holderLease\.report\(\), forwarded: writeForwards\.report\(\))?(, reviewAliases: reviewAliasReport\(\))?(, identity: identityBackfillReport\(\))?(, guard: routeGuard\.report\(\))?(, borrowed: (people\.report\(\)|\{ \.\.\.people\.report\(\), \.\.\.agentBorrowed\.report\(\) \}, borrowedWhere: agentBorrowed\.where\(\)))? \};/);
  // The shipped bundle carries the gate, and still none of the aggregator's code.
  const shipped = devApiSource();

  for (const name of ['function callerIdentityGate(', 'function callerIdentityDecode(', 'const inboundCalls = callCounter();']) {
    assert.ok(shipped.includes(name), name);
  }
  assert.ok(!shipped.includes('uiAgg'));
});

// ── The process, and the sizes ──────────────────────────────────────────────────────────────────

test('the process asks dev-api from the read routes alone: never its readiness, its clock or discovery', () => {
  const aggregator = read('ui-aggregator-api/aggregator.mjs');
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

  // Since multi-user N=41 the agent credential's writer asks too: GET /me/agent as the caller, before it writes.
  assert.equal((shipped.match(/devApi\.get\(/g) || []).length, 2, 'one call in uiAggRead, one in uiAggAgentCredentialPlace');
  assert.match(fnSlice(shipped, 'async function uiAggRead('), /await devApi\.get\(identity, read\.path\)/);
  assert.match(fnSlice(shipped, 'async function uiAggAgentCredentialPlace('), /await devApi\.get\(identity, '\/me\/agent'\)/);
  assert.match(aggregator, /const read = identity\.user \? uiAggReadTarget\(url\.pathname\) : null;/);
  assert.doesNotMatch(fnSlice(shipped, 'function uiAggReadiness('), /devApi/);
  for (const fn of ['async function run(', 'function tick(', 'async function syncTls(', 'async function listen(', 'function readiness(', 'function nextTickMs(']) {
    const body = nestedSlice(aggregator, fn);

    assert.ok(body.length > 20, fn);
    assert.doesNotMatch(body, /devApi/, fn);
  }
  // The token and the person are built in one place each; the process's apiserver client is unchanged.
  assert.equal((shipped.match(/serviceaccounts\/\$\{UI_AGG_NAME\}\/token|serviceaccounts\/\$\{ UI_AGG_NAME \}\/token/g) || []).length, 1);
  // The constant and the header it is put in, for a read and, since C4a, for a write, and since C5 for a stream.
  assert.equal((shipped.match(/x-dev-caller|UI_AGG_CALLER_HEADER\]/g) || []).length, 4, 'the constant and the headers it is put in');
  assert.match(read('ui-aggregator-api/server.mjs'), /devApi: {4}uiAggDevApiClient\(\{ kube \}\),/);
  assert.match(read('ui-aggregator-api/server.mjs'), /\.\.\.init,\n\s+headers: \{\n\s+authorization: {2}`Bearer \$\{ token\(\) \}`,/);
});

test('the size budgets hold: ui-aggregator-api under its budget as the PUT carries it, external-services-api under 350 KB, dev-api under its PUT budget and grown by the gate alone', () => {
  const shipped = (file, name) => {
    const s = read(file);

    return JSON.parse(s.slice(s.indexOf(`export const ${ name } = `) + `export const ${ name } = `.length, s.lastIndexOf(';')));
  };
  const aggSource = shipped('ui-aggregator-api.generated.ts', 'UI_AGG_SERVER');
  const extSource = shipped('ext-api.generated.ts', 'EXT_API_SERVER');
  const devSource = devApiSource();
  const agg = JSON.stringify({ 'server.mjs': aggSource, version: '0.0.0' }).length;
  const ext = JSON.stringify({ 'server.mjs': extSource, version: '0.0.0' }).length;
  const share = c3Share(devSource);

  // 70 KB since C4a, 80 KB since C4b, 92 KB since C5 (tests/ui-aggregator-api-size.test.mjs says why).
  assert.ok(agg - MU_P1.aggregator - MU_P2.aggregator < 92_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  assert.ok(ext < 350_000, `external-services-api is ${ ext }`);
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  assert.ok(share > 3_000 && share < 7_000, `C3's pieces of dev-api: ${ share } bytes`);
  // C4a's callers' writes and C4b's automation writes came after, measured out as this measures C3's
  // (tests/c4-share.mjs, tests/c4b-share.mjs).
  assert.ok(devSource.length - share - c4Share(devSource) - C4_SCATTERED - c4bShare(devSource) - C4B_SCATTERED - c5Share(devSource) - C5_SCATTERED - step9Share(devSource) - STEP9_SCATTERED - step10Share(devSource) - STEP10_SCATTERED - step11Share(devSource) - STEP11_SCATTERED - step12Share(devSource) - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED < C2_DEV_API + C3_SCATTERED, `dev-api ships at ${ devSource.length }, ${ share } of it C3's`);
  assert.ok(extSource.length - afterP5bExtShare(extSource) - AFTER_P5B_EXT_SCATTERED <= 143_846, 'external-services-api is as B4c left it, but for the review threads read');
  for (const name of ['function uiAggDevApiClient(', 'function uiAggCallerHeader(', 'async function uiAggRead(', 'function uiAggReadList(', 'function uiAggReadTarget(']) {
    assert.ok(aggSource.includes(name), name);
  }
});
