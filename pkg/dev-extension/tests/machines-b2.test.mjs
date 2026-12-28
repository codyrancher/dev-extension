// Machines, plan step B2 (designs/machines/p1-plan.md; spec M11, T6, X1): dev-api's half. The list overlays what
// agents-api noticed on its own (GET /machines/states) when it is newer than the last check, and only from an
// agents-api that says it has machines; a machine workspace's terminal tabs are kept in its record, for every browser;
// a tab's socket is the caller's own, relayed to agents-api's /machines/terminal; and the routes are on every list that
// holds the person's routes (the aggregator's writes and streams, the page's admin hold, the OpenAPI spec).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  machinesService, machinesState, machinesList, machinesRunning, machinesSignedOut, MACHINES_ROUTES, MACHINES_FEATURE, MACHINES_PANES_FEATURE,
  MACHINES_TERMINALS_MAX, MACHINES_AGENT_MS,
} from '../dev-api/machines.mjs';
import { AGENTS_API_WRITE_MS } from '../dev-api/agents-api.mjs';
import { machineActions } from '../machine-words.mjs';
import { routeStatusOf } from '../dev-api/route-status.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { UI_AGG_STREAM_ROUTES, uiAggStreamRefusal } from '../ui-aggregator-api/streams.mjs';
import { UI_AGG_STREAM_KINDS, uiAggStreamUrl } from '../ui-aggregator-stream.mjs';
import { personRoute, PERSON_ROUTES } from '../admin-hold.mjs';
import { OPENAPI } from '../dev-api/openapi.mjs';
import { socketAskSegment, socketAskParams } from '../socket-ask.mjs';
import { MU_P3_USER_ROUTES } from './mu-p3-user-routes.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

function slice(name, src = server) {
  const start = src.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = src.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `no ${ name }`);

  return src.slice(start, end + 2);
}

const A = 'u-a1';
const B = 'u-b2';
const FP = `SHA256:${ 'Q'.repeat(43) }`;
const OFFERED = `SHA256:${ 'R'.repeat(43) }`;
const ADD = {
  name: 'home-server', host: 'sshd.machine-test.svc.cluster.local', user: 'dev', signIn: 'key',
};

/**
 * ConfigMaps with resourceVersions: a merge patch that names an older one is a 409, as the apiserver answers it, so two
 * writes of one record that crossed are seen.
 */
function cluster() {
  const store = new Map();
  let version = 0;
  const calls = [];
  const gone = (p) => Object.assign(new Error(`configmaps "${ p }" not found`), { status: 404 });
  const k8s = async(p, init = {}) => {
    const method = init.method || 'GET';
    let m;

    calls.push({ path: p, method, body: init.body });
    if ((m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\?labelSelector=(.+)$/.exec(p))) {
      const [key, value] = decodeURIComponent(m[2]).split('=');

      return { items: [...store.values()].filter((c) => c.metadata.namespace === m[1] && c.metadata.labels?.[key] === value).map((c) => structuredClone(c)) };
    }
    if ((m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps$/.exec(p)) && method === 'POST') {
      const body = JSON.parse(init.body);
      const at = `${ m[1] }/${ body.metadata.name }`;

      if (store.has(at)) {
        throw Object.assign(new Error('already exists'), { status: 409 });
      }
      body.metadata.resourceVersion = String(++version);
      store.set(at, body);

      return structuredClone(body);
    }
    m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/?]+)$/.exec(p);
    assert.ok(m, `a path this cluster serves: ${ method } ${ p }`);
    const at = `${ m[1] }/${ m[2] }`;

    if (!store.has(at)) {
      throw gone(m[2]);
    }
    const record = store.get(at);

    if (method === 'GET') {
      return structuredClone(record);
    }
    if (method === 'PATCH') {
      const patch = JSON.parse(init.body);
      const asked = patch.metadata?.resourceVersion;

      if (asked !== undefined && asked !== record.metadata.resourceVersion) {
        throw Object.assign(new Error('the object has been modified'), { status: 409 });
      }
      record.data = { ...record.data, ...patch.data };
      record.metadata.resourceVersion = String(++version);

      return structuredClone(record);
    }
    if (method === 'DELETE') {
      store.delete(at);

      return {};
    }
    throw new Error(`${ method } ${ p }`);
  };

  return { store, calls, k8s };
}

