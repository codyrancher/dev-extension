// What D's U1 dry runs found on the page side of decision 17 (phase3-checks.md, "What the two dry runs showed"):
//   1. every page load asked GET .../streams/hub/proxy/events and got a 426: the hub's socket opened before the page
//      knew which group its cluster serves ui-aggregator-api as, at the first group's path, which a cluster serving the
//      neutral one refuses unseen; the GET after it (by then at the right group) was answered 426. The socket now waits
//      for the group, and the GET, when there is one, asks the address that was tried.
//   2. Rancher's home at phone size (where the landing opens My Work) asked GET devapis/my-work/proxy/dependabot, a route
//      that is an administrator's. Nobody else's page asks it now, whichever widget is drawn.
//   3. the first New conversation with no pod yet was refused 503 with no tab and no words. A press that needs the pod
//      now waits while the agent starts (its start state is drawn), and says why when it cannot.
//   4. signed out, the phone's New conversation opened the sign-in sheet, whose own pane had no tab in the drawer.
//      The sheet's conversation is the drawer's now, so the pane it starts has its tab while it lives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL, UI_AGG_VERSION, UI_AGG_NAMESPACE, UI_AGG_STREAMS, UI_AGG_PROXY,
} from '../ui-aggregator-api/names.mjs';
import { UI_AGG_STREAM_DEV_API } from '../ui-aggregator-stream.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const real = (file) => pathToFileURL(path.join(PKG, file)).href;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, what, ms = 5_000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) {
      assert.fail(`waited ${ ms } ms for ${ what }`);
    }
    await sleep(5);
  }
}

/** The text of one top-level function of `file`, from its declaration to its closing brace. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

// ── 1. The hub's socket and the aggregator's group ─────────────────────────────────────────────────

const streamsPath = (group) => `/k8s/clusters/local/apis/${ group }/${ UI_AGG_VERSION }/namespaces/${ UI_AGG_NAMESPACE }/${ UI_AGG_STREAMS }/hub/${ UI_AGG_PROXY }/events`;

/**
 * events.ts as it ships, over stubs for the page's API, and over a copy of ui-aggregator-stream.mjs whose group module
 * is a fresh one (`tag`): this rig's page has chosen no group until the test chooses one.
 */
async function hubRig(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-u1-hub-'));

  fs.writeFileSync(path.join(dir, 'page-calls.mjs'), 'export function countPageCall() {}\nexport function notePageStream(note) { globalThis.p3U1Hub.notes.push(note); }\n');
  fs.writeFileSync(path.join(dir, 'api.mjs'), `export const DEV_API = '${ UI_AGG_STREAM_DEV_API }';\nexport const devApiLoadUrl = (url) => url;\nexport async function devFetch() { return {}; }\nexport const readRegistrarDoc = async() => ({});\nexport const readWorkspaceStatusDoc = async() => ({});\n`);
  fs.writeFileSync(path.join(dir, 'http.mjs'), 'export async function devApi() { return {}; }\n');
  fs.writeFileSync(path.join(dir, 'dev-log.mjs'), 'export function note() {}\n');
  fs.writeFileSync(path.join(dir, 'admin-hold.mjs'), `${ read('admin-hold.mjs') }\n// An administrator's page: the shell has answered.\ntakeAdminAnswer(true);\n`);
  fs.writeFileSync(path.join(dir, 'setup-hold.mjs'), read('setup-hold.mjs'));
  fs.writeFileSync(path.join(dir, 'ui-aggregator-stream.mjs'), read('ui-aggregator-stream.mjs')
    .replace("from './ui-aggregator-api/names.mjs';", `from '${ real('ui-aggregator-api/names.mjs') }';`)
    .replace("from './ui-aggregator-group.mjs';", `from '${ real('ui-aggregator-group.mjs') }?${ tag }';`)
    .replace("from './ui-aggregator-write.mjs';", `from '${ real('ui-aggregator-write.mjs') }';`));
  fs.writeFileSync(path.join(dir, 'events.ts'), read('events.ts')
    .replace("from './page-calls';", "from './page-calls.mjs';")
    .replace("from './api';", "from './api.mjs';")
    .replace("from './http';", "from './http.mjs';")
    .replace("from './call-counter.mjs';", `from '${ real('call-counter.mjs') }';`)
    .replace("from './events-retry.mjs';", `from '${ real('events-retry.mjs') }';`)
    .replace("from './dev-api/news.mjs';", `from '${ real('dev-api/news.mjs') }';`));

  return {
    events: await import(pathToFileURL(path.join(dir, 'events.ts')).href),
    group:  await import(`${ real('ui-aggregator-group.mjs') }?${ tag }`),
  };
}

