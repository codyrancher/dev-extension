// P1, C2 and C3 (CC-1, CC-3, CC-4): a resting structured chat on the page. It says it rests with or without turns, a
// socket opened on it attaches nothing, and its owner's press into the box or first keystroke warms it once a rest (never
// a focus alone, which the desktop gives the box when the chat opens), on an agents-api
// that says it can. Waking, done and failed are said in the status row (ST-5, ST-8, ST-8r, ST-8s, ST-9), and messages
// sent while it wakes are counted (NT-3) and badged (BD-1w).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { heldBadge } from '../chat-state.mjs';
import {
  chatSource, fnOf, makeRig, flush, socketOf, typeInto, typed,
} from './chat-p1-page-rig.mjs';

const ID = 'conv-fake-1';
const FEATURES = ['adapter-at-birth', 'warm'];
const OWN = { conversations: [{ id: ID, owner: 'fake-owner', adapter: 'acp' }] };
const SHARED = { conversations: [{ id: ID, owner: 'fake-other', adapter: 'acp', readOnly: true }] };

const frame = (state, features = FEATURES) => ({ kind: 'adapter_state', id: ID, ...(features ? { features } : {}), state: { id: ID, adapter: 'acp', ...state } });
const resting = (extra = {}) => frame({ phase: 'gone', resting: true, closedReason: 'rest', turns: [], ...extra });
const waking = () => frame({ phase: 'gone', resting: false, waking: true });
const live = () => frame({ phase: 'idle', activeRequests: [] });
const warmsOf = (mod) => mod.rig.frames.filter((f) => f.cmd === 'warm');
const turnsOf = (mod) => mod.rig.frames.filter((f) => f.cmd === 'send_turn').map((f) => f.text);

/** A chat on screen for a resting conversation: open, and told it rests. Warms are held back until the test answers them. */
async function atRest(opts = {}, first = resting()) {
  const mod = await makeRig({ listing: OWN, ...opts });

  mod.rig.answer = (msg) => (msg.cmd === 'warm' ? null : { ok: true });
  mod.begin();
  socketOf(mod).open();
  socketOf(mod).say(first);
  await flush();

  return mod;
}

function ackWarm(mod, extra = {}) {
  const sent = warmsOf(mod).at(-1);

  socketOf(mod).say({ kind: 'adapter_ack', cmd: 'warm', cmdId: sent.cmdId, ok: true, ...extra });
}

test('CC-1: resting and waking are absent, not gone; gone with no reason stays gone; the flags are kept', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const restingNow = await atRest();

  assert.equal(restingNow.state.value.phase, 'absent', 'a rest is absent (CC-1)');
  assert.equal(restingNow.state.value.resting, true);
  assert.equal(restingNow.state.value.closedReason, 'rest');
  assert.equal(restingNow.pane.value.gone, true, 'nothing running');
  assert.equal(restingNow.attached.value, false);

  socketOf(restingNow).say(waking());
  await flush();
  assert.equal(restingNow.state.value.phase, 'absent', 'waking is absent too');
  assert.equal(restingNow.state.value.waking, true);
  assert.equal(restingNow.state.value.resting, false);

  socketOf(restingNow).say(live());
  await flush();
  assert.equal(restingNow.state.value.phase, 'idle');
  assert.equal(restingNow.state.value.waking, false, 'waking comes on the waking frame alone: the next snapshot clears it');

  const gone = await atRest({}, frame({ phase: 'gone', turns: [] }));

  assert.equal(gone.state.value.phase, 'gone', 'gone with no reason is not a rest');
  assert.equal(gone.state.value.resting, false);
});

