// The workspace page while a workspace starts (designs/workspace-start, 2026-12-09): the copy of every state, the
// rows, the actions and the prompts (workspace-start-view.mjs), how often the page reads, the fallback when dev-api
// has no start route, the status line's trail, and the page drawing it all with nothing of the old notice left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  startView, startViewOfStart, startViewOfServer, startViewOfWaiting, startViewOfStopped, startViewDuration, startViewClock,
  startPollDelay, startRead, startPreviewInput, startStandsIn, START_PREVIEWS, START_VIEW_ROWS, START_POLL_QUICK_MS,
  START_POLL_SLOW_MS, START_POLL_WAIT_MS,
} from '../workspace-start-view.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-09T23:22:00Z');
const NAME = 'issue-18062';
const states = (view) => view.rows.map((r) => r.state);
const labels = (view) => view.rows.map((r) => r.label);
/** Every word a view would put on the page, for the "never says" checks: not its row states, one of which is `idle`. */
const words = (view) => [view.heading, view.line, view.notice, view.prompt, ...(view.rows || [view.row]).flatMap((r) => [r?.label, r?.quote, r?.fix]), view.action?.face?.label, ...(view.action?.menu || []).map((m) => m.label)].filter(Boolean).join('\n');

test('times read "4 s", "1 min 10 s", "12 min", and a clock time "11:22 PM"', () => {
  assert.equal(startViewDuration(4000), '4 s');
  assert.equal(startViewDuration(70_000), '1 min 10 s');
  assert.equal(startViewDuration(12 * 60_000 + 20_000), '12 min');
  assert.equal(startViewDuration(120_000), '2 min');
  const at = new Date(2026, 11, 9, 23, 22).getTime();

  assert.equal(startViewClock(at), '11:22 PM');
  assert.equal(startViewClock(new Date(2026, 11, 9, 0, 5).getTime()), '12:05 AM');
  assert.equal(startViewClock(new Date(2026, 11, 9, 12, 0).getTime()), '12:00 PM');
});

test('A: four rows with fixed labels, the current one running with its time in the trail, and no action', () => {
  const view = startViewOfStart({
    name: NAME, verdict: { state: 'starting', step: 'schedule', since: NOW - 2000 }, now: NOW,
  });

  assert.equal(view.heading, 'Starting “issue-18062”');
  assert.deepEqual(labels(view), ['Getting it ready', 'Finding a place for it', 'Downloading what it needs', 'Starting it']);
  assert.deepEqual(states(view), ['ok', 'running', 'idle', 'idle']);
  assert.equal(view.rows[1].trail, '· 2 s');
  assert.equal(view.rows[0].trail, undefined, 'only the current row ticks');
  assert.equal(view.action, null, 'W2: nothing to press while it is on time');
  assert.equal(view.notice, '');
  // Each step in turn.
  for (const [i, row] of START_VIEW_ROWS.entries()) {
    const v = startViewOfStart({ name: NAME, verdict: { state: 'starting', step: row.step, since: NOW }, now: NOW });

    assert.equal(v.rows.findIndex((r) => r.state === 'running'), i, row.step);
  }
});

test('A: row 3 counts what has come while a download runs, and has its label otherwise', () => {
  const pulling = startViewOfStart({
    name: NAME, verdict: { state: 'starting', step: 'images', since: NOW - 20_000, images: { pulled: 1, total: 2, pulling: true } }, now: NOW,
  });

  assert.equal(pulling.rows[2].label, 'Downloading what it needs · 1 of 2');
  assert.equal(pulling.rows[2].trail, '· 20 s');
  const waiting = startViewOfStart({
    name: NAME, verdict: { state: 'starting', step: 'images', since: NOW, images: { pulled: 1, total: 2, pulling: false } }, now: NOW,
  });

  assert.equal(waiting.rows[2].label, 'Downloading what it needs');
});

test('A: the line is the first that is true, and "stopped while idle" is never said', () => {
  const verdict = { state: 'starting', step: 'pod', since: NOW };
  const line = (extra) => startViewOfStart({
    name: NAME, verdict, now: NOW, ...extra,
  }).line;

  assert.equal(line({ autoStarted: true, createdAt: new Date(NOW - 60_000).toISOString() }), 'It was paused. Opening it starts it again.');
  assert.equal(line({ createdAt: new Date(NOW - 60_000).toISOString() }), 'Its first start downloads what it needs, so it can take a few minutes.');
  assert.equal(line({ createdAt: new Date(NOW - 20 * 60_000).toISOString() }), 'It wasn\'t running, so it\'s starting again.', 'true of every start: a page opened later cannot know why');
  // Q18: this page saw it wait for room. One that never ran is told by when the wait began, not by how long it took.
  const long = { createdAt: new Date(NOW - 3 * 3600_000).toISOString() };

  assert.equal(line({ ...long, waitedAt: NOW - 60_000 }), 'There is room for it now.');
  assert.equal(line({ ...long, autoStarted: true, waitedAt: NOW - 60_000 }), 'There is room for it now.');
  assert.equal(line({ ...long, waitedAt: NOW - 3 * 3600_000 + 5000 }), 'There is room for it now. Its first start downloads what it needs, so it can take a few minutes.');
  assert.equal(line({ ...long, autoStarted: true, waitedAt: NOW - 3 * 3600_000 + 5000 }), 'There is room for it now.', 'it was paused, so it has run');
  // W8, with the idle stop removed: no state, fixture or variant says it.
  for (const name of START_PREVIEWS) {
    assert.doesNotMatch(words(startView(startPreviewInput(name, { name: NAME, at: NOW }), NOW)), /idle|nobody was using it/i, name);
  }
  assert.doesNotMatch(read('pages/WorkspaceDetail.vue'), /stopped while idle|notReadyLabel/);
  assert.doesNotMatch(read('workspace-start-view.mjs'), /while idle|nobody was using it/);
});