/** A person's agents-api: `write`, `call` and `hasFeature`, as agents-api.mjs's client is used, recorded. */
function pod({
  features = [MACHINES_FEATURE], states = () => ({ states: {} }), check = { state: 'connected', detail: {}, tools: { tmux: '3.3a' } }, panes = () => ({ panes: {} }),
} = {}) {
  const writes = [];
  const reads = [];
  const client = {
    hasFeature: (name) => features.includes(name),
    async call(p, opts) {
      reads.push([p, opts]);
      if (p !== '/machines/states') {
        throw new Error(`no ${ p }`);
      }

      return states();
    },
    async write(p, body) {
      writes.push([p, structuredClone(body)]);
      switch (p) {
      case '/machines/key': return { publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample workbench-${ body.id }` };
      case '/machines/scan': return { type: 'ssh-ed25519', key: 'AAAAC3NzaC1lZDI1NTE5AAAAIHost', fingerprint: FP };
      case '/machines/pin': return { pinned: true };
      case '/machines/check': return check;
      case '/machines/password': return null;
      case '/machines/use-key': return { accepted: true };
      case '/machines/folder': return { folder: body.folder.replace(/^~/, '/home/dev') };
      case '/machines/terminal-end': return { ended: true };
      case '/machines/remove': return { removed: true };
      case '/machines/terminal-panes': return panes(body);
      default: throw new Error(`no ${ p }`);
      }
    },
  };

  return {
    writes, reads, client, agents: () => client,
  };
}

let ids = 0;
const nextId = () => `t${ String(++ids).padStart(9, '0') }`;

/** The service over one cluster, a clock that moves when asked, and a pod for each person. */
function rig(opts = {}) {
  const c = cluster();
  const clock = { at: Date.parse('2026-12-20T12:00:00.000Z') };
  const service = machinesService({ k8s: c.k8s, randomId: nextId, now: () => new Date(clock.at).toISOString() });
  const pods = { [A]: pod(opts.pod), [B]: pod() };
  const who = (userId) => ({ userId, agents: pods[userId].agents });

  return {
    ...c, service, pods, who, clock, tick: (ms = 1_000) => {
      clock.at += ms;
    },
  };
}

/** A's machine, pinned and checked connected at the rig's clock, and a workspace on it. */
async function connected(r, asked = ADD) {
  const { machine } = await r.service.add(r.who(A), asked);

  await r.service.pin(r.who(A), machine.id, { fingerprint: FP });
  r.tick();
  await r.service.check(r.who(A), machine.id);
  await r.service.workspaceAdd(r.who(A), machine.id, { name: asked.name, folder: `~/${ asked.name }` });

  return machine;
}

const iso = (r, ms = 0) => new Date(r.clock.at + ms).toISOString();

async function refused(promise, status, words) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.status, status, e.message);
    if (words) {
      assert.match(e.message, words);
    }

    return true;
  });
}

// ── Adding one ───────────────────────────────────────────────────────────────────────────────────────────────────

test('a second machine of one name is refused, 409 in the sheet\'s words; another person\'s of that name is no matter', async() => {
  const r = rig();

  await r.service.add(r.who(A), ADD);
  const writes = r.pods[A].writes.length;

  await refused(r.service.add(r.who(A), { ...ADD, host: 'other.machine-test.svc.cluster.local' }), 409, /^You already have a machine called home-server\.$/);
  assert.equal(r.pods[A].writes.length, writes, 'no key is made for it');
  assert.equal((await r.service.list(r.who(A))).machines.length, 1);
  assert.equal((await r.service.list(r.who(A))).machines[0].made, '2026-12-20T12:00:00.000Z', 'with when it was added, which orders the footer');
  await r.service.add(r.who(B), ADD);
  await r.service.add(r.who(A), { ...ADD, name: 'home-server-2' });
  assert.deepEqual((await r.service.list(r.who(A))).machines.map((m) => m.name).sort(), ['home-server', 'home-server-2']);
});

test('a machine the agent pod cannot reach for its key is a 502 in section 1\'s words, for Add a machine to say as it is', async() => {
  const r = rig();
  const { machine } = await r.service.add(r.who(A), ADD);
  const client = r.pods[A].client;
  const write = client.write;
  // agents-api's own refusal (machine-ssh.mjs): a 422 with `unreachable` and its `why`, as its client throws it.
  const unreachable = (why) => Object.assign(new Error(`${ ADD.host }:22 offered no host key.`), { status: 422, answer: { error: 'x', unreachable: true, why } });
  let refusal = null;

  client.write = async(p, body) => {
    if (p === '/machines/scan' && refusal) {
      throw refusal;
    }

    return write(p, body);
  };
  for (const [why, words] of [['timeout', `No answer from ${ ADD.host }: timed out.`], ['name', `${ ADD.host } was not found.`], ['refused', `${ ADD.host } refused the connection on port 22.`], ['', `No answer from ${ ADD.host }.`]]) {
    refusal = unreachable(why);
    await refused(r.service.scan(r.who(A), machine.id), 502, new RegExp(`^${ words.replace(/\./g, '\\.') }$`));
    await refused(r.service.pin(r.who(A), machine.id, { fingerprint: FP }), 502, new RegExp(`^${ words.replace(/\./g, '\\.') }$`));
  }
  refusal = Object.assign(new Error('The agent pod is restarting.'), { status: 503 });
  // Any other failure is passed on as it was, and so is a refusal that is no unreachable machine.
  await refused(r.service.scan(r.who(A), machine.id), 503, /^The agent pod is restarting\.$/);
  refusal = Object.assign(new Error('Bad port.'), { status: 422, answer: { error: 'Bad port.' } });
  await refused(r.service.scan(r.who(A), machine.id), 422, /^Bad port\.$/);
  refusal = Object.assign(new Error('Bad port.'), { status: 422, answer: { error: 'Bad port.', unreachable: 'yes', why: 'timeout' } });
  await refused(r.service.scan(r.who(A), machine.id), 422, /^Bad port\.$/);
  refusal = null;
  assert.deepEqual(await r.service.scan(r.who(A), machine.id), { type: 'ssh-ed25519', fingerprint: FP, os: '' });
  assert.equal(r.pods[A].writes.filter(([p]) => p === '/machines/pin').length, 0, 'nothing pinned while it could not be reached');
});

test('dev-api waits on each machine write as long as agents-api gives it, and 5 s more; the page longer still', async() => {
  const agentsApi = read('seed/agent/state-api.mjs');
  const ms = (text) => Number(text.replace(/_/g, ''));
  const given = Object.fromEntries([...agentsApi.matchAll(/^ {2}\['(\/machines\/[a-z-]+)', machineWrite\('\w+'\)(?:, \{ timeoutMs: ([\d_]+) \})?\],$/gm)]
    .map(([, route, time]) => [route, time ? ms(time) : 0]));
  const requestMs = ms(/^const REQUEST_TIMEOUT_MS = ([\d_]+);$/m.exec(agentsApi)[1]);

  assert.ok(Object.keys(given).length >= 9, 'agents-api\'s machine writes, read from its table');
  assert.ok(AGENTS_API_WRITE_MS > requestMs, 'a route with no time of its own is under dev-api\'s usual wait');
  for (const [route, time] of Object.entries(given)) {
    assert.equal(MACHINES_AGENT_MS[route], time > requestMs ? time + 5_000 : undefined, route);
  }
  assert.deepEqual(Object.keys(MACHINES_AGENT_MS).filter((route) => !(route in given)), [], 'no wait for a route agents-api does not serve');

  // Each write is made with its wait: every route the service calls, through its one helper.
  const r = rig({ pod: { features: [MACHINES_FEATURE, MACHINES_PANES_FEATURE] } });
  const client = r.pods[A].client;
  const write = client.write;
  const waited = [];

  client.write = async(p, body, opts) => {
    waited.push([p, opts?.timeoutMs]);

    return write(p, body);
  };
  const machine = await connected(r);
  const { terminal } = await r.service.terminalAdd(r.who(A), ADD.name);

  await r.service.workspaceGet(r.who(A), ADD.name);
  await r.service.terminalRemove(r.who(A), ADD.name, terminal.tab);
  const { machine: typed } = await r.service.add(r.who(A), { ...ADD, name: 'typed', signIn: 'password' });

  await r.service.pin(r.who(A), typed.id, { fingerprint: FP });
  await r.service.password(r.who(A), typed.id, { password: 'x' });
  await r.service.check(r.who(A), typed.id);
  await r.service.useKey(r.who(A), typed.id);
  await r.service.remove(r.who(A), machine.id);
  assert.deepEqual([...new Set(waited.map(([p]) => p))].sort(), Object.keys(given).sort(), 'every machine write agents-api serves');
  for (const [p, time] of waited) {
    assert.equal(time, MACHINES_AGENT_MS[p], p);
  }
  assert.equal((read('dev-api/machines.mjs').match(/\.write\(/g) || []).length, 1, 'no write but the helper\'s');

  // The page waits on the route that makes each longer than dev-api does, under the 60 s a request through Rancher gets.
  const page = read('machines-api.ts');
  const pageMs = (route) => ms(new RegExp(`/me/machines/\\$\\{ encodeURIComponent\\(id\\) \\}${ route }\`, \\{[^\\n]*timeoutMs: ([\\d_]+) \\}`).exec(page)[1]);

  for (const [route, waits] of [
    ['/scan', ['/machines/scan']], ['/pin', ['/machines/scan']], ['/check', ['/machines/check']], ['/use-key', ['/machines/use-key']], ['/workspaces', ['/machines/folder']], ['', ['/machines/remove']],
  ]) {
    for (const wait of waits) {
      assert.ok(pageMs(route) > MACHINES_AGENT_MS[wait] && pageMs(route) <= 60_000, `${ route || 'remove' }: ${ pageMs(route) }`);
    }
  }
});

// ── The overlay (M11) ─────────────────────────────────────────────────────────────────────────────────────────────

test('a state agents-api noticed on its own reaches the list, and the workspace, with no check (M11)', async() => {
  let states = { states: {} };
  const r = rig({ pod: { states: () => states } });
  const machine = await connected(r);
  const checks = () => r.pods[A].writes.filter(([p]) => p === '/machines/check').length;
  const before = checks();

  states = { states: { [machine.id]: { state: 'unreachable', detail: { why: 'timeout' }, since: iso(r, 5_000) } } };
  const { machines: [listed] } = await r.service.list(r.who(A));

  assert.deepEqual([listed.state, listed.detail], ['unreachable', { why: 'timeout' }]);
  assert.equal(checks(), before, 'nothing connected: the list only asked');
  assert.deepEqual(r.pods[A].reads.at(-1), ['/machines/states', { timeoutMs: 3_000 }], 'asked briefly, as the footer reads it often');
  const read = await r.service.workspaceGet(r.who(A), ADD.name);

  assert.deepEqual([read.machine.state, read.machine.detail], ['unreachable', { why: 'timeout' }], 'the workspace page says the same');

  // The retry got through: agents-api says connected again, after the drop it noticed.
  states = { states: { [machine.id]: { state: 'connected', detail: {}, since: iso(r, 9_000) } } };
  assert.equal((await r.service.list(r.who(A))).machines[0].state, 'connected');
});

test('C3: the CLIs agents-api says are signed out on a machine reach the list and its workspace, whatever the check says', async() => {
  let states = { states: {} };
  const r = rig({ pod: { states: () => states } });
  const machine = await connected(r);
  const said = async() => {
    const [listed] = (await r.service.list(r.who(A))).machines;
    const read = await r.service.workspaceGet(r.who(A), ADD.name);

    assert.deepEqual(read.machine.signedOut, listed.signedOut, 'the workspace page says the same as the list');

    return [listed.state, listed.signedOut];
  };

  assert.deepEqual(await said(), ['connected', []], 'none said: none signed out');
  states = { states: { [machine.id]: { state: 'connected', detail: {}, since: iso(r, 5_000), signedOut: ['claude'] } } };
  assert.deepEqual(await said(), ['connected', ['claude']], 'still connected: a sign-in is not a connection state');
  // A state older than the check is not taken, and the CLI's sign-in is still the machine's.
  states = { states: { [machine.id]: { state: 'unreachable', detail: {}, since: iso(r, -5_000), signedOut: ['agy', 'claude'] } } };
  assert.deepEqual(await said(), ['connected', ['claude', 'agy']], 'in the + New order');
  states = { states: { [machine.id]: { state: 'connected', detail: {}, since: iso(r, 5_000) } } };
  assert.deepEqual(await said(), ['connected', []], 'a turn that went through cleared it');

  assert.deepEqual(machinesSignedOut({ signedOut: ['bash', 'claude', 'toString', 'claude', 'agy '] }), ['claude'], 'only the CLIs a chat runs, once each');
  for (const live of [null, {}, { signedOut: 'claude' }, { signedOut: { claude: true } }]) {
    assert.deepEqual(machinesSignedOut(live), [], JSON.stringify(live));
  }
});

test('the newer of the two wins: a state from before the last check, or before the pin, is not this machine\'s now', async() => {
  let live = null;
  const r = rig({ pod: { states: () => ({ states: live ? { [live.id]: live.said } : {} }) } });
  const machine = await connected(r);
  const checkedAt = iso(r);
  const listed = async() => (await r.service.list(r.who(A))).machines[0];

  live = { id: machine.id, said: { state: 'unreachable', detail: {}, since: checkedAt } };
  assert.equal((await listed()).state, 'connected', 'begun at the check\'s own moment: the check is as new');
  live.said.since = new Date(Date.parse(checkedAt) - 1).toISOString();
  assert.equal((await listed()).state, 'connected', 'begun before the check');
  live.said.since = new Date(Date.parse(checkedAt) + 1).toISOString();
  assert.equal((await listed()).state, 'unreachable', 'begun after it');

  // Pinned again (the person trusted a new key): the check is cleared, and a state from before the new pin is the old key's.
  r.tick(60_000);
  await r.service.pin(r.who(A), machine.id, { fingerprint: FP });
  live.said = { state: 'host-key-changed', detail: { offered: OFFERED }, since: iso(r, -1) };
  assert.equal((await listed()).state, 'new', 'before the new pin: not said, and the new pin is still to finish');
  live.said.since = iso(r, 1);
  assert.equal((await listed()).state, 'host-key-changed', 'after it');
});

test('the overlay never unpins, never invents a state, and reads nothing it cannot use', async() => {
  let states = {};
  const r = rig({ pod: { states: () => states } });
  const { machine: fresh } = await r.service.add(r.who(A), { ...ADD, name: 'fresh' });
  const later = iso(r, 60_000);

  states = { states: { [fresh.id]: { state: 'connected', detail: {}, since: later } } };
  assert.equal((await r.service.list(r.who(A))).machines[0].state, 'new', 'not pinned: new, whatever agents-api says');
  const machine = await connected(r);
  const at = (said) => {
    states = said;

    return r.service.list(r.who(A)).then((answer) => answer.machines.find((m) => m.id === machine.id));
  };

  for (const odd of [
    { states: { [machine.id]: { state: 'new', since: later } } },
    { states: { [machine.id]: { state: 'gone', since: later } } },
    { states: { [machine.id]: { state: 'unreachable', since: 'yesterday' } } },
    { states: { [machine.id]: { state: 'unreachable' } } },
    { states: [{ state: 'unreachable', since: later }] },
    { states: 'unreachable' },
    null,
  ]) {
    assert.equal((await at(odd)).state, 'connected', JSON.stringify(odd));
  }
  const kept = await at({ states: { [machine.id]: { state: 'unreachable', detail: { why: 'refused', __proto__: 'x', n: 'y'.repeat(400) }, since: later } } });

  assert.deepEqual(kept.detail, { why: 'refused', n: 'y'.repeat(300) }, 'the detail checked as a check\'s is');
});

test('only an agents-api that says it has machines is asked, and one that cannot answer leaves the list as the records say', async() => {
  const old = rig({ pod: { features: ['warm'], states: () => assert.fail('asked an agents-api without machines') } });

  await connected(old);
  assert.equal((await old.service.list(old.who(A))).machines[0].state, 'connected');
  assert.equal((await old.service.workspaceGet(old.who(A), ADD.name)).machine.state, 'connected');
  assert.deepEqual(old.pods[A].reads, [], 'a route it lacks is a 404, which agents-api.mjs restarts it for');

  const down = rig({
    pod: {
      states: () => {
        throw Object.assign(new Error('agents-api: not answering'), { status: 503 });
      },
    },
  });

  await connected(down);
  assert.equal((await down.service.list(down.who(A))).machines[0].state, 'connected', 'a failed read is no failed list');

  const none = rig();

  assert.deepEqual(await none.service.list(none.who(A)), { machines: [] });
  assert.deepEqual(none.pods[A].reads, [], 'no machine, nothing to ask');
  assert.equal(MACHINES_FEATURE, 'machines');
});

test('an automatic try keeps a machine unreachable: dev-api says connecting only before a first check (review 10042, d)', () => {
  const pinned = { at: '2026-12-20T12:00:00Z' };
  const check = { state: 'unreachable', at: '2026-12-20T12:01:00Z', detail: { why: 'timeout', open: false } };
  const at = Date.parse('2026-12-20T12:05:00Z');
  // The seed's backoff and a restart's restore try again with no Check pressed: the state stays, `since` at the drop.
  const retrying = { state: 'unreachable', detail: { why: 'refused', open: false }, since: '2026-12-20T12:02:00Z' };

  assert.deepEqual(machinesState({ pinned, check, checking: '2026-12-20T12:04:59Z' }, null, at), { state: 'unreachable', detail: check.detail }, 'a check running over a known one is not connecting');
  assert.deepEqual(machinesState({ pinned, check }, retrying, at), { state: 'unreachable', detail: retrying.detail }, 'a later try\'s reason is said');
  assert.deepEqual(machinesState({ pinned, check }, { ...retrying, since: '2026-12-20T12:00:30Z' }, at), { state: 'unreachable', detail: check.detail }, 'a drop older than the check is the check\'s');
  assert.deepEqual(machinesState({ pinned, check }, { state: 'connected', detail: {}, since: '2026-12-20T12:04:00Z' }, at), { state: 'connected', detail: {} }, 'back: straight to connected');
  assert.equal(machinesState({ pinned, check: null, checking: '2026-12-20T12:04:59Z' }, null, at).state, 'connecting', 'only a first check is');
});

test('machinesList overlays by id and only its own machines', () => {
  const r = { metadata: { namespace: `dev-u-${ A }`, name: 'machine-k3x9q2m7ab', labels: { 'dev.rancher.io/kind': 'machine' } } };

  assert.ok(machinesState({ pinned: { at: '2026-12-20T12:00:00Z' }, check: null }, { state: 'connected', since: '2026-12-20T12:00:01Z' }).state === 'connected');
  assert.equal(machinesState({ pinned: { at: '2026-12-20T12:00:00Z' }, check: null }, null).state, 'new');
  assert.deepEqual(machinesList([], [], A, { k3x9q2m7ab: { state: 'unreachable' } }), []);
  assert.ok(r, 'a record shape for the reader');
});

// ── Terminal tabs (T1, T5, T6) ────────────────────────────────────────────────────────────────────────────────────

test('a terminal tab is kept in the workspace\'s record, numbered in the order made, the same for every reader (T6)', async() => {
  const r = rig();

  await connected(r);
  const one = await r.service.terminalAdd(r.who(A), ADD.name, {});
  const two = await r.service.terminalAdd(r.who(A), ADD.name, { title: '  logs\n' });
  const three = await r.service.terminalAdd(r.who(A), ADD.name);

  assert.deepEqual([one.terminal.title, two.terminal.title, three.terminal.title], ['Terminal 1', 'logs', 'Terminal 3']);
  assert.deepEqual([one, two, three].map(routeStatusOf), [201, 201, 201], 'made: 201');
  assert.match(one.terminal.tab, /^[a-z0-9]{1,16}$/);
  assert.notEqual(one.terminal.tab, two.terminal.tab);
  const read = await r.service.workspaceGet(r.who(A), ADD.name);

  assert.deepEqual(read.terminals.map((t) => t.title), ['Terminal 1', 'logs', 'Terminal 3'], 'a second browser, or a reload, reads the same tabs');
  await r.service.terminalRemove(r.who(A), ADD.name, three.terminal.tab);
  const four = await r.service.terminalAdd(r.who(A), ADD.name);

  assert.equal(four.terminal.title, 'Terminal 4', 'numbered in the order made, not by how many are open');
  assert.equal((await r.service.terminalAdd(r.who(A), ADD.name, { title: 'x'.repeat(200) })).terminal.title.length, 80);
});

test('two tabs opened at once are both kept: a write over a record that moved is read again (T6)', async() => {
  const r = rig();

  await connected(r);
  const before = r.calls.length;
  const made = await Promise.all([r.service.terminalAdd(r.who(A), ADD.name), r.service.terminalAdd(r.who(A), ADD.name), r.service.terminalAdd(r.who(A), ADD.name)]);
  const kept = (await r.service.workspaceGet(r.who(A), ADD.name)).terminals;
  const writes = r.calls.slice(before).filter((c) => c.method === 'PATCH');

  assert.deepEqual(kept.map((t) => t.tab).sort(), made.map((m) => m.terminal.tab).sort());
  assert.ok(writes.length > 3, 'the writes that crossed were made again');
  assert.ok(writes.every((c) => JSON.parse(c.body).metadata?.resourceVersion), 'each write names what it read');
});

test('a tab is given no id that a tmux session name could not carry: a 500, and no tab is kept', async() => {
  const r = rig();

  await connected(r);
  const odd = machinesService({ k8s: r.k8s, randomId: () => 'Tab;rm -rf', now: () => iso(r) });
  const before = r.calls.length;

  await refused(odd.terminalAdd(r.who(A), ADD.name), 500, /^No terminal id could be made\.$/);
  assert.deepEqual(r.calls.slice(before), [], 'nothing read or written');
  assert.deepEqual((await r.service.workspaceGet(r.who(A), ADD.name)).terminals, []);
});

test('a record that keeps moving is written five times, then its 409 is said; any other failure is said at once', async() => {
  const r = rig();

  await connected(r);
  let refusal = Object.assign(new Error('the object has been modified'), { status: 409 });
  let patches = 0;
  const crossed = machinesService({
    k8s: (p, init) => (init?.method === 'PATCH' ? (patches++, Promise.reject(refusal)) : r.k8s(p, init)), randomId: nextId, now: () => iso(r),
  });

  await refused(crossed.terminalAdd(r.who(A), ADD.name), 409, /has been modified/);
  assert.equal(patches, 5, 'the first write and four more');
  refusal = Object.assign(new Error('forbidden'), { status: 403 });
  patches = 0;
  await refused(crossed.terminalAdd(r.who(A), ADD.name), 403);
  assert.equal(patches, 1);
  assert.deepEqual((await r.service.workspaceGet(r.who(A), ADD.name)).terminals, [], 'no tab kept');
});

test('a tab is renamed for every reader; a title of nothing, or a tab that is not there, is refused', async() => {
  const r = rig();

  await connected(r);
  const { terminal } = await r.service.terminalAdd(r.who(A), ADD.name);

  const { terminal: other } = await r.service.terminalAdd(r.who(A), ADD.name);

  assert.deepEqual(await r.service.terminalRename(r.who(A), ADD.name, terminal.tab, { title: 'build' }), { terminal: { ...terminal, title: 'build' } });
  assert.deepEqual((await r.service.workspaceGet(r.who(A), ADD.name)).terminals.map((t) => t.title), ['build', other.title], 'that tab only');
  await refused(r.service.terminalRename(r.who(A), ADD.name, terminal.tab, { title: ' ' }), 400);
  await refused(r.service.terminalRename(r.who(A), ADD.name, 'zz9', { title: 'x' }), 404, /has no terminal zz9/);
  // One line, as a tab draws it: a control character is a space, and a long title is cut at 80.
  assert.equal((await r.service.terminalRename(r.who(A), ADD.name, terminal.tab, { title: ' a\nb\x07c\x7f ' })).terminal.title, 'a b c');
  assert.equal((await r.service.terminalRename(r.who(A), ADD.name, terminal.tab, { title: 'x'.repeat(100) })).terminal.title, 'x'.repeat(80));
});

test('closing a tab ends its tmux session by its exact name, then the tab goes; a tab not there ends nothing (T5)', async() => {
  const r = rig();
  const machine = await connected(r);
  const { terminal } = await r.service.terminalAdd(r.who(A), ADD.name);
  const { terminal: other } = await r.service.terminalAdd(r.who(A), ADD.name);

  assert.deepEqual(await r.service.terminalRemove(r.who(A), ADD.name, terminal.tab), { removed: true });
  assert.deepEqual(r.pods[A].writes.at(-1), ['/machines/terminal-end', { id: machine.id, session: `wb-${ machine.id }-${ terminal.tab }` }]);
  assert.deepEqual((await r.service.workspaceGet(r.who(A), ADD.name)).terminals.map((t) => t.tab), [other.tab]);
  const ended = r.pods[A].writes.length;

  await refused(r.service.terminalRemove(r.who(A), ADD.name, terminal.tab), 404);
  assert.equal(r.pods[A].writes.length, ended, 'nothing ended for a tab that is not there');

  // A workspace whose machine record is gone still closes its tabs: there is no machine to end a session on.
  r.store.delete([...r.store.keys()].find((at) => at.endsWith(`/machine-${ machine.id }`)));
  assert.deepEqual(await r.service.terminalRemove(r.who(A), ADD.name, other.tab), { removed: true });
  assert.equal(r.pods[A].writes.length, ended, 'and asks no pod');
  assert.deepEqual((await r.service.workspaceGet(r.who(A), ADD.name)).terminals, []);
});

test('a full workspace opens no more tabs', async() => {
  const r = rig();

  await connected(r);
  const record = r.store.get(`dev-u-${ A }/machine-workspace-${ ADD.name }`);

  // Forty: one record's terminals stay far under a ConfigMap's size, and no person keeps that many tabs open.
  assert.equal(MACHINES_TERMINALS_MAX, 40);
  record.data.terminals = JSON.stringify(Array.from({ length: MACHINES_TERMINALS_MAX }, (_, i) => ({ tab: `t${ i }`, title: `Terminal ${ i + 1 }`, made: '' })));
  await refused(r.service.terminalAdd(r.who(A), ADD.name), 409, new RegExp(`${ MACHINES_TERMINALS_MAX } terminals are open`));
  record.data.terminals = JSON.stringify(Array.from({ length: MACHINES_TERMINALS_MAX - 1 }, (_, i) => ({ tab: `t${ i }` })));
  assert.equal((await r.service.terminalAdd(r.who(A), ADD.name)).terminal.title, `Terminal ${ MACHINES_TERMINALS_MAX }`);
});

test('another person\'s workspace has no tabs to open, rename, close or connect to: 404, and nothing reaches a pod (X1)', async() => {
  const r = rig();

  await connected(r);
  const { terminal } = await r.service.terminalAdd(r.who(A), ADD.name);
  const writes = r.pods[A].writes.length;

  await refused(r.service.terminalAdd(r.who(B), ADD.name), 404);
  await refused(r.service.terminalRename(r.who(B), ADD.name, terminal.tab, { title: 'x' }), 404);
  await refused(r.service.terminalRemove(r.who(B), ADD.name, terminal.tab), 404);
  await refused(r.service.terminal(r.who(B), ADD.name, terminal.tab, true), 404);
  assert.equal(r.pods[A].writes.length, writes);
  assert.deepEqual(r.pods[B].writes, []);
  assert.equal((await r.service.workspaceGet(r.who(A), ADD.name)).terminals.length, 1);
});

test('a tab\'s socket goes to its machine, its session and its folder; as a plain GET it is a 426 once it is found', async() => {
  const r = rig();
  const machine = await connected(r);
  const { terminal } = await r.service.terminalAdd(r.who(A), ADD.name);

  assert.deepEqual(await r.service.terminal(r.who(A), ADD.name, terminal.tab, true), {
    machine: machine.id, session: `wb-${ machine.id }-${ terminal.tab }`, folder: `/home/dev/${ ADD.name }`,
  });
  await refused(r.service.terminal(r.who(A), ADD.name, terminal.tab), 426, /WebSocket/);
  await refused(r.service.terminal(r.who(A), ADD.name, terminal.tab, 'yes'), 426, null);
  await refused(r.service.terminal(r.who(A), ADD.name, 'zz9', true), 404);
  await refused(r.service.terminal(r.who(A), 'nope', terminal.tab, true), 404);
});

// ── server.mjs: the socket, its route and the hub ─────────────────────────────────────────────────────────────────

/** serveMachineTerminal with every name it reaches stubbed and recorded. */
function machineTerminal({ run = async() => ({ machine: 'k3x9q2m7ab', session: 'wb-k3x9q2m7ab-t1', folder: '/home/dev/x' }), status = 101, upHead = null } = {}) {
  const seen = [];
  const stubs = {
    socketAskParams,
    terminalProtocols: () => ['v5.channel.k8s.io'],
    terminalAsk: (params) => ({ mode: 'shell', cols: Number(params.get('cols')) || 80, rows: Number(params.get('rows')) || 24 }),
    refuseTerminal: (socket, key, protocol, answer) => seen.push(['refused', answer]),
    machinesRun: async(...args) => {
      seen.push(['run', args.slice(1)]);

      return run(...args);
    },
    personHere: async() => ({ owner: 'local---u-a1', userId: A }),
    personPodKnown: async() => seen.push(['known']),
    agentsApiFor: () => ({
      upgrade: async(p, opts) => {
        seen.push(['upgrade', p, opts]);

        return {
          status, protocol: 'v5.channel.k8s.io', socket: { write: (b) => seen.push(['up', String(b)]), destroy() {}, setNoDelay() {}, on() {}, pipe() {} }, error: 'no', head: upHead,
        };
      },
    }),
    agentsApiReason: () => 'reason',
    agentsApiLacking: () => false,
    handshakeResponse: () => 'HTTP/1.1 101\r\n\r\n',
    terminalAccept: () => 'x',
    personPodStream: () => () => {},
    terminalsOpen: { add: ({ id }) => seen.push(['relay', id]) },
    terminalTally: { opened: 0 },
  };
  const fn = new Function(...Object.keys(stubs), `${ ['socketKey', 'passSocket', 'serveMachineTerminal'].map((n) => slice(n)).join('\n') }\nreturn serveMachineTerminal;`)(...Object.values(stubs));
  const socket = {
    writes: [], destroyed: false, setNoDelay() {}, on() {}, pipe() {}, end: (t) => seen.push(['end', t]), write(t) {
      this.writes.push(t);
    },
  };
  const headers = { 'sec-websocket-key': 'k', upgrade: 'websocket' };

  return { fn, seen, socket, headers };
}

test('the machine terminal socket: checked as the GET route is, then relayed to agents-api\'s /machines/terminal with its size', async() => {
  const ask = socketAskSegment('cols=132&rows=40');
  const t = machineTerminal();
  const url = new URL(`http://dev-api/me/machine-workspaces/home-server/terminals/t1/terminal/${ ask }`);

  await t.fn({ headers: t.headers }, t.socket, Buffer.from('typed early'), ['', 'home-server', 't1', ask], url);
  assert.deepEqual(t.seen.find(([k]) => k === 'run'), ['run', ['terminal', 'home-server', 't1', true]]);
  assert.deepEqual(t.seen.filter(([k]) => k === 'up'), [['up', 'typed early']], 'what came with the upgrade goes on to agents-api');
  assert.deepEqual(t.socket.writes.map(String), ['HTTP/1.1 101\r\n\r\n'], 'agents-api sent nothing early: the handshake only, to the browser');
  const quiet = machineTerminal({ upHead: Buffer.from('prompt$ ') });

  await quiet.fn({ headers: quiet.headers }, quiet.socket, Buffer.alloc(0), ['', 'home-server', 't1', ask], url);
  assert.deepEqual(quiet.seen.filter(([k]) => k === 'up'), [], 'and nothing when nothing came');
  assert.equal(String(quiet.socket.writes.at(-1)), 'prompt$ ', 'what agents-api sent with its answer goes on to the browser');
  const [, upPath] = t.seen.find(([k]) => k === 'upgrade');

  assert.equal(upPath, '/machines/terminal?machine=k3x9q2m7ab&session=wb-k3x9q2m7ab-t1&folder=%2Fhome%2Fdev%2Fx&cols=132&rows=40');
  assert.deepEqual(t.seen.at(-1), ['relay', 'wb-k3x9q2m7ab-t1']);
  assert.ok(t.seen.findIndex(([k]) => k === 'run') < t.seen.findIndex(([k]) => k === 'upgrade'), 'whose it is before anything is opened');

  const theirs = machineTerminal({ run: async() => Promise.reject(Object.assign(new Error('You have no machine workspace called home-server.'), { status: 404 })) });

  await theirs.fn({ headers: theirs.headers }, theirs.socket, null, ['', 'home-server', 't1', ''], url);
  assert.deepEqual(theirs.seen.at(-1), ['refused', { status: 404, error: 'You have no machine workspace called home-server.' }]);
  assert.ok(!theirs.seen.some(([k]) => k === 'upgrade'), 'nothing opened for a tab that is not the caller\'s');

  const lacking = machineTerminal({ status: 404 });

  await lacking.fn({ headers: lacking.headers }, lacking.socket, null, ['', 'home-server', 't1', ''], url);
  assert.equal(lacking.seen.at(-1)[0], 'refused', 'an agents-api without the route is a refusal on the socket');
  assert.equal(lacking.seen.at(-1)[1].status, 404);

  const plain = machineTerminal();

  await plain.fn({ headers: { 'sec-websocket-key': 'k' } }, plain.socket, null, ['', 'home-server', 't1', ''], url);
  assert.deepEqual(plain.seen, [['end', 'HTTP/1.1 400 Bad Request\r\n\r\n']], 'not an upgrade');

  const bad = machineTerminal();

  await bad.fn({ headers: bad.headers }, bad.socket, null, ['', 'home-server', 't1', '!!'], url);
  assert.deepEqual(bad.seen, [['refused', { status: 400, error: 'The ask in the path is not one.' }]]);
});

test('the upgrade dispatcher opens a machine terminal on its route, after the guard, and the GET route is the same path', () => {
  const dispatcher = server.slice(server.indexOf("server.on('upgrade', async(req, socket, head) => {"), server.indexOf("server.on('upgrade', async(req, socket, head) => {") + 3000);
  const socketRe = new RegExp(/const MACHINE_TERMINAL_SOCKET = \/(.+)\/;/.exec(server)[1]);
  const getRoute = /\['GET', \/(\^\\\/me\\\/machine-workspaces[^\n]*?\\\/terminal[^\n]*?\$)\/, async\(m, url, body, req\) => machinesRun\(req, 'terminal', m\[1\], m\[2\]\), 'p:me'\],/.exec(server);

  assert.match(dispatcher, /const wantsMachineTerminal = MACHINE_TERMINAL_SOCKET\.exec\(url\.pathname\);\n\n {2}if \(!\(await upgradeGuarded\(req, socket, url\)\)\) \{/);
  assert.match(dispatcher, /\} else if \(wantsMachineTerminal\) \{\n {4}serveMachineTerminal\(req, socket, head, wantsMachineTerminal, url\)\.catch\(\(\) => socket\.destroy\(\)\);/);
  assert.ok(getRoute, 'the GET route, a 426 for a plain request');
  const route = new RegExp(getRoute[1]);
  const ask = socketAskSegment('cols=80&rows=24');

  for (const p of [`/me/machine-workspaces/home-server/terminals/t1/terminal/${ ask }`, '/me/machine-workspaces/home-server/terminals/t1/terminal']) {
    assert.ok(socketRe.test(p) && route.test(p), p);
    assert.ok(UI_AGG_STREAM_ROUTES['machine-terminal'].route.test(p), `the aggregator passes ${ p }`);
  }
  for (const p of ['/me/machine-workspaces/home-server/terminals/T1/terminal', '/me/machine-workspaces/home-server/terminals/t-1/terminal',
    `/me/machine-workspaces/home-server/terminals/${ 'a'.repeat(17) }/terminal`, '/me/machine-workspaces/-x/terminals/t1/terminal', '/me/machine-workspaces/home-server/terminals/t1/terminal/a/b', '/me/machines/k3x9q2m7ab/terminal', '/conversations/agent-1/terminal']) {
    assert.ok(!socketRe.test(p) && !route.test(p), `not a machine terminal: ${ p }`);
    assert.ok(!UI_AGG_STREAM_ROUTES['machine-terminal'].route.test(p), `the aggregator refuses ${ p }`);
  }
  assert.equal(socketRe.exec('/me/machine-workspaces/home-server/terminals/t1/terminal/abc')[3], 'abc', 'the ask is the third group');
});

// ── N2: a machine pinned and not checked is never left Connecting… ───────────────────────────────────────────────

test('N2: pinned with no check is new, pin kept, with Finish adding and Check on its card; connecting only while a check runs', async() => {
  const r = rig();
  const { machine } = await r.service.add(r.who(A), ADD);
  const listed = async() => (await r.service.list(r.who(A))).machines[0];
  const record = () => r.store.get(`dev-u-${ A }/machine-${ machine.id }`).data;

  // The add sheet closed after It matches: no check has run, and none is running.
  await r.service.pin(r.who(A), machine.id, { fingerprint: FP });
  r.tick(120_000);
  const stranded = await listed();

  assert.deepEqual([stranded.state, stranded.pinned?.fingerprint], ['new', FP], 'not connecting: still to finish, and the pin is not asked again');
  const actions = machineActions(stranded);

  assert.deepEqual([actions.face.id, actions.caret.map((a) => a.id)], ['finish', ['check', 'remove']], 'its card finishes the add, or checks as it stands');
  assert.equal((await r.service.workspaceGet(r.who(A), ADD.name).catch((e) => e.status)), 404, 'nothing to open yet');

  // While a check runs, every reader says connecting; its answer is the state after it.
  const client = r.pods[A].client;
  const write = client.write.bind(client);
  let release;

  client.write = async(p, body) => (p === '/machines/check' ? new Promise((resolve) => {
    release = () => resolve(write(p, body));
  }) : write(p, body));
  const checking = r.service.check(r.who(A), machine.id);

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await listed()).state, 'connecting', 'a check in flight');
  release();
  await checking;
  assert.deepEqual([(await listed()).state, record().checking], ['connected', ''], 'answered, and no longer running');

  // A check that fails leaves no `connecting` behind.
  const { machine: two } = await r.service.add(r.who(A), { ...ADD, name: 'two' });

  await r.service.pin(r.who(A), two.id, { fingerprint: FP });
  client.write = async(p, body) => {
    if (p === '/machines/check') {
      throw Object.assign(new Error('agents-api went away'), { status: 503 });
    }

    return write(p, body);
  };
  await assert.rejects(r.service.check(r.who(A), two.id), (e) => e.status === 503);
  const after = (await r.service.list(r.who(A))).machines.find((m) => m.id === two.id);

  assert.deepEqual([after.state, r.store.get(`dev-u-${ A }/machine-${ two.id }`).data.checking], ['new', '']);

  // One whose dev-api went away before it answered is connecting only as long as a check can run.
  r.store.get(`dev-u-${ A }/machine-${ two.id }`).data.checking = iso(r);
  const state = async() => (await r.service.list(r.who(A))).machines.find((m) => m.id === two.id).state;

  r.tick(49_999);
  assert.equal(await state(), 'connecting');
  r.tick(1);
  assert.equal(await state(), 'new', 'after the 45 s dev-api waits on a check and 5 s more');
  // Mutation: machinesState answering `connecting` for any pinned machine with no check - the first deepEqual.
});