/** The browser the hub runs in: sockets made, plain requests asked, and the notes; `fast` makes every timer 5 ms at most. */
function hubBrowser(t, { fast = false, answer = () => new Response('', { status: 426 }) } = {}) {
  const made = [];
  const asked = [];
  const saved = {
    window: globalThis.window, document: globalThis.document, WebSocket: globalThis.WebSocket, EventSource: globalThis.EventSource, fetch: globalThis.fetch, setTimeout: globalThis.setTimeout,
  };
  const realTimeout = globalThis.setTimeout;

  globalThis.p3U1Hub = { notes: [] };
  globalThis.window = { location: { protocol: 'https:', host: 'rancher.example', origin: 'https://rancher.example' } };
  globalThis.document = { visibilityState: 'visible', addEventListener() {} };
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = String(url);
      this.readyState = 0;
      made.push(this);
    }

    open() {
      this.readyState = 1;
      this.onopen?.();
    }

    send() {}

    close() {
      if (this.readyState !== 3) {
        this.readyState = 3;
        this.onclose?.({ code: 1006 });
      }
    }
  };
  globalThis.EventSource = class {
    constructor(url) {
      this.url = url;
    }

    close() {}
  };
  globalThis.fetch = async(at) => {
    asked.push(String(at));

    return answer(at);
  };
  if (fast) {
    globalThis.setTimeout = (fn, ms, ...rest) => realTimeout(fn, Math.min(ms, 5), ...rest);
  }
  t.after(() => {
    Object.assign(globalThis, saved);
    delete globalThis.p3U1Hub;
  });

  return { made, asked, notes: () => globalThis.p3U1Hub.notes };
}

test('the hub: no socket before the page knows its group; then one at that group\'s path, and no GET of the socket\'s path at all', { timeout: 20_000 }, async(t) => {
  const browser = hubBrowser(t);
  const { events, group } = await hubRig('wait');
  const unwatch = events.watch('/tools', () => {}, { read: async() => ({}) });

  t.after(unwatch);

  await sleep(30);
  assert.equal(browser.made.length, 0, 'nothing opened on a guess at the group');
  group.uiAggChooseGroup(UI_AGG_GROUP_NEUTRAL);
  await until(() => browser.made.length === 1, 'the socket');
  assert.equal(browser.made[0].url, `wss://rancher.example${ streamsPath(UI_AGG_GROUP_NEUTRAL) }`);
  browser.made[0].open();
  assert.deepEqual(browser.notes().map((n) => [n.stream, n.path, n.status]), [['hub', 'ui-aggregator-api', 101]]);
  assert.deepEqual(browser.asked, [], 'no 426 asked for');
});

test('the hub: a group still unknown after the wait sends this open by dev-api\'s road, as a read goes, with nothing asked first', { timeout: 20_000 }, async(t) => {
  const browser = hubBrowser(t, { fast: true });
  const { events } = await hubRig('unknown');
  const unwatch = events.watch('/tools', () => {}, { read: async() => ({}) });

  t.after(unwatch);

  await until(() => browser.made.length === 1, 'the socket');
  assert.equal(browser.made[0].url, `wss://rancher.example${ UI_AGG_STREAM_DEV_API }/events`);
  browser.made[0].open();
  assert.equal(browser.notes()[0].path, 'dev-api');
  assert.match(browser.notes()[0].why, /does not know yet which group/);
  assert.deepEqual(browser.asked, []);
});

