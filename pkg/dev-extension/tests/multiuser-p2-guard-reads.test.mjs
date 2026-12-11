// Multi-user phase 2, the guard's finding before R1's ship (reviews/phase2-verify-pm.md, "Before the ship", item 5).
// With phase 1's guard in report mode, the person's Rancher counted reads of `/agents-api/sessions`, `/origins`,
// `/report` and `/project-sessions` from Rancher's service proxy: callers dev-api cannot name, which R1's enforce
// refuses. pod-state.ts made them. It took the byte helper's road (uiAggDevApiLoadUrl), which goes through
// ui-aggregator-api only once another read on the page has found the aggregator, and the agent drawer, or a
// workspace's rail between its other reads, had made none. Every pod-state read now takes devFetch's road for a
// read (uiAggDevApiResponse): through the aggregator from the first read, and by the service proxy only when the
// aggregator is not there for reads.
//
// What is checked, with pod-state.ts as it ships over the real road module:
//   - on a page that has made no other read, the drawer's reads and the rail's go through the aggregator and none
//     by the service proxy, and the page's road is the aggregator's after them;
//   - an aggregator released before P1.3 (405 to a GET) still gets the read served, by the service proxy, and the
//     page stays on that road; dev-api's own 404 and Rancher's 401 through the aggregator are shown, never sent
//     again by the service proxy;
//   - uiAggDevApiResponse itself: dev-api's mark in the header or in the body, the group spelled when the read
//     goes, another cluster's URL fetched as it is, and a network failure thrown;
//   - api.ts hands it devFetch's wait for the group and its note, and no page module fetches a byte helper's URL.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { uiAggReadRoad, uiAggDevApiLoadUrl, uiAggDevApiResponse } from '../ui-aggregator-write.mjs';
import {
  UI_AGG_ANSWERED_BY, UI_AGG_ANSWERED_HEADER, UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL, UI_AGG_VERSION, uiAggUseGroup,
} from '../ui-aggregator-api/names.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const real = (file) => pathToFileURL(path.join(PKG, file)).href;
const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
const devapis = (group = UI_AGG_GROUP_FIRST) => `/k8s/clusters/local/apis/${ group }/${ UI_AGG_VERSION }/namespaces/dev-system/devapis/agents-api/proxy`;
const realFetch = globalThis.fetch;

/** Which road a URL the page asked for is on. */
const road = (url) => (url.startsWith(`${ devapis() }/`) ? 'aggregator' : url.startsWith(`${ DEV_API }/agents-api/`) ? 'proxy' : url);
const fresh = () => Object.assign(uiAggReadRoad, { state: 'unknown', why: '' });

// pod-state.ts over a page API whose two roads are the real module's: the byte helper (the road it took before this
// fix, so the test runs against either) and devFetch's road for a read, with its notes kept.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-guard-reads-'));

fs.writeFileSync(path.join(dir, 'api-stub.mjs'), `
import { uiAggDevApiLoadUrl, uiAggDevApiResponse } from '${ real('ui-aggregator-write.mjs') }';
export const DEV_API = '${ DEV_API }';
export const devApiLoadUrl = (url) => uiAggDevApiLoadUrl(url);
export const devApiResponse = (url, init) => uiAggDevApiResponse(url, init, { ready: async() => true, note: (n) => globalThis.p2GuardReads.notes.push(n) });
`);
fs.writeFileSync(path.join(dir, 'page-calls-stub.mjs'), 'export function notePageStream() {}\n');
fs.writeFileSync(path.join(dir, 'session-guard-stub.mjs'), 'export function noteRancherAnswer() {}\n');
fs.writeFileSync(path.join(dir, 'pod-state.ts'), read('pod-state.ts')
  .replace(/from '\.\/api'/, "from './api-stub.mjs'")
  .replace(/from '\.\/page-calls'/, "from './page-calls-stub.mjs'")
  .replace(/from '\.\/session-guard'/, "from './session-guard-stub.mjs'")
  .replace(/from '\.\/ui-aggregator-stream\.mjs'/, `from '${ real('ui-aggregator-stream.mjs') }'`));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** pod-state.ts loaded fresh, so no read of another test's page is remembered. */
const load = (name) => import(`${ pathToFileURL(path.join(dir, 'pod-state.ts')).href }?${ name }`);

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
/** agents-api's answer as dev-api passes it on, by either road. */
const text = (t) => json(200, {
  version: 3, ok: true, text: t, age: 0,
}, { 'x-state-api': '3' });
/** What R1's dev-api answers a caller it cannot name, at enforce. */
const unproven = () => json(401, { error: 'Not proven.', unproven: true });