// ── T5: whether a terminal tab has something running, and the page's own topic ───────────────────────────────────

test('T5: a tab runs something when any of its panes is not the shell itself', () => {
  assert.equal(machinesRunning(['bash']), false);
  assert.equal(machinesRunning(['-bash']), false, 'a login shell');
  assert.equal(machinesRunning(['zsh', ' fish ']), false, 'every pane a shell');
  assert.equal(machinesRunning(['bash', 'top']), true, 'one pane runs top');
  assert.equal(machinesRunning(['vim']), true);
  assert.equal(machinesRunning(['bash-it']), true, 'a shell\'s name only when it is the whole name');
  assert.equal(machinesRunning(['top -b']), true, 'agents-api keeps a command\'s own spaces');
  assert.equal(machinesRunning(['bash -l', '/bin/zsh']), false, 'the program\'s name, not its arguments or path');
  for (const said of [[], undefined, null, 'bash', { 0: 'top' }]) {
    assert.equal(machinesRunning(said), null, JSON.stringify(said));
  }
});

test('T5: a machine workspace\'s terminals say whether something runs in them, as agents-api reads their panes', async() => {
  let panes = () => ({ panes: {} });
  let states = { states: {} };
  const r = rig({ pod: { features: [MACHINES_FEATURE, MACHINES_PANES_FEATURE], panes: (body) => panes(body), states: () => states } });
  const machine = await connected(r);
  const one = (await r.service.terminalAdd(r.who(A), ADD.name)).terminal;
  const two = (await r.service.terminalAdd(r.who(A), ADD.name)).terminal;
  const three = (await r.service.terminalAdd(r.who(A), ADD.name)).terminal;
  const session = (t) => `wb-${ machine.id }-${ t.tab }`;
  const asked = () => r.pods[A].writes.filter(([p]) => p === '/machines/terminal-panes');

  panes = () => ({ panes: { [session(one)]: ['bash', 'top'], [session(two)]: ['-zsh'] } });
  const read = await r.service.workspaceGet(r.who(A), ADD.name);

  assert.deepEqual(read.terminals.map((t) => [t.tab, t.running]), [[one.tab, true], [two.tab, false], [three.tab, undefined]]);
  assert.equal('running' in read.terminals[2], false, 'a tab agents-api said nothing of has no field, and closes as before');
  assert.deepEqual(asked().at(-1), ['/machines/terminal-panes', { id: machine.id, sessions: [one, two, three].map(session) }], 'its tabs\' exact sessions');

  // Nothing that cannot say: no field, and the page reads as before.
  const plain = (t) => t.map((x) => ('running' in x ? 'running' : x.tab));

  for (const answer of [() => {
    throw new Error('agents-api went away');
  }, () => ({ panes: 'top' }), () => null]) {
    panes = answer;
    assert.deepEqual(plain((await r.service.workspaceGet(r.who(A), ADD.name)).terminals), [one.tab, two.tab, three.tab]);
  }

  // Asked only of a connected machine: one agents-api noticed is down is not asked over a connection it lacks.
  const before = asked().length;

  states = { states: { [machine.id]: { state: 'unreachable', detail: { why: 'timeout' }, since: iso(r, 5_000) } } };
  panes = () => assert.fail('asked a machine that is not connected');
  assert.deepEqual(plain((await r.service.workspaceGet(r.who(A), ADD.name)).terminals), [one.tab, two.tab, three.tab]);
  assert.equal(asked().length, before);
});