test('the hub: the GET after a socket that never opened asks the address that was tried, not one spelled since', { timeout: 20_000 }, async(t) => {
  const browser = hubBrowser(t, { fast: true, answer: () => new Response('service unavailable', { status: 503 }) });
  const { events, group } = await hubRig('tried');

  group.uiAggChooseGroup(UI_AGG_GROUP_FIRST);
  const unwatch = events.watch('/tools', () => {}, { read: async() => ({}) });

  t.after(unwatch);

  await until(() => browser.made.length === 1, 'the socket');
  assert.equal(browser.made[0].url, `wss://rancher.example${ streamsPath(UI_AGG_GROUP_FIRST) }`);
  group.uiAggChooseGroup(UI_AGG_GROUP_NEUTRAL);
  browser.made[0].close();
  await until(() => browser.asked.length === 1, 'the question');
  assert.deepEqual(browser.asked, [streamsPath(UI_AGG_GROUP_FIRST)]);
});

// ── 2. Dependabot is an administrator's ────────────────────────────────────────────────────────────

/** home-data.ts's readDependabot as it ships, over stubs that count what it asks. */
async function dependabotRig(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-u1-dep-'));

  fs.writeFileSync(path.join(dir, 'rd.ts'), `
const it = globalThis.p3U1Dep;
const whenAdminKnown = () => it.admin();
const serviceState = () => 'done';
const dependabotData = async(repo) => { it.asked.push(repo); return { groups: [{ slug: 'a' }], prs: [] }; };
const dependabotReviews = async() => { it.reviews++; return {}; };
const readBotVerdicts = async() => {};
const held = { loading: false, loaded: false, error: '', groups: [], prs: [] };
const dependabotOf = () => held;
const home = { botReviews: {} };
const markMerged = (rows) => rows;
type Json = any;
${ fnOf(read('home/home-data.ts'), 'export async function readDependabot(') }
${ fnOf(read('home/home-data.ts'), 'export async function readBumpReviews(') }
export { held };
`);

  return import(`${ pathToFileURL(path.join(dir, 'rd.ts')).href }?${ name }`);
}

test('Dependabot\'s lists: read for an administrator only, once Rancher has said; nobody else\'s page asks, and its count stays unknown', { timeout: 20_000 }, async(t) => {
  t.after(() => delete globalThis.p3U1Dep);
  for (const [admin, asked, why] of [
    [() => Promise.resolve(true), ['o/r'], 'an administrator'],
    [() => Promise.resolve(false), [], 'B+, or anyone else'],
    [() => Promise.reject(new Error('no store')), [], 'a page that never learned'],
  ]) {
    globalThis.p3U1Dep = { admin, asked: [], reviews: 0 };
    const rig = await dependabotRig(why.replace(/\W+/g, '-'));

    await rig.readDependabot('o/r');
    assert.deepEqual(globalThis.p3U1Dep.asked, asked, why);
    assert.equal(globalThis.p3U1Dep.reviews, asked.length, `${ why }: the reviews with it`);
    assert.equal(rig.held.loaded, true);
    assert.equal(rig.held.loading, false);
    assert.equal(!!rig.held.error, !asked.length, `${ why }: a count reads null, never "0"`);
  }
  // Pressed before Rancher has said: nothing is asked until it has.
  let say;

  globalThis.p3U1Dep = { admin: () => new Promise((resolve) => { say = resolve; }), asked: [], reviews: 0 };
  const rig = await dependabotRig('pending');
  const reading = rig.readDependabot('o/r');

  await sleep(10);
  assert.deepEqual(globalThis.p3U1Dep.asked, []);
  say(true);
  await reading;
  assert.deepEqual(globalThis.p3U1Dep.asked, ['o/r']);
});

test('Dependabot\'s lists: every widget and Next up reads them through readDependabot, the one place that asks', { timeout: 20_000 }, () => {
  const sources = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!['node_modules', 'tests', 'dist', 'dist-pkg', 'seed', 'dev-api', 'ui-aggregator-api', 'e2e', 'scripts'].includes(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|vue|mjs)$/.test(entry.name) && !/\.generated\.ts$/.test(entry.name)) {
        if (/\bdependabotData\(/.test(fs.readFileSync(path.join(PKG, rel), 'utf8'))) {
          sources.push(rel);
        }
      }
    }
  };

  walk('.');
  assert.deepEqual(sources.sort(), ['home/home-data.ts', 'reviews.ts']);
  assert.match(fnOf(read('home/home-data.ts'), 'export async function readDependabot('), /if \(!\(await whenAdminKnown\(\)\.catch\(\(\) => false\)\)\) \{[\s\S]*?return;\n\s+\}\n\s+const data = await dependabotData\(repo\);/);
});

