// A structured chat moved to the terminal in one tab, heard by another that has it open: the real manager and adapter.
// The `handoff` event names the adapter the chat leaves in `adapter`, as every event does, and where it goes in `to`.
// A tab opened later is told by the state, `terminal: true`. Both say the same, and the chat can be brought back in it.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { ProviderAdapterManager } from '../seed/agent/provider-adapter.mjs';
import { later, openChat, rig, settle } from './chat-whole-rig.mjs';

const ID = 'conv-fake-1';
const done = [];
// The page's tick, every second and a half, is what goes over a chat with nothing new: here it comes as fast as its other waits.
const realInterval = globalThis.setInterval;

globalThis.setInterval = (fn, ms, ...rest) => realInterval(fn, ms / 100, ...rest);

afterEach(async() => {
  for (const end of done.splice(0).reverse()) {
    await end();
  }
});

/** claude, started: it answers the start and each message, and exits when it is told to go. */
function claude() {
  const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 1 });
  const says = (...lines) => lines.forEach((line) => proc.stdout.write(`${ JSON.stringify(line) }\n`));
  const exit = () => setImmediate(() => ['exit', 'close'].forEach((event) => proc.emit(event, 0, null)));

  proc.kill = exit;
  proc.stdin.on('finish', exit);
  proc.stdin.on('data', (chunk) => String(chunk).split('\n').filter(Boolean).map((line) => JSON.parse(line)).forEach((msg) => {
    if (msg.request?.subtype === 'initialize') {
      setImmediate(() => says({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }));
    } else if (msg.type === 'user') {
      setImmediate(() => says(
        { type: 'user', isReplay: true, uuid: msg.uuid, message: msg.message }, { type: 'system', subtype: 'init', session_id: 's1' },
        { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi.' } } }, { type: 'result', subtype: 'success', result: 'Hi.' },
      ));
    }
  }));

  return proc;
}

test('the other tab hears that the chat went to the terminal, keeps what was said, and hears it come back', async() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-adapter-handoff-'));
  const manager = new ProviderAdapterManager({ sessionsDir: dir });

  done.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  manager.register('stream-json', (opts) => new ClaudeStreamAdapter({ ...opts, spawn: claude, home: dir, cwd: dir, sessionsDir: dir }));
  const { chat, done: close } = await openChat({ source: { mode: 'claude', adapter: 'stream-json' } });

  done.push(close);
  await settle();
  const [socket] = rig.sockets;

  socket.open();
  manager.subscribe(ID, (frame) => socket.say(frame));
  (await manager.attach(ID, { adapter: 'stream-json' })).sendTurn('hello').catch(() => {});
  await settle(50);
  assert.deepEqual([chat.adapterMode.value, chat.messages.value.map((m) => m.text)], ['stream-json', ['hello', 'Hi.']]);
  await manager.handoffToTmux(ID);
  await settle(30);
  assert.equal(chat.adapterMode.value, 'tmux');
  // Ticks go by, and there is no read of the pane here to work the chat out from.
  later(5000);
  await settle(60);
  assert.deepEqual([chat.state.value.phase, chat.state.value.terminal, chat.pane.value.gone], ['absent', true, true]);
  assert.deepEqual(chat.messages.value.map((m) => m.text), ['hello', 'Hi.']);
  await manager.handoffToAdapter(ID, { adapter: 'stream-json' });
  await settle(30);
  assert.equal(chat.adapterMode.value, 'stream-json');
  assert.equal(!!chat.state.value.terminal, false);
});

const OWN = { conversations: [{ id: ID, owner: 'fake-owner', adapter: 'stream-json' }] };
const said = (state) => ({ kind: 'adapter_state', id: ID, features: ['warm'], state: { id: ID, adapter: 'stream-json', ...state } });
const TURNS = [{ id: 't1', role: 'user', text: 'hello' }, { id: 't2', role: 'assistant', text: 'Hi.' }];
const resting = (extra = {}) => said({ phase: 'gone', resting: true, closedReason: 'rest', turns: TURNS, ...extra });
const commands = () => rig.sockets.flatMap((socket) => socket.sent).filter((msg) => msg.cmd && msg.cmd !== 'joins_turns');

/** A chat opened anew, told how it rests, by an agents-api that answers its commands with `answer`. */
async function reopened(state, { list = OWN, answer = () => ({ ok: true }) } = {}) {
  const { chat, done: close } = await openChat({ source: { mode: 'claude', adapter: 'stream-json' }, list, on: { command: answer } });

  done.push(close);
  await settle();
  rig.sockets[0].open();
  rig.sockets[0].say(state);
  await settle();

  return chat;
}

