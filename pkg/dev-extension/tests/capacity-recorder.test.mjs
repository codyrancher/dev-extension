// The machine's log (dev-api/capacity-recorder.mjs): what a line says and never says, a week of it and no more, and that
// a disk that takes nothing holds nobody up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { capacityCounters, capacityRecord, capacityRecorderFor } from '../dev-api/capacity-recorder.mjs';
import { rig } from './capacity-rig.mjs';
import { service } from './capacity-service-rig.mjs';

const AT = Date.parse('2026-12-28T17:18:30Z');
const GIB = 1024 ** 3;

/** /proc as a node has it; `n` moves every counter on. */
const proc = (n = 0) => ({
  '/proc/stat':            `cpu  ${ 1000 + n * 100 } 0 0 5000 0 0 0 0 0 0\ncpu0 1 0 0 1 0 0 0 0\ncpu1 1 0 0 1 0 0 0 0\n`,
  '/proc/pressure/cpu':    `some avg10=9.00 avg60=8.00 avg300=1.00 total=${ 1000 + n * 90_000 }\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`,
  '/proc/pressure/io':     `some avg10=9.00 avg60=8.00 avg300=1.00 total=${ 1000 + n * 30_000 }\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=${ 1000 + n * 15_000 }\n`,
  '/proc/pressure/memory': 'some avg10=0.00 avg60=0.00 avg300=0.00 total=5\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=5\n',
  '/proc/meminfo':         'MemTotal:       65166836 kB\nMemAvailable:   31457280 kB\nSwapTotal:       2097152 kB\nSwapFree:        1048576 kB\n',
  '/proc/vmstat':          `nr_free_pages 1\npswpin ${ 10 + n }\npswpout 20\noom_kill ${ 1847 + n }\n`,
  '/proc/loadavg':         '26.44 22.12 14.87 27/3438 1527\n',
});
const reads = (files) => (file) => {
  if (!(file in files)) {
    throw new Error(`no ${ file }`);
  }

  return files[file];
};
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'node-log-'));

test('a line: rates since the one before, the groups, the five largest pods and the guard, by ids and numbers alone', () => {
  const pod = (namespace, name, cores, more = {}) => [`${ namespace }/${ name }`, { namespace, name, uid: `${ name.slice(-3) }45678-aaaa-bbbb`, cores, memory: GIB, wait: 12.4, ...more }];
  const reading = {
    at:    AT + 5_000,
    nodes: [{ name: 'node-1', cores: 12, k3s: { cores: 0.48, memory: 1.5 * GIB, wait: 5 }, podsUse: { cores: 8.34, memory: 27 * GIB, wait: 60 } }],
    pods:  new Map([
      pod('dev-agents', 'agent-7f-abc', 6), pod('dev-ann-secret-plan', 'dev-ann-secret-plan-7f-xyz', 2), pod('dev-system', 'dev-api-5-def', 0.4), pod('ann-smith', 'web-ghi', 0.3), pod('kube-system', 'coredns-jkl', 0.2), pod('cattle-system', 'turtles-mno', 0.1),
    ]),
  };
  const line = capacityRecord({
    at: AT + 15_000, late: 3.2, by: 't4fj9', counters: capacityCounters(reads(proc(100))), before: { at: AT, counters: capacityCounters(reads(proc())) }, reading, list: { ms: 41 }, begun: 3,
    guard:  { level: 'full', reason: 'started', coming: 7.53, waiting: 11, slowed: 2, api: 1800, kubelet: 90 },
    agents: [{ alive: true, state: 'working', tabTitle: 'Ann\'s plan' }, { alive: true, state: 'idle' }, { alive: false, state: 'idle' }],
  });

  assert.deepEqual(line, {
    t: '2026-12-28T17:18:45.000Z', late: 3, by: 't4fj9', cpu: 6.7, of: 12, run: 27, tasks: 3438,
    wait: { cpu: 60, io: 20, ioAll: 10, mem: 0, memAll: 0 }, free: 30720, swap: 1024, swapped: 100, oom: 100,
    api: 1800, kubelet: 90, list: 41, age: 10,
    k3s: [0.5, 1536, 5], pods: [8.3, 27648, 60, 6], chats: [6, 1024, 12],
    top: [['dev-agents/abc45678', 6, 1024, 12], ['xyz45678', 2, 1024, 12], ['dev-system/def45678', 0.4, 1024, 12], ['ghi45678', 0.3, 1024, 12], ['kube-system/jkl45678', 0.2, 1024, 12]],
    level: 'full', why: 'started', coming: 7.5, line: 11, held: 2, up: 2, busy: 1, begun: 3,
  });
  assert.doesNotMatch(JSON.stringify(line), /ann|plan|smith/i);
  assert.ok(JSON.stringify(line).length < 700, `${ JSON.stringify(line).length } bytes`);
});

