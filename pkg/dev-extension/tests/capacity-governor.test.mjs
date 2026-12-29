// The reading and the governor, against a made-up cluster: what it slows, what it gives back, and what it never touches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capacityOursAt, capacityProc, CAPACITY_MANAGER } from '../dev-api/capacity.mjs';
import { ANN, DANA, rig, who } from './capacity-rig.mjs';

const used = (world) => world.pods.reduce((sum, p) => sum + p.useNow(), 0);
const limits = (world) => Object.fromEntries(world.pods.map((p) => [p.namespace, p.object.spec.containers[0].resources.limits?.cpu]));

async function eight(options) {
  const world = rig(options);
  const dev = world.process();

  for (let i = 1; i <= 8; i++) {
    world.pod(`lte-w${ i }`, 4);
  }
  await world.run(dev, 180_000);

  return { world, dev };
}

test('eight busy workspaces are held under the machine less its reserve, at most a write in 30 s for each', async() => {
  const { world, dev } = await eight();

  assert.ok(used(world) <= 10.5, `${ used(world) }`);
  assert.ok(used(world) >= 9, `${ used(world) }`);
  assert.ok(world.patches.every((p) => p.type === 'application/strategic-merge-patch+json'));
  for (const p of world.pods) {
    const at = world.patches.filter((x) => x.namespace === p.namespace).map((x) => x.at);

    assert.ok(at.every((t, i) => !i || t - at[i - 1] >= 30_000), `${ p.namespace }: ${ at }`);
  }
  const count = world.patches.length;

  await world.run(dev, 600_000);
  assert.equal(world.patches.length, count, 'and it does not swing');
  assert.equal(dev.capacity.health().state, 'ready');
  assert.match(dev.capacity.health().detail, /^8 slowed/);
  assert.match(dev.capacity.slowedNote('lte-w1'), /slower for now/);
});

test('quiet: every workspace has its limit back within two minutes, also when dev-api restarted in between', async() => {
  for (const restart of [false, true]) {
    const { world, dev } = await eight();
    let at = dev;

    assert.ok(Object.values(limits(world)).every((l) => l !== '4'));
    world.pods.forEach((p) => {
      p.wants = 0.05;
    });
    if (restart) {
      dev.holder = false;
      at = world.process();
    }
    await world.run(at, 120_000);
    assert.ok(world.pods.every((p) => p.limitNow() === 4), `${ restart }: ${ JSON.stringify(limits(world)) }`);
    assert.equal(at.capacity.slowedNote('lte-w1'), '');
    assert.equal(at.capacity.health().detail, '');
  }
});

test('it never touches a pod that is not Workbench\'s, one without a guarantee, a frozen one, or somebody else\'s limit', async() => {
  const world = rig();
  const dev = world.process();

  for (let i = 1; i <= 5; i++) {
    world.pod(`lte-w${ i }`, 4);
  }
  world.pod('lte-w1', 2, { name: 'my-web-server-1', labels: false });
  world.pod('lte-best', 3, { qosClass: 'BestEffort', limit: '' });
  world.pod('lte-frozen', 0);
  const theirs = world.pod('lte-theirs', 4);

  world.setLimit(theirs, '3', 'kubectl');
  await world.run(dev, 300_000);
  assert.ok(world.patches.length > 0);
  assert.deepEqual([...new Set(world.patches.map((p) => p.namespace))].sort(), ['dev-lte-w1', 'dev-lte-w2', 'dev-lte-w3', 'dev-lte-w4', 'dev-lte-w5']);
  assert.equal(theirs.limitNow(), 3);
});