test('B: the stuck row warns with the cluster\'s words; dev-api restarts it, so there is nothing to press', () => {
  const view = startViewOfStart({
    name: NAME, verdict: { state: 'slow', step: 'containers', since: NOW - 125_000, quote: 'Container image "node:24" already present on machine' }, now: NOW,
  });

  assert.deepEqual(states(view), ['ok', 'ok', 'ok', 'warn']);
  assert.equal(view.rows[3].trail, '· 2 min 5 s');
  assert.equal(view.rows[3].quote, 'Container image "node:24" already present on machine');
  assert.equal(view.rows[3].fix, 'Workbench is starting it again.');
  assert.equal(view.action, null);
});

test('the fallback (no dev-api route) never says Workbench restarts it: slow is "taking longer" with Restart it', () => {
  const view = startViewOfStart({
    name: NAME, verdict: { state: 'slow', step: 'pod', since: NOW - 40_000, fallback: true }, now: NOW,
  });

  assert.equal(view.rows[0].state, 'warn');
  assert.equal(view.rows[0].fix, 'It\'s taking longer than it should.');
  assert.deepEqual(view.action.face, { id: 'restart', label: 'Restart it' });
  assert.doesNotMatch(words(view), /starting it again|stuck twice|started it again/);
  // A record it does not have can't make it "stuck twice" or "started again" either.
  const twice = startViewOfStart({
    name: NAME, verdict: { state: 'cannot', cause: 'stuck-twice', step: 'containers', since: NOW - 200_000, restarted: { at: NOW - 100_000, step: 'containers' }, fallback: true }, now: NOW,
  });

  assert.doesNotMatch(words(twice), /starting it again|stuck twice|started it again/);
  assert.equal(twice.rows[3].state, 'warn');
});

test('C: after dev-api\'s one restart, an info line with the 12-hour time and the step, until the start ends', () => {
  const at = new Date(2026, 11, 9, 23, 22).getTime();
  const view = startViewOfStart({
    name: NAME, verdict: { state: 'starting', step: 'schedule', since: at + 2000, restarted: { at, step: 'containers' } }, now: at + 4000,
  });

  assert.equal(view.notice, 'Workbench started it again at 11:22 PM because starting it took too long.');
  assert.deepEqual(states(view), ['ok', 'running', 'idle', 'idle']);
  // dev-api answers its times as numbers or ISO strings: both read.
  const iso = startViewOfStart({
    name: NAME, verdict: { state: 'starting', step: 'pod', since: new Date(at).toISOString(), restarted: { at: new Date(at).toISOString(), step: 'pod' } }, now: at + 4000,
  });

  assert.equal(iso.notice, 'Workbench started it again at 11:22 PM because getting it ready took too long.');
  assert.equal(iso.rows[0].trail, '· 4 s');
});

