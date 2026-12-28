// A structured chat's status row says how long its turn has run, "Working for 22s", as on tmux (10027's review, A). The
// page has no screen to read it from: it takes the turn's start from the adapter's own frames. That is the running
// turn's record in the adapter's state (`turnId`, and that turn's `createdAt`), else the turn's first event
// (`turn_start`, by its `ts`). It is kept through the events after it, which come without the turns, and a reload
// mid-turn reads it again from the snapshot agents-api sends first. claude's subagents come in the same state
// (`subagents`, the rows and turn start agents-api sends a tmux read), kept as a read's are (`sentSubagents`, which the
// subagent rows and `turnAt` are made from), so background work still counts once the turn ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { workingLabel } from '../subagent-show.mjs';
import {
  read, makeRig, flush, socketOf, connected,
} from './chat-p1-page-rig.mjs';

/** ChatPane's own `workingWords`, run on a stand-in `this`. */
const workingWords = (() => {
  const pane = read('components/ChatPane.vue');
  const at = pane.indexOf('    workingWords() {', pane.indexOf('  computed: {'));

  assert.ok(at > 0, 'ChatPane has workingWords');

  // eslint-disable-next-line no-new-func
  return new Function('workingLabel', `return function ${ pane.slice(at + 4, pane.indexOf('\n    },', at) + 6) }`)(workingLabel);
})();
/** The row's words for the page's conversation `mod`: its state, and its subagents and their turn as the conversation keeps them. */
const words = (mod, now) => workingWords.call({
  state: mod.state.value, turnAt: mod.sentSubagents.value?.turnAt || '', subagents: mod.sentSubagents.value?.rows || [], clock: now,
});

const T0 = Date.parse('2026-12-20T10:00:00.000Z');

/** A claude adapter with a turn running since T0, as sendTurn leaves its state, and what it writes to claude. */
function claudeWorking() {
  const adapter = new ClaudeStreamAdapter({ id: 'conv-since', spawn: () => null });

  adapter.started = true;
  adapter.proc = { stdin: { destroyed: false } };
  adapter._writeJson = () => {};
  adapter.sendTurn('make the marker').catch(() => {});
  for (const turn of adapter.state.turns) {
    turn.createdAt = T0;
  }

  return adapter;
}

const stateOf = (mod, state) => socketOf(mod).say({ kind: 'adapter_state', adapter: 'stream-json', state });
const eventOf = (mod, event) => socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event });

async function page(first) {
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(mod);
  stateOf(mod, first);
  await flush();

  return mod;
}

test('the running turn\'s start, from its record in the state: kept through events and an ask, read again on a reload', async() => {
  const adapter = claudeWorking();
  const mod = await page(adapter.snapshot());

  assert.equal(adapter.state.phase, 'working');
  assert.equal(mod.state.value.since, new Date(T0).toISOString());
  assert.equal(words(mod, T0 + 22_000), 'Working for 22s', 'the row says how long');

  // The events after it come without the turns.
  eventOf(mod, { type: 'turn_delta', turnId: adapter.state.turnId, channel: 'text', text: 'On it.', ts: T0 + 5_000 });
  eventOf(mod, {
    type: 'tool_call', turnId: adapter.state.turnId, ts: T0 + 6_000, toolCall: { toolCallId: 'tc-1', name: 'Bash', rawInput: { command: 'ls' }, status: 'in_progress' },
  });
  await flush();
  assert.equal(mod.state.value.since, new Date(T0).toISOString(), 'kept through the events');

  // claude asks in the middle of the turn, and is answered: still the same turn.
  adapter._handleControlRequest({
    type: 'control_request', request_id: 'cr-1', request: {
      subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_1',
    },
  });
  stateOf(mod, adapter.snapshot());
  await flush();
  assert.equal(mod.state.value.since, new Date(T0).toISOString(), 'through an ask');

  // A reload mid-turn: a new page, and the snapshot agents-api sends first.
  const reloaded = await page(adapter.snapshot());

  assert.equal(reloaded.state.value.since, new Date(T0).toISOString(), 'after a reload');
  assert.equal(words(reloaded, T0 + 65_000), 'Working for 1m 05s');

  // The turn ends: no start, and nothing counts on.
  adapter.updateState({ phase: 'idle', activeRequests: [], turnId: null }, false);
  stateOf(mod, adapter.snapshot());
  await flush();
  assert.equal(mod.state.value.since, '');
  assert.equal(words(mod, T0 + 70_000), 'Working', 'no turn: no duration of its own');
});

