// Chats P1, B3 (designs/chat-one-interface/p1-plan.md; open question 1): a restart of agents-api waits for the
// structured turns it would cut, at most ten minutes. A structured agent (acp, stream-json) is a child of agents-api,
// so the restart that picks up a new seed ends its turn, until P4. agents-api.mjs's supervisor holds a `restart` while
// its pod's listing shows a structured conversation working or asking, or cannot be read; a tmux pane outlives the
// restart and does not hold it, and a `start` or the token's `status` is never held. Each hold is logged once when it
// begins and once when it ends, and shows in GET /system/health as `agentsApi.restartHeld`.
//
// Every restart waits on that one hold, whatever asked for it (plan 8.2): a call answered by an older version, or by
// this version without the route, meets it as a 503 with `notYet: 'held'` and `retryAfter`, which dev-api's routes
// answer with `Retry-After`. With nothing structured running, a call's restart goes at once, as it always did.
//
// CC-5: the 503 carries the facts, `busy` (the replies waited for, null when they cannot be listed) and `until` (the
// latest, ISO UTC), and the designer's words (UP-0). A workspace setup waiting on the hold keeps `held: { busy, until }`
// on its record until it goes on, fails for another reason, or the hold ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  agentsApiSupervisor, agentsApiStructuredBusy, agentsApiRestartWaits, agentsApiHeldWords, agentsApiHeldUntil, AGENTS_API_VERSION, AGENTS_API_RESTART_HOLD_MS,
  AGENTS_API_BACKOFF_MS, AGENTS_API_HOLD_LOOK_MS, AGENTS_API_PATIENCE_MS,
} from '../dev-api/agents-api.mjs';
import { AGENTS_LISTING_FLOOR_MS, agentsListingApply, agentsListingEmpty } from '../dev-api/agents-listing.mjs';
import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';
import {
  newSetup, setupRequest, addConversation, setupDue, setupNoted, setupOnHold, setupAdvance, setupFailed, setupResumed, setupSummary, setupToStart,
  setupToConfirm, STEP_NOTES, setupWoken, SETUP_RETRY_MS, SETUP_PENDING_MS,
} from '../dev-api/workspace-setup.mjs';
import { conversationProject } from '../conversation-id.mjs';
import { openCapacity } from './capacity-open.mjs';

const UNTIL_ISO = '2026-12-16T22:10:00.000Z';
const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const openapi = fs.readFileSync(path.join(PKG, 'dev-api', 'openapi.mjs'), 'utf8');

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const T0 = Date.parse('2026-12-16T22:00:00Z');
const MIN = 60_000;
const working = (adapter) => ({ id: 'agent-1', state: 'working', ...(adapter ? { adapter } : {}) });

/**
 * A supervisor on a fake clock, over a fake agents-api whose answer is `pod.answer`: `{ status, seed, pid, version }`, or
 * status 0 for a refused connection. `records` is the listing a restart is held on; `busy` overrides it. A sleep moves
 * the clock, and `onExec` and `onSleep` let the pod change as a real one would.
 */
function rig({
  records = [], busy = null, answer = {}, onExec = () => {}, onSleep = () => {}, clockSleeps = false,
} = {}) {
  const t = { now: T0 };
  const pod = {
    answer: {
      status: 200, seed: 'stale ..a ..b', pid: 41, version: AGENTS_API_VERSION, ...answer,
    },
    records,
  };
  const execs = [];
  const execAt = [];
  const lines = [];
  const sleeps = [];
  // The supervisor's own timers (its held restart's looks), run only by passTo, at their times on the fake clock.
  const timers = [];
  let busyAsked = 0;
  let asked = 0;
  // Who is told agents-api may be asked again (onAskable): the setup's wake, once setupRig has one.
  const hooks = { askable: () => {}, told: 0 };
  const fetchFn = async() => {
    const a = pod.answer;

    asked++;
    if (!a.status) {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED', message: 'refused' } });
    }

    return new Response(JSON.stringify({ version: a.version, ok: true, ...(a.pid ? { service: { pid: a.pid } } : {}) }), {
      status: a.status, headers: { 'x-state-api': String(a.version), 'x-state-seed': a.seed },
    });
  };
  const client = agentsApiSupervisor({
    url:    'http://agents-api.fake',
    fetch:  fetchFn,
    holder: () => true,
    log:    (line) => lines.push(line),
    now:    () => t.now,
    busy:   () => {
      busyAsked++;

      return busy ? busy() : agentsApiStructuredBusy(pod.records);
    },
    timer:     (fn, ms) => timers.push({ fn, at: t.now + ms }),
    onAskable: () => {
      hooks.told++;
      hooks.askable();
    },
    exec:  async(verb) => {
      execs.push(verb);
      execAt.push(t.now);
      onExec(verb, pod);

      return { out: 'state-api started (2) on 8111\ntoken 0123456789abcdef', pod: 'agent-x' };
    },
    // `clockSleeps`: a sleep is one of the timers passTo runs, so something else may end it first.
    sleep: async(ms) => {
      sleeps.push(ms);
      if (clockSleeps) {
        return new Promise((resolve) => timers.push({ fn: resolve, at: t.now + ms }));
      }
      t.now += ms;
      onSleep(sleeps.length, pod);
    },
  });

  /** One read at `at` minutes past T0, and whatever it set going finished. */
  async function readAt(minutes) {
    t.now = T0 + minutes * MIN;
    await client.call('/healthz').catch(() => {});
    await client.held.running;
  }

  /** The clock moved on to `minutes` past T0 with nothing asking, each of the supervisor's timers run at its time. */
  async function passTo(minutes) {
    const end = T0 + minutes * MIN;

    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > end) {
        break;
      }
      const due = timers.shift();

      t.now = due.at;
      due.fn();
      for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      await client.held.running;
    }
    t.now = end;
  }

  return {
    client, pod, execs, execAt, lines, sleeps, readAt, passTo, t, timers, hooks, busyAsked: () => busyAsked, asked: () => asked,
  };
}

test('a working structured turn holds a stale seed\'s restart, said once, until it ends', async() => {
  const r = rig({ records: [working('stream-json'), working()] });

  await r.readAt(0);
  assert.deepEqual(r.execs, [], 'held');
  assert.deepEqual(r.client.report().restartHeld, { since: new Date(T0).toISOString(), busy: 1, until: UNTIL_ISO });
  await r.readAt(0.5);
  await r.readAt(1);
  assert.deepEqual(r.execs, [], 'still held');
  assert.deepEqual(r.lines.filter((l) => /holding/.test(l)), ['holding the agents-api restart: 1 structured turn running'], 'said once');
  assert.equal(r.lines.filter((l) => /running state-api\.sh restart/.test(l)).length, 1, 'and the stale seed said once, before the hold');

  r.pod.records = [{ ...working('stream-json'), state: 'idle' }];
  await r.readAt(1.5);
  assert.deepEqual(r.execs, ['restart'], 'restarted once it ended');
  assert.ok(r.lines.includes('the structured turns ended after 90s of holding; restarting it'), r.lines.join('\n'));
  assert.equal(r.client.report().restartHeld, null);
  // Mutation: ignore the listing (never wait) - execs is ['restart'] at 0.
});

