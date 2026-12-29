// The room as server.mjs asks for it (dev-api/capacity-service.mjs), over a made-up cluster and server.mjs's own
// functions as stand-ins: what each guarded start answers, how each is started later, and what Pause does and in which order.
import { AsyncLocalStorage } from 'node:async_hooks';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capacityServiceFor } from '../dev-api/capacity-service.mjs';
import { newSetup, setupSummary } from '../dev-api/workspace-setup.mjs';
import { roomPausingWords } from '../room-words.mjs';
import { ANN, DANA, rig } from './capacity-rig.mjs';

const failure = (status, message) => Object.assign(new Error(message), { status });
const setupOf = (name) => newSetup({ name, title: 'Fix #1' }, { name, created: true, context: '' });

/** server.mjs around the service: a full machine unless `wants` says otherwise, `calls` what was asked of it and as whom. */
async function service({ wants = 4, replicas = {}, rows = [], holdBack = {} } = {}) {
  const world = rig();
  const calls = [];
  const saved = [];
  const acting = new AsyncLocalStorage();
  const said = (what, ...args) => {
    calls.push([what, ...args.filter((a) => typeof a !== 'object' || a === null), acting.getStore() || ''].join(' ').trim());
    if (holdBack[what]) {
      throw failure(502, holdBack[what]);
    }
  };
  const instances = new Map();
  const instance = (name, owner = ANN, labels = {}) => instances.set(name, {
    metadata: { name, labels: { 'dev.rancher.io/workspace': name, 'dev.rancher.io/owner': owner, ...labels } }, spec: { app: 'lte-workspace' },
  });
  const tools = [];

  for (const name of ['lte-a', 'lte-b', 'lte-c']) {
    instance(name);
    world.pod(name, wants);
  }
  const callers = { ann: { admin: false, names: [ANN], class: 'page' }, dana: { admin: true, names: [DANA], class: 'page' }, agent: { admin: false, names: [ANN], class: 'workspace' } };
  const callerRequest = new AsyncLocalStorage();
  const api = {
    LABEL_CLUSTER: 'dev.rancher.io/cluster', LABEL_TOOL: 'dev.rancher.io/tool', LABEL_TOOL_OF: 'dev.rancher.io/tool-of', LABEL_WORKSPACE: 'dev.rancher.io/workspace',
    PREVIEW_APP: 'dashboard-preview', TOOL_KINDS: ['dev-server', 'browser'], AUTO_SKIPPED: 'skipped', NAMESPACE: 'dev-system',
    now: () => world.now, failure, k8s: world.k8s, fetch: world.fetch, saToken: () => 'sa', readFile: () => { throw new Error('no /proc'); }, podName: '',
    kube: {
      list: (kind) => (kind === 'instances' ? [...instances.values()] : tools), get: (kind, key) => (kind === 'instances' ? instances.get(key) || null : tools.find((t) => t.metadata.name === key) || null),
    },
    people:              { people: async() => [{ userId: 'u-a', owner: ANN, state: 'active' }], byOwner: async(owner) => (owner === ANN ? { userId: 'u-a', owner } : null) },
    personAs:            async(owner, fn) => acting.run(owner, fn),
    personOf:            async(req) => ({ owner: callers[req].names[0] }),
    personActing:        async() => ({ owner: ANN }),
    meUsers:             { get: async() => [] },
    routeGuard:          { caller: async(req) => callers[req] },
    projectMembersState: { current: null },
    userIsAdmin:         async() => false,
    callerRequest,
    auto:                { holder: true },
    wsSetup:             { records: new Map() },
    wsStatus:            { statuses: { 'lte-p1': { title: 'Menu stays open after Escape' } } },
    devSettings:         () => ({}),
    hubPublish:          () => {},
    registrar:           () => [],
    registrarAnswer:     async() => ({ workspaces: [...instances.keys()].map((name) => ({ name, title: '', replicas: replicas[name] ?? 1 })) }),
    installationNamed:   async(name) => instances.get(name) || null,
    workspaceMoved:      () => {},
    registrarSoon:       () => { api.listed = (api.listed || 0) + 1; },
    workspaceOwnerOf:    (name) => instances.get(name)?.metadata.labels['dev.rancher.io/owner'] || '',
    toolsMoved:          () => {},
    toolNamespacesNow:   async() => tools,
    conversations:       () => rows,
    conversationDoc:     async() => ({ items: Object.fromEntries(rows.map((r) => [r.id, r])) }),
    wsSetupLoad:         () => {},
    wsSetupSave:         (record) => saved.push(JSON.parse(JSON.stringify(record))),
    wsSetupKick:         (name) => said('kick', name),
    wsDeletingNames:     () => new Set(),
    wsStartAsked:        async(name, running) => said(running ? 'start' : 'stop', name) || { name, running },
    startTool:           async(workspace, kind, body, req, as) => said('tool', workspace, kind, as ? `for ${ as.userId }` : ''),
    stopTool:            async(workspace, kind) => said('stopTool', workspace, kind),
    startPersonalTool:   async(kind, req, as) => said('own', kind, as.userId),
    conversationPrepare: async() => true,
    conversationStartNow: async(id, cli) => said('agent', id, cli),
    conversationRest:    async(id) => said('rest', id),
    autoRunFromLine:     async(name, id) => said('run', name, id),
    updateAutoRun:       (name, id, changes) => said('update', name, id, changes.state),
    newId:               () => `${ world.now }${ calls.length }${ Math.random().toString(36).slice(2, 8) }`,
  };
  const capacity = capacityServiceFor(api);
  const as = (req, fn) => callerRequest.run(req, fn);
  const pass = async(ms) => world.run({ capacity }, ms);

  await pass(30_000);

  return {
    world, capacity, api, calls, saved, instance, tools, as, pass, room: () => world.pods.forEach((p) => {
      p.wants = 0.05;
    }),
  };
}

