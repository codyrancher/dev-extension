// P1, C7 (B-5; the spec's C9a and C9c): the chat socket opens again at once when the network comes back or the page is
// looked at again, a socket that only looks open is opened again, and while the page is shown no wait is longer than
// 5 s. A refusal keeps its own wait, and nothing opens a second socket beside one.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  chatSource, makeRig, flush, socketOf,
} from './chat-p1-page-rig.mjs';

const ID = 'conv-fake-1';
const live = { kind: 'adapter_state', id: ID, state: { id: ID, adapter: 'acp', phase: 'idle', activeRequests: [], turns: [] } };

/** A chat on screen whose socket was open and has dropped, with its retry waiting. */
async function dropped(t, opts = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const mod = await makeRig(opts);

  mod.begin();
  socketOf(mod).open();
  socketOf(mod).say(opts.adapter === 'tmux' ? { kind: 'same', asked: 0 } : live);
  await flush();
  socketOf(mod).drop(1006);
  await flush();
  assert.ok(mod.read().retryTimer, 'a retry waits');

  return mod;
}

for (const why of ['online', 'focus', 'visible']) {
  test(`${ why } with a retry waiting opens at once, and the next failure waits as the first`, async(t) => {
    const mod = await dropped(t);
    const before = mod.rig.sockets.length;

    mod.reconnectNow(why);
    assert.equal(mod.rig.sockets.length, before + 1, 'opened now');
    assert.equal(mod.read().retryTimer, null);
    socketOf(mod).drop(1006);
    await flush();
    assert.equal(mod.read().attempts, 1, 'counted from the first again');
  });
}

test('the listeners: online, offline and focus beside onVisibility\'s, and visible goes through the same', () => {
  const at = chatSource.indexOf('  onMounted(() => {\n    timer = setInterval(tick, POLL_MS);');
  const mounted = chatSource.slice(at, chatSource.indexOf('\n  });\n', at));
  const off = chatSource.indexOf('  onBeforeUnmount(() => {', at);
  const unmounted = chatSource.slice(off, chatSource.indexOf('\n  });\n', off));

  assert.match(mounted, /window\.addEventListener\('offline', wentOffline\);\n\s+window\.addEventListener\('online', onlineNow\);\n\s+window\.addEventListener\('focus', focusNow\);/);
  assert.match(unmounted, /window\.removeEventListener\('offline', wentOffline\);\n\s+window\.removeEventListener\('online', onlineNow\);\n\s+window\.removeEventListener\('focus', focusNow\);/);
  assert.match(chatSource, /const onlineNow = \(\) => reconnectNow\('online'\);\n\s+const focusNow = \(\) => reconnectNow\('focus'\);/);
  const visible = chatSource.slice(chatSource.indexOf('  function onVisibility('), chatSource.indexOf('\n  }\n', chatSource.indexOf('  function onVisibility(')));

  assert.match(visible, /reconnectNow\('visible'\);\n\s+begin\(\);/);
});

test('while shown, no wait past 5 s: ten failed opens in a row, and ten closed unanswered (4503)', async(t) => {
  for (const code of [1006, 4503]) {
    const mod = await dropped(t);

    for (let i = 0; i < 10; i++) {
      const before = mod.rig.sockets.length;

      t.mock.timers.tick(5_000);
      assert.equal(mod.rig.sockets.length, before + 1, `attempt ${ i + 2 } within 5 s (${ code })`);
      socketOf(mod).drop(code);
      await flush();
    }
    t.mock.timers.reset();
  }
});

test('a refusal with retryAfterSeconds 20: online and focus open nothing for 20 s, and the cap does not shorten it', async(t) => {
  const mod = await dropped(t);

  mod.reconnectNow('online');
  socketOf(mod).say({ kind: 'refused', status: 503, retryAfterSeconds: 20 });
  socketOf(mod).drop(1013);
  await flush();
  const before = mod.rig.sockets.length;

  mod.reconnectNow('online');
  mod.reconnectNow('focus');
  t.mock.timers.tick(19_000);
  assert.equal(mod.rig.sockets.length, before, 'its own wait');
  t.mock.timers.tick(1_000);
  assert.equal(mod.rig.sockets.length, before + 1, 'then it opens');
});

