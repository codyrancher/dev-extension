// The guard and its line, against a made-up cluster: who starts, who waits, and what a restart leaves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capacityKeptBody } from '../dev-api/capacity.mjs';
import { ANN, DANA, rig, who } from './capacity-rig.mjs';

const workspace = (n, more = {}) => ({ kind: 'workspace', workspace: `lte-issue-${ n }`, what: `Fix #${ n }`, owner: ANN, from: 'page', ...more });
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A workspace asked for as dev-api does: its setup is held by the entry it waits as, or goes on. */
async function ask(world, dev, n, more = {}, as = who(ANN)) {
  const setup = { name: `lte-issue-${ n }`, owner: more.owner || ANN, title: `Fix #${ n }`, inLine: '', settingUp: false };

  world.setups.push(setup);
  const line = await dev.capacity.admit(workspace(n, more), as);

  setup.inLine = line?.id || '';
  setup.settingUp = !line;

  return line;
}

async function quiet(options) {
  const world = rig(options);
  const dev = world.process();

  await world.run(dev, 30_000);

  return { world, dev };
}

/** The machine at its limit: three workspaces that take all they are given. */
async function full(options) {
  const world = rig(options);
  const dev = world.process();

  ['lte-a', 'lte-b', 'lte-c'].forEach((name) => world.pod(name, 4));
  await world.run(dev, 30_000);

  return { world, dev };
}

test('thirteen workspaces pressed at once: two are set up, the rest say their place, and all start in the end', async() => {
  const { world, dev } = await quiet();
  const lines = await Promise.all(Array.from({ length: 13 }, (_, i) => ask(world, dev, 101 + i, { room: 'wait' })));

  assert.deepEqual(lines.map((l) => l?.place || 0), [0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(world.setups.filter((s) => s.settingUp).length, 2);
  let most = 0;

  // Each setup takes two minutes and its agent then works, little by little ending again.
  for (let t = 0; t < 400 && world.setups.some((s) => s.inLine || s.settingUp); t++) {
    for (const s of world.setups.filter((x) => x.settingUp)) {
      s.steps = (s.steps || 0) + 1;
      if (s.steps === 1) {
        world.pod(s.name, 3);
      }
      if (s.steps === 8) {
        s.settingUp = false;
        world.pods.find((p) => p.workspace === s.name).wants = 0.05;
      }
    }
    most = Math.max(most, world.setups.filter((s) => s.settingUp).length);
    await world.run(dev, 15_000);
  }
  assert.equal(most, 2, 'never more than two at a time');
  assert.equal(world.begun.length, 11);
  assert.deepEqual(world.begun, Array.from({ length: 11 }, (_, i) => `workspace:lte-issue-${ 103 + i }:::`), 'in the order they were pressed');
  assert.deepEqual(world.line().entries, []);
});

test('full: everything that starts waits, and says so in words an agent can use', async() => {
  const { dev } = await full();
  const line = await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'dev-server', what: 'Dev server for lte-a', owner: ANN, from: 'agent', body: { minutes: 30 } }, who(ANN));

  assert.deepEqual([line.place, line.of, line.for, line.level, line.from, line.mayStartNow, line.mayTakeOut], [1, 1, 'room', 'full', 'agent', false, true]);
  assert.match(line.text, /^Waiting for room: this Rancher is full\. The dev server is next in line and starts by itself\./);
  const again = await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'dev-server', owner: ANN, from: 'agent' }, who(ANN));

  assert.equal(again.id, line.id, 'asked again, it is the same entry');
  const storybook = await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'storybook', owner: ANN }, who(ANN));

  assert.equal(storybook.place, 2);
});

test('busy: everything starts, however it is asked for; setups still take turns', async() => {
  const world = rig();
  const dev = world.process();

  world.pod('lte-a', 4);
  world.pod('lte-b', 2.8);
  await world.run(dev, 30_000);
  assert.equal(dev.capacity.judge().effective, 'busy');
  const tool = (n, room) => dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: n, owner: ANN, room }, who(ANN));

  assert.equal(await tool('firefox', undefined), null);
  assert.equal(await tool('firefox', 'wait'), null, 'a press on the page');
  assert.equal(dev.capacity.judge().effective, 'busy');
  assert.deepEqual(world.line().entries, []);
  assert.equal(await dev.capacity.admit({ kind: 'start', workspace: 'lte-p1', owner: ANN, room: 'wait' }, who(ANN)), null);
});

