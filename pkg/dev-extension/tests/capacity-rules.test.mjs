// How much room this Rancher has, who starts next, and which workspaces are slowed: the rules alone, on made-up readings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPACITY_AGENT_COMING_MS, CAPACITY_COMING_MS, CAPACITY_COSTS, CAPACITY_DEFAULTS, CAPACITY_FLOOR, CAPACITY_GIB, CAPACITY_SETTLE_MS,
  capacityAsk, capacityAsksFirst, capacityComing, capacityCores, capacityCost, capacityDoing, capacityEffective, capacityGovern, capacityHealth,
  capacityLevel, capacityLine, capacityMayStart, capacityNodeForNew, capacityOrder, capacityPlace, capacityQuantity, capacityReserve, capacityShort,
  capacitySettingsFrom, capacitySetupNote, capacityText,
} from '../capacity.mjs';

const NOW = Date.parse('2026-11-12T12:00:00Z');
const NONE = { cores: 0, memory: 0, count: 0 };
const node = (more = {}) => ({
  name: 'node-1', cores: 12, used: 2, pressure: 0, memory: 64 * CAPACITY_GIB, memoryUsed: 20 * CAPACITY_GIB, pods: 60, podsOf: 110, ...more,
});
const level = (more, coming = NONE, held = null, now = NOW) => capacityLevel(node(more), coming, CAPACITY_DEFAULTS, held, now);

test('settings: defaults for what is missing or makes no sense, the rest as written', () => {
  for (const raw of [undefined, null, '', 'not json', '[]', '7', '{"busyAt":"80","setupsAtOnce":0,"reserveCores":-1}']) {
    assert.deepEqual(capacitySettingsFrom(raw), CAPACITY_DEFAULTS, String(raw));
  }
  assert.equal(capacitySettingsFrom('{"setupsAtOnce":4}').setupsAtOnce, 4);
  assert.equal(capacitySettingsFrom({ governor: 'off' }).governor, 'off');
  assert.equal(capacitySettingsFrom({ guard: false }).guard, 'off');
  const crossed = capacitySettingsFrom({ busyAt: 95, fullAt: 80 });

  assert.deepEqual([crossed.busyAt, crossed.fullAt], [75, 90]);
});

test('the reserve is two cores or 15%, and never more than a quarter of the machine', () => {
  assert.equal(capacityReserve(12), 2);
  assert.equal(capacityReserve(32), 4.8);
  assert.equal(capacityReserve(4), 1);
  assert.equal(capacityReserve(2), 0.5);
});

test('level: ok, busy and full, with what is short', () => {
  assert.deepEqual([level({}).level, level({}).reason], ['ok', '']);
  assert.deepEqual([level({ used: 7.6 }).level, level({ used: 7.6 }).reason], ['busy', 'processor']);
  assert.deepEqual([level({ used: 9.5 }).level, level({ used: 9.5 }).reason], ['full', 'processor']);
  assert.deepEqual([level({ memoryUsed: 53 * CAPACITY_GIB }).level, level({ memoryUsed: 53 * CAPACITY_GIB }).reason], ['busy', 'memory']);
  assert.equal(level({ memoryUsed: 60 * CAPACITY_GIB }).level, 'full');
  assert.equal(level({ memoryPressure: true }).level, 'full');
  assert.deepEqual([level({ pods: 102 }).level, level({ pods: 106 }).level, level({ pods: 106 }).reason], ['busy', 'full', 'pods']);
  assert.equal(level({ podsOf: 0 }).level, 'ok', 'a node that does not say how many pods it takes');
});

test('level: pressure does not count, since one workspace held at its own limit makes plenty on an idle machine', () => {
  assert.equal(level({ used: 4, pressure: 95 }).level, 'ok');
  assert.equal(level({ used: 6.5, pressure: 10 }).level, 'ok');
  assert.equal(level({ used: 6.5, pressure: 60 }).level, 'ok');
  // 2026-12-29, 11:36: 5.3 cores in use, a tool held by the governor, and `busy` for minutes.
  const busy = level({ used: 8 });

  assert.equal(busy.level, 'busy');
  assert.equal(level({ used: 5.3, pressure: 52 }, NONE, level({ used: 5.3, pressure: 52 }, NONE, busy), NOW + 61_000).level, 'ok', 'and it is left all the same');
});

