// P1 (M4, BD-4; N=2 on 0.3.10005): a structured message's copy on the page lives until its own ack settles it. The
// adapter draws the person's turn before claude takes it, and takes it out again if claude exits first (forgetTurns),
// so a turn only hides the copy while it is there. The not-sent ack that follows finds the copy and draws BD-4, with
// Send again and the words kept; a lost ack whose turn goes again draws the same. Every order of state, ack and forget.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  read, makeRig, flush, socketOf, stateFrame, turnsOf, connected, typed,
} from './chat-p1-page-rig.mjs';
import { turnsRig } from './chat-turns-rig.mjs';

const TEXT = 'make the border thicker';
/** The adapter's "working" with the person's turn already in it (claude-stream-adapter.mjs, before claude takes it). */
const withTurn = () => stateFrame({ phase: 'working', turns: [{ role: 'user', text: TEXT }] });
/** After forgetTurns: the turn taken back out, claude gone. */
const forgotten = () => stateFrame({ phase: 'idle', turns: [] });
const NOT_SENT = { ok: false, code: 'not-sent', error: 'The message was not sent: Claude exited before taking it.' };

/** The copies as the transcript draws them: what a turn hides is not drawn. */
const drawn = (mod) => mod.pending.value.filter((p) => !mod.hiddenByTurn(p)).map((p) => [p.text, p.failed ? 'not sent' : p.held ? 'queued' : 'sending']);

/** A claude chat, open, with one message sent and its ack held back until the test says it. */
async function sentOne(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(mod);
  mod.rig.answer = (msg) => (msg.cmd === 'send_turn' ? null : { ok: true });
  await typed(mod, TEXT);
  assert.deepEqual(turnsOf(mod), [TEXT]);
  assert.deepEqual(drawn(mod), [[TEXT, 'sending']]);

  return mod;
}

function ack(mod, reply) {
  const sent = mod.rig.frames.filter((f) => f.cmd === 'send_turn').at(-1);

  socketOf(mod).say({
    kind: 'adapter_ack', cmd: 'send_turn', cmdId: sent.cmdId, ...reply
  });
}

async function say(mod, frame) {
  socketOf(mod).say(frame);
  await flush();
}

/** BD-4 as the person sees it: the words in the bubble, Send again's flag, nothing red, the box left alone. */
function notSent(mod) {
  assert.deepEqual(drawn(mod), [[TEXT, 'not sent']]);
  assert.equal(mod.pending.value[0].code, 'not-sent');
  assert.deepEqual([mod.error.value, mod.draft.value], ['', '']);
}

test('N=2 0.3.10005: turn, forget, then the not-sent ack: the copy hides, shows again, and is BD-4 with Send again', { timeout: 30_000 }, async(t) => {
  const mod = await sentOne(t);

  await say(mod, withTurn());
  assert.equal(mod.pending.value.length, 1, 'the turn never takes the copy off');
  assert.deepEqual(drawn(mod), [], 'drawn once, as the turn');
  await say(mod, forgotten());
  assert.deepEqual(drawn(mod), [[TEXT, 'sending']], 'the turn went: the copy shows again');
  ack(mod, NOT_SENT);
  await flush();
  notSent(mod);
  // Send again sends it, in its words.
  mod.rig.answer = null;
  await mod.resend(mod.pending.value[0]);
  await flush();
  assert.deepEqual(turnsOf(mod), [TEXT, TEXT]);
  assert.deepEqual(mod.pending.value, [], 'taken: its ack said so');
});

test('turn, not-sent ack, then forget: hidden while the turn is there, BD-4 once it goes', { timeout: 30_000 }, async(t) => {
  const mod = await sentOne(t);

  await say(mod, withTurn());
  ack(mod, NOT_SENT);
  await flush();
  assert.equal(mod.pending.value[0].failed, true, 'settled by its ack');
  assert.deepEqual(drawn(mod), [], 'the turn still there');
  await say(mod, forgotten());
  notSent(mod);
});

test('a not-sent ack with no turn at all: BD-4 at once, and the next state leaves it so', { timeout: 30_000 }, async(t) => {
  const mod = await sentOne(t);

  ack(mod, NOT_SENT);
  await flush();
  notSent(mod);
  await say(mod, forgotten());
  notSent(mod);
});

test('an ok ack settles it, before or after its turn, and a forget after it brings nothing back', { timeout: 30_000 }, async(t) => {
  const before = await sentOne(t);

  await say(before, withTurn());
  ack(before, { ok: true });
  await flush();
  assert.deepEqual(before.pending.value, []);
  await say(before, forgotten());
  assert.deepEqual(before.pending.value, []);

  t.mock.timers.reset();
  const first = await sentOne(t);

  ack(first, { ok: true });
  await flush();
  assert.deepEqual(first.pending.value, []);
  await say(first, withTurn());
  assert.deepEqual(first.pending.value, []);
});

