// What was started lately is counted at its usual cost until that is seen: and no longer than there is something to come
// (the verifier's V99: a Storybook stopped after three minutes kept a machine with four cores full for two more).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANN, rig, who } from './capacity-rig.mjs';

const small = { nodes: [{ name: 'node-1', cores: 4 }] };
const tool = (workspace, name = 'storybook') => ({ kind: 'tool', workspace, tool: name, namespace: `dev-${ workspace }-${ name }`, owner: ANN, from: 'page', room: 'wait' });

/** A machine with four cores, `other` of them in use by what is no part of this, and what is still to come on it. */
async function machine(options = small, other = 1.2) {
  const world = rig(options);
  const dev = world.process();

  world.other['node-1'] = other;
  await world.run(dev, 30_000);

  return {
    world, dev, stop: (pod) => world.pods.splice(world.pods.indexOf(pod), 1), coming: () => {
      const { cores, count } = dev.capacity.judge().coming;

      return [Math.round(cores * 100) / 100, count];
    },
  };
}

/** How long, in seconds, until something else that needs room is let go, five minutes at most. */
async function waited(world, dev) {
  assert.ok(await dev.capacity.admit({ kind: 'start', workspace: 'lte-other', owner: ANN, from: 'page', room: 'wait' }, who(ANN)), 'there is no room now');
  const from = world.now;

  while (!world.begun.length && world.now - from < 300_000) {
    await world.run(dev, 15_000);
  }

  return (world.now - from) / 1000;
}

test('a tool that is stopped makes room within two minutes, however new it is', async() => {
  for (const stopped of [true, false]) {
    const { world, dev, stop } = await machine();

    assert.equal(await dev.capacity.admit(tool('lte-a'), who(ANN)), null);
    const pod = world.pod('lte-a', 0.05, { tool: 'storybook' });

    await world.run(dev, 90_000);
    if (stopped) {
      stop(pod);
    }
    const took = await waited(world, dev);

    assert.ok(stopped ? took <= 120 : took > 180, `${ stopped ? 'stopped' : 'still there' }: ${ took } s`);
  }
});

test('a workspace that is paused comes to nothing more, nor does the agent started in it; back again, it does', async() => {
  for (const kind of ['start', 'agent']) {
    const { world, dev, stop, coming } = await machine();

    assert.equal(await dev.capacity.admit({ kind, workspace: 'lte-a', conversation: 'p-lte-a-1', owner: ANN, from: 'page' }, who(ANN)), null);
    await world.run(dev, 15_000);
    assert.equal(coming()[1], 1, `${ kind }: its pod is not there yet`);
    const pod = world.pod('lte-a', 0.05);

    await world.run(dev, 15_000);
    assert.equal(coming()[1], 1, kind);
    stop(pod);
    await world.run(dev, 15_000);
    assert.deepEqual(coming(), [0, 0], `${ kind }: paused`);
    world.pod('lte-a', 0.05);
    await world.run(dev, 15_000);
    assert.equal(coming()[1], 1, `${ kind }: only its pod was another`);
  }
});

test('pods that cannot be read have not stopped', async() => {
  // The node itself is still read from /proc, or not at all.
  for (const proc of [true, false]) {
    const { world, dev, coming } = await machine();
    let ticks = 0;

    await dev.capacity.admit(tool('lte-a'), who(ANN));
    world.pod('lte-a', 0.05, { tool: 'storybook' });
    await world.run(dev, 30_000);
    world.kubelet = false;
    world.proc = proc && ((file) => ({
      '/proc/stat':    `cpu  ${ ticks } 0 0 500 0 0 0 0 0 0\n${ [0, 1, 2, 3].map((i) => `cpu${ i } 0 0 0 0 0 0 0 0 0 0`).join('\n') }\n`,
      '/proc/meminfo': 'MemTotal: 65166836 kB\nMemAvailable: 40000000 kB\n',
    }[file]));
    for (let i = 0; i < 3; i++) {
      ticks += 1.2 * 100 * 15;
      await world.run(dev, 15_000);
    }
    assert.equal(dev.reader.last().nodes[0].read, proc ? 'proc' : 'kubelet', 'what is read now, or was last');
    assert.equal(coming()[1], 1);
  }
});