/**
 * The cluster: the aggregator answers as `aggregator(route)` says, and dev-api's service proxy as `proxy(route)`, which
 * by default is R1's refusal. The agents' event stream is C5's road and not this one's (refactor-stepC5.test.mjs): it
 * is refused and not kept.
 */
function network({ aggregator = (route) => text(`aggregator ${ route }`), proxy = unproven } = {}) {
  const net = { asked: [], notes: [], aggregator, proxy };

  globalThis.p2GuardReads = net;
  globalThis.fetch = async(url) => {
    const at = String(url);

    if (at.includes('/agents-api/stream')) {
      return json(503, { error: 'not in this test' });
    }
    net.asked.push(at);
    const route = at.replace(/\?.*$/, '').replace(/^.*\/agents-api(\/proxy)?/, '');

    if (at.startsWith(`${ devapis() }/`)) {
      return net.aggregator(route);
    }
    if (at.startsWith(`${ DEV_API }/agents-api/`)) {
      return net.proxy(route);
    }

    return json(404, { error: `nothing at ${ at }` });
  };

  return net;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  uiAggUseGroup(UI_AGG_GROUP_FIRST);
  fresh();
});

test('a page that has made no other read: the drawer\'s reads and the rail\'s go through ui-aggregator-api, none by the service proxy', async() => {
  fresh();
  const net = network();
  const mod = await load('first');

  try {
    // The drawer opening (agent.ts: agentSessions and sessionOrigins), then a workspace's rail (conversations.ts:
    // latestAgentReport and listConversations), the four routes the guard counted.
    const reads = ['/sessions', '/origins', `/report?workdir=${ encodeURIComponent('/workspaces/ws-one/dashboard') }`, '/project-sessions?project=ws-one'];

    for (const at of reads) {
      assert.equal(await mod.podStateText(at), `aggregator ${ at.split('?')[0] }`, at);
    }
    assert.deepEqual(net.asked.map(road), ['aggregator', 'aggregator', 'aggregator', 'aggregator'], net.asked.join('\n'));
    assert.equal(net.asked[2], `${ devapis() }/report?workdir=${ encodeURIComponent('/workspaces/ws-one/dashboard') }`, 'the query goes with it');
    // Noted as devFetch's reads are, so window.__devCalls.reads() lists them.
    assert.deepEqual(net.notes.map((n) => `${ n.resource } ${ n.path } ${ n.status }`), [
      'GET /agents-api/sessions ui-aggregator-api 200',
      'GET /agents-api/origins ui-aggregator-api 200',
      'GET /agents-api/report ui-aggregator-api 200',
      'GET /agents-api/project-sessions ui-aggregator-api 200',
    ]);
    // And the page's road is the aggregator's from here: its pictures and media load through it too.
    assert.equal(uiAggReadRoad.state, 'aggregator');
    assert.match(uiAggDevApiLoadUrl(`${ DEV_API }/workspace/ws-one/media`), /\/devapis\/workspace\/proxy\/ws-one\/media$/);
  } finally {
    mod.resetPodState();
  }
});

test('an aggregator from before P1.3 still gets the read served, by the service proxy, and the page stays there', async() => {
  fresh();
  // A GET on devapis/proxy is 405 there, nobody's mark on it; the service proxy serves a dev-api that is not enforcing.
  const net = network({ aggregator: () => json(405, { kind: 'Status', code: 405 }), proxy: (route) => text(`proxy ${ route }`) });
  const mod = await load('old-aggregator');

  try {
    assert.equal(await mod.podStateText('/sessions'), 'proxy /sessions');
    assert.deepEqual(net.asked.map(road), ['aggregator', 'proxy']);
    assert.equal(uiAggReadRoad.state, 'absent');
    // Held there for the page's life, without asking the aggregator again.
    assert.equal(await mod.podStateText('/origins'), 'proxy /origins');
    assert.deepEqual(net.asked.map(road), ['aggregator', 'proxy', 'proxy']);
  } finally {
    mod.resetPodState();
  }
});

