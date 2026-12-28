// workspace-start.mjs: the four steps of a workspace's start, when it is taking too long, and dev-api's
// one restart (designs/workspace-start, 2026-12-09).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  startNoRoom, startReading, startVerdict, startDecide, START_LIMITS, START_CONFIRM_MS,
} from '../workspace-start.mjs';

const T0 = Date.parse('2026-12-09T23:20:45Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const spec = { containers: [{ name: 'workspace', image: 'node:24' }, { name: 'browser', image: 'lscr.io/linuxserver/chromium:latest' }] };
const pod = (status = {}, extra = {}) => ({
  metadata: { name: 'dev-ws-abc', creationTimestamp: at(0), ...extra }, spec, status,
});
const scheduled = { type: 'PodScheduled', status: 'True', lastTransitionTime: at(1) };
const ev = (reason, message, s, type = 'Normal') => ({
  reason, message, type, involvedObject: { kind: 'Pod', name: 'dev-ws-abc' }, firstTimestamp: at(s), lastTimestamp: at(s),
});
const waiting = (name, image, reason, message = '') => ({ name, image, imageID: '', restartCount: 0, state: { waiting: { reason, message } } });

test('no replicas is stopped; no pod yet is the first step, timed from when the start was asked for', () => {
  assert.deepEqual(startReading({ replicas: 0 }), { stopped: true });
  const r = startReading({ replicas: 1, startedAt: T0, now: T0 + 5000 });

  assert.equal(r.step, 'pod');
  assert.equal(r.since, T0);
  assert.equal(startVerdict(r, {}, T0 + 5000).state, 'starting');
  assert.equal(startVerdict(r, {}, T0 + START_LIMITS.pod + 1).state, 'slow');
  // A pod on its way out is no pod.
  assert.equal(startReading({ replicas: 1, pod: pod({}, { deletionTimestamp: at(2) }), startedAt: T0 }).step, 'pod');
});

test('not scheduled: on time, then slow; a scheduler reason is no-room at once, with its words', () => {
  const p = pod({ phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False' }] });
  const r = startReading({ replicas: 1, pod: p, now: T0 + 10_000 });

  assert.equal(r.step, 'schedule');
  assert.equal(r.since, T0);
  assert.equal(startVerdict(r, {}, T0 + 10_000).state, 'starting');
  assert.equal(startVerdict(r, {}, T0 + 61_000).state, 'slow');

  const words = '0/1 nodes are available: 1 Insufficient memory. preemption: 0/1 nodes are available.';
  const full = startReading({ replicas: 1, pod: p, events: [ev('FailedScheduling', words, 3, 'Warning')] });
  const v = startVerdict(full, {}, T0 + 4000);

  assert.deepEqual([v.state, v.cause, v.quote], ['cannot', 'no-room', words]);
});

test('a refusal that is not for room is not called one: its words are the only clue', () => {
  const taint = '0/1 nodes are available: 1 node(s) had untolerated taint {maintenance: true}.';
  const conditions = [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: taint }];
  const v = startVerdict(startReading({ replicas: 1, pod: pod({ phase: 'Pending', conditions }), now: T0 + 5000 }), {}, T0 + 5000);

  assert.deepEqual([v.state, v.cause, v.quote], ['cannot', 'unplaced', taint]);
  // One node of several without room is still a want of room: what frees there is what it waits for.
  assert.deepEqual([
    '0/3 nodes are available: 1 Insufficient cpu, 2 node(s) had untolerated taint {maintenance: true}.', '0/1 nodes are available: 1 Too many pods.',
    '0/1 nodes are available: 1 node(s) didn\'t match Pod\'s node affinity/selector.', 'pod has unbound immediate PersistentVolumeClaims', '', undefined,
  ].map(startNoRoom), [true, true, false, false, false, false]);
});

test('images: counted per distinct image, pulling until each is Pulled; a pull is never restarted', () => {
  const p = pod({ phase: 'Pending', conditions: [scheduled], containerStatuses: [waiting('workspace', 'node:24', 'ContainerCreating'), waiting('browser', 'lscr.io/linuxserver/chromium:latest', 'ContainerCreating')] });
  const events = [
    ev('Scheduled', 'Successfully assigned dev-ws/dev-ws-abc to local-node', 1),
    ev('Pulled', 'Container image "node:24" already present on machine', 1),
    ev('Pulling', 'Pulling image "lscr.io/linuxserver/chromium:latest"', 1),
  ];
  const r = startReading({ replicas: 1, pod: p, events });

  assert.equal(r.step, 'images');
  assert.deepEqual(r.images, { pulled: 1, total: 2, pulling: true });
  assert.equal(r.since, T0 + 1000);
  assert.equal(startVerdict(r, {}, T0 + 9 * 60_000).state, 'starting');
  const late = startVerdict(r, {}, T0 + 11 * 60_000);

  assert.deepEqual([late.state, late.cause], ['cannot', 'image'], 'still pulling at 10 minutes: one of its images cannot be downloaded');

  const done = startReading({ replicas: 1, pod: p, events: [...events, ev('Pulled', 'Successfully pulled image "lscr.io/linuxserver/chromium:latest" in 27.968s (27.968s including waiting). Image size: 719000000 bytes.', 29)] });

  assert.equal(done.step, 'containers');
  assert.equal(done.since, T0 + 29_000);
});

test('a failed pull is image at once, naming the image and the kubelet\'s words', () => {
  const p = pod({ phase: 'Pending', conditions: [scheduled], containerStatuses: [waiting('workspace', 'node:24', 'ContainerCreating'), waiting('browser', 'lscr.io/linuxserver/chromium:latest', 'ImagePullBackOff', 'Back-off pulling image "lscr.io/linuxserver/chromium:latest"')] });
  const v = startVerdict(startReading({ replicas: 1, pod: p }), {}, T0 + 5000);

  assert.equal(v.state, 'cannot');
  assert.equal(v.cause, 'image');
  assert.match(v.quote, /^lscr\.io\/linuxserver\/chromium:latest: Back-off pulling image/);
});

test('containers: slow after two minutes; a crash loop is crash at once, quoting the log\'s last three lines', () => {
  const statuses = [{ ...waiting('workspace', 'docker.io/library/node:24', 'ContainerCreating'), imageID: 'sha256:1' }, { name: 'browser', image: 'lscr.io/linuxserver/chromium:latest', imageID: 'sha256:2', state: { running: { startedAt: at(30) } } }];
  const p = pod({ phase: 'Pending', conditions: [scheduled], containerStatuses: statuses });
  const r = startReading({ replicas: 1, pod: p, events: [ev('Pulled', 'Container image "node:24" already present on machine', 2)] });

  assert.equal(r.step, 'containers', 'a status with an image id counts as pulled, whatever the events kept');
  assert.equal(startVerdict(r, {}, T0 + 60_000).state, 'starting');
  assert.equal(startVerdict(r, {}, T0 + 2000 + START_LIMITS.containers + 1).state, 'slow');

  const crash = pod({ phase: 'Running', conditions: [scheduled], containerStatuses: [{ ...waiting('workspace', 'node:24', 'CrashLoopBackOff', 'back-off 40s restarting failed container'), imageID: 'sha256:1', restartCount: 3 }] });
  const v = startVerdict(startReading({ replicas: 1, pod: crash, logTail: 'a\nb\nc\nError: EACCES' }), {}, T0 + 5000);

  assert.deepEqual([v.state, v.cause, v.quote], ['cannot', 'crash', 'b\nc\nError: EACCES']);
});

test('running once the workspace container runs, whatever the browser beside it is doing', () => {
  const p = pod({ phase: 'Running', conditions: [scheduled], containerStatuses: [{ name: 'workspace', image: 'node:24', imageID: 'x', state: { running: { startedAt: at(31) } } }, waiting('browser', 'lscr.io/linuxserver/chromium:latest', 'ContainerCreating')] });
  const r = startReading({ replicas: 1, pod: p });

  assert.deepEqual(r, { running: true, runningSince: T0 + 31_000 });
  assert.equal(startVerdict(r).state, 'running');
});

test('one automatic restart per start: after it, or after a person\'s Restart, too long again is stuck-twice', () => {
  const r = startReading({ replicas: 1, startedAt: T0 });
  const late = T0 + START_LIMITS.pod + 1;

  assert.equal(startVerdict(r, { restarted: { at: T0 - 1, step: 'pod' } }, late).cause, 'stuck-twice');
  assert.equal(startVerdict(r, { manual: true }, late).cause, 'stuck-twice');
  assert.equal(startVerdict(r, { restarted: { at: T0 - 1, step: 'pod' } }, T0 + 1000).state, 'starting', 'the restarted start is on time again until its own limit');
});

test('dev-api restarts only on two slow reads at the same step, ten seconds apart, and records it', () => {
  const slow = { state: 'slow', step: 'containers' };
  let { restart, record } = startDecide(slow, {}, T0);

  assert.equal(restart, false);
  assert.deepEqual(record.due, { step: 'containers', at: T0 });
  ({ restart, record } = startDecide(slow, record, T0 + START_CONFIRM_MS - 1));
  assert.equal(restart, false);
  ({ restart, record } = startDecide(slow, record, T0 + START_CONFIRM_MS));
  assert.equal(restart, true);
  assert.deepEqual(record.restarted, { at: T0 + START_CONFIRM_MS, step: 'containers' });

  // A read that is no longer slow clears the wait; a slow read at another step starts it again.
  assert.equal(startDecide({ state: 'starting' }, { due: { step: 'pod', at: T0 } }, T0 + 60_000).record.due, null);
  assert.deepEqual(startDecide({ state: 'slow', step: 'schedule' }, { due: { step: 'pod', at: T0 } }, T0 + 60_000), { restart: false, record: { due: { step: 'schedule', at: T0 + 60_000 } } });
});

test('a setup container at work (a preview\'s build, phase 1\'s tree) is the containers step on a 20 minute limit, not a stalled image', () => {
  const p = {
    metadata: { name: 'dev-ws-abc', creationTimestamp: at(0) },
    spec:     { initContainers: [{ name: 'build', image: 'node:24' }], containers: [{ name: 'workspace', image: 'nginx:1' }] },
    status:   {
      phase: 'Pending', conditions: [scheduled], initContainerStatuses: [{ name: 'build', image: 'node:24', imageID: 'x', state: { running: { startedAt: at(5) } } }], containerStatuses: [waiting('workspace', 'nginx:1', 'PodInitializing')],
    },
  };
  const r = startReading({ replicas: 1, pod: p });

  assert.deepEqual([r.step, r.setup, r.since], ['containers', true, T0 + 5000]);
  assert.equal(startVerdict(r, {}, T0 + 5000 + 11 * 60_000).state, 'starting', 'past the images and containers limits, still on time');
  assert.equal(startVerdict(r, {}, T0 + 5000 + START_LIMITS.setup + 1).state, 'slow');
});