test('a new workspace is held with its place as its note, goes on by itself, and Retry brings back one taken out', async() => {
  const s = await service();
  const record = setupOf('lte-p1');

  s.instance('lte-p1');
  s.api.wsSetup.records.set('lte-p1', record);
  const line = await s.as('ann', () => s.capacity.setup(record, 'workspace', { owner: ANN, room: 'wait' }));

  assert.deepEqual([line.kind, line.about, line.from, line.for], ['workspace', 'Menu stays open after Escape', 'page', 'room']);
  assert.equal(record.inLine, line.id);
  assert.match(record.note, /next in line/i);
  assert.equal('begunAt' in setupSummary(record), false, 'it has not begun');
  assert.equal(s.capacity.setupAnswer(record, await s.as('ann', () => s.capacity.who('ann'))).line.id, line.id);
  await s.as('ann', () => s.capacity.act({ do: 'take-out', ids: [line.id] }, { names: new Set([ANN]) }));
  assert.deepEqual([record.state, record.error, record.takenOut, record.inLine], ['failed', 'Taken out of line.', 'workspace', undefined]);
  assert.equal(s.api.listed, 1, 'its row says so at once');
  record.state = 'working';
  await s.as('ann', () => s.capacity.setup(record, 'start', { owner: ANN }));
  assert.deepEqual([s.capacity.lineOf('lte-p1').kind, record.takenOut], ['workspace', undefined], 'it is asked for again as what it was');
  assert.equal(s.api.listed, 2, 'and no longer');
  s.room();
  await s.pass(150_000);
  assert.deepEqual([record.inLine, record.turn, s.calls.at(-1)], [undefined, true, 'kick lte-p1']);
  const { begunAt, requestedAt, gen } = setupSummary(record);

  assert.ok(Date.parse(begunAt) >= s.world.now - 150_000 && Date.parse(begunAt) <= s.world.now, `it is timed from when it began: ${ begunAt }`);
  assert.deepEqual([requestedAt, gen], [record.requestedAt, record.requestedAt]);
});