test('W3: the restart follows the last turn\'s end within a few seconds, with nothing asking', async() => {
  const r = rig({ records: [working('stream-json')] });

  await r.readAt(0);
  // A second held answer while a look is set sets no second one.
  await r.readAt(0.6);
  assert.equal(r.timers.length, 1, 'one look at a time');
  r.t.now = T0;
  const askedAtHold = r.asked();

  await r.passTo(0.5);
  assert.equal(r.busyAsked(), 2 + 30_000 / AGENTS_API_HOLD_LOOK_MS, 'counted at each held answer, and again every look');
  assert.deepEqual(r.execs, [], 'still held');
  await r.passTo(1.5);
  r.pod.records = [{ ...working('stream-json'), state: 'idle' }];
  const ended = r.t.now;

  await r.passTo(1.5 + 5 / 60);
  assert.deepEqual(r.execs, ['restart']);
  assert.ok(r.execAt[0] - ended <= AGENTS_API_HOLD_LOOK_MS, `restarted ${ (r.execAt[0] - ended) / 1000 }s after the turn ended`);
  assert.ok(AGENTS_API_HOLD_LOOK_MS <= 5_000, 'a few seconds');
  assert.equal(r.asked(), askedAtHold, 'nothing asked agents-api meanwhile');
  assert.ok(r.lines.some((l) => /^the structured turns ended after \d+s of holding; restarting it$/.test(l)), r.lines.join('\n'));
  assert.equal(r.client.report().restartHeld, null);
  assert.equal(r.timers.length, 0, 'and no look is left set');
});

test('W3: at the hold\'s end the restart runs on its own, the turn still running', async() => {
  const r = rig({ records: [working('acp')] });

  await r.readAt(0);
  await r.passTo(10 - 3 / 60);
  assert.deepEqual(r.execs, [], 'held to the end');
  assert.equal(r.client.report().restartHeld.busy, 1);
  await r.passTo(10 + 3 / 60);
  assert.deepEqual(r.execs, ['restart']);
  assert.ok(r.execAt[0] >= T0 + AGENTS_API_RESTART_HOLD_MS && r.execAt[0] - (T0 + AGENTS_API_RESTART_HOLD_MS) <= AGENTS_API_HOLD_LOOK_MS, `at ${ (r.execAt[0] - T0) / 1000 }s`);
  assert.ok(r.lines.includes('restarting it anyway after 10 minutes of holding: 1 structured turn running'), r.lines.join('\n'));
});