// ── 3. A press that needs the agent's pod, while it starts ────────────────────────────────────────

/** agent-now.ts as it ships, over a dev-api that answers GET /me/agent from `it.states` and counts POST /me/agent/start. */
async function agentRig(name, it) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-u1-agent-'));

  globalThis.p3U1Agent = it;
  (globalThis.p3U1Agents ||= []).push(it);
  fs.writeFileSync(path.join(dir, 'vue.mjs'), 'export const reactive = (o) => o;\n');
  fs.writeFileSync(path.join(dir, 'api.mjs'), `
const it = globalThis.p3U1Agent;
export const DEV_API = '/dev-api';
export async function devFetch(url, init = {}) {
  // A test that has ended stops whatever is still waiting on it: the agent's start failed.
  if (it.stop) {
    return { state: 'failed', reason: 'crashed', restart: {} };
  }
  if (init.method === 'POST') {
    it.presses.push(url);
    return it.pressed;
  }
  it.reads++;
  return it.states.length > 1 ? it.states.shift() : it.states[0];
}
export function activeBase() { return '/k8s/clusters/local'; }
`);
  fs.writeFileSync(path.join(dir, 'agent-now.ts'), read('agent-now.ts')
    .replace("from 'vue';", "from './vue.mjs';")
    .replace("from './api';", "from './api.mjs';")
    .replace("from './http';", "from './http.mjs';")
    .replace("from './agent-start.mjs';", `from '${ real('agent-start.mjs') }';`));

  return import(`${ pathToFileURL(path.join(dir, 'agent-now.ts')).href }?${ name }`);
}

const agentIs = (state, more = {}) => ({
  pod: 'agent', adopted: false, state, reason: '', message: '', since: new Date().toISOString(), restart: { pending: false, workspaces: [], busy: [] }, ...more,
});
const refused = (status, message = `dev-api answered ${ status }`) => Object.assign(new Error(message), { status });

/** At a test's end, any wait still going (a change that broke its deadline) reads a failed start and ends. */
function stopAgentWaits(t) {
  t.after(() => {
    for (const it of globalThis.p3U1Agents || []) {
      it.stop = true;
    }
    delete globalThis.p3U1Agent;
  });
}

test('whenAgentUp: made at once while the agent runs; while it starts, nothing is asked of the pod until it is up', { timeout: 20_000 }, async(t) => {
  stopAgentWaits(t);
  let it = { states: [agentIs('running')], presses: [], reads: 0 };
  let rig = await agentRig('running', it);
  let made = 0;

  assert.equal(await rig.whenAgentUp(async() => {
    made++;

    return 'agent-7';
  }, { everyMs: 5 }), 'agent-7');
  assert.equal(made, 1);
  assert.deepEqual(it.presses, []);

  it = { states: [agentIs('starting'), agentIs('starting'), agentIs('running')], presses: [], reads: 0 };
  rig = await agentRig('starting', it);
  made = 0;
  assert.equal(await rig.whenAgentUp(async() => {
    made++;

    return 'agent-8';
  }, { everyMs: 5 }), 'agent-8');
  assert.equal(made, 1, 'asked once, when it was up');
  assert.equal(it.reads, 3, 'read again while it started');
  assert.equal(rig.agentNow.agent.state, 'running', 'the start state every place draws, from the same reads');
});

test('whenAgentUp: a 503 while GET /me/agent says starting waits and asks again; one while it says running is said at once', { timeout: 20_000 }, async(t) => {
  stopAgentWaits(t);
  let it = { states: [agentIs('running'), agentIs('starting'), agentIs('running')], presses: [], reads: 0 };
  let rig = await agentRig('503-starting', it);
  const tries = [];

  assert.equal(await rig.whenAgentUp(async() => {
    tries.push(Date.now());
    if (tries.length === 1) {
      throw refused(503);
    }

    return 'agent-9';
  }, { everyMs: 5 }), 'agent-9');
  assert.equal(tries.length, 2);

  it = { states: [agentIs('running')], presses: [], reads: 0 };
  rig = await agentRig('503-running', it);
  await assert.rejects(rig.whenAgentUp(async() => {
    throw refused(503, 'agents-api is not answering');
  }, { everyMs: 5 }), /agents-api is not answering/);

  // Refused for any other reason: said at once, nothing waited for, even while GET /me/agent would say starting.
  it = { states: [agentIs('running'), agentIs('starting'), agentIs('running')], presses: [], reads: 0 };
  rig = await agentRig('403', it);
  let asked = 0;

  await assert.rejects(rig.whenAgentUp(async() => {
    asked++;
    throw refused(403, 'not yours');
  }, { everyMs: 5 }), /not yours/);
  assert.equal(asked, 1);
  assert.equal(rig.agentNotAnswering(refused(502)), true);
  assert.equal(rig.agentNotAnswering(refused(504)), true);
  assert.equal(rig.agentNotAnswering(refused(500)), false);
  assert.equal(rig.agentNotAnswering(new Error('network')), false);
});

