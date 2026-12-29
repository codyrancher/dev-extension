// checks.md, 0.3.10045: an install whose seed changed before the new dev-api pod had agents-api's token held the
// agents-api restart for ten minutes. The pod's first answer was a 401 that already said `stale`; heard() asked for the
// restart, and restartWaits() could not count the structured turns, since listing them needs the token, so it held. The
// token comes only from a `state-api.sh` exec, and the held restart was the one exec dev-api wanted: for ten minutes
// every listing was 401, the change stream was refused and POST /conversations answered 503, and then it restarted
// anyway, so the hold never kept a turn.
//
// Now a count that is null for want of the token alone learns it first with `status`, which changes nothing, and counts
// the turns from agents-api's own list: none running restarts at once, one running holds as a listed one does, and a
// token that cannot be had holds as before, at most ten minutes. Both orders of the race are here, over the real
// supervisor and server.mjs's own agentsApiBusyOf (sliced), on a fake clock, with a fake agents-api that checks the token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  agentsApiSupervisor, agentsApiStructuredBusy, AGENTS_API_VERSION, AGENTS_API_BACKOFF_MS, AGENTS_API_RESTART_HOLD_MS,
} from '../dev-api/agents-api.mjs';
import { AGENTS_LISTING_FLOOR_MS, agentsListingApply, agentsListingEmpty } from '../dev-api/agents-listing.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

const T0 = Date.parse('2026-12-23T16:07:20Z');
const SEC = 1000;
const MIN = 60 * SEC;
const TOKEN = '0123456789abcdef0123';
const OTHER = 'fedcba9876543210fedc';
const STALE = 'stale ..a ..b';
const turn = (state) => ({
  id: 'agent-1', rev: 1, state, adapter: 'acp',
});

/**
 * The adopted pod's listing as server.mjs keeps it (agentsHeld, agentsHeldReadAt) and its own agentsApiBusyOf, which is
 * what a restart counts: null until a list has been had, as on a dev-api pod just started.
 */
function listingOf() {
  // eslint-disable-next-line no-new-func
  return new Function('agentsApiStructuredBusy', 'AGENTS_LISTING_FLOOR_MS', 'agentsListingEmpty', 'agentsHeldPods', `
    let agentsHeld = agentsListingEmpty();
    let agentsHeldReadAt = 0;
    ${ slice('agentsListHeard') }
    ${ slice('agentsApiBusyOf') }
    return { busy: () => agentsApiBusyOf(''), keep: (held) => { agentsHeld = held; agentsHeldReadAt = Date.now(); }, held: () => agentsHeld };
  `)(agentsApiStructuredBusy, AGENTS_LISTING_FLOOR_MS, agentsListingEmpty, new Map());
}

/**
 * A new dev-api pod's supervisor (no token) over a fake agents-api that answers 401 without `pod.token`, with its seed
 * header on every answer, the 401 included. `exec` is state-api.sh: `status` and `start` say the token (`status` says
 * `pod.statusSays` instead when it is set, or throws `pod.statusFails`), and `restart` replaces the process with one
 * running the mounted seed. `list()` is the listing's read (listingWork): the list kept when it is had.
 */