test('W3: a patient caller asleep on the hold asks again as soon as a look restarts it, not at its own next try', async() => {
  const r = rig({
    records:     [working('stream-json')],
    answer:      { seed: '..a', status: 404 },
    clockSleeps: true,
    onExec:      (verb, pod) => {
      pod.answer = { ...pod.answer, status: 200, pid: 50 };
    },
  });
  let doneAt = 0;

  r.t.now = T0;
  const typed = r.client.patiently('/conversations/type', () => r.client.write('/conversations/type', { id: 'agent-1', text: 'FAKE hi' })).then((v) => {
    doneAt = r.t.now;

    return v;
  });

  for (let i = 0; i < 10 && !r.sleeps.length; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(r.sleeps, [31_000], 'asleep to its own next try');
  await r.passTo(10 / 60);
  assert.equal(doneAt, 0);
  r.pod.records = [];
  await r.passTo(20 / 60);
  assert.deepEqual(r.execs, ['restart']);
  assert.ok(doneAt && doneAt - (T0 + 10_000) <= AGENTS_API_HOLD_LOOK_MS, `asked again ${ (doneAt - T0) / 1000 }s in, the turn having ended at 10s`);
  assert.deepEqual(await typed, { version: AGENTS_API_VERSION, ok: true, service: { pid: 50 } });
  assert.equal(r.client.held.holdSleepers.size, 0, 'and nobody left asleep on it');
  // Mutations: holdOver never called after the exec (asked at 31s); sleepOnHold not used (the same); the sleeper not
  // taken out of the set when its own sleep ends.
});

test('W3: a look keeps the hold\'s count current, and stops for a hold that is over or not this process\'s', async() => {
  const counts = rig({ records: [working('acp'), working('stream-json')] });

  await counts.readAt(0);
  counts.pod.records = [working('acp')];
  await counts.passTo(0.1);
  assert.equal(counts.client.report().restartHeld.busy, 1, 'what GET /system/health says moves with the turns');

  // Replaced meanwhile: the answer from a new pid ends the hold, and the next look does nothing.
  const replaced = rig({ records: [working('acp')] });

  await replaced.readAt(0);
  replaced.pod.answer = { ...replaced.pod.answer, pid: 77, seed: '..b' };
  await replaced.readAt(0.01);
  assert.equal(replaced.client.report().restartHeld, null);
  await replaced.passTo(1);
  assert.deepEqual(replaced.execs, []);
  assert.equal(replaced.timers.length, 0);

  // A stopped pod is not restarted by a look, and nor is one this process no longer holds the lease for.
  // And a hold that ends while a look counts its turns (an answer from a new pid) is left ended.
  for (const lose of ['stopped', 'lease', 'ended while counting']) {
    const t = { now: T0 };
    const timers = [];
    const execs = [];
    let up = true;
    let lease = true;
    let counted = 0;
    let client = null;

    client = agentsApiSupervisor({
      url:     'http://agents-api.fake',
      fetch:   async() => new Response(JSON.stringify({ version: AGENTS_API_VERSION, ok: true, service: { pid: 41 } }), { status: 200, headers: { 'x-state-api': String(AGENTS_API_VERSION), 'x-state-seed': 'stale ..a ..b' } }),
      holder:  () => lease,
      running: () => up,
      now:     () => t.now,
      busy:    async() => {
        counted++;
        if (lose === 'ended while counting' && counted > 1) {
          client.held.restartHeld = null;
        }

        return 1;
      },
      timer:   (fn, ms) => timers.push({ fn, at: t.now + ms }),
      exec:    async(verb) => (execs.push(verb), { out: 'token 0123456789abcdef' }),
    });

    await client.call('/healthz').catch(() => {});
    await client.held.running;
    assert.ok(client.report().restartHeld, lose);
    if (lose === 'stopped') {
      up = false;
    } else if (lose === 'lease') {
      lease = false;
    }
    t.now = T0 + AGENTS_API_RESTART_HOLD_MS + 1;
    timers.shift().fn();
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await client.held.running;
    assert.deepEqual([execs, timers.length], [[], 0], lose);
    assert.equal(!!client.report().restartHeld, lose !== 'ended while counting', `${ lose }: the hold left as it was`);
    assert.equal(counted, lose === 'ended while counting' ? 2 : 1, `${ lose }: its turns are not counted for nothing`);
  }
});

test('a tmux pane does not hold it: it outlives the restart', async() => {
  for (const records of [[working()], [working('tmux')], [], [{ ...working('acp'), state: 'idle' }, { ...working('stream-json'), state: 'finished' }]]) {
    const r = rig({ records });

    await r.readAt(0);
    assert.deepEqual(r.execs, ['restart'], JSON.stringify(records));
    assert.ok(!r.lines.some((l) => /holding/.test(l)));
  }
  // Mutation: count every adapter's working conversation - the first two hold.
});

test('a structured conversation asking holds it, agy\'s as claude\'s', async() => {
  for (const adapter of ['acp', 'stream-json']) {
    const r = rig({ records: [{ ...working(adapter), state: 'input' }] });

    await r.readAt(0);
    assert.deepEqual(r.execs, [], adapter);
    assert.equal(r.client.report().restartHeld.busy, 1);
  }
  assert.equal(agentsApiStructuredBusy([working('acp'), { ...working('stream-json'), state: 'input' }, working(), { ...working('acp'), state: 'none' }]), 2);
  // Mutation: count only working - neither holds.
});

test('a listing that cannot be read holds it, as a busy one does', async() => {
  for (const busy of [() => null, () => {
    throw new Error('FAKE no list');
  }, () => undefined]) {
    const r = rig({ busy });

    await r.readAt(0);
    assert.deepEqual(r.execs, [], String(busy));
    assert.deepEqual(r.client.report().restartHeld, { since: new Date(T0).toISOString(), busy: null, until: UNTIL_ISO });
    assert.ok(r.lines.includes('holding the agents-api restart: its conversations cannot be listed'));
  }
  assert.equal(agentsApiStructuredBusy(null), null);
  // Mutations: treat unreadable as idle (`busy === 0` as `!busy`) - the null case restarts; catch a throwing listing
  // as 0 - the second case restarts.
});

test('it holds for ten minutes at most: at 9:59 it waits, at 10:00 it restarts anyway', async() => {
  assert.equal(agentsApiRestartWaits({ busy: 1, since: T0, now: T0 + 9 * MIN + 59_000 }), true);
  assert.equal(agentsApiRestartWaits({ busy: 1, since: T0, now: T0 + AGENTS_API_RESTART_HOLD_MS - 1 }), true);
  assert.equal(agentsApiRestartWaits({ busy: 1, since: T0, now: T0 + AGENTS_API_RESTART_HOLD_MS }), false);
  assert.equal(agentsApiRestartWaits({ busy: null, since: T0, now: T0 + AGENTS_API_RESTART_HOLD_MS }), false, 'unreadable too');
  assert.equal(agentsApiRestartWaits({ busy: 2, since: 0, now: T0 }), true, 'the first wait');
  assert.equal(agentsApiRestartWaits({ busy: 0, since: 0, now: T0 }), false);
  assert.equal(AGENTS_API_RESTART_HOLD_MS, 10 * MIN);

  const r = rig({ records: [working('acp')] });

  await r.readAt(0);
  await r.readAt(9.5);
  assert.deepEqual(r.execs, [], 'held at 9:30');
  await r.readAt(10);
  assert.deepEqual(r.execs, ['restart'], 'restarted at 10:00 with the turn still running');
  assert.ok(r.lines.includes('restarting it anyway after 10 minutes of holding: 1 structured turn running'), r.lines.join('\n'));
  // Mutations: `now - since < holdMs` as `<=` - 10:00 still waits; drop the cap - it waits for ever.
});

test('start and the token\'s status are never held', async() => {
  // Nothing listening: start, with three structured turns said to be running.
  const down = rig({ busy: () => 3, answer: { status: 0 } });

  await down.readAt(0);
  assert.deepEqual(down.execs, ['start']);
  assert.equal(down.busyAsked(), 0, 'not even asked');

  // A 401 to a process without the lease: `status`, for the token.
  const token = [];
  const other = agentsApiSupervisor({
    url:    'http://agents-api.fake',
    fetch:  async() => new Response('{}', { status: 401, headers: { 'x-state-api': String(AGENTS_API_VERSION) } }),
    holder: () => false,
    busy:   () => 3,
    exec:   async(verb) => (token.push(verb), { out: 'token 0123456789abcdef' }),
  });

  await other.call('/healthz').catch(() => {});
  assert.deepEqual(token, ['status']);
  // Mutation: hold every decision (`verb === 'restart'` dropped) - neither execs.
});

test('a held restart is looked at again after the base wait, and leaves the backoff to the exec', async() => {
  const r = rig({ records: [working('stream-json')] });

  await r.readAt(0);
  assert.equal(r.client.report().retryAt, new Date(T0 + AGENTS_API_BACKOFF_MS).toISOString());
  await r.readAt(29 / 60);
  assert.equal(r.busyAsked(), 1, 'not inside the wait');
  await r.readAt(0.5);
  assert.equal(r.busyAsked(), 2, 'at its end');

  // An agents-api older than this dev-api's version: restarts by `call`'s decision, doubling the backoff for each
  // exec. Three holds are no execs, so the restart that follows backs off by the base alone.
  const old = rig({ records: [working('acp')], answer: { version: AGENTS_API_VERSION - 1, seed: '..a' } });

  for (const at of [0, 0.5, 1]) {
    await old.readAt(at);
  }
  assert.deepEqual(old.execs, []);
  old.pod.records = [];
  await old.readAt(1.5);
  assert.deepEqual(old.execs, ['restart']);
  assert.equal(old.client.report().retryAt, new Date(T0 + 1.5 * MIN + AGENTS_API_BACKOFF_MS).toISOString());
  // Mutations: drop the hold's retryAt (asked again at 0:29); set the backoff before the hold, as before (the exec backs
  // off by 240s).
});

test('the hold is of one process: a start, or a process replaced meanwhile, ends it, and the next hold starts its own ten minutes', async() => {
  // Its pod restarted: nothing answers, so it is started, and the hold is over.
  const r = rig({ records: [working('stream-json')] });

  await r.readAt(0);
  r.pod.answer = { ...r.pod.answer, status: 0 };
  await r.readAt(1);
  assert.deepEqual(r.execs, ['start']);
  assert.equal(r.client.report().restartHeld, null);
  assert.ok(r.lines.includes('it stopped answering while its restart was held, so it is started and the hold is over'));
  // A new pod may number its process as the old one did: the start alone ends the hold.
  r.pod.answer = { ...r.pod.answer, status: 200, pid: 41 };
  await r.readAt(11);
  assert.deepEqual(r.execs, ['start'], 'a new hold, not a restart on the old one\'s clock');
  assert.equal(r.client.report().restartHeld.since, new Date(T0 + 11 * MIN).toISOString());

  // Replaced by somebody else (by hand, or by the lease's next holder): a new pid answers, and the hold is over.
  const s = rig({ records: [working('acp')] });

  await s.readAt(0);
  s.pod.answer = { ...s.pod.answer, seed: '..b', pid: 42 };
  await s.readAt(0.2);
  assert.equal(s.client.report().restartHeld, null);
  assert.ok(s.lines.includes('it was replaced meanwhile (pid 42), so the held restart is not needed'));
  s.pod.answer = { ...s.pod.answer, seed: 'stale ..b ..c' };
  await s.readAt(11);
  assert.deepEqual(s.execs, [], 'held on its own clock');

  // A hold begun before any pid was known takes the first one heard, and keeps its clock while that one answers.
  const u = rig({ records: [working('acp')], answer: { pid: 0 } });

  await u.readAt(0);
  u.pod.answer = { ...u.pod.answer, pid: 41 };
  await u.readAt(5);
  await u.readAt(10);
  assert.deepEqual(u.execs, ['restart'], 'at ten minutes from the first hold');
  // Mutations: keep the hold through a start (11:00 restarts on the first hold's clock); no pid check (the same); no
  // adopting the first pid (the hold is dropped at 5:00 and 10:00 waits again).
});

test('server.mjs holds each pod\'s restart on that pod\'s listing, and says so in GET /system/health', () => {
  const now = Date.now();
  const list = (records) => agentsListingApply(agentsListingEmpty(), {
    ok: true, rev: 3, at: new Date(now).toISOString(), conversations: records.map((r, i) => ({ rev: 1, ...r, id: `agent-${ i + 1 }` })), full: true,
  }).held;
  const pods = new Map([
    ['local---u-fakec', { namespace: 'dev-u-fakec', held: list([working('acp'), { ...working('stream-json'), state: 'input' }]), readAt: now }],
    ['local---u-faked', { namespace: 'dev-u-faked', held: list([working('acp')]), readAt: now - 3 * AGENTS_LISTING_FLOOR_MS }],
  ]);
  const busyOf = (adopted, readAt) => built({
    agentsHeld: adopted, agentsHeldReadAt: readAt, agentsHeldPods: pods, AGENTS_LISTING_FLOOR_MS, agentsApiStructuredBusy,
  }, `${ slice('agentsListHeard') }\n${ slice('agentsApiBusyOf') }`, ['agentsApiBusyOf']).agentsApiBusyOf;

  assert.equal(busyOf(list([working('stream-json'), working()]), now)(''), 1, 'the adopted pod\'s');
  assert.equal(busyOf(list([]), now)(''), 0);
  assert.equal(busyOf(agentsListingEmpty(), now)(''), null, 'never had');
  assert.equal(busyOf(list([]), now - 3 * AGENTS_LISTING_FLOOR_MS)(''), null, 'not had for three floors');
  assert.equal(busyOf(list([]), now - 3 * AGENTS_LISTING_FLOOR_MS + 1_000)(''), 0, 'just inside');
  assert.equal(busyOf(list([]), now)('local---u-fakec'), 2, 'a person\'s own pod\'s');
  assert.equal(busyOf(list([]), now)('local---u-faked'), null, 'theirs not had for three floors');
  assert.equal(busyOf(list([]), now)('local---u-nobody'), null);
  // Each supervisor is given its own pod's, and the adopted pod's list says when it was last had.
  assert.match(server, /log: {4}\(line\) => console\.log\(`\[dev-api\] agents-api: \$\{ line \}`\),\n {2}busy: {3}\(\) => agentsApiBusyOf\(''\),/);
  assert.match(server, /running: \(\) => personPodRunningNow\(namespace\),\n {4}busy: {4}\(\) => agentsApiBusyOf\(person\),/);
  assert.match(slice('listingWork'), /agentsHeld = agentsListingApply\(agentsHeld, \{ \.\.\.answer, full: true \}\)\.held;\n {4}agentsHeldReadAt = Date\.now\(\);/);

  // GET /system/health: the earliest hold of any pod's, and how many pods hold one.
  const report = (restartHeld) => ({ report: () => ({ restartHeld }) });
  const heldOf = (adopted, own) => built({
    agentsApiClient: report(adopted), agentsApiOwn: { each: () => own.map((h) => ({ client: report(h) })) },
  }, slice('agentsApiRestartHeld'), ['agentsApiRestartHeld']).agentsApiRestartHeld();
  const early = { since: '2026-12-16T22:00:00.000Z', busy: 2, until: '2026-12-16T22:10:00.000Z' };
  const late = { since: '2026-12-16T22:05:00.000Z', busy: null, until: '2026-12-16T22:15:00.000Z' };

  assert.equal(heldOf(null, [null]), null);
  assert.deepEqual(heldOf(late, [null, early]), { ...early, pods: 2 });
  assert.deepEqual(heldOf(null, [late]), { ...late, pods: 1 });
  assert.match(slice('readSystemHealth'), /\n {2}return \{ \.\.\.health, agentsApi: \{ restartHeld: agentsApiRestartHeld\(\) \} \};\n\}/);
  assert.match(openapi, /`agentsApi\.restartHeld`: `\{ since, busy, until, pods \}`/);
  // Mutations: drop the freshness test or the rev test (the null cases count 0); drop either supervisor's `busy`, or
  // the read time; sort the holds the other way; drop `agentsApi` from the health answer.
});

