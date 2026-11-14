// Step 5 of the data-model refactor: /vpn and /tools pushed by the routes that change them and read
// on an adaptive floor, one secret-store LIST for every key, rancher-master held, and hub loops that
// linger after their last page (docs/data-model/refactor-plan.md, proposed-model.md §6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newsOf } from '../dev-api/news.mjs';
import {
  HUB_LINGER_MS, VPN_IDLE_EVERY_MS, VPN_BUSY_EVERY_MS, TOOLS_IDLE_EVERY_MS, TOOLS_BUSY_EVERY_MS,
  vpnWatchEvery, toolsWatchEvery, hubReadIn, heldFor,
} from '../dev-api/hub-pace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = source('dev-api/server.mjs');

/** Server source from the line starting `from` up to (not including) the line starting `to`. */
function between(from, to) {
  const start = server.indexOf(from);
  const end = server.indexOf(to, start);

  assert.ok(start >= 0 && end > start, `${ from } .. ${ to }`);

  return server.slice(start, end);
}

/** One top-level function of server.mjs, from its first line to the `}` that closes it. */
function fnOf(head) {
  const start = server.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return server.slice(start, server.indexOf('\n}\n', start) + 3);
}

const flush = async() => {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
};

/** A clock and timers that move only when told to. */
function fakeClock() {
  let now = 1_000_000;
  let id = 0;
  const timers = new Map();

  return {
    Date:         { now: () => now },
    setTimeout:   (fn, ms = 0) => {
      timers.set(++id, { at: now + ms, fn });

      return id;
    },
    clearTimeout: (t) => timers.delete(t),
    setImmediate: (fn) => {
      timers.set(++id, { at: now, fn });

      return id;
    },
    async advance(ms) {
      const until = now + ms;

      for (;;) {
        await flush();
        const [next] = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at);

        if (!next) {
          break;
        }
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = until;
      await flush();
    },
  };
}

// ── The adaptive floors ──────────────────────────────────────────────────────────────────────

test('/vpn is read every minute while it is off, settled or up, and every few seconds only while it moves', () => {
  for (const phase of ['off', 'need-login', 'down', 'failed', 'connected']) {
    assert.equal(vpnWatchEvery({ phase, asks: [], configured: true }), VPN_IDLE_EVERY_MS, phase);
  }
  for (const phase of ['starting', 'connecting', 'challenge', 'reconnecting']) {
    assert.equal(vpnWatchEvery({ phase, asks: [], configured: true }), VPN_BUSY_EVERY_MS, phase);
  }
  assert.equal(vpnWatchEvery({ phase: 'off', asks: [] }, true), VPN_BUSY_EVERY_MS, 'a login under way');
  assert.equal(vpnWatchEvery({ phase: 'need-login', asks: [{ who: 'w' }], configured: true }), VPN_IDLE_EVERY_MS,
    'an ask the person can answer: the login route publishes when they do');
  assert.equal(vpnWatchEvery({ phase: 'off', asks: [{ who: 'w' }], configured: false }), VPN_BUSY_EVERY_MS,
    'an ask waiting on Settings, which nothing here hears of');
  assert.equal(vpnWatchEvery(undefined), VPN_IDLE_EVERY_MS, 'before the first answer');
  assert.ok(VPN_IDLE_EVERY_MS >= 60_000 && VPN_BUSY_EVERY_MS <= 5_000);
});