test('start now at full is an administrator\'s; from the line it says who may, and take out ends it', async() => {
  const { world, dev } = await full();
  const start = (n, as) => dev.capacity.admit({ kind: 'start', workspace: `lte-p${ n }`, owner: ANN, room: 'now' }, as);

  assert.equal((await start(1, who(ANN))).for, 'room');
  assert.equal(await start(2, who(DANA, { admin: true })), null);
  const { id } = world.line().entries[0];

  assert.deepEqual((await dev.capacity.act({ do: 'start', ids: [id] }, who(ANN))).refused, [{ id, why: 'This Rancher is full, so only an administrator starts it now.' }]);
  assert.deepEqual((await dev.capacity.act({ do: 'start', ids: [id] }, who(DANA))).refused[0].why, 'It is not yours.');
  assert.deepEqual((await dev.capacity.act({ do: 'start', ids: [id, 'q-gone'] }, who(DANA, { admin: true }))).done, [id, 'q-gone']);
  await settle();
  assert.deepEqual(world.begun, ['start:lte-p1:::']);
  assert.equal(world.line().ended[0].by, 'person');
  await start(3, who(ANN));
  const three = world.line().entries[0].id;

  assert.deepEqual((await dev.capacity.act({ do: 'take-out', ids: [three] }, who(ANN))).line, []);
  assert.deepEqual(world.dropped, ['start:lte-p3:::']);
  assert.deepEqual([world.line().ended[1].how, world.line().ended[1].by], ['taken-out', '']);
  await assert.rejects(() => dev.capacity.act({ do: 'all' }, who(ANN)), { status: 400 });
});

test('room comes back: what waited starts by itself, taking turns between people', async() => {
  const { world, dev } = await full();

  for (const [n, owner] of [[1, ANN], [2, ANN], [3, ANN], [4, DANA]]) {
    await dev.capacity.admit({ kind: 'start', workspace: `lte-p${ n }`, owner, room: 'wait' }, who(owner));
  }
  const seen = await dev.capacity.answer(who(ANN));

  assert.deepEqual(seen.line.map((l) => l.workspace), ['lte-p1', 'lte-p2', 'lte-p3']);
  assert.deepEqual(seen.line.map((l) => l.place), [1, 3, 4]);
  assert.equal(seen.ahead, 1);
  await world.run(dev, 60_000);
  assert.deepEqual(world.begun, []);
  world.pods.forEach((p) => {
    p.wants = 0.05;
  });
  await world.run(dev, 240_000);
  assert.deepEqual(world.begun, ['start:lte-p1:::', 'start:lte-p4:::', 'start:lte-p2:::', 'start:lte-p3:::']);
  const ended = (await dev.capacity.answer(who(DANA))).ended;

  assert.deepEqual(ended.map((e) => [e.workspace, e.how, e.by]), [['lte-p4', 'started', 'room']]);
  assert.ok(ended[0].waited > 60);
  assert.equal(ended[0].owner, undefined);
});

test('what only waited for its turn is not said to have waited for room', async() => {
  const { world, dev } = await quiet();

  for (const n of [1, 2, 3]) {
    await ask(world, dev, n);
  }
  world.setups[0].settingUp = false;
  await world.run(dev, 15_000);
  assert.deepEqual(world.line().ended.map((e) => e.by), ['turn']);
});

test('a restart loses nothing: the line, what was just started, and a start cut off in the middle', async() => {
  const { world, dev } = await full();

  await dev.capacity.admit({ kind: 'start', workspace: 'lte-p1', owner: ANN }, who(ANN));
  await dev.capacity.admit({ kind: 'start', workspace: 'lte-p2', owner: ANN }, who(ANN));
  world.beginning = (entry, process) => (process === dev ? new Promise(() => {}) : null);
  world.pods.forEach((p) => {
    p.wants = 0.05;
  });
  await world.run(dev, 150_000);
  assert.deepEqual(world.line().going.map((e) => e.workspace), ['lte-p1', 'lte-p2'], 'the first process never came back from them');
  dev.holder = false;
  world.begun.length = 0;
  const next = world.process();

  await world.run(next, 15_000);
  assert.deepEqual(world.begun, ['start:lte-p1:::', 'start:lte-p2:::']);
  assert.deepEqual(world.line().going, []);
  const at = next.capacity.judge();

  assert.ok(at.coming.count >= 1, 'what the first one started still counts');
});