// ── Plan 8.2: every restart waits on the one hold ───────────────────────────────────────────

const UNTIL = 'until 22:10 UTC at the latest';
/** What a call or a write threw, or a failure when it answered. */
const thrown = (p) => p.then((v) => assert.fail(`answered ${ JSON.stringify(v) }`), (e) => e);

test('a call that asks for a restart meets the same hold: an older version, or a route this one lacks, is a 503 that says why and when to ask again', async() => {
  for (const [why, answer] of [['an older version', { version: AGENTS_API_VERSION - 1 }], ['a route it lacks', { status: 404 }]]) {
    const r = rig({ records: [working('stream-json'), { ...working('acp'), state: 'input' }], answer: { seed: '..a', ...answer } });

    r.t.now = T0;
    const first = await thrown(r.client.call('/conversations/pane?id=agent-1'));

    assert.deepEqual(r.execs, [], `${ why }: held, not restarted`);
    assert.deepEqual({
      status: first.status, notYet: first.notYet, busy: first.busy, until: first.until, retryAfter: first.retryAfter, message: first.message,
    }, {
      status: 503, notYet: 'held', busy: 2, until: UNTIL_ISO, retryAfter: 30, message: `Workbench is updating. It waits for 2 replies to finish first, ${ UNTIL }.`,
    }, why);
    assert.deepEqual(r.client.report().restartHeld, { since: new Date(T0).toISOString(), busy: 2, until: UNTIL_ISO }, why);
    // Inside the wait: the same hold, with what is left of it to wait.
    r.t.now = T0 + 20_500;
    const again = await thrown(r.client.call('/conversations/pane?id=agent-1'));

    // `until` is the hold's, from when it began, not from each call.
    assert.deepEqual([again.notYet, again.retryAfter, again.until], ['held', 10, UNTIL_ISO], why);
    // At its next look: still held, and neither the restart nor the hold said again.
    r.t.now = T0 + 31_000;
    assert.equal((await thrown(r.client.call('/conversations/pane?id=agent-1'))).notYet, 'held', why);
    assert.deepEqual(r.execs, [], why);
    assert.equal(r.lines.filter((l) => /running state-api\.sh restart/.test(l)).length, 1, `${ why }: the restart said once, before the hold`);
    assert.equal(r.lines.filter((l) => /holding the agents-api restart/.test(l)).length, 1, why);
  }

  // A listing that cannot be read is said as such: `busy` null, not 0, and UP-0's form for it.
  const unread = rig({ busy: () => null, answer: { seed: '..a', status: 404 } });

  unread.t.now = T0;
  const blind = await thrown(unread.client.call('/x'));

  assert.deepEqual([blind.busy, blind.until, blind.message], [null, UNTIL_ISO, `Workbench is updating. It waits for any running replies to finish first, ${ UNTIL }.`]);

  // A write that certainly did not run (a route it lacks) meets it too. One an older process answered may have run:
  // that stays the error it was, which nobody asks again.
  const unsent = rig({ records: [working('stream-json')], answer: { seed: '..a', status: 404 } });

  unsent.t.now = T0;
  const typed = await thrown(unsent.client.write('/conversations/type', { id: 'agent-1', text: 'FAKE hi' }));

  assert.deepEqual([typed.status, typed.notYet, typed.busy, typed.retryAfter, typed.message], [503, 'held', 1, 30, `Workbench is updating. It waits for 1 reply to finish first, ${ UNTIL }.`]);
  assert.deepEqual(unsent.execs, []);
  const older = rig({ records: [working('stream-json')], answer: { seed: '..a', version: AGENTS_API_VERSION - 1 } });

  older.t.now = T0;
  await thrown(older.client.call('/x'));
  const made = await thrown(older.client.write('/conversations/new', { workspace: 'ws-one' }));

  assert.equal(made.notYet, '', 'may have been made: not to be asked again');
  assert.doesNotMatch(made.message, /waiting for/);
  // Mutations: the call's restart skips restartWaits for either trigger (`verb === 'restart' && lacking`, or
  // `&& !lacking`: that one execs); drop the held error from call or write (the error it was, with no retryAfter); a
  // write that may have run meets it too (drop agentsApiUnsent: `made` is held); retryAfter rounded down (9 at 20.5s);
  // the restart's line said on every call that meets the hold. CC-5's: `until` from now rather than the hold's start;
  // drop `busy`; always `replies`; local time; an unread listing as 0.
});