test('T5: an agents-api that does not say machine-panes is not asked, nor is a workspace with no tabs', async() => {
  const running = () => ({ panes: { any: ['top'] } });
  const asked = (r) => r.pods[A].writes.filter(([p]) => p === '/machines/terminal-panes').length;
  const old = rig({ pod: { panes: running } });

  await connected(old);
  await old.service.terminalAdd(old.who(A), ADD.name);
  assert.equal('running' in (await old.service.workspaceGet(old.who(A), ADD.name)).terminals[0], false);
  assert.equal(asked(old), 0, 'its 404 would read as a stale agents-api to restart');

  const empty = rig({ pod: { features: [MACHINES_FEATURE, MACHINES_PANES_FEATURE], panes: running } });

  await connected(empty);
  assert.deepEqual((await empty.service.workspaceGet(empty.who(A), ADD.name)).terminals, []);
  assert.equal(asked(empty), 0, 'nothing to ask of');
});

test('T5: agents-api serves /machines/terminal-panes, says machine-panes, and gives it a time of its own', () => {
  const api = read('seed/agent/state-api.mjs');

  assert.match(api, /^ {2}\['\/machines\/terminal-panes', machineWrite\('terminalPanes'\), \{ timeoutMs: [\d_]+ \}\],$/m);
  assert.match(api, new RegExp(`^const STATE_FEATURES = .*'${ MACHINES_PANES_FEATURE }'`, 'm'), 'the word dev-api looks for');
});

