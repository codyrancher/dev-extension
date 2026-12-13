// Step 12 of the data-model refactor: a real coordination.k8s.io Lease for dev-api, and writes passed to
// the holder (CO-13).
//
// The keeper (dev-api/holder-lease.mjs) runs against a fake apiserver that keeps Leases with
// resourceVersions and answers a stale write 409, with an injected clock for the 45 s. The forwarding
// (dev-api/write-forward.mjs and server.mjs's holderWrite) runs between two in-process dev-api-like
// servers on 127.0.0.1 and 127.0.0.2, each with its own keeper over that apiserver, the real caller gate,
// server.mjs's own holderWrite, readBody and send, and server.mjs's own token-claim route over one shared
// disk. server.mjs cannot be imported (it reads a service account token at load), so its pieces are
// taken out of its source and run, and its handler's order is checked statically.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wsTokenOwnerMayHand } from '../dev-api/workspace-token-owner.mjs';
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  holderLeaseKeeper, holderLeaseIdentity, holderLeaseParse, holderLeaseOwnIp, holderLeaseTime,
  HOLDER_LEASE_NAME, HOLDER_LEASE_SECONDS, HOLDER_LEASE_RENEW_MS, HOLDER_LEASE_TRY_MS,
} from '../dev-api/holder-lease.mjs';
import {
  writeForwardWanted, writeForwardHeaders, writeForwardAnswerHeaders, writeForwardBusy, writeForwardServed, writeForwardBody, writeForwardSend, writeForwardCounter,
  WRITE_FORWARD_HOP, WRITE_FORWARD_FROM, WRITE_FORWARD_POD, WRITE_FORWARD_VIA, WRITE_FORWARD_BUSY, WRITE_FORWARD_RETRY_MS, WRITE_FORWARD_DRAIN_MS,
} from '../dev-api/write-forward.mjs';
import { callerIdentityGate, CALLER_ID_FROM } from '../dev-api/caller-identity.mjs';
import { callerClassFor } from '../dev-api/caller-class.mjs';
import {
  newSetup, setupFailed, setupTokenClaim, SETUP_CLAIMANT,
} from '../dev-api/workspace-setup.mjs';
import { shapeOf } from '../call-counter.mjs';
import { stageWriterFor, stageWriteNewer } from '../dev-api/stage-writes.mjs';
import { stageEvents } from '../dev-api/automation-events.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { step12Share, STEP12_SCATTERED, STEP11_DEV_API } from './step12-share.mjs';
import { step13Share, STEP13_SCATTERED } from './step13-share.mjs';
import { step14Share, STEP14_SCATTERED, STEP14_AGGREGATOR } from './step14-share.mjs';
import { step17Share, STEP17_SCATTERED } from './step17-share.mjs';
import { step21Share, STEP21_SCATTERED } from './step21-share.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED, AFTER_P5B_AGGREGATOR } from './after-p5b-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const clone = (o) => JSON.parse(JSON.stringify(o));
const T0 = Date.parse('2026-11-15T12:00:00.000Z');
const LEASE = `dev-system/leases/${ HOLDER_LEASE_NAME }`;

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/** Top-level pieces of server.mjs, built over `deps`; `names` are what the code returns. */
function built(code, deps, names) {
  const keys = Object.keys(deps);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => deps[k]));
}

// ── A fake apiserver that keeps Leases ──────────────────────────────────────────────────────────

/**
 * Leases by namespace and name, each write moving a resourceVersion; a PUT that carries another version
 * is 409, a POST of one that exists is 409, a GET of one that does not is 404. `log` is each call as
 * `METHOD namespace/leases[/name]`; `hooks.before` may hold a call up or fail it.
 */
function fakeApiserver() {
  const leases = new Map();
  const log = [];
  const hooks = { before: null };
  let version = 100;
  const fail = (status, message) => Object.assign(new Error(`${ status }: ${ message }`), { status });
  const at = /^\/apis\/coordination\.k8s\.io\/v1\/namespaces\/([^/]+)\/leases(?:\/([^/]+))?$/;

  async function call(method, p, body) {
    log.push(`${ method } ${ p.replace('/apis/coordination.k8s.io/v1/namespaces/', '') }`);
    await null;
    if (hooks.before) {
      await hooks.before(method, p, body);
    }
    const m = at.exec(p);

    if (!m) {
      throw fail(404, 'not a Lease path');
    }
    const key = `${ m[1] }/${ m[2] || body?.metadata?.name }`;
    const held = leases.get(key);

    if (method === 'GET') {
      if (!held) {
        throw fail(404, 'NotFound');
      }

      return clone(held);
    }
    if (method === 'POST') {
      if (held) {
        throw fail(409, 'AlreadyExists');
      }
      const made = { ...clone(body), metadata: { ...clone(body.metadata), namespace: m[1], resourceVersion: String(++version) } };

      leases.set(key, made);

      return clone(made);
    }
    if (method === 'PUT') {
      if (!held) {
        throw fail(404, 'NotFound');
      }
      if (String(body?.metadata?.resourceVersion || '') !== held.metadata.resourceVersion) {
        throw fail(409, 'the object has been modified');
      }
      const wrote = { ...clone(body), metadata: { ...clone(body.metadata), resourceVersion: String(++version) } };

      leases.set(key, wrote);

      return clone(wrote);
    }
    throw fail(405, method);
  }

  /** Another writer moving the Lease to `identity`, as a process that took it over would. */
  function writeAs(identity, ms) {
    const key = `dev-system/${ HOLDER_LEASE_NAME }`;
    const held = leases.get(key);

    leases.set(key, {
      ...held,
      metadata: { ...held.metadata, resourceVersion: String(++version) },
      spec:     {
        ...held.spec, holderIdentity: identity, renewTime: holderLeaseTime(ms), acquireTime: holderLeaseTime(ms), leaseTransitions: (held.spec.leaseTransitions || 0) + 1,
      },
    });
  }

  return {
    call, leases, log, hooks, writeAs, lease: () => clone(leases.get(`dev-system/${ HOLDER_LEASE_NAME }`) || null),
  };
}

/** A keeper for `pod` at `ip` over `api`, on `clock`, counting its takes and losses. */
function keeperFor(api, clock, pod, ip, extra = {}) {
  const seen = { took: 0, lost: [] };
  const keeper = holderLeaseKeeper({
    call:   api.call,
    namespace: 'dev-system',
    pod,
    ip,
    now:    () => clock.t,
    onTake: () => {
      seen.took += 1;
    },
    onLose: (why) => seen.lost.push(why),
    ...extra,
  });

  return Object.assign(keeper, { seen });
}

// ── The pieces ──────────────────────────────────────────────────────────────────────────────────

test('the Lease\'s name, timings and identity; this pod\'s address; MicroTime', () => {
  assert.equal(HOLDER_LEASE_NAME, 'dev-api-holder');
  assert.deepEqual([HOLDER_LEASE_SECONDS, HOLDER_LEASE_RENEW_MS, HOLDER_LEASE_TRY_MS], [45, 15_000, 5_000]);
  assert.equal(holderLeaseIdentity('dev-api-7c9-abcde', '10.42.0.17'), 'dev-api-7c9-abcde@10.42.0.17');
  assert.deepEqual(holderLeaseParse('dev-api-7c9-abcde@10.42.0.17'), { pod: 'dev-api-7c9-abcde', ip: '10.42.0.17' });
  assert.deepEqual(holderLeaseParse('dev-api-old'), { pod: 'dev-api-old', ip: '' }, 'a name without an address');
  assert.deepEqual(holderLeaseParse(''), { pod: '', ip: '' });
  const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });

  assert.equal(holderLeaseOwnIp({ lo: [v4('127.0.0.1', true)], cni0: [v4('10.42.0.1')], eth0: [{ family: 'IPv6', address: 'fe80::1', internal: false }, v4('10.42.0.17')] }), '10.42.0.17', 'eth0 first');
  assert.equal(holderLeaseOwnIp({ lo: [v4('127.0.0.1', true)], ens3: [{ family: 4, address: '192.168.1.5', internal: false }] }), '192.168.1.5');
  assert.equal(holderLeaseOwnIp({ lo: [v4('127.0.0.1', true)] }), '', 'no address: an identity no write can be sent to');
  assert.equal(holderLeaseTime(Date.parse('2026-11-15T12:00:00.123Z')), '2026-11-15T12:00:00.123000Z');
});

