// My Work while this Rancher is full (designs/capacity, builder E): which cards give way to what waits, by the pure rule,
// and the board itself, its own script over made-up answers: thirteen presses are thirteen calm rows and one sheet, no
// workspace opens over the page, nothing in line is offered again, and an older dev-api or a failed reading changes nothing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, PKG, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';
import { roomModule, roomPieces } from './room-rig.mjs';
import * as words from '../room-words.mjs';
import {
  givesWay, neverBegun, pressedLine, pressStarted, pressUndone, waitingWork, PRESS_STANDS_MS,
} from '../home/work-in-line.mjs';

const REPO = 'acme/app';

globalThis.cancelAnimationFrame ??= () => {};
globalThis.requestAnimationFrame ??= () => 0;
const AT = Date.now();
const line = (n, over = {}) => ({
  id: `q-${ n }`, kind: 'workspace', what: `Fix #${ n }`, about: '', workspace: `lte-issue-${ n }`, tool: '', conversation: '', place: 1, of: 1, for: 'room', level: 'full', reason: 'processor', since: new Date(AT).toISOString(), late: false, mine: true, mayStartNow: false, mayTakeOut: true, ...over,
});
const doc = (lines = [], over = {}) => ({
  level: 'full', reason: 'processor', note: '', line: lines.map((l, i) => ({ ...l, place: i + 1, of: lines.length })), ended: [], users: [], people: 'one', checkedAt: new Date().toISOString(), ...over,
});
const ended = (l, how, over = {}) => ({ id: l.id, kind: l.kind, what: l.what, workspace: l.workspace, how, by: how === 'started' ? 'room' : '', why: '', at: new Date().toISOString(), waited: 60, ...over });

test('what a press was answered stands until the reading has it, and is over once it ended or nobody knows of it', () => {
  const held = { line: line(1), at: AT };

  assert.equal(pressedLine(null, doc()), null);
  assert.equal(pressedLine(held, null), held.line, 'no reading: the answer stands');
  assert.equal(pressedLine(held, doc([line(2), line(1)])).place, 2, 'as the reading has it');
  assert.equal(pressedLine(held, doc(), AT + PRESS_STANDS_MS - 1), held.line, 'a reading from before the press');
  assert.equal(pressedLine(held, doc(), AT + PRESS_STANDS_MS), null);
  assert.equal(pressUndone(held, doc(), AT + PRESS_STANDS_MS), true, 'gone, and nobody says it started');
  for (const [how, undone] of [['started', false], ['taken-out', true], ['failed', true]]) {
    const over = doc([], { ended: [ended(held.line, how)] });

    assert.deepEqual([pressedLine(held, over), pressStarted(held, over), pressUndone(held, over)], [null, how === 'started', undone], how);
  }
});

test('the workspace\'s own entry stands for its work before a conversation\'s; a tool and a run have no card', () => {
  const work = waitingWork([line(1, { id: 'a', kind: 'agent' }), line(1), line(2, { kind: 'tool' }), line(3, { kind: 'run', workspace: '' }), line(4, { kind: 'start' })]);

  assert.deepEqual([...work].map(([name, l]) => [name, l.kind]), [['lte-issue-1', 'workspace'], ['lte-issue-4', 'start']]);
});

test('a card that would start it again gives way, and so does its progress; what is the person\'s to do stays', () => {
  const card = (task, over = {}) => ({ task, key: task, repo: REPO, number: 1, data: {}, workspace: 'lte-issue-1', ...over });

  assert.equal(givesWay(card('issue-not-started', { workspace: '' }), line(1)), true);
  assert.equal(givesWay(card('issue-not-started'), line(1)), true, 'its row is there from the moment it was asked for');
  assert.equal(givesWay(card('review-unstarted'), line(1)), true);
  assert.equal(givesWay(card('stalled'), line(1)), true, 'nothing in it has run, so nothing stopped');
  assert.equal(givesWay(card('merge'), line(1)), false);
  assert.equal(givesWay(card('merge'), line(1), { moving: true }), true, 'In progress is what works; this waits');
  assert.equal(givesWay(card('merge'), line(1, { kind: 'agent', conversation: 'c9' }), { moving: true }), false, 'another agent of it can be at work');
  assert.equal(givesWay(card('review-findings'), line(1, { kind: 'start' })), false, 'a paused workspace being started: its findings can be read');
  assert.equal(givesWay(card('workspace-merged'), line(1)), false, 'to delete it frees room');
  assert.equal(givesWay(card('drawer-question', { conversation: 'c1' }), line(1, { kind: 'agent', conversation: 'c1' })), true);
  assert.equal(givesWay(card('issue-not-started'), null), false);
});