test('with nothing structured running, a call\'s restart goes at once, as it always did', async() => {
  for (const answer of [{ version: AGENTS_API_VERSION - 1 }, { status: 404 }]) {
    const r = rig({
      records: [working(), { ...working('acp'), state: 'idle' }],
      answer:  { seed: '..a', ...answer },
      onExec:  (verb, pod) => {
        pod.answer = {
          ...pod.answer, status: 200, version: AGENTS_API_VERSION, pid: 50,
        };
      },
    });

    r.t.now = T0;
    assert.deepEqual(await r.client.call('/healthz'), { version: AGENTS_API_VERSION, ok: true, service: { pid: 50 } }, JSON.stringify(answer));
    assert.deepEqual(r.execs, ['restart']);
    assert.equal(r.client.report().restartHeld, null);
    assert.ok(!r.lines.some((l) => /holding/.test(l)));
    assert.equal(r.lines.filter((l) => /running state-api\.sh restart/.test(l)).length, 1, 'said, as it always was');
  }
  // Mutations: hold whenever a restart is asked for (drop `busy === 0`'s early answer): neither execs; meet a hold
  // when none is held (the restart goes unsaid).
});

test('a patient caller waits a held restart out to the hold\'s next look, and gives up at its own budget with the hold\'s words', async() => {
  const r = rig({ records: [working('stream-json')], answer: { seed: '..a', status: 404 } });
  const type = () => r.client.write('/conversations/type', { id: 'agent-1', text: 'FAKE hi' });

  r.t.now = T0;
  await assert.rejects(r.client.patiently('/conversations/type', type, { boundMs: 60_000 }), (e) => e.notYet === 'held'
    && e.message === `Workbench is updating. It waits for 1 reply to finish first, ${ UNTIL }.`);
  assert.deepEqual(r.sleeps, [31_000, 29_000], 'to the hold\'s next look, then what was left of its budget');
  assert.equal(r.client.held.holdSleepers.size, 0, 'each sleep on the hold, ended by itself, leaves nobody to wake');
  assert.deepEqual(r.execs, []);
  assert.ok(r.lines.includes('holds its restart for structured turns; waiting to ask /conversations/type'), r.lines.join('\n'));
  assert.ok(r.lines.includes('still holding its restart before /conversations/type; giving up after 60s of waiting'), r.lines.join('\n'));

  // The turn ends while it waits: the restart goes at the next look, and the write is made on the new process.
  const s = rig({
    records: [working('acp')],
    answer:  { seed: '..a', status: 404 },
    onSleep: (n, pod) => {
      pod.records = [];
    },
    onExec: (verb, pod) => {
      pod.answer = { ...pod.answer, status: 200, pid: 50 };
    },
  });

  s.t.now = T0;
  assert.deepEqual(await s.client.patiently('/conversations/type', () => s.client.write('/conversations/type', { id: 'agent-1', text: 'FAKE hi' })), {
    version: AGENTS_API_VERSION, ok: true, service: { pid: 50 },
  });
  assert.deepEqual(s.execs, ['restart']);
  assert.deepEqual(s.sleeps, [31_000]);
  assert.ok(s.lines.includes('the structured turns ended after 31s of holding; restarting it'), s.lines.join('\n'));
  // Mutations: give up on `held` at once (no sleeps); wait it out in the 5s steps of a refused connection.
});