test('a setup is timed from when it began only where it had to wait: with room at once, from when it was asked for', async() => {
  const s = await service({ wants: 0.05 });
  const setup = async(name, more = {}) => {
    const record = Object.assign(setupOf(name), more);

    s.instance(name);
    s.api.wsSetup.records.set(name, record);
    assert.equal(await s.as('ann', () => s.capacity.setup(record, 'workspace', { owner: ANN })), null);

    return record.begunAt;
  };

  assert.equal(await setup('lte-p1'), undefined);
  assert.equal(await setup('lte-p2', { takenOut: 'workspace' }), new Date(s.world.now).toISOString());
});

test('a setup in line whose entry was lost can still be taken out', async() => {
  const s = await service();
  const record = setupOf('lte-p1');

  s.instance('lte-p1');
  s.api.wsSetup.records.set('lte-p1', record);
  await s.as('ann', () => s.capacity.setup(record, 'workspace', { owner: ANN }));
  record.inLine = 'q-lost';
  await s.capacity.leave((entry) => entry.workspace === 'lte-p1');
  assert.deepEqual([record.inLine, record.takenOut], [undefined, 'workspace']);
});

test('a paused workspace: opening it says why not, a press waits, and it starts later as its owner', async() => {
  const s = await service({ replicas: { 'lte-p1': 0 } });

  s.instance('lte-p1');
  const start = (body, req = 'ann') => s.as(req, () => s.capacity.start('lte-p1', body, s.api.kube.get('instances', 'lte-p1')));

  assert.deepEqual(await start({ room: 'open' }), { name: 'lte-p1', running: false, held: { level: 'full', reason: 'processor', mayStartNow: false } });
  assert.equal(s.world.line().entries.length, 0);
  assert.equal(await start({ manual: true }), null, 'a Restart frees what it takes');
  assert.equal((await start({ room: 'wait' })).line.kind, 'start');
  assert.ok((await start({ room: 'open' })).line, 'one that waits says its place');
  assert.equal(await s.as('ann', () => s.capacity.start('lte-a', {}, s.api.kube.get('instances', 'lte-a'))), null, 'one that runs is not weighed');
  s.room();
  await s.pass(150_000);
  assert.deepEqual(s.calls, [`start lte-p1 ${ ANN }`]);
});

test('a workspace on another cluster is never held back', async() => {
  const s = await service({ replicas: { 'lte-far': 0 } });

  s.instance('lte-far', ANN, { 'dev.rancher.io/cluster': 'east' });
  assert.equal(await s.as('ann', () => s.capacity.start('lte-far', { room: 'wait' }, s.api.kube.get('instances', 'lte-far'))), null);
  assert.equal(await s.as('ann', () => s.capacity.agent('mc-lte-far-1', { workspace: 'lte-far' })), null);
  assert.equal(await s.as('ann', () => s.capacity.tool('lte-far', 'dev-server', {}, 'dev-lte-far-dev-server')), null);
});

test('a tool waits as one on its way, a running one is only renewed, and a person\'s own is started as them', async() => {
  const s = await service();
  const tool = (kind, namespace = `dev-lte-a-${ kind }`) => s.as('agent', () => s.capacity.tool('lte-a', kind, { minutes: 30 }, namespace, kind === 'u-notes' ? 'Notes' : ''));
  const waits = await tool('dev-server');

  assert.deepEqual([waits.running, waits.ready, waits.line.from, waits.line.what], [true, false, 'agent', 'Dev server for “a”']);
  assert.match(waits.detail, /^Waiting for room/);
  assert.equal((await s.capacity.toolWaits('lte-a', 'dev-server')).line.id, waits.line.id);
  assert.equal(await s.capacity.toolWaits('lte-a', 'u-notes'), null);
  assert.equal(await tool('browser'), null);
  assert.equal((await tool('u-notes')).line.what, 'Notes for “a”');
  s.tools.push({ metadata: { name: 'dev-lte-b-dev-server', labels: { 'dev.rancher.io/tool': 'dev-server', 'dev.rancher.io/tool-of': 'lte-b' } } });
  assert.equal(await s.as('agent', () => s.capacity.tool('lte-b', 'dev-server', {}, 'dev-lte-b-dev-server')), null);
  s.api.kube.get = () => undefined;
  assert.equal(await tool('dev-server'), null, 'when it cannot be said whether it runs, it is not put in line');
  s.room();
  await s.pass(300_000);
  assert.deepEqual(s.calls, [`tool lte-a dev-server  ${ ANN }`, `tool lte-a u-notes for u-a ${ ANN }`]);
});