test('a write refused in one namespace does not stop the others, and is not asked again at every look', async() => {
  const world = rig();
  const dev = world.process();

  for (let i = 1; i <= 6; i++) {
    world.pod(`lte-w${ i }`, 4);
  }
  let asked = 0;

  world.deny = (namespace) => {
    asked += namespace === 'dev-lte-w1' ? 1 : 0;

    return namespace === 'dev-lte-w1';
  };
  await world.run(dev, 120_000);
  assert.deepEqual([...new Set(world.patches.map((p) => p.namespace))].sort(), ['dev-lte-w2', 'dev-lte-w3', 'dev-lte-w4', 'dev-lte-w5', 'dev-lte-w6']);
  assert.equal(asked, 1);
  assert.match(dev.capacity.health().detail, /^5 slowed for now, to make room for other work\. 1 could not be slowed: Kubernetes refused the change\.$/);
});

test('only the holder writes, and a machine with room is not even listed', async() => {
  const world = rig();
  const other = world.process({ holder: false });

  for (let i = 1; i <= 8; i++) {
    world.pod(`lte-w${ i }`, 4);
  }
  await world.run(other, 60_000);
  assert.equal(world.patches.length, 0);
  const calm = rig();
  const dev = calm.process();

  calm.pod('lte-a', 1);
  await calm.run(dev, 30_000);
  calm.calls.length = 0;
  await calm.run(dev, 120_000);
  assert.ok(!calm.calls.some((c) => c.includes('labelSelector')), calm.calls.join('\n'));
});

test('a tool with no processor limit of its own gets one while the machine is full, and the whole machine back', async() => {
  const world = rig();
  const dev = world.process();
  const rancher = world.pod('lte-a', 12, { tool: 'rancher', limit: '', request: '500m' });

  await world.run(dev, 120_000);
  assert.ok(rancher.limitNow() <= 10.5 && rancher.limitNow() >= 6, `${ rancher.limitNow() }`);
  rancher.wants = 0.2;
  await world.run(dev, 120_000);
  assert.equal(rancher.limitNow(), 12);
  assert.equal(dev.capacity.health().detail, '');
});

test('Kubernetes before 1.33: no pressure in the reading, no resize, and health says so', async() => {
  const world = rig({ psi: false, resize: false });
  const dev = world.process();

  for (let i = 1; i <= 4; i++) {
    world.pod(`lte-w${ i }`, 4);
  }
  await world.run(dev, 60_000);
  assert.equal(world.patches.length, 0);
  assert.equal(dev.capacity.health().state, 'unsupported');
  assert.equal(dev.capacity.judge().effective, 'full', 'the guard still works');
});

test('Kubernetes slow twice in a row: all that is hungry goes to its floor in one look, and back in steps once it is quick', async() => {
  const world = rig();
  const dev = world.process();

  for (let i = 1; i <= 5; i++) {
    world.pod(`lte-w${ i }`, 1.6);
  }
  const calm = world.pod('lte-calm', 0.3);
  const big = world.pod('lte-big', 1.6, { request: '1' });
  const hungry = world.pods.filter((p) => p !== calm);

  await world.run(dev, 120_000);
  assert.equal(world.patches.length, 0, 'at 89% with little pressure nobody is slowed');
  world.apiMs = 1400;
  await world.run(dev, 15_000);
  assert.equal(world.patches.length, 0, 'slow once is chance');
  await world.run(dev, 15_000);
  assert.deepEqual(hungry.map((p) => p.limitNow()), [0.5, 0.5, 0.5, 0.5, 0.5, 1], 'a pod is never held under what it was promised');
  assert.deepEqual([world.patches.length, calm.limitNow()], [6, 4]);
  assert.match(world.logs.join('\n'), /Kubernetes took 1400 ms to answer, the second time in a row: what is busy goes to its floor/);
  await world.run(dev, 120_000);
  assert.deepEqual([world.patches.length, big.limitNow()], [6, 1], 'nothing is given back while it is slow, though the machine is quiet');
  world.apiMs = 20;
  await world.run(dev, 45_000);
  assert.equal(world.patches.length, 6, 'nor in its first quick minute');
  const steps = [];

  for (let i = 0; i < 8; i++) {
    await world.run(dev, 15_000);
    steps.push(hungry[0].limitNow());
  }
  // 2 is more than it wants, and at 80% nothing more is given back.
  assert.deepEqual([...new Set(steps)].filter((l) => l !== 0.5), [1, 2], `doubled at each step: ${ steps }`);
  assert.equal(hungry[0].useNow(), 1.6);
  hungry.forEach((p) => {
    p.wants = 0.8;
  });
  await world.run(dev, 90_000);
  assert.ok(world.pods.every((p) => p.limitNow() === 4), JSON.stringify(limits(world)));
  assert.match(world.logs.join('\n'), /Kubernetes answers quickly again/);
});