test('a tool stopped before any pod of it was seen is known by its namespace', async() => {
  const { world, dev, coming } = await machine();

  await dev.capacity.admit(tool('lte-a'), who(ANN));
  await world.run(dev, 15_000);
  assert.equal(coming()[1], 1, 'it is being made');
  world.made = [{ namespace: 'dev-lte-a-storybook', workspace: 'lte-a', tool: 'storybook', owner: ANN }];
  await world.run(dev, 15_000);
  assert.equal(coming()[1], 1, 'and pulls its image');
  world.made = [];
  await world.run(dev, 15_000);
  assert.deepEqual(coming(), [0, 0]);
});

test('what a start has come to is not still to come once it needs less; its first seconds alone say nothing', async() => {
  const { world, dev, coming } = await machine({ nodes: [{ name: 'node-1', cores: 12 }] });

  await dev.capacity.admit(tool('lte-built'), who(ANN));
  const built = world.pod('lte-built', 2, { tool: 'storybook' });

  await world.run(dev, 105_000);
  built.wants = 0.05;
  await world.run(dev, 90_000);
  assert.deepEqual(coming(), [0, 1], 'its build is over');
  world.pods.splice(0);
  await world.run(dev, 200_000);

  await dev.capacity.admit(tool('lte-slow'), who(ANN));
  const slow = world.pod('lte-slow', 2, { tool: 'storybook' });

  await world.run(dev, 15_000);
  slow.wants = 0.05;
  await world.run(dev, 120_000);
  assert.ok(coming()[0] > 1, `it installs, and its build is to come: ${ coming()[0] }`);
});

test('what the governor holds comes to no more than its limit, so holding it makes room at once', async() => {
  const { world, dev } = await machine(small, 1.8);

  await dev.capacity.admit(tool('lte-a', 'e2e'), who(ANN));
  const pod = world.pod('lte-a', 1, { tool: 'e2e', limit: '2' });

  await world.run(dev, 30_000);
  const took = await waited(world, dev);

  assert.ok(pod.limitNow() < 0.6, `${ pod.limitNow() }`);
  assert.ok(took <= 240, `${ took } s`);
});

test('started again, a tool is counted once', async() => {
  const { world, dev, stop, coming } = await machine({ nodes: [{ name: 'node-1', cores: 12 }] });

  for (let i = 0; i < 2; i++) {
    assert.equal(await dev.capacity.admit(tool('lte-a'), who(ANN)), null);
    const pod = world.pod('lte-a', 0, { tool: 'storybook' });

    await world.run(dev, 30_000);
    if (!i) {
      stop(pod);
    }
  }
  assert.deepEqual(coming(), [2, 1]);
});

test('a workspace deleted or paused while it was set up has no agent to come', async() => {
  for (const how of ['deleted', 'paused', 'set up']) {
    const { world, dev, stop, coming } = await machine({ nodes: [{ name: 'node-1', cores: 12 }] });

    world.setups.push({ name: 'lte-a', owner: ANN, title: 'Fix #1', inLine: '', settingUp: true });
    assert.equal(await dev.capacity.admit({ kind: 'workspace', workspace: 'lte-a', what: 'Fix #1', owner: ANN, from: 'page' }, who(ANN)), null);
    const pod = world.pod('lte-a', 0.05);

    await world.run(dev, 30_000);
    if (how === 'deleted') {
      world.goneWorkspaces = ['lte-a'];
    } else if (how === 'paused') {
      stop(pod);
      await world.run(dev, 15_000);
    }
    world.setups.splice(0);
    await world.run(dev, 15_000);
    assert.equal(coming()[1], how === 'set up' ? 1 : 0, how);
    assert.deepEqual(world.line().starts.map((s) => s.kind), how === 'set up' ? ['agent'] : [], how);
  }
});