test('D: each cause, its sentence, the failed row quoting the cluster, Ask the agent as the face, and Restart it and Pause it in the caret', () => {
  const cases = {
    unplaced:      ['schedule', 'This Rancher refused to run it.', '0/1 nodes are available: 1 node(s) had untolerated taint {maintenance: true}.'],
    image:         ['images', 'Something it needs can\'t be downloaded.', 'lscr.io/linuxserver/chromium:latest: Back-off pulling image'],
    crash:         ['containers', 'It keeps stopping as it starts.', 'line 1\nline 2\nline 3'],
    'stuck-twice': ['containers', 'It got stuck twice, so Workbench stopped trying.', ''],
  };

  for (const [cause, [step, sentence, quote]] of Object.entries(cases)) {
    const view = startViewOfStart({
      name: NAME, verdict: {
        state: 'cannot', cause, step, since: NOW - 5000, quote,
      }, now: NOW,
    });
    const at = START_VIEW_ROWS.findIndex((r) => r.step === step);

    assert.equal(view.heading, '“issue-18062” can\'t start', cause);
    assert.equal(view.line, `${ sentence } The agent can find out why and fix it.`, cause);
    assert.equal(view.rows[at].state, 'error', cause);
    assert.equal(view.rows[at].quote, quote, cause);
    assert.ok(view.rows.slice(0, at).every((r) => r.state === 'ok') && view.rows.slice(at + 1).every((r) => r.state === 'idle'), cause);
    assert.deepEqual(view.action.face, { id: 'ask', label: 'Ask the agent to fix it' }, cause);
    assert.deepEqual(view.action.menu.map((m) => m.label), ['Restart it', 'Pause it'], cause);
  }
  const unplaced = startViewOfStart({
    name: NAME, verdict: {
      state: 'cannot', cause: 'unplaced', step: 'schedule', since: NOW, quote: '0/1 nodes are available: 1 node(s) had untolerated taint.',
    }, now: NOW,
  });

  // The agent gets the step as the cluster has it: "Finding a place for it" alone would send it looking for the wrong thing.
  assert.equal(unplaced.prompt, 'Workspace issue-18062 can\'t start. It is stuck at "Finding a place for it" (its pod is on no node), and the cluster says: 0/1 nodes are available: 1 node(s) had untolerated taint. Find out why, fix it, and start it again.');
  const twice = startViewOfStart({
    name: NAME, verdict: {
      state: 'cannot', cause: 'stuck-twice', step: 'containers', since: NOW, quote: '', restarted: { at: NOW - 100_000, step: 'containers' },
    }, now: NOW,
  });

  assert.equal(twice.prompt, 'Workspace issue-18062 can\'t start. It is stuck at "Starting it" (its containers do not run). Find out why, fix it, and start it again.');
  assert.equal(twice.notice, '', 'stuck twice already says it was started again');
});

test('D refused: the start request itself was refused; Try again, with Ask the agent in the caret', () => {
  const view = startViewOfStart({ name: NAME, refused: { message: 'deployments.apps "dev-issue-18062" is forbidden.' }, now: NOW });

  assert.equal(view.heading, '“issue-18062” can\'t start');
  assert.equal(view.line, 'Workbench couldn\'t start it.');
  assert.equal(view.rows[0].state, 'error');
  assert.equal(view.rows[0].quote, 'deployments.apps "dev-issue-18062" is forbidden.');
  assert.deepEqual(view.action.face, { id: 'retry', label: 'Try again' });
  assert.deepEqual(view.action.menu, [{ id: 'ask', label: 'Ask the agent to fix it' }]);
  assert.equal(view.prompt, 'Workbench couldn\'t start workspace issue-18062: deployments.apps "dev-issue-18062" is forbidden. Find out why, fix it, and start it again.');
});

test('E: the dev server before leasing, the dependencies leased; stuck past 10 / 5 minutes with the log still for 2', () => {
  const dev = startViewOfServer({
    name: NAME, leased: false, since: NOW - 40_000, logLine: 'x', logSince: NOW - 1000, now: NOW,
  });

  assert.deepEqual(dev.row, { state: 'running', label: 'Starting the dev server', trail: '· 40 s' });
  assert.equal(dev.action, null);
  const deps = startViewOfServer({ name: 'lte-pr-1', leased: true, since: NOW - 12_000, now: NOW });

  assert.deepEqual(deps.row, { state: 'running', label: 'Getting its dependencies ready', trail: '· 12 s' });
  // Past its limit but the log still moving: not stuck.
  assert.equal(startViewOfServer({
    name: NAME, since: NOW - 11 * 60_000, logLine: 'x', logSince: NOW - 60_000, now: NOW,
  }).stuck, false);
  // Under its limit with a still log: not stuck.
  assert.equal(startViewOfServer({
    name: NAME, since: NOW - 9 * 60_000, logLine: 'x', logSince: NOW - 9 * 60_000, now: NOW,
  }).stuck, false);
  const stuck = startViewOfServer({
    name: NAME, since: NOW - 12 * 60_000, logLine: 'webpack 69% building.', logSince: NOW - 3 * 60_000, now: NOW,
  });

  assert.equal(stuck.stuck, true);
  assert.deepEqual(stuck.row, {
    state: 'warn', label: 'The dev server hasn\'t answered', trail: '· 12 min', quote: 'webpack 69% building.',
  });
  assert.equal(stuck.action.face.label, 'Ask the agent to fix it');
  assert.deepEqual(stuck.action.menu, [{ id: 'restart-dev', label: 'Restart the dev server' }]);
  assert.equal(stuck.prompt, 'In workspace issue-18062, the dev server hasn\'t answered after 12 min. Its log ends: webpack 69% building. Find out why and fix it.');
  const depsStuck = startViewOfServer({
    name: 'lte-pr-1', leased: true, since: NOW - 6 * 60_000, logLine: '[4/5] Linking dependencies...', logSince: NOW - 3 * 60_000, now: NOW,
  });

  assert.equal(depsStuck.row.label, 'Its dependencies aren\'t ready');
  assert.deepEqual(depsStuck.action.menu, [{ id: 'restart', label: 'Restart it' }]);
});