test('taken out before anything of it began, until something of it starts', () => {
  assert.deepEqual(neverBegun(null), []);
  assert.deepEqual(neverBegun(doc([], { ended: [ended(line(1), 'taken-out'), ended(line(2, { kind: 'start' }), 'taken-out'), ended(line(3), 'taken-out'), ended(line(3), 'started')] })), ['lte-issue-1']);
});

// ── The board ──

/** Every name a component imports: from its real module where that is plain JavaScript, from `given`, else a do-nothing. */
async function importsOf(file, given) {
  const out = {};

  for (const [, clause, from] of read(file).matchAll(/^import\s+([\s\S]*?)\s+from '([^']+)';$/gm)) {
    const names = [...(/\{([\s\S]*)\}/.exec(clause)?.[1] || '').split(',').map((n) => n.trim()).filter(Boolean).map((n) => n.split(/\s+as\s+/)), ...(/^\w+/.test(clause) ? [[/^\w+/.exec(clause)[0]]] : [])];
    const real = from.endsWith('.mjs') ? await import(new URL(from, `file://${ PKG }/${ file }`)) : (from === 'vue' ? Vue : {});

    for (const [name, local = name] of names) {
      out[local] = local in given ? given[local] : (name in real ? real[name] : (/^[A-Z]/.test(local) ? stub(local) : () => undefined));
    }
  }

  return { ...out, ...given };
}

const mounted = [];

after(() => mounted.forEach((m) => m.unmount()));

/** NextUpWidget over `items`, with room.ts's own code, and what it was asked to start and to open. */
async function board(items, { answer = () => ({ ok: true }), start = null } = {}) {
  const room = roomModule(answer);
  const pieces = roomPieces(room);
  const home = Vue.reactive({ queue: { work: null }, workspaces: [], notice: null, setup: {} });
  const nextUpData = Vue.reactive({ statuses: {}, conversations: [], context: {} });
  const seen = { started: [], opened: [], done: [] };
  const file = 'components/home/widgets/NextUpWidget.vue';
  const deps = await importsOf(file, {
    ...room,
    RoomAction:         pieces.RoomAction,
    RoomLine:           pieces.RoomLine,
    defineAsyncComponent: () => stub('Async'),
    home, nextUpData, duty: Vue.reactive({ on: false }), meNow: Vue.reactive({ record: null, known: true }),
    workspaceOf:        ({ issue, pr, bug }) => home.workspaces.find((w) => w.name === (issue ? `lte-issue-${ issue }` : `lte-pr-${ pr || bug }`))?.name || '',
    alertWorkspaceName: () => '',
    assistantRefs:      () => [],
    assistantLive:      {},
    dependabotOf:       () => ({ loaded: true, prs: [], alerts: [] }),
    prWork:             () => ({ context: {} }),
    serviceState:       () => 'ok',
    queueSyncingNow:    () => false,
    firstStepsShown:    () => false,
    attentionRank:      (await import('../stage-derive.mjs')).attentionRank,
    attentionTone:      () => 'muted',
    actionsDoc:         () => ({}),
    homeRepo:           () => REPO,
    ...Object.fromEntries(['watchNextUp', 'watchDuty', 'provideWorkbenchCard', 'provideWorkbenchSnapshot'].map((name) => [name, () => () => {}])),
    pressNow:           () => ({}),
    statusesChanged:    () => {},
    taskDone:           (what) => seen.done.push(what),
    workspaceEmbeds:    async() => true,
    startNextUp:        async(id, item) => {
      seen.started.push(item.number);

      return start(item);
    },
    NarrowMixin: { computed: { narrow: () => false } },
  });
  const widget = compile(file, deps);

  // Its script as it is; only what makes the items, and the drawing, are the test's.
  widget.computed = { ...widget.computed, items: () => items.value };
  widget.methods = { ...widget.methods, openWorkspace: (item, name) => seen.opened.push(name), notice: (said) => { seen.said = said; } };
  widget.render = () => null;
  let vm = null;
  const host = mount(() => Vue.h(widget, { widget: { config: {} }, ref: (el) => { vm = el; } }));

  mounted.push(host);
  vm.orderWaited = true;
  await flush();

  return {
    vm, widget, room, home, nextUpData, seen, sectionsNow: () => vm.sections.map((s) => [s.id, (s.id === 'in-line' ? s.items : s.shown).length]), press: (item) => vm.begin(item, { id: 'fix' }),
  };
}