test('a 400 refusal: online and focus open nothing', async(t) => {
  const mod = await dropped(t);

  mod.reconnectNow('online');
  socketOf(mod).say({ kind: 'refused', status: 400 });
  socketOf(mod).drop(1008);
  await flush();
  const before = mod.rig.sockets.length;

  mod.set({ refused: null });
  mod.reconnectNow('online');
  mod.reconnectNow('focus');
  t.mock.timers.tick(60_000);
  assert.equal(mod.rig.sockets.length, before, 'refused for this conversation: asking again cannot mend it');
});

test('online after offline with nothing heard between: the socket only looks open, and is opened again at once; a beat between keeps it', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const mod = await makeRig();

  mod.begin();
  socketOf(mod).open();
  socketOf(mod).say(live);
  await flush();
  t.mock.timers.tick(1_000);
  mod.wentOffline();
  t.mock.timers.tick(10_000);
  const before = mod.rig.sockets.length;

  mod.reconnectNow('online');
  assert.equal(mod.rig.sockets.length, before + 1, 'closed and opened again');

  const kept = await makeRig();

  kept.begin();
  socketOf(kept).open();
  socketOf(kept).say(live);
  await flush();
  t.mock.timers.tick(1_000);
  kept.wentOffline();
  t.mock.timers.tick(1_000);
  socketOf(kept).say({ kind: 'beat' });
  const had = kept.rig.sockets.length;

  kept.reconnectNow('online');
  assert.equal(kept.rig.sockets.length, had, 'it heard something since: kept');
});

test('focus on an open socket silent for 36 s opens it again; silent for 20 s keeps it', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const mod = await makeRig();

  mod.begin();
  socketOf(mod).open();
  socketOf(mod).say(live);
  await flush();
  t.mock.timers.tick(20_000);
  mod.reconnectNow('focus');
  assert.equal(mod.rig.sockets.length, 1, '20 s: kept');
  t.mock.timers.tick(16_000);
  mod.reconnectNow('focus');
  assert.equal(mod.rig.sockets.length, 2, '36 s: opened again');
});

test('ten focus events on a healthy socket: one socket throughout; and none beside one still opening', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const mod = await makeRig();

  mod.begin();
  socketOf(mod).open();
  socketOf(mod).say(live);
  await flush();
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(1_000);
    socketOf(mod).say({ kind: 'beat' });
    mod.reconnectNow('focus');
  }
  assert.equal(mod.rig.sockets.length, 1);

  const opening = await makeRig();

  opening.begin();
  t.mock.timers.tick(60_000);
  opening.reconnectNow('focus');
  opening.reconnectNow('online');
  assert.equal(opening.rig.sockets.length, 1, 'still opening: not a second');
});

test('a hidden tab holds no socket and no timer, as before', async(t) => {
  const mod = await dropped(t);

  // A socket that goes while the tab is hidden arms no retry.
  t.mock.timers.tick(5_000);
  socketOf(mod).open();
  socketOf(mod).say(live);
  await flush();
  assert.ok(mod.read().socket, 'open before it is hidden');
  mod.rig.hidden = true;
  socketOf(mod).drop(1006);
  assert.equal(mod.read().socket, null);
  assert.equal(mod.read().retryTimer, null, 'no retry while hidden');
  mod.rig.hidden = false;

  mod.unfollow();
  mod.rig.hidden = true;
  mod.begin();
  assert.equal(mod.read().socket, null);
  assert.equal(mod.read().retryTimer, null);
  mod.reconnectNow('online');
  mod.reconnectNow('focus');
  assert.equal(mod.read().socket, null, 'not opened while hidden');
});

test('a terminal\'s chat behaves the same', async(t) => {
  const mod = await dropped(t, { adapter: 'tmux', cliName: 'claude' });
  const before = mod.rig.sockets.length;

  mod.reconnectNow('online');
  assert.equal(mod.rig.sockets.length, before + 1);
  for (let i = 0; i < 5; i++) {
    const had = mod.rig.sockets.length;

    socketOf(mod).drop(1006);
    await flush();
    t.mock.timers.tick(5_000);
    assert.equal(mod.rig.sockets.length, had + 1, 'capped at 5 s too');
  }
});