test('level: goes up at once and comes down only after a minute well under it', () => {
  const full = level({ used: 9.5 });
  const near = level({ used: 8.5 }, NONE, full, NOW + 15_000);

  assert.equal(near.level, 'full', 'just under the line is still full');
  assert.equal(near.since, full.since);
  const low = level({ used: 3 }, NONE, near, NOW + 30_000);

  assert.deepEqual([low.level, low.reason], ['full', 'processor']);
  const again = level({ used: 9.5 }, NONE, low, NOW + 45_000);

  assert.equal(level({ used: 3 }, NONE, again, NOW + 30_000 + CAPACITY_SETTLE_MS).level, 'full', 'a spike in between starts the minute again');
  const eased = level({ used: 3 }, NONE, low, NOW + 30_000 + CAPACITY_SETTLE_MS);

  assert.deepEqual([eased.level, eased.reason, eased.since], ['ok', '', NOW + 30_000 + CAPACITY_SETTLE_MS]);
  assert.equal(level({ used: 9.5 }, NONE, eased, NOW + 100_000).level, 'full');
});

test('what was just started counts at its usual cost until it is seen, for five minutes, and an agent for two', () => {
  const start = (more = {}) => ({ kind: 'workspace', at: NOW - 60_000, ...more });

  assert.equal(capacityComing([start()], node(), CAPACITY_DEFAULTS, NOW).cores, 3);
  assert.equal(capacityComing([start({ cores: 2 })], node(), CAPACITY_DEFAULTS, NOW).cores, 1);
  assert.equal(capacityComing([start({ cores: 4 })], node(), CAPACITY_DEFAULTS, NOW).cores, 0, 'using more than usual takes nothing off the others');
  assert.equal(capacityComing([start({ at: NOW - CAPACITY_COMING_MS })], node(), CAPACITY_DEFAULTS, NOW).count, 0);
  assert.equal(capacityComing([start()], node({ cores: 2 }), CAPACITY_DEFAULTS, NOW).cores, 0.75, 'half the room at most, on a small machine');
  for (const kind of ['agent', 'run']) {
    assert.equal(capacityComing([start({ kind })], node(), CAPACITY_DEFAULTS, NOW).cores, 1.5);
    assert.equal(capacityComing([start({ kind, at: NOW - CAPACITY_AGENT_COMING_MS })], node(), CAPACITY_DEFAULTS, NOW).count, 0, `${ kind }: its use is read by then`);
  }
  assert.equal(capacityComing([start({ kind: 'tool', tool: 'e2e', cores: 0.5, limit: 0.75 })], node(), CAPACITY_DEFAULTS, NOW).cores, 0.25, 'no more than its limit');
  assert.equal(capacityComing([start({ over: true })], node(), CAPACITY_DEFAULTS, NOW).count, 0, 'a setup that ended, as an earlier dev-api kept it');
});

test('thirteen presses on a quiet machine: the level turns before their work is seen', () => {
  const starts = [];
  const said = [];

  for (let i = 0; i < 13; i++) {
    said.push(level({}, capacityComing(starts, node(), CAPACITY_DEFAULTS, NOW + i * 1000)).level);
    starts.push({ kind: 'workspace', at: NOW + i * 1000 });
  }
  assert.deepEqual(said.slice(0, 4), ['ok', 'ok', 'busy', 'full']);
  assert.ok(said.slice(3).every((l) => l === 'full'));
  assert.equal(level({}, capacityComing(starts, node(), CAPACITY_DEFAULTS, NOW + 13_000)).reason, 'started');
});

test('costs: a tool by its kind, anything unknown at a middling one', () => {
  assert.deepEqual(capacityCost('tool', 'e2e'), { cores: CAPACITY_COSTS.e2e.cores, memory: CAPACITY_COSTS.e2e.memory * CAPACITY_GIB });
  assert.equal(capacityCost('tool', 'u-something').cores, 1);
  assert.equal(capacityCost('tool', 'workspace-of-mine').cores, 1);
});

test('new work goes to the node with the least asked for that takes pods', () => {
  const nodes = [{ name: 'node-1', requested: 80 }, { name: 'node-2', requested: 20 }, { name: 'node-3', requested: 5, schedulable: false }];

  assert.equal(capacityNodeForNew(nodes).name, 'node-2');
  assert.equal(nodes[0].name, 'node-1', 'the list handed in keeps its order');
  assert.equal(capacityNodeForNew([]), null);
});

