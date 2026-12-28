// A structured chat hears two kinds of frame: the whole state, and one event for each thing that happens between two
// states. Here the real adapters, over a CLI that says what it is told to, feed two chats: one hears every frame, the
// other a whole state in each event's place. After every event both draw the same messages, state, card and red line. On
// 0.3.1072 they did not: a chat went idle as a reply ended though claude had the next message already, the first words of
// a turn claude started by itself were added to the reply before it, and a call agy was still at was drawn as over.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { heardEvent, heardState } from '../chat-adapter.ts';
import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';
import { openChat, rig, settle } from './chat-whole-rig.mjs';

const homes = [];
const open = [];

afterEach(async() => {
  for (const chat of open.splice(0)) {
    await chat.done();
  }
  homes.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

/** A CLI of a test's own: `says` puts a line on its stdout, `got` is what it was sent, and `answer` may reply to each. */
function cliOf(answer) {
  const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1 });
  const got = [];
  const says = (...lines) => lines.forEach((line) => proc.stdout.write(`${ JSON.stringify(line) }\n`));
  const exit = (code) => ['exit', 'close'].forEach((event) => proc.emit(event, code, null));

  proc.kill = () => exit(0);
  proc.stdin.on('data', (chunk) => String(chunk).split('\n').filter(Boolean).forEach((line) => {
    got.push(JSON.parse(line));
    answer(got.at(-1), says);
  }));

  return { got, says, exit, spawn: () => proc };
}

/** What a chat draws. When a reply began is left out: an event does not say it, so until the next state it is its first word's. */
function drawn({ messages, state, pane, error, alive, attached }) {
  return JSON.parse(JSON.stringify({
    messages: messages.value.map((m) => (m.role === 'assistant' ? { ...m, at: '' } : m)), state: state.value, pane: pane.value, error: error.value, alive: alive.value, attached: attached.value,
  }));
}

/** An adapter with its two chats: `heard` is every event so far by name, and each is checked as it comes. */
async function chatsOf(Adapter, cli, { mode, adapter: name }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-adapter-events-'));
  const adapter = new Adapter({ id: 'conv-fake-1', spawn: cli.spawn, sessionsDir: dir, home: dir, cwd: dir });
  const heard = [];
  let differs = null;

  homes.push(dir);
  const byEvents = await openChat({ source: { mode, adapter: name } });
  const byStates = await openChat({ source: { mode, adapter: name }, again: true });

  open.push(byEvents, byStates);
  await settle();
  const [events, states] = rig.sockets;

  events.open();
  states.open();
  adapter.on('state', (state) => [events, states].forEach((socket) => socket.say({ kind: 'adapter_state', id: 'conv-fake-1', state })));
  adapter.on('event', (event) => {
    heard.push(event.type);
    events.say({ kind: 'adapter_event', id: 'conv-fake-1', event });
    states.say({ kind: 'adapter_state', id: 'conv-fake-1', state: adapter.snapshot() });
    try {
      assert.deepEqual(drawn(byEvents.chat), drawn(byStates.chat), `after ${ event.type }, the ${ heard.length }th event`);
    } catch (e) {
      differs ||= e;
    }
  });
  await adapter.startSession();

  return {
    adapter, heard, chat: byEvents.chat,
    /** What was said has been heard, and the two chats were the same after each event of it. */
    async same() {
      await settle(30);
      if (differs) {
        throw differs;
      }
    },
  };
}

const lastSent = (cli) => cli.got.findLast((m) => m.type === 'user');
const taken = (cli, sent = lastSent(cli)) => cli.says({ type: 'user', isReplay: true, uuid: sent.uuid, message: sent.message }, { type: 'system', subtype: 'init', session_id: 's1', model: 'model-a', permissionMode: 'default' });
const delta = (type, more) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type, ...more } } });
const word = (text) => delta('text_delta', { text });
const thought = (thinking) => delta('thinking_delta', { thinking });
const over = (more = {}) => ({ type: 'result', subtype: 'success', result: 'x', usage: { input_tokens: 5 }, ...more });

async function claude() {
  const cli = cliOf((msg, says) => {
    if (msg.request?.subtype === 'initialize') {
      setImmediate(() => says({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }));
    }
  });
  const chats = await chatsOf(ClaudeStreamAdapter, cli, { mode: 'claude', adapter: 'stream-json' });

  return {
    cli, ...chats,
    async send(text, attachments) {
      chats.adapter.sendTurn(text, attachments).catch(() => {});
      await settle(30);
    },
  };
}