test('two processes during a roll write one line: a stale write is made again on what is there', async() => {
  const { world, dev } = await full();
  const other = world.process({ holder: false });

  await other.capacity.look();
  await dev.capacity.admit({ kind: 'start', workspace: 'lte-p1', owner: ANN }, who(ANN));
  await other.capacity.admit({ kind: 'start', workspace: 'lte-p2', owner: ANN }, who(ANN));
  await dev.capacity.admit({ kind: 'start', workspace: 'lte-p3', owner: ANN }, who(ANN));
  assert.deepEqual(world.line().entries.map((e) => e.workspace), ['lte-p1', 'lte-p2', 'lte-p3']);
});

test('the guard is never the outage: with nothing readable or nothing writable, everything starts', async() => {
  const world = rig();
  const dev = world.process();

  world.kubelet = false;
  await dev.capacity.look();
  assert.equal(await dev.capacity.admit(workspace(1), who(ANN)), null);
  const answer = await dev.capacity.answer(who(ANN));

  assert.deepEqual([answer.level, answer.note, answer.processor, answer.users], ['ok', 'How much is in use could not be read, so nothing waits.', null, []]);
  const { world: other, dev: busy } = await full();

  other.fail = (method) => method !== 'GET';
  assert.equal(await busy.capacity.admit({ kind: 'start', workspace: 'lte-p1', owner: ANN }, who(ANN)), null);
});

test('a reading that stops is believed for a short while, then there is room', async() => {
  const { world, dev } = await full();

  world.kubelet = false;
  await world.run(dev, 60_000);
  assert.equal(dev.capacity.judge().effective, 'full');
  await world.run(dev, 60_000);
  assert.equal(dev.capacity.judge().effective, 'ok');
});

test('a start that fails is tried again; one that is refused ends, and says why', async() => {
  const { world, dev } = await full();
  let tries = 0;

  await dev.capacity.admit({ kind: 'start', workspace: 'lte-p1', owner: ANN }, who(ANN));
  await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'dev-server', owner: ANN }, who(ANN));
  world.beginning = (entry) => {
    if (entry.kind === 'tool') {
      throw Object.assign(new Error('All 3 dev servers on this Rancher are in use right now.'), { status: 409 });
    }
    tries += 1;
    if (tries < 3) {
      throw new Error('the apiserver is restarting');
    }
  };
  world.pods.forEach((p) => {
    p.wants = 0.05;
  });
  await world.run(dev, 300_000);
  assert.equal(tries, 3);
  assert.deepEqual(world.line().ended.map((e) => [e.kind, e.how, e.why]).sort(), [['start', 'started', ''], ['tool', 'failed', 'All 3 dev servers on this Rancher are in use right now.']]);
  assert.deepEqual([world.line().entries, world.line().going], [[], []]);
  const told = async(as) => (await dev.capacity.answer(as)).ended.map((e) => [e.kind, e.mine]).sort();

  assert.deepEqual(await told(who(DANA, { admin: true })), [['start', false], ['tool', false]]);
  await world.run(dev, 3 * 60 * 60_000, 600_000);
  assert.deepEqual(await told(who(ANN)), [['tool', true]], 'why one did not start is there for a day');
});

test('a start Rancher itself does not answer keeps its place for ten minutes, and then says so in a person\'s words', async() => {
  const webhook = Object.assign(new Error('500 from /api/v1/namespaces: Internal error occurred: failed calling webhook "rancher.cattle.io.namespaces": no endpoints available'), { status: 500 });
  const slow = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

  for (const [away, how, why] of [[3 * 60_000, 'started', ''], [60 * 60_000, 'failed', 'Rancher did not answer. Start it again.']]) {
    const { world, dev } = await full();
    let asked = 0;

    await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'storybook', owner: ANN }, who(ANN));
    world.pods.forEach((p) => {
      p.wants = 0.05;
    });
    let back = 0;
    let own = 0;

    world.beginning = () => {
      asked += 1;
      back = back || world.now + away;
      if (world.now < back) {
        throw asked % 2 ? webhook : slow;
      }
      own += 1;
      if (own < 3) {
        throw new Error('the App is not there yet');
      }
    };
    await world.run(dev, 9 * 60_000);
    assert.ok(asked > 4, `${ asked }`);
    assert.equal(own, how === 'started' ? 3 : 0, 'and its own three tries are still to come');
    assert.equal(world.line().entries.length + world.line().going.length, how === 'started' ? 0 : 1, 'still in line');
    await world.run(dev, 3 * 60_000);
    assert.deepEqual(world.line().ended.map((e) => [e.how, e.why]), [[how, why]]);
  }
});