const issue = (n) => ({
  origin: 'issue', key: `issue:${ n }`, task: 'issue-not-started', title: `Issue ${ n }`, repo: REPO, number: n, subject: `${ REPO }#${ n }`, workspace: '', conversation: '', changedAt: new Date(AT - n * 1000).toISOString(), data: { issue: { repo: REPO, number: n, title: `Issue ${ n }` } }, refs: [],
});

test('thirteen quick presses: thirteen rows in their places, one sheet, no workspace over the page, and none offered again', async() => {
  const items = Vue.ref(Array.from({ length: 13 }, (_, i) => issue(i + 1)));
  const waiting = [];
  const b = await board(items, {
    start: (item) => {
      const l = line(item.number, { place: waiting.push(item.number) });

      b.room.startAnswered({ line: l });

      return { ok: true, workspace: l.workspace, line: l, message: words.roomToolNotice(l.what, l) };
    },
  });
  const all = b.vm.sections.find((s) => s.id === 'mine').items.map((i) => i.number);

  assert.equal(all.length, 13);
  b.vm.whole = { mine: true };
  await Promise.all(items.value.map((item) => b.press(item)));
  // A second press of the same card, while it waits or its answer is on its way, asks nothing.
  await flush();
  assert.deepEqual(b.seen.started.length, 13);
  const rows = b.vm.sections.filter((s) => s.id !== 'in-line').flatMap((s) => s.shown);

  assert.deepEqual(rows.map((i) => i.number), all, 'each where its card was');
  assert.equal(b.vm.outcomeOf(rows[0]).tone, 'waiting');
  assert.match(b.vm.outcomeOf(items.value[2]).text, /^3rd in line\. It starts by itself\.$/);
  assert.deepEqual([b.seen.opened, b.seen.done], [[], []], 'nothing opened, and nothing said to have started');
  await new Promise((resolve) => setTimeout(resolve, 1300));
  assert.equal(b.room.room.sheet.open, true);
  assert.equal(b.room.room.sheet.pressed.length, 13, 'one sheet for all of them');

  // The reading has them: In line, just before In progress, and no card of theirs once the rows are over.
  b.room.push(doc(Array.from({ length: 13 }, (_, i) => line(i + 1))));
  b.vm.resolved = {};
  await flush();
  assert.deepEqual(b.sectionsNow(), [['in-line', 13]]);
  assert.equal(b.vm.listedAll.items.length, 0);

  // One starts; one is taken out, and is offered again where it was; the rest wait.
  const rest = Array.from({ length: 11 }, (_, i) => line(i + 3));

  b.room.push(doc(rest, { ended: [ended(line(1), 'started'), ended(line(2), 'taken-out')] }));
  await flush();
  assert.deepEqual(b.sectionsNow(), [['mine', 1], ['in-line', 11]]);
  assert.deepEqual(b.vm.flat.map((i) => i.number), [2]);
});

test('Take it out in the outcome row puts the card back at once, and a refusal is said there', async() => {
  const items = Vue.ref([issue(1), issue(2)]);
  const b = await board(items, { start: (item) => ({ ok: true, workspace: `lte-issue-${ item.number }`, line: line(item.number), message: '' }) });

  await b.press(items.value[0]);
  await flush();
  assert.deepEqual(Object.keys(b.vm.resolved), ['issue:1']);
  b.vm.lineRefused(items.value[0], 'Fix #1: it was refused.');
  assert.deepEqual([b.vm.outcomeOf(items.value[0]).text, b.vm.outcomeOf(items.value[0]).tone], ['Fix #1: it was refused.', 'error']);
  // Its place is kept while its button asks or waits for its answer.
  const under = (action) => {
    const row = { resolved: b.vm.resolved, $refs: { lineActions: [{ line: { id: 'q-1' }, ...action }] }, collapseOutcome: () => {} };

    b.widget.methods.collapseOutcome.call(row, items.value[0]);
    clearTimeout(row.outcomeTimers?.['issue:1']);

    return row.resolved['issue:1'].gone;
  };

  assert.deepEqual([under({ busy: true }), under({ asking: {} }), under({})], [false, false, true]);
  b.vm.lineChanged(items.value[0], 'take-out');
  await flush();
  assert.deepEqual([b.vm.resolved, b.vm.waits], [{}, {}]);
  assert.deepEqual(b.vm.flat.map((i) => i.number), [1, 2]);
});