function rig({
  seed = STALE, records = [], listOk = true, statusSays = null, statusFails = '',
} = {}) {
  const t = { now: T0 };
  const pod = {
    token: TOKEN, seed, pid: 41, records, listOk, statusSays, statusFails, rev: 1,
  };
  const execs = [];
  const lines = [];
  const writes = [];
  const timers = [];
  const listing = listingOf();
  let asked = 0;
  const headers = () => ({ 'x-state-api': String(AGENTS_API_VERSION), 'x-state-seed': pod.seed });
  const client = agentsApiSupervisor({
    url:   'http://agents-api.fake',
    fetch: async(url, init = {}) => {
      const route = new URL(url).pathname;

      asked++;

      if (init.headers?.['x-state-token'] !== pod.token) {
        return new Response(JSON.stringify({ version: AGENTS_API_VERSION, error: 'No.' }), { status: 401, headers: headers() });
      }
      if (init.method === 'POST') {
        writes.push([route, JSON.parse(init.body || '{}')]);

        return new Response(JSON.stringify({ version: AGENTS_API_VERSION, ok: true, id: 'agent-2' }), { status: 200, headers: headers() });
      }
      if (route === '/conversations/stream') {
        return new Response('', { status: 200, headers: headers() });
      }
      const body = route === '/conversations' ? pod.listOk ? {
        version: AGENTS_API_VERSION, ok: true, rev: pod.rev++, conversations: pod.records, service: { pid: pod.pid },
      } : {
        version: AGENTS_API_VERSION, ok: false, error: 'its listing failed', conversations: [],
      } : { version: AGENTS_API_VERSION, ok: true, service: { pid: pod.pid } };

      return new Response(JSON.stringify(body), { status: 200, headers: headers() });
    },
    holder: () => true,
    log:    (line) => lines.push(line),
    now:    () => t.now,
    busy:   listing.busy,
    timer:  (fn, ms) => timers.push({ fn, at: t.now + ms }),
    exec:   async(verb) => {
      execs.push([verb, t.now - T0]);
      if (verb === 'status') {
        if (pod.statusFails) {
          throw new Error(pod.statusFails);
        }

        return { out: pod.statusSays ?? `running ${ pod.pid }\ntoken ${ pod.token }`, pod: 'agent-x' };
      }
      if (verb === 'restart') {
        Object.assign(pod, { seed: '..b', pid: pod.pid + 1 });

        return { out: `state-api started (${ pod.pid }) on 8111\ntoken ${ pod.token }`, pod: 'agent-x' };
      }

      return { out: `state-api already running (${ pod.pid })\ntoken ${ pod.token }`, pod: 'agent-x' };
    },
    sleep: async(ms) => {
      t.now += ms;
    },
  });

  /** The listing's read at `ms` past T0, as listingWork makes it, and whatever it set going finished. */
  async function list(ms = t.now - T0) {
    t.now = T0 + ms;
    const answer = await client.call('/conversations').catch(() => null);

    if (answer?.ok) {
      listing.keep(agentsListingApply(listing.held(), { ...answer, full: true }).held);
    }
    await client.held.running;

    return answer;
  }

  /** The clock moved on to `ms` past T0 with nothing asking, each of the supervisor's timers run at its time. */
  async function passTo(ms) {
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > T0 + ms) {
        break;
      }
      const next = timers.shift();

      // A look set before the last read is run then, not back in time.
      t.now = Math.max(t.now, next.at);
      next.fn();
      for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      await client.held.running;
    }
    t.now = T0 + ms;
  }

  /** POST /conversations as dev-api's route makes it: what it answered, or the error it threw. */
  const create = () => client.write('/conversations', { workspace: 'ws-one' }).then((body) => body, (e) => e);

  return {
    client, pod, execs, lines, writes, list, passTo, create, listing, t, asked: () => asked,
  };
}

const said = (r, re) => r.lines.filter((line) => re.test(line));

test('seed first, nothing running: the token is learned with status and agents-api restarts at once, not ten minutes on', async() => {
  const r = rig();

  assert.equal(r.listing.busy(), null, 'a dev-api pod just started has no list to count');
  assert.equal(await r.client.follow('/conversations/stream', () => {}), 'it was refused: it does not know this token (401)');

  const answer = await r.list(0);

  assert.deepEqual(r.execs, [['status', 0], ['restart', 0]], 'status, then the restart, both at once');
  assert.equal(answer?.ok, true, 'the listing that met the stale 401 has its list');
  assert.equal(r.pod.seed, '..b', 'the mounted seed runs');
  assert.equal(r.client.report().restartHeld, null);
  assert.equal(r.client.report().hasToken, true);
  assert.deepEqual(said(r, /holding/), [], 'nothing held');
  assert.equal(said(r, /its turns cannot be counted without its token; running state-api\.sh status/).length, 1);
  // Each exec said as before: the status alone has no backoff of its own to say.
  assert.deepEqual(said(r, / in agent-x: /), ['status in agent-x: running 41.', 'restart in agent-x: state-api started (42) on 8111. Next exec no sooner than 30s from now.']);
  assert.equal(r.listing.busy(), 0, 'and the list counts');

  // A chat is made, and the change stream is taken, from the first moment after.
  const made = await r.create();

  assert.equal(made?.id, 'agent-2', made?.message);
  assert.deepEqual(r.writes, [['/conversations', { workspace: 'ws-one' }]]);
  assert.equal(await r.client.follow('/conversations/stream', () => {}), 'the service closed it');
});

