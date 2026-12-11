// The browser's client for the agent pod's service, agents-api, run for real with node's type
// stripping against a fake network. Since step A3 it reaches the service through dev-api's
// pass-through and never through the pods proxy, and starts or replaces nothing: what is pinned is
// that the version is read before the status, that a 404 costs one route and not the service, and
// that a service that cannot answer is asked rarely - since being wrong about any of them means
// more exec, not less.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-state-'));

// Only dev-api's base URL (api.ts' DEV_API since step 21): an exec, or a pod lookup, would be a name this
// stub does not have.
fs.writeFileSync(path.join(dir, 'api-stub.mjs'), `
export const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
export const devApiResponse = (url, init) => fetch(url, init);
`);
// Since step C5 the stream opens through ui-aggregator-api first (the real road module, taken from the
// package), and notes which road it took (a stub that keeps the notes).
fs.writeFileSync(path.join(dir, 'page-calls-stub.mjs'), `
export const streamNotes = [];
export function notePageStream(note) { streamNotes.push(note); }
`);
// What a refused read hands the session guard (session-guard.ts), kept for the 401 test.
fs.writeFileSync(path.join(dir, 'session-guard-stub.mjs'), `
export const guardNotes = [];
export function noteRancherAnswer(answer) { guardNotes.push(answer); }
`);
fs.writeFileSync(path.join(dir, 'pod-state.ts'), fs.readFileSync(path.join(PKG, 'pod-state.ts'), 'utf8')
  .replace(/from '\.\/api'/, "from './api-stub.mjs'")
  .replace(/from '\.\/page-calls'/, "from './page-calls-stub.mjs'")
  .replace(/from '\.\/session-guard'/, "from './session-guard-stub.mjs'")
  .replace(/from '\.\/ui-aggregator-stream\.mjs'/, `from '${ pathToFileURL(path.join(PKG, 'ui-aggregator-stream.mjs')).href }'`));

const { podStateText, podFeedState, resetPodState, PodStateUnavailable, forgetPushedLists } = await import(pathToFileURL(path.join(dir, 'pod-state.ts')).href);
const { guardNotes } = await import(pathToFileURL(path.join(dir, 'session-guard-stub.mjs')).href);

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const PASS = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/agents-api';
const realFetch = globalThis.fetch;
const realNow = Date.now;
let clock;

/** agents-api's answer as dev-api passes it on: the version in the header and in the body. */
const service = (status, body, version = 3) => new Response(JSON.stringify({ version, ...body }), { status, headers: { 'x-state-api': String(version) } });
/** One of dev-api's own: no version anywhere. */
const devApi = (status, body = { error: 'No.' }) => new Response(JSON.stringify(body), { status });
const text = (t) => service(200, { ok: true, text: t, age: 0 });

/** A dev-api in front of a service that serves `serves`. Every URL asked for is kept. */
function network({ serves = ['/sessions', '/origins'] } = {}) {
  const it = { serves: new Set(serves), asked: [] };

  globalThis.fetch = async(url) => {
    it.asked.push(String(url));
    const at = String(url).slice(PASS.length).split('?')[0];

    if (!String(url).startsWith(PASS)) {
      return devApi(404);
    }

    return it.serves.has(at) ? text(`from ${ at }`) : service(404, { error: 'No such path.' });
  };

  return it;
}

/** Whether this read came over HTTP. */
async function viaHttp(route) {
  try {
    await podStateText(route);

    return true;
  } catch (e) {
    assert.ok(e instanceof PodStateUnavailable, `only ever PodStateUnavailable, got ${ e }`);

    return false;
  }
}