test('CC-3: the hydrated first state draws its turns, and opening on a rest sends nothing that attaches', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest({}, resting({ turns: [{ role: 'user', text: 'earlier question' }, { role: 'assistant', text: 'earlier answer' }] }));

  assert.deepEqual(mod.messages.value.map((m) => m.text), ['earlier question', 'earlier answer']);
  assert.equal(mod.state.value.phase, 'absent');
  assert.deepEqual(mod.rig.frames, [], 'no command, no ask: a socket on a resting chat starts nothing');
  assert.deepEqual(mod.rig.requests.filter((r) => ['start', 'ready', 'type', 'keys'].includes(r[0])), []);
});

test('CC-4: a press into the box sends one warm; blur, press again and typing send no more; a new rest warms again', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest();

  mod.composerPress();
  assert.equal(warmsOf(mod).length, 1, 'the first press warms');
  assert.deepEqual(Object.keys(warmsOf(mod)[0]).sort(), ['cmd', 'cmdId'], 'nothing but the command (CC-4)');
  mod.composerFocus(false);
  mod.composerPress();
  typeInto(mod, 'h');
  typeInto(mod, 'hi');
  assert.equal(warmsOf(mod).length, 1, 'once a rest');

  socketOf(mod).say(waking());
  socketOf(mod).say(live());
  ackWarm(mod);
  await flush();
  typeInto(mod, '');
  socketOf(mod).say(resting());
  await flush();
  mod.composerFocus(false);
  mod.composerPress();
  assert.equal(warmsOf(mod).length, 2, 'a rest after the agent ran is a new rest');
});

test('CC-4: a keystroke warms, as a press does, once a rest; words left in the box when it rested warm on the next one', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest();

  typeInto(mod, 'w');
  assert.equal(warmsOf(mod).length, 1);
  typeInto(mod, 'wa');
  mod.composerPress();
  assert.equal(warmsOf(mod).length, 1, 'once a rest');

  // Half a message typed while the agent ran, and it rested meanwhile: the next keystroke is this rest's first.
  const mid = await atRest({}, live());

  typeInto(mid, 'half a');
  assert.deepEqual(warmsOf(mid), [], 'not resting');
  mid.composerPress();
  socketOf(mid).say(resting());
  await flush();
  assert.deepEqual(warmsOf(mid), []);
  typeInto(mid, 'half a thought');
  assert.equal(warmsOf(mid).length, 1, 'the box had words before the rest');

  // Words typed while it ran, then Send after it rested with no keystroke between: the send wakes it, with no warm
  // beside it (the box emptied by the send is not a keystroke).
  const sent = await atRest({}, live());

  typeInto(sent, 'typed while it ran');
  socketOf(sent).say(resting());
  await flush();
  sent.rig.answer = () => ({ ok: true });
  await sent.send();
  await flush();
  assert.equal(sent.draft.value, '');
  assert.deepEqual(turnsOf(sent), ['typed while it ran']);
  assert.deepEqual(warmsOf(sent), [], 'an emptied box warms nothing');
});

test('CC-3 and CC-4: the draft a resting conversation gets back when the view moves to it is opening it, not typing, and warms nothing', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest();

  mod.rig.drafts = { [ID]: 'kept from before' };
  mod.draftBack(ID);
  assert.equal(mod.draft.value, 'kept from before');
  assert.deepEqual(warmsOf(mod), [], 'no warm for a draft brought back');
  typeInto(mod, 'kept from before, and more');
  assert.equal(warmsOf(mod).length, 1, 'typing in it does');
  assert.deepEqual(mod.rig.kept, ['conv-fake-before'], 'the one left kept its own');
  assert.match(chatSource, /\n\s+draftMoving = true;\n\s+draftSaving\.cancel\(\);\n\s+if \(before\) \{\n\s+keepDraft\(before\);\n\s+draft\.value = readDraft\(now\);\n\s+draftImages\.value = \{\};\n\s+\}\n\s+draftMoving = false;\n\s+readAgain\(now\);/, 'the paneId watcher\'s own lines');
});