test('a slow Kubernetes does not wait for the 30 s between two writes, and one that is slow on a quiet machine slows nobody', async() => {
  const { world, dev } = await eight();
  const wrote = new Map(world.patches.map((p) => [p.namespace, p.at]));

  assert.equal(wrote.size, 8);
  world.apiMs = 1400;
  await world.run(dev, 15_000);
  // Written a moment ago, one after another as a full machine has it, and 16 s before the look that finds it slow.
  world.pods.forEach((p) => world.setLimit(p, '3', 'dev-api-capacity'));
  await world.run(dev, 15_000);
  assert.ok(world.pods.every((p) => p.limitNow() === 0.5), JSON.stringify(limits(world)));
  const quiet = rig();
  const other = quiet.process();

  quiet.pod('lte-a', 2);
  quiet.apiMs = 1400;
  await quiet.run(other, 90_000);
  assert.deepEqual([quiet.patches.length, quiet.calls.filter((c) => c.includes('labelSelector')).length <= 2], [0, true]);
});

test('turned off, it gives back what it took', async() => {
  const { world, dev } = await eight();

  world.settings = '{"governor":"off"}';
  await world.run(dev, 60_000);
  assert.ok(world.pods.every((p) => p.limitNow() === 4));
  assert.equal(dev.capacity.health().state, 'off');
});

test('slowed is told to everybody who may open the workspace, and to nobody else', async() => {
  const { dev } = await eight();

  assert.equal((await dev.capacity.answer(who(ANN))).slowed.length, 8);
  assert.deepEqual((await dev.capacity.answer(who(DANA, { roles: { 'lte-w2': 'viewer' } }))).slowed.map((s) => s.workspace), ['lte-w2']);
});

test('without its rights yet: the node dev-api runs on is read from /proc, and nothing is slowed', async() => {
  const world = rig({ rights: false });
  const dev = world.process();
  let ticks = 0;

  world.proc = (file) => ({
    '/proc/stat':         `cpu  ${ ticks } 0 0 500 0 0 0 0 0 0\n${ Array.from({ length: 12 }, (_, i) => `cpu${ i } 0 0 0 0 0 0 0 0 0 0`).join('\n') }\n`,
    '/proc/pressure/cpu': 'some avg10=90.00 avg60=81.50 avg300=70.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n',
    '/proc/meminfo':      'MemTotal:       65166836 kB\nMemFree: 100 kB\nMemAvailable:   40000000 kB\n',
  }[file]);
  for (let i = 0; i < 4; i++) {
    ticks += 11 * 100 * 15;
    await world.run(dev, 15_000);
  }
  const answer = await dev.capacity.answer(who(ANN));

  assert.deepEqual([answer.level, answer.reason, answer.processor.used, answer.note], ['full', 'processor', 11, '']);
  assert.ok(!('error' in answer));
  assert.equal(world.patches.length, 0);
});

test('/proc: numbers of the host, or nothing at all', () => {
  assert.equal(capacityProc({}), null);
  const here = capacityProc({ stat: 'cpu  100 1 50 900 5 2 3 4 0 0\ncpu0 1 0 0 0 0 0 0 0 0 0\ncpu1 1 0 0 0 0 0 0 0 0 0\n', meminfo: 'MemTotal: 1000 kB\nMemAvailable: 400 kB\n' });

  assert.deepEqual([here.cores, here.ticks, here.pressure, here.memoryUsed], [2, 160, 0, 600 * 1024]);
});

