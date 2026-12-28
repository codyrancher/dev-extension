// A message sent while the machine is not answering (C8, M=2's finding on 0.3.10037): agents-api holds it for the
// machine (`machineHeld`) and says working from the send, so the chat drew it as sent, with "Claude is working… Stop",
// and only the banner said it waits. It is drawn queued, as a pod chat's queue is, and the status row says it waits for
// the machine, until the machine takes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { heldBadge, machineHeldTurn } from '../chat-state.mjs';
import {
  makeRig, flush, socketOf, stateFrame, connected, lineOf,
} from './chat-p1-page-rig.mjs';
import { turnsRig } from './chat-turns-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const chatSource = read('chat-conversation.ts');
const SENT = 'FAKE sent while it was down';
const user = (key, text) => ({ key, role: 'user', text, tools: [] });
const said = (key, text) => ({ key, role: 'assistant', text, tools: [] });
/** What the drawn message carries: queued in both skins, with heldBadge's machine words. */
const HELD = { structured: true, queued: true, machineHeld: true };
const mark = (turn) => [turn.text, ...Object.keys(HELD).map((key) => !!turn[key])];
const SENT_AS_ANY = [false, false, false];

test('the held message is the newest of the person\'s, matched as the queue matches; an earlier one or none is not', () => {
  assert.equal(machineHeldTurn([user('u1', 'first'), said('a1', 'done'), user('u2', SENT)], [SENT]), 'u2');
  assert.equal(machineHeldTurn([user('u1', SENT), said('a1', '')], [`  ${ SENT.replace(/ /g, '\n') } `]), 'u1', 'by promptKey, not byte for byte');
  assert.equal(machineHeldTurn([user('u1', SENT), user('u2', 'later')], [SENT]), '', 'only the newest can be held');
  assert.equal(machineHeldTurn([user('u1', SENT)], []), '', 'the machine took it');
  assert.equal(machineHeldTurn([user('u1', SENT)]), '', 'a pod chat has no machineHeld');
  assert.equal(machineHeldTurn([said('a1', SENT)], [SENT]), '', 'the agent\'s own words are not the person\'s message');
  assert.equal(machineHeldTurn([user('u1', '')], ['']), '', 'an empty text holds nothing');
});

test('its badge says queued, in the waiting tone, waiting for the machine; a refusal or the queue says first', () => {
  const badge = { word: 'queued', tone: 'waiting', title: 'Waiting for the machine: Claude gets it once the machine answers' };

  assert.deepEqual(heldBadge({ structured: true, queued: true, machineHeld: true }, 'Claude'), badge);
  assert.equal(heldBadge({ queued: true, machineHeld: true, failed: true }, 'Claude').word, 'not sent');
  assert.equal(heldBadge({ queued: true, machineHeld: true, inQueue: true }, 'Claude').word, 'in Claude\'s queue');
  assert.equal(heldBadge({ queued: true }, 'Claude').word, 'sending', 'one the machine took is as any');
});

test('agents-api\'s machineHeld reaches the state, texts only; a pod chat\'s state has none', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude', session: 'm-proj-a-1' });

  await connected(mod);
  socketOf(mod).say({ ...stateFrame({ phase: 'working', machineHeld: [SENT, 7, '', null] }), adapter: 'stream-json' });
  await flush();
  assert.deepEqual(mod.state.value.machineHeld, [SENT]);
  socketOf(mod).say({ ...stateFrame({ phase: 'working' }), adapter: 'stream-json' });
  await flush();
  assert.deepEqual(mod.state.value.machineHeld, []);
  assert.deepEqual(mod.projectAdapterState({ phase: 'idle' }, 'claude').state.machineHeld, []);
});