test('what keeps failing to start is not counted as on its way, so it holds nobody else back', async() => {
  const { world, dev } = await full();

  for (const name of ['lte-a', 'lte-b', 'lte-c']) {
    await dev.capacity.admit({ kind: 'tool', workspace: name, tool: 'dev-server', owner: ANN }, who(ANN));
  }
  world.beginning = () => {
    throw new Error('the App is not there yet');
  };
  world.pods.forEach((p) => {
    p.wants = 0.05;
  });
  await world.run(dev, 200_000);
  assert.deepEqual(world.line().ended.map((e) => e.how), ['failed', 'failed', 'failed']);
  const { level, reason } = await dev.capacity.answer(who(ANN));

  assert.deepEqual([level, reason, world.line().starts], ['ok', '', []]);
});

test('starting from the line goes through the guard again without waiting on itself', async() => {
  const { world, dev } = await full();
  const tool = { kind: 'tool', workspace: 'lte-a', tool: 'storybook', owner: ANN };
  const answers = [];

  await dev.capacity.admit(tool, who(ANN));
  world.beginning = async() => answers.push(await dev.capacity.admit(tool, who(ANN)));
  world.pods.forEach((p) => {
    p.wants = 0.05;
  });
  await world.run(dev, 150_000);
  assert.deepEqual(answers, [null]);
});

test('a setup held with no entry, as after the line was lost, is put back; a deleted workspace leaves the line', async() => {
  const { world, dev } = await full();

  await ask(world, dev, 1);
  await ask(world, dev, 2);
  world.maps.clear();
  await dev.store.load();
  await dev.capacity.tick();
  assert.deepEqual(world.line().entries.map((e) => e.workspace), ['lte-issue-1', 'lte-issue-2']);
  world.goneWorkspaces = ['lte-issue-1'];
  world.setups.shift();
  await dev.capacity.tick();
  assert.deepEqual(world.line().entries.map((e) => e.workspace), ['lte-issue-2']);
});

test('opening a paused workspace while there is no room neither starts nor waits', async() => {
  const { world, dev } = await full();

  assert.deepEqual(dev.capacity.held('lte-p1', who(ANN)), { level: 'full', reason: 'processor', mayStartNow: false });
  assert.deepEqual(world.line().entries, []);
  const { dev: roomy } = await quiet();

  assert.equal(roomy.capacity.held('lte-p1', who(ANN)), null);
});

test('a message to a paused workspace puts it at the front, where it still waits for room', async() => {
  const { dev } = await full();

  await dev.capacity.admit({ kind: 'start', workspace: 'lte-p1', owner: ANN }, who(ANN));
  const line = await dev.capacity.admit({ kind: 'start', workspace: 'lte-p2', owner: ANN, front: true }, who(ANN));

  assert.deepEqual([line.place, line.for], [1, 'room']);
});

test('late is said after half an hour', async() => {
  // Short of memory: for the processor, room would be made and it would start.
  const { world, dev } = await full({ nodes: [{ name: 'node-1', cores: 12, memoryUsed: 58 }] });

  await dev.capacity.admit({ kind: 'start', workspace: 'lte-p1', owner: ANN }, who(ANN));
  await world.run(dev, 29 * 60_000);
  assert.equal((await dev.capacity.answer(who(ANN))).line[0].late, false);
  await world.run(dev, 2 * 60_000);
  assert.equal((await dev.capacity.answer(who(ANN))).line[0].late, true);
});

test('what is kept of a tool\'s request is its lease and plain values: with a secret in it, it starts instead', async() => {
  assert.deepEqual(capacityKeptBody({ minutes: 30, values: { rancherUrl: 'https://rancher.example' }, room: 'wait' }), { minutes: 30, values: { rancherUrl: 'https://rancher.example' } });
  assert.deepEqual(capacityKeptBody(undefined), {});
  assert.equal(capacityKeptBody({ values: { apiToken: 'x' } }), null);
  assert.equal(capacityKeptBody({ values: { deep: {} } }), null);
  assert.equal(capacityKeptBody({ values: { rancherUrl: 'https://admin:x@rancher.example' } }), null);
  const { world, dev } = await full();

  assert.equal(await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'dev-server', owner: ANN, body: { values: { password: 'x' } } }, who(ANN)), null);
  assert.ok(!world.maps.get('dev-capacity').data['line.json'].includes('password'));
});