test('a machine that shows little, a counter that went back and nothing read yet are said as not known, never as nought', () => {
  const line = capacityRecord({ at: AT, counters: capacityCounters(reads({})), before: { at: AT - 15_000, counters: capacityCounters(reads(proc())) } });

  assert.deepEqual([line.cpu, line.wait.cpu, line.free, line.oom, line.tasks, line.k3s, line.pods, line.chats, line.age], [null, null, null, null, null, null, null, null, null]);
  const back = capacityRecord({ at: AT, counters: capacityCounters(reads(proc(0))), before: { at: AT - 15_000, counters: capacityCounters(reads(proc(5))) } });

  assert.deepEqual([back.cpu, back.wait.io, back.oom], [null, null, null]);
});

test('a file a day, seven of them, and nothing over its size', async() => {
  const dir = path.join(folder(), '.node-log');
  let now = Date.parse('2026-12-01T23:59:40Z');
  const files = proc();
  const { record } = capacityRecorderFor({ dir, fs: fs.promises, readFile: reads(files), sample: () => ({}), now: () => now });

  await record();
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not ours');
  for (let day = 0; day < 10; day++) {
    now += 24 * 3600_000;
    await record();
    await record();
  }
  const kept = fs.readdirSync(dir).sort();

  assert.deepEqual(kept, ['2026-12-05.jsonl', '2026-12-06.jsonl', '2026-12-07.jsonl', '2026-12-08.jsonl', '2026-12-09.jsonl', '2026-12-10.jsonl', '2026-12-11.jsonl', 'notes.txt']);
  assert.equal(fs.readFileSync(path.join(dir, kept[6]), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).length, 2);
  fs.truncateSync(path.join(dir, kept[6]), 8 * 1024 ** 2 - 50);
  const again = capacityRecorderFor({ dir, fs: fs.promises, readFile: reads(files), sample: () => ({}), now: () => now });

  await again.record();
  assert.equal(fs.statSync(path.join(dir, kept[6])).size, 8 * 1024 ** 2 - 50, 'a new process knows how much the day holds');
});

test('a disk that takes nothing holds nobody up: the lines wait, a bounded number, and go when it does', async() => {
  const dir = folder();
  const logs = [];
  let now = AT;
  let free = null;
  let fail = false;
  const slow = {
    ...fs.promises,
    appendFile: async(...args) => {
      if (fail) {
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      }
      await new Promise((resolve) => {
        free = resolve;
      });

      return fs.promises.appendFile(...args);
    },
  };
  const { record } = capacityRecorderFor({ dir, fs: slow, readFile: reads(proc()), sample: () => ({}), now: () => now, log: (line) => logs.push(line) });
  const lines = () => fs.readFileSync(path.join(dir, '2026-12-28.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const first = record();

  while (!free) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (let i = 0; i < 4; i++) {
    now += 15_000 + i;
    assert.equal(record(), first, 'one write at a time');
  }
  const release = free;

  free = null;
  release();
  while (!free) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  free();
  await first;
  assert.deepEqual([lines().length, lines().map((l) => l.late)], [5, [0, 0, 1, 2, 3]]);
  fail = true;
  for (let i = 0; i < 200; i++) {
    now += 15_000;
    await record();
  }
  assert.deepEqual(logs, ['what the machine does is not being kept: ENOSPC'], 'said once');
});

test('dev-api records what it knows, whether or not it holds the Lease, and how long Kubernetes has not answered', async() => {
  const dir = folder();
  const world = rig({ nodes: [{ name: 'node-1', cores: 12, k3s: 0.5 }] });
  let silent = false;
  const s = await service({
    on: world, rows: [{ id: 'agent-1', alive: true, state: 'working', tabTitle: 'Ann\'s plan' }],
    over: () => ({
      recordDir: dir, files: fs.promises, listRead: () => ({ ms: 12 }), podName: 'dev-api-57db-dt4fj', readFile: reads(proc()),
      k8s: (...args) => (silent && args[0] === '/api/v1/nodes' ? new Promise(() => {}) : world.k8s(...args)),
    }),
  });

  s.api.auto.holder = false;
  await s.capacity.woke(['agent-1']);
  await s.capacity.record();
  silent = true;
  s.capacity.look();
  world.now += 40_000;
  await s.capacity.record();
  const text = fs.readdirSync(dir).map((file) => fs.readFileSync(path.join(dir, file), 'utf8')).join('');
  const [first, second] = text.trim().split('\n').map((l) => JSON.parse(l));

  assert.deepEqual([first.by, first.begun, first.up, first.list, first.k3s[0], first.api], ['dt4fj', 1, 1, 12, 0.5, 0], JSON.stringify(first));
  assert.deepEqual([second.begun, second.late, second.api], [0, 25_000, 40_000], JSON.stringify([first, second]));
  assert.doesNotMatch(text, /Ann/);
});
