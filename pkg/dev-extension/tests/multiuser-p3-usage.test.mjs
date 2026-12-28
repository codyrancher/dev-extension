// Multi-user phase 3, P3.7 (designs/multi-user/phase3-plan.md, 2.6's last bullet): each person's plan usage is their own
// pod's. The meter execs plan-usage.mjs into the caller's pod (agentPodOf) and never into a stopped one, keeps each
// person's reading in `dev-u-<id>/plan-usage`, serves a stopped pod's last reading with `staleSince`, and GET
// /system/health's `cli` is the caller's own. dev-system/dev-plan-usage is neither read nor written. Cost comes from
// each pod's own listing, so a pod's `<pane>.cost.json` is counted once, as its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { personPodNamespace } from '../dev-api/person-pod.mjs';
import { personIdNamespace } from '../person-id.mjs';
import { systemHealthForCaller, systemHealthCli } from '../dev-api/system-health.mjs';
import { agentsListingMerge } from '../dev-api/agents-listing.mjs';
import { workspaceCostsByCli } from '../dev-api/workspace-cost-events.mjs';
import { k8sUpsertConfigMap } from '../dev-api/k8s-upsert.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** The top-level text from the line starting `from` to the end of the line starting `to`. */
function span(from, to) {
  const start = server.indexOf(`\n${ from }`) + 1;
  const last = server.indexOf(`\n${ to }`, start - 1) + 1;

  assert.ok(start > 0 && last >= start, `server.mjs has ${ from } … ${ to }`);

  return server.slice(start, server.indexOf('\n', last) + 1);
}

/** A GET route's entry, `['GET', /^…$/, handler, class]`, as written in the routes list. */
function route(pattern) {
  const start = server.indexOf(`['GET', /^${ pattern }$/, `);
  const end = server.slice(start).search(/, '[a-z]+'\],\n/);

  assert.ok(start >= 0 && end > 0, `server.mjs routes GET ${ pattern }`);

  return server.slice(start, start + end + server.slice(start + end).indexOf(']') + 1);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const A = {
  owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent', adoptedBy: 'person-adopt', state: 'active',
};
const C = {
  owner: 'local---u-c', userId: 'u-c', agentPod: '', state: 'active',
};
const week = (percent) => ({ percent, resetsAt: '2026-12-14T00:00:00Z' });
const reading = (percent, at, claude = {}) => ({
  claude: {
    week: week(percent), plan: 'max', account: `${ percent }@example.test`, ...claude,
  },
  at,
});

/**
 * dev-api's plan meter over a fake cluster: ConfigMaps by path, pods by namespace (`running`), and what each pod's
 * plan-usage.mjs prints (`prints`). `saved` is the ConfigMaps a restart would read back.
 */