test('seed first, a new chat is what meets the stale 401: it is made, not answered 503', async() => {
  const r = rig();
  const made = await r.create();

  assert.equal(made?.id, 'agent-2', `${ made?.status } ${ made?.message }`);
  assert.deepEqual(r.execs.map(([verb]) => verb), ['status', 'restart']);
  assert.deepEqual(r.writes.length, 1, 'once');
});

test('seed first, a structured turn running: the restart is held on the real count, and goes when the turn ends', async() => {
  const r = rig({ records: [turn('working')] });

  await r.list(0);
  assert.deepEqual(r.execs, [['status', 0]], 'the token, and no restart');
  assert.deepEqual(said(r, /holding the agents-api restart/), ['holding the agents-api restart: 1 structured turn running']);
  assert.equal(r.client.report().restartHeld?.busy, 1);
  assert.equal(r.listing.busy(), 1, 'the listing reads it, with the token, while the restart is held');

  // The held agents-api still serves: a chat is made meanwhile.
  assert.equal((await r.create())?.id, 'agent-2');

  // The turn ends at 3 minutes; the listing hears it, and the hold's own look restarts within its few seconds.
  r.pod.records = [turn('idle')];
  await r.list(3 * MIN);
  await r.passTo(3 * MIN + 5 * SEC);
  assert.deepEqual(r.execs.map(([verb]) => verb), ['status', 'restart']);
  assert.ok(r.execs[1][1] >= 3 * MIN && r.execs[1][1] <= 3 * MIN + 5 * SEC, `restarted at ${ r.execs[1][1] / SEC }s`);
  assert.equal(said(r, /the structured turns ended after \d+s of holding; restarting it/).length, 1);
  assert.equal(r.client.report().restartHeld, null);
});

test('pod first: the 401 starts nothing new and says the token, and the stale seed later restarts on the listed count, with no status', async() => {
  const r = rig({ seed: '..a' });

  assert.equal((await r.list(0))?.ok, true);
  assert.deepEqual(r.execs, [['start', 0]], 'the token from the 401\'s start');

  r.pod.seed = STALE;
  await r.list(AGENTS_API_BACKOFF_MS + SEC);
  assert.deepEqual(r.execs.map(([verb]) => verb), ['start', 'restart'], 'no status: the list counts');
  assert.deepEqual(said(r, /without its token/), []);

  // And with a turn running then, held on the listed count as before, still with no status.
  const busy = rig({ seed: '..a', records: [turn('working')] });

  await busy.list(0);
  busy.pod.seed = STALE;
  await busy.list(AGENTS_API_BACKOFF_MS + SEC);
  assert.deepEqual(busy.execs.map(([verb]) => verb), ['start']);
  assert.equal(busy.client.report().restartHeld?.busy, 1);
});

test('a count that is null with the token held and taken (the list itself cannot be had) holds as before, with no status', async() => {
  const r = rig({ seed: '..a', listOk: false });

  await r.list(0);
  r.pod.seed = STALE;
  await r.list(AGENTS_API_BACKOFF_MS + SEC);
  assert.deepEqual(r.execs.map(([verb]) => verb), ['start'], 'the token is had and taken: status would say nothing new');
  assert.deepEqual(said(r, /holding the agents-api restart/), ['holding the agents-api restart: its conversations cannot be listed']);
  assert.equal(r.client.report().restartHeld?.busy, null);

  await r.passTo(AGENTS_API_BACKOFF_MS + SEC + AGENTS_API_RESTART_HOLD_MS + 5 * SEC);
  assert.deepEqual(r.execs.map(([verb]) => verb), ['start', 'restart'], 'the bound still ends it');
});

test('seed first, the token learned and agents-api\'s own list failing: held as a list that cannot be read, not counted from the stale one', async() => {
  const r = rig({ listOk: false });

  await r.list(0);
  assert.deepEqual(r.execs, [['status', 0]]);
  assert.deepEqual(said(r, /holding the agents-api restart/), ['holding the agents-api restart: its conversations cannot be listed']);
  assert.equal(r.client.report().hasToken, true);
  assert.equal((await r.create())?.id, 'agent-2', 'the token is had: a chat is made while it holds');
});