test('acquire, renew, and a loss on a conflict: the holder stops at once, and names who has it', async() => {
  const api = fakeApiserver();
  const clock = { t: T0 };
  const a = keeperFor(api, clock, 'dev-api-a', '10.42.0.5');

  assert.equal(a.nextMs(), HOLDER_LEASE_TRY_MS);
  await a.attempt();
  assert.equal(a.holds(), true);
  assert.equal(a.seen.took, 1);
  assert.deepEqual(api.log, [`GET ${ LEASE }`, 'POST dev-system/leases'], 'read, then made: it did not exist');
  const made = api.lease();

  assert.deepEqual(made.spec, {
    holderIdentity: 'dev-api-a@10.42.0.5', leaseDurationSeconds: 45, renewTime: holderLeaseTime(T0), acquireTime: holderLeaseTime(T0), leaseTransitions: 0,
  });
  assert.equal(a.nextMs(), HOLDER_LEASE_RENEW_MS);

  // Renewed 15 s later over what it wrote: one call, the version it holds.
  api.log.length = 0;
  clock.t += 15_000;
  await a.attempt();
  assert.deepEqual(api.log, [`PUT ${ LEASE }`]);
  assert.equal(api.lease().spec.renewTime, holderLeaseTime(T0 + 15_000));
  assert.equal(api.lease().spec.acquireTime, holderLeaseTime(T0), 'a renewal is not a new acquisition');
  assert.equal(api.lease().spec.leaseTransitions, 0);
  assert.equal(a.report().renewed, 1);
  assert.equal(a.seen.took, 1, 'still the same holding');

  // Another process wrote the Lease: the renewal is a 409, and the holder stops before the call returns.
  api.writeAs('dev-api-b@10.42.0.6', clock.t);
  clock.t += 15_000;
  await a.attempt();
  assert.equal(a.holds(), false);
  assert.deepEqual(a.seen.lost, ['another process wrote the Lease first']);
  assert.equal(a.report().conflicts, 1);
  assert.equal(a.nextMs(), HOLDER_LEASE_TRY_MS, 'a process without it looks every 5 s');
  api.log.length = 0;
  assert.deepEqual(await a.target(), { pod: 'dev-api-b', ip: '10.42.0.6' }, 'the write goes to the process the Lease names');
  assert.deepEqual(api.log, [`GET ${ LEASE }`], 'read, and not written: it is live');
  assert.equal(a.holderPod(), 'dev-api-b');
});

test('two processes acting on one read: exactly one write lands, for a create and for a take', async() => {
  const api = fakeApiserver();
  const clock = { t: T0 };
  const a = keeperFor(api, clock, 'dev-api-a', '10.42.0.5');
  const b = keeperFor(api, clock, 'dev-api-b', '10.42.0.6');

  await Promise.all([a.attempt(), b.attempt()]);
  assert.equal([a, b].filter((k) => k.holds()).length, 1, 'one create landed, the other was a 409');
  assert.equal(a.report().conflicts + b.report().conflicts, 1);
  const holder = a.holds() ? a : b;
  const other = a.holds() ? b : a;

  // Let go, and both look at the free Lease at once: each PUTs over the same version.
  await holder.release();
  const c = keeperFor(api, clock, 'dev-api-c', '10.42.0.7');
  let gets = 0;

  api.hooks.before = async(method) => {
    if (method === 'GET') {
      gets += 1;
      // Both reads are in before either write.
      while (gets < 2) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    }
  };
  await Promise.all([other.attempt(), c.attempt()]);
  api.hooks.before = null;
  assert.equal([other, c].filter((k) => k.holds()).length, 1, 'one take landed');
  assert.equal(api.lease().spec.leaseTransitions, 1);
});

test('expiry: a holder that stops renewing is taken over 45 s after it was last seen to move, by the taker\'s own clock', async() => {
  const api = fakeApiserver();
  const clock = { t: T0 };
  const a = keeperFor(api, clock, 'dev-api-a', '10.42.0.5');
  const b = keeperFor(api, clock, 'dev-api-b', '10.42.0.6');

  await a.attempt();
  clock.t = T0 + 1_000;
  await b.attempt();
  assert.equal(b.holds(), false);
  assert.deepEqual(await b.target(), { pod: 'dev-api-a', ip: '10.42.0.5' });

  // a stops renewing (a process that hangs, or a node that went away). 43 s after b first saw it: still a's.
  clock.t = T0 + 44_000;
  await b.attempt();
  assert.equal(b.holds(), false, 'not before 45 s');
  clock.t = T0 + 46_000;
  await b.attempt();
  assert.equal(b.holds(), true, 'taken 45 s after b last saw it move');
  const taken = api.lease().spec;

  assert.equal(taken.holderIdentity, 'dev-api-b@10.42.0.6');
  assert.equal(taken.leaseTransitions, 1);
  assert.equal(taken.acquireTime, holderLeaseTime(T0 + 46_000));
  assert.equal(b.report().takeovers, 1);

  // a comes back and renews over its old version: a 409, and it stops.
  clock.t = T0 + 50_000;
  a.seen.lost.length = 0;
  await a.attempt();
  assert.equal(a.holds(), false);
  assert.deepEqual(a.seen.lost, ['another process wrote the Lease first']);

  // A process that starts and finds a holder that has gone waits the whole 45 s from its own first look,
  // whatever the renewTime says: clocks are never compared.
  api.writeAs('dev-api-gone@10.42.0.9', T0);
  await b.release();
  clock.t = T0 + 600_000;
  const c = keeperFor(api, clock, 'dev-api-c', '10.42.0.7');

  await c.attempt();
  assert.equal(c.holds(), false, 'its renewTime is ten minutes old, but c has only just seen it');
  clock.t += 45_000;
  await c.attempt();
  assert.equal(c.holds(), true);
});

test('a stop lets the Lease go, so the next process takes it at once; the stopping one never takes it again', async() => {
  const api = fakeApiserver();
  const clock = { t: T0 };
  const a = keeperFor(api, clock, 'dev-api-a', '10.42.0.5');
  const b = keeperFor(api, clock, 'dev-api-b', '10.42.0.6');

  await a.attempt();
  clock.t += 1_000;
  await b.attempt();
  assert.equal(b.holds(), false);
  assert.equal(await a.release(), true);
  assert.equal(a.holds(), false);
  assert.deepEqual(a.seen.lost, ['this process is stopping']);
  assert.equal(api.lease().spec.holderIdentity, '', 'let go');
  assert.equal(a.report().released, 1);
  clock.t += 1_000;
  await b.attempt();
  assert.equal(b.holds(), true, 'taken a second later, not 45 s');
  assert.equal(api.lease().spec.leaseTransitions, 1);

  // The stopping process reads but never writes, and sends its writes to the new holder.
  await a.release();
  clock.t += 60_000;
  api.log.length = 0;
  assert.deepEqual(await a.target({ fresh: true }), { pod: 'dev-api-b', ip: '10.42.0.6' });
  assert.ok(api.log.every((l) => l.startsWith('GET')), api.log.join(', '));
  assert.equal(a.seen.took, 1);

  // A stop that comes while a renewal is in flight: the renewal does not take, and the Lease is let go after it.
  const api2 = fakeApiserver();
  const d = keeperFor(api2, clock, 'dev-api-d', '10.42.0.8');

  await d.attempt();
  let open;

  api2.hooks.before = (method) => (method === 'PUT' && !open ? new Promise((resolve) => {
    open = resolve;
  }) : null);
  clock.t += 15_000;
  const renewing = d.attempt();

  await new Promise((resolve) => setTimeout(resolve, 5));
  const stopping = d.release();

  api2.hooks.before = null;
  open();
  await Promise.all([renewing, stopping]);
  assert.equal(d.holds(), false);
  assert.equal(d.seen.took, 1);
  assert.equal(api2.lease().spec.holderIdentity, '');
});

test('a renewal that fails stops the holder at once; the next look takes its own Lease back', async() => {
  const api = fakeApiserver();
  const clock = { t: T0 };
  const a = keeperFor(api, clock, 'dev-api-a', '10.42.0.5');

  await a.attempt();
  api.hooks.before = () => {
    throw Object.assign(new Error('503: the apiserver is restarting'), { status: 503 });
  };
  clock.t += 15_000;
  await a.attempt();
  assert.equal(a.holds(), false);
  assert.deepEqual(a.seen.lost, ['the Lease could not be renewed']);
  assert.equal(a.report().renewFailures, 1);
  assert.match(a.report().lastError, /renewing the Lease: 503/);
  api.hooks.before = null;
  clock.t += HOLDER_LEASE_TRY_MS;
  await a.attempt();
  assert.equal(a.holds(), true, 'its own name, still live: renewed and held again');
  assert.equal(api.lease().spec.leaseTransitions, 0, 'the same holder throughout');
  assert.equal(a.report().transitions, 3, 'took, lost, took');
});

test('since step 21 lease.json is neither read nor written: the keeper takes the Lease whatever the file says, and mirrors nothing', async() => {
  // Step 12 kept the file one release for 0.3.795, which knew only it: a fresh one naming another process
  // held the lease, and the holder wrote its own name there too. Step 21 dropped both.
  const api = fakeApiserver();
  const clock = { t: T0 };
  const b = keeperFor(api, clock, 'dev-api-b', '10.42.0.6');

  await b.attempt();
  assert.equal(b.holds(), true, 'taken at the first look; no file was asked');
  assert.deepEqual(await b.target(), { self: true, pod: 'dev-api-b', ip: '10.42.0.6' });
  assert.ok(!('olderHolder' in b.report()), 'no count of a file holder');
  const keeper = read('dev-api/holder-lease.mjs');

  assert.doesNotMatch(keeper.replace(/^\/\/.*$/gm, ''), /legacy|lease\.json|olderHolder|mirror/);
  assert.doesNotMatch(server, /autoPath\('lease\.json'\)|older-holder|target\.legacy/);
});