test('/tools/<ws> is read every minute unless a leased tool is coming up or going', () => {
  const browser = { kind: 'browser', running: true, ready: true, shared: true };
  const masterDown = { kind: 'rancher-master', running: true, ready: false, shared: true };
  const off = { kind: 'dev-server', running: false };

  assert.equal(toolsWatchEvery({ tools: [off, browser, masterDown] }), TOOLS_IDLE_EVERY_MS, 'shared tools never hold it down');
  assert.equal(toolsWatchEvery({ tools: [{ kind: 'dev-server', running: true, ready: true }] }), TOOLS_IDLE_EVERY_MS, 'up and ready');
  assert.equal(toolsWatchEvery({ tools: [{ kind: 'dev-server', running: true, ready: false }] }), TOOLS_BUSY_EVERY_MS, 'starting');
  assert.equal(toolsWatchEvery({ tools: [{ kind: 'storybook', running: true, ready: true, removing: true }] }), TOOLS_BUSY_EVERY_MS, 'draining');
  assert.equal(toolsWatchEvery({ tools: [{ kind: 'rancher', error: 'boom' }] }), TOOLS_IDLE_EVERY_MS, 'a failed read is not a reason to read faster');
  assert.equal(toolsWatchEvery(undefined), TOOLS_IDLE_EVERY_MS);
  assert.ok(TOOLS_IDLE_EVERY_MS >= 60_000 && TOOLS_BUSY_EVERY_MS <= 10_000);
});

test('a loop a page comes back to reads at once only when it is due or something was published meanwhile', () => {
  assert.equal(hubReadIn({ readAt: 1000, every: 60_000 }, 11_000), 50_000);
  assert.equal(hubReadIn({ readAt: 1000, every: 60_000 }, 61_000), 0);
  assert.equal(hubReadIn({ readAt: 1000, every: 60_000, stale: true }, 2_000), 0);
  assert.equal(hubReadIn({ readAt: 0, every: 60_000 }, 2_000), 0, 'never read');
});

// ── heldFor ──────────────────────────────────────────────────────────────────────────────────

test('heldFor loads once for every caller within the hold, and again after it', async() => {
  let t = 0;
  let loads = 0;
  const held = heldFor(30_000, async() => ++loads, () => t);

  assert.deepEqual(await Promise.all([held.get(), held.get(), held.get()]), [1, 1, 1], 'callers at once share one load');
  t = 29_999;
  assert.equal(await held.get(), 1);
  t = 30_000;
  assert.equal(await held.get(), 2);
  assert.equal(await held.get(true), 3, 'fresh loads now');
  assert.equal(loads, 3);
});

test('heldFor keeps no failure, and a forget is not undone by a load already on its way', async() => {
  let fail = true;
  let loads = 0;
  const failing = heldFor(30_000, async() => {
    loads++;
    if (fail) {
      throw new Error('apiserver');
    }

    return 'ok';
  }, () => 0);

  await assert.rejects(failing.get());
  fail = false;
  assert.equal(await failing.get(), 'ok', 'tried again');
  assert.equal(loads, 2);

  let release;
  let value = 'before the write';
  const slow = heldFor(30_000, () => {
    const read = value;

    return new Promise((resolve) => {
      release = () => resolve(read);
    });
  }, () => 0);
  const early = slow.get();

  await flush();
  slow.forget();
  value = 'after the write';
  release();
  assert.equal(await early, 'before the write', 'the caller that asked first gets what it asked for');
  const later = slow.get();

  await flush();
  release();
  assert.equal(await later, 'after the write', 'but it was not kept: the next caller loads again');
});

test('heldFor holds what this process wrote, without a load', async() => {
  let loads = 0;
  const held = heldFor(60_000, async() => {
    loads++;

    return { asks: [] };
  }, () => 0);

  held.put({ asks: [{ who: 'w' }] });
  assert.deepEqual(await held.get(), { asks: [{ who: 'w' }] });
  assert.equal(loads, 0);
});

// ── The hub: adaptive floors and the linger ─────────────────────────────────────────────────