test('a token the process no longer takes (the pod minted another) is learned again with status, and the turns counted', async() => {
  const r = rig({ seed: '..a', listOk: false });

  await r.list(0);
  // The pod restarted: another token, and the listing it answers now.
  Object.assign(r.pod, { token: OTHER, seed: STALE, listOk: true });
  await r.list(AGENTS_API_BACKOFF_MS + SEC);
  assert.deepEqual(r.execs.map(([verb]) => verb), ['start', 'status', 'restart']);
  assert.deepEqual(said(r, /holding/), []);
  assert.equal((await r.create())?.id, 'agent-2');

  // With the list had a moment ago, the count stands, and the restart says the new token: no status.
  const listed = rig({ seed: '..a' });

  await listed.list(0);
  Object.assign(listed.pod, { token: OTHER, seed: STALE });
  await listed.list(AGENTS_API_BACKOFF_MS + SEC);
  assert.deepEqual(listed.execs.map(([verb]) => verb), ['start', 'restart']);
  assert.equal((await listed.create())?.id, 'agent-2');
});

test('no token at all (status prints none, or cannot run): the hold is today\'s, at most ten minutes, and a chat waits for the token', async() => {
  for (const [name, setup] of [['prints none', { statusSays: 'not running\ntoken ' }], ['cannot run', { statusFails: 'the agent pod is not running' }]]) {
    const r = rig(setup);

    await r.list(0);
    assert.deepEqual(r.execs, [['status', 0]], `${ name }: status, and no restart`);
    assert.equal(r.asked(), 2, `${ name }: the listing's read and its one read again; no list is asked for without the token`);
    assert.deepEqual(said(r, /holding the agents-api restart/), ['holding the agents-api restart: its conversations cannot be listed'], name);
    assert.equal(r.client.report().restartHeld?.busy, null, name);
    assert.equal(r.client.report().hasToken, false, name);
    const refused = await r.create();

    assert.equal(refused?.status, 503, name);
    assert.match(refused.message, /it does not know this token \(401\)/, name);
    assert.deepEqual(r.writes, [], name);

    // Asked again no sooner than the base wait, and the bound ends the hold with the restart, which says the token.
    await r.list(AGENTS_API_BACKOFF_MS - SEC);
    assert.equal(r.execs.length, 1, `${ name }: no status inside the base wait`);
    await r.list(AGENTS_API_BACKOFF_MS + SEC);
    assert.deepEqual(r.execs.map(([verb]) => verb), ['status', 'status'], `${ name }: once more after it`);
    await r.passTo(AGENTS_API_RESTART_HOLD_MS + 5 * SEC);
    await r.list(AGENTS_API_RESTART_HOLD_MS + 40 * SEC);
    assert.deepEqual(r.execs.map(([verb]) => verb), ['status', 'status', 'restart'], `${ name }: no status at the bound, whose restart says the token`);
    assert.ok(r.execs.at(-1)[1] >= AGENTS_API_RESTART_HOLD_MS, name);
    assert.equal(said(r, /restarting it anyway after 10 minutes of holding: its conversations cannot be listed/).length, 1, name);
    assert.equal((await r.create())?.id, 'agent-2', `${ name }: made once the token is had`);
  }
});

test('a status that could not say the token at first and says it later: the restart is decided then, and the 503 ends with it', async() => {
  const r = rig({ statusFails: 'the agent pod is not running' });

  await r.list(0);
  assert.equal((await r.create())?.status, 503, 'no token yet');

  r.pod.statusFails = '';
  await r.list(AGENTS_API_BACKOFF_MS + SEC);
  assert.deepEqual(r.execs.map(([verb]) => verb), ['status', 'status', 'restart'], 'the token, counted 0, restarted');
  assert.equal(r.client.report().restartHeld, null);
  assert.equal(said(r, /the structured turns ended after \d+s of holding; restarting it/).length, 1);
  assert.equal((await r.create())?.id, 'agent-2', 'a chat is made at once');
});