test('several nodes: new work is judged by the node it would go to, a tool by its workspace\'s', async() => {
  const world = rig({ nodes: [{ name: 'node-1', cores: 12 }, { name: 'node-2', cores: 12 }] });
  const dev = world.process();

  for (let i = 1; i <= 3; i++) {
    world.pod(`lte-w${ i }`, 4, { request: '3' });
  }
  world.pod('lte-other', 0.1, { node: 'node-2' });
  await world.run(dev, 60_000);
  assert.equal(dev.capacity.judge().node.name, 'node-2');
  const start = (ask) => dev.capacity.admit({ owner: ANN, ...ask }, who(ANN));

  assert.equal((await start({ kind: 'tool', workspace: 'lte-w1', tool: 'storybook' })).level, 'full');
  assert.equal(await start({ kind: 'workspace', workspace: 'lte-new' }), null);
  assert.equal(await start({ kind: 'tool', workspace: 'lte-other', tool: 'storybook' }), null);
  assert.deepEqual((await dev.capacity.answer(who(ANN))).nodes.map((n) => [n.name, n.level]), [['node-1', 'full'], ['node-2', 'ok']]);
});

test('the token goes to the kubelet alone, over TLS', async() => {
  const world = rig();
  const dev = world.process();

  await dev.reader.read();
  assert.deepEqual(world.asked, { url: 'https://node-1:10250/stats/summary?only_cpu_and_memory=true', authorization: 'Bearer sa-token' });
});

test('whose a limit is comes from the pod itself', () => {
  const pod = (manager, field = 'f:limits') => ({ metadata: { managedFields: [{ manager, time: '2026-11-12T12:00:00Z', fieldsV1: { 'f:spec': { 'f:containers': { 'k:{"name":"workspace"}': { 'f:resources': { [field]: { 'f:cpu': {} } } } } } } }] } });

  assert.equal(capacityOursAt(pod(CAPACITY_MANAGER), 'workspace'), Date.parse('2026-11-12T12:00:00Z'));
  assert.equal(capacityOursAt(pod(CAPACITY_MANAGER), 'other'), null);
  assert.equal(capacityOursAt(pod(CAPACITY_MANAGER, 'f:requests'), 'workspace'), null);
  assert.equal(capacityOursAt(pod('kubectl'), 'workspace'), null);
  assert.equal(capacityOursAt({ metadata: {} }, 'workspace'), null);
});

// -- Making room for who waits ---------------------------------------------------------------

/** The morning of 2026-12-29: a browser drawing a scene, some work beside it, and 8.7 of 12 cores in use after more. */
async function scene() {
  const world = rig();
  const dev = world.process();
  const e2e = world.pod('lte-b', 3.9, { tool: 'e2e', request: '500m' });
  const work = ['lte-a', 'lte-b', 'lte-c'].map((name) => world.pod(name, 1.6));

  await world.run(dev, 90_000);
  assert.equal(dev.capacity.judge().effective, 'full');
  assert.equal(world.patches.length, 0, 'under 9.6 nobody is slowed while nobody waits');
  work.forEach((p) => {
    p.wants = 1.33;
  });
  await world.run(dev, 90_000);
  assert.equal(dev.capacity.judge().effective, 'full', 'left only under 8');

  return {
    world, dev, e2e, work,
  };
}