afterEach(() => {
  resetPodState();
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

function fakeClock() {
  clock = 1_000_000;
  Date.now = () => clock;
}

test('a read goes to dev-api\'s pass-through, with no token and no pod in it', async() => {
  const it = network();
  let headers;
  const fetched = globalThis.fetch;

  globalThis.fetch = async(url, init) => {
    headers = init?.headers;

    return fetched(url, init);
  };

  assert.equal(await podStateText('/sessions'), 'from /sessions');
  assert.deepEqual(it.asked, [`${ PASS }/sessions`]);
  assert.doesNotMatch(it.asked[0], /\/pods\/|8111/);
  assert.equal(headers['x-state-token'], undefined, 'dev-api holds the token');
});

test('a route the service does not serve costs that route, not the service, and is asked again later', async() => {
  fakeClock();
  const it = network();

  assert.equal(await viaHttp('/chat?id=a&off=1'), false);
  assert.equal(await viaHttp('/sessions'), true, 'everything else stays on HTTP');
  const asked = it.asked.length;

  assert.equal(await viaHttp('/chat?id=a&off=2'), false, 'the route, whatever its arguments');
  assert.equal(it.asked.length, asked, 'without a request');

  it.serves.add('/chat');
  clock += 61_000;
  assert.equal(await viaHttp('/chat?id=a&off=3'), true, 'dev-api replaced the service, and the route is back');
});

test('the version is read before the status: dev-api\'s own 404 is a route it does not pass, not the service gone', async() => {
  fakeClock();
  network();
  const fetched = globalThis.fetch;

  // A dev-api from before the pass-through: every route is its own 404, with no version.
  globalThis.fetch = async(url) => (String(url).includes('/origins') ? devApi(404, { error: 'No such path.' }) : fetched(url));
  await assert.rejects(podStateText('/origins'), /dev-api does not pass \/origins through/);
  assert.equal(await viaHttp('/sessions'), true, 'the circuit stayed closed');

  globalThis.fetch = fetched;
  await assert.rejects(podStateText('/chat'), /agents-api does not serve \/chat yet/);
});

test('a service of another version is not believed, whatever its status says, and is left alone for the cooldown', async() => {
  fakeClock();
  const it = network();

  globalThis.fetch = async(url) => {
    it.asked.push(String(url));

    return service(200, { ok: true, text: 'shaped differently', age: 0 }, 2);
  };
  await assert.rejects(podStateText('/sessions'), /speaks version 2, this page wants 3/);
  const asked = it.asked.length;

  assert.equal(await viaHttp('/origins'), false, 'every read goes to exec');
  assert.equal(it.asked.length, asked, 'without a request');

  // dev-api has replaced it: after the cooldown, one more try, and it is believed.
  globalThis.fetch = async(url) => text(`now ${ url.slice(PASS.length) }`);
  clock += 61_000;
  assert.equal(await podStateText('/origins'), 'now /origins');
});

test('the version in the header counts when the body has none, and a body\'s counts when there is no header', async() => {
  network();
  globalThis.fetch = async() => new Response(JSON.stringify({ ok: true, text: 'x', age: 0 }), { status: 200, headers: { 'x-state-api': '4' } });
  await assert.rejects(podStateText('/sessions'), /speaks version 4/);

  resetPodState();
  globalThis.fetch = async() => new Response(JSON.stringify({
    version: 4, ok: true, text: 'x', age: 0
  }), { status: 200 });
  await assert.rejects(podStateText('/sessions'), /speaks version 4/);
});

test('dev-api or agents-api not answering opens the circuit, and nothing is asked until it closes', async() => {
  fakeClock();
  const it = network();
  const fetched = globalThis.fetch;

  globalThis.fetch = async(url) => {
    it.asked.push(String(url));

    return devApi(502, { error: 'agents-api did not answer (ECONNREFUSED)' });
  };
  await assert.rejects(podStateText('/sessions'), /dev-api answered 502: agents-api did not answer/);
  const asked = it.asked.length;

  assert.equal(await viaHttp('/sessions'), false);
  assert.equal(await viaHttp('/origins'), false);
  assert.equal(it.asked.length, asked, 'left alone for the cooldown');

  globalThis.fetch = fetched;
  clock += 61_000;
  assert.equal(await viaHttp('/sessions'), true);

  globalThis.fetch = async() => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(podStateText('/origins'), /dev-api could not be reached/);
});

test('a request that never reached dev-api is tried again in a second, then two, then every four; an answer starts it over (2026-12-03)', async() => {
  fakeClock();
  const it = network();
  const fetched = globalThis.fetch;
  let unreachable = true;

  // A phone's tab back from the background, its network not up yet: fetch throws, as Chrome's "Failed to fetch".
  globalThis.fetch = async(url) => {
    if (unreachable) {
      it.asked.push(String(url));
      throw new TypeError('Failed to fetch');
    }

    return fetched(url);
  };
  await assert.rejects(podStateText('/sessions'), /dev-api could not be reached: Failed to fetch/);
  let asked = it.asked.length;

  clock += 900;
  assert.equal(await viaHttp('/sessions'), false);
  assert.equal(it.asked.length, asked, 'left alone for a second, not ten');
  clock += 200;
  assert.equal(await viaHttp('/sessions'), false, 'tried again after a second');
  assert.equal(it.asked.length, ++asked);
  clock += 1_500;
  assert.equal(await viaHttp('/sessions'), false);
  assert.equal(it.asked.length, asked, 'two seconds after the second');
  clock += 600;
  assert.equal(await viaHttp('/sessions'), false);
  assert.equal(it.asked.length, ++asked);
  // However long it goes on, asked again every four seconds: a request that never arrives costs dev-api nothing.
  for (let i = 0; i < 6; i++) {
    clock += 4_000;
    await viaHttp('/sessions');
  }
  asked = it.asked.length;
  clock += 3_900;
  assert.equal(await viaHttp('/sessions'), false);
  assert.equal(it.asked.length, asked, 'left alone for four seconds');
  clock += 100;
  assert.equal(await viaHttp('/sessions'), false);
  assert.equal(it.asked.length, asked + 1, 'and asked again after them');
  unreachable = false;
  clock += 4_000;
  assert.equal(await viaHttp('/sessions'), true, 'reached, and read');
  unreachable = true;
  await assert.rejects(podStateText('/sessions'), /could not be reached/);
  asked = it.asked.length;
  clock += 1_100;
  assert.equal(await viaHttp('/sessions'), false);
  assert.equal(it.asked.length, asked + 1, 'an answer between starts the count again: a second');
});

test('a 401 is asked once more, quietly; one that stays is said for whose it is, never as "dev-api answered 401"', async() => {
  const it = network();
  let refusals = 1;

  globalThis.fetch = async(url) => {
    it.asked.push(String(url));
    if (refusals-- > 0) {
      // Rancher's cluster proxy refusing the tab's session: a Kubernetes Status, no version, X-Api-Cattle-Auth false.
      return new Response(JSON.stringify({ kind: 'Status', status: 'Failure', message: 'Unauthorized', reason: 'Unauthorized', code: 401 }), { status: 401, headers: { 'x-api-cattle-auth': 'false' } });
    }

    return text('read after all');
  };
  guardNotes.length = 0;
  assert.equal(await podStateText('/sessions'), 'read after all', 'a session renewed in a moment is read, and nothing is said');
  assert.equal(it.asked.length, 2);
  assert.deepEqual(guardNotes, [], 'a refusal its second ask got past is not the session guard\'s');

  resetPodState();
  refusals = 2;
  await assert.rejects(podStateText('/sessions'), (e) => e instanceof PodStateUnavailable && /^Rancher did not accept this tab's session/.test(e.message) && !/dev-api answered 401/.test(e.message));
  assert.deepEqual(guardNotes, [{ status: 401, cattleAuth: 'false', version: 0 }], 'one that stays asks the session guard, once');
  resetPodState();
  guardNotes.length = 0;
  globalThis.fetch = async() => service(401, { error: 'No.' });
  await assert.rejects(podStateText('/sessions'), /agents-api did not accept dev-api's token, which dev-api is renewing/);
  assert.deepEqual(guardNotes, [{ status: 401, cattleAuth: null, version: 3 }], 'agents-api\'s 401 goes with its version, which the guard never takes for the session');
});

test('an answer that is not ok, or too old, is that read\'s exec and not the service\'s', async() => {
  network();
  globalThis.fetch = async(url) => (String(url).includes('/sessions') ? service(200, { ok: false, error: 'The script failed.' }) : service(200, { ok: true, text: 'old', age: 61_000 }));
  await assert.rejects(podStateText('/sessions'), /The script failed\./);
  await assert.rejects(podStateText('/origins'), /answer is 61s old/);

  globalThis.fetch = async() => text('fine');
  assert.equal(await podStateText('/sessions'), 'fine', 'neither opened the circuit');
});

// The network here has no ui-aggregator-api (its road answers an unmarked 404, the group not served), so
// every open falls back to dev-api's road, which is what this test is about; C5's own test has the
// aggregator's road (refactor-stepC5.test.mjs).
test('the stream goes through dev-api too, follows a read, and comes back after a blip', async() => {
  fakeClock();
  network({ serves: ['/sessions'] });
  const streams = [];
  const fetched = globalThis.fetch;
  const realTimeout = globalThis.setTimeout;
  let version = 3;

  // The settle and retry delays, short enough to wait for.
  globalThis.setTimeout = (fn, ms, ...rest) => realTimeout(fn, Math.min(ms, 5), ...rest);
  try {
    const live = async(url, opts) => {
      if (String(url).startsWith(`${ PASS }/stream`)) {
        streams.push(String(url));

        return new Response(new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(`: open\n\ndata: ${ JSON.stringify({ name: 'sessions', ok: true, text: 'pushed' }) }\n\n`));
            opts.signal.addEventListener('abort', () => c.error(new Error('aborted')));
          },
        }), { status: 200, headers: { 'x-state-api': String(version) } });
      }

      return fetched(url);
    };

    // Nothing answered yet: asking to watch opens nothing until a read has been answered.
    globalThis.fetch = async(url, opts) => (String(url).includes('/stream') ? live(url, opts) : devApi(503));
    assert.equal(await viaHttp('/sessions'), false);
    await new Promise((resolve) => realTimeout(resolve, 30));
    assert.equal(streams.length, 0, 'not while the circuit is open');

    globalThis.fetch = live;
    clock += 61_000;
    assert.equal(await viaHttp('/sessions'), true);
    await new Promise((resolve) => realTimeout(resolve, 40));
    assert.ok(streams.length >= 1, 'the stream followed the read');
    assert.equal(streams[0], `${ PASS }/stream?watch=sessions`);
    assert.equal(podFeedState().live, true);
    assert.equal(await podStateText('/sessions'), 'pushed', 'and answers from what it pushed');

    // A blip: the circuit opens and takes the stream with it.
    const before = streams.length;

    globalThis.fetch = async(url, opts) => (String(url).includes('/stream') ? live(url, opts) : devApi(500));
    assert.equal(await viaHttp('/origins'), false);
    assert.equal(podFeedState().live, false);
    await new Promise((resolve) => realTimeout(resolve, 20));
    assert.equal(streams.length, before, 'not while the circuit is open');

    // A stream of another version is not one this page can read.
    version = 2;
    globalThis.fetch = live;
    clock += 61_000;
    assert.equal(await viaHttp('/sessions'), true);
    await new Promise((resolve) => realTimeout(resolve, 40));
    assert.equal(podFeedState().live, false, 'refused for its version');

    version = 3;
    await new Promise((resolve) => realTimeout(resolve, 60));
    assert.equal(podFeedState().live, true, 'and it is back');
  } finally {
    globalThis.setTimeout = realTimeout;
    resetPodState();
  }
});

