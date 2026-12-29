// dev-api's half of a workspace's start (designs/workspace-start, 2026-12-09): GET /workspaces/<name>/start,
// each start's record, the lease holder's tick and its one restart, and the presence route left doing nothing
// once the idle stop went. server.mjs's own source runs here over a fake apiserver, with the real
// workspace-start.mjs and singleFlight; tests/workspace-start.test.mjs holds the reading and the verdict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  startReading, startVerdict, startDecide, START_LIMITS, START_CONFIRM_MS,
} from '../workspace-start.mjs';
import { workspaceOwnPods } from '../workspace-own.mjs';
import { singleFlight } from '../dev-api/housekeeping.mjs';
import { openCapacity } from './capacity-open.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');

const T0 = Date.parse('2026-12-09T23:20:45Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const NAME = 'issue-18062';
const DEPLOYMENT = `/apis/apps/v1/namespaces/dev-${ NAME }/deployments/dev-${ NAME }`;
const SPEC = { containers: [{ name: 'workspace', image: 'node:24' }, { name: 'browser', image: 'lscr.io/linuxserver/chromium@sha256:03e5' }] };

/** A pod at one of the steps, made at `s` seconds. */
function podAt(step, s, name = `dev-${ NAME }-abc`) {
  const scheduled = { type: 'PodScheduled', status: 'True', lastTransitionTime: at(s + 1) };
  const created = { name: 'workspace', image: 'docker.io/library/node:24', imageID: 'sha256:1' };
  const statuses = {
    running:    [{ ...created, restartCount: 0, state: { running: { startedAt: at(s + 2) } } }, { name: 'browser', image: SPEC.containers[1].image, imageID: 'sha256:2', state: { running: { startedAt: at(s + 2) } } }],
    images:     [{ ...created, restartCount: 0, state: { waiting: { reason: 'ContainerCreating' } } }, { name: 'browser', image: SPEC.containers[1].image, imageID: '', state: { waiting: { reason: 'ContainerCreating' } } }],
    // Both images there, and the workspace container still not running: the step a restart can help.
    containers: [{ ...created, restartCount: 0, state: { waiting: { reason: 'ContainerCreating' } } }, { name: 'browser', image: SPEC.containers[1].image, imageID: 'sha256:2', state: { waiting: { reason: 'ContainerCreating' } } }],
    crash:      [{ ...created, restartCount: 3, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 40s restarting failed container' } } }],
  }[step];

  return {
    metadata: { name, namespace: `dev-${ NAME }`, creationTimestamp: at(s), labels: { 'dev.rancher.io/workspace': NAME, app: `dev-${ NAME }` } },
    spec:     SPEC,
    status:   { phase: step === 'running' ? 'Running' : 'Pending', conditions: [scheduled], containerStatuses: statuses },
  };
}

/** The apiserver this needs: one workspace's Deployment, its pods, their events and a log. Every call is kept. */
function fakeCluster(clock) {
  const it = {
    deployment: {
      metadata: { name: `dev-${ NAME }`, generation: 1 }, spec: { replicas: 1, selector: { matchLabels: { app: `dev-${ NAME }` } } }, status: { observedGeneration: 1, replicas: 1 },
    },
    pods:   [],
    events: [],
    log:    'one\ntwo\nthree\nError: EACCES: permission denied',
    calls:  [],
    // Whether the controller has acted on a replica change by the next look, as it nearly always has.
    settle: true,
    // What happens to the pods when the replicas change: by default the pod goes, and a new one comes stuck where it was.
    onScale: (n) => {
      it.pods = n > 0 ? [podAt('containers', (clock.t - T0) / 1000, `dev-${ NAME }-${ it.calls.length }`)] : [];
    },
    beforeGet: null,
  };
  const fail = (status) => Object.assign(new Error(`${ status }`), { status });

  it.k8s = async(p, init = {}) => {
    const method = init.method || 'GET';

    it.calls.push({ method, path: p, body: init.body });
    if (p === DEPLOYMENT) {
      if (!it.deployment) {
        throw fail(404);
      }
      if (method === 'PATCH') {
        const replicas = JSON.parse(init.body).spec.replicas;

        it.deployment.spec.replicas = replicas;
        it.deployment.metadata.generation += 1;
        if (it.settle) {
          it.deployment.status = { observedGeneration: it.deployment.metadata.generation, replicas };
          it.onScale(replicas);
        }
      } else if (it.beforeGet) {
        await it.beforeGet();
      }

      return structuredClone(it.deployment);
    }
    if (p === `/api/v1/namespaces/dev-${ NAME }/pods`) {
      return { items: structuredClone(it.pods) };
    }
    if (p.startsWith(`/api/v1/namespaces/dev-${ NAME }/events?`)) {
      const pod = decodeURIComponent(p.split('fieldSelector=')[1]).split('=')[1];

      return { items: it.events.filter((e) => e.involvedObject.name === pod) };
    }
    throw fail(404);
  };
  it.k8sText = async(p) => {
    it.calls.push({ method: 'GET', path: p });

    return it.log.split('\n').slice(-Number(/tailLines=(\d+)/.exec(p)[1])).join('\n');
  };
  it.writes = () => it.calls.filter((c) => c.method !== 'GET');

  return it;
}

/** server.mjs's start block and the three routes it serves, over `cluster`, the registrar's `rows` and a clock. */
function dev({ cluster, rows, clock, holder = true }) {
  const logs = [];
  const moved = [];
  const deps = {
    k8s:               cluster.k8s,
    k8sText:           cluster.k8sText,
    workspaceOwnPods,
    capacity:          openCapacity,
    installationNamed: async() => null,
    // Whoever asks here is its owner: nobody is asked for a reason.
    workspaceRoleOf:   async() => ({ caller: null, inst: null, role: 'owner' }),
    startReading,
    startVerdict,
    startDecide,
    singleFlight,
    auto:              { holder },
    registrarAnswer:   async() => ({ workspaces: rows() }),
    failure:           (status, message) => Object.assign(new Error(message), { status }),
    // A person's start or stop: what the real one writes to the Deployment, less the objects it writes first.
    workspaceRunning:  async(name, running) => {
      moved.push(['workspaceRunning', name, running]);
      await cluster.k8s(DEPLOYMENT, { method: 'PATCH', body: JSON.stringify({ spec: { replicas: running ? 1 : 0 } }) });

      return { name, running };
    },
    workspaceMoved:    (name) => moved.push(['moved', name]),
    kickStatusTick:    () => moved.push(['status']),
    console:           { log: (line) => logs.push(line), error: (...a) => logs.push(a.join(' ')) },
    Date:              { now: () => clock.t },
    setTimeout:        (fn) => setImmediate(fn),
  };
  const blockAt = server.indexOf('const WS_START_TICK_MS = ');
  const block = server.slice(blockAt, server.indexOf('\n}\n', server.indexOf('async function wsStartRestart(', blockAt)) + 2);
  const route = (method, tail) => {
    const head = `['${ method }', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/${ tail }$/, `;
    const from = server.indexOf(head);

    assert.ok(from > 0, `${ method } /workspaces/<name>/${ tail } is in the route table, with its neighbors' name pattern`);
    // The handler, less its route class: each of these is the workspace owner's (multi-user phase 1, p:ws1).
    const entry = server.slice(from + head.length, server.indexOf('],\n', from));

    assert.ok(entry.endsWith(", 'p:ws1'"), `${ method } /workspaces/<name>/${ tail } is the owner's route (p:ws1)`);

    return entry.slice(0, -", 'p:ws1'".length);
  };
  const names = Object.keys(deps);
  const code = `${ block }\nreturn { wsStarts, wsStartRestarting, wsStartTick, wsStartAnswer, wsStartAsked, WS_START_TICK_MS,
    start: ${ route('GET', 'start') }, running: ${ route('POST', 'running') }, presence: ${ route('POST', 'presence') } };`;

  // eslint-disable-next-line no-new-func
  return { ...new Function(...names, code)(...names.map((n) => deps[n])), logs, moved };
}

/** dev-api's tick, WS_START_TICK_MS. */
const WS_TICK = 5000;
const KEYS = ['name', 'state', 'step', 'since', 'images', 'cause', 'quote', 'restarted', 'runningSince', 'startedAt'];
const local = (extra = {}) => ({
  name: NAME, cluster: 'local', preview: false, state: 'starting', replicas: 1, ready: 0, ...extra,
});

test('GET /workspaces/<name>/start answers every field, \'\' or null where one does not apply: running, starting, stopped', async() => {
  const clock = { t: T0 + 40_000 };
  const cluster = fakeCluster(clock);
  const d = dev({ cluster, rows: () => [local()], clock });

  // A release Job's pod beside it carries the workspace label too (lte-live's namespace has them), and is newer.
  const job = {
    metadata: { name: 'dev-release-0-3-893-lsjq4', namespace: `dev-${ NAME }`, creationTimestamp: at(30), labels: { 'dev.rancher.io/workspace': NAME, app: 'dev-release' } },
    spec:     { containers: [{ name: 'push', image: 'node:24' }] },
    status:   { phase: 'Succeeded', containerStatuses: [{ name: 'push', image: 'node:24', imageID: 'sha256:1', state: { terminated: { reason: 'Completed' } } }] },
  };

  cluster.pods = [podAt('running', 0), job];
  assert.deepEqual(await d.start([`/workspaces/${ NAME }/start`, NAME]), {
    name: NAME, state: 'running', step: '', since: null, images: null, cause: '', quote: '', restarted: null, runningSince: T0 + 2000, startedAt: null,
  });
  // A running pod costs the Deployment and the pod list, nothing more.
  assert.deepEqual(cluster.calls.map((c) => c.path.split('?')[0]), [DEPLOYMENT, `/api/v1/namespaces/dev-${ NAME }/pods`]);

  // Getting its images: the pull the kubelet is making, counted from the pod's events.
  cluster.pods = [podAt('images', 0)];
  cluster.events = [{
    reason: 'Pulling', type: 'Normal', message: `Pulling image "${ SPEC.containers[1].image }"`, involvedObject: { name: cluster.pods[0].metadata.name }, firstTimestamp: at(2), lastTimestamp: at(2),
  }];
  const starting = await d.start(['', NAME]);

  assert.deepEqual(Object.keys(starting), KEYS);
  assert.deepEqual([starting.state, starting.step, starting.since, starting.images], ['starting', 'images', T0 + 2000, { pulled: 1, total: 2, pulling: true }]);
  assert.equal(starting.startedAt, clock.t, 'a start nobody told dev-api about gets its record when it is first seen');

  cluster.deployment.spec.replicas = 0;
  cluster.pods = [];
  assert.deepEqual(await d.start(['', NAME]), {
    name: NAME, state: 'stopped', step: '', since: null, images: null, cause: '', quote: '', restarted: null, runningSince: null, startedAt: null,
  });
  assert.equal(d.wsStarts.has(NAME), false, 'and the record goes with the start');
});

test('only local workspaces: a preview or one on another cluster is unknown; no such workspace is a 404; a tree with nothing made is stopped', async() => {
  const clock = { t: T0 };
  const cluster = fakeCluster(clock);
  let rows = [local({ preview: true })];
  const d = dev({ cluster, rows: () => rows, clock });
  const blank = {
    step: '', since: null, images: null, cause: '', quote: '', restarted: null, runningSince: null, startedAt: null,
  };

  assert.deepEqual(await d.start(['', NAME]), { name: NAME, state: 'unknown', ...blank });
  rows = [local({ cluster: 'c-m-abcdef' })];
  assert.deepEqual(await d.start(['', NAME]), { name: NAME, state: 'unknown', ...blank });
  assert.equal(cluster.calls.length, 0, 'neither is read here: their pods are on another cluster');

  cluster.deployment = null;
  rows = [];
  await assert.rejects(d.start(['', NAME]), (e) => e.status === 404);
  rows = [local({ state: 'stopped', replicas: 0 })];
  assert.deepEqual(await d.start(['', NAME]), { name: NAME, state: 'stopped', ...blank });
  rows = [local({ state: 'creating' })];
  assert.equal((await d.start(['', NAME])).state, 'unknown', 'one being made has its setup to say where it is');
});

test('a crash loop is cannot/crash with the workspace container\'s last three lines, read by the route and never by the tick', async() => {
  const clock = { t: T0 + 30_000 };
  const cluster = fakeCluster(clock);
  const d = dev({ cluster, rows: () => [local()], clock });

  cluster.pods = [podAt('crash', 0)];
  const v = await d.start(['', NAME]);

  assert.deepEqual([v.state, v.step, v.cause, v.quote], ['cannot', 'containers', 'crash', 'two\nthree\nError: EACCES: permission denied']);
  const logReads = () => cluster.calls.filter((c) => c.path.includes('/log?'));

  assert.equal(logReads().length, 1);
  assert.match(logReads()[0].path, /\/pods\/dev-issue-18062-abc\/log\?container=workspace&tailLines=3&previous=true$/, 'the run that stopped');
  await d.wsStartTick();
  assert.equal(logReads().length, 1, 'the tick decides without the log');
  assert.deepEqual(cluster.writes(), [], 'and a crash is never restarted');
});

test('the record: a start sets startedAt and clears a restart; `manual` marks a person\'s Restart; an older page\'s start still works; a stop ends it', async() => {
  const clock = { t: T0 };
  const cluster = fakeCluster(clock);
  const d = dev({ cluster, rows: () => [local()], clock });

  d.wsStarts.set(NAME, {
    startedAt: T0 - 600_000, manual: false, restarted: { at: T0 - 300_000, step: 'pod' }, due: { step: 'pod', at: T0 - 1 },
  });
  // An older page sends `running` alone.
  assert.deepEqual(await d.running(['', NAME], null, { running: true }), { name: NAME, running: true });
  assert.deepEqual(d.wsStarts.get(NAME), {
    startedAt: T0, manual: false, restarted: null, due: null,
  });
  // The page's Restart: a stop, then a start with `manual`.
  clock.t += 1000;
  await d.running(['', NAME], null, { running: false });
  assert.equal(d.wsStarts.has(NAME), false);
  await d.running(['', NAME], null, { running: true, manual: true });
  assert.deepEqual(d.wsStarts.get(NAME), {
    startedAt: T0 + 1000, manual: true, restarted: null, due: null,
  });
  // A Restart leaves nothing to restart automatically: too long is stuck-twice, and the tick writes nothing.
  cluster.pods = [podAt('containers', 1)];
  clock.t = T0 + 3000 + START_LIMITS.containers + 60_000;
  for (let i = 0; i < 4; i++, clock.t += 5000) {
    await d.wsStartTick();
  }
  const v = await d.start(['', NAME]);

  assert.deepEqual([v.state, v.cause, v.startedAt], ['cannot', 'stuck-twice', T0 + 1000]);
  assert.deepEqual(cluster.writes().map((c) => c.body), ['{"spec":{"replicas":1}}', '{"spec":{"replicas":0}}', '{"spec":{"replicas":1}}'], 'the person\'s three, and none of dev-api\'s');
  // Dropped once it runs.
  cluster.pods = [podAt('running', 1)];
  assert.equal((await d.start(['', NAME])).state, 'running');
  assert.equal(d.wsStarts.has(NAME), false);
});

test('the tick finds a start nobody asked for (a rollout), and leaves running and stopped workspaces without a record', async() => {
  const clock = { t: T0 + 5000 };
  const cluster = fakeCluster(clock);
  let rows = [local()];
  const d = dev({ cluster, rows: () => rows, clock });

  // The old pod on its way out: no pod yet, as the rollout's Recreate has it.
  cluster.pods = [{ ...podAt('running', -600), metadata: { ...podAt('running', -600).metadata, deletionTimestamp: at(4) } }];
  await d.wsStartTick();
  assert.deepEqual(d.wsStarts.get(NAME), {
    startedAt: T0 + 5000, manual: false, restarted: null, due: null,
  });
  const v = await d.start(['', NAME]);

  assert.deepEqual([v.state, v.step, v.since, v.startedAt], ['starting', 'pod', T0 + 5000, T0 + 5000]);
  cluster.pods = [podAt('running', 6)];
  clock.t += 5000;
  await d.wsStartTick();
  assert.equal(d.wsStarts.has(NAME), false, 'dropped once it runs');
  // A running workspace whose readiness is still to come (its dev server compiling) is read, and gets no record.
  rows = [local({ state: 'running', ready: 0 })];
  await d.wsStartTick();
  assert.equal(d.wsStarts.has(NAME), false);
  // Nothing to look at: no reads.
  rows = [local({ state: 'running', ready: 1 })];
  const before = cluster.calls.length;

  await d.wsStartTick();
  assert.equal(cluster.calls.length, before);
});

test('one restart per start: two reads 10 s apart past the limit restart it once, 0 then 1, whatever reads or ticks run beside it; too long again is stuck-twice', async() => {
  const clock = { t: T0 + 10_000 };
  const cluster = fakeCluster(clock);
  const holder = dev({ cluster, rows: () => [local()], clock });
  // A second dev-api process in a roll, beside the holder: it reads and answers, and never writes.
  const other = dev({
    cluster, rows: () => [local()], clock, holder: false,
  });
  // Two open tabs, each asking every 2 s, and each process ticking, all at once.
  const everything = () => Promise.all([holder.wsStartTick(), holder.wsStartTick(), other.wsStartTick(), holder.start(['', NAME]), holder.start(['', NAME]), other.start(['', NAME])]);

  cluster.pods = [podAt('containers', 0)];
  cluster.events = [{
    reason: 'Pulled', type: 'Normal', message: 'Container image "node:24" already present on machine', involvedObject: { name: cluster.pods[0].metadata.name }, firstTimestamp: at(2), lastTimestamp: at(2),
  }];
  const limit = T0 + 2000 + START_LIMITS.containers;
  const states = [];

  for (; clock.t <= limit + 60_000; clock.t += 2500) {
    const answers = await everything();

    states.push(answers[3].state);
    await new Promise((resolve) => setImmediate(resolve));
  }
  // On time, then slow for the two reads, then the restart's new pod, on time again.
  assert.ok(states.indexOf('slow') > states.indexOf('starting'));
  assert.equal(states.at(-1), 'starting');
  const writes = cluster.writes();

  assert.deepEqual(writes.map((c) => [c.method, c.path, c.body]), [
    ['PATCH', DEPLOYMENT, '{"spec":{"replicas":0}}'],
    ['PATCH', DEPLOYMENT, '{"spec":{"replicas":1}}'],
  ], 'one 0-then-1, and only spec.replicas');
  assert.deepEqual(holder.moved.filter(([what]) => what === 'workspaceRunning'), [], 'never through workspaceRunning, which writes the workspace\'s objects again');
  assert.deepEqual(holder.moved, [['moved', NAME], ['status']]);
  assert.deepEqual(holder.logs, [`[dev-api] restarted ${ NAME }: containers took too long`]);
  const restarted = holder.wsStarts.get(NAME).restarted;

  assert.equal(restarted.step, 'containers');
  assert.ok(restarted.at >= limit + START_CONFIRM_MS && restarted.at <= limit + START_CONFIRM_MS + 7500, 'two slow reads at least 10 s apart');

  // The new pod stalls too: past its own limit nothing restarts it, and every page is told why.
  for (const end = clock.t + START_LIMITS.containers + 60_000; clock.t <= end; clock.t += 5000) {
    await everything();
  }
  assert.equal(cluster.writes().length, 2, 'never a second restart');
  const last = await holder.start(['', NAME]);

  assert.deepEqual([last.state, last.cause, last.step, last.restarted], ['cannot', 'stuck-twice', 'containers', restarted]);
  assert.equal(other.wsStarts.get(NAME)?.restarted ?? null, null, 'the other process keeps its own reads\' record and decides nothing');
});

test('mid-restart: a page sees the first step, not a stop; a person\'s Stop during the wait is theirs, and the second write is not made', async() => {
  const clock = { t: T0 };
  const cluster = fakeCluster(clock);
  const d = dev({ cluster, rows: () => [local()], clock });
  let seen = null;
  let look = 0;
  let busy = false;

  // No pod comes: the start stays at its first step.
  cluster.pods = [];
  cluster.onScale = () => {};
  // A start at its first step: the person's, then too long, read twice 10 s apart.
  await d.running(['', NAME], null, { running: true });
  cluster.calls.length = 0;
  // From here the controller is slow to act on a change, and two things happen while dev-api waits on it.
  cluster.settle = false;
  cluster.beforeGet = async() => {
    if (busy || cluster.deployment.spec.replicas !== 0) {
      return;
    }
    busy = true;
    look++;
    if (look === 1) {
      seen = await d.start(['', NAME]);
    } else if (look === 2) {
      await d.running(['', NAME], null, { running: false });
      cluster.deployment.status = { observedGeneration: cluster.deployment.metadata.generation, replicas: 0 };
    }
    busy = false;
  };
  clock.t = T0 + START_LIMITS.pod + 1000;
  await d.wsStartTick();
  clock.t += START_CONFIRM_MS;
  await d.wsStartTick();
  for (let i = 0; i < 50 && d.wsStartRestarting.size; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(d.wsStartRestarting.size, 0);
  assert.deepEqual([seen?.state, seen?.step, seen?.restarted?.step], ['starting', 'pod', 'pod'], 'between the two writes, still this start');
  assert.deepEqual(cluster.writes().map((c) => c.body), ['{"spec":{"replicas":0}}', '{"spec":{"replicas":0}}'], 'dev-api\'s 0, the person\'s 0, and no 1 after');
  assert.equal(d.wsStarts.has(NAME), false);
  assert.deepEqual(d.logs, [], 'no restart is claimed');
});

test('a page that reads while a restart waits on the controller does not end its record: the restart finishes, 0 then 1', async() => {
  const clock = { t: T0 };
  const cluster = fakeCluster(clock);
  const d = dev({ cluster, rows: () => [local()], clock });
  const seen = [];
  let busy = false;

  cluster.pods = [];
  cluster.onScale = () => {};
  await d.running(['', NAME], null, { running: true });
  cluster.calls.length = 0;
  cluster.settle = false;
  // Two pages read while the Deployment wants no pod; then the controller catches up.
  cluster.beforeGet = async() => {
    if (busy || cluster.deployment.spec.replicas !== 0) {
      return;
    }
    busy = true;
    seen.push(await d.start(['', NAME]));
    if (seen.length === 2) {
      cluster.deployment.status = { observedGeneration: cluster.deployment.metadata.generation, replicas: 0 };
    }
    busy = false;
  };
  clock.t = T0 + START_LIMITS.pod + 1000;
  await d.wsStartTick();
  clock.t += START_CONFIRM_MS;
  await d.wsStartTick();
  for (let i = 0; i < 50 && d.wsStartRestarting.size; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(seen.map((v) => [v.state, v.step]), [['starting', 'pod'], ['starting', 'pod']]);
  assert.deepEqual(cluster.writes().map((c) => c.body), ['{"spec":{"replicas":0}}', '{"spec":{"replicas":1}}']);
  assert.deepEqual(d.wsStarts.get(NAME).restarted, { at: T0 + START_LIMITS.pod + 1000 + START_CONFIRM_MS, step: 'pod' });
  assert.deepEqual(d.logs, [`[dev-api] restarted ${ NAME }: pod took too long`]);
});

/** A start stalled at its first step whose restart's second write fails `failures` times: the 0 made, the 1 not. */
async function failedRestart(failures = 1) {
  const clock = { t: T0 };
  const cluster = fakeCluster(clock);
  const k8s = cluster.k8s;
  let failing = 0;

  cluster.k8s = async(p, init = {}) => {
    if (init.method === 'PATCH' && cluster.beforePatch) {
      await cluster.beforePatch();
    }
    if (init.method === 'PATCH' && JSON.parse(init.body).spec.replicas === 1 && failing > 0) {
      failing--;
      cluster.calls.push({
        method: 'PATCH', path: p, body: init.body, failed: true,
      });
      throw Object.assign(new Error('409 Conflict: the object has been modified'), { status: 409 });
    }

    return k8s(p, init);
  };
  const d = dev({ cluster, rows: () => [local()], clock });

  cluster.pods = [];
  cluster.onScale = () => {};
  await d.running(['', NAME], null, { running: true });
  cluster.calls.length = 0;
  failing = failures;
  clock.t = T0 + START_LIMITS.pod + 1000;
  await d.wsStartTick();
  clock.t += START_CONFIRM_MS;
  await d.wsStartTick();
  for (let i = 0; i < 50 && d.wsStartRestarting.size; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(cluster.writes().map((c) => [c.body, !!c.failed]), [['{"spec":{"replicas":0}}', false], ['{"spec":{"replicas":1}}', true]]);
  assert.equal(cluster.deployment.spec.replicas, 0);
  assert.deepEqual(d.logs, [`[dev-api] restarting ${ NAME }: 409 Conflict: the object has been modified (it has no pod now: the next look writes 1 again)`]);

  return { clock, cluster, d };
}

test('a restart whose second write fails is finished by the next tick, 1 written again; a page reading in between sees the first step', async() => {
  const { clock, cluster, d } = await failedRestart();
  const restarted = d.wsStarts.get(NAME).restarted;

  // Not "stopped" with a Start button: still this start, and the record stays.
  const between = await d.start(['', NAME]);

  assert.deepEqual([between.state, between.step, between.restarted], ['starting', 'pod', restarted]);
  clock.t += WS_TICK;
  await d.wsStartTick();
  assert.deepEqual(cluster.writes().map((c) => [c.body, !!c.failed]), [['{"spec":{"replicas":0}}', false], ['{"spec":{"replicas":1}}', true], ['{"spec":{"replicas":1}}', false]]);
  assert.equal(cluster.deployment.spec.replicas, 1);
  assert.equal(d.logs[1], `[dev-api] restarted ${ NAME }: pod took too long (its second write failed once, and was made again)`);
  assert.deepEqual(d.wsStarts.get(NAME), {
    startedAt: clock.t, manual: false, restarted, due: null,
  });
  assert.deepEqual(d.moved, [['workspaceRunning', NAME, true], ['moved', NAME], ['status'], ['moved', NAME], ['status']]);
  // Once: it is still the one restart, and too long again is stuck-twice with no write.
  for (const end = clock.t + START_LIMITS.pod + 30_000; clock.t <= end; clock.t += WS_TICK) {
    await d.wsStartTick();
  }
  assert.equal(cluster.writes().length, 3);
  assert.deepEqual((await d.start(['', NAME])).cause, 'stuck-twice');
});

test('a restart left at 0 is not finished over a person\'s Stop, a Start, or a write to the Deployment from elsewhere; a write that fails again is tried again', async() => {
  // The person stops it, and the tick looks while their write is on its way: theirs stands.
  let { clock, cluster, d } = await failedRestart();
  const write = cluster.k8s;

  cluster.k8s = async(p, init = {}) => {
    clock.t += WS_TICK;
    await d.wsStartTick();

    return write(p, init);
  };
  await d.running(['', NAME], null, { running: false });
  cluster.k8s = write;
  for (let i = 0; i < 3; i++, clock.t += WS_TICK) {
    await d.wsStartTick();
  }
  assert.deepEqual(cluster.writes().map((c) => c.body).slice(2), ['{"spec":{"replicas":0}}'], 'the person\'s 0, and nothing after');
  assert.equal(cluster.deployment.spec.replicas, 0);
  assert.equal((await d.start(['', NAME])).state, 'stopped');
  assert.equal(d.wsStarts.has(NAME), false);

  // The person starts it themselves: theirs is the one 1, and a new start.
  ({ clock, cluster, d } = await failedRestart());
  await d.running(['', NAME], null, { running: true, manual: true });
  for (let i = 0; i < 3; i++, clock.t += WS_TICK) {
    await d.wsStartTick();
  }
  assert.deepEqual(cluster.writes().map((c) => c.body).slice(2), ['{"spec":{"replicas":1}}']);
  assert.equal(d.wsStarts.get(NAME).manual, true);
  assert.equal(d.logs.length, 1, 'and no restart is claimed');

  // Or while the tick's own write is on its way: the start that is theirs is the record kept.
  ({ clock, cluster, d } = await failedRestart());
  let asked = false;

  cluster.beforePatch = async() => {
    if (!asked) {
      asked = true;
      await d.running(['', NAME], null, { running: true, manual: true });
    }
  };
  clock.t += WS_TICK;
  await d.wsStartTick();
  assert.equal(d.wsStarts.get(NAME).manual, true);
  assert.equal(cluster.deployment.spec.replicas, 1);

  // The Deployment written from elsewhere (its generation moved) and left at 0: not dev-api's to finish.
  ({ clock, cluster, d } = await failedRestart());
  cluster.deployment.metadata.generation += 1;
  clock.t += WS_TICK;
  await d.wsStartTick();
  assert.equal(cluster.writes().length, 2);
  assert.equal((await d.start(['', NAME])).state, 'stopped');

  // A page's read of the stopped Deployment in between ends nothing; the retry that fails is logged and made again.
  ({ clock, cluster, d } = await failedRestart(2));
  clock.t += WS_TICK;
  await d.wsStartTick();
  assert.match(d.logs[1], /^\[dev-api\] restarting issue-18062, writing 1 again: 409 Conflict/);
  assert.equal((await d.start(['', NAME])).step, 'pod');
  clock.t += WS_TICK;
  await d.wsStartTick();
  assert.deepEqual(cluster.writes().map((c) => !!c.failed), [false, true, true, false]);
  assert.equal(cluster.deployment.spec.replicas, 1);
});

test('a setup container at work (phase 1\'s tree, a build) is on time for 20 minutes: the route says starting, the tick leaves it until then', async() => {
  const clock = { t: T0 };
  const cluster = fakeCluster(clock);
  const d = dev({ cluster, rows: () => [local()], clock });
  const pod = podAt('containers', 0);

  pod.spec = { ...SPEC, initContainers: [{ name: 'tree', image: 'node:24' }] };
  pod.status.initContainerStatuses = [{
    name: 'tree', image: 'docker.io/library/node:24', imageID: 'sha256:1', state: { running: { startedAt: at(3) } },
  }];
  pod.status.containerStatuses = pod.status.containerStatuses.map((s) => ({ ...s, state: { waiting: { reason: 'PodInitializing' } } }));
  cluster.onScale = () => {};
  await d.running(['', NAME], null, { running: true });
  cluster.pods = [pod];
  cluster.calls.length = 0;
  for (clock.t = T0 + 3000 + START_LIMITS.containers; clock.t < T0 + 3000 + START_LIMITS.setup; clock.t += 60_000) {
    await d.wsStartTick();
    clock.t += START_CONFIRM_MS;
    await d.wsStartTick();
  }
  clock.t = T0 + 3000 + START_LIMITS.setup - 1000;
  const v = await d.start(['', NAME]);

  assert.deepEqual([v.state, v.step, v.since], ['starting', 'containers', T0 + 3000]);
  assert.deepEqual(cluster.writes(), [], 'past the containers step\'s two minutes, and nothing restarts it');
  clock.t = T0 + 3000 + START_LIMITS.setup + 1000;
  await d.wsStartTick();
  clock.t += START_CONFIRM_MS;
  await d.wsStartTick();
  for (let i = 0; i < 50 && d.wsStartRestarting.size; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(cluster.writes().map((c) => c.body), ['{"spec":{"replicas":0}}', '{"spec":{"replicas":1}}'], 'past its own 20 minutes, the one restart');
});

test('the tick is the holder\'s, and a read that fails is logged, never thrown out of it', async() => {
  const clock = { t: T0 };
  const cluster = fakeCluster(clock);

  cluster.k8s = async() => {
    throw Object.assign(new Error('500 from the apiserver'), { status: 500 });
  };
  const broken = dev({ cluster, rows: () => [local()], clock });

  assert.equal(await broken.wsStartTick(), undefined);
  assert.match(broken.logs[0], /reading issue-18062's start: 500 from the apiserver/);
  const other = dev({
    cluster: fakeCluster(clock), rows: () => assert.fail('a process without the lease reads nothing'), clock, holder: false,
  });

  await other.wsStartTick();
  assert.equal(other.wsStarts.size, 0);
});

test('POST /workspaces/<name>/presence answers {} and does nothing, for one release; the tick runs every 5 s at listen', async() => {
  const clock = { t: T0 };
  const cluster = fakeCluster(clock);
  const d = dev({ cluster, rows: () => [local()], clock });

  assert.deepEqual(await d.presence(['', NAME]), {});
  assert.equal(cluster.calls.length, 0);
  assert.equal(d.wsStarts.size, 0);
  assert.equal(d.WS_START_TICK_MS, 5000);
  assert.match(server.slice(server.indexOf('server.listen(PORT')), /setInterval\(\(\) => wsStartTick\(\)\.catch\([^\n]*\), WS_START_TICK_MS\);/);
  // In the spec: the new read, and the presence deprecated.
  const openapi = fs.readFileSync(path.join(here, '..', 'dev-api', 'openapi.mjs'), 'utf8');

  assert.match(openapi, /'\/workspaces\/\{name\}\/start': \{\n\s+get: \{\n\s+operationId: 'getWorkspaceStart',/);
  assert.match(openapi, /operationId: 'sayWorkspaceShown',\n\s+deprecated: {2}true,/);
});