test('a turn no state has named yet starts with its first event; the state\'s record wins once it comes', async() => {
  const mod = await page({ phase: 'idle', turns: [], activeRequests: [], turnId: null });

  eventOf(mod, { type: 'turn_start', turnId: 'turn-a', text: 'go', ts: T0 + 1_000 });
  await flush();
  assert.equal(mod.state.value.since, new Date(T0 + 1_000).toISOString(), 'by the event\'s time');
  eventOf(mod, { type: 'turn_delta', turnId: 'turn-a', channel: 'text', text: 'Going.', ts: T0 + 2_000 });
  await flush();
  assert.equal(mod.state.value.since, new Date(T0 + 1_000).toISOString(), 'kept through the next event');
  // A state that names the turn with no record of it keeps what the event said.
  stateOf(mod, { phase: 'working', turns: [], activeRequests: [], turnId: 'turn-a' });
  await flush();
  assert.equal(mod.state.value.since, new Date(T0 + 1_000).toISOString());
  eventOf(mod, { type: 'turn_start', turnId: 'turn-a', text: 'go', ts: T0 + 9_000 });
  await flush();
  assert.equal(mod.state.value.since, new Date(T0 + 1_000).toISOString(), 'the same turn\'s event again changes nothing');
  // The record, among the turns before it, may say its time as ISO (a history read back).
  stateOf(mod, {
    phase:          'working',
    activeRequests: [],
    turnId:         'turn-a',
    turns:          [
      { id: 'user-turn-0', role: 'user', text: 'before', createdAt: T0 - 60_000 }, { id: 'turn-0', role: 'assistant', text: 'done', createdAt: T0 - 60_000 },
      { id: 'user-turn-a', role: 'user', text: 'go', createdAt: new Date(T0).toISOString() }, { id: 'turn-a', role: 'assistant', text: '', status: 'working', createdAt: new Date(T0).toISOString() },
    ],
  });
  await flush();
  assert.equal(mod.state.value.since, new Date(T0).toISOString(), 'the running turn\'s own record');

  // The next turn is its own, whichever frame names it first.
  eventOf(mod, { type: 'turn_end', turnId: 'turn-a', ts: T0 + 30_000 });
  await flush();
  assert.equal(mod.state.value.since, '', 'ended by its event');
  eventOf(mod, { type: 'turn_start', turnId: 'turn-b', text: 'again', ts: T0 + 40_000 });
  await flush();
  assert.equal(mod.state.value.since, new Date(T0 + 40_000).toISOString());
  stateOf(mod, { phase: 'working', turns: [], activeRequests: [], turnId: 'turn-c' });
  await flush();
  assert.equal(mod.state.value.since, '', 'a turn kept for another id is not this one\'s');
});

test('claude\'s subagents come with the state, as a tmux read\'s do, and count once the turn has ended', async() => {
  const turnAt = new Date(T0).toISOString();
  const row = {
    id: 'af281f8569e18851b', launchId: 'toolu_task', kind: 'agent', name: 'Explore', description: 'look around', state: 'working', startedAt: new Date(T0 + 2_000).toISOString(), runFrom: new Date(T0 + 2_000).toISOString(),
  };
  const mod = await page({
    phase: 'idle', turns: [], activeRequests: [], turnId: null, subagents: { rows: [row], turnAt },
  });

  assert.deepEqual([mod.sentSubagents.value.rows.map((r) => r.id), mod.sentSubagents.value.turnAt], [['af281f8569e18851b'], turnAt]);
  assert.equal(words(mod, T0 + 23_000), 'Working for 23s', 'background work, counted from its turn');
  stateOf(mod, { phase: 'idle', turns: [], activeRequests: [], turnId: null });
  await flush();
  assert.deepEqual(mod.sentSubagents.value.rows.map((r) => r.id), ['af281f8569e18851b'], 'a state without them keeps them');
  stateOf(mod, {
    phase: 'idle', turns: [], activeRequests: [], turnId: null, subagents: { rows: [], turnAt },
  });
  await flush();
  assert.deepEqual(mod.sentSubagents.value.rows, [], 'and one with none has none');
});