test('CC-4: never for a row that is not the person\'s own, nor one not listed, nor a chat that is not resting', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const shared = await atRest({ listing: SHARED });

  shared.composerPress();
  typeInto(shared, 'hello');
  assert.deepEqual(warmsOf(shared), [], 'a collaborator\'s or viewer\'s row is readOnly');

  const unlisted = await atRest({ listing: { conversations: [] } });

  unlisted.composerPress();
  assert.deepEqual(warmsOf(unlisted), [], 'only a row in the person\'s own listing');

  const running = await atRest({}, live());

  running.composerPress();
  typeInto(running, 'hello');
  assert.deepEqual(warmsOf(running), [], 'a live agent has nothing to warm');

  const gone = await atRest({}, frame({ phase: 'gone', turns: [] }));

  gone.composerPress();
  assert.deepEqual(warmsOf(gone), [], 'gone with no reason is not a rest: a send starts it');
});

test('CC-4: only on an agents-api that says `warm`, read from the socket\'s first frame, as an array or a string', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = await atRest({}, frame({ phase: 'gone', resting: true, closedReason: 'rest', turns: [] }, null));

  old.composerPress();
  assert.deepEqual(warmsOf(old), [], 'no features: an agents-api from before warm, which would drop it');

  const without = await atRest({}, frame({ phase: 'gone', resting: true, closedReason: 'rest', turns: [] }, ['adapter-at-birth']));

  without.composerPress();
  assert.deepEqual(warmsOf(without), []);

  const spelled = await atRest({}, frame({ phase: 'gone', resting: true, closedReason: 'rest', turns: [] }, 'adapter-at-birth,warm'));

  spelled.composerPress();
  assert.equal(warmsOf(spelled).length, 1, 'a comma-separated string says it too');

  // A feature heard on one socket is not taken for the next: a socket says its own.
  const moved = await atRest();
  const had = moved.rig.sockets.length;

  socketOf(moved).drop();
  t.mock.timers.tick(5_000);
  assert.equal(moved.rig.sockets.length, had + 1, 'a new socket');
  socketOf(moved).open();
  socketOf(moved).say(frame({ phase: 'gone', resting: true, closedReason: 'rest', turns: [] }, null));
  await flush();
  moved.composerPress();
  assert.deepEqual(warmsOf(moved), [], 'the new socket said nothing of warm');
});

test('CC-4: focus alone never warms, open or not: the box the desktop focuses when the chat opens, a tab brought back', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest();

  mod.composerFocus(true);
  mod.composerFocus(false);
  mod.composerFocus(true);
  assert.deepEqual(warmsOf(mod), [], 'focused, resting, open: nothing');
  mod.composerPress();
  assert.equal(warmsOf(mod).length, 1, 'the press does');

  // Focused before the socket opened: nothing waits on the open either.
  const early = await makeRig({ listing: OWN });

  early.rig.answer = (msg) => (msg.cmd === 'warm' ? null : { ok: true });
  early.begin();
  early.composerFocus(true);
  socketOf(early).open();
  socketOf(early).say(resting());
  await flush();
  assert.deepEqual(warmsOf(early), [], 'still focused after the open: no warm');
  typeInto(early, 'h');
  assert.equal(warmsOf(early).length, 1, 'the first keystroke does');
});

test('CC-4: with no socket, the warm waits for the open, and goes only if the box still has focus or text', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const focused = await makeRig({ listing: OWN });

  focused.rig.answer = (msg) => (msg.cmd === 'warm' ? null : { ok: true });
  focused.begin();
  focused.composerPress();
  assert.deepEqual(warmsOf(focused), [], 'nothing to send it on yet');
  socketOf(focused).open();
  assert.deepEqual(warmsOf(focused), [], 'not before the socket has said where the conversation is');
  socketOf(focused).say(resting());
  await flush();
  assert.equal(warmsOf(focused).length, 1, 'still focused: sent after the open');

  const left = await makeRig({ listing: OWN });

  left.begin();
  left.composerPress();
  left.composerFocus(false);
  socketOf(left).open();
  socketOf(left).say(resting());
  await flush();
  assert.deepEqual(warmsOf(left), [], 'the box lost focus and holds nothing: no warm');

  const typedFirst = await makeRig({ listing: OWN });

  typedFirst.begin();
  typeInto(typedFirst, 'draft');
  socketOf(typedFirst).open();
  socketOf(typedFirst).say(resting());
  await flush();
  assert.equal(warmsOf(typedFirst).length, 1, 'the draft holds text: sent after the open');
});