test('F: waiting for an answer, then after 5 minutes a warning that says the page catches up; nothing to press', () => {
  const early = startViewOfWaiting({ name: NAME, since: NOW - 40_000, now: NOW });

  assert.equal(early.heading, 'Waiting for “issue-18062” to answer');
  assert.equal(early.line, 'It isn\'t answering right now. This page keeps asking.');
  assert.deepEqual(early.rows, [{
    step: 'answer', state: 'running', label: 'Asking again', trail: '· 40 s',
  }]);
  assert.equal(early.action, null);
  const late = startViewOfWaiting({ name: NAME, since: NOW - 5 * 60_000, now: NOW });

  assert.equal(late.rows[0].state, 'warn');
  assert.equal(late.rows[0].label, 'No answer yet');
  assert.equal(late.rows[0].trail, '· 5 min');
  assert.equal(late.rows[0].fix, 'If Rancher itself is restarting, this page catches up once it\'s back.');
});

test('G: paused, with Start it and no caret', () => {
  const view = startViewOfStopped({ name: NAME });

  assert.equal(view.heading, '“issue-18062” is paused');
  assert.equal(view.line, 'Start it to work in it.');
  assert.deepEqual(view.action, { face: { id: 'start', label: 'Start it' }, menu: [], about: NAME });
});

test('D and H with no room: one sentence and Make room where something can be paused, no steps and nobody to ask why', () => {
  const verdict = {
    state: 'cannot', cause: 'no-room', step: 'schedule', since: NOW, quote: '0/1 nodes are available: 1 Insufficient memory.', restarted: { at: NOW - 60_000, step: 'schedule' },
  };
  const seen = (canMake) => {
    const it = startView({ kind: 'start', name: NAME, title: 'Fix #101', verdict, canMake }, NOW);

    return [it.heading, it.line, it.notice, it.rows, [it.action.face, ...it.action.menu].map((row) => row.label), it.prompt];
  };

  assert.deepEqual(seen(true), ['“Fix #101” is waiting for room', 'It starts by itself as soon as there is enough.', '', [], ['Make room', 'Pause it'], '']);
  assert.deepEqual(seen(false), ['“Fix #101” is waiting for room', 'It starts by itself as soon as there is enough.', '', [], ['Pause it'], '']);
  const line = { place: 3, for: 'room', level: 'full', since: new Date(NOW - 12 * 60_000).toISOString(), mayTakeOut: true };
  const view = startView({ kind: 'room', name: NAME, line }, NOW);

  assert.deepEqual([view.heading, view.action.about], ['“issue-18062” is 3rd in line', NAME]);
  assert.deepEqual(view.rows, [{ step: 'room', state: 'waiting', label: 'Waiting for room', trail: '· 12 min' }]);
  assert.deepEqual(startView({ kind: 'room', name: NAME, held: { level: 'full' } }, NOW).rows, []);
});

test('with a title, every state is headed by it, and an agent is still told the name it looks it up by', () => {
  const title = 'Menu stays open';

  for (const state of START_PREVIEWS) {
    const view = startView({ ...startPreviewInput(state, { name: NAME, at: NOW }), title }, NOW);

    assert.ok(view.kind === 'server' || view.heading.includes(title), state);
    assert.ok(!view.heading?.includes(NAME), state);
    assert.ok(!view.action || view.action.about === title, state);
    assert.ok(!view.prompt || (view.prompt.includes(NAME) && !view.prompt.includes(title)), state);
  }
  const room = startView({ kind: 'room', name: NAME, title, takenOut: true }, NOW);

  assert.deepEqual([room.heading, room.action.about], ['“Menu stays open” was not made', title]);
});