test('a chat opened while its terminal runs says so and starts nothing, whatever is pressed or typed; one at rest is warmed as before', async() => {
  // By its code: what agents-api says is for a page that does not know it.
  const chat = await reopened(resting({ terminal: true }), { answer: () => ({ ok: false, error: 'Not started.', code: 'in-terminal' }) });

  assert.deepEqual([chat.state.value.phase, chat.state.value.terminal, chat.state.value.resting], ['absent', true, false]);
  assert.deepEqual(chat.messages.value.map((m) => m.text), ['hello', 'Hi.']);
  chat.composerPress();
  await settle();
  assert.deepEqual(commands(), []);
  // Sent anyway: refused, with why, and nothing that says an agent is on its way.
  chat.draft.value = 'go on';
  const sending = chat.send();

  assert.equal(/Waking/.test(chat.pasting.value), false);
  await sending;
  await settle();
  assert.deepEqual(commands().map((msg) => msg.cmd), ['send_turn']);
  // Its badge says "not sent" (Q43), and the reason goes once it is no longer so (Q44).
  const refused = () => chat.turns.value.filter((turn) => turn.structured).map((turn) => [turn.failed, turn.refused]);

  assert.deepEqual(refused(), [[true, 'Claude is running in the terminal. Press “Stop it and go on here” first.']]);
  later(60_000);
  await settle(60);
  assert.deepEqual([chat.state.value.phase, chat.state.value.terminal, chat.pending.value.map((m) => [m.text, m.failed])], ['absent', true, [['go on', true]]]);
  rig.sockets[0].say(said({ phase: 'idle', turns: TURNS }));
  await settle();
  assert.deepEqual(refused(), [[true, '']]);

  await done.pop()();
  const rested = await reopened(resting());

  assert.deepEqual([!!rested.state.value.terminal, rested.state.value.resting, rested.canBringBack.value], [false, true, false]);
  rested.composerPress();
  await settle();
  assert.deepEqual(commands().map((msg) => msg.cmd), ['warm']);
});

test('a message sent to a chat in its terminal waits for agents-api\'s answer: it is not looked for in a transcript meanwhile', async() => {
  const chat = await reopened(resting({ terminal: true }), { answer: () => null });

  chat.draft.value = 'go on';
  const sending = chat.send();

  await settle();
  later(60_000);
  await settle(60);
  assert.deepEqual(commands().map((msg) => msg.text), ['go on']);
  assert.deepEqual(chat.pending.value.map((m) => [m.text, !!m.unconfirmed, !!m.failed]), [['go on', false, false]]);
  rig.sockets[0].say({ kind: 'adapter_ack', cmd: 'send_turn', cmdId: commands()[0].cmdId, ok: false, code: 'in-terminal' });
  await sending;
  await settle(60);
  assert.deepEqual(chat.pending.value.map((m) => [m.text, m.failed]), [['go on', true]]);
});

test('the terminal is stopped from the chat, by its owner; one that did not stop, or anything else wrong, is said, and it stays in the terminal', async() => {
  let ok = false;
  let failure = { error: 'spawn EAGAIN' };
  const chat = await reopened(resting({ terminal: true }), {
    answer: () => {
      if (!ok) {
        return { ok: false, ...failure };
      }
      rig.sockets[0].say(said({ phase: 'idle', turns: TURNS }));

      return { ok: true, adapter: 'stream-json' };
    },
  });

  assert.equal(chat.canBringBack.value, true);
  await chat.bringBack();
  assert.equal(chat.error.value, 'Something went wrong reaching Claude. Try again in a moment.');
  failure = { error: 'Not started.', code: 'terminal-not-stopped' };
  await chat.bringBack();
  assert.equal(chat.error.value, 'The terminal did not stop, so nothing was started here. Try again in a moment.');
  assert.deepEqual([chat.state.value.terminal, chat.connecting.value], [true, false]);
  ok = true;
  await chat.bringBack();
  await settle();
  assert.deepEqual(commands().map((msg) => [msg.cmd, msg.adapter]), Array(3).fill(['handoff_to_adapter', 'stream-json']));
  assert.deepEqual([chat.adapterMode.value, chat.state.value.phase, chat.state.value.terminal, chat.canBringBack.value, chat.error.value], ['stream-json', 'idle', false, false, '']);
  assert.deepEqual(chat.messages.value.map((m) => m.text), ['hello', 'Hi.']);

  await done.pop()();
  const reader = await reopened(resting({ terminal: true }), { list: { conversations: [{ ...OWN.conversations[0], readOnly: true }] } });

  assert.deepEqual([reader.state.value.terminal, reader.canBringBack.value], [true, false]);
});

test('another conversation shown in the same view has nothing of the terminal the last one was in', async() => {
  const { chat, move, done: close } = await openChat({ source: { mode: 'claude' }, list: OWN });

  done.push(close);
  await settle();
  rig.sockets[0].open();
  rig.sockets[0].say(resting({ terminal: true }));
  await settle();
  assert.equal(chat.state.value.terminal, true);
  move('conv-fake-2');
  later(5000);
  await settle(60);
  assert.equal(!!chat.state.value.terminal, false);
});