test('while working on a message the machine has not taken, it is drawn queued and the chat waits for the machine', async() => {
  const { chat, turns, heldOnMachine } = await turnsRig([user('u1', 'first'), said('a1', 'done'), user('u2', SENT)]);
  const working = { value: true };
  // eslint-disable-next-line no-new-func
  const machineWaiting = new Function('computed', 'working', 'heldOnMachine', `${ lineOf(chatSource, '  const machineWaiting = computed(') } return machineWaiting;`)((fn) => fn, working, heldOnMachine);
  const drawn = () => turns.value.map(mark);

  chat.state.value = { machineHeld: [SENT], queue: ['in the queue'] };
  assert.equal(heldOnMachine.value, 'u2');
  assert.equal(machineWaiting(), true);
  assert.deepEqual(drawn().slice(0, 3), [['first', ...SENT_AS_ANY], ['done', ...SENT_AS_ANY], [SENT, ...Object.values(HELD)]]);
  assert.deepEqual(turns.value.slice(3).map((t) => [t.text, t.inQueue]), [['in the queue', true]], 'with what waits after it');

  // The machine takes it: working, as any turn.
  chat.state.value = { machineHeld: [] };
  assert.equal(machineWaiting(), false);
  assert.deepEqual(drawn(), ['first', 'done', SENT].map((text) => [text, ...SENT_AS_ANY]));

  // Held, and not working (the transport ended): queued still, and no waiting row in place of a working one.
  chat.state.value = { machineHeld: [SENT] };
  working.value = false;
  assert.equal(machineWaiting(), false);
  assert.deepEqual(drawn()[2], [SENT, ...Object.values(HELD)]);
});

test('the status row says it waits for the machine in place of working and Stop, in the waiting token', () => {
  const pane = read('components/ChatPane.vue');
  const option = (head, scope = {}) => {
    const at = pane.indexOf(`    ${ head }`);
    const body = pane.slice(at, pane.indexOf('\n    },\n', at) + 7).trim().replace(/,$/, '');

    return new Function(...Object.keys(scope), `return ({ ${ body } })`)(...Object.values(scope))[head.replace(/\(.*/, '')];
  };
  const anyWorking = option('anyWorking() {', { isLive: (r) => r.state === 'working' });
  const statusLeft = option('statusLeft() {');
  const base = {
    polledAt: '2026-12-21T00:00:00Z', working: true, machineWaiting: true, subagents: [],
  };

  assert.equal(anyWorking.call(base), false, 'no working row for a message the machine has not taken');
  assert.equal(anyWorking.call({ ...base, machineWaiting: false }), true);
  assert.equal(anyWorking.call({ ...base, subagents: [{ state: 'working' }] }), true, 'a task still running is working');
  assert.equal(statusLeft.call({ view: 'main', machineWaiting: true }), true, 'the row is drawn for it alone');
  assert.equal(statusLeft.call({ view: 'sub-1', machineWaiting: true }), false, 'not in a subagent\'s transcript');

  const stop = pane.indexOf('data-testid="chat-stop"');
  const wait = pane.indexOf('data-testid="chat-machine-waiting"');
  const state = pane.indexOf('data-testid="chat-status-state"');

  assert.ok(stop > 0 && stop < wait && wait < state, 'after Stop, before what the conversation itself is doing');
  assert.match(pane.slice(pane.lastIndexOf('<UiButton', stop), stop), /v-if="view === 'main' && working && !machineWaiting && !typedBy"/, 'no Stop while it waits');
  const row = pane.slice(pane.lastIndexOf('<Row', wait), pane.indexOf('</Row>', wait));

  assert.match(row, /^<Row\n\s+v-if="view === 'main' && machineWaiting"\n\s+gap="2"\n\s+align="center"\n\s+role="status"\n\s+data-testid="chat-machine-waiting"\n\s+>\n\s+<UiDot\n\s+tone="waiting"\n\s+size="sm"\n\s+\/>/);
  assert.match(row, /<UiText\n\s+size="sm"\n\s+tone="waiting"\n\s+truncate\n\s+:title="`\$\{ agentName \} gets your message once the machine answers\.`"\n\s+>\n\s+Waiting for the machine\n/);

  const given = chatSource.slice(chatSource.lastIndexOf('\n  return {\n'), chatSource.indexOf('\n  };\n', chatSource.lastIndexOf('\n  return {\n')));

  assert.match(given, /^ {4}machineWaiting,$/m, 'the composable gives it to the pane');
});