test('the guard is never the outage: off, or nothing of ours running, there is room', () => {
  assert.equal(capacityEffective('full', { settings: { ...CAPACITY_DEFAULTS, guard: 'off' } }), 'ok');
  assert.equal(capacityEffective('full', { ours: { cores: 0.1, memory: 9 * CAPACITY_GIB }, reason: 'processor' }), 'ok');
  assert.equal(capacityEffective('full', { ours: { cores: 0.1, memory: 9 * CAPACITY_GIB }, reason: 'memory' }), 'full');
  assert.equal(capacityEffective('full', { ours: { cores: 0.1, memory: 0 }, coming: 1, reason: 'processor' }), 'full', 'one at a time');
  assert.equal(capacityEffective('full', { ours: null }), 'full');
});

// -- The line --------------------------------------------------------------------------------

let ids = 0;
const entry = (owner, at, more = {}) => ({
  id: `q-${ String(++ids).padStart(4, '0') }`, kind: 'workspace', workspace: 'lte-issue-101', owner, at: NOW + at, front: 0, needs: 'busy', forced: false, ...more,
});
const names = (list) => list.map((e) => e.owner).join('');

test('order: first come first served for one person, taking turns between people', () => {
  const a = [entry('a', 1), entry('a', 2), entry('a', 3)];
  const b = [entry('b', 10), entry('b', 11)];

  assert.deepEqual(capacityOrder([a[2], a[0], a[1]], {}, NOW).map((e) => e.at - NOW), [1, 2, 3]);
  assert.equal(names(capacityOrder([...a, ...b], {}, NOW + 20)), 'ababa');
  assert.equal(names(capacityOrder([...a, ...b], { a: NOW }, NOW + 20)), 'babaa', 'the one just served waits for the other');
  assert.equal(names(capacityOrder([...a, ...b], { a: NOW - 3_600_000 }, NOW + 20)), 'ababa', 'what was served an hour ago is forgotten');
});

test('order: what was sent to the front is first, in the order it was sent', () => {
  const list = [entry('a', 1), entry('a', 2, { front: NOW + 50 }), entry('b', 3, { front: NOW + 40 })];

  assert.deepEqual(capacityOrder(list, {}, NOW + 60).map((e) => e.at - NOW), [3, 2, 1]);
});

test('setups take turns two at a time, whatever the level, and hold nothing else back', () => {
  const list = [entry('a', 1), entry('a', 2), entry('a', 3), entry('a', 4, { kind: 'tool', tool: 'storybook' })];
  const line = capacityLine(list, { level: 'ok', settingUp: 1, most: 2 });

  assert.deepEqual(line.map((l) => [l.place, l.of, l.for, l.go]), [[1, 4, 'turn', true], [2, 4, 'turn', false], [3, 4, 'turn', false], [4, 4, 'room', true]]);
});

test('nobody passes somebody who waits for room, but one that was started by hand does', () => {
  const list = [entry('a', 1), entry('b', 2, { kind: 'tool' }), entry('a', 3, { kind: 'tool', needs: 'full', forced: true })];

  assert.deepEqual(capacityLine(list, { level: 'full' }).map((l) => [l.for, l.go]), [['room', false], ['room', false], ['room', true]]);
  assert.deepEqual(capacityLine(list, { level: 'busy' }).map((l) => l.go), [true, true, true]);
  assert.deepEqual(capacityLine([], {}), []);
});

test('a person\'s own chat passes who waits for the processor, three at a time on a full node, and no other start does', () => {
  const chat = (at, more = {}) => entry('a', at, { kind: 'agent', from: 'page', ...more });
  const gone = (list, options = { level: 'full' }) => capacityLine(list, options).map((l) => [l.go, !!l.past]);

  assert.deepEqual(gone([entry('a', 1, { kind: 'tool' }), chat(2), chat(3), chat(4), chat(5)]), [[false, false], [true, true], [true, true], [true, true], [false, false]]);
  assert.deepEqual(gone([chat(1, { passes: 1 }), chat(2, { passes: 1 })]), [[true, true], [false, false]], 'two went already');
  assert.deepEqual(gone([chat(1, { short: true })]), [[false, false]], 'memory or pods are short');
  assert.deepEqual(gone([chat(1, { passes: 0 }), chat(2, { short: true })], { level: 'busy' }), [[true, false], [true, false]], 'busy holds back nothing');
  assert.deepEqual(gone([chat(1, { from: 'agent' })]), [[false, false]], 'one asked for by an agent waits');
  assert.deepEqual(gone([chat(1, { from: 'automation' })]), [[false, false]], 'nor an automation\'s');
  assert.deepEqual(gone([entry('a', 1, { from: 'page' })]), [[false, false]], 'nor a workspace of the person\'s');
  assert.deepEqual(gone([chat(1, { node: 'node-1', passes: 1 }), chat(2, { node: 'node-2', passes: 1 })]), [[true, true], [true, true]], 'each node by itself');
});

