// P1 (S8; N=2 on c6c71bcd55): the person's message is drawn once, from the send to the end of the turn, whatever order
// the page hears its copy, the adapter's turn_start and the next state in. The state keys the turn `user-${ turnId }`
// (claude-stream-adapter.mjs, agy-acp-adapter.mjs); the event carries the adapter's own id beside its turnId
// (provider-adapter.mjs's emitEvent), and keyed by that the message showed twice until the next state: 150-250 ms on
// claude, 2.8-4.5 s on agy.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  makeRig, flush, socketOf, stateFrame, connected, typed,
} from './chat-p1-page-rig.mjs';

const TEXT = 'make the border thicker';
const TURN = 'turn-0a1b2c3d4e5f';
const CLIS = [['claude', 'stream-json'], ['agy', 'acp']];

/** The state as both adapters publish it once a send is taken: the person's turn and the agent's, working. */
const working = (adapter) => ({
  ...stateFrame({
    phase: 'working', turnId: TURN, turns: [{ id: `user-${ TURN }`, role: 'user', text: TEXT }, { id: TURN, role: 'assistant', text: '', status: 'working' }],
  }),
  adapter,
});
/** The next state: the same turns, the agent's answer begun. */
const answering = (adapter) => ({
  ...stateFrame({
    phase: 'working', turnId: TURN, turns: [{ id: `user-${ TURN }`, role: 'user', text: TEXT }, { id: TURN, role: 'assistant', text: 'On it.', status: 'working' }],
  }),
  adapter,
});
/** TURN_START as emitEvent sends it: the adapter's own id (the conversation's), its turnId and the words. */
const turnStart = (adapter) => ({
  kind: 'adapter_event', adapter, event: {
    seq: 7, type: 'turn_start', ts: 1765000000000, id: 'conv-fake-1', adapter, turnId: TURN, text: TEXT,
  },
});

/** How many times the message is drawn: as a turn, or as a copy no turn hides. */
const drawnTimes = (mod) => mod.messages.value.filter((m) => m.role === 'user' && m.text === TEXT).length +
  mod.pending.value.filter((p) => p.text === TEXT && !mod.hiddenByTurn(p)).length;

async function sent(t, cli, adapter) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ adapter, cliName: cli });

  await connected(mod);
  // The ack comes when the test says, so the copy is there through every frame.
  mod.rig.answer = (msg) => (msg.cmd === 'send_turn' ? null : { ok: true });
  await typed(mod, TEXT);
  assert.equal(drawnTimes(mod), 1, `${ cli }: the copy`);

  return mod;
}

async function hear(mod, frame) {
  socketOf(mod).say(frame);
  await flush();
}

function ackOk(mod) {
  const sentTurn = mod.rig.frames.filter((f) => f.cmd === 'send_turn').at(-1);

  socketOf(mod).say({
    kind: 'adapter_ack', cmd: 'send_turn', cmdId: sentTurn.cmdId, ok: true
  });
}

for (const [cli, adapter] of CLIS) {
  test(`S8 ${ cli }: copy, state, turn_start, ack, state: drawn once at every step, as the state's turn`, { timeout: 30_000 }, async(t) => {
    const mod = await sent(t, cli, adapter);

    await hear(mod, working(adapter));
    assert.equal(drawnTimes(mod), 1, 'the state\'s turn, the copy hidden');
    await hear(mod, turnStart(adapter));
    assert.equal(drawnTimes(mod), 1, 'the event is the same turn');
    assert.deepEqual(mod.messages.value.filter((m) => m.role === 'user').map((m) => m.key), [`user-${ TURN }`]);
    ackOk(mod);
    await flush();
    assert.equal(drawnTimes(mod), 1);
    await hear(mod, answering(adapter));
    assert.equal(drawnTimes(mod), 1);
    assert.deepEqual(mod.pending.value, []);
  });

  test(`S8 ${ cli }: copy, turn_start before any state, then the state: drawn once at every step`, { timeout: 30_000 }, async(t) => {
    const mod = await sent(t, cli, adapter);

    await hear(mod, turnStart(adapter));
    assert.equal(drawnTimes(mod), 1, 'the event\'s turn, the copy hidden');
    await hear(mod, working(adapter));
    assert.equal(drawnTimes(mod), 1);
    ackOk(mod);
    await flush();
    await hear(mod, answering(adapter));
    assert.equal(drawnTimes(mod), 1);
  });

  test(`S8 ${ cli }: the ack before the event: drawn once, and a second turn_start for the same turn adds nothing`, { timeout: 30_000 }, async(t) => {
    const mod = await sent(t, cli, adapter);

    await hear(mod, working(adapter));
    ackOk(mod);
    await flush();
    await hear(mod, turnStart(adapter));
    await hear(mod, turnStart(adapter));
    assert.equal(drawnTimes(mod), 1);
    await hear(mod, answering(adapter));
    assert.equal(drawnTimes(mod), 1);
  });
}

test('S8: an event that names no turn is never keyed by the adapter\'s id, and one that carries the turn keeps the turn\'s', { timeout: 30_000 }, async(t) => {
  const mod = await sent(t, 'claude', 'stream-json');

  await hear(mod, {
    kind: 'adapter_event', adapter: 'stream-json', event: {
      seq: 3, type: 'turn_start', id: 'conv-fake-1', text: 'no turn id',
    },
  });
  assert.ok(!mod.messages.value.some((m) => m.key === 'conv-fake-1'), 'not the conversation\'s id');
  await hear(mod, {
    kind: 'adapter_event', adapter: 'stream-json', event: {
      seq: 4, type: 'turn_start', id: 'conv-fake-1', turn: { id: 'user-turn-own', text: 'its own' },
    },
  });
  assert.ok(mod.messages.value.some((m) => m.key === 'user-turn-own' && m.role === 'user'), 'a turn object\'s own id');
  // A turn object that names no turnId, on an event that does: keyed by the event's.
  await hear(mod, {
    kind: 'adapter_event', adapter: 'stream-json', event: {
      seq: 5, type: 'turn_start', id: 'conv-fake-1', turnId: 'turn-evt', turn: { text: 'in a turn object' },
    },
  });
  assert.ok(mod.messages.value.some((m) => m.key === 'user-turn-evt' && m.text === 'in a turn object'));
});