test('claude: a turn with thoughts, words, a call, a permission and a question', async() => {
  const { cli, adapter, heard, chat, send, same } = await claude();

  await send('hello', [{ data: 'aGk=', mimeType: 'image/png' }]);
  taken(cli);
  cli.says(thought('Let me '), thought('see.'), word('Looking '), word('now.'));
  cli.says({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } });
  cli.says({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't1' } });
  await same();
  assert.equal(chat.state.value.phase, 'permission');
  // Said while the card is up: the chat still waits on it.
  cli.says(word(' Still here.'));
  await same();
  assert.equal(chat.state.value.phase, 'permission');
  cli.says({
    type: 'control_request', request_id: 'r2', request: {
      subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 't2', input: { questions: [{ question: 'Which?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }] }] },
    },
  });
  await same();
  await adapter.respondToRequest('r1', 'allow');
  await adapter.respondToUserInput('r2', { 'Which?': 'Red' });
  cli.says({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a\nb' }] } }, word('Two files.'));
  await adapter.setModel('model-b', 'high');
  await adapter.setMode('plan');
  cli.says(over());
  await same();
  assert.equal(chat.messages.value[1].text, 'Looking now. Still here.Two files.');
  assert.deepEqual([...new Set(heard)].sort(), ['model_changed', 'request_open', 'request_resolved', 'tool_call', 'tool_result', 'turn_delta', 'turn_end', 'turn_start']);
});

test('claude: with a message to go on to, the chat does not go idle as a reply ends; a turn it starts by itself is its own', async() => {
  const { cli, chat, send, same } = await claude();

  await send('first');
  cli.says({ type: 'command_lifecycle', state: 'started', command_uuid: 'other' });
  taken(cli);
  cli.says(word('First.'));
  await send('second');
  const second = lastSent(cli);

  assert.equal(second.message.content[0].text, 'second', 'claude has it while its turn runs');
  cli.says(over());
  await same();
  assert.equal(chat.state.value.phase, 'working');
  taken(cli, second);
  cli.says(word('Second.'), over());
  await same();
  assert.equal(chat.state.value.phase, 'idle');
  // A background agent's end: claude's init and words, with nothing sent.
  cli.says({ type: 'system', subtype: 'init', session_id: 's1' }, word('It is done.'));
  await same();
  assert.deepEqual(chat.messages.value.map((m) => m.text), ['first', 'First.', 'second', 'Second.', 'It is done.']);
});

test('claude: errors, a Stop, an exit and a rest', async() => {
  const { cli, adapter, heard, chat, send, same } = await claude();

  await send('one');
  taken(cli);
  cli.says(word('Trying'), over({ subtype: 'error_max_turns', is_error: true, result: 'Reached maximum number of turns (1)' }));
  await same();
  assert.match(chat.error.value, /most steps one message allows/);
  await send('two');
  taken(cli);
  cli.says(over({ is_error: true, result: 'FAKE usage limit reached' }));
  await same();
  assert.equal(chat.error.value, 'FAKE usage limit reached');
  await send('three');
  taken(cli);
  cli.says(word('Going'));
  adapter.interruptTurn();
  cli.says(over({ terminal_reason: 'aborted_streaming' }));
  await same();
  await send('four');
  taken(cli);
  cli.says(word('Dy'));
  await same();
  cli.exit(1);
  await same();
  assert.equal(chat.state.value.phase, 'gone');
  assert.equal(chat.error.value, '', 'the status row says it');
  await adapter.close('rest');
  await same();
  assert.equal(heard.at(-1), 'session_closed');
});

test('agy: a turn with a call still going, a permission, a message in the queue and an error', async() => {
  let prompt = 0;
  const cli = cliOf((msg, says) => {
    if (msg.method === 'session/prompt') {
      prompt = msg.id;
    } else if (msg.method && msg.id !== undefined) {
      setImmediate(() => says({ jsonrpc: '2.0', id: msg.id, result: msg.method === 'session/new' ? { sessionId: 'agy-1' } : { protocolVersion: 1, agentCapabilities: {} } }));
    }
  });
  const { adapter, heard, chat, same } = await chatsOf(AgyAcpAdapter, cli, { mode: 'agy', adapter: 'acp' });
  const update = (sessionUpdate, more) => cli.says({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate, ...more } } });

  adapter.sendTurn('hello').catch(() => {});
  await settle(30);
  update('agent_thought_chunk', { content: { type: 'text', text: 'Hm.' } });
  update('agent_message_chunk', { content: { type: 'text', text: 'Reading.' } });
  update('tool_call', { toolCallId: 'k1', title: 'read a.txt', kind: 'read', rawInput: { path: 'a.txt' } });
  update('tool_call_update', { toolCallId: 'k1', status: 'in_progress' });
  await same();
  assert.equal(chat.messages.value[1].tools[0].result, undefined, 'still at it');
  cli.says({
    jsonrpc: '2.0', id: 900, method: 'session/request_permission', params: { toolCall: { toolCallId: 'k1', title: 'read a.txt' }, options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }, { optionId: 'n', name: 'No', kind: 'reject_once' }] },
  });
  await same();
  await adapter.respondToRequest('900', 'y');
  update('tool_call_update', { toolCallId: 'k1', status: 'completed', rawOutput: { ok: true } });
  update('current_mode_update', { currentModeId: 'plan' });
  await adapter.sendTurn('queued');
  await same();
  cli.says({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'end_turn', usage: { total: 3 } } });
  await same();
  update('agent_message_chunk', { content: { type: 'text', text: 'Second.' } });
  await same();
  cli.says({ jsonrpc: '2.0', id: prompt, error: { code: 1, message: 'FAKE agy says no' } });
  await same();
  assert.equal(chat.error.value, 'FAKE agy says no');
  assert.deepEqual([...new Set(heard)].sort(), [
    'error', 'model_changed', 'queue_updated', 'request_open', 'request_resolved', 'tool_call', 'tool_result', 'turn_delta', 'turn_end', 'turn_start',
  ]);
});