test('/me/machine-workspaces/<name> is a hub topic at the page\'s own 5 s, and nothing under it is', () => {
  const watchable = server.slice(server.indexOf('const WATCHABLE = ['), server.indexOf('\n];\n', server.indexOf('const WATCHABLE = [')));
  const entries = [...watchable.matchAll(/^ {2}\[\/(.*)\/, ([\d_]+)\],$/gm)].map(([, pattern, every]) => [new RegExp(pattern), Number(every.replace(/_/g, ''))]);
  const every = (p) => entries.find(([pattern]) => pattern.test(p))?.[1] || 0;

  assert.equal(every('/me/machine-workspaces/home-server'), 5_000);
  for (const p of ['/me/machine-workspaces/home-server/terminals', '/me/machine-workspaces/home-server/terminals/t1/terminal', '/me/machine-workspaces/-x', '/me/machine-workspaces/']) {
    assert.equal(every(p), 0, p);
  }
});

test('a machine write reads its own person\'s machine topics again at once, and nobody else\'s; a read publishes nothing', async() => {
  const published = [];
  const writeOps = new Function('MACHINES_ROUTES', `${ /^const MACHINES_WRITE_OPS = .*$/m.exec(server)[0] }\nreturn MACHINES_WRITE_OPS;`)(MACHINES_ROUTES);
  const run = new Function('machinesRight', 'routeGuard', 'personHere', 'machinesWho', 'machines', 'MACHINES_WRITE_OPS', 'hubPublish', `${ slice('machinesRun') }\nreturn machinesRun;`)(
    () => {},
    { caller: async() => ({ class: 'person' }) },
    async() => ({ owner: 'local---u-a1' }),
    () => ({}),
    new Proxy({}, {
      get: (target, op) => async() => {
        if (op === 'terminalRename') {
          throw Object.assign(new Error('no such tab'), { status: 404 });
        }

        return { op };
      },
    }),
    writeOps,
    (test) => published.push(test),
  );

  assert.deepEqual([...writeOps].sort(), ['add', 'check', 'password', 'pin', 'remove', 'scan', 'terminalAdd', 'terminalRemove', 'terminalRename', 'useKey', 'workspaceAdd', 'workspaceRemove']);
  for (const op of ['list', 'workspaceGet', 'terminal']) {
    await run({}, op, 'home-server');
  }
  assert.equal(published.length, 0, 'a read');
  await refused(run({}, 'terminalRename', 'home-server', 't1'), 404);
  assert.equal(published.length, 0, 'a write that failed');
  assert.deepEqual(await run({}, 'terminalAdd', 'home-server'), { op: 'terminalAdd' });
  assert.equal(published.length, 1);

  const [test] = published;
  const key = (owner, p) => `${ owner }\u0000${ p }`;

  for (const p of ['/me/machines', '/me/machine-workspaces/home-server', '/me/machine-workspaces/lab']) {
    assert.equal(test(p, p, key('local---u-a1', p)), true, p);
    assert.equal(test(p, p, key('local---u-b2', p)), false, `another person's ${ p }`);
  }
  for (const p of ['/me/machinesx', '/me/hooks', '/workspaces', '/me/machine']) {
    assert.equal(test(p, p, key('local---u-a1', p)), false, p);
  }

  // hubPublish hands each watch's key to the test, so the test above is asked about the topic it would read.
  const watches = new Map([
    ['local---u-a1\u0000/me/machines', { path: '/me/machines', key: 'local---u-a1\u0000/me/machines', subs: new Set() }],
    ['local---u-b2\u0000/me/machines', { path: '/me/machines', key: 'local---u-b2\u0000/me/machines', subs: new Set() }],
  ]);

  new Function('watches', 'outboundCalls', 'shapeOf', 'pump', `${ slice('hubPublish') }\nreturn hubPublish;`)(watches, { count: () => {} }, (p) => p, () => assert.fail('nobody is subscribed'))(test);
  assert.deepEqual([...watches.values()].map((w) => !!w.stale), [true, false], 'only the writer\'s topic is read again');
});