test('dev-api\'s routes answer a held restart with Retry-After, and every other failure as they did', () => {
  const { sendFailure } = built({}, [slice('send'), slice('sendFailure')].join('\n'), ['sendFailure']);
  const answered = (e) => {
    const res = {
      headers:   {},
      setHeader: (k, v) => {
        res.headers[k.toLowerCase()] = v;
      },
      writeHead: (status, headers) => {
        res.status = status;
        for (const [k, v] of Object.entries(headers)) {
          res.headers[k.toLowerCase()] = v;
        }
      },
      end: (text) => {
        res.body = JSON.parse(text);
      },
    };

    sendFailure(res, e);

    return res;
  };
  const words = `Workbench is updating. It waits for 1 reply to finish first, ${ UNTIL }.`;
  const held = answered(Object.assign(new Error(words), {
    status: 503, notYet: 'held', busy: 1, until: UNTIL_ISO, retryAfter: 30,
  }));

  assert.equal(held.status, 503);
  assert.equal(held.headers['retry-after'], '30');
  assert.deepEqual(held.body, {
    error: words, notYet: 'held', busy: 1, until: UNTIL_ISO, retryAfter: 30,
  });
  // A listing that could not be read stays null in the answer, which a page says as "any running replies".
  assert.equal(answered(Object.assign(new Error(words), {
    status: 503, notYet: 'held', busy: null, until: UNTIL_ISO, retryAfter: 30,
  })).body.busy, null);

  const refused = answered(Object.assign(new Error('agents-api: it did not answer (ECONNREFUSED)'), { status: 503, notYet: 'refused' }));

  assert.equal(refused.headers['retry-after'], undefined);
  assert.deepEqual(refused.body, { error: 'agents-api: it did not answer (ECONNREFUSED)' });
  assert.deepEqual(answered(Object.assign(new Error('FAKE taken'), { status: 409, finish: 'FAKE finish', reason: 'FAKE reason' })).body, {
    error: 'FAKE taken', finish: 'FAKE finish', reason: 'FAKE reason',
  });
  assert.equal(answered(new Error('FAKE broke')).status, 500);
  // Every route's failure goes this way.
  assert.match(server, /\} catch \(e\) \{\n {4}return sendFailure\(res, e\);\n {2}\}\n\}\n/);
  // Mutations: drop the header; drop `notYet` and `retryAfter` from the body; the route catch sends as before.
});

test('a message for an open conversation that meets a held restart is queued, as one agents-api cannot type yet is', async() => {
  const done = [];
  const { wsConversation } = built({
    conversationsIn:   async() => [{ id: 'p-ws-1', title: 'Review #9' }],
    paneAlive:         async() => true,
    conversationRowFor: async() => ({ state: 'working' }),
    capacity:          openCapacity,
    partsPerson:       () => null,
    stageContext:      async() => {},
    queueFirstMessage: async(id, text) => {
      done.push(`queue ${ id } ${ text }`);

      return text;
    },
    typeIntoPane: async(id, text) => {
      done.push(`type ${ id } ${ text }`);
      throw Object.assign(new Error('FAKE held'), { status: 503, notYet: 'held', retryAfter: 30 });
    },
    newConversation:   async() => assert.fail('nothing new is made'),
    launchOfAsk:       async() => assert.fail('nothing new is made'),
    failure:           (status, message) => Object.assign(new Error(message), { status }),
    isDiscussion:      () => false,
    pickConversation:  (own) => own[0],
    locationSlug:      (s) => s,
    CONV_ID_PATTERN,
    PANE_SEND_FAILURE: {},
  }, [server.split('\n').find((l) => l.startsWith('const CONVERSATION_ID =')), slice('wsConversation')].join('\n'), ['wsConversation']);

  assert.deepEqual(await wsConversation('ws', {
    find: 'any', open: 'send', prompt: 'FAKE new commits', title: 'Review #9',
  }), {
    id: 'p-ws-1', title: 'Review #9', reused: true, delivery: 'queued', queued: 'FAKE new commits', runs: true,
  }, 'queued, which the setup types in once the restart has gone (WS_STEPS.delivered, patient)');
  assert.deepEqual(done, ['type p-ws-1 FAKE new commits', 'queue p-ws-1 FAKE new commits']);
  // Mutation: only `lacking` is queued (the request fails).
});

// ── CC-5: the hold's facts, on the 503 and on a setup that waits on it ─────────────────────────

test('UP-0 says the replies by their count, or any when they cannot be counted, and the time in UTC whatever the zone', () => {
  const until = agentsApiHeldUntil(T0);
  const zone = process.env.TZ;

  assert.equal(until, UNTIL_ISO, 'the hold\'s start and ten minutes');
  assert.equal(agentsApiHeldUntil(T0, 60_000), '2026-12-16T22:01:00.000Z');
  try {
    // A zone hours from UTC and one half an hour off it: a local clock time would say 17:10 or 03:40.
    for (const tz of ['America/New_York', 'Asia/Kolkata', 'UTC']) {
      process.env.TZ = tz;
      assert.equal(agentsApiHeldWords(0, until), 'Workbench is updating. It waits for 0 replies to finish first, until 22:10 UTC at the latest.', tz);
      assert.equal(agentsApiHeldWords(1, until), 'Workbench is updating. It waits for 1 reply to finish first, until 22:10 UTC at the latest.', tz);
      assert.equal(agentsApiHeldWords(2, until), 'Workbench is updating. It waits for 2 replies to finish first, until 22:10 UTC at the latest.', tz);
      assert.equal(agentsApiHeldWords(null, until), 'Workbench is updating. It waits for any running replies to finish first, until 22:10 UTC at the latest.', tz);
    }
  } finally {
    if (zone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = zone;
    }
  }
  // Mutations: always `replies`; `!busy` for the null form (0 becomes any); the time in the process's zone.
});

/**
 * server.mjs's setup runner (wsSetupRun) and its conversation step over the supervisor of `r`, as they ship: the step
 * starts its pane through wsStartPane and paneWrite, patient, and the supervisor holds the restart it needs. Each save
 * of the record is in `saves`, as `{ step, state, note, held }`.
 */
function setupRig(r, record) {
  const saves = [];
  const kicked = [];
  const wsSetup = { records: new Map([[record.name, record]]), running: new Set() };
  const stubs = {
    wsSetup,
    setupDue,
    setupWoken,
    auto:         { holder: true },
    wsSetupLoad:  () => {},
    wsSetupTick:  async() => kicked.push('tick'),
    // The supervisor's clock, for the setup's retry times too.
    Date:         class extends Date {
      constructor(...a) {
        super(...(a.length ? a : [r.t.now]));
      }

      static now() {
        return r.t.now;
      }
    },
    setupNoted,
    setupOnHold,
    setupAdvance,
    setupFailed,
    setupToStart,
    setupToConfirm,
    wsSetupSave: (rec) => saves.push({
      step: rec.step, state: rec.state, note: rec.note, ...(rec.held ? { held: { ...rec.held } } : {}),
    }),
    workspaceMoved:    () => {},
    NeedsDashboard:    class NeedsDashboard extends Error {},
    console:           { log: () => {}, error: () => {} },
    agentsApiHere:     () => r.client,
    agentsApiWrite:    (route, payload, opts) => r.client.write(route, payload, opts),
    conversationProject,
    DELIVERY_WAIT_MS:  0,
    firstMessageState: async() => 'taken',
    typeIntoPane:      async() => 'SENT',
    unqueueMessage:    async() => {},
    capacity:          openCapacity,
  };
  const line = (head) => server.split('\n').find((l) => l.startsWith(head));
  const steps = server.slice(server.indexOf('const WS_STEPS = {'), server.indexOf('\n};\n', server.indexOf('const WS_STEPS = {')) + 4);
  const code = [
    line('const CONVERSATION_ID ='), line('const PANE_START_WAIT_MS ='), line('const ADAPTERS_STRUCTURED ='), 'const PANE_SEND_FAILURE = {};',
    ...['paneWrite', 'wsStartPane', 'paneStartAdapter', 'wsSetupPane', 'wsFirstMissed', 'saidError', 'wsSetupRun', 'wsSetupWakeAgents'].map(slice), steps,
  ].join('\n');
  const { wsSetupRun, wsSetupWakeAgents } = built({ ...stubs, CONV_ID_PATTERN }, code, ['wsSetupRun', 'wsSetupWakeAgents']);

  r.hooks.askable = wsSetupWakeAgents;

  return {
    saves, kicked, wsSetup, run: () => wsSetupRun(record.name),
  };
}