/* ── A page still taking in the state before: the event comes first ────────────────────────────────────────────── */

const OF = { cli: 'claude', machine: false };
const chatAt = (state) => heardState({ mode: 'stream-json', snapshot: null, messages: [] }, { activeRequests: [], turns: [], phase: 'idle', ...state }, OF);
const events = (chat, ...said) => said.reduce((was, event) => heardEvent(was, event, OF), chat);
const TS = Date.parse('2026-12-28T10:00:00.000Z');

test('events alone take a chat through a turn: the message with its time, the reply, and idle at the end', () => {
  const working = events(chatAt({}), { type: 'turn_start', turnId: 't1', text: 'hello', ts: TS }, { type: 'turn_delta', turnId: 't1', channel: 'text', text: 'Hi.', ts: TS + 1000 });

  assert.equal(working.state.phase, 'working');
  assert.equal(working.state.since, '2026-12-28T10:00:00.000Z');
  assert.deepEqual(working.messages.map((m) => [m.key, m.role, m.text, m.at]), [
    ['user-t1', 'user', 'hello', '2026-12-28T10:00:00.000Z'], ['t1', 'assistant', 'Hi.', '2026-12-28T10:00:01.000Z'],
  ]);
  assert.equal(events(working, { type: 'turn_end', turnId: 't1' }).state.phase, 'idle');
  const asks = events(working, { type: 'request_open', request: { requestId: 'r1', kind: 'permission' } });

  assert.equal(asks.pane.dialog.requestId, 'r1');
  assert.equal(events(asks, { type: 'turn_end', turnId: 't1' }).state.phase, 'permission', 'a subagent\'s ask outlives the turn');
  assert.equal(events(asks, { type: 'request_resolved', requestId: 'r1' }).state.phase, 'working');
});

test('events alone say a new model, an error with its code, and nothing of a CLI that exited', () => {
  const chat = chatAt({ model: 'model-a', effort: 'low', mode: 'default' });
  const { model, effort, mode } = events(chat, { type: 'model_changed', model: 'model-b', effort: 'high' }).state;
  const said = (event) => events(chat, { type: 'error', error: 'FAKE words', ...event }).state.error;

  assert.deepEqual([model, effort, mode], ['model-b', 'high', 'default']);
  assert.equal(said({}), 'FAKE words');
  assert.match(said({ code: 'max-turns' }), /most steps one message allows/);
  assert.equal(said({ failure: 'cli-exited' }), '');
});

test('a message that did not change is the object it was, after an event and after a state', () => {
  const turns = [{ id: 'user-t0', role: 'user', text: 'a' }, { id: 't0', role: 'assistant', text: 'b' }, { id: 't1', role: 'assistant', text: 'c' }];
  const before = chatAt({ turns });
  const word = events(before, { type: 'turn_delta', turnId: 't1', channel: 'text', text: 'd' });
  const again = heardState(before, structuredClone({ activeRequests: [], turns, phase: 'idle' }), OF);

  assert.deepEqual(word.messages.map((m, i) => m === before.messages[i]), [true, true, false]);
  assert.deepEqual(again.messages.map((m, i) => m === before.messages[i]), [true, true, true]);
  assert.equal(events(before, { type: 'queue_updated', queuedFollowUps: [] }).messages, before.messages);
});

test('an error\'s code goes with it: the next one, which has none, is not said in its words', () => {
  const limit = chatAt({ error: 'Reached maximum number of turns (1)', errorCode: 'max-turns' });

  assert.match(limit.state.error, /most steps one message allows/);
  assert.equal(heardState(limit, { activeRequests: [], phase: 'idle', error: 'FAKE later failure' }, OF).state.error, 'FAKE later failure');
});

test('the names it reads are agents-api\'s: any other says nothing', () => {
  const names = Object.values(ADAPTER_EVENT_TYPES);
  const source = fs.readFileSync(new URL('../chat-adapter.ts', import.meta.url), 'utf8');
  const read = [...source.slice(source.indexOf('const EVENTS:'), source.indexOf('\n};\n', source.indexOf('const EVENTS:'))).matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);

  assert.deepEqual(read.filter((name) => !names.includes(name)), []);
  assert.deepEqual(names.filter((name) => !read.includes(name)), ['state', 'session_closed']);
  const before = chatAt({ turns: [{ id: 't1', role: 'assistant', text: 'a' }] });

  assert.equal(events(before, { type: 'text_delta', turnId: 't1', text: 'b', delta: 'b' }).messages, before.messages);
});