test('the poll: every 2 s for the first 3 minutes of a start, then every 5 s (W1); every 10 s while it can\'t start, can\'t be read or its dev server comes up', () => {
  assert.equal(startPollDelay({ from: NOW, now: NOW + 1000 }), START_POLL_QUICK_MS);
  assert.equal(START_POLL_QUICK_MS, 2000);
  assert.equal(startPollDelay({ from: NOW, now: NOW + 3 * 60_000 - 1 }), 2000);
  assert.equal(startPollDelay({ from: NOW, now: NOW + 3 * 60_000 }), START_POLL_SLOW_MS);
  assert.equal(START_POLL_SLOW_MS, 5000);
  assert.equal(startPollDelay({ from: NOW, now: NOW + 20 * 60_000 }), 5000, 'still 5 s long after the first 3 minutes');
  for (const state of ['cannot', 'server', 'waiting']) {
    assert.equal(startPollDelay({ from: NOW, now: NOW + 1000, state }), 10_000, state);
    assert.equal(startPollDelay({ from: NOW, now: NOW + 20 * 60_000, state }), START_POLL_WAIT_MS, state);
  }
  // The page goes on until it runs: no three-minute end any more (W3), and 'cannot' keeps reading.
  const page = read('pages/WorkspaceDetail.vue');
  const fn = page.slice(page.indexOf('    pollWhileStarting() {'), page.indexOf('    /** Where the start is: dev-api'));

  assert.doesNotMatch(page, /startPollUntil|3 \* 60_000/);
  assert.match(fn, /startPollDelay\(\{ from: this\.startPollFrom, now: Date\.now\(\), state \}\)/);
  const polling = page.slice(page.indexOf('    startPolling() {'), page.indexOf('    pollWhileStarting() {'));

  assert.match(polling, /return !!this\.workspace && !this\.stopped && !this\.refused && \(this\.notReady \|\| this\.serverComing\);/);
  assert.match(polling, /if \(this\.restarting\) \{\n\s+return true;/);
  assert.match(polling, /if \(this\.gone \|\| this\.clusterGone \|\| this\.startPreview\) \{\n\s+return false;/, 'a preview reads nothing on its own');
});

test('the read: dev-api\'s answer when it has the route; on 404 (or a workspace it does not start) the pod and its events, with no record', async() => {
  const T0 = NOW - 10_000;
  const answered = await startRead({
    ask:    async() => ({
      name: NAME, state: 'slow', step: 'containers', since: new Date(T0).toISOString(), restarted: null,
    }),
    pieces: async() => assert.fail('dev-api answered: nothing more is read'),
    now:    NOW,
  });

  assert.equal(answered.state, 'slow');
  assert.equal(answered.since, T0);
  assert.equal(answered.fallback, false);
  let asked = 0;
  const pod = {
    metadata: { name: 'dev-issue-18062-abc', creationTimestamp: new Date(NOW - 200_000).toISOString() },
    spec:     { containers: [{ name: 'workspace', image: 'node:24' }] },
    status:   { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False' }] },
  };
  const fellBack = await startRead({
    ask:    async() => null,
    pieces: async() => {
      asked += 1;

      return { pod, events: [], logTail: '' };
    },
    replicas: 1,
    now:      NOW,
  });

  assert.equal(asked, 1);
  assert.equal(fellBack.fallback, true);
  assert.equal(fellBack.state, 'slow', 'past 60 s unscheduled with no reason: slow, and no record to say it was restarted');
  assert.equal(fellBack.restarted, null);
  // A workspace dev-api does not start (downstream), and a dev-api that failed to answer, read the same way.
  for (const ask of [async() => ({ name: NAME, state: 'unknown' }), async() => {
    throw Object.assign(new Error('HTTP 503'), { status: 503 });
  }]) {
    const r = await startRead({
      ask, pieces: async() => ({ pod: null, events: [] }), replicas: 1, startedAt: NOW - 5000, now: NOW,
    });

    assert.equal(r.fallback, true);
    assert.equal(r.step, 'pod');
    assert.equal(r.since, NOW - 5000);
  }
  // The client: a 404 "No such path." is a dev-api without the route, remembered for ten minutes; any other 404 is
  // that read's alone, and anything else is thrown.
  const svc = read('workspace-service.ts');
  const fn = svc.slice(svc.indexOf('export async function workspaceStart('), svc.indexOf('\n}\n', svc.indexOf('export async function workspaceStart(')));

  assert.match(fn, /call\(`\/workspaces\/\$\{ encodeURIComponent\(name\) \}\/start`, \{ timeoutMs: 5000 \}\)/);
  assert.match(fn, /if \(\(e as Json\)\?\.status === 404\) \{\n\s+if \(\/no such path\/i\.test/);
  assert.match(fn, /startRouteMissingUntil = Date\.now\(\) \+ 10 \* 60_000;/);
  assert.match(fn, /return null;\n\s+\}\n\s+throw e;/);
  // The pieces are read as the person, through Rancher: the newest pod, its events, and 3 log lines once it restarted.
  const api = read('api-workspaces.ts');
  const pieces = api.slice(api.indexOf('export async function workspaceStartPieces('), api.indexOf('\n}\n', api.indexOf('export async function workspaceStartPieces(')));

  assert.match(pieces, /devFetch\(`\$\{ activeBase\(\) \}\/v1\/pods\/\$\{ namespace \}`/);
  assert.match(pieces, /devFetch\(`\$\{ activeBase\(\) \}\/api\/v1\/namespaces\/\$\{ namespace \}\/events\?fieldSelector=/);
  assert.match(pieces, /podLogTail\(namespace, podName, WORKSPACE_CONTAINER, 3\)/);
});

test('the page: the start view in place of the old notice, Restart sent as manual, a refused start said, and no presence', () => {
  const page = read('pages/WorkspaceDetail.vue');

  // The old notice is gone: Look again, the on-time Restart it, the agent-pod line, the log block, the idle wording.
  for (const gone of ['Look again', 'UiCode', 'Its conversations are in the agent pod', 'notReadyLabel', 'still compiling', 'is restarting`', 'This workspace is stopped, so there is nothing to talk to.']) {
    assert.ok(!page.includes(gone), gone);
  }
  assert.match(page, /<WorkspaceStart\n\s+v-if="startInput"\n\s+:input="startInput"\n\s+:busy="busy"\n\s+@pick="pickStart"\n\s+\/>/);
  assert.match(page, /<Box\n\s+v-if="serverInput"\n\s+inset\n\s+flush-bottom\n\s+>\n\s+<WorkspaceStart/);
  // Restart: stop as before, then a start sent as the person's own.
  const restart = page.slice(page.indexOf('    restartWorkspace() {'), page.indexOf('    /** D\'s Pause it'));

  assert.match(restart, /await setWorkspaceRunning\(this\.wsName, false\);\n\s+await setWorkspaceRunningVia\(this\.wsName, true, \{ manual: true, room: 'now' \}\)/);
  assert.match(read('workspace-service.ts'), /const payload: Record<string, Json> = \{ running, [^\n]+\};\n\n\s+if \(manual\) \{\n\s+payload\.manual = true;\n\s+\}\n\s+if \(reason\) \{\n\s+payload\.reason = reason;\n\s+\}[\s\S]{0,240}body:\s+JSON\.stringify\(payload\)/);
  // A refused start is said, from the visit's start and from a press.
  assert.match(page, /await startWorkspaceVia\(this\.wsName, how\)\.then\(\(answer\) => this\.startTook\(answer\), \(e\) => this\.startRefused\(e\)\)/);
  assert.match(page, /startRefused\(e\) \{\n\s+this\.refused = \{ message: e\?\.message \|\| String\(e\) \};/);
  // Pause it holds this open's own start off, once nothing more is asked.
  assert.match(page, /pauseWorkspace\(\) \{[\s\S]{0,320}this\.heldStopped = true;/);
  assert.match(page, /if \(!this\.autoStarted && !this\.sawRunning && !this\.heldStopped && !this\.workspace\?\.pausedBy && !this\.startPreview && !ROOM_PREVIEW && !this\.roomLine && !this\.isSharedViewer && this\.workspace\?\.state === 'stopped' && !this\.startWait\) \{/);
  // Presence went with the idle stop.
  assert.doesNotMatch(page, /sayShowing|stopShowing|SHOWING_MS|everyWhileShown|\/presence/);
  assert.doesNotMatch(read('workspace-service.ts'), /sayShowing|\/presence/);
  // The ask opens a drawer conversation with the prompt waiting, unsent (overlay.ts writes it as the draft).
  assert.match(page, /promptAgentWith\(prompt, 'workspace-start', 'Prompting an agent starts your coding agent\.'\)/);
  const overlay = read('overlay.ts');
  const ask = overlay.slice(overlay.indexOf('export async function startAgentConversationWith('), overlay.indexOf('export function registerAgentOverlay('));

  assert.match(ask, /requireSetup\(\['agent'\], why\)/, 'workspace-start ask gates on agent setup');

  assert.match(ask, /writeDraft\(id, prompt\);/);
  assert.doesNotMatch(ask, /sendInput|sendText|send\(/);
});

test('no state of a start says what the cluster calls things, but where it quotes the cluster or asks the agent', () => {
  for (const name of START_PREVIEWS) {
    const view = startView(startPreviewInput(name, { name: NAME, at: NOW }), NOW);
    const said = [view.heading, view.line, view.notice, ...(view.rows || [view.row]).flatMap((r) => [r.label, r.fix]), view.action?.face.label, ...(view.action?.menu || []).map((m) => m.label)].join('\n');

    assert.doesNotMatch(said, /\bpods?\b|\bnodes?\b|container|\bimages?\b|pending|schedul/i, name);
  }
});

test('?start-preview= draws every state from a fixture and writes nothing', () => {
  assert.deepEqual(START_PREVIEWS, ['pod', 'schedule', 'images', 'containers', 'slow', 'restarted', 'no-room', 'unplaced', 'image', 'crash', 'stuck-twice', 'refused', 'e-dev', 'e-dev-stuck', 'e-deps', 'e-deps-stuck', 'f', 'f-late', 'g', 'roll']);
  const kinds = Object.fromEntries(START_PREVIEWS.map((n) => [n, startView(startPreviewInput(n, { name: NAME, at: NOW }), NOW).kind]));

  assert.deepEqual(kinds, {
    pod: 'start', schedule: 'start', images: 'start', containers: 'start', slow: 'start', restarted: 'start', 'no-room': 'cannot', unplaced: 'cannot', image: 'cannot', crash: 'cannot', 'stuck-twice': 'cannot', refused: 'cannot', 'e-dev': 'server', 'e-dev-stuck': 'server', 'e-deps': 'server', 'e-deps-stuck': 'server', f: 'waiting', 'f-late': 'waiting', g: 'stopped', roll: 'start',
  });
  assert.equal(startView(startPreviewInput('images', { name: NAME, at: NOW }), NOW).rows[2].label, 'Downloading what it needs · 1 of 2');
  assert.equal(startView(startPreviewInput('e-dev-stuck', { name: NAME, at: NOW }), NOW).stuck, true);
  assert.equal(startView(startPreviewInput('f-late', { name: NAME, at: NOW }), NOW).rows[0].state, 'warn');
  assert.equal(startPreviewInput('nope', { name: NAME }), null);
  const page = read('pages/WorkspaceDetail.vue');

  // Every press is a no-op under a preview, the visit's start is never armed, and the poll does not run.
  assert.match(page, /pickStart\(id, prompt\) \{\n\s+if \(this\.startPreview \|\| this\.busy\) \{\n\s+return;/);
  assert.match(page, /START_PREVIEWS\.includes\(asked\) \? \{ \.\.\.startPreviewInput\(asked, \{ name: this\.wsName, at: this\.previewAt \}\), title: this\.title \} : null;/);
});

test('UiStatusLine\'s trail: muted, right after the sentence, aria-hidden and in tabular figures; the view puts its times there', () => {
  const line = read('ui/base/UiStatusLine.vue');

  assert.match(line, /<span\n\s+v-if="\$slots\.trail"\n\s+class="ui-status-line__trail"\n\s+aria-hidden="true"\n\s+><slot name="trail" \/><\/span>/);
  const trail = line.slice(line.indexOf('.ui-status-line__trail {'), line.indexOf('}', line.indexOf('.ui-status-line__trail {')));

  assert.match(trail, /color:\s+var\(--muted\);/);
  assert.match(trail, /font-variant-numeric: tabular-nums;/);
  assert.match(trail, /white-space:\s+nowrap;/);
  // Right after the sentence (review-1 §1): not pushed to the line's far end, where it read as a fact of its own.
  assert.doesNotMatch(trail, /margin-left/);
  assert.ok(line.indexOf('<slot />') < line.indexOf('<slot name="trail" />'));
  const catalog = JSON.parse(read('ui/catalog.json'));

  assert.ok(catalog.base.UiStatusLine.slots.includes('trail'));
  // The component puts every time in the trail, never in the sentence, and the rows are one polite live region.
  const view = read('components/WorkspaceStart.vue');

  assert.match(view, /<template\n\s+v-if="row\.trail"\n\s+#trail\n\s+>\n\s+\{\{ row\.trail \}\}/);
  assert.match(view, /<Stack\n\s+v-if="view\.rows\.length"\n\s+gap="2"\n\s+role="status"\n\s+>/);
  for (const name of START_PREVIEWS) {
    const v = startView(startPreviewInput(name, { name: NAME, at: NOW }), NOW);

    for (const row of v.kind === 'server' ? [v.row] : v.rows) {
      assert.doesNotMatch(row.label, /\d+ (s|min)\b/, `${ name }: no time in the sentence`);
    }
  }
});

test('the stuck E box\'s action is outlined, so the stage\'s button stays the page\'s one filled face (review-1 §2)', () => {
  const view = read('components/WorkspaceStart.vue');
  const stuck = view.slice(view.indexOf('v-if="view.stuck"'), view.indexOf('<UiStatusLine\n      v-else'));

  assert.match(stuck, /<SetupAction[^>]*\n\s+variant="secondary"\n/);
  // A to D, F and G keep the filled face: there it is the page's one action. Pause it is what nobody has to press.
  const card = view.slice(view.indexOf('v-else-if="view"'));

  assert.deepEqual(card.match(/variant=.*/g), ['variant="view.action.face.id === \'pause\' ? \'secondary\' : \'primary\'"']);
});

test('StickyBar: its scroller is the one position: sticky uses, and a bottom sentinel takes back its parent\'s gap (review-1 §3, §4)', () => {
  const sticky = read('ui/layout/StickyBar.vue');
  const scroller = sticky.slice(sticky.indexOf('    scroller() {'), sticky.indexOf('    observe() {'));

  // overflow: hidden is a scroll container too; passing over it reached Rancher's zero-height main, and every bar read as stuck.
  assert.match(scroller, /\/\^\(visible\|clip\)\$\/\.test\(getComputedStyle\(at\)\.overflowY\)/);
  assert.doesNotMatch(scroller, /auto\|scroll\|overlay/);
  const observe = sticky.slice(sticky.indexOf('    observe() {'), sticky.indexOf('  },\n};'));

  assert.ok(observe.indexOf('this.pull =') > 0 && observe.indexOf('this.pull =') < observe.indexOf('if (!this.sticky'), 'read before the sticky check');
  assert.match(observe, /this\.pull = this\.edge === 'bottom' && this\.\$refs\.sentinel \? parseFloat\(getComputedStyle\(this\.\$refs\.sentinel\.parentElement\)\.rowGap\) \|\| 0 : 0;/);
  assert.match(sticky, /v-if="edge === 'bottom'"\n\s+ref="sentinel"\n\s+class="sticky-bar__sentinel"\n\s+:class="\{ 'sticky-bar__sentinel--foot': !tone \}"\n\s+:style="pull \? \{ marginTop: `\$\{ -pull \}px` \} : undefined"/);
});

test('a roll: a remembered pod, not ready, whose start reads starting, slow or cannot is the start view; running is E', () => {
  // workspacePod remembers the old pod's name for a minute while the new one is in its init container.
  const rolling = { state: 'starting', step: 'containers', setup: true, since: NOW - 4000 };

  assert.equal(startStandsIn({ pod: '', ready: 0, verdict: null }), true, 'no pod yet: the start view, as before');
  assert.equal(startStandsIn({ pod: 'dev-workspace-abc', ready: 0, verdict: rolling }), true, 'a remembered pod and a start: the start view');
  for (const state of ['slow', 'cannot']) {
    assert.equal(startStandsIn({ pod: 'dev-workspace-abc', ready: 0, verdict: { ...rolling, state } }), true, state);
  }
  assert.equal(startStandsIn({ pod: 'dev-workspace-abc', ready: 0, verdict: { state: 'running', runningSince: NOW - 60_000 } }), false, 'running: the dev server compiles, E');
  for (const verdict of [null, { state: 'unknown' }, { state: 'stopped' }]) {
    assert.equal(startStandsIn({ pod: 'dev-workspace-abc', ready: 0, verdict }), false, `${ verdict?.state }: E, as before`);
  }
  assert.equal(startStandsIn({ pod: 'dev-workspace-abc', ready: 1, verdict: rolling }), false, 'ready: the rail');
  // The roll's own preview: the containers step while its init container works, said as a pod that stopped.
  const roll = startView(startPreviewInput('roll', { name: NAME, at: NOW }), NOW);

  assert.equal(roll.kind, 'start');
  assert.equal(roll.line, 'It wasn\'t running, so it\'s starting again.');
  assert.deepEqual(roll.rows.map((r) => r.state), ['ok', 'ok', 'ok', 'running']);
  assert.equal(roll.action, null);

  // The page: notReady asks startStandsIn, E's line gives way to it, and the start is read on every not-ready read.
  const page = read('pages/WorkspaceDetail.vue');

  assert.match(page, /notReady\(\) \{[\s\S]{0,200}startStandsIn\(\{ pod: this\.pod, ready: this\.workspace\.ready, verdict: this\.start \}\)/);
  assert.match(page, /serverComing\(\) \{[\s\S]{0,200}!!this\.pod && !this\.stopped && !this\.notReady && !\(this\.workspace\.ready > 0\)/);
  assert.match(page, /const following = this\.workspace\.replicas > 0 && \(!this\.pod \|\| !\(this\.workspace\.ready > 0\)\);\n\n\s+if \(following\) \{\n[^\n]*\n\s+if \(!this\.member\) \{\n\s+await this\.readStart\(\);/);
  assert.match(page, /if \(!\(this\.workspace\.ready > 0\)\) \{\n\s+await this\.readStart\(\);/, 'a member\'s start is read for their pod');
  assert.doesNotMatch(page, /this\.start\?\.state === 'running'\)\) \{/, 'a running answer no longer stops the reads');
});

test('an open page starts the workspace it found paused, and leaves alone one that is paused while it stands open', () => {
  const page = read('pages/WorkspaceDetail.vue');
  const from = page.indexOf('      this.sawRunning = this.sawRunning');
  const read1 = new Function('fresh', 'ROOM_PREVIEW', 'pageVisit', page.slice(from, page.indexOf('      // Someone started it: whatever refused', from)));
  // Each reading as `{ state, replicas }`; `visit` is when somebody is there: at once, or after the readings.
  const starts = (readings, { late = false } = {}) => {
    const presses = [];
    const waiting = [];
    const self = {
      autoStarted: false, sawRunning: false, heldStopped: false, startWait: null, refresh: () => {}, startIt: async(how) => presses.push(how),
    };

    for (const fresh of readings) {
      self.workspace = fresh;
      read1.call(self, fresh, false, () => ({ onVisit: (then) => (late ? waiting.push(then) : then()) || true }));
    }
    waiting.forEach((then) => then());

    return presses;
  };
  const running = { state: 'running', replicas: 1 };
  const paused = { state: 'stopped', replicas: 0 };

  assert.ok(from > 0);
  assert.deepEqual(starts([paused]), ['open'], 'opened while it was paused');
  assert.deepEqual(starts([paused, paused, paused]), ['open'], 'once');
  assert.deepEqual(starts([{ ...paused, pausedBy: { by: 'Dana Shah', reason: 'the disk is full' } }]), [], 'an administrator paused it: the press is the person\'s');
  assert.deepEqual(starts([running, paused, paused]), [], 'paused from My Work, by an administrator, or to make room');
  assert.deepEqual(starts([{ state: 'starting', replicas: 1 }, paused]), [], 'paused while it was starting');
  assert.deepEqual(starts([paused, running, paused], { late: true }), [], 'nobody was there until after it had run and was paused again');
});
