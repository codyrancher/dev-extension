// P1 (D22, 10006): a message sent into a resting chat says it waits for the start (BD-1w, NT-3) whatever order the
// warm, the send and the waking frame come in, and every Enter with words in the box sends them, at each moment
// around a warm: before its waking frame, during the wake, once ready, before the words land, and while a send is
// still leaving.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { heldBadge } from '../chat-state.mjs';
import {
  chatSource, makeRig, flush, socketOf, typeInto,
} from './chat-p1-page-rig.mjs';
import { turnsRig } from './chat-turns-rig.mjs';

const ID = 'conv-fake-1';
const FEATURES = ['adapter-at-birth', 'warm'];
const OWN = { conversations: [{ id: ID, owner: 'fake-owner', adapter: 'acp' }] };

const frame = (state, features = FEATURES) => ({ kind: 'adapter_state', id: ID, ...(features ? { features } : {}), state: { id: ID, adapter: 'acp', ...state } });
const resting = () => frame({ phase: 'gone', resting: true, closedReason: 'rest', turns: [] });
const waking = () => frame({ phase: 'gone', resting: false, waking: true });
const live = () => frame({ phase: 'idle', activeRequests: [] });
const sent = (mod) => mod.rig.frames.filter((f) => f.cmd === 'send_turn').map((f) => f.text);
const cmds = (mod) => mod.rig.frames.map((f) => f.cmd).filter((c) => c === 'warm' || c === 'send_turn');

/** A resting chat on screen whose warms and sends are not answered until the test says so. */
async function atRest() {
  const mod = await makeRig({ listing: OWN });

  mod.rig.answer = (msg) => (msg.cmd === 'warm' || msg.cmd === 'send_turn' ? null : { ok: true });
  mod.begin();
  socketOf(mod).open();
  socketOf(mod).say(resting());
  await flush();

  return mod;
}

/** The one copy on the log, its badge and the note, as the page draws them. */
function drawn(mod) {
  const copy = mod.pending.value.find((p) => p.structured && !p.failed);

  return {
    badge: copy ? heldBadge(copy, 'Antigravity', { waking: mod.waitsOnWake(copy) })?.word : null,
    note:  mod.heldNote.value,
  };
}

const QUEUED = { badge: 'queued', note: '1 message will send once Antigravity is ready.' };
const SENDING = { badge: 'sending', note: '' };

test('BD-1w and NT-3 follow the state in every order of warm, send and waking frame', { timeout: 30_000 }, async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // D22's order: the send leaves before the warm's waking frame (5 of 7 runs).
  const early = await atRest();

  typeInto(early, 'sent before the waking frame');
  await early.send();
  await flush();
  assert.deepEqual(cmds(early), ['warm', 'send_turn']);
  assert.deepEqual(drawn(early), QUEUED, 'at rest, on its way: it waits for the start');
  socketOf(early).say(waking());
  await flush();
  assert.deepEqual(drawn(early), QUEUED, 'the waking frame after it says the same');
  socketOf(early).say(live());
  await flush();
  assert.deepEqual(drawn(early), SENDING, 'ready: the agent is taking it');

  // The waking frame first (2 of 7 runs).
  const late = await atRest();

  typeInto(late, 'sent after the waking frame');
  socketOf(late).say(waking());
  await flush();
  await late.send();
  await flush();
  assert.deepEqual(drawn(late), QUEUED);
  socketOf(late).say(live());
  await flush();
  assert.deepEqual(drawn(late), SENDING);

  // Ready before the send: nothing waits.
  const ready = await atRest();

  typeInto(ready, 'sent once ready');
  socketOf(ready).say(waking());
  socketOf(ready).say(live());
  await flush();
  await ready.send();
  await flush();
  assert.deepEqual(drawn(ready), SENDING);

  // No warm at all (an agents-api that cannot): the send wakes it, and says so from the send.
  const cold = await makeRig({ listing: OWN });

  cold.rig.answer = (msg) => (msg.cmd === 'send_turn' ? null : { ok: true });
  cold.begin();
  socketOf(cold).open();
  socketOf(cold).say(frame({ phase: 'gone', resting: true, closedReason: 'rest', turns: [] }, ['adapter-at-birth']));
  await flush();
  typeInto(cold, 'sent with no warm');
  await cold.send();
  await flush();
  assert.deepEqual(cmds(cold), ['send_turn']);
  assert.deepEqual(drawn(cold), QUEUED);
  socketOf(cold).say(frame({ phase: 'gone', resting: false, waking: true }, ['adapter-at-birth']));
  await flush();
  assert.deepEqual(drawn(cold), QUEUED);
  socketOf(cold).say(frame({ phase: 'idle', activeRequests: [] }, ['adapter-at-birth']));
  await flush();
  assert.deepEqual(drawn(cold), SENDING);

  // A running agent that goes to rest and wakes while a message is on its way: the badge follows it there and back.
  const running = await atRest();

  socketOf(running).say(live());
  await flush();
  typeInto(running, 'sent to a running agent');
  await running.send();
  await flush();
  assert.deepEqual(drawn(running), SENDING);
  socketOf(running).say(waking());
  await flush();
  assert.deepEqual(drawn(running), QUEUED);
  socketOf(running).say(live());
  await flush();
  assert.deepEqual(drawn(running), SENDING);
});