test('dev-api\'s own answer through the aggregator, and Rancher refusing the tab, are shown and never sent again by the service proxy', async() => {
  fresh();
  const net = network({ proxy: (route) => text(`proxy ${ route }`) });
  const mod = await load('answered');

  try {
    // agents-api not serving a route: dev-api's 404, marked in the header and the body as the aggregator marks it.
    net.aggregator = () => json(404, {
      version: 3, ok: false, error: 'No such path.', [UI_AGG_ANSWERED_BY]: 'dev-api',
    }, { [UI_AGG_ANSWERED_HEADER]: 'dev-api' });
    await assert.rejects(mod.podStateText('/commands'), /agents-api does not serve \/commands yet/);
    // dev-api not passing a route through: its own 404, no version, marked in the header only.
    net.aggregator = () => json(404, { error: 'No such route.' }, { [UI_AGG_ANSWERED_HEADER]: 'dev-api' });
    await assert.rejects(mod.podStateText('/options'), /dev-api does not pass \/options through/);
    // The same, marked in the body only.
    net.aggregator = () => json(404, { error: 'No such route.', [UI_AGG_ANSWERED_BY]: 'dev-api' });
    await assert.rejects(mod.podStateText('/tools'), /dev-api does not pass \/tools through/);
    assert.deepEqual(net.asked.map(road), ['aggregator', 'aggregator', 'aggregator']);
    assert.equal(uiAggReadRoad.state, 'aggregator', 'dev-api answered there');

    // Rancher refusing the tab's session before the aggregator: asked once more, by the same road, then said.
    fresh();
    net.asked.length = 0;
    net.aggregator = () => json(401, { kind: 'Status', code: 401 });
    await assert.rejects(mod.podStateText('/chat?id=one'), /Rancher did not accept this tab's session/);
    assert.deepEqual(net.asked.map(road), ['aggregator', 'aggregator']);
  } finally {
    mod.resetPodState();
  }
});

test('uiAggDevApiResponse: the group is spelled when the read goes, another cluster is fetched as it is, a network failure is thrown', async() => {
  const asked = [];
  const fetchFn = async(url) => {
    asked.push(String(url));

    return text('fine');
  };

  // The group chosen while the read waited for it (install-names.ts), as devFetch's reads do.
  fresh();
  const neutral = await uiAggDevApiResponse(`${ DEV_API }/agents-api/sessions`, {}, {
    fetchFn,
    ready: async() => {
      uiAggUseGroup(UI_AGG_GROUP_NEUTRAL);

      return true;
    },
  });

  assert.equal(neutral.status, 200);
  assert.deepEqual(asked, [`${ devapis(UI_AGG_GROUP_NEUTRAL) }/sessions`]);
  uiAggUseGroup(UI_AGG_GROUP_FIRST);

  // Until the group is known, by the service proxy, as devFetch's reads go.
  fresh();
  asked.length = 0;
  await uiAggDevApiResponse(`${ DEV_API }/agents-api/sessions`, {}, { fetchFn, ready: async() => false });
  assert.deepEqual(asked, [`${ DEV_API }/agents-api/sessions`]);
  assert.equal(uiAggReadRoad.state, 'unknown');

  // A URL already in the aggregator's form is taken back and sent by the road chosen here.
  asked.length = 0;
  await uiAggDevApiResponse(`${ devapis() }/origins`, {}, { fetchFn });
  assert.deepEqual(asked, [`${ devapis() }/origins`]);

  // Another cluster's dev-api has no aggregator in front of it here.
  fresh();
  asked.length = 0;
  const other = '/k8s/clusters/c-m-other/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/agents-api/sessions';

  await uiAggDevApiResponse(other, {}, { fetchFn });
  assert.deepEqual(asked, [other]);
  assert.equal(uiAggReadRoad.state, 'unknown');

  // A network failure says nothing of the aggregator: thrown, not sent by the other road.
  asked.length = 0;
  await assert.rejects(uiAggDevApiResponse(`${ DEV_API }/agents-api/sessions`, {}, {
    fetchFn: async(url) => {
      asked.push(String(url));
      throw new TypeError('Failed to fetch');
    },
  }), /Failed to fetch/);
  assert.equal(asked.length, 1);
});

test('the page hands the read devFetch\'s wait and note, and no page module fetches a URL the byte helper built', () => {
  const api = read('api.ts');
  const start = api.indexOf('export function devApiResponse(');

  assert.ok(start > 0);
  assert.match(api.slice(start, api.indexOf('\n}\n', start)), /return uiAggDevApiResponse\(url, init, \{ ready: devApiReadsReady, note: notePageRead \}\);/);
  assert.match(read('pod-state.ts'), /^import \{ DEV_API, devApiResponse \} from '\.\/api';$/m);

  // A byte helper's URL waits for another read to find the aggregator, and nothing falls back for it: a read a
  // module makes itself goes by devFetch or devApiResponse.
  const skip = /(^|\/)(node_modules|\.shell|tests|dist|dist-pkg|e2e|dev-api|ext-api|ui-aggregator-api|seed|agent-seed|scripts)(\/|$)|\.generated\.ts$/;
  const found = fs.readdirSync(PKG, { recursive: true })
    .map(String)
    .filter((f) => !skip.test(f) && /\.(ts|mjs|js|vue)$/.test(f))
    .filter((f) => /\bfetch\(\s*(devApiLoadUrl|devApiUrl|uiAggDevApiLoadUrl)\(/.test(read(f)));

  assert.deepEqual(found, []);
});
