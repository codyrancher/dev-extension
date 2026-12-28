// A structured chat is sent only the turns that changed once the page has said it joins them (agents-api's unsentTurns):
// each state with the whole of a long chat was megabytes to read at every step, and every turn of it worked out again.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  makeRig, connected, socketOf, stateFrame, flush,
} from './chat-p1-page-rig.mjs';
import { chatSocketMessage } from '../chat-socket.mjs';

const turn = (i, text = `turn ${ i }`) => ({ key: `t-${ i }`, role: i % 2 ? 'assistant' : 'user', text });

test('agents-api takes the page\'s word that it joins turns', () => {
  assert.deepEqual(chatSocketMessage('{"cmd":"joins_turns"}'), { cmd: 'joins_turns' });
});

test('the turns kept are joined to those that came', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();
  const say = async(state) => {
    // A state that says nothing of its turns carries none.
    socketOf(mod).say(stateFrame({ turns: undefined, ...state }));
    await flush();
  };
  const texts = () => mod.messages.value.map((m) => m.text);

  await connected(mod);
  await say({ turns: [turn(0), turn(1), turn(2)] });
  await say({ phase: 'working' });
  assert.equal(mod.rig.joins, 1, 'said once a socket');
  const [first, second] = mod.messages.value;

  await say({ phase: 'working', turnsKept: 2, turns: [turn(2, 'longer')] });
  assert.deepEqual(texts(), ['turn 0', 'turn 1', 'longer']);
  assert.ok(mod.messages.value[0] === first && mod.messages.value[1] === second, 'the others are the messages they were');
  await say({ phase: 'idle' });
  assert.deepEqual(texts(), ['turn 0', 'turn 1', 'longer'], 'a state with none keeps them');
  await say({ phase: 'idle', turnsKept: 3, turns: [] });
  assert.deepEqual(texts(), ['turn 0', 'turn 1', 'longer'], 'nothing changed');
  await say({ phase: 'idle', turnsKept: 1, turns: [turn(9)] });
  assert.deepEqual(texts(), ['turn 0', 'turn 9'], 'turns taken back');

  // A new socket starts over: a whole state, and its own word that the page joins.
  socketOf(mod).drop();
  t.mock.timers.tick(60_000);
  await flush();
  await connected(mod);
  await say({ phase: 'idle', turns: [turn(5)] });
  assert.deepEqual([texts(), mod.rig.joins], [['turn 5'], 2]);
});
