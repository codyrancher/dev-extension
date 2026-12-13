// Step C4a of the data-model refactor: the page's writes to dev-api go through ui-aggregator-api, which
// tells dev-api who the person is, and dev-api records them where each write is recorded
// (agents/docs/data-model/refactor-plan.md, "Step C").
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
  UI_AGG_DEV_API_WRITES, uiAggDevApiAllowed, uiAggDevApiTarget, uiAggDevApiWrite, uiAggDevApiRefusal,
} from '../ui-aggregator-api/dev-api-writes.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import { uiAggDevApiUrl, uiAggDevApiWriteOr, uiAggDevApiAbsent } from '../ui-aggregator-write.mjs';
import { callerIdentityGate } from '../dev-api/caller-identity.mjs';
import {
  callerWriteName, callerWriteStamp, callerWritePrefs, CALLER_WRITE_PREFS_BY,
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
import {
  pageFiles, ENCLOSING, NOT_A_NAME, pageWriteSites, EXCEPTIONS, SITES,
} from './page-write-sites.mjs';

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
  'X-Remote-User':                 'user-abc12',
  'X-Remote-Group':                ['system:authenticated', 'system:cattle:authenticated'],
  'X-Remote-Extra-Principalid':    ['local://user-abc12', 'github_user://583231'],
  'X-Remote-Extra-Username':       'admin',
  'X-Remote-Extra-Requesthost':    'rancher.example.com',
  'X-Remote-Extra-Requesttokenid': 'token-abcde',
};
const personAsSent = {
  username: 'user-abc12',
  groups:   ['system:authenticated', 'system:cattle:authenticated'],
  extra:    {
    principalid: ['local://user-abc12', 'github_user://583231'], username: ['admin'], requesthost: ['rancher.example.com'], requesttokenid: ['token-abcde'],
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

/** A ConfigMap store for dev-api's own apiserver client, as prefs-writes.mjs uses it. */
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
 * server.mjs marks it, `devCaller` on the request, step 13's prefs by key from the real prefs-writes.mjs
 * over one ConfigMap store in memory (C4a's whole-field PUT went in step 21, its stage store route in
 * step 10), and step 9's stage hold
 * over a stage store in memory; any other write is echoed. `answer(req, res, body)` replaces the
 * routes for a test that wants dev-api to say something else.
 */
async function fakeDevApi({ gate = callerIdentityGate({ review: reviewFake(), hash: (t) => `h:${ t }` }), answer = null } = {}) {
  const seen = [];
  const stages = {};
  const maps = configMaps();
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
  ['POST', '/workspaces/lte-c4/prepare'], ['POST', '/workspaces/lte-c4/review/deepen'], ['POST', '/workspaces/lte-c4/running'], ['POST', '/workspaces/lte-c4/rancher-token'], ['POST', '/workspaces/lte-c4/status/refresh'],
  // Since step 11: a tab's claim on a token's mint, and a workspace page saying it is shown.
  ['POST', '/workspaces/lte-c4/rancher-token/claim'], ['POST', '/workspaces/issue-c4/presence'],
  // Since step 14 a review's routes name its repository (`/my-work/pr/<owner>/<name>/<n>/...`), and its submit is one write.
  ['POST', '/my-work/pr/rancher/dashboard/19838/comments'], ['PUT', '/my-work/pr/rancher/dashboard/19838/comments/4'],
  ['DELETE', '/my-work/pr/harvester/harvester-ui-extension/19838/comments/4'], ['POST', '/my-work/pr/rancher/dashboard/19838/review-run'],
  ['POST', '/my-work/pr/rancher/dashboard/19838/upload'], ['PUT', '/my-work/pr/rancher/dashboard/19838/reply-drafts/9'],
  ['DELETE', '/my-work/pr/rancher/dashboard/19838/reply-drafts/9'], ['POST', '/my-work/pr/rancher/dashboard/19838/review/submit'], ['POST', '/my-work/pr/rancher/dashboard/19838/reply-drafts/send'], ['POST', '/my-work/pr/rancher/dashboard/19838/ci/rerun'], ['PUT', '/comment-style'], ['POST', '/my-work/queue/refresh'],
  ['PUT', '/my-work/dependabot/reviews/1201'], ['DELETE', '/my-work/dependabot/reviews/1201'], ['POST', '/my-work/jira/SURE-1234/apply'], ['POST', '/my-work/jira/SURE-1234/attach'],
  ['PUT', '/my-work/jira/SURE-1234/recommendation'], ['POST', '/my-work/jira/SURE-1234/recommendation/dismiss'], ['POST', '/my-work/jira/SURE-1234/run/triage'],
  ['POST', '/github/write'], ['POST', '/github/refresh'],
  ['POST', '/automations/events/poll'], ['PUT', '/automations/mutes'], ['PUT', '/automations/team'], ['POST', '/automations/runs/rabcdefghij12/stop'],
  ['POST', '/automations/review-mine/run'], ['DELETE', '/automations/review-mine/runs'], ['PUT', '/automations/review-mine'], ['DELETE', '/automations/review-mine'],
  ['POST', '/tools/lte-c4/dev-server'], ['POST', '/tools/lte-c4/dev-server/renew'], ['DELETE', '/tools/lte-c4/dev-server'],
  ['POST', '/vpn/login'], ['POST', '/vpn/logout'], ['POST', '/vpn/dismiss'], ['PUT', '/rancher-master'], ['DELETE', '/rancher-master'],
  // Since 2026-11-19 "not now" on the GitHub sign-in prompt, as on the VPN's.
  ['POST', '/github/signin/dismiss'],
  ['POST', '/github/signin/login'], ['POST', '/github/signin/otp'], ['POST', '/github/signin/cancel'],
  // Onboarding P3: the shared browser's sign-out, and a credential checked from the cluster before it is saved.
  ['POST', '/github/signin/signout'], ['POST', '/connections/check'],
  ['DELETE', '/browser/contexts/lte-pr-1'], ['DELETE', '/browser/tabs/0A1B2C3D4E5F60718293A4B5C6D7E8F9'],
  ['PUT', '/skills/my-pr-review'], ['POST', '/skills/my-pr-review/reset'], ['PUT', '/prompts/review'], ['DELETE', '/prompts/review'], ['PUT', '/actions'],
  // Since step 13 a person's preferences by key, in place of C4a's whole-field PUT.
  ['PATCH', '/prefs/github-user---583231'],
  ['POST', '/strata/notes'], ['PUT', '/strata/notes/n_1'], ['DELETE', '/strata/notes/n_1'], ['POST', '/strata/notes/n_1/restore'], ['POST', '/strata/notes/n_1/labels'],
  ['DELETE', '/strata/notes/n_1/labels/l_1'], ['POST', '/strata/notes/n_1/line-labels'], ['POST', '/strata/notes/n_1/images'], ['POST', '/strata/labels'],
  ['PUT', '/strata/labels/l_1'], ['DELETE', '/strata/labels/l_1'], ['DELETE', '/strata/line-labels/ll_1'], ['DELETE', '/strata/images/i_1'], ['POST', '/strata/backup'],
  // Since multi-user P2.13 a person's own copies under /me/, and an automation named by its owner. The routes above
  // without them stay the page's on a dev-api from before phase 2, which answers these 404.
  ['PATCH', '/me/secrets'], ['PUT', '/me/agent-defaults'], ['PUT', '/me/comment-style'], ['PUT', '/me/actions'], ['PUT', '/me/prompts/review'], ['DELETE', '/me/prompts/review'],
  ['PUT', '/me/skills/my-pr-review'], ['POST', '/me/skills/my-pr-review/reset'],
  ['PUT', '/automations/local---u-abc12/review-mine'], ['DELETE', '/automations/local---u-abc12/review-mine'], ['POST', '/automations/local---u-abc12/review-mine/run'],
  ['DELETE', '/automations/local---u-abc12/review-mine/runs'],
  // Since P2.13 part 3 the page's Finish the update: phase 2's steps by name, as GET /system/migrations lists them.
  ['POST', '/system/migrations/person-adopt/plan'], ['POST', '/system/migrations/owners/apply'], ['POST', '/system/migrations/automation-defs/restore'],
  // Since multi-user phase 3 the caller's own agent: its start and restart (P3.2, the page's start states in P3.11) and
  // its Rancher token (P3.5, credential.ts).
  ['POST', '/me/agent/start'], ['POST', '/me/agent/restart'], ['PUT', '/me/agent-credential'],
  // Multi-user phase 5: People & access API (P5.3).
  ['POST', '/people'], ['DELETE', '/people/u-abc'], ['POST', '/people/u-abc/restore'],
  ['POST', '/people/u-abc/stop-agent'], ['DELETE', '/people/u-abc/data'], ['DELETE', '/people/u-abc/old-copies/secrets'],
  ['PUT', '/people/group'], ['DELETE', '/people/group'],
  // Multi-user phase 6: project-scoped sharing notifications & unseen tracking (P6.4).
  ['POST', '/members/notify'], ['POST', '/workspaces/lte-c4/seen'],
  // Live hooks phase 2: private hooks CRUD, enable/disable, restore, status, and workspace.
  ['POST', '/me/hooks/workspace'], ['PUT', '/me/hooks/h-1'], ['DELETE', '/me/hooks/h-1'],
  ['POST', '/me/hooks/h-1/enable'], ['POST', '/me/hooks/h-1/disable'],
  // Live hooks phase 4: admin per-person hook disable/enable with required reason.
  ['POST', '/people/u-abc/hooks/disable'], ['POST', '/people/u-abc/hooks/enable'],
  ['POST', '/people/u-abc/hooks/h-1/disable'], ['POST', '/people/u-abc/hooks/h-1/enable'],
  ['POST', '/me/hooks/h-1/restore'], ['POST', '/me/hooks/h-1/status'],
];

/**
 * The samples above that dev-api does not serve yet: each is held to the allowlist now, and to dev-api's routes once its
 * route is there. One dev-api serves is taken out of here, so none waits for ever. P2.11 (builder A, wave 3) served the
 * last of the `/me/` writes, and P3.5's route (builder A, N=41) phase 3's agent token.
 */
const AWAITING_P2_11 = new Set([]);

/**
 * The writes a person sends dev-api from outside the page, which the allowlist also forwards since multi-user P1's
 * verification (handoffs/p1-verify-d.md): at enforce dev-api's service proxy refuses them (tests/multiuser-p1-aggregator-writes.test.mjs).
 */
const OUTSIDE_DEV_API_WRITES = [
  ['POST', '/system/migrations/grants/plan'], ['POST', '/system/migrations/grants/apply'], ['POST', '/system/migrations/grants/restore'],
  ['DELETE', '/conversations/agent-3/queue'], ['POST', '/browser/contexts/lte-pr-1'], ['POST', '/browser/contexts/lte-pr-1/reviewer-2'],
  ['POST', '/workspaces/lte-c4/address-feedback'],
  // Multi-user phase 5: /access/* aliases for People & access API.
  ['POST', '/access/users'], ['DELETE', '/access/users/u-abc'], ['POST', '/access/groups'], ['DELETE', '/access/groups/g-1'],
  // Live hooks phase 2: CLI/agent hook state, revert, and storage writes.
  ['POST', '/me/hooks/h-1/revert'], ['POST', '/me/hooks/h-1/state'], ['POST', '/me/hooks/h-1/storage'],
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
    name: 'devapis/proxy', singularName: '', namespaced: true, kind: 'DevAPIProxyOptions', verbs: ['create', 'delete', 'get', 'patch', 'update'],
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
    // Since P1.3 a read through the proxy is passed to dev-api (multiuser-p1-aggregator-get.test.mjs);
    // one outside dev-system is answered here, and dev-api is not asked.
    const get = await ask(state.port, ca, { at: `${ BASE }/namespaces/dev-x/devapis/workspaces/proxy/status`, method: 'GET' });

    assert.equal(get.status, 404);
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
  // Each entry is one the page uses, or since multi-user P1 one a person sends from outside it, so nothing is listed
  // that nobody writes.
  for (const entry of UI_AGG_DEV_API_WRITES) {
    assert.ok([...PAGE_DEV_API_WRITES, ...OUTSIDE_DEV_API_WRITES].some(([method, route]) => entry.methods.includes(method) && entry.pattern.test(route)), `${ entry.methods } ${ entry.pattern } is a write the page or a person makes`);
  }
  // And dev-api serves each, for that method: a review's keyed path by the number-only route its handler
  // serves it with (step 14, reviewDocKeyed).
  const routes = devApiRoutes();

  for (const [method, route] of [...PAGE_DEV_API_WRITES, ...OUTSIDE_DEV_API_WRITES]) {
    const served = reviewDocKeyed(route)?.path || route;
    const serves = routes.some((r) => r.method === method && r.pattern.test(served));

    if (AWAITING_P2_11.has(`${ method } ${ route }`)) {
      assert.ok(!serves, `dev-api serves ${ method } ${ route } now: take it out of AWAITING_P2_11`);
      continue;
    }
    assert.ok(serves, `dev-api serves ${ method } ${ route }`);
  }
  // What is not the page's to write through here: reads, the agents' own routes, dev-api's system
  // routes, routes the page does not use, and paths that only look like one.
  for (const [method, route] of [
    ['GET', '/registrar'], ['GET', '/conversations'], ['POST', '/registrar'], ['POST', '/system/calls'], ['POST', '/conversations/ring'],
    ['POST', '/conversations/agent-3/start/again'], ['POST', '/conversations/../system/calls'],
    // A dev-shell ticket is the agent pod's alone (multi-user P1.6a), never a person's through here.
    ['POST', '/workspaces/lte-c4/proofs'], ['PATCH', '/workspaces/lte-c4/role'], ['POST', '/workspaces/stages'], ['GET', '/workspaces/stages'],
    // Since step 9 the page holds one workspace's stage; the store's merge is an older page's, by the service proxy.
    ['PUT', '/workspaces/stages'], ['POST', '/workspaces/lte-c4/stage'], ['PUT', '/workspaces/lte-c4/stages'],
    ['POST', '/jira/rest/api/2/issue/SURE-1/transitions'], ['POST', '/agents/review-mine/trigger'], ['POST', '/vpn/request'], ['POST', '/github/signin/request'], ['PUT', '/focus/cards/x'],
    // The Focus document went with the Focus page.
    ['PUT', '/focus'],
    // Since step 13 an older tab's whole-field PUT of the preferences goes by the service proxy.
    ['PUT', '/prefs/github-user---583231'], ['PATCH', '/prefs/'], ['PATCH', '/prefs/Me'],
    // Multi-user P2.13: /me/ only for what the page writes there; the owner is read, never written.
    ['PUT', '/me/secrets'], ['PATCH', '/me/owner'], ['PUT', '/me'], ['PATCH', '/me/prefs'], ['PUT', '/me/automations/review-mine'], ['PUT', '/automations/Local/review-mine'],
    ['PUT', '/prefs/'], ['PUT', '/prefs/Me'], ['POST', '/strata/notes/n_1/labels/l_1/x'], ['DELETE', '/my-work/jira/changes'], ['POST', '/my-work/pr/1/review'],
    // Starting a review is a script's, keyed or not; a submit has its own path.
    ['POST', '/my-work/pr/rancher/dashboard/1/review'], ['POST', '/my-work/pr/rancher/dashboard/1/submit'],
  ]) {
    assert.ok(!uiAggDevApiAllowed(method, route), `${ method } ${ route } is not forwarded`);
  }
});

test('the path: devapis/<area>/proxy/<rest> in dev-system is dev-api\'s /<area>/<rest>; another namespace, a method it does not pass, a write not listed or no client is answered before dev-api is asked', async() => {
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
  // Since P1.3 a GET is not refused here: it is a read, which the aggregator passes through instead.
  assert.equal((await answer('HEAD', `${ DEVAPIS }/workspaces/proxy/lte-c4/running`)).status, 405);
  assert.equal(uiAggDevApiRefusal({ method: 'GET', target: uiAggDevApiTarget(`${ DEVAPIS }/system/proxy/calls`), devApi: never }), null);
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
    assert.equal(got.verdict.caller.username, 'user-abc12');
    assert.equal(got.verdict.caller.via, 'ui-aggregator-api');
    // Logged with who; counted without.
    assert.ok(lines.some((line) => /^for user-abc12: POST \/workspaces\/lte-c4\/running answered 200 in \d+ ms$/.test(line)), lines.join('\n'));
    const state = agg.status();

    assert.equal(state.forwarded.writes, 1);
    assert.deepEqual(state.forwarded.byStatus, { 200: 1 });
    assert.equal(state.forwarded.lastWrite.what, 'POST /workspaces/lte-c4/running');
    assert.ok(!JSON.stringify(state).includes('user-abc12'), '/status names no one');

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
  assert.equal(callerWriteName({ devCaller: { username: 'user-abc12', via: 'ui-aggregator-api' } }), 'user-abc12');
  assert.equal(callerWriteName({}), '');
  assert.deepEqual(callerWriteStamp({ stage: 'review', by: 'someone-else' }, 'user-abc12'), { stage: 'review', by: 'user-abc12' });
  assert.deepEqual(callerWriteStamp({ stage: 'review', by: 'someone-else' }, ''), { stage: 'review' }, 'nobody known: no name at all');
  // The stage records' merge (callerWriteStages, PUT /workspaces/stages) went in step 10, a release
  // after step 9's PUT /workspaces/<name>/stage took its place, and C4a's whole-field prefs PUT in step
  // 21, a release after step 13's PATCH. What is left here is how a preferences ConfigMap names its writer.
  const at = `/api/v1/namespaces/${ NS }/configmaps/dev-prefs-me`;
  const made = callerWritePrefs(null, { cli: 'agy' }, {
    namespace: NS, name: 'dev-prefs-me', owner: 'me', who: 'user-abc12',
  });

  assert.deepEqual(made.body.metadata, {
    namespace: NS, name: 'dev-prefs-me', labels: { 'dev.rancher.io/kind': 'prefs', 'dev.rancher.io/owner': 'me' }, annotations: { [CALLER_WRITE_PREFS_BY]: 'user-abc12' },
  });
  assert.deepEqual(callerWritePrefs({ ...made.body, metadata: { ...made.body.metadata, annotations: { other: 'kept', [CALLER_WRITE_PREFS_BY]: 'x' } } }, { defaultRancher: 'https://b' }, { who: '' }).body.metadata.annotations, { other: 'kept' }, 'a write by nobody known names nobody');
  assert.deepEqual(callerWritePrefs({ data: { 'prefs.json': 'not json' }, metadata: { name: 'dev-prefs-me' } }, { cli: 'agy' }, { who: '' }).prefs, { cli: 'agy' }, 'a stored text that does not parse is no preferences, as the page read it');

  // End to end: through the aggregator the person is recorded; by dev-api's service proxy, nobody.
  const devApi = await fakeDevApi();
  const { agg, port, ca } = await serving({ devApiUrl: devApi.url });

  try {
    // Since step 9 a stage is held through PUT /workspaces/<name>/stage; the store's merge is no
    // longer forwarded (an older page's goes by the service proxy, below).
    const held = await ask(port, ca, { at: `${ DEVAPIS }/workspaces/proxy/lte-c4/stage`, method: 'PUT', body: { stage: 'review', by: 'someone-else' } });

    assert.equal(held.status, 200);
    assert.equal(devApi.stages['lte-c4'].by, 'user-abc12');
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
    assert.equal(devApi.maps.objects.get(at).metadata.annotations[CALLER_WRITE_PREFS_BY], 'user-abc12');
    const direct = await fetch(`${ devApi.url }/prefs/me`, { method: 'PATCH', body: JSON.stringify({ ops: [{ op: 'set', path: 'cli', value: 'claude' }] }) });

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
  assert.equal(setupSummary({ name: 'lte-c4', by: 'user-abc12' }).by, 'user-abc12');
  assert.ok(!('by' in setupSummary({ name: 'lte-c4' })), 'nobody known: no name at all');
  assert.match(fnSlice(server, 'async function workspaceRequest('), /const record = live \? before : newSetup\(asked, \{ name, created, context: identityContext\(identityOf\(instance \|\| \{ name \}\)\) \}\);\n\s+const by = callerWriteName\(req\);\n\n[^\n]+\n\s+if \(by\) \{\n\s+record\.by = by;\n\s+\}/);
  // A comment submitted with a review, and the review's run (written to its repository's document since step 14).
  assert.match(server, /\['PUT', \/\^\\\/my-work\\\/pr\\\/\(\\d\+\)\\\/comments\\\/\(\\d\+\)\$\/, async\(m, url, body, req\) => \{[\s\S]*?const by = body\.submitted_at \? callerWriteName\(req\) : '';\n\n\s+if \(by\) \{\n\s+existing\.submitted_by = by;\n\s+\} else \{\n\s+delete existing\.submitted_by;/);
  assert.match(server, /\['POST', \/\^\\\/my-work\\\/pr\\\/\(\\d\+\)\\\/review-run\$\/, async\(m, url, body, req\) => \{[\s\S]*?\.\.\.\(callerWriteName\(req\) \? \{ by: callerWriteName\(req\) \} : \{\}\),\n(?:\s+\.\.\.\(req\?\.devPerson\?\.owner \? \{ owner: req\.devPerson\.owner \} : \{\}\),\n)?\s+\};\n\n\s+await writeReview\(repo, num, 'run\.json', run\);/);
  // The prefs route C4a added, and the stage store's merge beside it: the merge stayed a release after
  // step 9 for a page on an older release and went in step 10; the PUT stayed a release after step 13's
  // PATCH and went in step 21, with its spec. Step 13's writer by key (tests/refactor-step13.test.mjs) is
  // what is left, and records the writer with callerWritePrefs.
  // (P2.11's PUT under /prefs/ is a layout's, /prefs/<owner>/layout.)
  assert.doesNotMatch(server, /\['PUT', \/\^\\\/prefs\\\/\(\[a-z0-9\]\[a-z0-9\.-\]\{0,200\}\)\$\/|callerWrites\.prefs|callerWritesFor|operationId: 'writePrefs'/);
  assert.doesNotMatch(server, /\/\^\\\/workspaces\\\/stages\$\/|callerWrites\.stages|'\/workspaces\/stages': \{/);
  assert.match(server, /\nconst prefsWrites = prefsWritesFor\(\{\n[^\n]+\n\}\);\n\nconst routes = \[/);
  assert.match(fnSlice(server, 'async function writeDerivedStages('), /wsStatus\.stored = written\.merged;[\s\S]*return written\.merged;/);
  assert.match(server, /'\/prefs\/\{owner\}': \{\n\s+patch: \{\n\s+operationId: 'patchPrefs',/);
  // Shipped: the module inlined, and the aggregator's code still none of dev-api's.
  const shipped = devApiSource();

  assert.ok(!shipped.includes('function callerWriteStages('));
  assert.ok(!shipped.includes('function callerWritesFor('));
  for (const name of ['function callerWritePrefs(', "const CALLER_WRITE_PREFS_BY = 'dev.rancher.io/written-by';"]) {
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
    `import { uiAggDevApiUrl, uiAggDevApiWriteOr, uiAggDevApiReadOr, uiAggDevApiPlainUrl } from ${ JSON.stringify(pathToFileURL(path.join(pkg, 'ui-aggregator-write.mjs')).href) };`,
    `import { UI_AGG_ANSWERED_BY, UI_AGG_ANSWERED_HEADER } from ${ JSON.stringify(pathToFileURL(path.join(pkg, 'ui-aggregator-api', 'names.mjs')).href) };`,
    'type Json = any;',
    decl('COMING_BACK'), 'const RETRY_PAUSE_MS = [0];', decl('PROXIED_API'),
    /^export const UNPROVEN_MESSAGE = [^\n]+;$/m.exec(api)[0],
    'const csrfHeader = () => ({ \'X-Api-Csrf\': \'csrf\' });',
    'const notePageWrite = (write) => globalThis.devFetchRig.notes.push(write);',
    'const notePageRead = (read) => globalThis.devFetchRig.reads.push(read);',
    'const devApiReadsReady = async() => true;',
    'const noteRancherAnswer = (answer) => globalThis.devFetchRig.guard.push(answer);',
    // An administrator's page (admin-hold.mjs): nothing is held.
    'const holdForAdmin = async() => undefined;',
    'const fetch = (url, init) => globalThis.devFetchRig.fetch(url, init);',
    fnSlice(api, 'export async function devFetch(') + '\n}\n',
  ].join('\n'));
  const it = {
    notes: [], reads: [], calls: [], guard: [], answer: () => [200, {}],
  };

  globalThis.devFetchRig = {
    notes: it.notes,
    reads: it.reads,
    guard: it.guard,
    fetch: async(url, init) => {
      it.calls.push({ url, method: init.method || 'GET', body: init.body, headers: init.headers });
      const [status, body, headers = {}] = it.answer(url, init);

      return {
        ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async() => (typeof body === 'string' ? JSON.parse(body) : body),
      };
    },
  };
  const mod = await import(pathToFileURL(path.join(dir, 'devfetch.ts')).href);

  fs.rmSync(dir, { recursive: true, force: true });

  return { it, devFetch: mod.devFetch };
}

test('devFetch hands every answer\'s status and X-Api-Cattle-Auth to the session guard, which alone decides what a 401 is', async() => {
  const { it, devFetch } = await devFetchRig();

  // Rancher refusing the tab's session, on a read of Steve.
  it.answer = () => [401, { type: 'error', status: '401', message: 'Unauthorized 401: must authenticate' }, { 'x-api-cattle-auth': 'false' }];
  await assert.rejects(devFetch('/k8s/clusters/local/v1/configmaps/dev-system/dev-my-work'), (e) => e.status === 401);
  // GitHub refusing a token behind dev-api, with the session alive.
  it.answer = () => [401, { message: 'Bad credentials' }, { 'x-api-cattle-auth': 'true' }];
  await assert.rejects(devFetch(`${ SERVICE_PROXY }/my-work/dependabot/reviews`), (e) => e.status === 401);
  it.answer = () => [200, {}, { 'x-api-cattle-auth': 'true' }];
  await devFetch(`${ SERVICE_PROXY }/registrar`);
  assert.deepEqual(it.guard, [{ status: 401, cattleAuth: 'false' }, { status: 401, cattleAuth: 'true' }, { status: 200, cattleAuth: 'true' }]);
});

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
  reset(() => [403, { kind: 'Status', message: `devapis.${ UI_AGG_GROUP } "workspaces" is forbidden` }]);
  await assert.rejects(devFetch(`${ SERVICE_PROXY }/workspaces/lte-c4/running`, { method: 'POST', body: '{}' }), (e) => e.status === 403 && /forbidden/.test(e.message));
  assert.equal(it.calls.length, 1);
  // Not forwarded: a write to Steve or Norman, the aggregator's own scale, another cluster's dev-api. A read of
  // dev-api is, since P1.3 (multiuser-p1-page-reads.test.mjs).
  for (const [url, method] of [
    ['/k8s/clusters/local/v1/configmaps', 'POST'], ['/v3/tokens', 'POST'], ['/k8s/clusters/local/v1/configmaps', 'GET'],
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

  assert.match(devFetch, /const plain = direct \? path : uiAggDevApiPlainUrl\(path\);\n\s+const forward = direct \? null : uiAggDevApiUrl\(plain\);\n/);
  // The aggregator's URL is spelled when the request goes, and sent again once to a group chosen meanwhile (p1-verify-d4).
  assert.match(devFetch, /const viaAggregator = async\(\) => \{\n\s+const sent = uiAggDevApiUrl\(plain\)\?\.url \|\| '';\n\n\s+try \{\n\s+return await devFetch\(sent, \{ \.\.\.init, direct: true \}\);\n\s+\} catch \(e\) \{\n\s+const chosen = uiAggDevApiUrl\(plain\)\?\.url \|\| '';\n\n\s+if \(chosen && chosen !== sent\) \{\n\s+return devFetch\(chosen, \{ \.\.\.init, direct: true \}\);/);
  assert.match(devFetch, /if \(forward && write\) \{\n\s+return uiAggDevApiWriteOr\(\{\n\s+method: {8}String\(rest\.method\)\.toUpperCase\(\),\n\s+route: {9}forward\.route,\n(?:\s+\/\/[^\n]*\n)?\s+viaAggregator: async\(\) => \{\n\s+await devApiReadsReady\(\);\n\n\s+return viaAggregator\(\);\n\s+\},\n\s+viaFallback: \(\) => devFetch\(plain, \{ \.\.\.init, direct: true \}\),\n\s+note: {8}notePageWrite,/);
  // Since P1.3 the mark is the aggregator's header as well as dev-api's body.
  assert.match(devFetch, /const answeredBy = data\?\.\[UI_AGG_ANSWERED_BY\] \|\| resp\.headers\.get\(UI_AGG_ANSWERED_HEADER\);/);
  // Since multi-user R2 (P2.15) a 409's `finish` rides along too (multiuser-p2-gate), and since LH5.2 a 422's `fields` does too.
  assert.match(devFetch, /\{ status: resp\.status, (?:\.\.\.finish, )?(?:\.\.\.fields, )?\.\.\.\(answeredBy \? \{ \[UI_AGG_ANSWERED_BY\]: answeredBy \} : \{\}\) \}\);/);
  // Since step 13 the preferences are one PATCH by key through devFetch, and nothing writes them through
  // Steve: a whole field merged from a tab's copy is the lost update step 13 removed.
  const prefs = fnSlice(read('prefs.ts'), 'export async function patchPrefs(');

  // dev-api's one base URL since step 21 (api.ts, DEV_API).
  assert.match(read('prefs.ts'), /const DEV_API_PREFS = `\$\{ DEV_API \}\/prefs\/`;/);
  // Since multi-user P2.13 the place GET /me names (personDocPlace): the owner's key, the moved copy's or the old one's.
  assert.match(prefs, /await devFetch\(`\$\{ DEV_API_PREFS \}\$\{ place\.owner \}`, \{ method: 'PATCH', body: JSON\.stringify\(\{ ops \}\) \}\);/);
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
//
// The table of sites, and how they are found, are in page-write-sites.mjs: live dev Phase 2's test holds the
// same sites to the entry gate's rule.

/** How a function reaches dev-api: one of the page's dev-api helpers, each of which is devFetch to dev-api's service proxy. */
const DEV_API_ROAD = /\b(?:devApi|api|call|conversationApi|writeGithub|gh|rest)(?:<[^>]*>)?\(|DEV_API|SETTINGS_PATH|devApiUrl|strataPath|proxy\/prefs\//;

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
    // Vue component methods are indented and close with `<indent>},` rather than column-0 `}`.
    const lineStart = text.lastIndexOf('\n', at) + 1;
    const indent = /^(\s*)/.exec(text.slice(lineStart))[1];
    const closeAt = indent ? text.indexOf(`\n${ indent }},`, at) : text.indexOf('\n}\n', at);
    const body = text.slice(at, closeAt >= 0 ? closeAt + indent.length + 2 : text.indexOf('\n}\n', at) + 2);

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
  // writeInstanceValues since multi-user P1.7 (multiuser-p1-values-page.test.mjs); saveSecrets not since P3.5; writeSecret not since P3.13.
  assert.deepEqual(by('aggregator'), [
    'api.ts:setCloudCredentialPropagate', 'api.ts:writeInstanceValues', 'apps.ts:deleteInstance', 'apps.ts:deleteWorkspaceInstance', 'apps.ts:removeInstallation',
    'ranchers.ts:deleteRancherInstance', 'ranchers.ts:storeAgentBearer', 'ui-aggregator.ts:scaleWorkspace',
  ]);
  // Every route a dev-api site writes is one the aggregator forwards (the samples above stand for them);
  // C4b added an automation's save and removal, step 11 a token's claim and a workspace page's presence,
  // step 14 a review's submit; the Focus page's removal took its document's PUT out; Edit actions' Save (2026-12-01).
  assert.equal(PAGE_DEV_API_WRITES.length, 128, "and the GitHub sign-in prompt's not now since 2026-11-19, its sign-in, code and cancel, closing a browser context or a tab, the drafted replies sent together, CI's rerun by dev-api, onboarding P3's sign-out of the shared browser and credential check, the action buttons' document, and multi-user P2.13's eight writes under /me/, four by an automation's owner, and Finish's three, and phase 3's own agent's start, restart and token, and the Review tab's deepening under a setup proof, and phase 5's eight People & access writes, and phase 6's two member/seen writes, and live hooks phase 2's seven private hooks writes, and live hooks phase 4's four admin hooks writes");
});

// ── RBAC ────────────────────────────────────────────────────────────────────────────────────────

test('the RBAC: writing through devapis/proxy is bound to no one (aggregated into edit and admin until P1.5); the process gains no right', () => {
  const objects = uiAggregatorObjects({ namespace: NS });

  assert.deepEqual(objects.writersRole, {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind:       'ClusterRole',
    // Aggregated into edit and admin until P1.5 (multiuser-p1-no-aggregation.test.mjs).
    metadata:   { name: UI_AGG_WRITERS, labels: { app: UI_AGG_NAME } },
    rules: [{ apiGroups: [UI_AGG_GROUP], resources: ['devapis/proxy'], verbs: ['get', 'create', 'update', 'patch', 'delete'] }],
  });
  assert.equal(UI_AGG_WRITERS, 'ui-aggregator-api-devapis-writers');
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
  assert.match(fnSlice(shipped, 'function uiAggDevApiWrite('), /\}\) \|\| devApi\.write\(identity, \{/);
  assert.match(read('ui-aggregator-api/aggregator.mjs'), /const write = identity\.user \? uiAggDevApiTarget\(url\.pathname\) : null;/);
  for (const name of ['function uiAggDevApiWrite(', 'function uiAggDevApiTarget(', 'function uiAggDevApiAllowed(', 'async function write(', 'async function forwardRoute(']) {
    assert.ok(shipped.includes(name), name);
  }
  // ui-aggregator-api: 70 KB since C4a, 80 KB since C4b and 92 KB since C5 (tests/ui-aggregator-api-size.test.mjs says
  // why); C3 left it at 53,216.
  assert.ok(agg - MU_P1.aggregator - MU_P2.aggregator < 92_000 && agg > 60_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  // dev-api: under its PUT budget, and grown by C4a's pieces alone (tests/c4-share.mjs).
  const devSource = devApiSource();
  const share = c4Share(devSource);

  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  // Step 10 took the stage store's route, its spec and its half of the module out of C4a's pieces, and
  // step 21 its prefs PUT, the instance it was made from and its spec.
  assert.ok(share > 1_000 && share < 8_000, `C4a's pieces of dev-api: ${ share } bytes`);
  // C4b's automation writes came after, measured out as this measures C4a's (tests/c4b-share.mjs).
  assert.ok(devSource.length - share - C4_SCATTERED - c4bShare(devSource) - C4B_SCATTERED - c5Share(devSource) - C5_SCATTERED - step9Share(devSource) - STEP9_SCATTERED - step10Share(devSource) - STEP10_SCATTERED - step11Share(devSource) - STEP11_SCATTERED - step12Share(devSource) - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= C3_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it C4a's`);
  // external-services-api is as B4c left it.
  const ext = read('ext-api.generated.ts');
  const extSource = JSON.parse(ext.slice(ext.indexOf('= "') + 2, ext.lastIndexOf('";') + 1));

  // But for the review threads read (tests/after-p5b-share.mjs).
  assert.ok(extSource.length - afterP5bExtShare(extSource) - AFTER_P5B_EXT_SCATTERED <= 143_846);
});