test('waitsOnWake: only a structured message that has left and is not settled, and only while the agent rests or wakes', { timeout: 30_000 }, async() => {
  const mod = await atRest();
  const copy = {
    key: 'p-fake', structured: true, queued: true, text: 'x',
  };

  assert.equal(mod.waitsOnWake(copy), true, 'resting');
  assert.equal(mod.waitsOnWake({ ...copy, held: true }), false, 'held: "Sends once connected" says it (NT-1)');
  assert.equal(mod.waitsOnWake({ ...copy, failed: true }), false);
  assert.equal(mod.waitsOnWake({ ...copy, inQueue: true }), false, 'in the CLI\'s queue');
  assert.equal(mod.waitsOnWake({ ...copy, structured: false }), false, 'a tmux message');
  assert.equal(mod.waitsOnWake({ ...copy, queued: false }), false, 'a turn of the transcript');
  assert.equal(mod.waitsOnWake({ ...copy, waking: true, structured: false }), false, 'a mark on the message is not read');
  mod.state.value = { ...mod.state.value, resting: false, waking: true };
  assert.equal(mod.waitsOnWake(copy), true, 'waking');
  mod.state.value = { ...mod.state.value, resting: false, waking: false };
  assert.equal(mod.waitsOnWake(copy), false, 'ready');
  assert.equal(mod.wakingCount.value, 0);
  // Both skins draw the badge from the turn, which takes it from here, never from a mark kept on the message.
  const { chat, turns } = await turnsRig([], { ask: { waitsOnWake: (p) => p.key === copy.key } });

  chat.pending.value = [copy, { ...copy, key: 'marked', text: 'y', waking: true }].map((p) => ({ ...p, role: 'user', tools: [] }));
  assert.deepEqual(turns.value.map((m) => m.waking), [true, false]);
  assert.match(chatSource, /const wakingCount = computed\(\(\) => pending\.value\.filter\(waitsOnWake\)\.length\);/);
  assert.doesNotMatch(chatSource, /waking: (?:true|false)\b/, 'nothing marks a message waking or not');
  // The words that land after their Enter are sent after the draw, so the box is drawn empty again (not A, B, A).
  assert.match(chatSource, /if \(landed\) \{\n\s+nextTick\(\(\) => send\(\)\);/);
});

test('Enter with words in the box sends them at each moment around a warm', { timeout: 30_000 }, async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const moments = {
    'before the waking frame': async() => {},
    'with the waking frame':   async(mod) => socketOf(mod).say(waking()),
    'once ready':              async(mod) => {
      socketOf(mod).say(waking());
      socketOf(mod).say(live());
    },
  };

  for (const [when, before] of Object.entries(moments)) {
    const mod = await atRest();
    const words = `sent ${ when }`;

    typeInto(mod, words);
    await before(mod);
    await mod.send();
    await flush();
    assert.deepEqual(sent(mod), [words], when);
    assert.equal(mod.draft.value, '', `${ when }: out of the box`);
  }
});

test('an Enter before its words land sends them; a late landing or one typed character does not', { timeout: 30_000 }, async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });

  // D22 at 390: the key is heard with the box empty, and the keyboard's commit lands after it.
  const mod = await atRest();

  await mod.send();
  assert.deepEqual(cmds(mod), [], 'an empty box sends nothing');
  t.mock.timers.tick(200);
  typeInto(mod, 'landed after its Enter');
  await flush();
  assert.deepEqual(cmds(mod), ['warm', 'send_turn'], 'warmed by the words, then sent');
  assert.deepEqual(sent(mod), ['landed after its Enter']);
  assert.equal(mod.draft.value, '');
  // Once: the Enter is spent.
  typeInto(mod, 'the next message');
  await flush();
  assert.deepEqual(sent(mod), ['landed after its Enter']);

  const slow = await atRest();

  await slow.send();
  t.mock.timers.tick(250);
  typeInto(slow, 'landed too late');
  await flush();
  assert.deepEqual(sent(slow), [], 'past the moment, the words are a draft');
  assert.equal(slow.draft.value, 'landed too late');

  const typing = await atRest();

  await typing.send();
  typeInto(typing, 'h');
  typeInto(typing, 'hello');
  await flush();
  assert.deepEqual(sent(typing), [], 'a keystroke is the next message, not the Enter\'s');
  await typing.send();
  await flush();
  assert.deepEqual(sent(typing), ['hello']);

  // The words another conversation brings back when the view moves to it are not this Enter's.
  const moved = await atRest();

  await moved.send();
  moved.rig.drafts = { 'conv-fake-2': 'a kept draft' };
  moved.draftBack('conv-fake-2', ID);
  await flush();
  assert.equal(moved.draft.value, 'a kept draft');
  assert.deepEqual(sent(moved), []);
});

test('an Enter while the last send is still leaving sends the box once that one has gone', { timeout: 30_000 }, async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ adapter: 'tmux', cliName: 'claude' });
  let release;

  mod.rig.holdType = new Promise((resolve) => {
    release = resolve;
  });
  mod.draft.value = 'first';
  const first = mod.send().catch(() => {});

  await flush();
  assert.equal(mod.sending.value, true, 'the first is on its way');
  mod.draft.value = 'second';
  await mod.send();
  await flush();
  const typed = () => mod.rig.requests.filter((r) => r[0] === 'type').map((r) => r[2]);

  assert.deepEqual(typed(), ['first'], 'not over the first');
  assert.equal(mod.draft.value, 'second', 'kept in the box while the first goes');
  mod.rig.holdType = null;
  release();
  await first;
  await flush(80);
  // The rig's pane never says it took a message, so each send ends in its error; what matters is that both went.
  assert.deepEqual(typed(), ['first', 'second'], 'then the second, once');
});