test('other people\'s work: a count and a share, and never a name', async() => {
  const { world, dev } = await full();

  world.pod('lte-quokka', 0.5, { owner: DANA, memory: 3 });
  world.titles['lte-quokka'] = { title: 'Something private' };
  await dev.capacity.admit({ kind: 'start', workspace: 'lte-secret', owner: DANA }, who(DANA));
  await world.run(dev, 30_000);
  const text = JSON.stringify(await dev.capacity.answer(who(ANN)));

  assert.ok(!/quokka|private|secret|user-bbbbb|Dana/.test(text), text);
  assert.equal(JSON.parse(text).others.count, 1);
  const shared = await dev.capacity.answer(who(ANN, { roles: { 'lte-quokka': 'viewer' } }));
  const row = shared.users.find((u) => u.workspace === 'lte-quokka');

  assert.deepEqual([row.what, row.owner, row.mine, row.mayPause, shared.others], ['Something private', 'Dana', false, false, null]);
  const admin = await dev.capacity.answer(who('local---user-ccccc', { admin: true }));

  assert.ok(admin.users.every((u) => u.mayPause && u.needsReason));
  assert.equal(admin.line.length, 1);
});

test('the largest users: with their tools, of the whole the level uses, and what pausing loses', async() => {
  const { world, dev } = await full();

  world.pod('lte-a', 1, { tool: 'dev-server' });
  world.agents['lte-b'] = [{ state: 'working', since: '2026-11-12T11:00:00Z' }];
  await world.run(dev, 90_000);
  const answer = await dev.capacity.answer(who(ANN));

  assert.deepEqual([answer.level, answer.reason, answer.processor.of, answer.processor.reserve], ['full', 'processor', 12, 2]);
  assert.ok(answer.processor.share >= 90, `full reads as full: ${ answer.processor.share }`);
  assert.equal(answer.users[0].workspace, 'lte-a');
  assert.deepEqual(answer.users[0].doing.map((d) => d.kind), ['command', 'server']);
  assert.deepEqual(answer.users.find((u) => u.workspace === 'lte-b').doing, [{ kind: 'working', since: '2026-11-12T11:00:00Z' }]);
  const pause = dev.capacity.pauseLook('lte-b', who(ANN));

  assert.deepEqual([pause.ask, pause.mayPause, pause.needsReason], [true, true, false]);
  assert.equal(dev.capacity.pauseLook('lte-b', who(DANA)).mayPause, false);
});

test('added up, the shares are never more than the bar, whatever is short and however far over it is', async() => {
  const parts = (answer) => [...answer.users, answer.others, answer.rest].reduce((sum, part) => sum + (part?.share || 0), 0);
  const near = (answer, bar, least) => assert.ok(parts(answer) <= bar && parts(answer) >= bar - least, `${ parts(answer) } of ${ bar }`);
  const { world, dev } = await full();
  const processor = await dev.capacity.answer(who(ANN));

  // Eleven cores in use of the ten there are for work: of the ten, 34% three times and 8% for the rest are 110%.
  assert.deepEqual([processor.reason, processor.processor.share, processor.users.map((u) => u.share)], ['processor', 100, [30, 30, 30]]);
  near(processor, 100, 4);
  world.pods.forEach((p) => {
    p.owner = DANA;
  });
  near(await dev.capacity.answer(who(ANN)), 100, 2);

  // Eight alike, whose halves would all be rounded up.
  const eight = rig();
  const dev8 = eight.process();

  Array.from({ length: 8 }, (_, i) => eight.pod(`lte-${ i }`, 1.15));
  await eight.run(dev8, 30_000);
  const alike = await dev8.capacity.answer(who(ANN));

  assert.deepEqual([alike.processor.share, new Set(alike.users.map((u) => u.share))], [100, new Set([11])]);
  near(alike, 100, 12);

  // Memory, where the pods are measured to hold more than the machine says is in use.
  const short = rig({ nodes: [{ name: 'node-1', cores: 12, memoryUsed: 60 }] });
  const devM = short.process();

  ['lte-a', 'lte-b'].forEach((name) => short.pod(name, 0.1, { memory: 35 }));
  await short.run(devM, 30_000);
  const memory = await devM.capacity.answer(who(ANN));

  assert.deepEqual([memory.reason, memory.rest.share], ['memory', 0]);
  near(memory, memory.memory.share, 2);
});