function setupOnConversation() {
  const record = newSetup(setupRequest({ name: 'ws-one', repo: 'rancher/dashboard' }), { name: 'ws-one', created: false });

  addConversation(record, { id: 'p-ws-one-1', title: 'Review #1', delivery: 'queued' }, { prompt: 'FAKE review it' });
  Object.assign(record, { step: 'conversation', state: 'working' });

  return record;
}

const ONE_REPLY = `Workbench is updating. It waits for 1 reply to finish first, ${ UNTIL }.`;

test('a setup step that meets the hold keeps its facts on the record while it waits, and loses them when the hold ends', async() => {
  const r = rig({
    records: [working('stream-json')],
    answer:  { seed: '..a', status: 404 },
    // The turn ends at the hold's second look.
    onSleep: (n, pod) => {
      if (n === 2) {
        pod.records = [];
      }
    },
    onExec: (verb, pod) => {
      pod.answer = { ...pod.answer, status: 200, pid: 50 };
    },
  });
  const record = setupOnConversation();
  const s = setupRig(r, record);

  r.t.now = T0;
  await s.run();
  assert.deepEqual(r.execs, ['restart'], 'restarted once the turn had ended');
  assert.deepEqual(s.saves.slice(0, 4), [
    { step: 'conversation', state: 'working', note: 'starting Review #1' },
    { step: 'conversation', state: 'working', note: ONE_REPLY, held: { busy: 1, until: UNTIL_ISO } },
    { step: 'conversation', state: 'working', note: STEP_NOTES.conversation },
    { step: 'delivered', state: 'working', note: STEP_NOTES.delivered },
  ], 'held while it waited, said once though it looked twice, and gone as soon as the hold was');
  assert.equal(record.state, 'done');
  assert.equal(record.held, undefined);
  assert.equal(setupSummary(record).held, undefined);
  // Mutations: patiently tells nobody (no `held` saved); never tells it the hold is over (the third save is the
  // advance's); setupOnHold saves an unchanged hold again; `held` keeps the error's words or misses `busy`.
});

test('a setup that gives up on the hold waits with its facts, and loses them on a retry or on a failure of another kind', async() => {
  const r = rig({ records: [working('stream-json'), working('acp')], answer: { seed: '..a', status: 404 } });
  const record = setupOnConversation();
  const s = setupRig(r, record);

  r.t.now = T0;
  await s.run();
  assert.deepEqual(r.execs, [], 'the hold never ended within the setup\'s two minutes');
  assert.deepEqual([record.state, record.attempts, record.retryAt], ['working', 0, r.t.now + SETUP_RETRY_MS[0]], 'waited for, not an attempt (finding 6 of 10012), and tried again soon');
  assert.equal(record.error, `Workbench is updating. It waits for 2 replies to finish first, ${ UNTIL }.`);
  assert.deepEqual(record.held, { busy: 2, until: UNTIL_ISO });
  assert.deepEqual(setupSummary(record).held, { busy: 2, until: UNTIL_ISO }, 'what the page reads');
  assert.equal(record.conversations[0].startedAt, null, 'started on the next try');

  // Tried again (Retry, or its time came): not waiting on anything yet.
  setupResumed(record);
  assert.equal(record.held, undefined);
  // Failing for another reason is not waiting on the hold.
  setupFailed(record, Object.assign(new Error('FAKE held'), {
    notYet: 'held', busy: null, until: UNTIL_ISO,
  }));
  assert.deepEqual(record.held, { busy: null, until: UNTIL_ISO }, 'null kept as null');
  setupFailed(record, new Error('FAKE its pod is gone'));
  assert.equal(record.held, undefined);
  assert.equal(setupSummary(record).held, undefined, 'and the page is not told of one');
  // Going on to the next step is not waiting either.
  setupOnHold(record, { busy: 1, until: UNTIL_ISO, note: ONE_REPLY });
  assert.deepEqual(record.held, { busy: 1, until: UNTIL_ISO });
  setupAdvance(record, record.step);
  assert.equal(record.held, undefined);
  // The spec says both: the 503's facts, and the record's.
  assert.match(openapi, /`\{ error, notYet: "held", busy, until, retryAfter \}`: `busy` the replies it waits for \(null when they cannot be listed\), `until` the latest it waits \(ISO, UTC\)/);
  assert.match(openapi, /has `held: \{ busy, until \}`, the same facts/);
  // Mutations: setupFailed keeps `held` for another failure, or sets none for the hold's; setupResumed or setupAdvance
  // keeps it; setupSummary drops it; `busy` null read as 0.
});

test('finding 6 of 10012: a setup that gave up on the hold goes on when the hold ends, not at its retry time', async() => {
  const r = rig({
    records: [working('acp')],
    answer:  { seed: '..a', status: 404 },
    onExec:  (verb, pod) => {
      pod.answer = { ...pod.answer, status: 200, pid: 50 };
    },
  });
  const record = setupOnConversation();
  const s = setupRig(r, record);

  r.t.now = T0;
  await s.run();
  const gaveUp = r.t.now;

  assert.deepEqual([record.state, record.attempts, record.held?.busy, r.execs], ['working', 0, 1, []], 'gave up on the hold, waiting');
  assert.equal(record.retryAt, gaveUp + SETUP_RETRY_MS[0]);
  // The turn ends; the hold's own look restarts agents-api with nothing asking, and the setup is told.
  r.pod.records = [];
  await r.passTo((gaveUp - T0) / MIN + 0.1);
  assert.deepEqual(r.execs, ['restart']);
  assert.ok(r.t.now < gaveUp + SETUP_RETRY_MS[0], 'before its retry time');
  assert.deepEqual([record.retryAt, record.held, record.note, s.kicked], [0, undefined, STEP_NOTES.conversation, ['tick']], 'woken: due now, and not held');
  assert.ok(setupDue(record, r.t.now));
  await s.run();
  assert.equal(record.state, 'done');

  // Told again with nothing waiting: nothing changes. One running is woken by the supervisor itself, not here.
  const kicks = s.kicked.length;

  r.hooks.askable();
  assert.equal(s.kicked.length, kicks);
  const waiting = setupOnConversation();
  const w = setupRig(r, waiting);

  setupFailed(waiting, Object.assign(new Error('FAKE held'), { notYet: 'held', busy: 1, until: UNTIL_ISO }), r.t.now);
  w.wsSetup.running.add(waiting.name);
  r.hooks.askable();
  assert.deepEqual([waiting.retryAt > 0, w.kicked], [true, []], 'running: left to patiently');
  w.wsSetup.running.clear();
  r.hooks.askable();
  assert.deepEqual([waiting.retryAt, w.kicked], [0, ['tick']]);
  // Mutations: onAskable never called on holdOver; setupWoken keeps `held` or the retry time; the wake skips none
  // running; a wait counted as an attempt.
});