test('short of memory or pods, or of the processor alone', () => {
  const none = { cores: 0, memory: 0, count: 0 };
  const short = (more, coming = none) => {
    const n = node(more);

    return capacityShort(n, coming, CAPACITY_DEFAULTS, capacityLevel(n, coming, CAPACITY_DEFAULTS, null, NOW));
  };

  assert.equal(short({ used: 12, pressure: 90 }), false);
  assert.equal(short({ used: 1 }, { ...none, cores: 12 }), false, 'nor by what was just started');
  assert.equal(short({ used: 12, memoryUsed: node({}).memory * 0.95 }), true, 'of both');
  assert.equal(short({ used: 1, pods: 107, podsOf: 110 }), true);
  assert.equal(short({ used: 12 }, { ...none, memory: node({}).memory }), true, 'by the memory of what was just started');
  assert.equal(short({ used: 8, memoryUsed: node({}).memory * 0.85 }), false, 'busy is not short');
});

test('on several nodes, waiting for room on one holds back nothing on another', () => {
  const list = [entry('a', 1, { kind: 'tool', node: 'node-1', level: 'full' }), entry('b', 2, { kind: 'tool', node: 'node-2', level: 'ok' }), entry('b', 3, { kind: 'tool', node: 'node-1', level: 'ok' })];

  assert.deepEqual(capacityLine(list).map((l) => l.go), [false, true, false]);
});

test('a forced setup still takes its turn', () => {
  const [at] = capacityLine([entry('a', 1, { needs: 'full', forced: true })], { level: 'full', settingUp: 2, most: 2 });

  assert.deepEqual([at.for, at.go], ['turn', false]);
});

test('how a start is asked: waiting, now, or as an older page and an agent do', () => {
  assert.deepEqual(capacityAsk('wait', { level: 'busy' }), { needs: 'busy', forced: false }, 'only a full one is waited for');
  assert.deepEqual(capacityAsk(undefined, { level: 'busy' }), { needs: 'busy', forced: false });
  assert.deepEqual(capacityAsk('now', { level: 'busy' }), { needs: 'full', forced: true });
  assert.deepEqual(capacityAsk('now', { level: 'full' }), { needs: 'busy', forced: false }, 'at full it waits like any other');
  assert.deepEqual(capacityAsk('now', { level: 'full', admin: true }), { needs: 'full', forced: true });
});

test('start now: the owner while busy, only an administrator while full, and nobody for a turn', () => {
  const room = { for: 'room', entry: entry('a', 1) };

  assert.equal(capacityMayStart(room, { level: 'busy', mine: true, admin: false }), true);
  assert.equal(capacityMayStart(room, { level: 'busy', mine: false, admin: false }), false);
  assert.equal(capacityMayStart(room, { level: 'full', mine: true, admin: false }), false);
  assert.equal(capacityMayStart(room, { level: 'full', mine: false, admin: true }), true);
  assert.equal(capacityMayStart({ ...room, for: 'turn' }, { level: 'ok', mine: true, admin: true }), false);
});

// -- The words -------------------------------------------------------------------------------

test('places', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(capacityPlace), ['next', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th']);
});

test('what an agent is told says why, its place, and that there is nothing to try again', () => {
  const at = (kind, place, more = {}) => ({ place, of: 13, for: 'room', entry: entry('a', 1, { kind, ...more }) });

  assert.equal(capacityText(at('tool', 2, { tool: 'dev-server' }), { level: 'full' }),
    'Waiting for room: this Rancher is full. The dev server is 2nd in line and starts by itself. Do other work, then check with: tools status');
  assert.match(capacityText(at('tool', 2, { tool: 'u-notes', what: 'Notes' })), / Notes is 2nd in line and starts by itself\./, 'by the label it was given');
  assert.equal(capacityText(at('workspace', 5), { level: 'full' }),
    'Waiting for room: this Rancher is full. lte-issue-101 is 5th in line and is made by itself. There is nothing more to do for it.');
  assert.match(capacityText({ ...at('workspace', 3), for: 'turn' }, { most: 2 }), /^Waiting for its turn: two workspaces are set up at a time\. /);
  assert.match(capacityText(at('agent', 1), { level: 'ok' }), /^Waiting for room: others are ahead in line\. The conversation is next in line/);
  assert.equal(capacitySetupNote({ ...at('workspace', 3), for: 'turn' }, { most: 2 }), '3rd in line, as two are set up at a time');
  assert.equal(capacitySetupNote(at('workspace', 1), { level: 'full' }), 'next in line, as this Rancher is full');
});