test('somebody waits while cores are idle: the background tool makes the room, it starts, and the tool gets its limit back', async() => {
  const { world, dev, e2e, work } = await scene();

  assert.equal((await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'dev-server', owner: ANN, from: 'page', room: 'wait' }, who(ANN))).level, 'full');
  const asked = world.now;

  for (let t = 0; t < 20 && !world.begun.length; t++) {
    await world.run(dev, 15_000);
  }
  assert.ok(world.begun.length && world.now - asked <= 180_000, `it started after ${ (world.now - asked) / 1000 } s`);
  assert.deepEqual([...new Set(world.patches.map((p) => p.namespace))], ['dev-lte-b-e2e'], 'nobody else is slowed');
  assert.equal(world.patches.length, 1, 'in one step');
  assert.ok(e2e.limitNow() >= 2 && e2e.limitNow() < 3, `${ e2e.limitNow() }`);
  assert.ok(work.every((p) => p.limitNow() === 4));
  assert.match(dev.capacity.slowedNote('lte-b'), /slower for now/, 'and its workspace is told');
  assert.equal(dev.capacity.slowedNote('lte-a'), '');
  const began = world.now;

  await world.run(dev, 270_000);
  assert.ok(e2e.limitNow() < 3, 'not at once');
  await world.run(dev, 60_000);
  assert.equal(e2e.limitNow(), 4, `given back ${ (world.now - began) / 1000 } s after`);
  assert.equal(dev.capacity.slowedNote('lte-b'), '');
});

test('a chat that went past a full machine has room made for it too', async() => {
  const { world, dev, e2e } = await scene();

  assert.equal(await dev.capacity.admit({ kind: 'agent', workspace: 'lte-a', conversation: 'p-lte-a-1', owner: ANN, from: 'page', room: 'wait' }, who(ANN)), null);
  await world.run(dev, 15_000);
  assert.deepEqual(world.patches.map((p) => p.namespace), ['dev-lte-b-e2e']);
  assert.ok(e2e.limitNow() < 3);
});

test('short of memory, nobody is slowed for who waits: it would not help', async() => {
  const world = rig({ nodes: [{ name: 'node-1', cores: 12, memoryUsed: 58 }] });
  const dev = world.process();

  world.pod('lte-b', 3.9, { tool: 'e2e' });
  world.pod('lte-a', 4);
  await world.run(dev, 30_000);
  assert.equal((await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'dev-server', owner: ANN }, who(ANN))).reason, 'memory');
  await world.run(dev, 120_000);
  assert.equal(world.patches.length, 0);
});

test('a limit somebody set by hand on a tool is left alone while somebody waits, and stays theirs', async() => {
  const { world, dev, e2e, work } = await scene();

  world.setLimit(e2e, '2500m', 'kubectl-patch');
  work.forEach((p) => {
    p.wants = 2.2;
  });
  await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'dev-server', owner: ANN }, who(ANN));
  await world.run(dev, 60_000);
  assert.ok(world.patches.length > 0);
  assert.ok(!world.patches.some((p) => p.namespace === 'dev-lte-b-e2e'));
  work.forEach((p) => {
    p.wants = 0.05;
  });
  await world.run(dev, 600_000);
  assert.equal(e2e.limitNow(), 2.5);
  assert.ok(work.every((p) => p.limitNow() === 4), 'the governor\'s own are given back');
});

test('while somebody waits, a pod is still written at most once in 30 s, and never under half a core', async() => {
  const world = rig();
  const dev = world.process();

  for (let i = 1; i <= 6; i++) {
    world.pod(`lte-w${ i }`, 4, { tool: i % 2 ? 'e2e' : '' });
  }
  await world.run(dev, 30_000);
  await dev.capacity.admit({ kind: 'run', run: 'r1', automation: 'nightly', owner: ANN, from: 'automation' });
  await world.run(dev, 240_000);
  for (const p of world.pods) {
    const at = world.patches.filter((x) => x.namespace === p.namespace).map((x) => x.at);

    assert.ok(at.every((t, i) => !i || t - at[i - 1] >= 30_000), `${ p.namespace }: ${ at }`);
    assert.ok(p.limitNow() >= 0.5);
  }
  assert.deepEqual(world.begun, ['run::::r1']);
});