test('/me/machines is a hub topic, read again well inside M11\'s 30 s', () => {
  const watchable = server.slice(server.indexOf('const WATCHABLE = ['), server.indexOf('\n];\n', server.indexOf('const WATCHABLE = [')));
  const entry = /\[\/\^\\\/me\\\/machines\$\/, (\d+)_(\d+)\],/.exec(watchable);

  assert.ok(entry, 'watchable');
  assert.ok(Number(`${ entry[1] }${ entry[2] }`) <= 15_000);
});

// ── The lists that hold the person's routes ───────────────────────────────────────────────────────────────────────

const shape = (p) => p.replace(/\{[a-z]+\}/g, '{x}');
const sample = (p) => p.replace('{id}', 'k3x9q2m7ab').replace('{name}', 'home-server').replace('{tab}', 't1');

test('every machine route is a person\'s own on the page (admin hold) and in the census, each as p:me', () => {
  const census = new Map(MU_P3_USER_ROUTES.map((r) => [r.call, r]));

  for (const route of MACHINES_ROUTES) {
    const call = `${ route.method } ${ shape(route.path) }`;

    assert.ok(PERSON_ROUTES.includes(call), `admin-hold lists ${ call }`);
    assert.ok(personRoute(route.method, sample(route.path)), `a non-administrator's page sends ${ call }`);
    assert.deepEqual([census.get(call)?.now, census.get(call)?.decision], ['p:me', 'own'], `the census marks ${ call }`);
  }
  assert.ok(!personRoute('PUT', '/me/machine-workspaces/home-server/terminals/t1'), 'no other method');
});