// -- What pausing would lose -----------------------------------------------------------------

test('doing: the greater loss first, and idle is an empty list', () => {
  const kinds = (about) => capacityDoing(about).map((d) => d.kind);

  assert.deepEqual(kinds({ cores: 0.02, agents: [], tools: [] }), []);
  assert.deepEqual(kinds({ cores: 1, tools: [{ kind: 'dev-server', idle: true }, { kind: 'rancher' }] }), ['rancher', 'command', 'server-idle']);
  assert.deepEqual(kinds({ cores: 2, agents: [{ state: 'working', since: 'b' }, { state: 'asked' }] }), ['working', 'asked'], 'what an agent runs is the agent working');
  assert.deepEqual(kinds({ cores: 0, tools: [{ kind: 'e2e' }, { kind: 'u-notes', own: true }] }), ['own-tool', 'tests']);
  assert.equal(capacityDoing({ agents: [{ state: 'working', since: '2' }, { state: 'working', since: '1' }] })[0].since, '1');
});

test('a workspace somebody froze by hand is never called idle', () => {
  assert.deepEqual(capacityDoing({ cores: 0, frozen: true }).map((d) => d.kind), ['command']);
});

test('pausing asks first for anything but a server nobody has open', () => {
  assert.equal(capacityAsksFirst([]), false);
  assert.equal(capacityAsksFirst([{ kind: 'server-idle' }]), false);
  assert.equal(capacityAsksFirst([{ kind: 'server-idle' }, { kind: 'asked' }]), true);
});

// -- The governor ----------------------------------------------------------------------------

const box = (key, use, more = {}) => ({
  key, use, template: 4, request: 0.1, limit: 4, ours: false, ...more,
});

test('quantities', () => {
  assert.deepEqual(['250m', '2', '1500000000n', '', null, 'lots'].map(capacityCores), [0.25, 2, 1.5, null, null, null]);
  assert.equal(capacityQuantity(2.5), '2500m');
  assert.equal(capacityQuantity(0.51), '500m');
});

test('a machine that is not full changes nothing', () => {
  assert.deepEqual(capacityGovern(node({ used: 6 }), [box('a', 4), box('b', 1)]), []);
  assert.deepEqual(capacityGovern(node({ used: 10 }), [box('a', 4), box('b', 4), box('c', 1)]), [], 'between tightening and letting go it holds');
});

test('a full machine: the largest share what is left, the small ones keep their limit', () => {
  const out = capacityGovern(node({ used: 11.8 }), [box('a', 4), box('b', 3.8), box('c', 3), box('d', 0.3)]);

  assert.deepEqual(out.map((c) => c.key), ['a', 'b']);
  assert.ok(out.every((c) => !c.back && c.limit > 3 && c.limit < 4));
});

test('never under half a core, never under what it asked for, never something small, frozen or unbounded by nothing', () => {
  const many = Array.from({ length: 30 }, (_, i) => box(`w${ i }`, 0.6, { limit: 0.6, ours: true }));
  const floors = capacityGovern(node({ used: 12 }), [...many, box('asked', 3, { request: 2, limit: 4 }), box('frozen', 0), box('small', 0.4), box('fixed', 1, { template: 1, request: 1, limit: 1 })]);

  assert.ok(floors.every((c) => c.limit >= CAPACITY_FLOOR));
  assert.equal(floors.find((c) => c.key === 'asked').limit, 2);
  assert.ok(!floors.some((c) => ['frozen', 'small', 'fixed'].includes(c.key)));
});

test('a limit somebody else changed is left alone, full or quiet', () => {
  const theirs = box('theirs', 1, { limit: 1 });

  assert.deepEqual(capacityGovern(node({ used: 11.8 }), [theirs, box('a', 4), box('b', 4)]).map((c) => c.key), ['a', 'b']);
  assert.deepEqual(capacityGovern(node({ used: 1 }), [theirs]), []);
});