test('server.mjs: taking the lease loads the disk then starts the holder\'s work; losing it stops every holder-only loop at once', async() => {
  const calls = [];
  const auto = { holder: false };
  const registrar = { reads: 0 };
  const deps = {
    auto,
    AUTO_HOST:             'dev-api-a',
    autoLoad:              () => calls.push(`load:${ auto.holder }`),
    autoPeople:            new Map(),
    loadWorkspaceStatuses: () => calls.push('statuses'),
    readStagesMap:         async() => '{}',
    takeStages:            async() => calls.push('stages taken'),
    listingTick:           async() => calls.push('listing'),
    rendersSoon:           () => calls.push('renders'),
    resourceWatch:         { loops: new Map([['/x', {}]]) },
    stopResourceWatches:   () => calls.push('watches stopped'),
    // Every person's watches since P3.9, whoever acts as the lease is lost.
    stopEveryResourceWatch: () => calls.push('watches stopped'),
    console:               { log: () => {}, error: () => {} },
    registrarAnswer:       async() => {
      registrar.reads += 1;

      return { workspaces: [] };
    },
    // The start tick (designs/workspace-start): a holder-only loop since the idle stop it replaced.
    singleFlight:      (fn) => fn,
    wsStarts:          new Map(),
    wsStartRestarting: new Set(),
    wsStartLocal:      () => false,
  };
  const tickAt = server.indexOf('const wsStartTick = singleFlight(async() => {');
  const tick = server.slice(tickAt, server.indexOf('\n});\n', tickAt) + 4);
  const code = `let listingDocHeld = true;\n${ fnOf(server, 'function autoLease() {') }\n${ fnOf(server, 'function holderTook() {') }\n${ fnOf(server, 'function holderLost(why) {') }\n${ tick }\nconst held = () => listingDocHeld;`;
  const s = built(code, deps, ['autoLease', 'holderTook', 'holderLost', 'wsStartTick', 'held']);
  const api = fakeApiserver();
  const clock = { t: T0 };
  const a = holderLeaseKeeper({
    call: api.call, namespace: 'dev-system', pod: 'dev-api-a', ip: '10.42.0.5', now: () => clock.t, onTake: s.holderTook, onLose: s.holderLost,
  });

  await a.attempt();
  assert.equal(auto.holder, true);
  await auto.stagesCaught;
  assert.deepEqual(calls, ['load:false', 'statuses', 'listing', 'renders', 'stages taken'], 'the disk read before the holder\'s work starts; the stage store read as it starts');
  assert.equal(s.autoLease(), true, 'the automations tick only asks');
  await s.wsStartTick();
  assert.equal(registrar.reads, 1);

  calls.length = 0;
  api.writeAs('dev-api-b@10.42.0.6', clock.t);
  clock.t += 15_000;
  await a.attempt();
  assert.equal(auto.holder, false, 'stopped by the look that lost it, not at a loop\'s next tick');
  assert.equal(s.held(), false, 'the held conversation document forgotten');
  assert.deepEqual(calls, ['watches stopped']);
  assert.equal(s.autoLease(), false);
  await s.wsStartTick();
  assert.equal(registrar.reads, 1, 'a holder-only loop does nothing once the lease is lost');
});

/** The stage ConfigMap in memory, as the apiserver keeps it: a PUT carrying another version is a 409. */
function stageMap(stages) {
  const at = '/api/v1/namespaces/dev-system/configmaps';
  let cm = {
    apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'dev-system', name: 'dev-workspace-stages', resourceVersion: '1' }, data: { 'stages.json': JSON.stringify(stages) },
  };

  return {
    stages: () => JSON.parse(cm.data['stages.json']),
    k8s:    async(p, init = {}) => {
      assert.equal(p.split('?')[0], `${ at }/dev-workspace-stages`);
      if ((init.method || 'GET') === 'GET') {
        return clone(cm);
      }
      const body = JSON.parse(init.body);

      if (body.metadata.resourceVersion !== cm.metadata.resourceVersion) {
        throw Object.assign(new Error('409'), { status: 409 });
      }
      cm = { ...body, metadata: { ...body.metadata, resourceVersion: String(Number(cm.metadata.resourceVersion) + 1) } };

      return clone(cm);
    },
  };
}

test('server.mjs: a stage the last holder wrote and did not live to record is recorded by the next as it takes the lease, before its own first write - one chain of stage.changed', async() => {
  const rec = (stage, at) => ({
    stage, stageLabel: stage, manual: true, hard: true, round: 1, reviewed: false, pr: 1, repo: 'rancher/dashboard', at,
  });
  const T1 = '2026-11-15T12:00:01.000Z';
  const T2 = '2026-11-15T12:00:02.000Z';
  const T3 = '2026-11-15T12:00:03.000Z';
  /** A process that takes over: its baseline is what the last holder saved before its last write. */
  const process = (map, { catchUp }) => {
    const recorded = [];
    const ids = new Set();
    const auto = {
      holder: false, state: { stages: null }, stagesAt: 0, stagesCaught: null,
    };
    const deps = {
      auto,
      wsStatus:              { stored: null },
      stageWrite:            stageWriterFor({ k8s: map.k8s, namespace: 'dev-system', map: 'dev-workspace-stages' }),
      stageWriteNewer,
      stageEvents,
      k8s:                   map.k8s,
      NAMESPACE:             'dev-system',
      STAGES_MAP:            'dev-workspace-stages',
      // Since multi-user P2.9 each person is told of their own; on nobody's baseline (autoStagesMoved).
      autoRecordEach:        async(events) => {
        for (const e of events) {
          if (!ids.has(e.id)) {
            ids.add(e.id);
            recorded.push(e);
          }
        }
      },
      autoSaveState:         () => {},
      autoLoad:              () => {},
      autoFresh:             () => {},
      autoPeople:            new Map(),
      people:                { run: (person, fn) => fn() },
      loadWorkspaceStatuses: () => {},
      listingTick:           async() => {},
      rendersSoon:           () => {},
      AUTO_HOST:             'dev-api-b',
      console:               { log: () => {}, error: (...a) => assert.fail(a.join(' ')) },
    };
    const code = ['function slimStages(stages) {', 'async function readStagesMap() {', 'async function takeStages(text) {', 'async function stageWritten(merged) {', 'function autoStagesMoved(stages) {', 'async function writeDerivedStages(changes, seen) {', 'function holderTook() {']
      .map((h) => fnOf(server, h)).join('\n');
    const s = built(code, deps, ['slimStages', 'writeDerivedStages', 'holderTook']);

    auto.state.stages = s.slimStages({ 'lte-pr-1': rec('findings', T1) });
    if (catchUp) {
      s.holderTook();
    } else {
      auto.holder = true;
    }

    return { ...s, auto, recorded };
  };
  const chain = (events) => events.map((e) => `${ e.payload.from }→${ e.payload.to }`);

  // The store as the last holder left it: its write of `submitted` landed; it lost the lease before recording it.
  const map = stageMap({ 'lte-pr-1': rec('submitted', T2) });
  const b = process(map, { catchUp: true });

  await b.writeDerivedStages({ 'lte-pr-1': rec('findings', T3) });
  assert.deepEqual(chain(b.recorded), ['findings→submitted', 'submitted→findings'], 'the missed write first, then this process\'s own');
  assert.ok(b.recorded.every((e) => e.payload.manual && e.workspace === 'lte-pr-1'));
  assert.equal(b.recorded[0].at, T2, 'the missed write\'s own time');
  // Without the read on taking it, the new holder's first write diffs from the old baseline: both moves vanish.
  const c = process(stageMap({ 'lte-pr-1': rec('submitted', T2) }), { catchUp: false });

  await c.writeDerivedStages({ 'lte-pr-1': rec('findings', T3) });
  assert.deepEqual(chain(c.recorded), []);
});