test('an agent waits by itself, or with the workspace it is for as one entry', async() => {
  const s = await service();
  const ask = (id, workspace, req = 'agent') => s.as(req, () => s.capacity.agent(id, { workspace, title: 'Fix #1', cli: 'claude', queued: 'Go on.' }));

  assert.equal((await ask('mc-lte-a-1', 'lte-a')).kind, 'agent');
  assert.deepEqual([s.capacity.agentWaits('mc-lte-a-1', 'lte-a'), s.capacity.agentWaits('mc-lte-a-2', 'lte-a')], [true, false]);
  const record = setupOf('lte-p1');

  s.instance('lte-p1');
  s.api.wsSetup.records.set('lte-p1', record);
  const line = await s.as('ann', () => s.capacity.setup(record, 'workspace', { owner: ANN }));

  assert.equal((await ask('mc-lte-p1-1', 'lte-p1')).id, line.id);
  assert.deepEqual(record.conversations.map((c) => [c.id, c.delivery, c.prompt]), [['mc-lte-p1-1', 'queued', 'Go on.']]);
  assert.match(record.note, /in line/i);
  await s.as('ann', () => s.capacity.agent('mc-lte-p1-1', { workspace: 'lte-p1', queued: 'Go on.\n\nAnd the tests.' }));
  assert.deepEqual(record.conversations.map((c) => [c.title, c.cli, c.prompt]), [['Fix #1', 'claude', 'Go on.\n\nAnd the tests.']], 'a second message is seen taken with the first');
  const lines = s.capacity.conversationLines({ names: new Set([ANN]) });

  assert.deepEqual([...lines].map(([id, l]) => [id, l.kind]).sort(), [['mc-lte-a-1', 'agent'], ['mc-lte-p1-1', 'workspace']]);
  assert.equal(s.capacity.conversationLines({ names: new Set([DANA]) }).size, 0);
  assert.equal(await s.as('ann', () => s.capacity.agent('mc-1', { workspace: '' })), null, 'the drawer\'s are not weighed');
});

test('full: a person\'s own chat goes from every door of the page, and nothing else does', async() => {
  const s = await service();
  const review = (req, id) => {
    const record = setupOf('lte-a');

    s.api.wsSetup.records.set('lte-a', record);

    return s.as(req, () => s.capacity.setup(record, 'agent', { owner: ANN, room: 'wait', conversation: { id, title: 'Review #7' } }));
  };

  assert.equal(await s.as('ann', () => s.capacity.agent('mc-lte-a-1', { workspace: 'lte-a', room: 'wait' })), null, 'the + and the chat\'s own Start');
  assert.equal(await review('ann', 'mc-lte-a-2'), null, 'a card\'s press, with its first message');
  assert.equal((await review('agent', 'mc-lte-a-3')).from, 'agent');
  assert.equal((await s.capacity.agent('mc-lte-b-1', { workspace: 'lte-b' })).from, 'automation');
  assert.equal((await s.as('ann', () => s.capacity.tool('lte-a', 'dev-server', {}, 'dev-lte-a-dev-server'))).line.for, 'room');
});

test('one start of a conversation at a time: a request waits for the line\'s, and gives up without having done anything', async() => {
  const s = await service();
  const did = [];
  let finish = null;
  const first = s.capacity.alone('mc-1', () => new Promise((resolve) => {
    finish = () => resolve(did.push('line'));
  }));
  const late = s.capacity.alone('mc-1', () => did.push('late'), 5);

  await assert.rejects(late, { status: 503 });
  const next = s.capacity.alone('mc-1', () => did.push('request'), 1000);

  await s.capacity.alone('mc-2', () => did.push('another'));
  finish();
  await Promise.all([first, next]);
  assert.deepEqual(did, ['another', 'line', 'request']);
  await assert.rejects(s.capacity.alone('mc-1', () => {
    throw failure(500, 'no');
  }), { status: 500 });
  assert.equal(await s.capacity.alone('mc-1', () => 'after a failure'), 'after a failure');
});