test('whenAgentUp: a stopped or failed agent is started first (New conversation is another way to try); a failed start and a long one say why', { timeout: 20_000 }, async(t) => {
  stopAgentWaits(t);
  let it = {
    states: [agentIs('stopped'), agentIs('stopped'), agentIs('running')], pressed: agentIs('starting'), presses: [], reads: 0,
  };
  let rig = await agentRig('stopped', it);

  assert.equal(await rig.whenAgentUp(async() => 'agent-1', { everyMs: 5 }), 'agent-1');
  assert.deepEqual(it.presses, ['/dev-api/me/agent/start'], 'pressed once, not on every read that still says stopped');

  it = {
    states: [agentIs('failed', { reason: 'crashed' })], pressed: agentIs('failed', { reason: 'image' }), presses: [], reads: 0,
  };
  rig = await agentRig('failed', it);
  await assert.rejects(rig.whenAgentUp(async() => 'never', { everyMs: 5 }), { message: 'Your agent didn\'t start: its image couldn\'t be downloaded.' });
  assert.equal(it.presses.length, 1, 'one press, not one per try');

  it = { states: [agentIs('stopped', { adopted: true }), agentIs('running')], presses: [], reads: 0 };
  rig = await agentRig('adopted', it);
  assert.equal(await rig.whenAgentUp(async() => 'agent-2', { everyMs: 5 }), 'agent-2');
  assert.deepEqual(it.presses, [], 'the adopted person\'s agent is never started from here');

  it = { states: [agentIs('starting')], presses: [], reads: 0 };
  rig = await agentRig('slow', it);
  const slow = rig.whenAgentUp(async() => 'never', { everyMs: 5, maxMs: 30 }).then(() => 'made', (e) => e.message);

  assert.equal(await Promise.race([slow, sleep(2_000).then(() => 'still waiting')]), 'Your agent didn\'t start: it took longer than 5 minutes.');
});

test('whenAgentUp: an agent its person could not open is asked about again, so the reason goes once they may', { timeout: 20_000 }, async(t) => {
  stopAgentWaits(t);
  const it = { states: [agentIs('refused', { adopted: true }), agentIs('refused', { adopted: true }), agentIs('running', { adopted: true })], presses: [], reads: 0 };
  const rig = await agentRig('refused', it);

  await rig.readAgent();
  await assert.rejects(rig.whenAgentUp(async() => {
    throw Object.assign(new Error('Your agent can change anything'), { status: 403 });
  }, { everyMs: 5 }), { message: 'Your agent can change anything' }, 'dev-api says why itself');
  assert.equal(rig.agentNow.agent.state, 'refused');
  assert.equal(await rig.whenAgentUp(async() => 'agent-1', { everyMs: 5 }), 'agent-1');
  assert.equal(rig.agentNow.agent.state, 'running');
  assert.deepEqual(it.presses, []);
});