test('the client starts and replaces nothing, and knows no pod', () => {
  const client = fs.readFileSync(path.join(PKG, 'pod-state.ts'), 'utf8');

  assert.doesNotMatch(client, /podExec|state-api\.sh|forgetPod|x-state-token/);
  // dev-api's base, and since multi-user P1.3 the read that goes through ui-aggregator-api (devFetch's road since phase 2).
  assert.match(client, /^import \{ DEV_API, devApiResponse \} from '\.\/api';$/m);
  assert.match(client, /^export async function podStateText\(path: string\): Promise<string> \{$/m);
});

test('a page that changed a conversation lets go of the lists the feed holds, and of nothing else', () => {
  // With no feed it is a no-op.
  forgetPushedLists();
  const client = fs.readFileSync(path.join(PKG, 'pod-state.ts'), 'utf8');
  const at = client.indexOf('export function forgetPushedLists');
  const body = client.slice(at, client.indexOf('\n}\n', at));

  assert.match(body, /if \(name === 'sessions' \|\| name\.startsWith\('sessions:'\)\) \{\s+feed\.pushed\.delete\(name\);/);
  const conversations = fs.readFileSync(path.join(PKG, 'conversations.ts'), 'utf8');
  const api = conversations.slice(conversations.indexOf('export async function conversationApi'), conversations.indexOf('export function conversationPath'));

  assert.match(api, /if \(\(init\.method \|\| 'GET'\) !== 'GET'\) \{\s+forgetPushedLists\(\);/, 'after a write that answered');
  assert.ok(api.indexOf('forgetPushedLists()') > api.indexOf('await devFetch('), 'after it answered, not before');
});
