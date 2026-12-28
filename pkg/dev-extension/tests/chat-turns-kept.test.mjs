// What typing speed rests on (0.3.1067): a turn is worked out again only when something it reads changed, and is
// otherwise the same object, so `v-memo="[m]"` leaves it alone. The whole composable over a chat of finished turns, each
// with a call, and one still being written: a letter typed, a word streamed in, and the whole state heard again.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { openChat, rig, settle } from './chat-whole-rig.mjs';

let open = null;

afterEach(() => open?.done());

const TURNS = Array.from({ length: 12 }, (_, i) => [
  { id: `u${ i }`, role: 'user', text: `Ask ${ i }`, startedAt: 1000 + i },
  {
    id: `a${ i }`, role: 'assistant', text: `Answer ${ i }`, status: i < 11 ? 'completed' : 'working', startedAt: 1000 + i,
    toolCalls: [{ toolCallId: `c${ i }`, name: 'Bash', rawInput: { command: `echo ${ i }` }, status: 'completed', rawOutput: 'done' }],
  },
]).flat();
/** Sent afresh each time, as a frame off a socket is: nothing in it is the object the page already holds. */
const whole = () => structuredClone({ kind: 'adapter_state', adapter: 'stream-json', state: { sessionId: 's1', phase: 'working', turnId: 'a11', activeRequests: [], turns: TURNS } });

async function chatOf() {
  open = await openChat({ source: { adapter: 'stream-json' } });
  await settle();
  const [socket] = rig.sockets;

  socket.open();
  socket.say(whole());
  await settle();
  const turns = () => open.chat.turns.value;

  assert.equal(turns().length, TURNS.length);
  assert.equal(turns().at(-1).toolRows.length, 1, 'the turn has its call, so its rows are worked out here too');

  return { socket, turns, event: (event) => socket.say({ kind: 'adapter_event', adapter: 'stream-json', event: { turnId: 'a11', ...event } }) };
}

/** The keys of the turns that are not the object they were. */
const redrawn = (before, now) => now.filter((turn, i) => turn !== before[i]).map((turn) => turn.key);

test('a letter typed leaves the list of turns itself alone', async() => {
  const { turns } = await chatOf();
  const before = turns();

  for (const words of ['h', 'he', 'hel']) {
    open.chat.draft.value = words;
    await settle(5);
    assert.equal(turns(), before, `after "${ words }"`);
  }
});

test('a word streamed in replaces the turn it is in, and no other', async() => {
  const { turns, event } = await chatOf();

  for (const word of [' and', ' more']) {
    const before = turns();

    event({ type: 'turn_delta', channel: 'text', text: word });
    assert.deepEqual(redrawn(before, turns()), [before.at(-1).key], word);
  }
  assert.match(turns().at(-1).text, /Answer 11 and more$/);
});

test('a call started and ended replaces the turn it is in, and no other', async() => {
  const { turns, event } = await chatOf();
  const toolCall = { toolCallId: 'new', name: 'Bash', rawInput: { command: 'ls' } };

  for (const [type, more] of [['tool_call', { status: 'in_progress' }], ['tool_result', { status: 'completed', rawOutput: 'a b' }]]) {
    const before = turns();

    event({ type, toolCall: { ...toolCall, ...more } });
    assert.deepEqual(redrawn(before, turns()), [before.at(-1).key], type);
  }
  assert.equal(turns().at(-1).toolRows.length, 2);
});

test('a whole state that says the same replaces no turn', async() => {
  const { socket, turns } = await chatOf();
  const before = turns();

  socket.say(whole());
  await settle();
  assert.deepEqual(redrawn(before, turns()), []);
});

test('a subagent\'s news replaces no turn, though the strip beside them says it', async() => {
  const { socket, turns } = await chatOf();
  const before = turns();
  const frame = whole();

  frame.state.subagents = { rows: [{ id: 's1', kind: 'agent', name: 'Reader', state: 'working', activity: { label: 'Reading' } }], turnAt: '' };
  socket.say(frame);
  await settle();
  assert.deepEqual(open.chat.subagents.value.map((row) => row.name), ['Reader']);
  assert.equal(open.chat.workingAgents.value, 1);
  assert.deepEqual(redrawn(before, turns()), []);
});