function rig({ saved = {} } = {}) {
  const maps = new Map(Object.entries(saved));
  const running = new Map();
  /** Pods this process has not looked at yet: down is only what it takes them for. */
  const guesses = new Set();
  const prints = new Map();
  const execs = [];
  const writes = [];
  const clock = { t: Date.parse('2026-12-11T10:00:00Z') };
  const fail = (status) => Promise.reject(Object.assign(new Error(String(status)), { status }));
  const k8s = async(p, opts = {}) => {
    const method = opts.method || 'GET';

    if (method === 'GET') {
      return clock.down ? fail(503) : maps.has(p) ? structuredClone(maps.get(p)) : fail(404);
    }
    const body = JSON.parse(opts.body);
    const at = method === 'POST' ? `${ p }/${ body.metadata.name }` : p;

    if (method === 'PUT' && !maps.has(at)) {
      return fail(404);
    }
    writes.push(at);
    maps.set(at, body);

    return body;
  };
  const pod = (namespace) => ({ metadata: { namespace, name: namespace === 'dev-agents' ? 'agent' : 'agent-5f7c9-x2x' } });
  const stubs = {
    Date:                { now: () => clock.t, parse: (s) => Date.parse(s) },
    k8s,
    personPodNamespace,
    personIdNamespace,
    agentPlacesAdopted,
    agentGate:           { enter: async() => {} },
    personPodRunningNow: (namespace) => running.get(namespace) ?? true,
    personPodRunning:    { get: (namespace) => ({ guess: guesses.has(namespace) }) },
    agentPodIn:          async(namespace) => (running.get(namespace) === false ? fail(404) : pod(namespace)),
    agentPod:            async() => pod('dev-agents'),
    podExec:             async(namespace) => {
      execs.push(namespace);
      if (!prints.has(namespace)) {
        throw new Error('exec failed');
      }

      return `noise\n${ JSON.stringify(prints.get(namespace)) }\n`;
    },
    AGENT_CONTAINER: 'agent',
    k8sUpsertConfigMap,
  };
  const code = [
    span('const PLAN_USAGE_MAP', 'const planUsages'), span('const PLAN_USAGE_NONE', '};'),
    slice('agentPodNamespaceOf'), slice('agentPodOf'), slice('planUsageFor'), slice('planUsageLoad'), slice('planUsageSave'), slice('readPlanUsage'),
  ].join('\n');
  const meter = built(stubs, code, ['planUsageFor']);
  const people = { [A.owner]: A, [C.owner]: C };
  const health = { attention: 2, cli: systemHealthCli(null), services: {} };
  const routes = built({
    planUsageFor:         meter.planUsageFor,
    personOf:             async(req) => people[req.owner] || null,
    systemHealth:         { get: async() => health },
    systemHealthForCaller,
    systemHealthCli,
    capacity:             { health: () => ({}) },
  }, `const routes = [${ route('\\/system\\/usage') }, ${ route('\\/me\\/usage') }, ${ route('\\/system\\/health') }];`, ['routes']).routes;
  const get = async(who, p) => {
    const [, , handler] = routes.find(([, re]) => re.test(p));

    return handler('GET', new URL(`http://dev-api${ p }`), null, { owner: who.owner });
  };

  return {
    maps, running, guesses, prints, execs, writes, clock, get, ...meter,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const mapOf = (namespace) => `/api/v1/namespaces/${ namespace }/configmaps/plan-usage`;

test('C\'s usage is read in C\'s own pod and never holds A\'s; each is kept in its own namespace, none in dev-system', async() => {
  const r = rig();

  r.prints.set('dev-agents', reading(71, '2026-12-11T09:59:00Z'));
  r.prints.set('dev-u-u-c', reading(12, '2026-12-11T09:59:30Z'));

  const a = await r.get(A, '/me/usage');
  const c = await r.get(C, '/me/usage');

  assert.equal(a.claude.week.percent, 71, 'the adopted person\'s from the pod they had before');
  assert.equal(c.claude.week.percent, 12, 'C\'s from dev-u-u-c');
  assert.deepEqual(Object.keys(c).sort(), ['claude', 'cli', 'staleSince'], 'agy absent until it has been read');
  assert.equal(c.staleSince, '');
  assert.deepEqual(r.execs, ['dev-agents', 'dev-u-u-c'], 'each read in its own person\'s pod');
  await settle();
  assert.deepEqual(r.writes.sort(), [mapOf('dev-u-u-a'), mapOf('dev-u-u-c')], 'each in its own namespace, the adopted person\'s too');
  assert.equal(JSON.parse(r.maps.get(mapOf('dev-u-u-c')).data['usage.json']).claude.week.percent, 12);
  assert.equal(r.maps.get(mapOf('dev-u-u-c')).metadata.labels['dev.rancher.io/owner'], C.owner, 'labeled theirs');
  assert.ok(![...r.maps.keys()].some((k) => k.includes('dev-plan-usage')), 'the old shared reading is not written');
  // GET /system/usage answers the caller's own too, in its old shape.
  assert.equal((await r.get(C, '/system/usage')).claude.week.percent, 12);
  assert.equal((await r.get(A, '/system/usage')).claude.week.percent, 71);
  // A person whose pod cannot be read yet gets nothing, not somebody else's.
  const fresh = rig();

  fresh.prints.set('dev-agents', reading(71, '2026-12-11T09:59:00Z'));
  await fresh.get(A, '/me/usage');
  const none = await fresh.get(C, '/me/usage');

  assert.equal(none.claude, null);
  assert.equal((await fresh.get(C, '/system/usage')).ok, false);
  // Nobody's caller reads nothing and execs nothing.
  const execs = fresh.execs.length;

  assert.equal((await fresh.get({ owner: '' }, '/me/usage')).claude, null);
  assert.equal(fresh.execs.length, execs);
});

test('a stopped pod is never exec\'d into, and its last reading is served with staleSince, also after a restart', async() => {
  const r = rig();

  r.prints.set('dev-u-u-c', reading(40, '2026-12-11T09:58:00Z'));
  assert.equal((await r.get(C, '/me/usage')).staleSince, '');
  r.running.set('dev-u-u-c', false);
  r.clock.t += 10 * 60_000;
  const stopped = await r.get(C, '/me/usage');

  assert.equal(stopped.claude.week.percent, 40, 'the last reading');
  assert.equal(stopped.staleSince, '2026-12-11T09:58:00Z', 'when it was taken');
  assert.equal((await r.get(C, '/system/usage')).staleSince, '2026-12-11T09:58:00Z');
  assert.deepEqual(r.execs, ['dev-u-u-c'], 'nothing exec\'d while stopped');
  // Running again: read again, and current.
  r.running.set('dev-u-u-c', true);
  r.prints.set('dev-u-u-c', reading(44, '2026-12-11T10:10:00Z'));
  await r.get(C, '/me/usage');
  await settle();
  const after = await r.get(C, '/me/usage');

  assert.equal(after.claude.week.percent, 44);
  assert.equal(after.staleSince, '');
  // A restarted dev-api reads it back from C's namespace, and execs nothing into the stopped pod.
  const again = rig({ saved: { [mapOf('dev-u-u-c')]: { data: { 'usage.json': JSON.stringify({ ...reading(44, '2026-12-11T10:10:00Z'), ok: true }) } } } });

  again.running.set('dev-u-u-c', false);
  // One read that failed is not a person with no reading.
  again.clock.down = true;
  assert.equal((await again.get(C, '/me/usage')).claude, null);
  again.clock.down = false;
  const back = await again.get(C, '/me/usage');

  assert.equal(back.claude.week.percent, 44);
  assert.equal(back.staleSince, '2026-12-11T10:10:00Z');
  assert.deepEqual(again.execs, []);
});

test('/system/health\'s cli is the caller\'s own: A\'s Claude step stays open while C is signed in, and health execs nothing', async() => {
  const r = rig();

  r.prints.set('dev-agents', reading(71, '2026-12-11T09:59:00Z', { week: null, error: 'not signed in' }));
  r.prints.set('dev-u-u-c', reading(12, '2026-12-11T09:59:30Z'));
  await r.get(A, '/me/usage');
  await r.get(C, '/me/usage');
  // Both old enough that a meter's read would read again: health still does not.
  r.clock.t += 10 * 60_000;
  const execs = r.execs.length;
  const a = await r.get(A, '/system/health');
  const c = await r.get(C, '/system/health');

  assert.equal(a.cli.claude.state, 'signed-out', 'A\'s login, read in A\'s pod');
  assert.equal(c.cli.claude.state, 'signed-in', 'C\'s, in C\'s');
  assert.equal(c.cli.claude.account, '12@example.test');
  assert.equal(a.attention, 3, 'A\'s signed-out Claude counts for A');
  assert.equal(c.attention, 2, 'and not for C');
  assert.equal(r.execs.length, execs, 'health never execs into a pod');
  // N=44: the same `cli` on /me/usage, which the drawer's sign-in reads for someone who is not an administrator.
  assert.deepEqual((await r.get(C, '/me/usage')).cli, c.cli);
  assert.equal((await r.get(A, '/me/usage')).cli.claude.state, 'signed-out');
  // A caller nobody has read yet: unknown, not anyone else's.
  const fresh = rig();

  fresh.prints.set('dev-agents', reading(71, '2026-12-11T09:59:00Z'));
  await fresh.get(A, '/me/usage');
  const before = fresh.execs.length;

  assert.equal((await fresh.get(C, '/system/health')).cli.claude.state, 'unknown');
  assert.equal(fresh.execs.length, before);
});

test('a person whose agent has never run: known to have none, which is not a read that failed, and no attention', async() => {
  const r = rig();

  r.running.set('dev-u-u-c', false);
  const health = await r.get(C, '/system/health');

  assert.deepEqual([health.cli.claude.state, health.cli.claude.none], ['unknown', true]);
  assert.equal(health.attention, 2);
  const mine = await r.get(C, '/me/usage');

  assert.deepEqual([mine.claude, mine.staleSince, mine.cli.claude.none], [null, '', true]);
  assert.deepEqual(await r.get(C, '/system/usage'), {
    claude: null, agy: null, at: '', ok: false, none: true,
  }, 'as nobody read, for the meters');
  assert.deepEqual(r.execs, []);
  // Not said of a pod this process has not looked at, of one that is up, or while what was kept could not be read.
  const other = rig();

  other.running.set('dev-u-u-c', false);
  other.guesses.add('dev-u-u-c');
  assert.equal((await other.get(C, '/system/health')).cli.claude.none, undefined);
  other.guesses.clear();
  other.running.set('dev-u-u-c', true);
  assert.equal((await other.get(C, '/system/health')).cli.claude.none, undefined);
  const down = rig();

  down.running.set('dev-u-u-c', false);
  down.clock.down = true;
  assert.equal((await down.get(C, '/system/health')).cli.claude.none, undefined);
});

test('cost is each pod\'s own: two pods\' panes of the same id both count, a stopped pod\'s too', () => {
  const pane = (cost) => ({
    conversations: new Map([['c-one', {
      id: 'c-one', workspace: 'ws-one', state: 'idle', cost,
    }]]),
  });
  const merged = agentsListingMerge([
    { owner: A.owner, held: pane(1.5), adopted: true },
    { owner: C.owner, held: pane(2), running: false },
  ]);
  // As the fold keeps them: one row per key.
  const items = Object.values(Object.fromEntries(merged.map((row) => [row.key, row])));

  assert.deepEqual(workspaceCostsByCli(items).get('ws-one'), { total: 3.5, claude: 3.5, agy: 0 });
});