test('quiet: every limit of ours goes back to its template, from the pods alone', () => {
  const out = capacityGovern(node({ used: 2 }), [box('a', 0.7, { limit: 1.5, ours: true }), box('tool', 0, { template: null, limit: 2, ours: true }), box('b', 0)]);

  assert.deepEqual(out, [{ key: 'a', limit: 4, back: true }, { key: 'tool', limit: 12, back: true }]);
  assert.deepEqual(capacityGovern(node({ used: 11.9 }), [box('a', 1.5, { limit: 1.5, ours: true })], { ...CAPACITY_DEFAULTS, governor: 'off' }).map((c) => c.back), [true], 'turned off, it lets go');
});

/** Run the governor against loads that would use `wants` cores each, for `ticks`; answers the limits and the writes. */
function runGovernor(wants, { boxes = wants.map((_, i) => box(`w${ i }`, 0)), others = 0.8, ticks = 12 } = {}) {
  const writes = [];

  for (let t = 0; t < ticks; t++) {
    boxes.forEach((b, i) => {
      b.use = Math.min(wants[i], b.limit);
    });
    const asked = boxes.reduce((sum, b) => sum + b.use, 0) + others;
    const squeeze = Math.min(1, 12 / asked);

    boxes.forEach((b) => {
      b.use *= squeeze;
    });
    for (const change of capacityGovern(node({ used: Math.min(12, asked), pressure: asked > 12 ? 80 : 20 }), boxes)) {
      const b = boxes.find((x) => x.key === change.key);

      b.limit = change.limit;
      b.ours = !change.back;
      writes.push(t);
    }
  }

  return { boxes, writes, used: boxes.reduce((sum, b, i) => sum + Math.min(wants[i], b.limit), 0) };
}

test('eight busy workspaces: held under the machine less its reserve, and it does not swing', () => {
  const { boxes, writes, used } = runGovernor(Array(8).fill(4));

  assert.ok(used <= 10.01, `they use ${ used } of 12`);
  assert.ok(used >= 9, `and are not held lower than needed (${ used })`);
  assert.ok(boxes.every((b) => b.limit >= 1));
  assert.ok(writes.every((t) => t < 4), `settled after a few looks: ${ writes }`);

  const after = runGovernor([4, 4, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1], { boxes });

  assert.ok(after.boxes.every((b) => b.limit === 4), 'when most of them end, all are at their template again');
  assert.ok(after.writes.every((t) => t < 4));
});

test('uneven loads settle too', () => {
  for (const wants of [[4, 4, 4], [4, 3, 2.6, 2.6], [4, 4, 1, 1, 1, 0.6], [2.5, 2.5, 2.5, 2.5, 2.5]]) {
    const { writes, used } = runGovernor(wants, { ticks: 30 });

    assert.ok(writes.every((t) => t < 6), `${ wants }: writes at ${ writes }`);
    assert.ok(used <= 10.5, `${ wants }: ${ used }`);
  }
});

// -- Making room -----------------------------------------------------------------------------

const wanted = { wanted: true, lately: true };
const cuts = (used, boxes, waits = wanted, more = {}) => Object.fromEntries(capacityGovern(node({ used, ...more }), boxes, CAPACITY_DEFAULTS, waits).map((c) => [c.key, Math.round(c.limit * 100) / 100]));

test('somebody waits: the largest background tool gives what it takes, and nobody else anything', () => {
  // As it was on 2026-12-29: a browser drawing a scene, and four cores idle while a chat stood in line.
  const boxes = [box('scene', 3.9, { tool: 'e2e' }), box('tests', 1.2), box('own', 0.7), box('idle', 0.1)];

  assert.deepEqual(cuts(8.7, boxes), { scene: 2.7 }, 'down to 7.5 of the 10');
  assert.deepEqual(cuts(8.7, boxes, {}), {}, 'nobody waits, nobody is slowed');
  assert.deepEqual(cuts(7.7, boxes), {}, 'near enough: the line moves under 8');
});