test('CC-4: `dev-chat-no-warm` set to 1 at load stops every warm; noWarmIn reads only that', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest({ noWarm: true });

  mod.composerPress();
  typeInto(mod, 'hello');
  assert.deepEqual(warmsOf(mod), []);

  const noWarmIn = new Function(`${ fnOf(chatSource, 'export function noWarmIn(').replace('export function', 'function').replace(/: \{ getItem\(key: string\): string \| null \} \| undefined\): boolean/, ')') } return noWarmIn;`)();
  const store = (v) => ({ getItem: (k) => (k === 'dev-chat-no-warm' ? v : null) });

  assert.equal(noWarmIn(store('1')), true);
  assert.equal(noWarmIn(store('0')), false);
  assert.equal(noWarmIn(store(null)), false);
  assert.equal(noWarmIn(undefined), false);
  assert.equal(noWarmIn({ getItem: () => {
    throw new Error('denied');
  } }), false, 'a browser that refuses storage warms');
  assert.match(chatSource, /const noWarmAtLoad = noWarmIn\(typeof localStorage === 'undefined' \? undefined : localStorage\);/, 'read once, at load');
});

test('ST-8, NT-3 and BD-1w: waking is said at once; a message sent meanwhile goes at once, counted and badged until ready', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest();

  mod.composerPress();
  socketOf(mod).say(waking());
  await flush();
  assert.equal(mod.pasting.value, 'Waking this conversation…', 'ST-8 replaces ST-4 at once');
  assert.equal(mod.heldNote.value, '', 'no note while nothing waits');

  mod.rig.answer = (msg) => (msg.cmd === 'send_turn' ? null : { ok: true });
  await typed(mod, 'first while waking');
  await typed(mod, 'second while waking');
  assert.deepEqual(turnsOf(mod), ['first while waking'], 'the first goes at once; the second waits its turn');
  const first = mod.pending.value[0];

  assert.equal(mod.waitsOnWake(first), true);
  assert.deepEqual(heldBadge(first, 'Antigravity', { waking: mod.waitsOnWake(first) }), { word: 'queued', tone: 'waiting', title: 'Sends once Antigravity is ready' });
  assert.equal(mod.wakingCount.value, 1);
  assert.equal(mod.heldNote.value, '1 message will send once Antigravity is ready.');

  socketOf(mod).say(live());
  await flush();
  assert.equal(mod.wakingCount.value, 0, 'ready: the count drops');
  assert.equal(mod.heldNote.value, '');
  assert.equal(mod.waitsOnWake(mod.pending.value[0]), false, 'BD-2 now');
  assert.equal(heldBadge(mod.pending.value[0], 'Antigravity', { waking: mod.waitsOnWake(mod.pending.value[0]) }).word, 'sending');
});

test('NT-3 counts every message sent while waking', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest();

  mod.rig.answer = (msg) => (msg.cmd === 'warm' || msg.cmd === 'send_turn' ? null : { ok: true });
  mod.composerPress();
  socketOf(mod).say(waking());
  await flush();
  await typed(mod, 'one');
  mod.pending.value = [...mod.pending.value, { key: 'p-fake-2', structured: true, queued: true, text: 'two' }];
  assert.equal(mod.heldNote.value, '2 messages will send once Antigravity is ready.');
});