test('server.mjs: every holder-only loop asks first, and the automations tick asks without keeping the lease itself', () => {
  const asks = [
    ['async function githubWanted() {', /^\s+if \(!auto\.holder\) \{/],
    ['async function listingWork() {', /^\s+if \(noAgentPod \|\| !auto\.holder\) \{/],
    ['async function strataBackupTick() {', /^\s+if \(!auto\.holder \|\|/],
    ['async function stageWritten(merged) {', /^\s+if \(!auto\.holder\) \{/],
    ['const workspaceStatusTick = singleFlight(async() => {', /^\s+if \(!auto\.holder\) \{/],
    ['async function statusTickNow(name) {', /^\s+if \(!auto\.holder\) \{/],
    ['const renderCheck = singleFlight(async() => {', /^\s+if \(!auto\.holder\) \{/],
    ['function wsSetupKick(name) {', /^\s+if \(!auto\.holder\) \{/],
    ['const wsSetupTick = singleFlight(async() => {', /^\s+if \(!auto\.holder\) \{/],
    ['const wsDeleteTick = singleFlight(async() => {', /^\s+if \(!auto\.holder\) \{/],
    ['const wsStartTick = singleFlight(async() => {', /^\s+if \(!auto\.holder\) \{/],
    ['function kickSeedRollout() {', /^\s+if \(auto\.holder\) \{/],
  ];

  for (const [head, first] of asks) {
    const at = server.indexOf(head);

    assert.ok(at > 0, head);
    // Its first statement, past any comment that says why it is the holder's.
    assert.match(server.slice(at + head.length, at + head.length + 1200).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''), first, head);
  }
  assert.match(fnOf(server, 'function autoLease() {'), /^function autoLease\(\) \{\n {2}return auto\.holder;\n\}/);
  assert.ok(!server.includes('releaseAutoLease'), 'the file lease is gone');
  // lease.json is touched by nothing since step 21: the keeper's mirror went, and the shadow's report
  // names the keeper's holder as the events' report does.
  assert.equal((server.match(/autoPath\('lease\.json'\)/g) || []).length, 0, 'no read, write or remove of the file');
  assert.equal((server.match(/recorder: {1,3}holderLease\.holderPod\(\),/g) || []).length, 2, 'the events\' report and the shadow\'s');
  // The keeper is wired to the take and the loss, with this pod's name and address.
  const keeper = server.slice(server.indexOf('const holderLease = holderLeaseKeeper({'), server.indexOf('\n});\n', server.indexOf('const holderLease = holderLeaseKeeper({')));

  assert.match(keeper, /pod: {7}AUTO_HOST,/);
  assert.match(keeper, /ip: {8}holderLeaseOwnIp\(os\.networkInterfaces\(\)\),/);
  assert.match(keeper, /onTake: {2}holderTook,\n\s+onLose: {2}holderLost,/);
  assert.match(keeper, /signal: AbortSignal\.timeout\(HOLDER_LEASE_CALL_MS\)/, 'a renewal that hangs fails within its 5 s');
});

test('server.mjs: the keeper\'s clock at listen, and a stop that lets go, then answers for the drain before it exits', () => {
  const listen = server.slice(server.indexOf('server.listen(PORT, () => {'));

  assert.match(listen, /setTimeout\(holderLeaseClock, 2_000\);/);
  assert.match(fnOf(server, 'function holderLeaseClock() {'), /\.finally\(\(\) => setTimeout\(holderLeaseClock, holderLease\.nextMs\(\)\)\);/);
  assert.match(listen, /process\.once\('SIGTERM', \(\) => \{\n\s+holderLease\.release\(\)\n\s+\.catch\([^\n]+\)\n\s+\.finally\(\(\) => setTimeout\(\(\) => process\.exit\(0\), WRITE_FORWARD_DRAIN_MS\)\);\n\s+\}\);/);
  assert.equal(WRITE_FORWARD_DRAIN_MS, 5_000, 'well inside the pod\'s 30 s grace');
});

// ── Who a passed-on write is from ───────────────────────────────────────────────────────────────

test('callerOf: a passed-on write\'s first address is believed from a dev-api pod, and from nothing else', async() => {
  const pods = {
    '10.42.0.50': { namespace: 'dev-system', labels: { app: 'dev-api' } },
    '10.42.0.60': { namespace: 'dev-system', labels: { app: 'ui-aggregator-api' } },
    '10.42.0.9':  { namespace: 'dev-lte-pr-7', labels: {} },
    '10.42.0.10': { namespace: 'dev-lte-pr-8', labels: {} },
  };
  const instances = {
    'lte-pr-7': { metadata: { labels: { 'dev.rancher.io/owner': 'u-7' } }, spec: { values: { repo: 'o/seven' } } },
    'lte-pr-8': { metadata: { labels: { 'dev.rancher.io/owner': 'u-8' } }, spec: { values: { repo: 'o/eight' } } },
  };
  const k8s = async(p) => {
    const u = new URL(`http://x${ p }`);
    const ip = /status\.podIP=(.+)$/.exec(u.searchParams.get('fieldSelector') || '')?.[1];

    if (ip) {
      const pod = pods[ip];
      const label = /^app=(.+)$/.exec(u.searchParams.get('labelSelector') || '')?.[1];
      const ns = /^\/api\/v1\/namespaces\/([^/]+)\/pods$/.exec(u.pathname)?.[1];
      const match = pod && (!label || pod.labels.app === label) && (!ns || pod.namespace === ns);

      return { items: match ? [{ metadata: { namespace: pod.namespace, labels: pod.labels } }] : [] };
    }
    const name = decodeURIComponent(u.pathname.split('/').pop());

    if (!instances[name]) {
      throw Object.assign(new Error('404'), { status: 404 });
    }

    return instances[name];
  };
  // Since multi-user phase 1 callerOf places an address through the route guard's classifier, over the same cluster.
  const callerClass = callerClassFor({
    pods:     async(at) => (await k8s(`/api/v1/pods?fieldSelector=${ encodeURIComponent(`status.podIP=${ at }`) }`)).items || [],
    instance: (name) => k8s(`/apis/appsplus.io/v1alpha1/appinstances/${ encodeURIComponent(name) }`).catch(() => null),
  });
  const s = built(`${ fnOf(server, 'async function callerOf(req) {') }\n${ fnOf(server, 'async function holderPeerAt(ip) {') }`, {
    k8s, INSTANCES: '/apis/appsplus.io/v1alpha1/appinstances', callerClass, holderPeers: new Map(), NAMESPACE: 'dev-system', WRITE_FORWARD_HOP, WRITE_FORWARD_FROM,
  }, ['callerOf']);
  const req = (from, headers = {}) => ({ socket: { remoteAddress: `::ffff:${ from }` }, headers });

  assert.equal((await s.callerOf(req('10.42.0.9'))).workspace, 'lte-pr-7', 'an agent calling directly, as before');
  assert.deepEqual(await s.callerOf(req('10.42.0.50', { [WRITE_FORWARD_HOP]: 'dev-api-b', [WRITE_FORWARD_FROM]: '10.42.0.10' })), {
    owner: 'u-8', repo: 'o/eight', workspace: 'lte-pr-8', rancherUrl: '',
  }, 'passed on by a dev-api pod: the agent it came from');
  assert.equal((await s.callerOf(req('10.42.0.9', { [WRITE_FORWARD_HOP]: 'x', [WRITE_FORWARD_FROM]: '10.42.0.10' }))).workspace, 'lte-pr-7', 'a workspace pod claiming another\'s address is itself');
  assert.equal((await s.callerOf(req('10.42.0.60', { [WRITE_FORWARD_HOP]: 'x', [WRITE_FORWARD_FROM]: '10.42.0.10' }))).workspace, 'system', 'another dev-system pod is not believed either');
  assert.equal((await s.callerOf(req('10.42.0.50', { [WRITE_FORWARD_HOP]: 'dev-api-b' }))).workspace, 'system', 'no first address: the connection\'s');
  assert.deepEqual(await s.callerOf({ devCaller: { username: 'user-abc12' }, socket: { remoteAddress: '10.42.0.50' }, headers: { [WRITE_FORWARD_HOP]: 'dev-api-b', [WRITE_FORWARD_FROM]: '10.42.0.9' } }), {
    owner: '', repo: '', workspace: '', rancherUrl: '',
  }, 'a page\'s write is the person the gate vouched for, passed on or not');
});

// ── Two dev-api-like processes ──────────────────────────────────────────────────────────────────

const AGG_TOKEN = 'aggregator-token';
const CALLER = Buffer.from(JSON.stringify({ username: 'user-abc12', groups: ['system:authenticated'] })).toString('base64url');
const PAGE = { authorization: `Bearer ${ AGG_TOKEN }`, 'x-dev-caller': CALLER };

/** server.mjs's holderWrite, readBody and send, built over one process's keeper and counters. */
function serverPieces({ keeper, counter, pod, port }) {
  return built(`${ fnOf(server, 'async function holderWrite(req, res, url) {') }\n${ fnOf(server, 'function readBody(req) {') }\n${ fnOf(server, 'function send(res, status, body) {') }`, {
    holderLease: keeper,
    writeForwards: counter,
    shapeOf,
    writeForwardBusy,
    writeForwardBody,
    writeForwardSend,
    writeForwardHeaders,
    writeForwardAnswerHeaders,
    WRITE_FORWARD_HOP,
    WRITE_FORWARD_BUSY,
    http,
    PORT:      port,
    AUTO_HOST: pod,
  }, ['holderWrite', 'readBody', 'send']);
}

/** server.mjs's token-claim route over one process's memory and the shared disk. */
function claimRoute({ disk, records, counts }) {
  const claimAt = server.indexOf("rancher-token\\/claim$/, async(m, url, body, req) => {");
  const claimEnd = server.indexOf("\n  }, 'p:ws1'],\n", claimAt);

  assert.ok(claimAt > 0 && claimEnd > claimAt, 'the claim route is where it was');
  const deps = {
    callerOf:    async() => ({ workspace: '' }),
    failure:     (status, message) => Object.assign(new Error(message), { status }),
    SETUP_CLAIMANT,
    setupTokenClaim,
    wsSetupLoad: () => {
      counts.loads += 1;
      for (const [name, record] of disk) {
        records.set(name, clone(record));
      }
    },
    wsSetup:     { records },
    wsSetupSave: (record) => {
      counts.saves += 1;
      disk.set(record.name, clone(record));
    },
    // Onboarding P3 (criterion 22): only the workspace's own person claims its mint. Every tab here is that person's.
    k8s:                 async() => ({ metadata: { labels: { 'dev.rancher.io/owner': 'local---user-aaaaa' } } }),
    INSTANCES:           '/apis/appsplus.io/v1alpha1/appinstances',
    secretOwnerOf:       async() => 'local---user-aaaaa',
    wsTokenOwnerMayHand,
  };
  const names = Object.keys(deps);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `return ${ server.slice(claimAt + "rancher-token\\/claim$/, ".length, claimEnd) }\n  }`)(...names.map((n) => deps[n]));
}

/**
 * One dev-api-like process at `ip`:`port`: the gate, the hook and the dispatcher in server.mjs's order
 * (checked below), with server.mjs's own holderWrite, readBody, send and claim route, and three routes of
 * its own: a stage write that echoes what it was sent, a read, and a pane write that is left where it lands.
 */
async function devApiLike({ pod, ip, port, api, disk }) {
  const auto = { holder: false };
  const writes = [];
  const counts = { loads: 0, saves: 0, requests: 0 };
  const keeper = holderLeaseKeeper({
    call:   api.call,
    namespace: 'dev-system',
    pod,
    ip,
    onTake: () => {
      auto.holder = true;
    },
    onLose: () => {
      auto.holder = false;
    },
  });
  const counter = writeForwardCounter();
  const { holderWrite, readBody, send } = serverPieces({
    keeper, counter, pod, port,
  });
  const gate = callerIdentityGate({
    review: async(token, audience) => ({ authenticated: token === AGG_TOKEN, user: { username: CALLER_ID_FROM }, audiences: [audience] }),
    hash:   (token) => crypto.createHash('sha256').update(token).digest('hex'),
  });
  const pick = (h) => Object.fromEntries(['authorization', 'x-dev-caller', 'content-type', 'x-extra', WRITE_FORWARD_HOP, WRITE_FORWARD_FROM].filter((k) => h[k] !== undefined).map((k) => [k, h[k]]));
  const routes = [
    ['GET', /^\/whoami$/, async() => ({ pod })],
    ['PUT', /^\/workspaces\/([a-z0-9-]+)\/stage$/, async(m, url, body, req) => {
      writes.push({ pod, holder: auto.holder, name: m[1], body });

      return {
        echo: {
          method: req.method, path: url.pathname, query: url.search, body, caller: req.devCaller?.username || '', headers: pick(req.headers),
        },
      };
    }],
    ['POST', /^\/workspaces\/([a-z0-9][a-z0-9-]{0,40})\/rancher-token\/claim$/, claimRoute({ disk, records: new Map(), counts })],
    ['POST', /^\/conversations\/([a-z0-9-]+)\/type$/, async() => ({ typedBy: pod })],
  ];
  const httpServer = http.createServer(async(req, res) => {
    const url = new URL(req.url, 'http://dev-api');

    counts.requests += 1;
    res.setHeader(WRITE_FORWARD_POD, pod);
    const vouched = await gate.check(req.headers);

    if (!vouched.ok) {
      return send(res, vouched.status, { error: vouched.reason, callerRefused: true });
    }
    req.devCaller = vouched.caller;
    if (writeForwardWanted(req.method, url.pathname) && await holderWrite(req, res, url)) {
      return;
    }
    try {
      for (const [method, pattern, handler] of routes) {
        const m = pattern.exec(url.pathname);

        if (m && req.method === method) {
          const body = method === 'GET' ? {} : await readBody(req);
          const answer = await handler(m, url, body, req);

          return send(res, 200, writeForwardWanted(method, url.pathname) ? writeForwardServed(answer, { pod, holder: auto.holder, hop: req.headers[WRITE_FORWARD_HOP] }) : answer);
        }
      }

      return send(res, 404, { error: 'No such path.' });
    } catch (e) {
      return send(res, e.status || 500, { error: e.message });
    }
  });

  await new Promise((resolve, reject) => httpServer.once('error', reject).listen(port, ip, resolve));

  return {
    pod, ip, auto, keeper, counter, writes, counts, close: () => new Promise((resolve) => httpServer.close(resolve)),
  };
}

/** One request to `ip`:`port`, from 127.0.0.9: `{ status, headers, body }` with the body parsed. */
function ask(ip, port, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: ip, port, method, path: p, localAddress: '127.0.0.9', agent: false, headers: { ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) },
    }, (res) => {
      const chunks = [];

      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = text;

        try {
          parsed = JSON.parse(text);
        } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });

    req.on('error', reject);
    req.end(body);
  });
}

/** A port free on 127.0.0.1, which the two processes then share on 127.0.0.1 and 127.0.0.2, as two pods share 8080. */
async function freePort() {
  const probe = http.createServer();

  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();

  await new Promise((resolve) => probe.close(resolve));

  return port;
}

/** A holder process `a` on 127.0.0.1 and a process `b` on 127.0.0.2 that does not hold the lease. */
async function twoProcesses(disk = new Map()) {
  const api = fakeApiserver();
  const port = await freePort();
  const a = await devApiLike({
    pod: 'dev-api-a', ip: '127.0.0.1', port, api, disk,
  });
  const b = await devApiLike({
    pod: 'dev-api-b', ip: '127.0.0.2', port, api, disk,
  });

  await a.keeper.attempt();
  await b.keeper.attempt();
  assert.equal(a.keeper.holds(), true);
  assert.equal(b.keeper.holds(), false);

  return {
    api, port, a, b, close: () => Promise.all([a.close(), b.close()]),
  };
}

const STAGE = 'PUT /workspaces/{name}/stage';

test('a write on the process that does not hold the lease is made by the holder: the method, path, query, body, headers and caller as sent; reads and pane writes stay where they land', async() => {
  const { port, a, b, close } = await twoProcesses();

  try {
    const sent = await ask('127.0.0.2', port, 'PUT', '/workspaces/lte-pr-1/stage?why=check', {
      headers: { ...PAGE, 'content-type': 'application/json', 'x-extra': 'kept' }, body: JSON.stringify({ stage: 'submitted' }),
    });

    assert.equal(sent.status, 200);
    assert.equal(sent.headers[WRITE_FORWARD_POD], 'dev-api-a', 'answered by the holder');
    assert.equal(sent.headers[WRITE_FORWARD_VIA], 'dev-api-b', 'passed on by the other');
    assert.deepEqual(sent.body.echo, {
      method:  'PUT',
      path:    '/workspaces/lte-pr-1/stage',
      query:   '?why=check',
      body:    { stage: 'submitted' },
      caller:  'user-abc12',
      headers: {
        authorization: `Bearer ${ AGG_TOKEN }`, 'x-dev-caller': CALLER, 'content-type': 'application/json', 'x-extra': 'kept', [WRITE_FORWARD_HOP]: 'dev-api-b', [WRITE_FORWARD_FROM]: '127.0.0.9',
      },
    }, 'the holder\'s own gate believed the caller from the headers passed on');
    assert.deepEqual(sent.body.servedBy, { pod: 'dev-api-a', holder: true, forwardedBy: 'dev-api-b' });
    assert.deepEqual(a.writes.map((w) => [w.pod, w.holder]), [['dev-api-a', true]]);
    assert.deepEqual(b.writes, [], 'nothing written by the process without the lease');
    assert.deepEqual(b.counter.report().forwarded, { [STAGE]: { 200: 1 } });

    // The holder's own write, sent to it directly.
    const direct = await ask('127.0.0.1', port, 'PUT', '/workspaces/lte-pr-1/stage', { headers: { ...PAGE, 'content-type': 'application/json' }, body: '{"stage":null}' });

    assert.deepEqual(direct.body.servedBy, { pod: 'dev-api-a', holder: true, forwardedBy: '' });

    // A read is answered where it lands; so is a pane's write.
    const seenBefore = a.counts.requests;

    assert.deepEqual((await ask('127.0.0.2', port, 'GET', '/whoami', { headers: PAGE })).body, { pod: 'dev-api-b' });
    const typed = await ask('127.0.0.2', port, 'POST', '/conversations/agent-1/type', { headers: PAGE, body: '{"text":"hi"}' });

    assert.deepEqual(typed.body, { typedBy: 'dev-api-b' }, 'a pane write is not one the holder makes, and carries no servedBy');
    assert.equal(a.counts.requests, seenBefore, 'the holder saw neither');

    // A caller the non-holder's gate refuses is refused there, and never passed on.
    const refused = await ask('127.0.0.2', port, 'PUT', '/workspaces/lte-pr-1/stage', { headers: { authorization: 'Bearer forged', 'x-dev-caller': CALLER }, body: '{"stage":"submitted"}' });

    assert.equal(refused.status, 401);
    assert.equal(refused.body.callerRefused, true);
    assert.equal(a.counts.requests, seenBefore);
  } finally {
    await close();
  }
});

test('the hop marker: a process without the lease never passes a write on twice; the holder serves one passed on once', async() => {
  const { port, a, b, close } = await twoProcesses();

  try {
    const twice = await ask('127.0.0.2', port, 'PUT', '/workspaces/lte-pr-1/stage', {
      headers: { ...PAGE, [WRITE_FORWARD_HOP]: 'dev-api-z' }, body: '{"stage":"submitted"}',
    });

    assert.equal(twice.status, 503);
    assert.equal(twice.headers[WRITE_FORWARD_BUSY], 'not-holder');
    assert.equal(twice.headers['retry-after'], '2');
    assert.equal(twice.body.notWritten, true);
    assert.match(twice.body.error, /dev-api-z passed this write on already/);
    assert.equal(a.counts.requests, 0, 'not passed on again');
    assert.deepEqual(b.counter.report().refused, { [STAGE]: { hop: 1 } });
    const once = await ask('127.0.0.1', port, 'PUT', '/workspaces/lte-pr-1/stage', {
      headers: { ...PAGE, [WRITE_FORWARD_HOP]: 'dev-api-z' }, body: '{"stage":"submitted"}',
    });

    assert.equal(once.status, 200);
    assert.deepEqual(once.body.servedBy, { pod: 'dev-api-a', holder: true, forwardedBy: 'dev-api-z' });
  } finally {
    await close();
  }
});

test('a holder that cannot be reached: 503 with when to send it again, and nothing written anywhere', async() => {
  const api = fakeApiserver();
  const port = await freePort();
  const disk = new Map();
  const b = await devApiLike({
    pod: 'dev-api-b', ip: '127.0.0.2', port, api, disk,
  });
  // The Lease names a process on 127.0.0.3, where nothing listens: a pod that has gone.
  const c = holderLeaseKeeper({
    call: api.call, namespace: 'dev-system', pod: 'dev-api-c', ip: '127.0.0.3',
  });

  try {
    await c.attempt();
    await b.keeper.attempt();
    const sent = await ask('127.0.0.2', port, 'PUT', '/workspaces/lte-pr-1/stage', { headers: PAGE, body: '{"stage":"submitted"}' });

    assert.equal(sent.status, 503);
    assert.equal(sent.headers['retry-after'], String(WRITE_FORWARD_RETRY_MS / 1000));
    assert.equal(sent.headers[WRITE_FORWARD_BUSY], 'unreachable');
    assert.deepEqual({ ...sent.body, error: undefined }, {
      error: undefined, retryInMs: 2_000, holder: 'dev-api-c', notWritten: true,
    });
    assert.match(sent.body.error, /dev-api-c, which holds the lease, could not be reached\. Nothing was written; send it again in 2 s\./);
    assert.deepEqual(b.writes, []);
    assert.deepEqual(b.counter.report().unreachable, { [STAGE]: 1 });
    assert.equal(b.counter.report().totals.forwarded, 0);
  } finally {
    await b.close();
  }
});

test('a holder from before step 12 is no case since step 21: no write is refused as `older-holder`', () => {
  // 0.3.795 could not read `x-dev-api-from`, so a write known only by its address was refused rather than
  // passed to it during step 12's upgrade; nothing older than step 12 runs beside a release now.
  assert.doesNotMatch(read('dev-api/write-forward.mjs'), /older-holder/);
  assert.doesNotMatch(fnOf(server, 'async function holderWrite('), /older-holder|legacy/);
});

test('the hand-over in a roll: the old holder lets go; a write sent to it comes back, and the new process takes the lease and makes it; one still landing on the old one goes to the new', async() => {
  const { port, a, b, close } = await twoProcesses();

  try {
    // b looked a moment ago, so it still names a; a stops (SIGTERM) and lets go.
    await b.keeper.target();
    await a.keeper.release();
    assert.equal(a.auto.holder, false);
    const sent = await ask('127.0.0.2', port, 'PUT', '/workspaces/lte-pr-1/stage', { headers: PAGE, body: '{"stage":"submitted"}' });

    assert.equal(sent.status, 200);
    assert.equal(sent.headers[WRITE_FORWARD_POD], 'dev-api-b');
    assert.deepEqual(sent.body.servedBy, { pod: 'dev-api-b', holder: true, forwardedBy: '' }, 'made by b once it took the lease, with the body it had read');
    assert.deepEqual(sent.body.echo.body, { stage: 'submitted' });
    assert.equal(b.keeper.holds(), true);
    assert.deepEqual(a.counter.report().refused, { [STAGE]: { hop: 1 } }, 'a refused what b passed on, as it no longer held the lease');
    // a drains: a write that still lands on it is passed to b.
    const late = await ask('127.0.0.1', port, 'PUT', '/workspaces/lte-pr-1/stage', { headers: PAGE, body: '{"stage":null}' });

    assert.equal(late.status, 200);
    assert.deepEqual(late.body.servedBy, { pod: 'dev-api-b', holder: true, forwardedBy: 'dev-api-a' });
    assert.deepEqual(a.writes, []);
    assert.deepEqual(b.writes.map((w) => w.holder), [true, true]);
  } finally {
    await close();
  }
});

test('a setup\'s token claim is granted exactly once across two processes: the one without the lease decides nothing', async() => {
  const disk = new Map();
  const record = newSetup({ repo: 'rancher/dashboard', app: 'lte-workspace' }, { name: 'lte-tok', created: true, now: 1_000 });

  setupFailed(record, 'No Rancher token works here', 2_000, { needs: 'rancher-token' });
  disk.set('lte-tok', clone(record));
  const { port, a, b, close } = await twoProcesses(disk);

  try {
    const tabs = ['aaaaaa', 'bbbbbb', 'cccccc', 'dddddd', 'eeeeee', 'ffffff', 'gggggg', 'hhhhhh'];
    const answers = await Promise.all(tabs.map((t, i) => ask(i % 2 ? '127.0.0.2' : '127.0.0.1', port, 'POST', '/workspaces/lte-tok/rancher-token/claim', { headers: PAGE, body: JSON.stringify({ by: `tab-${ t }` }) })));

    assert.ok(answers.every((r) => r.status === 200));
    assert.equal(answers.filter((r) => r.body.claimed).length, 1, 'one tab mints');
    assert.ok(answers.every((r) => r.body.servedBy.pod === 'dev-api-a' && r.body.servedBy.holder));
    assert.deepEqual(answers.filter((_, i) => i % 2).map((r) => r.body.servedBy.forwardedBy), ['dev-api-b', 'dev-api-b', 'dev-api-b', 'dev-api-b']);
    assert.equal(b.counts.loads, 0, 'b never read a setup to decide on');
    assert.equal(a.counts.saves, 1, 'the claim kept once');
    const winner = `tab-${ tabs[answers.findIndex((r) => r.body.claimed)] }`;

    assert.equal(disk.get('lte-tok').claimedBy, winner);

    // a stops; b takes the lease and goes on from the shared disk: the winner still holds it, no one else gets it.
    await a.keeper.release();
    await b.keeper.attempt();
    const again = await ask('127.0.0.2', port, 'POST', '/workspaces/lte-tok/rancher-token/claim', { headers: PAGE, body: JSON.stringify({ by: winner }) });
    const other = await ask('127.0.0.1', port, 'POST', '/workspaces/lte-tok/rancher-token/claim', { headers: PAGE, body: JSON.stringify({ by: 'tab-zzzzzz' }) });

    assert.deepEqual([again.body.claimed, again.body.servedBy.pod], [true, 'dev-api-b']);
    assert.deepEqual([other.body.claimed, other.body.servedBy.pod, other.body.servedBy.forwardedBy], [false, 'dev-api-b', 'dev-api-a']);
  } finally {
    await close();
  }
});

// ── The pieces of the forwarding ────────────────────────────────────────────────────────────────

test('the headers passed on and handed back, the 503, the stamp, the body\'s bound, and the counters', async() => {
  const sent = writeForwardHeaders({
    host: 'dev-api.dev-system.svc:8080', connection: 'keep-alive', 'transfer-encoding': 'chunked', 'content-length': '99', expect: '100-continue',
    authorization: 'Bearer t', 'x-dev-caller': 'c', 'content-type': 'application/json', range: 'bytes=0-1', [WRITE_FORWARD_HOP]: 'forged', [WRITE_FORWARD_FROM]: 'forged',
  }, { pod: 'dev-api-b', from: '::ffff:10.42.0.9', length: 12 });

  assert.deepEqual(sent, {
    authorization: 'Bearer t', 'x-dev-caller': 'c', 'content-type': 'application/json', range: 'bytes=0-1', [WRITE_FORWARD_HOP]: 'dev-api-b', [WRITE_FORWARD_FROM]: '10.42.0.9', 'content-length': '12',
  });
  assert.deepEqual(writeForwardAnswerHeaders({ 'content-type': 'application/json', connection: 'close', 'retry-after': '2', [WRITE_FORWARD_POD]: 'dev-api-a' }, 'dev-api-b'), {
    'content-type': 'application/json', 'retry-after': '2', [WRITE_FORWARD_POD]: 'dev-api-a', [WRITE_FORWARD_VIA]: 'dev-api-b',
  });
  assert.deepEqual(writeForwardBusy('Nobody holds it.', { holder: 'x' }), {
    status: 503, headers: { 'retry-after': '2', [WRITE_FORWARD_BUSY]: 'unreachable' }, body: { error: 'Nobody holds it. Nothing was written; send it again in 2 s.', retryInMs: 2_000, holder: 'x', notWritten: true },
  });
  assert.deepEqual(writeForwardServed({ a: 1 }, { pod: 'p', holder: true, hop: undefined }), { a: 1, servedBy: { pod: 'p', holder: true, forwardedBy: '' } });
  assert.deepEqual(writeForwardServed([1], { pod: 'p' }), [1], 'only a plain object is stamped');
  assert.equal(writeForwardServed(null, { pod: 'p' }), null);
  // The body: whole, or refused past its bound once it has been read to its end.
  const { Readable } = await import('node:stream');

  assert.equal((await writeForwardBody(Readable.from([Buffer.from('ab'), Buffer.from('c')]))).toString(), 'abc');
  await assert.rejects(writeForwardBody(Readable.from([Buffer.alloc(10)]), 5), (e) => e.code === 'TOO_LARGE');
  // Not reached: nothing was sent, so it may go elsewhere.
  await assert.rejects(writeForwardSend({
    request: http.request, ip: '127.0.0.3', port: await freePort(), method: 'PUT', path: '/x', headers: {}, body: Buffer.alloc(0),
  }), (e) => e.reached === false);
  const counter = writeForwardCounter(() => T0);

  counter.forwarded(STAGE, 200, 'a');
  counter.forwarded(STAGE, 200, 'a');
  counter.forwarded('POST /github/write', 409, 'a');
  counter.unreachable(STAGE, 'c');
  counter.refused(STAGE, 'hop');
  assert.deepEqual(counter.report(), {
    forwarded:   { [STAGE]: { 200: 2 }, 'POST /github/write': { 409: 1 } },
    unreachable: { [STAGE]: 1 },
    refused:     { [STAGE]: { hop: 1 } },
    totals:      { forwarded: 3, unreachable: 1, refused: 1 },
    last:        {
      route: STAGE, status: 503, to: 'c', at: new Date(T0).toISOString(),
    },
  });
});

/**
 * Every write dev-api serves, by a path it answers, and whether the holder makes it. A route added to
 * server.mjs without a line here fails the test, so each new write is decided on, not defaulted.
 */
const WRITES = [
  ['POST /conversations/refresh', true], ['POST /conversations/ring', true], ['POST /conversations', true],
  ['PATCH /conversations/agent-1', true], ['DELETE /conversations/agent-1', true],
  ['POST /conversations/agent-1/queue', true], ['DELETE /conversations/agent-1/queue', true],
  ['POST /conversations/agent-1/context', true], ['POST /conversations/agent-1/start', true], ['POST /conversations/agent-1/fork', true],
  ['POST /conversations/agent-1/rest', true],
  ['POST /conversations/agent-1/type', false], ['POST /conversations/agent-1/keys', false], ['POST /conversations/agent-1/thinking', false],
  ['PUT /prompts/review-1', true], ['DELETE /prompts/review-1', true], ['PUT /actions', true],
  ['PUT /skills/s-1', true], ['POST /skills/s-1/reset', true],
  ['POST /my-work/pr/1/upload', true], ['POST /agents/a-1/trigger', true],
  ['POST /automations/events/poll', true], ['PUT /automations/mutes', true],
  ['POST /vpn/request', true], ['POST /vpn/login', true], ['POST /vpn/logout', true], ['POST /vpn/dismiss', true],
  ['POST /github/signin/request', true], ['POST /github/signin/dismiss', true],
  // An integration something found unset, for the person's page to prompt (credential-asks.mjs): kept by the holder.
  ['POST /secrets/asks', true],
  ['POST /github/signin/login', true], ['POST /github/signin/otp', true], ['POST /github/signin/cancel', true],
  ['POST /github/signin/signout', true], ['POST /connections/check', true],
  ['POST /browser/contexts/w-1', true], ['DELETE /browser/contexts/w-1', true], ['DELETE /browser/tabs/ABC123', true],
  ['PUT /automations/team', true], ['POST /workspaces/w-1/status/refresh', true],
  ['POST /automations/runs/rabcdefghij12/stop', true], ['POST /automations/a-1/run', true], ['DELETE /automations/a-1/runs', true],
  ['PUT /automations/a-1', true], ['DELETE /automations/a-1', true],
  // Multi-user P2.9: an automation named by its owner, the holder's like the caller's own.
  ['PUT /automations/local---u-a/a-1', true], ['DELETE /automations/local---u-a/a-1', true],
  ['POST /automations/local---u-a/a-1/run', true], ['DELETE /automations/local---u-a/a-1/runs', true],
  ['POST /workspaces', true], ['PATCH /prefs/user-1', true], ['PUT /workspaces/w-1/stage', true],
  ['POST /workspaces/w-1/setup/retry', true], ['POST /workspaces/w-1/rancher-token', true], ['POST /workspaces/w-1/rancher-token/claim', true],
  ['POST /workspaces/w-1/presence', true], ['POST /workspaces/w-1/prepare', true], ['POST /workspaces/w-1/review/deepen', true], ['POST /workspaces/w-1/running', true],
  ['PUT /workspaces/w-1/role', true], ['DELETE /workspaces/w-1', true],
  ['PUT /rancher-master', true], ['DELETE /rancher-master', true],
  ['POST /tools/w-1/storybook', true], ['POST /tools/w-1/storybook/renew', true], ['DELETE /tools/w-1/storybook', true],
  ['POST /github/write', true], ['POST /github/refresh', true], ['POST /my-work/queue/refresh', true],
  ['POST /my-work/pr/1/comments', true], ['PUT /my-work/pr/1/comments/2', true], ['DELETE /my-work/pr/1/comments/2', true],
  ['POST /my-work/pr/1/reply-draft', true], ['PUT /my-work/pr/1/reply-drafts/2', true], ['DELETE /my-work/pr/1/reply-drafts/2', true],
  ['POST /my-work/pr/1/reply-drafts/send', true], ['POST /my-work/pr/1/ci/rerun', true],
  ['PUT /comment-style', true], ['POST /comment-style/check', true], ['PUT /agent-defaults', true],
  // A guided tour, saved by the agent that made it (tour-format.mjs, the my-guided-tour skill): the holder's, as every store document.
  ['PUT /tours/how-it-works', true],
  ['POST /ci/flakes', true], ['DELETE /ci/flakes/k-1', true], ['POST /ci/flakes/k-1/seen', true],
  // An ask's picks, posted by its agent (the Assistant's step 2b): written by the holder, as every store document is.
  ['POST /assistant/messages', true],
  ['POST /my-work/jira/SURE-1/recommendation', true], ['POST /my-work/jira/SURE-1/recommendation/github', true], ['PUT /my-work/jira/SURE-1/recommendation', true],
  ['POST /my-work/jira/SURE-1/recommendation/dismiss', true], ['POST /my-work/jira/SURE-1/apply', true], ['POST /my-work/jira/SURE-1/attach', true],
  ['POST /my-work/jira/SURE-1/run/triage', true], ['DELETE /my-work/jira/changes', true],
  ['POST /my-work/pr/1/review-run', true], ['POST /workspaces/w-1/address-feedback', true], ['POST /my-work/pr/1/review', true], ['POST /my-work/pr/1/review-again', true],
  // Since step 14 a review's submit, the holder's like every other write to a review document.
  ['POST /my-work/pr/o/r/1/review/submit', true],
  ['PUT /my-work/dependabot/reviews/1', true], ['DELETE /my-work/dependabot/reviews/1', true],
  ['POST /strata/notes', true], ['PUT /strata/notes/n-1', true], ['DELETE /strata/notes/n-1', true], ['POST /strata/notes/n-1/restore', true],
  // An automation's row of a table in a note (strata-table-row.mjs), the holder's like every other Strata write.
  ['PUT /strata/notes/n-1/table-row', true],
  ['POST /strata/notes/n-1/labels', true], ['DELETE /strata/notes/n-1/labels/l-1', true], ['POST /strata/notes/n-1/line-labels', true], ['POST /strata/notes/n-1/images', true],
  ['POST /strata/labels', true], ['PUT /strata/labels/l-1', true], ['DELETE /strata/labels/l-1', true],
  ['DELETE /strata/line-labels/l-1', true], ['DELETE /strata/images/i-1', true], ['POST /strata/backup', true],
  // Live dev, Phase 1: an agent's hold on the live build, made by the holder like any write.
  ['POST /live/hold/10', true],
  // Live dev, Phase 5b: an experiment's Ship pushed main; the holder's release runner takes it.
  ['POST /live/shipped', true],
  // Multi-user phase 1: a migration's plan, apply and restore (P1.2) write its record and run on one process; the
  // proof key's rotation and a ticket (P1.6a), and a tree's node_modules (P1.9a), are made by the holder like any write.
  ['POST /system/migrations/rancher-tokens/plan', true], ['POST /system/migrations/rancher-tokens/apply', true],
  ['POST /system/migrations/rancher-tokens/restore', true], ['POST /system/proof-key/rotate', true], ['POST /workspaces/w-1/proofs', true],
  ['POST /workspaces/w-1/node-modules', true], ['POST /workspaces/w-1/node-modules/template', true],
  // Multi-user P2.11: a person's own defaults, secret store and My Work layout, the holder's like every other store write.
  ['PUT /me/comment-style', true], ['PUT /me/agent-defaults', true], ['PUT /me/actions', true], ['PUT /me/prompts/review-1', true],
  ['DELETE /me/prompts/review-1', true], ['PUT /me/skills/s-1', true], ['POST /me/skills/s-1/reset', true], ['PATCH /me/secrets', true],
  ['POST /me/agent/start', true], ['POST /me/agent/restart', true], ['PUT /me/agent-credential', true],
  ['PUT /prefs/user-1/layout', true], ['DELETE /prefs/user-1/layout', true],
  // Multi-user phase 4: per-person browser start (P4.1), EC2 ranchers (P4.5), cluster default layout (P4.6), cluster settings (P4.7).
  ['POST /me/browser/start', true], ['PUT /me/ranchers/ec2', true],
  ['PUT /defaults/layout', true], ['DELETE /defaults/layout', true], ['PATCH /settings', true],
  // Multi-user phase 5: People & access API (P5.3).
  ['PUT /people/group', true], ['DELETE /people/group', true],
  ['POST /people', true], ['DELETE /people/u-1', true], ['POST /people/u-1/restore', true],
  ['POST /people/u-1/stop-agent', true], ['DELETE /people/u-1/data', true], ['DELETE /people/u-1/old-copies/secrets', true],
  ['POST /access/users', true], ['DELETE /access/users/u-1', true], ['POST /access/groups', true], ['DELETE /access/groups/g-1', true],
  // Multi-user phase 6 (P6.3, P6.4): members notifications, workspace seen, and share creation.
  ['POST /members/notify', true], ['POST /members/notifications/read', true],
  ['POST /share', true], ['POST /workspaces/w-1/seen', true],
  // Live hooks phase 2: private hooks CRUD, enable/disable/state/restore/revert/status/storage, and workspace.
  ['POST /me/hooks/workspace', true],
  ['PUT /me/hooks/h-1', true], ['DELETE /me/hooks/h-1', true],
  ['POST /me/hooks/h-1/enable', true], ['POST /me/hooks/h-1/disable', true],
  ['POST /me/hooks/h-1/state', true], ['POST /me/hooks/h-1/restore', true],
  ['POST /me/hooks/h-1/revert', true], ['POST /me/hooks/h-1/status', true],
  ['POST /me/hooks/h-1/storage', true],
  // Live hooks phase 4: admin per-person hook disable/enable.
  ['POST /people/u-1/hooks/disable', true],
  ['POST /people/u-1/hooks/h-1/disable', true],
  // Live hooks phase 5: admin stop of a person's running user tool.
  ['POST /tools/w-1/u-demo/stop', true],
];

test('the static list of the writes the holder makes, against every write route server.mjs serves', () => {
  const table = [...server.matchAll(/\['(POST|PUT|PATCH|DELETE)', \/\^([^\n]*?)\$\/,/g)].map((m) => ({ method: m[1], source: m[2], re: new RegExp(`^${ m[2] }$`) }));
  const firstMatch = (method, p) => table.find((r) => r.method === method && r.re.test(p));
  const covered = new Set();

  for (const [entry, forwarded] of WRITES) {
    const [method, p] = entry.split(' ');
    const route = firstMatch(method, p);

    assert.ok(route, `${ entry } is a route server.mjs serves`);
    assert.ok(!covered.has(route), `${ entry } stands for a route another line already does`);
    covered.add(route);
    assert.equal(writeForwardWanted(method, p), forwarded, `${ entry } ${ forwarded ? 'is made by the holder' : 'is made where it lands' }`);
  }
  assert.deepEqual(table.filter((r) => !covered.has(r)).map((r) => `${ r.method } ${ r.source }`), [], 'every write route has a line above');
  // The two writes served before the table: a pane's image, and Jira's own API, both where they land.
  assert.match(server, /const conversationImageTo = \/\^\\\/conversations\\\/[^\n]+\\\/image\$\/\.exec\(url\.pathname\);/);
  assert.match(server, /if \(url\.pathname\.startsWith\('\/jira\/'\) && \['GET', 'PUT', 'POST'\]\.includes\(req\.method\)\) \{/);
  for (const [method, p] of [['POST', '/conversations/agent-1/image'], ['POST', '/jira/rest/api/2/issue'], ['PUT', '/jira/rest/api/2/issue/SURE-1']]) {
    assert.equal(writeForwardWanted(method, p), false, `${ method } ${ p }`);
  }
  // Reads stay where they land.
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    assert.equal(writeForwardWanted(method, '/workspaces/w-1/stage'), false);
  }
  assert.equal(WRITES.filter(([, f]) => !f).length, 3);
});

test('server.mjs: the pod on every answer, the gate, then the hook before every route; the stamp on a holder\'s write; a held body read as the body', () => {
  const handler = server.slice(server.indexOf('const server = http.createServer(async(req, res) => {'), server.indexOf("server.on('upgrade',"));
  const at = (text) => {
    const i = handler.indexOf(text);

    assert.ok(i > 0, text);

    return i;
  };
  const pod = at('res.setHeader(WRITE_FORWARD_POD, AUTO_HOST);');
  const gate = at('const vouched = await callerIdentity.check(req.headers);');
  const hook = at('if (writeForwardWanted(req.method, url.pathname) && await holderWrite(req, res, url)) {\n    return;\n  }');

  assert.ok(pod < at("if (req.method === 'OPTIONS')") && gate < hook, 'the pod first; the gate before the hook, so a refused caller is never passed on');
  for (const later of ['const eventStream = ', 'const agentsApiPath = ', "if (url.pathname.startsWith('/jira/')", 'const conversationImageTo = ', 'for (const [method, pattern, handler] of routes)']) {
    assert.ok(hook < at(later), `the hook before ${ later }`);
  }
  assert.match(handler, /const answer = await callerRequest\.run\(req, \(\) => handler\(m, url, body, req\)\);\n\n\s+\/\/[^\n]+\n\s+return send\(res, 200, writeForwardWanted\(method, url\.pathname\) \? writeForwardServed\(answer, \{ pod: AUTO_HOST, holder: auto\.holder, hop: req\.headers\[WRITE_FORWARD_HOP\] \}\) : answer\);/);
  // Streams stay where they land: the upgrade has no hook.
  assert.ok(!server.slice(server.indexOf("server.on('upgrade',")).includes('holderWrite('));
  assert.match(fnOf(server, 'function readBody(req) {'), /if \(req\.devBody\) \{/);
});

// ── RBAC ────────────────────────────────────────────────────────────────────────────────────────

test('RBAC: a Role in dev-system for the one Lease, bound to dev-api, written before the source rolls it; the ClusterRole unchanged', () => {
  const api = read('api.ts');
  const ensure = api.slice(api.indexOf('export async function ensureWorkspaceApi('), api.indexOf('\n}\n', api.indexOf('export async function ensureWorkspaceApi(')));
  const role = ensure.indexOf("await ensureApiRules('rbac.authorization.k8s.io.roles', `${ namespace }/${ API_NAME }`, {");
  const binding = ensure.indexOf("await ensureApi('rbac.authorization.k8s.io.rolebindings', namespace, API_NAME, {");
  const source = ensure.indexOf('if (await ensureSourceConfigMap(base, namespace, API_NAME, labels, data)) {');

  assert.ok(role > 0 && binding > role && source > binding, 'the Role and its binding before the source and its roll');
  const roleBlock = ensure.slice(role, binding);

  assert.match(roleBlock, /kind: {7}'Role',\n\s+metadata: {3}\{ namespace, name: API_NAME, labels \},/);
  assert.match(roleBlock, /rules: {6}\[\n\s+\{\n\s+apiGroups: \['coordination\.k8s\.io'\], resourceNames: \[HOLDER_LEASE_NAME\], resources: \['leases'\], verbs: \['get', 'update'\]\n\s+\},\n\s+\{ apiGroups: \['coordination\.k8s\.io'\], resources: \['leases'\], verbs: \['create'\] \},\n\s+\],/);
  assert.match(ensure.slice(binding, source), /roleRef: {4}\{ apiGroup: 'rbac\.authorization\.k8s\.io', kind: 'Role', name: API_NAME \},\n\s+subjects: {3}\[\{ kind: 'ServiceAccount', name: API_NAME, namespace \}\],/);
  assert.match(api, /import \{ HOLDER_LEASE_NAME \} from '\.\/dev-api\/holder-lease\.mjs';/);
  // The ClusterRole names no Lease: the right reaches dev-system alone.
  const clusterRole = ensure.slice(ensure.indexOf("await ensureApiRules('rbac.authorization.k8s.io.clusterroles', API_NAME, {"), ensure.indexOf("await ensureApi('rbac.authorization.k8s.io.clusterrolebindings', null, API_NAME, {"));

  assert.ok(clusterRole.length > 1000 && !clusterRole.includes('coordination.k8s.io'));
  assert.equal((api.match(/coordination\.k8s\.io/g) || []).length, 2, 'two rules, nowhere else');
  // The Deployment's strategy is what the overlap is built for: one replica, a surge of one, none unavailable.
  assert.match(api, /strategy: \{ type: 'RollingUpdate', rollingUpdate: \{ maxUnavailable: 0, maxSurge: 1 \} \},/);
});

// ── Sizes ───────────────────────────────────────────────────────────────────────────────────────

test('the size budgets hold: dev-api as sent, grown by step 12\'s pieces; the aggregator untouched', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  // Step 12 did not touch it; step 13's PATCH in place of C4a's PUT on the preferences' entry adds two bytes,
  // and step 14 the review's keyed paths and its submit (STEP14_AGGREGATOR).
  assert.ok(agg - STEP14_AGGREGATOR - AFTER_P5B_AGGREGATOR - 91_358 <= 2, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  const devSource = devApiSource();
  const share = step12Share(devSource);

  assert.ok(share > 15_000 && share < 24_000, `step 12's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= STEP11_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it step 12's`);
  for (const name of ['function holderLeaseKeeper(', 'function writeForwardSend(', 'async function holderWrite(', 'function holderTook(', 'function holderLost(why) {']) {
    assert.ok(devSource.includes(name), name);
  }
  assert.ok(!devSource.includes('releaseAutoLease'));
});