test('the tools first, the largest down to the next largest; then the workspaces; and never under the floor', () => {
  const tools = [box('e2e', 3, { tool: 'e2e' }), box('dev', 2, { tool: 'dev-server' })];

  assert.deepEqual(cuts(9.5, [...tools, box('ws', 3.8)]), { e2e: 1.5, dev: 1.5 });
  assert.deepEqual(cuts(8, [...tools, box('ws', 3)]), { e2e: 2.5 });
  assert.deepEqual(cuts(12, [...tools, box('big', 3.9), box('small', 1.5)]), { e2e: 0.5, dev: 0.5, big: 3.4 }, 'the largest workspace, and not the small one');
  assert.deepEqual(cuts(12, [box('e2e', 3, { tool: 'e2e', request: 1 }), box('a', 4), box('b', 4)]), { e2e: 1, a: 2.75, b: 2.75 }, 'nor under what it asked for');
  assert.deepEqual(cuts(9, [box('rancher', 3, { tool: 'rancher', template: null, limit: null }), box('scene', 2, { tool: 'firefox' })]), { scene: 0.5 }, 'a Rancher is no background tool');
  assert.deepEqual(cuts(11, [box('rancher', 4, { tool: 'rancher', template: null, limit: null }), box('ws', 3)]), { rancher: 1.75, ws: 1.75 }, 'it goes with the workspaces');
});

test('what was lowered a moment ago is counted at its limit, so it is not lowered again for what it used before', () => {
  assert.deepEqual(cuts(8.7, [box('scene', 3.9, { tool: 'e2e', limit: 2.7, ours: true }), box('tests', 1.2)]), {});
  assert.deepEqual(cuts(8.7, [box('scene', 3.9, { tool: 'e2e', limit: 2.7 }), box('tests', 1.2)]), {}, 'whoever lowered it');
});

test('a limit set by hand is left alone while somebody waits, and is not given back either', () => {
  const byHand = box('byHand', 2.5, { tool: 'e2e', limit: 2.5 });

  assert.deepEqual(cuts(9, [byHand, box('other', 2, { tool: 'dev-server' })]), { other: 0.5 });
  assert.deepEqual(cuts(9, [byHand]), {});
  assert.deepEqual(cuts(2, [byHand], {}), {});
});

test('given back once nobody has waited for a while, however quiet the machine is; never while somebody waits', () => {
  const held = box('scene', 2.7, { tool: 'e2e', limit: 2.7, ours: true });

  assert.deepEqual(cuts(7.5, [held]), {});
  assert.deepEqual(cuts(7.5, [held], { wanted: false, lately: true }), {}, 'somebody did a moment ago');
  assert.deepEqual(cuts(7.5, [held], {}), { scene: 4 });
  assert.deepEqual(cuts(5, [held], { wanted: false, lately: true }), {}, 'nor on a quiet one');
  assert.deepEqual(cuts(5, [held]), {});
  assert.deepEqual(cuts(5, [held], {}), { scene: 4 });
  assert.deepEqual(capacityGovern(node({ used: 9 }), [held], { ...CAPACITY_DEFAULTS, governor: 'off' }, wanted), [{ key: 'scene', limit: 4, back: true }], 'turned off');
});

test('Kubernetes is slow: all that is hungry goes to its floor at once, whether somebody waits or not', () => {
  const boxes = [box('scene', 3, { tool: 'e2e' }), box('ws', 3.8), box('asked', 2, { request: 1 }), box('small', 0.3)];

  for (const waits of [{}, wanted]) {
    assert.deepEqual(cuts(9.5, boxes, { ...waits, slow: true }), { scene: 0.5, ws: 0.5, asked: 1 });
    assert.deepEqual(cuts(5, boxes, { ...waits, slow: true }), {}, 'a machine that is not much used is not what slows it');
  }
  assert.deepEqual(cuts(5, [box('scene', 0.5, { limit: 0.5, ours: true })], { slow: true }), {}, 'and nothing is given back meanwhile');
});

test('given back, a limit that is used at most doubles in a write', () => {
  assert.deepEqual(cuts(5, [box('used', 0.4, { limit: 0.5, ours: true }), box('idle', 0.1, { limit: 0.5, ours: true })], {}), { used: 1, idle: 4 });
});

test('health says what the governor can do here', () => {
  assert.equal(capacityHealth({}).state, 'ready');
  assert.equal(capacityHealth({ supported: false }).state, 'unsupported');
  assert.equal(capacityHealth({ read: false }).state, 'unknown');
  assert.equal(capacityHealth({ settings: { ...CAPACITY_DEFAULTS, governor: 'off' }, supported: false }).state, 'off');
});
