// Step A2 of the data-model refactor: dev-api's conversation listing and the hook's doorbell read
// agents-api over HTTP - its list, its change stream, and `/conversations/now` for the doorbell -
// rather than exec'ing `sessions.sh states-all` in the agent pod (agents/docs/data-model/refactor-plan.md,
// step A). Each state is agents-api's; dev-api keeps the history in `dev-conversations`.
//
// server.mjs cannot be imported (it reads a service account token at load), so the listing's
// functions are taken out of its source and run against fakes, as in workspace-service.test.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { POD_SETTLE_MS } from '../agent-activity.mjs';
import {
  AGENTS_LISTING_FLOOR_MS, AGENTS_LISTING_RETRY_MS, AGENTS_LISTING_RETRY_MAX_MS,
  agentsListingEmpty, agentsListingRow, agentsListingState, agentsListingApply, agentsListingDue, agentsListingRetry, agentsListingUnseen,
  agentsListingOne, agentsListingReborn,
} from '../dev-api/agents-listing.mjs';
import { agentsApiSupervisor, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';
import { eventStreamFrames } from '../dev-api/event-stream.mjs';
import { serverPods, serverPodsBlock, serverPodsListing } from './server-pods-rig.mjs';
// What /seed holds for a source file: an .mjs without its comments (scripts/seed-strip.mjs).
import { seedCopyOf } from '../../../scripts/seed-strip.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';
import { openCapacity } from './capacity-open.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

const NOW = Date.parse('2026-11-14T12:00:00Z');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One of server.mjs's functions, by name, as it ships. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** One line of server.mjs, from where `prefix` starts it. */
function line(prefix) {
  const at = server.search(new RegExp(`^${ prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'm'));

  assert.ok(at >= 0, `server.mjs has no ${ prefix }`);

  return server.slice(at, server.indexOf('\n', at));
}

/** An agents-api record, as `/conversations` answers it (agent-conversations.mjs, foldConversations). */
function record(id, state, extra = {}) {
  return {
    id,
    kind:         id.startsWith('p-') ? 'workspace' : 'drawer',
    workspace:    id.startsWith('p-') ? id.slice(2).replace(/(_[a-z0-9-]+)?-\d+$/, '') : '',
    title:        'What claude called it',
    cli:          'agy',
    born:         '2026-11-14T11:00:00.000Z',
    state,
    rev:          NOW,
    alive:        true,
    resting:      false,
    wroteAgo:     3,
    event:        'UserPromptSubmit',
    notification: '',
    message:      '',
    reason:       '',
    at:           '2026-11-14T11:59:57.000Z',
    transcript:   '/workspace/.home/.claude/projects/-workspace-conversations/u1.jsonl',
    ...extra,
  };
}

const answer = (conversations, extra = {}) => ({
  version: AGENTS_API_VERSION, ok: true, at: new Date(NOW).toISOString(), rev: NOW, podStartedAt: new Date(NOW - 3600_000).toISOString(), conversations, orphans: [], ...extra,
});

// ── The record mapping ──────────────────────────────────────────────────────────────────────

/**
 * The row the exec listing made (rowOf over a `states-all` line): the document's shape. And `cost` since the
 * conversations' cost was added, which the exec listing never had; and `cli` since a chat opened with a command
 * naming the wrong CLI drew an Antigravity pane as claude's (2026-11-20) - the pane's own record says which.
 */
// `subagents` since the background work panel (2026-11-27): how many are writing, for the tab's count.
// `background` since Next up's darker blue (2026-12-01): working for its subagents alone, its main agent stopped.
// `tabTitle` since the Assistant named a machine chat by its id (2026-12-22): a real name, never an unnamed chat's number.
const ROW_KEYS = ['id', 'kind', 'workspace', 'born', 'event', 'notification', 'message', 'reason', 'at', 'transcript', 'alive', 'resting', 'wroteAgo', 'cost', 'cli', 'subagents', 'background', 'tabTitle'];

test('an agents-api record becomes the row the exec listing made, and nothing more', () => {
  const row = agentsListingRow(record('p-lte-pr-9_review-2', 'working', {
    message: 'm'.repeat(900), reason: 'r'.repeat(200), notification: 'permission_prompt',
  }));

  // `born` since step A4, so a reused id can be told from the conversation that held it before.
  assert.deepEqual(Object.keys(row), ROW_KEYS, 'rev and state stay out of the document, and a real title rides as tabTitle');
  assert.equal(row.kind, 'workspace');
  assert.equal(row.workspace, 'lte-pr-9');
  assert.equal(row.message.length, 500);
  assert.equal(row.reason.length, 80);
  assert.equal(row.notification, 'permission_prompt');
  assert.equal(row.alive, true);
  assert.equal(row.wroteAgo, 3);

  const drawer = agentsListingRow(record('agent-7', 'idle', { wroteAgo: 'x', alive: 0, resting: 1 }));

  assert.equal(drawer.kind, 'drawer');
  assert.equal(drawer.workspace, '');
  assert.equal(drawer.wroteAgo, -1, 'not a number is "no transcript"');
  assert.equal(drawer.alive, false);
  assert.equal(drawer.resting, true);
});

test('an id that is not a conversation\'s is no row: it would become a file name in the agent pod', () => {
  for (const id of ['../etc/passwd', 'p-Foo-1', 'agent', '', 'p-ws_-1', 'p-ws-1/..']) {
    assert.equal(agentsListingRow(record('agent-1', 'idle', { id })), null, id);
  }
});

test('a record\'s state is taken as agents-api computed it; doubt and anything unknown are no state', () => {
  for (const state of ['working', 'input', 'idle', 'finished', 'none']) {
    assert.equal(agentsListingState({ state }), state);
  }
  assert.equal(agentsListingState({ state: '' }), '');
  assert.equal(agentsListingState({ state: 'gone' }), '', 'gone is dev-api\'s to say, when a conversation leaves the list');
  assert.equal(agentsListingState({ state: 'thinking' }), '');
  assert.equal(agentsListingState(null), '');
});

// ── The listing, as it ships, over fakes ────────────────────────────────────────────────────

/**
 * listingTick and everything it calls, out of server.mjs, against a fake agents-api and a fake
 * document. `api` answers a path or throws; the document is what `writeConversations` last wrote.
 */
function listing({
  api, pod = { metadata: { name: 'agent-abc' } }, items = {}, clock = { t: NOW }, people = [], own = {}, running = new Map(),
} = {}) {
  const calls = [];
  const writes = [];
  const lines = [];
  let doc = {
    v: 1, epoch: 'e1', at: '', pod: '', items,
  };
  // The adopted pod's list is read through its own client (multi-user P3.4), and each person's own pod beside it.
  const pods = serverPods({
    client: {
      call: async(p) => {
        calls.push(p);

        return api(p);
      },
    },
    own,
  });
  const perPerson = serverPodsListing({ people, running });
  const stubs = {
    ...pods.stubs,
    ...perPerson.stubs,
    agentPod:            async() => pod,
    capacity:            openCapacity,
    conversationDoc:     async() => doc,
    // Since step 10 only the process holding the automations lease lists: this one does.
    auto:                { holder: true },
    writeConversations:  async(next, changed) => {
      if (changed) {
        writes.push(next);
        doc = next;
      }
    },
    memo:                { get doc() { return doc; } },
    freshDoc:            () => ({ items: {} }),
    hookGap:             () => null,
    detailOf:            () => ({ said: 'It is done.', question: null }),
    agentsListingEmpty,
    agentsListingRow,
    agentsListingState,
    agentsListingApply,
    agentsListingUnseen,
    agentsListingOne,
    agentsListingReborn,
    POD_SETTLE_MS,
    Date:                class extends Date {
      constructor(...args) {
        super(...(args.length ? args : [clock.t]));
      }

      static now() {
        return clock.t;
      }
    },
    console:             { log: (l) => lines.push(l), error: (...l) => lines.push(l.join(' ')) },
  };
  const code = [
    line('let agentsHeld ='), line('let listingReadAt ='), serverPodsBlock('const listingWants ='), line('let agentPodSeen ='),
    line('let watch ='), line('let ticking ='), line('let tickingAgain ='), line('let listingDocHeld ='),
    line('const STALE_MS ='), line('const GONE_TTL_MS ='), line('const ITEM_CAP ='), line('const SETTLED ='),
    slice('listingTick'), slice('agentsOne'), slice('listingWork'), slice('listingFailed'), slice('agentPodNamed'), slice('agentsFrame'),
    slice('foldOne'), slice('absorb'), slice('once'), slice('note'), slice('freshness'), pods.code, perPerson.code,
    'return { listingTick, agentsFrame, freshness, now: () => ({ agentsHeld, listingReadAt, watch, agentPodSeen }) };',
  ].join('\n');
  const names = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const built = new Function(...names, code)(...names.map((n) => stubs[n]));

  return {
    ...built, calls, writes, lines, clock, doc: () => doc,
  };
}

test('the listing reads agents-api and folds each record into the document\'s item, state as agents-api said', async() => {
  const l = listing({ api: async() => answer([record('agent-1', 'working'), record('p-ws-1', 'idle', { event: 'Stop' })]) });

  await l.listingTick();
  assert.deepEqual(l.calls, ['/conversations']);
  assert.equal(l.writes.length, 1);
  const { items, pod, startedAt } = l.doc();

  assert.deepEqual(Object.keys(items).sort(), ['agent-1', 'p-ws-1']);
  assert.deepEqual(Object.keys(items['agent-1']).sort(), [...ROW_KEYS, 'state', 'was', 'stops', 'asks', 'bornAt', 'changedAt', 'hookAt'].sort());
  assert.equal(items['agent-1'].state, 'working');
  assert.equal(items['agent-1'].stops, 0, 'adopted, not announced');
  assert.equal(items['p-ws-1'].state, 'idle');
  assert.equal(items['p-ws-1'].said, 'It is done.', 'what a settled one last said, read off the mount');
  assert.equal(pod, 'agent-abc', 'the pod name, looked up once for the container');
  assert.equal(startedAt, NOW - 3600_000, 'when the container started, as agents-api said');
  assert.equal(l.now().watch.ok, true);
});

test('multi-user P3.4: a person\'s own running pod is read through its own client and folded beside the adopted pod\'s', async() => {
  const person = { owner: 'local---u-fake1', userId: 'u-fake1', agentPod: '' };
  const theirs = [];
  const running = new Map([['dev-u-u-fake1', { running: true }]]);
  const l = listing({
    api:    async() => answer([record('agent-1', 'working')]),
    people: [person],
    running,
    own:    {
      [person.owner]: {
        call: async(p) => {
          theirs.push(p);

          return answer([record('agent-1', 'idle', { event: 'Stop' })]);
        },
      },
    },
  });

  await l.listingTick();
  assert.deepEqual(l.calls, ['/conversations'], 'the adopted pod\'s list, from the adopted pod');
  assert.deepEqual(theirs, ['/conversations'], 'theirs, from theirs');
  const { items } = l.doc();

  assert.equal(items['agent-1'].state, 'working');
  assert.equal(items[`agent-1@${ person.owner }`].state, 'idle', 'two pods may each hold an agent-1');
  assert.equal(items[`agent-1@${ person.owner }`].owner, person.owner);

  // A stopped pod is never asked; its rows stay as last heard, resting.
  running.set('dev-u-u-fake1', { running: false });
  l.clock.t += 10_000;
  await l.listingTick();
  assert.deepEqual(theirs, ['/conversations']);
  assert.equal(l.doc().items[`agent-1@${ person.owner }`].alive, false);
});

test('a turn that ends moves stops once; one that asks moves asks; doubt moves nothing', async() => {
  let list = [record('agent-1', 'working'), record('agent-2', 'working'), record('agent-3', 'idle')];
  let rev = NOW;
  const l = listing({ api: async() => answer(list, { rev }) });

  await l.listingTick();
  list = [
    record('agent-1', 'idle', { event: 'Stop', at: '2026-11-14T12:00:05.000Z' }),
    record('agent-2', 'input', { event: 'Notification', notification: 'permission_prompt', at: '2026-11-14T12:00:05.000Z' }),
    record('agent-3', ''),
  ];
  rev += 10;
  l.clock.t += 10_000;
  await l.listingTick();
  const { items } = l.doc();

  assert.deepEqual([items['agent-1'].state, items['agent-1'].was, items['agent-1'].stops], ['idle', 'working', 1]);
  assert.deepEqual([items['agent-2'].state, items['agent-2'].asks], ['input', 1]);
  assert.equal(items['agent-3'].state, 'idle', 'doubt keeps what the document had');
  assert.equal(items['agent-3'].changedAt, new Date(NOW).toISOString());
});

test('orphans are not conversations: an ended one leaves the list, goes `gone`, and is let go after six hours', async() => {
  // What the exec listing left: a state file `end` left behind, folded in as a conversation.
  const ended = {
    ...agentsListingRow(record('p-ws-9', '')), state: 'finished', was: 'idle', stops: 3, asks: 1, bornAt: '2026-11-01T00:00:00.000Z', changedAt: '2026-11-13T00:00:00.000Z', hookAt: '',
  };
  const l = listing({ api: async() => answer([record('p-ws-1', 'idle')], { orphans: ['p-ws-9'] }), items: { 'p-ws-9': ended } });

  await l.listingTick();
  const gone = l.doc().items['p-ws-9'];

  assert.equal(gone.state, 'gone');
  assert.equal(gone.was, 'finished');
  assert.deepEqual([gone.stops, gone.asks], [3, 1], 'the counters stop where they were');
  assert.equal(gone.alive, false);
  assert.equal(l.now().agentsHeld.orphans, 1, 'counted, for /system/agents-api');
  assert.ok(!l.now().agentsHeld.conversations.has('p-ws-9'));
  assert.ok(l.lines.some((x) => /1 conversation\(s\) gone: p-ws-9/.test(x)), l.lines.join('\n'));

  l.clock.t += 7 * 3600_000;
  await l.listingTick();
  assert.equal(l.doc().items['p-ws-9'], undefined);
});

test('what reads the document is right to see ended conversations as gone', () => {
  // The rail, the drawer and the conversation strip leave gone ones out: they are no agent.
  assert.match(read('conversations.ts'), /const AGENT_STATES = new Set\(\['working', 'input', 'idle', 'finished'\]\);/);
  // The status tick's agent field ranks the states it knows, which gone is not.
  assert.doesNotMatch(read('stage-derive.mjs').match(/AGENT_RANK = \{[^}]*\}/)[0], /gone/);
  // An automation's conversation that has ended is a finished run.
  assert.match(slice('settleAutoRuns'), /if \(item\.state === 'gone'\) \{\s+updateAutoRun\(name, run\.id, \{ state: 'done', note: 'the conversation was ended'/);
  // Housekeeping asks the pod, not the document; a setup's first message reads the queue.
  assert.doesNotMatch(slice('heldConversations'), /conversationDoc/);
  assert.doesNotMatch(slice('firstMessageState'), /conversationDoc/);
});

// ── When agents-api cannot be read ──────────────────────────────────────────────────────────

test('agents-api not answering changes nothing: the document stands, marked not ok, and nothing execs', async() => {
  let up = true;
  const l = listing({
    api: async() => {
      if (!up) {
        throw Object.assign(new Error('agents-api: it did not answer (ECONNREFUSED)'), { status: 503, upstream: 0 });
      }

      return answer([record('agent-1', 'working')]);
    },
  });

  await l.listingTick();
  up = false;
  l.clock.t += 60_000;
  await l.listingTick();
  assert.equal(l.writes.length, 1, 'nothing written on a failed read');
  assert.equal(l.doc().items['agent-1'].state, 'working');
  const fresh = l.freshness();

  assert.equal(fresh.ok, false);
  assert.match(fresh.detail, /it did not answer \(ECONNREFUSED\); keeping the last snapshot/);
  assert.equal(fresh.stale, false, 'the loop is still looking');
  assert.equal(fresh.watchedAt, new Date(l.clock.t).toISOString());

  // The fold runs only on agents-api's list: no exec, no second copy of the question.
  for (const name of ['listingWork', 'listingFailed', 'absorb', 'agentsFrame']) {
    assert.doesNotMatch(slice(name), /podExec|agentSessions|inAgent|states-all/, name);
  }
});

test('an answer that is not ok is doubt, whatever list it carries; and no pod is said plainly', async() => {
  const l = listing({ api: async() => answer([], { ok: false, error: 'The listing did not run to the end.' }), items: { 'agent-1': { id: 'agent-1', state: 'working' } } });

  await l.listingTick();
  assert.equal(l.writes.length, 0, 'an empty list that is not ok ends nothing');
  assert.match(l.freshness().detail, /agents-api has no list to give \(The listing did not run to the end\.\)/);

  const gone = listing({ api: async() => { throw new Error('agents-api: it did not answer'); }, pod: null });

  await gone.listingTick();
  assert.equal(gone.freshness().detail, 'the agent pod is not running, so the conversations could not be listed');
});

test('the loop that has stopped is stale; the pod settles by when its container started', async() => {
  const l = listing({ api: async() => answer([record('agent-1', 'working')], { podStartedAt: new Date(NOW - 30_000).toISOString() }) });

  await l.listingTick();
  assert.equal(l.freshness().podSettled, false, 'a container up thirty seconds');
  l.clock.t += POD_SETTLE_MS;
  assert.equal(l.freshness().podSettled, true);
  assert.equal(l.freshness().stale, false);
  l.clock.t += 150_000;
  assert.equal(l.freshness().stale, true, 'two and a half floors with no listing at all');
});

// ── The doorbell, the stream and the floor ──────────────────────────────────────────────────

test('the doorbell asks for a list read after it rang; a service without that route still gives its list', async() => {
  const l = listing({
    api: async(p) => {
      if (p === '/conversations/now') {
        throw Object.assign(new Error('agents-api: it does not serve that path yet (404)'), { status: 503, upstream: 404 });
      }

      return answer([record('agent-1', 'idle', { event: 'Stop' })]);
    },
  });

  await l.listingTick({ fresh: true });
  assert.deepEqual(l.calls, ['/conversations/now', '/conversations']);
  assert.equal(l.doc().items['agent-1'].state, 'idle');

  const down = listing({ api: async() => { throw Object.assign(new Error('agents-api: it did not answer'), { upstream: 0 }); } });

  await down.listingTick({ fresh: true });
  assert.deepEqual(down.calls, ['/conversations/now'], 'an outage is not retried down another path');
  // The caller's own pod's list since multi-user P3.4: '' (the adopted pod's) for a caller with none of their own.
  assert.match(server, /\['POST', \/\^\\\/conversations\\\/refresh\$\/, async\(m, url, body, req\) => \{\n\s+await listingTick\(\{ fresh: true, pod: listingPodOf\(partsPerson\(\)\) \}\);/);
});

test('an ask made while a listing runs gets the one after it, with what it asked for', async() => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const l = listing({
    api: async(p) => {
      if (l.calls.length === 1) {
        await gate;

        return answer([record('agent-1', 'working')]);
      }

      return answer([record('agent-1', 'idle', { event: 'Stop' })], { rev: NOW + 5 });
    },
  });
  const first = l.listingTick();

  await sleep(5);
  // A stream frame and then the doorbell, both while the first read is out.
  const frame = l.listingTick({ read: false });
  const bell = l.listingTick({ fresh: true });

  assert.equal(frame, bell, 'one listing after the one in flight, shared');
  release();
  await first;
  await bell;
  assert.deepEqual(l.calls, ['/conversations', '/conversations/now'], 'the trailing one read what the doorbell wanted');
  assert.equal(l.doc().items['agent-1'].state, 'idle');
});

test('a stream frame folds in what moved, without a read; one no newer than what is held changes nothing', async() => {
  const l = listing({ api: async() => answer([record('agent-1', 'working'), record('p-ws-1', 'working')]) });

  await l.listingTick();
  l.agentsFrame({
    version: AGENTS_API_VERSION, ok: true, rev: NOW + 10, changed: [record('agent-1', 'idle', { event: 'Stop', rev: NOW + 10 })], gone: ['p-ws-1'], orphans: ['p-ws-1'],
  });
  await sleep(5);
  assert.deepEqual(l.calls, ['/conversations'], 'a frame is not a reason to read');
  assert.equal(l.doc().items['agent-1'].state, 'idle');
  assert.equal(l.doc().items['p-ws-1'].state, 'gone', 'ended between two frames');

  const writes = l.writes.length;

  l.agentsFrame({
    version: AGENTS_API_VERSION, ok: true, rev: NOW + 10, changed: [record('agent-1', 'working', { rev: NOW + 10 })], gone: [],
  });
  await sleep(5);
  assert.equal(l.writes.length, writes, 'the same rev again is already held');

  l.agentsFrame({ version: AGENTS_API_VERSION, ok: false, error: 'exit 1', rev: NOW + 10 });
  assert.equal(l.freshness().ok, false);
  assert.match(l.freshness().detail, /agents-api's listing is failing \(exit 1\)/);
  assert.equal(l.doc().items['agent-1'].state, 'idle', 'and nothing it held is taken back');
});

test('the list held moves forward only: a whole list replaces it, a frame adds to it, an older one is ignored', () => {
  let held = agentsListingEmpty();
  // A record's rev is never above its list's: the two come off one clock in agents-api.
  const full = agentsListingApply(held, answer([record('agent-1', 'working', { rev: 100 }), record('agent-2', 'idle', { rev: 100 })], { rev: 100, orphans: ['agent-9'] }));

  assert.equal(full.moved, true);
  held = full.held;
  assert.deepEqual([...held.conversations.keys()], ['agent-1', 'agent-2']);
  assert.equal(held.orphans, 1);
  assert.equal(held.rev, 100);

  const frame = agentsListingApply(held, {
    ok: true, rev: 110, changed: [record('agent-1', 'idle', { rev: 110 })], gone: ['agent-2'],
  });

  assert.equal(frame.moved, true);
  assert.deepEqual([...frame.held.conversations.keys()], ['agent-1']);
  assert.equal(frame.held.conversations.get('agent-1').state, 'idle');
  assert.equal(frame.held.podStartedAt, held.podStartedAt, 'a frame does not say it, so it is kept');

  // A read answered rev 120 before a frame of rev 110 arrived: the frame is in the read already.
  const ahead = agentsListingApply(held, answer([record('agent-1', 'input')], { rev: 120 })).held;

  assert.equal(agentsListingApply(ahead, { ok: true, rev: 110, changed: [record('agent-1', 'idle')], gone: [] }).moved, false);
  assert.equal(agentsListingApply(ahead, { ok: true, rev: 110, changed: [record('agent-1', 'idle')], gone: [] }).held, ahead);
  assert.equal(agentsListingApply(ahead, { ok: false, rev: 130 }).held, ahead, 'not ok is doubt');
  assert.equal(agentsListingApply(ahead, { ok: true, rev: 130, full: true }).held, ahead, 'a whole list that is not one ends nothing');
  const nothing = agentsListingEmpty();

  assert.equal(agentsListingApply(nothing, { ok: true, rev: 130, changed: [record('agent-1', 'idle')], gone: [] }).held, nothing, 'what moved, with no list to move it in');
  assert.equal(agentsListingApply(ahead, answer([record('agent-1', 'input')], { rev: 130 })).moved, false, 'the same records again');
});

test('the floor reads the whole list a minute after the last read, stream or no stream', () => {
  assert.equal(agentsListingDue(0, NOW), true, 'never read');
  assert.equal(agentsListingDue(NOW - AGENTS_LISTING_FLOOR_MS + 1, NOW), false);
  assert.equal(agentsListingDue(NOW - AGENTS_LISTING_FLOOR_MS, NOW), true);
  assert.equal(AGENTS_LISTING_FLOOR_MS, 60_000);

  // A minute of a healthy stream: frames fold in, the floor still reads at the minute; a doorbell's
  // read in between puts it back.
  const l = { readAt: NOW };
  const reads = [];

  for (let t = NOW; t <= NOW + 120_000; t += 15_000) {
    if (t === NOW + 75_000) {
      l.readAt = t; // the doorbell
    }
    if (agentsListingDue(l.readAt, t)) {
      reads.push((t - NOW) / 1000);
      l.readAt = t;
    }
  }
  assert.deepEqual(reads, [60]);
  assert.match(server, /setInterval\(listingFloor, AGENTS_LISTING_FLOOR_MS \/ 4\);/);
  assert.match(slice('listingFloor'), /agentsListingDue\(listingReadAt, Date\.now\(\)\)/);
  assert.match(slice('listingWork'), /listingReadAt = started;/);
});

test('a stream that ends is opened again soon after a good one, and after a doubling wait while each fails', () => {
  assert.equal(agentsListingRetry(0, 10), AGENTS_LISTING_RETRY_MS);
  let wait = 0;
  const waits = [];

  for (let i = 0; i < 10; i++) {
    wait = agentsListingRetry(wait, 50);
    waits.push(wait);
  }
  assert.deepEqual(waits.slice(0, 4), [2_000, 4_000, 8_000, 16_000]);
  assert.equal(waits.at(-1), AGENTS_LISTING_RETRY_MAX_MS);
  assert.equal(agentsListingRetry(AGENTS_LISTING_RETRY_MAX_MS, AGENTS_LISTING_FLOOR_MS), AGENTS_LISTING_RETRY_MS, 'it had been up');

  const follow = slice('followAgents');

  assert.ok(follow.indexOf('await listingTick()') < follow.indexOf("follow('/conversations/stream', agentsFrame)"), 'a read, which supervises, before each stream');
  assert.match(follow, /retryMs = agentsListingRetry\(retryMs, lasted\);/);
});

// ── The client's stream ─────────────────────────────────────────────────────────────────────

test('frames are read out of server-sent events; comments and a frame cut short are not frames', () => {
  const { frames, rest } = eventStreamFrames(': open\n\ndata: {"a":1}\n\n: beat\n\ndata: {"b":2}\r\n\r\ndata: not json\n\ndata: {"c":');

  assert.deepEqual(frames, [{ a: 1 }, { b: 2 }]);
  assert.equal(rest, 'data: {"c":');
});

const TOKEN = 'c'.repeat(64);

/**
 * A stream the test writes, a chunk at a time, and a fetch that answers with it. Aborting the fetch
 * errors the body, as a real one does.
 */
function streamed(status = 200, version = AGENTS_API_VERSION) {
  let controller;
  const body = new ReadableStream({
    start(c) {
      controller = c;
    },
  });
  const response = new Response(body, { status, headers: { 'x-state-api': String(version) } });

  return {
    asked:  [],
    fetch:  async function(url, init) {
      this.asked.push({ url, token: init.headers['x-state-token'] });
      init.signal.addEventListener('abort', () => {
        try {
          controller.error(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
        } catch { /* already closed */ }
      });

      return response;
    },
    push: (text) => controller.enqueue(new TextEncoder().encode(text)),
    end:  () => controller.close(),
  };
}

test('the client follows a stream: each frame in order, and why it ended', async() => {
  const s = streamed();
  const api = agentsApiSupervisor({ fetch: (...args) => s.fetch(...args), exec: async() => ({ out: `token ${ TOKEN }` }) });

  api.held.token = TOKEN;
  const frames = [];
  const following = api.follow('/conversations/stream', (f) => frames.push(f));

  s.push(': open\n\ndata: {"full":true,"rev":1}\n\n');
  s.push('data: {"rev":2,"chan');
  s.push('ged":[]}\n\n');
  await sleep(10);
  assert.equal(api.report().stream.open, true);
  assert.equal(api.report().stream.frames, 2);
  s.end();
  assert.equal(await following, 'the service closed it');
  assert.deepEqual(frames, [{ full: true, rev: 1 }, { rev: 2, changed: [] }]);
  assert.deepEqual(s.asked, [{ url: 'http://agents-api.dev-agents.svc:8111/conversations/stream', token: TOKEN }]);
  assert.equal(api.report().stream.open, false);
  assert.equal(api.report().stream.ended, 'the service closed it');
});

test('a stream refused or gone quiet ends, without an exec: the next read supervises', async() => {
  const execs = [];
  const exec = async(v) => execs.push(v);
  const no = streamed(401);
  const refused = agentsApiSupervisor({ fetch: (...args) => no.fetch(...args), exec });

  assert.match(await refused.follow('/conversations/stream', () => {}), /refused: it does not know this token \(401\)/);
  const old = streamed(200, AGENTS_API_VERSION - 1);
  const older = agentsApiSupervisor({ fetch: (...args) => old.fetch(...args), exec });

  assert.match(await older.follow('/conversations/stream', () => {}), /refused: it speaks version/);
  assert.deepEqual(execs, []);

  const quiet = streamed();
  const silent = agentsApiSupervisor({ fetch: (...args) => quiet.fetch(...args), exec });

  quiet.push(': open\n\n');
  assert.equal(await silent.follow('/conversations/stream', () => {}, { silentMs: 50 }), 'nothing arrived for 0s');

  const stop = new AbortController();
  const held = streamed();
  const stopping = agentsApiSupervisor({ fetch: (...args) => held.fetch(...args), exec }).follow('/conversations/stream', () => {}, { signal: stop.signal });

  await sleep(5);
  stop.abort();
  assert.equal(await stopping, 'it was stopped');
  assert.deepEqual(execs, []);
});

// ── agents-api for real: /conversations/now, and the stream into the held list ──────────────

const PORT = 22000 + (process.pid % 2000);
const STATE_TOKEN = 'd'.repeat(64);
let tmp;
let child;
let states;
let runs;

const stateLine = (id, alive, wrote, hook = {}) => [id, alive, wrote, JSON.stringify(hook)].join('\t');
const listingOf = (...lines) => `${ lines.join('\n') }\n@@end\n`;

async function ask(url, token = STATE_TOKEN) {
  const resp = await fetch(`http://127.0.0.1:${ PORT }${ url }`, { headers: { 'x-state-token': token } });

  return { status: resp.status, answer: await resp.json() };
}

const runCount = () => fs.readFileSync(runs, 'utf8').split('\n').filter(Boolean).length;
const stateIn = (got, id) => got.conversations.find((c) => c.id === id)?.state;

function writeFile(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-api-a2-'));
  const seed = path.join(tmp, 'seed');
  const root = path.join(tmp, 'workspace');
  const nowS = Math.floor(Date.now() / 1000);

  fs.mkdirSync(seed, { recursive: true });
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  for (const shared of ['agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, shared));
  }
  states = path.join(tmp, 'states.txt');
  runs = path.join(tmp, 'runs.txt');
  writeFile(runs, '');
  // The listing as the files were when the run began, printed a moment later: a run is not instant.
  writeFile(path.join(seed, 'sessions.sh'), `#!/bin/sh\nif [ "$1" = states-all ]; then\n  out=$(cat ${ states })\n  echo run >> ${ runs }\n  sleep 0.5\n  printf '%s\\n' "$out"\nfi\n`, 0o755);
  writeFile(states, listingOf(
    stateLine('agent-1', 'yes', 2, { event: 'UserPromptSubmit', at: new Date().toISOString() }),
    stateLine('p-ws-9', 'no', -1, { event: 'SessionEnd', at: new Date().toISOString() }),
  ));
  for (const id of ['agent-1', 'p-ws-1']) {
    fs.mkdirSync(path.join(root, 'sessions', id), { recursive: true });
  }
  writeFile(path.join(tmp, 'proc/1/stat'), `1 (boot sh) S ${ Array.from({ length: 18 }, () => '0').join(' ') } 0 0 0\n`);
  writeFile(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ nowS - 3600 }\n`);
  writeFile(path.join(tmp, 'token'), STATE_TOKEN, 0o600);
  execFileSync('chmod', ['-R', 'a+rX', root]);

  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      STATE_API_PORT:       String(PORT),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: root,
      STATE_API_PROC:       path.join(tmp, 'proc'),
      STATE_API_AGED_MS:    '300',
      STATE_API_WAIT_MS:    '4000',
    },
    stdio: 'ignore',
  });

  for (let i = 0; i < 100; i++) {
    try {
      await ask('/healthz');
      break;
    } catch {
      await sleep(100);
    }
  }
});

after(() => {
  child?.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('/conversations/now answers from a run that began after the ask, where /conversations answers from its cache', async() => {
  const first = (await ask('/conversations')).answer;

  assert.equal(first.ok, true, first.error);
  assert.equal(stateIn(first, 'agent-1'), 'working');
  assert.deepEqual(first.orphans, ['p-ws-9']);

  // The hook writes its state file, then rings: the cached list is from before it.
  writeFile(states, listingOf(stateLine('agent-1', 'yes', 400, { event: 'Stop', at: new Date().toISOString() })));
  const cached = (await ask('/conversations')).answer;

  assert.equal(stateIn(cached, 'agent-1'), 'working', 'a list read a moment ago is still served');
  const before = runCount();
  const now = await ask('/conversations/now');

  assert.equal(now.status, 200);
  assert.equal(now.answer.ok, true, now.answer.error);
  assert.equal(stateIn(now.answer, 'agent-1'), 'idle');
  assert.ok(now.answer.rev > first.rev);
  assert.deepEqual(now.answer.orphans, []);
  assert.equal(runCount(), before + 1, 'one run for it');
});

test('/conversations/now does not take a run that was already going when it was asked', async() => {
  // Past the service's FRESH_MS, so the next ordinary read starts a run.
  await sleep(2_700);
  writeFile(states, listingOf(stateLine('agent-1', 'yes', 400, { event: 'Stop', at: new Date(Date.now() - 400_000).toISOString() })));
  const before = runCount();
  // An ordinary read starts a run, which reads the files now and answers half a second later.
  const going = ask('/conversations');

  await sleep(150);
  writeFile(states, listingOf(stateLine('agent-1', 'yes', 1, { event: 'UserPromptSubmit', at: new Date().toISOString() })));
  const now = (await ask('/conversations/now')).answer;

  assert.equal(stateIn((await going).answer, 'agent-1'), 'idle', 'the run that was going read the files before the change');
  assert.equal(stateIn(now, 'agent-1'), 'working', 'the answer is from the run after it');
  assert.equal(runCount(), before + 2);
});

test('/conversations/now refuses what /conversations refuses', async() => {
  const bad = await ask(`/conversations/now?workspace=${ encodeURIComponent('a b') }`);

  assert.equal(bad.answer.ok, false);
  assert.equal((await ask('/conversations/now', 'wrong')).status, 401);
  const one = (await ask('/conversations/now?workspace=ws')).answer;

  assert.deepEqual(one.conversations.map((c) => c.id), ['p-ws-1']);
});

test('dev-api\'s client follows the real stream into the list it holds', async() => {
  const api = agentsApiSupervisor({
    url:   `http://127.0.0.1:${ PORT }`,
    fetch: (...args) => fetch(...args),
    exec:  async() => ({ out: `token ${ STATE_TOKEN }` }),
  });
  let held = agentsListingApply(agentsListingEmpty(), { ...(await api.call('/conversations')), full: true }).held;
  const moved = [];
  const stop = new AbortController();
  const following = api.follow('/conversations/stream', (frame) => {
    const taken = agentsListingApply(held, frame);

    held = taken.held;
    if (taken.moved) {
      moved.push(frame);
    }
  }, { signal: stop.signal });

  await sleep(300);
  assert.equal(moved.length, 0, 'the first frame is the list already held');
  writeFile(states, listingOf(stateLine('agent-1', 'yes', 500, { event: 'Stop', at: new Date(Date.now() - 400_000).toISOString() })));
  for (let i = 0; i < 60 && !moved.length; i++) {
    await sleep(100);
  }
  stop.abort();
  assert.match(await following, /stopped/);
  assert.equal(moved.length, 1, 'a frame for what moved');
  assert.equal(held.conversations.get('agent-1').state, 'idle');
  assert.equal(api.report().stream.ended, 'it was stopped');
});

// ── The wiring ──────────────────────────────────────────────────────────────────────────────

test('nothing in dev-api execs states-all; the listing reads agents-api and follows its stream', () => {
  assert.doesNotMatch(server, /'states-all'/);
  assert.doesNotMatch(slice('listingTick') + slice('listingWork'), /podExec|states-all/);
  // The adopted pod's own client since multi-user P3.4; a person's own pod's list is read through theirs.
  assert.match(slice('listingWork'), /agentsApiClient\.call\(fresh \? '\/conversations\/now' : '\/conversations'\)/);
  assert.match(slice('personPodListings'), /client\.call\(fresh \? '\/conversations\/now' : '\/conversations'\)/);
  assert.match(slice('followAgents'), /agentsApiClient\.follow\('\/conversations\/stream', agentsFrame\)/);
  assert.match(server, /setTimeout\(\(\) => followAgents\(\)/);
  // The pod is looked up for what is done in it, not asked for with an exec nobody read.
  assert.doesNotMatch(server, /agentSessions\('ids'\)/);
  assert.doesNotMatch(server, /function agentsApiTick\(|function rowOf\(|let agentSeen\b|const LISTING_MS\b/);
});

test('agents-api\'s new route is a new path, so its version and the two that want it stay as they were', async() => {
  const service = read('seed/agent/state-api.mjs');

  assert.match(service, /\['\/conversations\/now', async\(url\) => \{/);
  assert.equal(Number(/^const VERSION = (\d+);$/m.exec(service)[1]), AGENTS_API_VERSION);
  assert.equal(Number(/^const WANT_VERSION = (\d+);$/m.exec(read('pod-state.ts'))[1]), AGENTS_API_VERSION);
  assert.equal(AGENTS_API_VERSION, 3);
  const generated = read('seed.generated.ts');
  const files = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();

  assert.equal(files['state-api.mjs'], await seedCopyOf('state-api.mjs', service), 'the seed carries it');
});

test('/system/agents-api says what the stream and the listing hold, and the OpenAPI document says so too', () => {
  const status = slice('agentsApiStatus');

  assert.match(status, /listing: \{/);
  assert.match(status, /orphans:\s+agentsHeld\.orphans,/);
  const openapi = read('dev-api/openapi.mjs');
  const spec = openapi.slice(openapi.indexOf("'/system/agents-api': {"), openapi.indexOf("'/system/stats': {"));

  assert.match(spec, /stream, listing \}/);
  assert.match(spec, /`orphans`/);
});

// ── A turn shorter than agents-api's tick ───────────────────────────────────────────────────

test('the firing that moved the hook is counted only where the state shows no edge for it', () => {
  const was = (state, hookAt = '2026-11-14T11:59:57.000Z') => ({ state, hookAt, stops: 2, asks: 1 });
  const stop = { at: '2026-11-14T12:00:02.000Z', event: 'Stop', notification: '' };
  const ask = { at: '2026-11-14T12:00:02.000Z', event: 'Notification', notification: 'permission_prompt' };

  assert.deepEqual(agentsListingUnseen(was('idle'), stop, 'idle'), { stops: 1, asks: 0 }, 'idle to idle: the whole turn fell between two reads');
  assert.deepEqual(agentsListingUnseen(was('finished'), stop, 'idle'), { stops: 1, asks: 0 });
  assert.deepEqual(agentsListingUnseen(was('working'), stop, 'idle'), { stops: 0, asks: 0 }, 'the edge counts this one');
  assert.deepEqual(agentsListingUnseen(was('idle'), stop, 'working'), { stops: 0, asks: 0 }, 'a subagent still writing: the edge to come counts it');
  assert.deepEqual(agentsListingUnseen(was('idle', stop.at), stop, 'idle'), { stops: 0, asks: 0 }, 'the same stamp read again');
  assert.deepEqual(agentsListingUnseen(was('idle', ''), stop, 'idle'), { stops: 0, asks: 0 }, 'no stamp before: adopted, not announced');
  assert.deepEqual(agentsListingUnseen(was('gone'), stop, 'idle'), { stops: 0, asks: 0 });
  assert.deepEqual(agentsListingUnseen(null, stop, 'idle'), { stops: 0, asks: 0 });
  assert.deepEqual(agentsListingUnseen(was('idle'), { ...stop, event: 'Notification', notification: 'idle_prompt' }, 'idle'), { stops: 0, asks: 0 }, 'an idle prompt is not a turn');
  assert.deepEqual(agentsListingUnseen(was('idle'), { ...stop, event: 'SessionStart' }, 'idle'), { stops: 0, asks: 0 });
  assert.deepEqual(agentsListingUnseen(was('input'), ask, 'input'), { stops: 0, asks: 1 }, 'answered and asked again between two reads');
  assert.deepEqual(agentsListingUnseen(was('working'), ask, 'input'), { stops: 0, asks: 0 }, 'the edge counts this one');
});

test('a whole turn between two reads moves stops once, and reading it again moves nothing', async() => {
  let list = [record('agent-1', 'idle', { event: 'Stop', at: '2026-11-14T11:59:50.000Z' })];
  let rev = NOW;
  const l = listing({ api: async() => answer(list, { rev }) });

  await l.listingTick();
  assert.equal(l.doc().items['agent-1'].stops, 0, 'adopted');
  // Prompted and stopped again inside two seconds: the listing never saw it working.
  list = [record('agent-1', 'idle', { event: 'Stop', at: '2026-11-14T12:00:01.900Z' })];
  rev += 10;
  l.clock.t += 2_000;
  await l.listingTick();
  assert.deepEqual([l.doc().items['agent-1'].state, l.doc().items['agent-1'].stops], ['idle', 1]);
  assert.equal(l.writes.length, 2, 'written, so whoever compares stops hears it');
  rev += 10;
  l.clock.t += 2_000;
  await l.listingTick();
  assert.equal(l.doc().items['agent-1'].stops, 1, 'the same stamp is not a second turn');
  // A Stop while a subagent is still writing, then the edge to idle: one turn, one count.
  list = [record('agent-1', 'working', { event: 'Stop', at: '2026-11-14T12:00:08.000Z' })];
  rev += 10;
  l.clock.t += 4_000;
  await l.listingTick();
  list = [record('agent-1', 'idle', { event: 'Stop', at: '2026-11-14T12:00:08.000Z' })];
  rev += 10;
  l.clock.t += 4_000;
  await l.listingTick();
  assert.equal(l.doc().items['agent-1'].stops, 2);
});
