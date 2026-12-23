// C14's Continue is a message, sent the way any message is (10046: pressed after a kill and a reload, it sent nothing
// for 4 minutes). It went nowhere while the chat was working or reconnecting, without a word. The person's rule is that a
// message sent while the chat connects waits and goes once it is up, and Continue is one: held with "1 message will send
// once connected.", then sent. The page is chat-conversation.ts itself, sliced (chat-p1-page-rig.mjs); its socket is a
// fake that opens, says and drops when the test says.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makeRig, socketOf, flush, turnsOf } from './chat-p1-page-rig.mjs';
import { continueAfterInterrupted, interruptedLine } from '../chat-interrupted.mjs';

const ON = { adapter: 'stream-json', cliName: 'claude', session: 'p-ws-17' };
/** claude's turn of steps, running or as the kill left it (step 4 cut off, the turn interrupted). */
const turns = (status) => [
  { id: 'user-1', role: 'user', text: 'Run the eight steps' },
  {
    id:        'turn-1',
    role:      'assistant',
    text:      'Done 1. Done 2. Done 3.',
    status,
    toolCalls: [{
      toolCallId: 's4', title: 'Bash', kind: 'execute', status: status === 'working' ? 'in_progress' : 'interrupted', rawInput: { command: 'sleep 20; echo step-4' },
    }],
  },
];
const state = (phase, status, extra = {}) => ({
  kind: 'adapter_state', adapter: 'stream-json', state: {
    phase, activeRequests: [], turns: turns(status), sessionId: 'claude-session-1', ...extra,
  },
});
/** The conversation as the drawer and InlineChat hand it to Continue. */
const conversation = (mod) => ({
  working:      { get value() { return mod.pane.value.busy; } },
  reconnecting: mod.reconnecting,
  draft:        mod.draft,
  send:         mod.send,
});
const held = (mod) => mod.pending.value.map((p) => [p.text, p.held]);

test('killed, restored and reloaded: Continue pressed before the restored claude has spoken waits, then goes', async() => {
  // The page before the reload: the turn running, then the kill.
  const before = await makeRig(ON);

  before.begin();
  socketOf(before).open();
  socketOf(before).say(state('working', 'working'));
  socketOf(before).say(state('gone', 'interrupted', { error: 'Claude stream process exited (code=null, signal=SIGKILL)' }));
  await flush();
  assert.deepEqual([before.pane.value.gone, before.pane.value.busy], [true, false]);

  // The reload: the socket is open, and agents-api is starting claude again (`--resume`) before it says anything.
  const page = await makeRig(ON);

  page.begin();
  const ws = socketOf(page);

  ws.open();
  await flush();
  continueAfterInterrupted(conversation(page));
  await flush(100);
  assert.deepEqual(turnsOf(page), [], 'nothing can go before the conversation has said where it is');
  assert.deepEqual(held(page), [['Continue where you left off.', true]]);
  assert.equal(page.heldNote.value, '1 message will send once connected.');
  assert.equal(page.draft.value, '', 'out of the box, as a sent message is');

  // The restored claude's first state, as agents-api sends it once the start is done.
  ws.say(state('idle', 'interrupted'));
  await flush(200);
  assert.deepEqual(turnsOf(page), ['Continue where you left off.']);
  assert.deepEqual([held(page), page.heldNote.value], [[], '']);
});

test('pressed while the socket is reconnecting: held with the note, and sent once it is back', async() => {
  const page = await makeRig(ON);

  page.begin();
  socketOf(page).open();
  socketOf(page).say(state('idle', 'interrupted'));
  await flush();
  socketOf(page).drop();
  await flush();
  assert.equal(page.reconnecting.value, true);

  continueAfterInterrupted(conversation(page));
  await flush(100);
  assert.deepEqual([turnsOf(page), held(page), page.heldNote.value], [[], [['Continue where you left off.', true]], '1 message will send once connected.']);

  page.reconnectNow();
  await flush();
  const again = socketOf(page);

  again.open();
  again.say(state('idle', 'interrupted'));
  await flush(200);
  assert.deepEqual([turnsOf(page), held(page)], [['Continue where you left off.'], []]);
});

test('pressed while a turn is still running: it goes, for the agent to queue behind that turn, with what was typed', async() => {
  const page = await makeRig(ON);

  page.begin();
  socketOf(page).open();
  socketOf(page).say(state('working', 'working'));
  await flush();
  assert.equal(page.pane.value.busy, true);
  page.draft.value = 'and skip step 5';

  continueAfterInterrupted(conversation(page));
  await flush(200);
  assert.deepEqual(turnsOf(page), ['and skip step 5\nContinue where you left off.']);
});

test('the line offers Continue only on the latest turn, and not while that turn runs or the socket is down', () => {
  const turn = { role: 'assistant', interrupted: true, text: 'Done 3.' };

  assert.equal(interruptedLine(turn, { latest: true, working: false, reconnecting: false }).canContinue, true);
  assert.equal(interruptedLine(turn, { latest: true, working: true, reconnecting: false }), null);
  assert.equal(interruptedLine(turn, { latest: true, working: false, reconnecting: true }).canContinue, false);
  assert.equal(interruptedLine(turn, { latest: false, working: false, reconnecting: false }).canContinue, false);
});