test('ST-8r and ST-8s: done with nothing sent clears the row; done after a message shows "Woke in {n}s" for 8 s', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const quiet = await atRest();

  quiet.composerPress();
  socketOf(quiet).say(waking());
  await flush();
  t.mock.timers.tick(3_000);
  socketOf(quiet).say(live());
  ackWarm(quiet);
  await flush();
  assert.equal(quiet.pasting.value, '', 'ST-8r: nobody waited for it');

  const waited = await atRest();

  waited.composerPress();
  socketOf(waited).say(waking());
  await flush();
  await typed(waited, 'sent while waking');
  t.mock.timers.tick(4_000);
  socketOf(waited).say(live());
  await flush();
  assert.equal(waited.pasting.value, 'Woke in 4s', 'ST-8s');
  t.mock.timers.tick(7_999);
  assert.equal(waited.pasting.value, 'Woke in 4s');
  t.mock.timers.tick(1);
  assert.equal(waited.pasting.value, '', 'for 8 s');
});

test('ST-5: a send to a resting chat says it is waking from the send to its ack, then "Woke in {n}s" for 8 s', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const mod = await atRest({ noWarm: true });

  mod.rig.answer = (msg) => (msg.cmd === 'send_turn' ? null : { ok: true });
  await typed(mod, 'wake up');
  assert.deepEqual(turnsOf(mod), ['wake up']);
  assert.equal(mod.pasting.value, 'Waking this conversation…');
  t.mock.timers.tick(6_000);
  socketOf(mod).say(live());
  await flush();
  assert.equal(mod.pasting.value, 'Waking this conversation…', 'until its ack');
  const sent = mod.rig.frames.find((f) => f.cmd === 'send_turn');

  socketOf(mod).say({ kind: 'adapter_ack', cmd: 'send_turn', cmdId: sent.cmdId, ok: true });
  await flush();
  assert.equal(mod.pasting.value, 'Woke in 6s');
  t.mock.timers.tick(8_000);
  assert.equal(mod.pasting.value, '');

  const closed = await makeRig({ listing: OWN, noWarm: true });

  closed.begin();
  await typed(closed, 'held first');
  assert.equal(closed.pasting.value, '', 'with no socket, connecting is said first (ST-1), not waking');
});