test('the aggregator forwards a tab\'s writes and its socket, and nothing beside them', () => {
  for (const [method, p] of [['POST', '/me/machine-workspaces/home-server/terminals'], ['PATCH', '/me/machine-workspaces/home-server/terminals/t1'], ['DELETE', '/me/machine-workspaces/home-server/terminals/t1']]) {
    assert.ok(uiAggDevApiAllowed(method, p), `${ method } ${ p }`);
  }
  for (const [method, p] of [['PUT', '/me/machine-workspaces/home-server/terminals/t1'], ['POST', '/me/machine-workspaces/home-server/terminals/t1'], ['PATCH', '/me/machine-workspaces/home-server'], ['DELETE', '/me/machine-workspaces/home-server/terminals'], ['PATCH', '/me/machines/k3x9q2m7ab']]) {
    assert.ok(!uiAggDevApiAllowed(method, p), `${ method } ${ p }`);
  }
  const target = (p) => ({ namespace: 'dev-system', kind: 'machine-terminal', path: p });
  const route = '/me/machine-workspaces/home-server/terminals/t1/terminal';

  assert.equal(uiAggStreamRefusal({ target: target(route), method: 'GET', upgrade: 'websocket' }), null, 'a socket goes on');
  assert.equal(uiAggStreamRefusal({ target: target(route), method: 'GET', upgrade: '' })?.status, 426, 'a plain GET says the road is here');
  assert.equal(uiAggStreamRefusal({ target: target('/me/machines'), method: 'GET', upgrade: 'websocket' })?.status, 404);
  assert.ok(UI_AGG_STREAM_KINDS.includes('machine-terminal'));
  assert.equal(uiAggStreamUrl('machine-terminal', route, 'ui-aggregator-api', 'wss://h'), `wss://h${ uiAggStreamUrl('hub', '', 'ui-aggregator-api').replace('/hub/', '/machine-terminal/') }${ route }`);
});