test('a workspace has one name everywhere: its title, else its pull request\'s or issue\'s, else its own without `lte-`', async() => {
  const { world, dev } = await full();
  const wait = (entry) => dev.capacity.admit({ owner: ANN, ...entry }, who(ANN));

  world.titles['lte-a'] = { title: 'Fix #1', about: 'Menu stays open' };
  world.titles['lte-b'] = { about: 'Menu stays open' };
  const users = (await dev.capacity.answer(who(ANN))).users;

  assert.deepEqual(['lte-a', 'lte-b', 'lte-c'].map((name) => users.find((u) => u.workspace === name).what), ['Fix #1', 'Menu stays open', 'c']);
  assert.deepEqual(['lte-a', 'lte-b', 'lte-c'].map((name) => dev.capacity.pauseLook(name, who(ANN)).what), ['Fix #1', 'Menu stays open', 'c']);
  // An entry kept with the bare name, as 0.3.1070 did too, and what is about it is not said twice.
  const said = async(entry) => {
    const { what, about } = await wait(entry);

    return [what, about];
  };

  assert.deepEqual(await said({ kind: 'start', workspace: 'lte-p1', what: 'lte-p1' }), ['p1', '']);
  assert.deepEqual(await said({ kind: 'start', workspace: 'lte-b', what: 'lte-b' }), ['Menu stays open', '']);
  assert.deepEqual(await said({ kind: 'agent', workspace: 'lte-b', conversation: 'mc-1', what: 'Second look', from: 'agent' }), ['Second look', 'Menu stays open']);
  assert.deepEqual(await said({ kind: 'tool', workspace: 'lte-a', tool: 'dev-server', what: 'Dev server for lte-a' }), ['Dev server for “Fix #1”', 'Menu stays open']);
  assert.deepEqual(await said({ kind: 'tool', workspace: 'lte-b', tool: 'storybook', what: 'Storybook for lte-b' }), ['Storybook for “Menu stays open”', '']);
  assert.deepEqual(await said({ kind: 'tool', workspace: '', tool: 'u-notes', namespace: 'dev-u-notes', what: 'Notes for lte-a' }), ['Notes for lte-a', '']);
  await dev.capacity.act({ do: 'take-out', ids: (await dev.capacity.answer(who(ANN))).line.map((l) => l.id) }, who(ANN));
  assert.deepEqual((await dev.capacity.answer(who(ANN))).ended.map((e) => e.what), ['p1', 'Menu stays open', 'Second look', 'Dev server for “Fix #1”', 'Storybook for “Menu stays open”', 'Notes for lte-a']);
});

test('short of pods, or with room and a start that finds none, the idle ones are listed too, the longest idle first; busy or full, only what uses it', async() => {
  const world = rig({ nodes: [{ name: 'node-1', cores: 12, podsOf: 8 }] });
  const dev = world.process();
  const [, late, early] = ['lte-works', 'lte-late', 'lte-early'].map((name) => world.pod(name, 3));

  await world.run(dev, 60_000);
  early.wants = 0.001;
  await world.run(dev, 120_000);
  late.wants = 0.001;
  await world.run(dev, 11 * 60_000);
  const short = await dev.capacity.answer(who(ANN));

  assert.deepEqual([short.level, short.reason], ['busy', 'pods']);
  assert.deepEqual(short.users.map((u) => [u.workspace, u.share]), [['lte-early', 0], ['lte-late', 0], ['lte-works', 30]]);
  assert.ok(short.users[0].idleSince < short.users[1].idleSince && !short.users[2].idleSince);
  assert.ok(!('unread' in short.users[0]));

  const listed = async(...more) => {
    const other = rig();
    const process = other.process();
    const [, , , second] = [['lte-little', 1], ['lte-works', 2], ['lte-first', 0.001], ['lte-second', 1], ...more.map((name) => [name, 4])].map(([name, wants]) => other.pod(name, wants));

    await other.run(process, 120_000);
    second.wants = 0.001;
    await other.run(process, 11 * 60_000);
    const { level, users } = await process.capacity.answer(who(ANN));

    return [level, ...users.map((u) => u.workspace)];
  };

  assert.deepEqual(await listed(), ['ok', 'lte-works', 'lte-little', 'lte-first', 'lte-second'], 'what uses something comes first, the largest first');
  assert.deepEqual(await listed('lte-a', 'lte-b'), ['full', 'lte-a', 'lte-b', 'lte-works', 'lte-little']);
});

test('a setup between two tries has not started its agent, and one that failed is not counted, so Retry finds room', async() => {
  const { world, dev } = await quiet();
  const kinds = () => world.line().starts.map((s) => s.kind);

  await ask(world, dev, 1);
  Object.assign(world.setups[0], { settingUp: false, underway: true });
  await world.run(dev, 15_000);
  assert.deepEqual(kinds(), ['workspace'], 'it gave its turn away until the next try');
  Object.assign(world.setups[0], { underway: false, failed: true });
  await world.run(dev, 15_000);
  assert.deepEqual(kinds(), []);
  Object.assign(world.setups[0], { failed: false });
  await ask(world, dev, 2);
  world.setups[1].settingUp = false;
  await world.run(dev, 15_000);
  assert.deepEqual(kinds(), ['agent'], 'one that is set up counts no more, only its agent');
  await world.run(dev, 60_000);
  assert.deepEqual(kinds(), ['agent'], 'once');
});