test('ST-8s: never "Woke" before the CLI has the message: a new adapter\'s idle state is not it, and a start that fails says nothing', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const sentOf = (mod) => mod.rig.frames.find((f) => f.cmd === 'send_turn');

  // N=2 on 0.3.10006: the start failed, and "Woke in 1s" stood beside the not-sent bubble.
  for (const [how, fail] of [
    ['an ack that says no', (mod) => socketOf(mod).say({ kind: 'adapter_ack', cmd: 'send_turn', cmdId: sentOf(mod).cmdId, ok: false, code: 'cli-exited', error: 'Claude exited before it took the message' })],
    ['the CLI gone first, then the ack', (mod) => {
      socketOf(mod).say(frame({ phase: 'gone', error: 'Claude stream process exited (code=1, signal=null)' }));
      socketOf(mod).say({ kind: 'adapter_ack', cmd: 'send_turn', cmdId: sentOf(mod).cmdId, ok: false, code: 'cli-exited' });
    }],
  ]) {
    const mod = await atRest({ noWarm: true });

    mod.rig.answer = (msg) => (msg.cmd === 'send_turn' ? null : { ok: true });
    await typed(mod, 'wake up');
    socketOf(mod).say(waking());
    await flush();
    t.mock.timers.tick(1_000);
    // The adapter's own first state: idle before its CLI has said anything.
    socketOf(mod).say(live());
    await flush();
    assert.equal(mod.pasting.value, 'Waking this conversation…', `${ how }: still waking, the CLI has not answered`);
    fail(mod);
    await flush();
    assert.equal(mod.pending.value[0]?.failed, true, `${ how }: not sent`);
    assert.equal(mod.pasting.value, '', `${ how }: no "Woke"`);
    t.mock.timers.tick(8_000);
    assert.doesNotMatch(mod.pasting.value, /Woke/);
  }

  // Waking straight to gone, the message's ack not in yet: the row clears, and no "Woke".
  const gone = await atRest({ noWarm: true });

  gone.rig.answer = (msg) => (msg.cmd === 'send_turn' ? null : { ok: true });
  await typed(gone, 'wake up');
  socketOf(gone).say(waking());
  await flush();
  socketOf(gone).say(frame({ phase: 'gone', error: 'Claude stream process exited (code=1, signal=null)' }));
  await flush();
  assert.equal(gone.pasting.value, '', 'not "Waking", not "Woke": the status row says it is not running');

  // And when the CLI has it: its ack after the idle state says the wake is over.
  const woke = await atRest({ noWarm: true });

  woke.rig.answer = (msg) => (msg.cmd === 'send_turn' ? null : { ok: true });
  await typed(woke, 'wake up');
  socketOf(woke).say(waking());
  t.mock.timers.tick(3_000);
  socketOf(woke).say(live());
  await flush();
  assert.equal(woke.pasting.value, 'Waking this conversation…');
  socketOf(woke).say({ kind: 'adapter_ack', cmd: 'send_turn', cmdId: sentOf(woke).cmdId, ok: true });
  await flush();
  assert.equal(woke.pasting.value, 'Woke in 3s');
  // The CLI took it and then exited: that was no wake, and its line goes.
  t.mock.timers.tick(1_000);
  socketOf(woke).say(frame({ phase: 'gone', error: 'Claude stream process exited (code=1, signal=null)' }));
  await flush();
  assert.equal(woke.pasting.value, '');
});

test('ST-9 and ST-7: a warm that fails sets no error, keeps its code, and the next send clears it', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest();

  mod.composerPress();
  socketOf(mod).say(waking());
  socketOf(mod).say(resting({ error: 'the CLI exited' }));
  await flush();
  ackWarm(mod, { ok: false, code: 'start-failed', error: 'the CLI exited' });
  await flush();
  assert.equal(mod.error.value, '', 'never in the error line');
  assert.deepEqual(mod.warmFailed.value, { code: 'start-failed' });
  assert.equal(mod.pasting.value, '', 'the waking row is over');
  mod.composerFocus(false);
  mod.composerPress();
  assert.equal(warmsOf(mod).length, 1, 'not again this rest: a send tries again');

  await typed(mod, 'try again');
  assert.equal(mod.warmFailed.value, null, 'the next send clears it');

  const agy = await atRest();

  agy.composerPress();
  ackWarm(agy, { ok: false, code: 'resume-failed' });
  await flush();
  assert.deepEqual(agy.warmFailed.value, { code: 'resume-failed' }, 'ST-7');
  assert.equal(agy.error.value, '');
});

test('a failed warm is forgotten on a new rest and on an attach', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest();

  mod.composerPress();
  ackWarm(mod, { ok: false, code: 'start-failed' });
  await flush();
  assert.ok(mod.warmFailed.value);
  socketOf(mod).say(live());
  await flush();
  assert.equal(mod.warmFailed.value, null, 'a later attach');

  mod.warmFailed.value = { code: 'start-failed' };
  socketOf(mod).say(resting());
  await flush();
  assert.equal(mod.warmFailed.value, null, 'a new rest');
});

test('a warm whose ack never comes (an agents-api that drops it) times out with no error and no second warm', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await atRest();

  mod.composerPress();
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(mod.error.value, '');
  assert.equal(mod.warmFailed.value, null, 'not said as a failed start: nothing said it failed');
  mod.composerFocus(false);
  mod.composerPress();
  assert.equal(warmsOf(mod).length, 1);
  assert.match(chatSource, /const WARM_ACK_MS = 60_000;/);
});