test('a card pressed twice while its answer is on its way starts once, and each card spins on its own', async() => {
  const items = Vue.ref([issue(1), issue(2)]);
  const answers = {};
  const b = await board(items, { start: (item) => new Promise((resolve) => { answers[item.number] = resolve; }) });
  const [one, two] = items.value;
  const pressed = [b.press(one), b.press(one), b.press(two)];

  await flush();
  assert.deepEqual([b.seen.started, b.vm.isBusy(one), b.vm.isBusy(two)], [[1, 2], true, true]);
  answers[1]({ ok: true, workspace: 'lte-issue-1', message: '' });
  await flush();
  assert.deepEqual([b.vm.isBusy(one), b.vm.isBusy(two)], [false, true]);
  answers[2]({ ok: false, error: 'No.' });
  await Promise.all(pressed);
  assert.deepEqual([b.seen.opened, b.vm.errors['issue:2']], [['lte-issue-1'], 'No.'], 'what started opens as it always did');
});

test('what was put in line anywhere else is not offered here either; an older dev-api and a failed reading change nothing', async() => {
  const items = Vue.ref([issue(1), issue(2)]);
  const b = await board(items);
  const offered = () => b.vm.flat.map((i) => i.number);

  b.home.workspaces = [{ name: 'lte-issue-1', repo: REPO, identity: { issue: 1 } }];
  items.value = [{ ...issue(1), workspace: 'lte-issue-1' }, issue(2)];
  await flush();
  assert.deepEqual(offered(), [1, 2]);
  b.room.push(null);
  await flush();
  assert.deepEqual([b.room.room.state, offered(), b.vm.lines.length], ['none', [1, 2], 0]);
  b.room.push(doc([line(1)]));
  await flush();
  assert.deepEqual([offered(), b.sectionsNow()], [[2], [['mine', 1], ['in-line', 1]]]);
  assert.equal(b.vm.assistantCard(`${ REPO }#1`).section, 'in-line');
  assert.deepEqual([b.vm.assistantCard(`${ REPO }#1`).label, b.vm.assistantCard(`${ REPO }#1`).starts], ['', false]);
  b.room.room.state = 'failed';
  await flush();
  assert.deepEqual([offered(), b.sectionsNow()], [[1, 2], [['mine', 2]]]);
});

test('a reading with nothing in line leaves the board as it was drawn', async() => {
  const items = Vue.ref([issue(1)]);
  const b = await board(items);
  const { listedAll, sections } = b.vm;

  b.room.push(doc());
  await flush();
  b.room.push(doc([], { level: 'ok' }));
  await flush();
  assert.ok(b.vm.listedAll === listedAll && b.vm.sections === sections, 'nothing was worked out again');
});

test('Open workspace that waits opens nothing: the badge says its place, and the card keeps what is the person\'s to do', async() => {
  const merge = { ...issue(7), task: 'merge', key: 'pr:7' };
  const items = Vue.ref([merge]);
  const b = await board(items);
  const make = compile('components/home/widgets/NextUpWidget.vue', await importsOf('components/home/widgets/NextUpWidget.vue', {
    ...b.room, defineAsyncComponent: () => stub('Async'), meNow: {}, makeNextUpWorkspace: async() => ({ ok: true, workspace: 'lte-issue-7', line: line(7), message: 'Fix #7 is next in line and starts by itself.' }),
  })).methods.openWorkspaceRow;

  await make.call(b.vm, merge, { makes: true });
  assert.deepEqual([b.seen.opened, b.vm.made['pr:7'], b.vm.resolved, b.seen.said], [[], 'lte-issue-7', {}, 'Fix #7 is next in line and starts by itself.']);
});

test('the section and the outcome row are drawn with D\'s pieces', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /v-if="!loading && sections\.length"/, 'drawn with nothing but the line on it');
  assert.match(widget, /<RoomLine\n\s+:lines="section\.items"\n\s+:about="lineTitles"\n\s+\/>/);
  assert.equal((widget.match(/data-testid="workbench-make-room"/g) || []).length, 2, 'after the title, or on a phone under the list');
  assert.match(widget, /<RoomAction\n\s+v-if="outcomeOf\(item\)\.line"\n\s+ref="lineActions"/);
});