test('a setup just let go counts before its record says so, and a slow one until it ends', async() => {
  const { world, dev } = await quiet();
  const kinds = () => world.line().starts.map((s) => `${ s.kind } ${ s.workspace }`);

  await ask(world, dev, 1);
  world.setups[0].settingUp = false;
  await world.run(dev, 5_000, 5_000);
  assert.deepEqual(kinds(), ['workspace lte-issue-1']);
  world.setups[0].settingUp = true;
  await world.run(dev, 6 * 60_000);
  await ask(world, dev, 2);
  world.setups[0].settingUp = false;
  await world.run(dev, 15_000);
  assert.deepEqual(kinds(), ['workspace lte-issue-2', 'agent lte-issue-1']);
});

test('what an earlier dev-api wrote: a setup marked as over counts no more, and its agent is not added again', async() => {
  const { world, dev } = await quiet();

  await ask(world, dev, 1);
  world.setups[0].settingUp = false;
  const map = world.maps.get('dev-capacity');
  const doc = JSON.parse(map.data['line.json']);
  const at = world.now;

  doc.starts = [{ ...doc.starts[0], over: true, at }, { id: '', kind: 'agent', workspace: 'lte-issue-1', namespace: '', at, base: { cores: 0, memory: 0 } }];
  map.data['line.json'] = JSON.stringify(doc);
  const next = world.process();

  await next.capacity.look();
  await world.run(next, 30_000);
  assert.deepEqual([next.capacity.judge().coming.count, next.capacity.judge().coming.cores], [1, 1.5]);
  await ask(world, next, 2);
  assert.deepEqual(world.line().starts.map((s) => `${ s.kind } ${ s.workspace }`), ['agent lte-issue-1', 'workspace lte-issue-2']);
});

test('idle, a server nobody uses, and a workspace frozen by hand', async() => {
  const world = rig();
  const dev = world.process();

  world.pod('lte-idle', 0.01);
  world.pod('lte-idle', 0.01, { tool: 'dev-server' });
  world.pod('lte-frozen', 0);
  await world.run(dev, 60_000);
  assert.deepEqual(dev.capacity.pauseLook('lte-idle', who(ANN)).doing.map((d) => d.kind), ['server'], 'it was not looked at for long enough yet');
  await world.run(dev, 11 * 60_000);
  const idle = dev.capacity.pauseLook('lte-idle', who(ANN));

  assert.deepEqual([idle.doing.map((d) => d.kind), idle.ask], [['server-idle'], false]);
  assert.deepEqual([dev.capacity.pauseLook('lte-frozen', who(ANN)).doing[0].kind, dev.capacity.pauseLook('lte-frozen', who(ANN)).ask], ['command', true]);
  world.kubelet = false;
  await world.run(dev, 120_000);
  assert.deepEqual([dev.capacity.pauseLook('lte-idle', who(ANN)).ask, dev.capacity.pauseLook('lte-idle', who(ANN)).unread], [true, true]);
});

test('a workspace\'s own Rancher is said even when nothing could be measured: a pause deletes it', async() => {
  const world = rig();
  const dev = world.process();

  world.pod('lte-a', 0.01);
  world.pod('lte-a', 0.01, { tool: 'rancher' });
  world.kubelet = false;
  await world.run(dev, 30_000);
  const look = dev.capacity.pauseLook('lte-a', who(ANN));

  assert.deepEqual([look.doing.map((d) => d.kind), look.ask, look.unread], [['rancher'], true, true]);
});

test('one of the person\'s own tools that belongs to no workspace: its owner pauses it, and nobody else', async() => {
  const world = rig();
  const dev = world.process();

  world.pod('', 2, { tool: 'u-notes' });
  await world.run(dev, 30_000);
  assert.deepEqual([dev.capacity.pauseLook('me', who(ANN), 'u-notes').mayPause, dev.capacity.pauseLook('me', who(DANA, { admin: true }), 'u-notes').mayPause], [true, false]);
  const row = (await dev.capacity.answer(who(DANA, { admin: true }))).users[0];

  assert.deepEqual([row.workspace, row.tool, row.mayPause, row.doing[0].what], ['', 'u-notes', false, 'u-notes']);
});