/** The hub from server.mjs - pump, hubPublish, join, leave - over fake routes and a fake clock. */
function hub(answers) {
  const clock = fakeClock();
  const reads = [];
  const code = between('/** How often a page may ask for the same path, at most', '/**\n * The same hub over a plain HTTP response');
  const routes = Object.keys(answers).map((p) => ['GET', new RegExp(`^${ p.replace(/\//g, '\\/') }$`), async() => {
    reads.push(p);

    return answers[p]();
  }]);
  const WATCHABLE = [
    [/^\/vpn$/, (status) => vpnWatchEvery(status, false)],
    [/^\/fixed$/, 3_000],
  ];
  const make = new Function(
    'WATCHABLE', 'routes', 'callerRequest', 'outboundCalls', 'shapeOf', 'newsOf', 'HUB_LINGER_MS', 'hubReadIn',
    'Date', 'setTimeout', 'clearTimeout', 'setImmediate',
    `${ code }\nreturn { join, leave, hubPublish, watches };`,
  );
  const api = make(
    WATCHABLE, routes, { run: (req, fn) => fn() }, { count() {} }, (p) => p, newsOf, HUB_LINGER_MS, hubReadIn,
    clock.Date, clock.setTimeout, clock.clearTimeout, clock.setImmediate,
  );
  const page = (owner = '') => {
    const frames = [];

    return {
      req: {}, owner, topics: new Set(), frames, send: (text) => frames.push(JSON.parse(text)),
    };
  };

  return {
    ...api, clock, reads, page,
  };
}

test('a watch reads on the floor its last answer sets: a minute while the VPN is off, seconds while it connects', async() => {
  let phase = 'off';
  const h = hub({ '/vpn': () => ({ phase, asks: [], configured: true }) });
  const p = h.page();

  h.join(p, '/vpn');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 1, 'read when first watched');
  assert.equal(p.frames.length, 1);

  await h.clock.advance(VPN_IDLE_EVERY_MS - 1);
  assert.equal(h.reads.length, 1, 'nothing for a minute while it is off');
  await h.clock.advance(1);
  assert.equal(h.reads.length, 2);

  phase = 'connecting';
  h.hubPublish((x) => x === '/vpn');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 3, 'a publish reads at once');
  assert.equal(p.frames.at(-1).d.phase, 'connecting');
  await h.clock.advance(VPN_BUSY_EVERY_MS * 3);
  assert.equal(h.reads.length, 6, 'every few seconds while it moves');

  phase = 'connected';
  await h.clock.advance(VPN_BUSY_EVERY_MS);
  assert.equal(p.frames.at(-1).d.phase, 'connected');
  const settled = h.reads.length;

  await h.clock.advance(VPN_IDLE_EVERY_MS - 1);
  assert.equal(h.reads.length, settled, 'and back to the minute once it has settled');
});

test('a loop lingers after its last page: a page back within 30 s gets the answer without a read', async() => {
  const h = hub({ '/fixed': () => ({ n: 1 }), '/vpn': () => ({ phase: 'off', asks: [] }) });
  const first = h.page();

  h.join(first, '/vpn');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 1);
  h.leave(first, '\u0000/vpn');
  await h.clock.advance(5_000);

  const back = h.page();

  h.join(back, '/vpn');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 1, 'no read on the way back in');
  assert.deepEqual(back.frames.map((f) => f.d.phase), ['off'], 'the frame it had, at once');
  await h.clock.advance(VPN_IDLE_EVERY_MS - 5_000 - 1);
  assert.equal(h.reads.length, 1, 'and the floor still counts from the last read');
  await h.clock.advance(1);
  assert.equal(h.reads.length, 2);
});

test('a lingering loop does not read for nobody, reads at once for a page that comes back to a published change, and goes after 30 s', async() => {
  const h = hub({ '/fixed': () => ({ n: 1 }) });
  const first = h.page();

  h.join(first, '/fixed');
  await h.clock.advance(0);
  h.leave(first, '\u0000/fixed');
  await h.clock.advance(10_000);
  assert.equal(h.reads.length, 1, 'no reads while nobody watches');

  h.hubPublish((p) => p === '/fixed');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 1, 'a publish with nobody to tell waits');

  const back = h.page();

  h.join(back, '/fixed');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 2, 'and is read when a page comes back');

  h.leave(back, '\u0000/fixed');
  await h.clock.advance(HUB_LINGER_MS - 1);
  assert.equal(h.watches.size, 1, 'still lingering');
  await h.clock.advance(1);
  assert.equal(h.watches.size, 0, 'gone after the linger');

  const again = h.page();

  h.join(again, '/fixed');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 3, 'a new loop reads at once, as it always did');
});
