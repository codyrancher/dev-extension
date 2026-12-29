// Thirteen workspaces asked for in a row, each with a first message, walked by the clock on four sizes of machine: how
// long until the last one is let go, and that none is let go while what went before it could still fill the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAPACITY_DEFAULTS, capacityReserve } from '../capacity.mjs';
import { ANN, rig, who } from './capacity-rig.mjs';

/** How long each setup takes, in seconds. */
const SETUPS = [40, 120, 180, 60, 90, 150, 45, 100, 170, 75, 130, 55, 180];
/** The quickest of them only: the agents pile up fastest, before any of them is seen to use anything. */
const QUICK = SETUPS.map(() => 40);
/** An agent's CLI is up this long after its setup, and one that works does so for this long. */
const CLI_MS = 15_000;
const TURN_MS = 10 * 60_000;
/** What the machine itself uses: 15% of four cores. */
const OTHER = 0.6;
const STEP = 5_000;

/** Ask for the thirteen at once and let time pass as dev-api's loops do; `agent` is the cores each agent then uses. */
async function walk(cores, agent, setups = SETUPS) {
  const world = rig({ nodes: [{ name: 'node-1', cores }] });
  const dev = world.process();
  const room = cores - capacityReserve(cores);
  const out = { minutes: [], atOnce: 0, promised: 0 };

  world.other['node-1'] = OTHER;
  await world.run(dev, 30_000);
  const began = world.now;

  for (const [i, seconds] of setups.entries()) {
    const row = { name: `lte-issue-${ 101 + i }`, owner: ANN, title: `Fix #${ 101 + i }`, inLine: '', settingUp: false, takes: seconds * 1000 };

    world.setups.push(row);
    const line = await dev.capacity.admit({ kind: 'workspace', workspace: row.name, what: row.title, owner: ANN, from: 'page', room: 'wait' }, who(ANN));

    row.inLine = line?.id || '';
    row.settingUp = !line;
  }
  for (let t = 0; t < 4 * 60 * 60_000 && out.minutes.length < setups.length; t += STEP) {
    const since = (row) => (row.at ? world.now - row.at - row.takes : -1);

    for (const row of world.setups.filter((s) => s.at)) {
      row.settingUp = since(row) < 0;
      row.pod.wants = row.settingUp ? 0.3 : (since(row) >= CLI_MS && since(row) < CLI_MS + TURN_MS ? agent : 0.02);
    }
    for (const row of world.setups.filter((s) => s.settingUp && !s.at)) {
      // What was let go before it comes to this much, seen or not: no more than it is held to while others wait.
      const before = world.setups.filter((s) => s.at).map((s) => Math.min(s.pod.limitNow(), s.settingUp ? Math.min(3, room / 2) : (since(s) < CLI_MS + TURN_MS ? agent : 0)));

      out.promised = Math.max(out.promised, 100 * before.reduce((sum, c) => sum + c, OTHER) / room);
      row.at = world.now;
      row.pod = world.pod(row.name, 0.3);
      out.minutes.push((row.at - began) / 60_000);
    }
    out.atOnce = Math.max(out.atOnce, world.setups.filter((s) => s.settingUp).length);
    world.pass(STEP);
    if (t % 15_000 === 0) {
      await dev.capacity.look();
    }
    await dev.capacity.tick();
    await new Promise((resolve) => setImmediate(resolve));
  }

  return { ...out, last: out.minutes.at(-1) };
}

// [cores, minutes at most with agents that wait for an answer, the same with agents that work ten minutes each].
for (const [cores, idle, works] of [[4, 45, 145], [8, 27, 57], [12, 17, 41], [32, 11, 13]]) {
  test(`${ cores } cores: a setup that ended leaves its place to the next, and the first ones' use is seen before the rest go`, async(t) => {
    for (const [agent, most, setups] of [[0.05, idle, SETUPS], [1.5, works, SETUPS], [1.5, works, QUICK]]) {
      const seen = await walk(cores, agent, setups);

      t.diagnostic(`${ cores } cores, agents at ${ agent }${ setups === QUICK ? ', quick setups' : '' }: the last was let go after ${ seen.last?.toFixed(1) } min`);
      assert.equal(seen.minutes.length, SETUPS.length, 'all were let go');
      assert.ok(seen.last <= most, `the last was let go after ${ seen.last.toFixed(1) } minutes, ${ most } at most`);
      assert.equal(seen.atOnce, 2, 'two setups at a time');
      assert.ok(seen.promised < CAPACITY_DEFAULTS.fullAt, `one was let go with ${ Math.round(seen.promised) }% promised already`);
    }
  });
}