test('looked up by its workspace, and stopping a workspace takes out all that waits for it', async() => {
  const { world, dev } = await full();

  await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'storybook', owner: ANN }, who(ANN));
  assert.equal(dev.capacity.lineOf('lte-a', who(ANN)), null, 'a tool is not its workspace');
  assert.deepEqual(dev.capacity.toolsOf(who(ANN)).map((l) => l.tool), ['storybook']);
  assert.deepEqual(dev.capacity.toolsOf(who(DANA)), []);
  const line = await dev.capacity.admit({ kind: 'start', workspace: 'lte-p1', owner: ANN }, who(ANN));

  assert.equal(dev.capacity.lineOf('lte-p1', who(ANN)).id, line.id);
  assert.deepEqual([dev.capacity.has(line.id), dev.capacity.has('q-other')], [true, false]);
  assert.equal(await dev.capacity.leave((e) => e.workspace === 'lte-p1'), 1);
  assert.deepEqual([world.dropped, world.line().entries.length, dev.capacity.has(line.id)], [['start:lte-p1:::'], 1, false]);
});

// -- A person's own chat ---------------------------------------------------------------------

const chat = (dev, n, more = {}) => dev.capacity.admit({ kind: 'agent', workspace: 'lte-a', conversation: `p-lte-a-${ n }`, what: `Chat ${ n }`, owner: ANN, from: 'page', room: 'wait', body: { values: { cli: 'claude' } }, ...more }, who(ANN));

test('full: a chat a person starts goes at once, past what waits; the fourth in two minutes takes its turn', async() => {
  const { world, dev } = await full();

  assert.equal((await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'storybook', owner: ANN, from: 'page', room: 'wait' }, who(ANN))).place, 1);
  assert.equal((await chat(dev, 'agent', { from: 'agent' })).for, 'room', 'one an agent asked for waits');
  assert.equal((await chat(dev, 'auto', { from: 'automation' })).for, 'room', 'an automation\'s too');
  assert.deepEqual([await chat(dev, 1), await chat(dev, 2), await chat(dev, 3)], [null, null, null]);
  const fourth = await chat(dev, 4);

  assert.deepEqual([fourth.for, fourth.level], ['room', 'full']);
  assert.ok(await chat(dev, 5));
  await world.run(dev, 105_000);
  assert.deepEqual(world.begun, []);
  await world.run(dev, 30_000);
  assert.deepEqual(world.begun, ['agent:lte-a::p-lte-a-4:', 'agent:lte-a::p-lte-a-5:'], 'in the order they were started, before what waits for the processor');
});

test('seventeen chats at once on a full machine take turns, three in two minutes', async() => {
  const { world, dev } = await full();

  world.pods.forEach((p) => {
    p.template = '';
    p.object.metadata.labels = {};
  });
  const lines = await Promise.all(Array.from({ length: 17 }, (_, i) => chat(dev, 1 + i)));

  assert.deepEqual(lines.map((l) => !l), Array.from({ length: 17 }, (_, i) => i < 3));
  const at = [];

  for (let t = 0; t < 60 && world.begun.length < 14; t++) {
    await world.run(dev, 15_000);
    world.begun.slice(at.length).forEach(() => at.push(world.now));
  }
  assert.equal(world.begun.length, 14, 'all of them');
  assert.ok(at.every((from) => at.filter((x) => x >= from && x < from + 120_000).length <= 3), at.map((x) => (x - at[0]) / 1000).join());
});

test('short of memory or pods, a chat waits like everything else; one that an agent asked for is the person\'s once they press it', async() => {
  const { world, dev } = await full({ nodes: [{ name: 'node-1', cores: 12, memoryUsed: 58 }] });

  assert.equal((await chat(dev, 1)).level, 'full');
  await world.run(dev, 60_000);
  assert.deepEqual(world.begun, []);
  const other = await full();

  assert.ok(await chat(other.dev, 1, { from: 'agent' }));
  assert.equal(await chat(other.dev, 1), null);
  assert.deepEqual(other.world.line().entries, []);
});

test('what an earlier dev-api kept for a Rancher that is not even busy starts at busy', async() => {
  const { world, dev } = await full();

  await dev.capacity.admit({ kind: 'tool', workspace: 'lte-a', tool: 'storybook', owner: ANN }, who(ANN));
  await dev.store.change((doc) => {
    doc.entries[0].needs = 'ok';
  });
  world.pods.forEach((p) => {
    p.wants = 2.3;
  });
  await world.run(dev, 180_000);
  assert.ok(dev.capacity.judge().node.used >= 7.5, 'it is busy still');
  assert.deepEqual(world.begun, ['tool:lte-a:storybook::']);
});