test('a run waits, starts as its owner, and one taken out is skipped rather than failed', async() => {
  const s = await service();
  const run = (id) => s.capacity.admit({ kind: 'run', automation: 'nightly', run: id, what: 'nightly', owner: ANN, from: 'automation' });

  await run('r1');
  const { id } = await run('r2');

  const said = s.capacity.runSaid({ id: 'r2', owner: ANN, inLine: id, note: 'The run is 6th in line and starts by itself.' });

  assert.equal(said.line.place, 2);
  assert.match(said.note, /2nd in line/, 'the place it has now, not the one it was kept with');
  assert.deepEqual(s.capacity.runSaid({ id: 'r3', owner: ANN }), { id: 'r3', owner: ANN });
  await s.capacity.act({ do: 'take-out', ids: [id] }, { names: new Set([ANN]) });
  s.room();
  await s.pass(150_000);
  assert.deepEqual(s.calls, [`update nightly r2 skipped ${ ANN }`, `run nightly r1 ${ ANN }`]);
});

test('pause rests the agents, then stops the tools, then the workspace; one that cannot be rested stops nothing', async() => {
  const rows = [
    { id: 'mc-lte-a-1', workspace: 'lte-a', alive: true, resting: false, state: 'working', owner: ANN }, { id: 'mc-lte-a-2', workspace: 'lte-a', alive: true, resting: true, state: 'idle', owner: ANN },
    { id: 'mc-lte-b-1', workspace: 'lte-b', alive: true, resting: false, state: 'working', owner: ANN },
  ];
  const server = { metadata: { name: 'dev-lte-a-dev-server', labels: { 'dev.rancher.io/tool': 'dev-server', 'dev.rancher.io/tool-of': 'lte-a' } } };
  const s = await service({ rows });

  s.tools.push(server);
  const answer = await s.as('ann', () => s.capacity.pause('lte-a'));

  assert.deepEqual(s.calls, [`rest mc-lte-a-1 ${ ANN }`, 'stopTool lte-a dev-server', 'stop lte-a']);
  assert.deepEqual([answer.paused, answer.rested, answer.stopped], [true, 1, ['dev-server']]);
  const stuck = await service({ rows, holdBack: { rest: 'agents-api did not answer' } });

  stuck.tools.push(server);
  await assert.rejects(stuck.as('ann', () => stuck.capacity.pause('lte-a')), { status: 502 });
  assert.deepEqual(stuck.calls, [`rest mc-lte-a-1 ${ ANN }`]);
});