test('whenAgentUp: the list waits for the press that opening the drawer made, starts an agent gone to rest since, and leaves a failed one alone', { timeout: 20_000 }, async(t) => {
  stopAgentWaits(t);
  const list = async() => ['one'];
  let it = {
    states: [agentIs('stopped'), agentIs('running')], pressed: agentIs('starting'), presses: [], reads: 0,
  };
  let rig = await agentRig('list-wake', it);
  let asked = 0;

  rig.agentWake();
  assert.deepEqual(await rig.whenAgentUp(async() => {
    asked++;

    return list();
  }, { everyMs: 5, again: false }), ['one']);
  assert.deepEqual([it.presses.length, asked], [1, 1], 'one press, and nothing asked of a pod that was only starting');

  // Known to run, and stopped since: the pod answers nothing, and GET /me/agent says why.
  it = {
    states: [agentIs('running'), agentIs('stopped'), agentIs('running')], pressed: agentIs('starting'), presses: [], reads: 0,
  };
  rig = await agentRig('list-rested', it);
  await rig.readAgent();
  asked = 0;
  assert.deepEqual(await rig.whenAgentUp(async() => {
    if (!asked++) {
      throw refused(502);
    }

    return list();
  }, { everyMs: 5, again: false }), ['one']);
  assert.equal(it.presses.length, 1);

  it = { states: [agentIs('failed', { reason: 'crashed' }), agentIs('running')], presses: [], reads: 0 };
  rig = await agentRig('list-failed', it);
  await assert.rejects(rig.whenAgentUp(list, { everyMs: 5, again: false }));
  assert.deepEqual(it.presses, [], 'its Try again is the person\'s');
  assert.deepEqual(await rig.whenAgentUp(list, { everyMs: 5, again: false }), ['one'], 'come up since');
});

test('whenAgentUp: every New conversation and ask in the drawer and the phone\'s list waits through it, once', { timeout: 20_000 }, () => {
  const panel = read('components/AgentPanel.vue');
  const phone = read('components/GlobalConversations.vue');

  // In the one call each of them makes (agent-up.test.mjs runs it), so the presses here have no wait of their own.
  assert.match(fnOf(read('conversations.ts'), 'export async function conversationApi('), /agentUp\(\(\) => conversationCall\(path, init\)\)/);
  assert.match(fnOf(read('conversations.ts'), 'export async function agentUp<T>('), /made = await whenAgentUp\(/);

  assert.match(panel, /async startNew\(cli = '', launch = \{\}\) \{[\s\S]*?const picked = typeof cli === 'string' \? cli : '';[\s\S]*?const id = await whileHeld\(\(\) => startAgentSession\('panel', '', \{ \.\.\.launch, cli: picked \}\), \(held\) => \{\n\s+this\.startHeld = held \? updateWords\('start', held\) : '';\n\s+\}\);/);
  assert.match(panel, /async pickPrompt\(prompt\) \{[\s\S]*?const id = await startAgentSession\('panel', 'first-prompt'\);/);
  assert.match(panel, /async askAssistant\(ask\) \{[\s\S]*?const made = await createConversation\(\{/);
  assert.match(phone, /async startNew\(cli = '', launch = \{\}\) \{[\s\S]*?const picked = typeof cli === 'string' \? cli : '';[\s\S]*?const id = await whileHeld\(\(\) => startAgentSession\('panel', '', \{ \.\.\.launch, cli: picked \}\), \(held\) => \{\n\s+this\.startHeld = held \? updateWords\('start', held\) : '';\n\s+\}\);/);
  // What it throws is shown where the press was made.
  assert.match(panel, /this\.show\(id\);\n\s+\} catch \(e\) \{\n\s+this\.error = e\?\.message \|\| String\(e\);/);
  assert.match(phone, /this\.open\(session\);\n\s+\} catch \(e\) \{\n\s+this\.error = e\?\.message \|\| String\(e\);/);
});

// ── 4. The sign-in sheet's own pane has its tab ───────────────────────────────────────────────────

test('the sign-in sheet\'s conversation is the drawer\'s, so a pane it starts, and keeps waiting (N4), is listed while it lives', { timeout: 20_000 }, () => {
  assert.match(fnOf(read('agent-signin.ts'), 'async function pageIo('), /title: cli === 'agy' \? SIGNIN_TITLE_AGY : SIGNIN_TITLE, cli, by: 'panel', start: false,/);
  assert.match(fnOf(read('agent.ts'), 'export async function panelSessions('), /\(origins\.get\(session\.id\) \|\| 'panel'\) === 'panel'/, 'the drawer lists what was marked panel');
  // Ending one ends its directory, which is what `list` walks: an ended conversation does not come back.
  assert.match(read('seed/agent/sessions.sh'), /  end\)\n[\s\S]*?rm -rf "\$SESSIONS\/\$ID"/);
});