test('finding 6 of 10012: the supervisor tells its waiters when it answers again after failing, and their failure is not the caller\'s', async() => {
  const r = rig({ answer: { status: 0 } });

  r.hooks.askable = () => {
    throw new Error('FAKE waiter');
  };
  await r.readAt(0);
  assert.equal(r.hooks.told, 1, 'the start it ran');
  r.pod.answer = { ...r.pod.answer, status: 200, seed: '..a' };
  const told = r.hooks.told;
  const body = await r.client.call('/healthz');

  assert.equal(body.ok, true, 'answered all the same');
  assert.equal(r.hooks.told, told + 1, 'answering again');
  await r.client.call('/healthz');
  assert.equal(r.hooks.told, told + 1, 'and not for every answer');
  assert.ok(r.lines.some((l) => /telling its waiters failed: FAKE waiter/.test(l)));
  // Mutations: fine() tells nobody; tells them on every answer; onAskable's failure thrown to the caller.
});

test('finding 6 of 10012: agents-api waits are not attempts, and fifteen minutes of them fail the setup', async() => {
  // A rollout whose seed never lands: every replacement lacks the route the start asks for.
  const r = rig({ answer: { seed: '..a', status: 404 } });
  const record = setupOnConversation();
  const s = setupRig(r, record);
  const tries = [];

  r.t.now = T0;
  for (let i = 0; i < 40 && record.state === 'working'; i++) {
    r.t.now = Math.max(r.t.now, record.retryAt);
    await s.run();
    tries.push({ at: r.t.now, attempts: record.attempts, state: record.state });
  }
  const first = tries[0].at;
  const last = tries.at(-1);

  assert.ok(tries.length > 4, `tried ${ tries.length } times`);
  assert.ok(tries.slice(0, -1).every((t) => t.attempts === 0 && t.state === 'working'), JSON.stringify(tries));
  assert.equal(last.state, 'failed');
  assert.ok(last.at - first >= SETUP_PENDING_MS && tries.at(-2).at - first < SETUP_PENDING_MS, 'failed at the first give-up past fifteen minutes of waiting');
  assert.ok(r.execs.length > 1, 'replaced again and again');
  // A failure of another kind between is not the same wait: the fifteen minutes start again from the next.
  const again = setupOnConversation();

  setupFailed(again, Object.assign(new Error('FAKE lacking'), { notYet: 'lacking' }), T0);
  setupFailed(again, new Error('FAKE its pod is gone'), T0 + 14 * MIN);
  setupFailed(again, Object.assign(new Error('FAKE lacking'), { notYet: 'lacking' }), T0 + 16 * MIN);
  assert.deepEqual([again.state, again.attempts, again.agentsWait], ['working', 1, T0 + 16 * MIN]);
  // A refused connection (a replacement binding its port) is waited for too; a pod stopped is not.
  setupFailed(again, Object.assign(new Error('FAKE refused'), { notYet: 'refused' }), T0 + 17 * MIN);
  assert.equal(again.attempts, 1);
  setupFailed(again, Object.assign(new Error('FAKE stopped'), { notYet: 'stopped' }), T0 + 18 * MIN);
  assert.deepEqual([again.attempts, again.agentsWait], [2, undefined]);
  // The step going on, a Retry, or a failed setup given a conversation: the next wait has fifteen minutes of its own.
  const lacking = () => Object.assign(new Error('FAKE lacking'), { notYet: 'lacking' });

  for (const [what, between] of [
    ['advance', (rec) => setupAdvance(rec, rec.step, T0 + 14 * MIN)],
    ['Retry', (rec) => setupResumed(rec, T0 + 14 * MIN)],
    ['a conversation', (rec) => {
      Object.assign(rec, { state: 'failed' });
      addConversation(rec, { id: 'p-ws-one-2', title: 'Review #2', delivery: 'queued' }, { prompt: 'FAKE' }, T0 + 14 * MIN);
    }],
  ]) {
    const rec = setupOnConversation();

    setupFailed(rec, lacking(), T0);
    between(rec);
    setupFailed(rec, lacking(), T0 + 16 * MIN);
    assert.deepEqual([rec.state, rec.agentsWait], ['working', T0 + 16 * MIN], what);
  }
  // Woken once is woken: told again, nothing changes.
  const woken = setupOnConversation();

  setupFailed(woken, lacking(), T0);
  assert.equal(setupWoken(woken, T0 + 1), true);
  const rev = woken.rev;

  assert.equal(setupWoken(woken, T0 + 2), false);
  assert.equal(woken.rev, rev);
  // Mutations: waits counted; the limit from each failure, not the first; `stopped` waited for; the limit not final;
  // the wait kept over an advance, a Retry or a new conversation; a woken one woken again.
});

test('setupOnHold says whether it changed anything, and gives the step its own note back when the hold ends', () => {
  const record = setupOnConversation();
  const rev = record.rev;

  assert.equal(setupOnHold(record, null), false, 'nothing held, nothing to clear');
  assert.equal(record.rev, rev);
  assert.equal(setupOnHold(record, { busy: 1, until: UNTIL_ISO, note: ONE_REPLY }), true);
  assert.equal(record.note, ONE_REPLY);
  assert.equal(record.rev, rev + 1, 'a change a page is told of');
  assert.equal(setupOnHold(record, { busy: 1, until: UNTIL_ISO, note: ONE_REPLY }), false, 'the same hold is not a change');
  assert.equal(setupOnHold(record, { busy: 0, until: UNTIL_ISO, note: ONE_REPLY }), true, 'a reply finished');
  assert.deepEqual(record.held, { busy: 0, until: UNTIL_ISO });
  assert.equal(setupOnHold(record, { busy: 'two', until: UNTIL_ISO, note: ONE_REPLY }), true);
  assert.equal(record.held.busy, null, 'not a count is not one');
  assert.equal(setupOnHold(record, null), true);
  assert.equal(record.held, undefined);
  assert.equal(record.note, STEP_NOTES.conversation);
  // Mutations: answer true for an unchanged hold (a save each look); keep UP-0 as the note after the hold.
});
