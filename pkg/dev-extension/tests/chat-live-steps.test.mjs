// A structured chat's step comes as an event of its own, and the whole state only at the turn's edges: the row an event
// draws has to say everything the state's does. Its start was dropped, so a running command had no "12s ago".
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { openChat, rig, settle } from './chat-whole-rig.mjs';

const START = Date.parse('2026-01-02T03:04:05Z');
let open = null;

afterEach(() => open?.done());

test('a step heard as an event has the time it started, while it runs and once it is done', async() => {
  open = await openChat({ source: { adapter: 'stream-json' } });
  await settle();
  const [socket] = rig.sockets;
  const step = (type, more) => socket.say({
    kind: 'adapter_event', adapter: 'stream-json', event: { type, turnId: 'a1', toolCall: { toolCallId: 'c1', name: 'Bash', rawInput: { command: 'sleep 20' }, ...more } },
  });
  const row = () => open.chat.turns.value.at(-1).toolRows[0];

  socket.open();
  socket.say({ kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'working', activeRequests: [], turns: [{ id: 'u1', role: 'user', text: 'Wait a little' }, { id: 'a1', role: 'assistant', text: '', status: 'working' }] } });
  step('tool_call', { status: 'in_progress', startedAt: START });
  assert.equal(row().at, new Date(START).toISOString());
  step('tool_result', { status: 'completed', rawOutput: 'done' });
  assert.deepEqual([row().at, row().result], [new Date(START).toISOString(), 'done']);
});