test('the spec documents the tab routes and the socket', () => {
  for (const route of MACHINES_ROUTES) {
    assert.ok(OPENAPI.paths[route.path]?.[route.method.toLowerCase()], `${ route.method } ${ route.path }`);
  }
  assert.ok(OPENAPI.paths['/me/machine-workspaces/{name}/terminals'].post.responses[201]);
  assert.ok(OPENAPI.paths['/me/machine-workspaces/{name}/terminals/{tab}/terminal'].get.responses[426]);
  assert.match(OPENAPI.paths['/me/machine-workspaces/{name}/terminals/{tab}/terminal'].get.description, /machine-terminal/);
});

// ── The page's socket address ─────────────────────────────────────────────────────────────────────────────────────

test('a tab\'s socket route carries its size in the path, as a conversation terminal\'s does', () => {
  const api = read('machines-api.ts');
  const start = api.indexOf('export function machineTerminalRoute(');
  const body = api.slice(start, api.indexOf('\n}\n', start) + 2)
    .replace(/: string \| ''/g, '').replace(/\(name: string, tab: string, size: \{ cols\?: number; rows\?: number \} = \{\}\): string/, '(name, tab, size = {})')
    .replace(/^export /, '');
  const machineTerminalRoute = new Function('socketAskSegment', `${ body }\nreturn machineTerminalRoute;`)(socketAskSegment);
  const route = machineTerminalRoute('home-server', 't1', { cols: 132.7, rows: 40 });

  assert.equal(route, `/me/machine-workspaces/home-server/terminals/t1/terminal/${ socketAskSegment('cols=132&rows=40') }`);
  assert.equal(machineTerminalRoute('home-server', 't1'), '/me/machine-workspaces/home-server/terminals/t1/terminal', 'no size: no ask, 80x24 on the server');
  assert.equal(machineTerminalRoute('home-server', 't1', { cols: 80 }), '/me/machine-workspaces/home-server/terminals/t1/terminal', 'half a size is none');
  assert.equal(socketAskParams(new URL(`http://x${ route }`), route.split('/').at(-1)).get('cols'), '132');
  assert.match(api, /uiAggStreamUrl\('machine-terminal', machineTerminalRoute\(name, tab, size\), road, window\.location\.origin\.replace\(\/\^http\/, 'ws'\)\)/);
});

test('the page hears the machines in the order they were added, and opens a machine workspace at dev-api\'s own address', async() => {
  const api = read('machines-api.ts');
  const fn = (name) => {
    const start = api.indexOf(`export function ${ name }(`);

    return api.slice(start, api.indexOf('\n}\n', start) + 2).replace(/^export /, '');
  };
  const machinesIn = new Function(`${ fn('machinesIn')
    .replace('(doc: Json): Machine[]', '(doc)').replace('const machines: Machine[] =', 'const machines =').replace('(m: Json)', '(m)') }\nreturn machinesIn;`)();
  const machineWorkspacePath = new Function(`${ fn('machineWorkspacePath').replace('(name: string): string', '(name)') }\nreturn machineWorkspacePath;`)();
  const one = (name, made) => ({ id: `${ name }-id`, name, made });

  assert.deepEqual(machinesIn({ machines: [one('lab', '2026-12-20T10:00:00Z'), one('box', '2026-12-20T09:00:00Z'), one('alpha', '2026-12-20T10:00:00Z')] }).map((m) => m.name),
    ['box', 'alpha', 'lab'], 'by when it was added, then by name');
  assert.deepEqual(machinesIn({ machines: [one('lab', ''), one('box', '2026-12-20T09:00:00Z')] }).map((m) => m.name), ['lab', 'box'], 'one with no time first');
  assert.deepEqual(machinesIn({ machines: [null, { id: 1, name: 'x' }, { id: 'y' }, one('ok', '')] }).map((m) => m.name), ['ok'], 'what is not a machine is left out');
  for (const doc of [null, undefined, {}, { machines: 'x' }, []]) {
    assert.deepEqual(machinesIn(doc), []);
  }
  const { machinesWorkspaceUrl } = await import('../dev-api/machines.mjs');

  assert.equal(`/dashboard${ machineWorkspacePath('home-server') }`, machinesWorkspaceUrl('home-server'), 'the route dev-api answers as the workspace\'s url');
  assert.equal(machineWorkspacePath('a b/c'), '/dev/c/_/machine-workspaces/a%20b%2Fc');
});