test('a lost ack whose turn had come: not sent twice, hidden while the turn is there, BD-4 with Send again if it goes', { timeout: 30_000 }, async(t) => {
  const mod = await sentOne(t);

  await say(mod, withTurn());
  socketOf(mod).drop();
  await flush();
  t.mock.timers.tick(61_000);
  await flush();
  assert.deepEqual(drawn(mod), [], 'held again, and hidden by its turn');
  socketOf(mod).open();
  await say(mod, withTurn());
  assert.deepEqual(turnsOf(mod), [TEXT], 'the agent has it: not sent again');
  assert.deepEqual(mod.pending.value.map((p) => [p.held, p.failed]), [[false, true]], 'settled as not sent, under its turn');
  assert.deepEqual(drawn(mod), []);
  await say(mod, withTurn());
  assert.deepEqual([turnsOf(mod), drawn(mod)], [[TEXT], []], 'and so on every state while the turn is there');
  await say(mod, forgotten());
  assert.deepEqual(drawn(mod), [[TEXT, 'not sent']], 'its turn went: never had');
  assert.deepEqual([mod.error.value, mod.draft.value], ['', '']);
  // Send again with the socket gone: held, as if never sent, so no turn that comes before the open stops it going.
  mod.rig.answer = null;
  socketOf(mod).drop();
  await flush();
  await mod.resend(mod.pending.value[0]);
  assert.deepEqual(mod.pending.value.map((p) => [p.held, p.failed, p.seen]), [[true, false, undefined]]);
  t.mock.timers.tick(61_000);
  await flush();
  socketOf(mod).open();
  await say(mod, withTurn());
  assert.deepEqual(turnsOf(mod), [TEXT, TEXT], 'Send again sends it');
  assert.deepEqual(mod.pending.value, []);
});

test('a lost ack whose turn went before the open: sent again on the open, as any held message (M4), not BD-4', { timeout: 30_000 }, async(t) => {
  const mod = await sentOne(t);

  await say(mod, withTurn());
  await say(mod, forgotten());
  socketOf(mod).drop();
  await flush();
  t.mock.timers.tick(61_000);
  await flush();
  assert.deepEqual(drawn(mod), [[TEXT, 'queued']]);
  mod.rig.answer = null;
  socketOf(mod).open();
  await say(mod, forgotten());
  assert.deepEqual(turnsOf(mod), [TEXT, TEXT]);
  assert.deepEqual(mod.pending.value, []);
});

test('a terminal copy in a chat that became structured is still taken off by its turn: only the ack rule changed', { timeout: 30_000 }, async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(mod);
  mod.pending.value = [{ key: 'tmux-1', text: TEXT, sentAt: 1 }, { key: 'tmux-2', text: 'not yet', sentAt: 2 }];
  await say(mod, withTurn());
  assert.deepEqual(mod.pending.value.map((p) => p.key), ['tmux-2']);
});

test('a kept copy is not waiting: the restart\'s count, InlineChat\'s "waiting to go in" and the transcript skip it', { timeout: 30_000 }, async() => {
  const chat = read('chat-conversation.ts');

  const copies = ['kept', 'on its way'].map((text) => ({ key: text, role: 'user', text, tools: [], queued: true }));
  const { chat: refs, turns } = await turnsRig([{ key: 'u1', role: 'user', text: 'kept', tools: [] }], { ask: { hiddenByTurn: (p) => p.text === 'kept' } });

  refs.pending.value = copies;
  assert.deepEqual(turns.value.map((m) => [m.text, m.queued]), [['kept', false], ['on its way', true]], 'the transcript draws the turn, not the copy too');
  assert.match(chat, /pending: pending\.value\.filter\(\(p: any\) => p && !p\.failed && !hiddenByTurn\(p\)\)\.length,/);
  const counts = read('components/chat/InlineChat.vue').match(/const waitingCount = computed\(\(\) => (.+)\);\n/)[1];
  const waiting = new Function('pending', 'chat', 'state', `return ${ counts };`);

  // One refused is said to be, on its bubble: it does not wait.
  assert.equal(waiting({ value: [...copies, { text: 'refused', failed: true }] }, { hiddenByTurn: (p) => p.text === 'kept' }, { value: { queue: ['queued'] } }), 2);
});

test('hiddenByTurn: a structured copy that went, while a turn with its words has come since it went; nothing else', { timeout: 30_000 }, async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  mod.messages.value = [{
    key: 'u0', role: 'user', text: TEXT, tools: [], images: []
  }];
  assert.equal(mod.hiddenByTurn({ structured: true, text: TEXT, seen: 0 }), true);
  assert.equal(mod.hiddenByTurn({ structured: true, text: TEXT, seen: 1 }), false, 'the turn was an earlier one');
  assert.equal(mod.hiddenByTurn({ structured: true, text: TEXT }), false, 'never went');
  assert.equal(mod.hiddenByTurn({ structured: false, text: TEXT, seen: 0 }), false, 'tmux has its own rule');
  assert.equal(mod.hiddenByTurn({ structured: true, text: 'other words', seen: 0 }), false);
});