test('a pause that is refused answers the reason alone, by the names a person knows; what failed underneath is logged', async(t) => {
  const row = (n, tabTitle = '') => ({ id: `mc-lte-a-${ n }`, workspace: 'lte-a', alive: true, resting: false, state: 'working', owner: ANN, ...(tabTitle ? { tabTitle } : {}) });
  const tool = (kind, label = '') => ({
    metadata: { name: `dev-lte-a-${ kind }`, labels: { 'dev.rancher.io/tool': kind, 'dev.rancher.io/tool-of': 'lte-a' }, annotations: label ? { 'dev.rancher.io/tool-label': label } : {} },
  });
  const logged = t.mock.method(console, 'log', () => {});
  const refused = async(rows, tools, holdBack) => {
    const s = await service({ rows, holdBack });

    s.tools.push(...tools);
    const e = await s.as('ann', () => s.capacity.pause('lte-a')).then(() => assert.fail('it was paused'), (error) => error);

    assert.equal(e.status, 502);
    assert.doesNotMatch(e.message, /lte-a|not paused|did not answer/);

    // As the page's row draws it.
    return roomPausingWords({ state: 'refused', why: e.message });
  };
  const rest = { rest: 'agents-api did not answer' };
  const stopTool = { stopTool: '500 from /api/v1/namespaces/dev-lte-a-dev-server: it did not answer' };

  assert.equal(await refused([row(1, 'Why is it red?')], [], rest), 'It was not paused. Its agent still runs: “Why is it red?”. Try again.');
  assert.equal(await refused([row(1, 'Why is it red?'), row(2, 'Second look')], [], rest), 'It was not paused. Its agents still run: “Why is it red?”, “Second look”. Try again.');
  assert.equal(await refused([row(1)], [], rest), 'It was not paused. Its agent still runs. Try again.', 'one with no name of its own');
  assert.equal(await refused([row(1), row(2, 'Second look'), row(3)], [], rest), 'It was not paused. Its agents still run: “Second look”, 2 more. Try again.');
  assert.match(logged.mock.calls.map((c) => c.arguments[0]).join('\n'), /room: .*lte-a.*mc-lte-a-1.*agents-api did not answer/);
  const tools = [tool('dev-server'), tool('u-notes', 'Notes')];

  assert.equal(await refused([row(1)], tools, stopTool), 'It was not paused. Its agent stopped, but these tools still run: dev server, Notes. Try again.');
  assert.equal(await refused([], tools.slice(0, 1), stopTool), 'It was not paused. This tool still runs: dev server. Try again.', 'no agent of it ran');
  assert.match(logged.mock.calls.map((c) => c.arguments[0]).join('\n'), /room: .*lte-a.*dev-server.*500 from/);
});

test('a pause whose last step fails says that it still runs, and what was stopped before; one of no workspace is still a 404', async(t) => {
  const logged = t.mock.method(console, 'log', () => {});
  const row = { id: 'mc-lte-a-1', workspace: 'lte-a', alive: true, resting: false, state: 'working', owner: ANN };
  const server = { metadata: { name: 'dev-lte-a-dev-server', labels: { 'dev.rancher.io/tool': 'dev-server', 'dev.rancher.io/tool-of': 'lte-a' } } };
  const failed = async(why, { rows = [], tools = [], name = 'lte-a' } = {}) => {
    const s = await service({ rows });

    s.tools.push(...tools);
    s.api.wsStartAsked = async() => {
      throw why;
    };
    const e = await s.as('ann', () => s.capacity.pause(name)).then(() => assert.fail('it was paused'), (error) => error);

    return [e.status, e.message];
  };
  const down = failure(500, '500 from /apis/apps/v1/namespaces/dev-lte-a/deployments/dev-lte-a: it did not answer');
  const none = (name) => failure(404, `${ name } has no Deployment to stop.`);
  const stopped = [502, 'Its agents and tools stopped, but it still runs. Try again.'];

  assert.deepEqual(await failed(down, { rows: [row], tools: [server] }), stopped);
  assert.deepEqual(await failed(down, { rows: [row] }), stopped);
  assert.deepEqual(await failed(down, { tools: [server] }), stopped);
  assert.deepEqual(await failed(down), [502, 'It still runs. Try again.'], 'nothing was stopped before it');
  assert.match(logged.mock.calls.map((c) => c.arguments[0]).join('\n'), /room: lte-a was not paused: .*500 from/);
  // A Deployment that could not be read is answered as one that is not there (workspaceRunning).
  assert.deepEqual(await failed(none('lte-a')), [502, 'It still runs. Try again.']);
  assert.deepEqual(await failed(none('lte-gone'), { name: 'lte-gone' }), [404, 'lte-gone has no Deployment to stop.']);
});

test('whom an answer is for: the caller of the request, and nobody\'s administrator in a loop', async() => {
  const s = await service();
  const dana = await s.as('dana', () => s.capacity.who());

  assert.deepEqual([dana.admin, dana.names.has(DANA), dana.many], [true, true, false]);
  assert.deepEqual([(await s.capacity.who()).admin, (await s.capacity.who()).names.has(ANN)], [false, true]);
});
