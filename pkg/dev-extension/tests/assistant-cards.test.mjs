// The Assistant's cards are the Workbench's (assistant-cards-brief spec v1): the board's button and Open workspace on
// every page, background work counted as working, a started review never "Start the review", and Needs you holding only
// what the board has on the person's turn.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  TASKS, nextUp, nextUpRowActions, faceDoes, workspaceItems, reviewingItems, startedReviews, reviewFindingsSoFar, workspaceLinkOf,
} from '../next-up.mjs';
import { nextUpTone } from '../next-up-tone.mjs';
import { workbenchRank, workbenchOrder, WORKBENCH_SECTIONS } from '../workbench-order.mjs';
import { attentionRank } from '../stage-derive.mjs';
import { feedOf, HELD_SECTIONS } from '../assistant-feed.mjs';
import {
  newLedger, ledgerLine, backgroundLive, notificationsOf, MONITOR_QUIET_MS,
} from '../subagents.mjs';
import { foldConversation } from '../agent-conversations.mjs';
import { reactive } from 'vue';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const now = new Date('2026-12-09T12:00:00Z');
const NOW = now.getTime();
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

/** A method (or computed) of a component, NextUpWidget by default, run against a `this` of the test's own (the open-workspace tests' way). */
function method(signature, globals = {}, file = 'components/home/widgets/NextUpWidget.vue') {
  const widget = read(file);
  const start = widget.indexOf(`    ${ signature } {\n`);

  assert.ok(start > 0, `${ path.basename(file) } has ${ signature }`);
  const body = widget.slice(start + signature.length + 7, widget.indexOf('\n    },\n', start));
  const params = /\(([^)]*)\)/.exec(signature)[1].split(',').map((p) => p.trim()).filter(Boolean);
  const Make = signature.startsWith('async ') ? (async() => {}).constructor : Function;
  const fn = new Make(...Object.keys(globals), ...params, body);

  return function(...args) {
    return fn.call(this, ...Object.values(globals), ...args);
  };
}

/** A watcher's handler of NextUpWidget (`'duty.on'`, `contextRows`), run the same way. */
function watcher(name, globals = {}) {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const at = widget.indexOf(`    ${ name }: {\n`, widget.indexOf('\n  watch: {\n'));

  assert.ok(at > 0, `NextUpWidget watches ${ name }`);
  const start = widget.indexOf('      handler(', at);
  const signature = /handler\(([^)]*)\)/.exec(widget.slice(start))[1];
  const body = widget.slice(widget.indexOf('{\n', start) + 2, widget.indexOf('\n      },\n', start));
  // eslint-disable-next-line no-new-func
  const fn = new Function(...Object.keys(globals), ...signature.split(',').map((p) => p.trim()).filter(Boolean), body);

  return function(...args) {
    return fn.call(this, ...Object.values(globals), ...args);
  };
}

const assistantCard = method('assistantCard(ref)', { WORKBENCH_SECTIONS, faceDoes });
const asleepSay = method('asleepSay(item)', { home: { prefs: { focus: { snoozed: { 'rancher/dashboard#4': '2026-12-10T09:00:00Z' } } } }, snoozeKeyOf: (item) => item.key });
const REPO = 'rancher/dashboard';
const prCard = (task, number, extra = {}) => ({
  key: `${ REPO }#${ number }`, subject: `${ REPO }#${ number }`, task, cls: 'work', repo: REPO, number, url: `https://github.com/${ REPO }/pull/${ number }`, at: '', changedAt: '', data: {}, workspace: '', origin: 'pr', ...extra,
});

/** The board's own state as the widget holds it, drawn or not: the same cards, ranks and rows. */
function board(cards, asleep = [], { headless = false, drawn = true } = {}) {
  const presses = [];
  const index = (items) => new Map(items.map((item) => [`${ item.repo }#${ item.number }`.toLowerCase(), item]));

  return {
    presses,
    self: {
      headless,
      drawn,
      making:               {},
      errors:               {},
      notes:                {},
      busy:                 '',
      reasons:              [],
      assistantRefIndex:    index(cards),
      assistantAsleepIndex: index(asleep),
      actionsOf:            (item) => nextUpRowActions(item, now),
      rankOf:               (item) => workbenchRank(nextUpTone(item, { workspace: item.workspace ? { tone: item.data?.wsTone || '' } : null }).tone),
      pick:                 (item, id) => presses.push([item.key, id]),
      unsnoozeFromSnoozed:  (item) => presses.push([item.key, 'unsnooze']),
      prepOf:               (item) => (item.task === 'stalled' ? { text: item.why } : null),
      asleepSay,
    },
  };
}

// ── 1. One button on every page ──

test('the card is the board\'s own, the same whether My Work draws the board or not', () => {
  const cards = [prCard('review-asked', 20055), prCard('review-findings', 20012, { workspace: 'lte-pr-20012', origin: 'workspace', data: { pending: 5 } }), prCard('pr-ongoing', 19900)];
  const drawn = board(cards);
  const headless = board(cards, [], { headless: true });
  const refs = ['rancher/dashboard#20055', 'rancher/dashboard#20012', 'rancher/dashboard#19900', 'harvester/harvester#12517'];
  const strip = (card) => (card ? { ...card, press: typeof card.press, openWorkspace: card.openWorkspace && { ...card.openWorkspace, press: typeof card.openWorkspace.press } } : card);

  assert.deepEqual(refs.map((r) => strip(assistantCard.call(headless.self, r))), refs.map((r) => strip(assistantCard.call(drawn.self, r))));
  const faces = refs.map((r) => assistantCard.call(headless.self, r)?.label ?? null);

  assert.deepEqual(faces, ['Start the review', 'Review 5 findings', 'Open it', null], 'a card the board does not have keeps the message\'s own button');
  assistantCard.call(headless.self, refs[1]).press();
  assert.deepEqual(headless.presses, [['rancher/dashboard#20012', '__primary']], 'its press is the card\'s face, through pick');
  // Until the board would draw (what ranks it has landed), it lends nothing: no faces from a half-read board.
  assert.equal(assistantCard.call(board(cards, [], { drawn: false }).self, refs[0]), null);
});

test('the board that draws nothing leaves the drawn board\'s writes alone: the Assistant\'s view and counts, My Work\'s count, Jira', () => {
  const calls = [];
  const live = { view: 'mine', counts: { all: 3 } };
  const home = { counts: { next: 3 } };
  const followJira = (on) => calls.push(['followJira', on]);
  const run = (name, self, value) => watcher(name, { assistantLive: live, home, followJira }).call(self, value);

  for (const headless of [true, false]) {
    const self = { headless, widget: { id: 'next' } };

    run('assistantViewName', self, 'Fleet');
    run('assistantCounts', self, { all: 9 });
    run("'listed.items'", self, [1, 2]);
    run("'duty.on'", self, true);
  }
  assert.deepEqual([live.view, live.counts, home.counts, calls], ['Fleet', { all: 9 }, { next: 2 }, [['followJira', true]]], 'only the drawn board wrote, once each');
});

test('the drawn board lends the cards while it is mounted, the one that draws nothing otherwise', () => {
  const source = read('assistant.ts');
  const block = source.slice(source.indexOf('/** Who lends the cards'), source.indexOf('/** The widget offers its snapshot'));
  const live = { card: null, boardDrawn: false };
  // eslint-disable-next-line no-new-func
  const { provideWorkbenchCard } = new Function('assistantLive', `${ stripTypeScriptTypes(block).replace(/export function/g, 'function') }\nreturn { provideWorkbenchCard };`)(live);
  const quiet = () => 'quiet';
  const drawn = () => 'drawn';
  const stopQuiet = provideWorkbenchCard(quiet, { drawn: false });

  assert.deepEqual([live.card, live.boardDrawn], [quiet, false]);
  const stopDrawn = provideWorkbenchCard(drawn);

  assert.deepEqual([live.card, live.boardDrawn], [drawn, true]);
  const stopLate = provideWorkbenchCard(() => 'late', { drawn: false });

  assert.deepEqual([live.card, live.boardDrawn], [drawn, true], 'one that draws nothing, mounted later, does not take over');
  stopLate();
  stopDrawn();
  assert.deepEqual([live.card, live.boardDrawn], [quiet, false], 'My Work left: the quiet one lends again');
  stopQuiet();
  assert.deepEqual([live.card, live.boardDrawn], [null, false]);
});

// ── 2. Open workspace on those cards ──

test('Open workspace is the board\'s row, present or not by kind, and pressed as on the card', () => {
  const cards = [
    prCard('review-asked', 1),
    prCard('review-findings', 2, { workspace: 'lte-pr-2', origin: 'workspace', data: { pending: 1 } }),
    prCard('dependabot', 3, { origin: 'bot', data: { kind: 'bump' } }),
    { ...prCard('issue-not-started', 4), key: `issue:${ REPO }#4`, subject: `issue:${ REPO }#4`, origin: 'issue' },
  ];
  const { self, presses } = board(cards);
  const open = (n) => assistantCard.call(self, `${ REPO }#${ n }`).openWorkspace;

  assert.deepEqual({ ...open(1), press: 0 }, {
    label: 'Open workspace', makes: true, hint: 'None yet: makes one, starts no agent', making: false, press: 0,
  }, 'none yet: it makes one');
  assert.deepEqual({ ...open(2), press: 0 }, {
    label: 'Open workspace', makes: false, hint: '', making: false, press: 0,
  });
  assert.equal(open(3), null, 'never on a Dependabot bump');
  assert.equal(open(4).label, 'Open workspace');
  open(1).press();
  assert.deepEqual(presses, [[`${ REPO }#1`, 'm0']], 'the row the board\'s caret holds first');
  self.making = { [`${ REPO }#1`]: '' };
  assert.equal(open(1).making, true, 'while the board makes it, the Assistant says so');
  assert.equal(open(1).hint, 'None yet: makes one, starts no agent', 'one that makes a workspace says so in the board\'s words');
  assert.equal(open(2).hint, '');
  // The dock presses the card's own Open workspace.
  const pressed = [];
  const onOpenWorkspace = method('onOpenWorkspace({ pick })', {}, 'components/AgentPanel.vue');

  onOpenWorkspace.call({ pickButton: () => ({ openWorkspace: { press: () => pressed.push('open') } }) }, { pick: { ref: `${ REPO }#1` } });
  onOpenWorkspace.call({ pickButton: () => null }, { pick: { ref: `${ REPO }#9` } });
  assert.deepEqual(pressed, ['open']);
});

test('one pull request, one button: the face of the card the board draws first for it', () => {
  const report = prCard('agent-report', 20055, { workspace: 'lte-pr-20055', origin: 'workspace' });
  const findings = prCard('review-findings', 20055, { workspace: 'lte-pr-20055', origin: 'workspace', data: { pending: 4 } });
  const rank = { 'agent-report': 4, 'review-findings': 2 };
  const self = {
    listedAll: { items: [report, findings] }, rankOf: (item) => rank[item.task], withinOf: () => 0, refIndexOf: (items) => new Map(items.map((i) => [i.subject.toLowerCase(), i]).reverse()),
  };
  const index = method('assistantRefIndex()', { workbenchOrder }).call(self);

  assert.equal(index.get(`${ REPO }#20055`.toLowerCase()).task, 'review-findings', 'Your turn is drawn above In progress: its face is the one lent');
});

test('the dock\'s cards have their pull requests read whatever tab the board is on, each read bounded with the board\'s', () => {
  const card = (task, n, extra = {}) => ({ ...prCard(task, n, extra), need: ['findings'] });
  const contextReadsOf = (items) => items.map((i) => i.number);
  const index = new Map([card('review-asked', 37), card('review-findings', 12), card('pr-ongoing', 99)].map((i) => [i.subject.toLowerCase(), i]));
  const onShow = method('onShow()', { assistantRefs: () => [`${ REPO }#37`, `${ REPO }#12`, `${ REPO }#5`].map((r) => r.toLowerCase()) });
  const shows = (headless, visible) => onShow.call({
    headless, visible, assistantRefIndex: index, contextReadsOf,
  });

  assert.deepEqual(shows(true, [card('pr-ongoing', 99)]), [37, 12], 'drawing nothing: the dock\'s cards alone, none the board does not have');
  assert.deepEqual(shows(false, [card('pr-ongoing', 99), card('review-findings', 12)]), [99, 12, 37], 'drawn: its tab\'s cards, then the dock\'s, each once');
  const rows = method('contextRows()', { assistantRefs: () => ['a#2'], workspaceOf: () => 'lte-x', prWork: () => ({}), OWN_PR_READS: 2 }).call({
    headless: true, onShow: [{ subject: 'a#1' }], flat: [], work: { mine: [{ repo: 'a', number: 2 }, { repo: 'a', number: 3 }] },
  });

  assert.deepEqual(rows.map((r) => r.subject), ['a#1', 'a#2'], 'an own pull request only where the Assistant shows it');
  const reads = [];

  const read = watcher('contextRows', { readContext: (r) => reads.push(r) });

  read.call({ headless: true, statusesRead: false }, rows);
  assert.deepEqual(reads, [], 'not before the workspaces\' statuses are read: a review\'s card is a placeholder until then');
  method('statusesRead(read)', { readContext: (r) => reads.push(r) }).call({ contextRows: rows }, true);
  assert.deepEqual(reads, [rows], 'read as soon as they are');
  read.call({ headless: true, statusesRead: true }, rows);
  assert.deepEqual(reads, [rows, rows], 'and on every change after');
});

// ── 3. Background work counts as working ──

const LAUNCHED = iso(20 * 60_000);
const toolUse = (id, name, input, at = LAUNCHED) => JSON.stringify({
  type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' },
});
const toolResult = (id, text, at = LAUNCHED) => JSON.stringify({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
const notice = (task, status = 'completed', at = iso(60_000)) => JSON.stringify({
  type: 'user', timestamp: at, message: { content: `<task-notification><task-id>${ task }</task-id><status>${ status }</status><summary>done</summary></task-notification>` },
});
const shell = [toolUse('toolu_1', 'Bash', { command: 'yarn test', description: 'Run the tests', run_in_background: true }), toolResult('toolu_1', 'Command running in background with ID: b1x2')];
const monitor = [toolUse('toolu_2', 'Monitor', { command: 'tail -f log', timeout_ms: 3600_000 }), toolResult('toolu_2', 'Monitor started (task m9z8)')];
const subagent = [toolUse('toolu_3', 'Agent', { description: 'Review pass', prompt: 'x', run_in_background: true }), toolResult('toolu_3', 'Async agent launched successfully. agentId: a1b2c3d4e5')];
const foreground = [toolUse('toolu_4', 'Agent', { description: 'Look', prompt: 'x' }), toolResult('toolu_4', 'agentId: f0f0f0f0f0 done')];
const live = (lines, since = 0, at = NOW) => backgroundLive(lines.reduce((l, line) => ledgerLine(l, line), newLedger()), at, since);

test('background shells, Monitors and background subagents run until they report, stop or have had their time', () => {
  assert.equal(live([...shell, ...monitor, ...subagent, ...foreground]), 3, 'a foreground subagent is the turn\'s own');
  assert.equal(live([...shell, notice('b1x2')]), 0, 'a shell that reported');
  assert.equal(live([...subagent, notice('a1b2c3d4e5')]), 0, 'a subagent that reported');
  assert.equal(live([...monitor, toolUse('toolu_9', 'TaskStop', { task_id: 'm9z8' })]), 0, 'a Monitor stopped');
  assert.equal(live([...monitor], 0, NOW + 3600_000), 0, 'a Monitor past its timeout');
  assert.equal(live([...shell], 0, NOW + 6 * 3600_000), 0, 'a shell with no word for six hours');
  assert.equal(live([...shell], NOW - 60_000), 0, 'started before this claude: gone with the one before');
  assert.equal(live([toolUse('toolu_5', 'Bash', { command: 'ls', run_in_background: true }, iso(30_000))]), 1, 'launched a moment ago, its id not back yet');
  assert.equal(live([toolUse('toolu_5', 'Bash', { command: 'ls', run_in_background: true })]), 0, 'never answered in twenty minutes: the strip has no row for it either');
  assert.equal(live([toolUse('toolu_5', 'Bash', { command: 'ls', run_in_background: true }), toolResult('toolu_5', 'Permission denied')]), 0, 'answered with no id: it started nothing');
});

// Current claude writes `api-request-blob` records (review round 1, 1): what was sent to the model, with no time of its
// own, replaying earlier calls and results. The shape here is the one those records take; a record's other fields do not matter.
const blob = (...lines) => JSON.stringify({
  type: 'api-request-blob', uuid: 'b', message: { content: lines.flatMap((l) => JSON.parse(l).message.content) },
});
const untimed = (line) => JSON.stringify({ ...JSON.parse(line), timestamp: undefined });

test('a record that replays earlier calls with no time of its own changes nothing the ledger knows', () => {
  const batch = [
    toolUse('toolu_a', 'Agent', { description: 'pass 1', run_in_background: true }), toolResult('toolu_a', 'agentId: aaaaaaaaa1'),
    toolUse('toolu_b', 'Agent', { description: 'pass 2', run_in_background: true }), toolResult('toolu_b', 'agentId: bbbbbbbbb2'),
    ...shell, ...monitor,
  ];
  const replayed = [...batch, blob(...batch), untimed(batch[0]), untimed(shell[0])];

  assert.equal(live(batch, NOW - 3600_000), 4, 'two agents, a shell and a Monitor, all going');
  assert.equal(live(replayed, NOW - 3600_000), 4, 'still going once a blob and an untimed copy replay them');
  assert.equal(live(replayed, NOW - 3600_000, NOW + 59 * 60_000), 3, 'the Monitor alone past its hour');
  const ledger = replayed.reduce((l, line) => ledgerLine(l, line), newLedger());

  assert.deepEqual([ledger.launches.toolu_a.at, ledger.launches.toolu_a.id, ledger.launches.toolu_a.description, ledger.launches.toolu_1.id], [LAUNCHED, 'aaaaaaaaa1', 'pass 1', 'b1x2']);
  // Known only from a replay, it cannot be dated: not counted, whenever this claude started (0: not known).
  assert.equal(live([blob(...shell)], 0), 0);
  assert.equal(live([...shell, untimed(toolUse('toolu_9', 'TaskStop', { task_id: 'b1x2' }))]), 0, 'a stop known only from a record with no time still stopped it');
  assert.equal(live([untimed(shell[0]), untimed(shell[1])], 0), 0);
});

test('one notice naming several tasks ends each of them; a Monitor that went quiet after speaking has ended', () => {
  const both = JSON.stringify({
    type: 'user', timestamp: iso(60_000), message: { content: '<task-notification><task-id>b1x2</task-id><task-id>a1b2c3d4e5</task-id><status>completed</status></task-notification>' },
  });
  const two = JSON.stringify({
    type: 'user', timestamp: iso(60_000), message: { content: '<task-notification><task-id>b1x2</task-id><status>completed</status></task-notification>\n<task-notification><task-id>a1b2c3d4e5</task-id><status>killed</status></task-notification>' },
  });

  assert.equal(live([...shell, ...subagent, both]), 0);
  assert.equal(live([...shell, ...subagent, two]), 0);
  assert.deepEqual(notificationsOf('<task-notification><task-id>x</task-id><task-id>y</task-id><status>failed</status></task-notification>').map((n) => [n.id, n.status]), [['x', 'failed'], ['y', 'failed']]);
  const event = (at) => JSON.stringify({ type: 'user', timestamp: at, message: { content: '<task-notification><task-id>m9z8</task-id><event>build done</event></task-notification>' } });

  assert.equal(live([...monitor, event(iso(5 * 60_000))]), 1, 'spoke five minutes ago: still going');
  assert.equal(live([...monitor, event(iso(MONITOR_QUIET_MS + 60_000))]), 0, 'spoke and went quiet: a monitor that ends by itself rarely says so');
  assert.equal(live([...monitor]), 1, 'has not spoken yet, inside its timeout: still waiting');
});

test('a claude stopped with background work going is working, for its background alone; asking, finished or resting stays so', () => {
  const dirOf = { id: 'p-lte-pr-20055_review-1', born: '2026-12-08T00:00:00.000Z', title: 'review', cli: 'claude' };
  const stopped = {
    alive: true, resting: false, wroteAgo: 600, mainAgo: 600, event: 'Stop', notification: '', at: iso(600_000), transcript: '/t.jsonl',
  };
  const fold = (fact) => foldConversation(new Map(), dirOf, fact, { podStartedMs: NOW - 3 * 3600_000, at: NOW, now: NOW }).record;

  assert.deepEqual([fold(stopped).state, fold(stopped).background], ['idle', false]);
  assert.deepEqual([fold({ ...stopped, backgroundLive: 2 }).state, fold({ ...stopped, backgroundLive: 2 }).background], ['working', true]);
  assert.equal(fold({ ...stopped, backgroundLive: 2, event: 'Notification', notification: 'permission_prompt' }).state, 'input', 'a question is still a question');
  assert.equal(fold({ ...stopped, backgroundLive: 2, resting: true }).state, 'idle', 'resting: its pane is put away, whatever it left running');
  assert.equal(fold({
    ...stopped, backgroundLive: 2, alive: false, event: 'SessionEnd',
  }).state, 'finished');
});

// ── 4. A started review is never "Start the review" ──

const reviewWs = [{ name: 'lte-pr-20055', repo: REPO }];
const agentStage = (extra = {}) => ({
  'lte-pr-20055': {
    kind: 'review', stage: 'agent', agent: 'idle', reviewed: false, pr: 20055, title: 'Sort workload detail pods', ...extra,
  },
});
const tasks = (args) => workspaceItems({ workspaces: reviewWs, ...args });

test('a review with a conversation started in it, or a finding, is In progress while it runs and Stalled once it stops part way', () => {
  assert.deepEqual(tasks({ statuses: agentStage() }).map((i) => i.task), ['review-unstarted'], 'nothing started: Start the review');
  const running = tasks({ statuses: agentStage({ agent: 'working', label: '3 findings so far' }), conversations: [{ id: 'p-lte-pr-20055_review-1', workspace: 'lte-pr-20055', state: 'working', background: true }] });

  assert.deepEqual(running.map((i) => [i.task, i.conversation]), [['review-running', 'p-lte-pr-20055_review-1']]);
  const face = nextUpRowActions(running[0], now).primary;

  assert.deepEqual([face.label, face.rule, face.starts, workspaceLinkOf(running[0])], ['Open it', 'workspace', undefined, { open: 'conversation', focus: 'p-lte-pr-20055_review-1' }]);
  assert.equal(nextUpTone(running[0]).tone, 'working', 'In progress');
  // Stopped part way: a conversation in it, nothing running.
  const stalled = tasks({ statuses: agentStage({ label: '3 findings so far' }), conversations: [{ id: 'p-lte-pr-20055_review-1', workspace: 'lte-pr-20055', state: 'idle' }] });

  assert.deepEqual(stalled.map((i) => [i.task, i.why, i.data.findings]), [['stalled', 'The agent stopped here and nothing is running. 3 findings so far.', 3]]);
  assert.deepEqual([nextUpRowActions(stalled[0], now).primary.rule, workspaceLinkOf(stalled[0])], ['workspace', { open: 'conversation', focus: 'stopped' }], 'it opens the workspace');
  // A finding written with no conversation heard yet is begun too; one with neither says so plainly.
  assert.deepEqual(tasks({ statuses: agentStage({ label: '1 finding so far' }) }).map((i) => [i.task, i.why]), [['stalled', 'The agent stopped here and nothing is running. 1 finding so far.']]);
  assert.deepEqual(tasks({ statuses: agentStage(), conversations: [{ id: 'c', workspace: 'lte-pr-20055', state: 'finished' }] }).map((i) => [i.task, i.why]), [['stalled', 'The agent stopped here and nothing is running.']]);
  // Never a start on one the person reviewed themselves; still In progress while it runs.
  assert.deepEqual(tasks({ statuses: agentStage(), conversations: [{ id: 'c', workspace: 'lte-pr-20055', state: 'idle' }], reviewed: new Set([`${ REPO }#20055`]) }), []);
  assert.deepEqual(tasks({ statuses: agentStage({ agent: 'working' }), conversations: [{ id: 'c', workspace: 'lte-pr-20055', state: 'working' }], reviewed: new Set([`${ REPO }#20055`]) }).map((i) => i.task), ['review-running'], 'reviewed, and its agent at it: In progress');
});

test('a re-review whose agent is at it is In progress too, never "See the new commits"', () => {
  const response = (agent, state) => tasks({ statuses: agentStage({ stage: 'response', agent }), conversations: [{ id: 'p-lte-pr-20055_review-2', workspace: 'lte-pr-20055', state }] });

  assert.deepEqual(response('working', 'working').map((i) => [i.task, i.conversation, nextUpRowActions(i, now).primary.label]), [['review-running', 'p-lte-pr-20055_review-2', 'Open it']]);
  assert.deepEqual(response('idle', 'idle').map((i) => i.task), ['review-response'], 'nothing running: the re-review is the person\'s to start');
});

test('a review stopped part way is the person\'s turn whatever its status\'s tone, by the board\'s own rankOf, and stays in Needs you', () => {
  const source = read('workspace-status.ts');
  const at = source.indexOf('export function attentionTone(');
  // eslint-disable-next-line no-new-func
  const attentionTone = new Function(`${ stripTypeScriptTypes(source.slice(at, source.indexOf('\n}\n', at) + 3)).replace('export function', 'function') }\nreturn attentionTone;`)();
  // The real case (review round 1, 2): the status still says it runs; its conversation does not.
  const status = {
    kind: 'review', stage: 'agent', tone: 'working', agent: 'idle', label: '3 findings so far', reviewed: false, pr: 20055,
  };
  const statuses = { 'lte-pr-20055': status };
  const rankOf = method('rankOf(item)', { workbenchRank, attentionRank });
  const self = { data: { statuses }, infoOf: (item) => ({ tone: nextUpTone(item, { workspace: { tone: attentionTone(statuses[item.workspace]) } }) }) };
  const sectionOf = (item) => WORKBENCH_SECTIONS.find((s) => s.rank === rankOf.call(self, item)).id;
  const stalled = tasks({ statuses, conversations: [{ id: 'c', workspace: 'lte-pr-20055', state: 'idle' }] })[0];
  const running = tasks({ statuses: { 'lte-pr-20055': { ...status, agent: 'working' } }, conversations: [{ id: 'c', workspace: 'lte-pr-20055', state: 'working' }] })[0];

  assert.equal(stalled.task, 'stalled');
  assert.equal(sectionOf(stalled), 'mine', 'Your turn, though the status\'s tone says working');
  statuses['lte-pr-20055'] = { ...status, agent: 'working' };
  assert.equal(sectionOf(running), 'moving', 'while it runs: In progress');
  statuses['lte-pr-20055'] = { ...status, tone: 'background' };
  assert.equal(sectionOf(stalled), 'moving', 'what its agent left running in the background is at it: In progress, not stopped');
  statuses['lte-pr-20055'] = { ...status, agent: 'input' };
  assert.equal(sectionOf(stalled), 'asking', 'an agent asking in it is still the louder fact');
  statuses['lte-pr-20055'] = status;
  const { self: lender } = board([stalled]);

  lender.rankOf = (item) => rankOf.call(self, item);
  const message = {
    key: 'rr', fp: 'rr', kind: 'review-requested', level: 'needs', title: 'Review', subject: { ref: `${ REPO }#20055` }, updatedAt: iso(60_000),
  };

  assert.deepEqual(feedOf([message], {}, NOW, { sectionOf: (ref) => assistantCard.call(lender, ref)?.section || '' }).sections.map((s) => s.id), ['now'], 'its message stays in Needs you');
});

test('what a press is making, made or could not do is one record for every board in the tab, so a second board refuses a second make', async() => {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const block = widget.slice(widget.indexOf('const presses = reactive({'), widget.indexOf('\n});\n', widget.indexOf('const pressShared')) + 5);
  // eslint-disable-next-line no-new-func
  const pressShared = new Function('reactive', `${ block }\nreturn pressShared;`)(reactive);
  const makes = [];
  let finish;
  const openWorkspaceRow = method('async openWorkspaceRow(item, m)', {
    statusesChanged:     () => makes.push('statuses'),
    pressNow:            () => ({}),
    // The first make waits until the test lets it finish; one made beside it (it never should be) ends at once.
    makeNextUpWorkspace: (item) => {
      makes.push(item.key);

      return makes.length > 1 ? Promise.resolve({ ok: true, workspace: 'lte-pr-37' }) : new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  const boardOf = () => {
    const self = { notice: () => {}, openCardWorkspace: () => {} };

    for (const name of ['started', 'made', 'making', 'errors', 'notes', 'busy']) {
      Object.defineProperty(self, name, pressShared(name));
    }

    return self;
  };
  const hidden = boardOf();
  const drawn = boardOf();
  const item = { key: `${ REPO }#37` };
  const first = openWorkspaceRow.call(hidden, item, { makes: true });

  await openWorkspaceRow.call(drawn, item, { makes: true });
  assert.deepEqual([makes, item.key in drawn.making], [[item.key], true], 'My Work\'s board sees the dock\'s make, and makes none of its own');
  finish({ ok: true, workspace: 'lte-pr-37', message: 'Workspace lte-pr-37 is being made, with no agent started.' });
  await first;
  assert.deepEqual([drawn.made[item.key], drawn.notes[item.key], makes.at(-1)], ['lte-pr-37', 'Workspace lte-pr-37 is being made, with no agent started.', 'statuses'], 'made, said, and its status read at once');
});

test('on a workspace\'s own page, its card opens it there, never over itself in the modal', async() => {
  const openWorkspace = method('async openWorkspace(item, name, link, back = \'\')', { WORKSPACE_ROUTE: 'dev-workspace', workspaceEmbeds: async() => true, workspaceRoute: (name) => ({ name }) });
  const pushed = [];
  const self = (route) => ({
    $route: route, $router: { push: (to) => pushed.push(to.name) }, keepScroll: () => {}, cardTitle: () => '', modal: null,
  });
  const here = self({ name: 'dev-workspace', params: { workspace: 'lte-pr-20012' } });
  const elsewhere = self({ name: 'dev-workspace', params: { workspace: 'lte-pr-1' } });

  await openWorkspace.call(here, { key: 'k' }, 'lte-pr-20012', null);
  await openWorkspace.call(elsewhere, { key: 'k' }, 'lte-pr-20012', null);
  assert.deepEqual([pushed, here.modal, elsewhere.modal?.name], [['lte-pr-20012'], null, 'lte-pr-20012']);
});

test('findings so far are the board\'s count where it has one, else the status\'s', () => {
  assert.equal(reviewFindingsSoFar({ label: '3 findings so far' }), 3);
  assert.equal(reviewFindingsSoFar({ label: '3 findings so far' }, { findingsPending: 4, findingsGood: 1 }), 5);
  assert.equal(reviewFindingsSoFar({ label: 'read the agent\'s findings' }), 0);
  assert.equal(reviewFindingsSoFar({}), 0);
});

test('the review request gives way to its started review: one card, In progress, "Open it"', () => {
  const statuses = agentStage({ agent: 'working', label: '3 findings so far' });
  const conversations = [{ id: 'p-lte-pr-20055_review-1', workspace: 'lte-pr-20055', state: 'working', background: true }];
  const fromWorkspace = workspaceItems({ statuses, workspaces: reviewWs, conversations });
  const request = [{
    repo: REPO, number: 20055, title: 'Sort workload detail pods', url: `https://github.com/${ REPO }/pull/20055`, reviewRequested: true, fresh: true, author: 'someone',
  }];
  const asked = reviewingItems(request, [], { context: { [`${ REPO }#20055`]: { mine: null } }, workspaceOf: () => 'lte-pr-20055' });

  assert.deepEqual(asked.map((i) => i.task), ['review-asked'], 'on its own it asks for a start');
  assert.deepEqual([...startedReviews(fromWorkspace)], [`${ REPO }#20055`]);
  assert.deepEqual(reviewingItems(request, [], { workspaceOf: () => 'lte-pr-20055', started: startedReviews(fromWorkspace) }), []);
  const listed = nextUp([...fromWorkspace, ...reviewingItems(request, [], { workspaceOf: () => 'lte-pr-20055', started: startedReviews(fromWorkspace) })], {});
  const rows = listed.items.filter((i) => i.subject === `${ REPO }#20055`);

  assert.deepEqual(rows.map((i) => [i.task, nextUpRowActions(i, now).primary.label]), [['review-running', 'Open it']]);
  // Stopped part way, the request gives way to the Stalled card just the same.
  const stalled = workspaceItems({ statuses: agentStage({ label: '3 findings so far' }), workspaces: reviewWs, conversations: [{ id: 'c', workspace: 'lte-pr-20055', state: 'idle' }] });

  assert.deepEqual(reviewingItems(request, [], { workspaceOf: () => 'lte-pr-20055', started: startedReviews(stalled) }), []);
  assert.equal(TASKS['review-running'].primary.starts, undefined, 'it starts nothing');
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /reviewingItems\(this\.work\.reviewing, this\.work\.assignedPrs, \{\n\s+context, workspaceOf: workspaceOfReview, started: startedReviews\(workspaceCards\), statusesRead: this\.statusesRead,\n\s+\}\)/);
});

test('until the workspaces\' statuses are read, a review request with a workspace is a placeholder that starts nothing', () => {
  const request = [{
    repo: REPO, number: 20012, title: 'Update AGENTS.md', url: `${ REPO }/pull/20012`, reviewRequested: true, fresh: true, author: 'someone',
  }];
  const context = { [`${ REPO }#20012`]: { mine: null } };
  const asked = (opts) => reviewingItems(request, [], { context, ...opts })[0];
  const face = (item) => nextUpRowActions(item, now).primary;

  assert.deepEqual([asked({ workspaceOf: () => 'lte-pr-20012', statusesRead: false }).data.checking, face(asked({ workspaceOf: () => 'lte-pr-20012', statusesRead: false })).disabled], [true, true]);
  assert.equal(face(asked({ workspaceOf: () => 'lte-pr-20012', statusesRead: false })).label, '', 'no "Start the review" while a review may have begun there');
  assert.equal(face(asked({ workspaceOf: () => 'lte-pr-20012', statusesRead: true })).label, 'Start the review', 'read, and nothing begun: the start');
  assert.equal(face(asked({ workspaceOf: () => '', statusesRead: false })).label, 'Start the review', 'no workspace: nothing can have begun');
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /statusesRead\(\) \{\n\s+return home\.workspacesLoaded && this\.data\.statusesFor === home\.workspaces\.map\(\(w\) => w\.name\)\.sort\(\)\.join\('\\n'\);/);
});

// ── 5. Needs you holds only Your turn ──

test('a Needs-you message leaves Needs you while its card is someone else\'s, at work or snoozed, and comes back on the person\'s turn', () => {
  const message = (n, extra = {}) => ({
    key: `${ REPO }#${ n }`, fp: `rr|${ n }`, kind: 'review-requested', level: 'needs', title: 'Review requested', url: `https://github.com/${ REPO }/pull/${ n }`, subject: { ref: `${ REPO }#${ n }` }, updatedAt: iso(60_000), ...extra,
  });
  const messages = [message(1), message(2), message(3), message(4), message(5), message(6), message(7), message(8, { kind: 'agent-asking', level: 'asking', conversation: 'c8', live: true })];
  const sections = {
    [`${ REPO }#1`]: 'mine', [`${ REPO }#2`]: 'asking', [`${ REPO }#3`]: 'done', [`${ REPO }#4`]: 'theirs', [`${ REPO }#5`]: 'moving', [`${ REPO }#6`]: 'snoozed', [`${ REPO }#8`]: 'moving',
  };
  const feed = (of) => feedOf(messages, {}, NOW, { sectionOf: (ref) => of[ref] || '' });
  const byId = (f) => Object.fromEntries(f.sections.map((s) => [s.id, s.items.map((m) => Number(m.key.split('#')[1]))]));

  assert.deepEqual(HELD_SECTIONS, ['theirs', 'moving', 'snoozed']);
  assert.deepEqual(byId(feed(sections)), { now: [1, 2, 3, 7, 8], today: [4, 5, 6] }, 'kept: Your turn, Agents asking, Ready, a message with no card, an agent asking');
  assert.equal(feed(sections).badge.count, 5, 'the badge counts what Needs you holds');
  // The card back on the person's turn: the message is back in Needs you.
  assert.deepEqual(byId(feed({ ...sections, [`${ REPO }#5`]: 'mine', [`${ REPO }#6`]: 'mine' })), { now: [1, 2, 3, 5, 6, 7, 8], today: [4] });
  assert.deepEqual(byId(feedOf(messages, {}, NOW)), { now: [1, 2, 3, 4, 5, 6, 7, 8] }, 'with no board, as before');
});

test('a failure stays in Needs you whatever its card is doing, and a run stays folded under its message when that is held', () => {
  const ref = `${ REPO }#5`;
  const base = {
    subject: { ref }, updatedAt: iso(60_000), url: `https://github.com/${ REPO }/pull/5`,
  };
  const asked = {
    ...base, key: 'rr5', fp: 'rr', kind: 'review-requested', level: 'needs', title: 'Review requested',
  };
  const run = (state, level) => ({
    ...base, key: `run-${ state }`, fp: state, kind: 'automation-run', level, state, title: 'Review', conversation: 'c', source: { name: 'review-when-ready' },
  });
  const view = (messages) => feedOf(messages, {}, NOW, { sectionOf: () => 'moving' });
  const failed = view([run('failed', 'needs')]);

  assert.deepEqual(failed.sections.map((s) => [s.id, s.items.map((m) => m.key)]), [['now', ['run-failed']]], 'failed: in Needs you though its card is In progress');
  const held = view([asked, run('running', 'fyi')]);

  assert.deepEqual(held.sections.map((s) => [s.id, s.items.map((m) => [m.key, m.held, (m.alongside || []).map((a) => a.key)])]), [['today', [['rr5', 'moving', ['run-running']]]]], 'one row, the run said on it');
});

test('the dock\'s cards are read for their faces only while the dock is open', () => {
  const source = read('assistant.ts');
  const block = source.slice(source.indexOf('const ASSISTANT_REFS_MAX'), source.indexOf('/** Marks kept here at once'));
  const drawerLive = { open: false };
  const feed = {
    messages: [
      { subject: { ref: `${ REPO }#1` } }, { subject: { ref: `${ REPO }#2` }, resolvedAt: iso(0) }, { kind: 'suggestion', picks: [{ ref: 'Rancher/UI#3' }] },
    ],
  };
  // eslint-disable-next-line no-new-func
  const assistantRefs = new Function('assistantFeed', 'drawerLive', `${ stripTypeScriptTypes(block).replace(/export function/g, 'function') }\nreturn assistantRefs;`)(feed, drawerLive);

  assert.deepEqual(assistantRefs(), [], 'closed: nothing is read for it');
  drawerLive.open = true;
  assert.deepEqual(assistantRefs(), [`${ REPO }#1`, 'rancher/ui#3'], 'open: its open messages\' and picks\' references');
});

test('the Assistant\'s view waits for the board\'s answer before it places a message about a card, and its badge counts what it shows', () => {
  const source = read('assistant.ts');
  const block = source.slice(source.indexOf('export function cardsWaiting'), source.indexOf('/** At most this many of the Assistant\'s references'));
  const live = { card: null, cardReady: null, cardsExpected: true };
  const feed = { messages: [], now: NOW };
  // eslint-disable-next-line no-new-func
  // Someone with an agent of their own (meRecordAgentOwn), for whom the badge counts (design review W4).
  const { assistantView, cardsWaiting } = new Function('assistantLive', 'assistantFeed', 'assistantMarks', 'feedOf', 'meRecordAgentOwn', 'meNow', `${ stripTypeScriptTypes(block).replace(/export function/g, 'function') }\nreturn { assistantView, cardsWaiting };`)(live, feed, () => ({}), feedOf, () => true, { record: {}, known: true });
  const asked = {
    key: 'rr1', fp: 'rr', kind: 'review-requested', level: 'needs', title: 'Review requested', subject: { ref: `${ REPO }#1` }, updatedAt: iso(60_000),
  };
  const asking = {
    key: 'ask', fp: 'q', kind: 'agent-asking', level: 'asking', title: 'Which branch?', conversation: 'c', live: true, updatedAt: iso(60_000),
  };

  feed.messages = [asked, asking];
  assert.equal(cardsWaiting(), true, 'a board is on its way');
  assert.deepEqual([assistantView().shown.map((m) => m.key), assistantView().waiting, assistantView().badge.count], [['ask'], 1, 1]);
  live.cardReady = () => false;
  live.cardsExpected = false;
  assert.equal(assistantView().waiting, 1, 'lent, not drawn yet: still waiting');
  live.cardReady = () => true;
  live.card = () => ({ section: 'moving' });
  assert.deepEqual([assistantView().waiting, assistantView().badge.count, assistantView().sections.map((s) => s.id)], [0, 1, ['now', 'today']], 'placed: the review request is In progress, held in Today');
});

test('the card says its section: the board\'s, and snoozed for one asleep, which lends Unsnooze and never a start', () => {
  const running = workspaceItems({ statuses: agentStage({ agent: 'working' }), workspaces: reviewWs, conversations: [{ id: 'c', workspace: 'lte-pr-20055', state: 'working' }] })[0];
  const { self, presses } = board([running, prCard('review-asked', 1), prCard('pr-ongoing', 2), prCard('merge', 3)], [prCard('review-asked', 4)]);
  const cardOf = (n) => assistantCard.call(self, `${ REPO }#${ n }`);

  assert.deepEqual([20055, 1, 2, 3, 4].map((n) => cardOf(n).section), ['moving', 'mine', 'theirs', 'done', 'snoozed']);
  assert.deepEqual([20055, 1, 2, 3].map((n) => cardOf(n).sectionTitle), ['In progress', 'Your turn', 'Waiting on others', 'Ready to wrap up']);
  const asleep = cardOf(4);

  assert.deepEqual([asleep.label, asleep.starts, asleep.does], ['Unsnooze', false, ''], 'the board offers only Unsnooze for it');
  assert.match(asleep.sectionTitle, /^Snoozed until \w+ /, 'until when');
  asleep.press();
  assert.deepEqual(presses, [[`${ REPO }#4`, 'unsnooze']]);
  assert.equal(asleepSay.call({ reasons: [{ id: 'r', name: 'After the release' }] }, { key: 'k' }), 'Snoozed', 'no mark: plain');
});

test('a lent face comes with its card\'s own words, its busy state, its note and its error', () => {
  const stalled = workspaceItems({ statuses: agentStage({ label: '3 findings so far' }), workspaces: reviewWs, conversations: [{ id: 'c', workspace: 'lte-pr-20055', state: 'idle' }] })[0];
  const { self } = board([stalled]);
  const key = stalled.key;

  Object.assign(self, { busy: key, notes: { [key]: 'Workspace lte-pr-20055 is being made, with no agent started.' }, errors: { [key]: 'No.' } });
  const card = assistantCard.call(self, `${ REPO }#20055`);

  assert.deepEqual([card.line, card.busy, card.note, card.error], ['The agent stopped here and nothing is running. 3 findings so far.', true, 'Workspace lte-pr-20055 is being made, with no agent started.', 'No.']);
});

test('a face whose count is not read yet lends the board\'s placeholder, with the card\'s line and Open workspace, and no other button', () => {
  const at = (context) => workspaceItems({ statuses: agentStage({ stage: 'findings' }), workspaces: reviewWs, context })[0];
  const counting = at({});
  const { self } = board([counting]);
  const card = assistantCard.call(self, `${ REPO }#20055`);

  assert.equal(counting.data.counting, true, 'the board itself is still counting');
  assert.deepEqual([card.label, card.counting, card.starts, card.section], ['', true, false, 'mine']);
  assert.ok(card.openWorkspace, 'Open workspace comes with it');
  const counted = assistantCard.call(board([at({ [`${ REPO }#20055`]: { findingsPending: 4 } })]).self, `${ REPO }#20055`);

  assert.deepEqual([counted.label, counted.counting], ['Review 4 findings', false], 'read: its face');
});

// ── Cost (review round 1, 6 and 18) ──

test('PR context reads are at most eight in any minute, every pass together, and what did not fit is read once the minute has room', async() => {
  const source = read('home/next-up-data.ts');
  const piece = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)) + to.length);
  const code = [
    'let lastRows = [];',
    piece('const CONTEXT_FIELDS', '\n};\n'),
    piece('export const CONTEXT_MAX', 'let contextLater: ReturnType<typeof setTimeout> | null = null;\n'),
    piece('export async function readContext(', '\n}\n'),
  ].join('\n').replace(/export /g, '');
  const reads = [];
  const timers = [];
  // The clock a deferred read starts with (its `now` is Date.now()).
  let clock = NOW;
  const deps = {
    nextUpData:     { context: {} },
    devApi:         async(url) => reads.push(url) && {},
    findingsCounts: () => ({}),
    setTimeout:     (fn, ms) => timers.push({ fn, ms }),
    Date:           { now: () => clock, parse: (s) => Date.parse(s) },
  };
  // eslint-disable-next-line no-new-func
  const readContext = new Function(...Object.keys(deps), `${ stripTypeScriptTypes(code) }\nreturn readContext;`)(...Object.values(deps));
  const rows = (from, n) => Array.from({ length: n }, (_, i) => ({
    subject: `r#${ from + i }`, repo: 'r', number: from + i, need: ['findings'],
  }));

  await readContext(rows(1, 5), NOW);
  await readContext(rows(10, 6), NOW + 1000);
  assert.equal(reads.length, 8, 'two passes, eight reads between them');
  assert.equal(timers.length, 1, 'the rest waits for room');
  assert.equal(timers[0].ms, 59_000, 'when the minute\'s first read leaves it');
  await readContext(rows(10, 6), NOW + 2000);
  assert.equal(reads.length, 8, 'a third pass in the same minute reads nothing');
  clock = NOW + 1000 + timers[0].ms;
  timers[0].fn();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reads.slice(8).map((u) => u.match(/r\/(\d+)/)[1]), ['13', '14', '15'], 'once the minute has room, the rest, with no pass asking');
  await readContext(rows(1, 1), NOW + 62_000, { force: true });
  assert.equal(reads.length, 12, 'a press\'s own read again goes whatever the minute has sent');
});

test('a read of the conversations document gives up after ten seconds, so no read waits on it for good', async() => {
  const source = read('conversations.ts');
  const at = source.indexOf('function readConversations(');
  const asked = [];
  const deps = {
    devFetch:            async(url, init) => asked.push([url, init?.timeoutMs]) && {},
    DEV_API:             '/dev-api',
    conversationsHeard:  {},
    conversationsReading: null,
  };
  // eslint-disable-next-line no-new-func
  const readConversations = new Function(...Object.keys(deps).filter((k) => k !== 'conversationsReading'), `let conversationsReading = null;\n${ stripTypeScriptTypes(source.slice(at, source.indexOf('\n}\n', at) + 3)) }\nreturn readConversations;`)(deps.devFetch, deps.DEV_API, deps.conversationsHeard);

  await readConversations();
  assert.deepEqual(asked, [['/dev-api/conversations', 10_000]]);
});

// ── 3, end to end: agents-api reads the background off the transcript ──

const PORT = 23000 + (process.pid % 1000);
const TOKEN = 'c'.repeat(64);
const ID = 'p-ws_review-1';
// Stopped on an idle prompt with a shell going; and one whose shell was started before this pod.
const ID_NOTIFIED = 'p-ws_review-2';
const ID_BEFORE = 'p-ws_review-3';
let tmp;
let child;
let transcript;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ask = async(url) => (await fetch(`http://127.0.0.1:${ PORT }${ url }`, { headers: { 'x-state-token': TOKEN } })).json();
const writeFile = (file, text, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
};

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-cards-'));
  const seed = path.join(tmp, 'seed');
  const root = path.join(tmp, 'workspace');
  const nowS = Math.floor(Date.now() / 1000);
  const launched = new Date(Date.now() - 20 * 60_000).toISOString();

  transcript = path.join(root, '.home/.claude/projects/-workspaces-ws-dashboard/u1.jsonl');
  fs.mkdirSync(seed, { recursive: true });
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  for (const shared of ['agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'subagents.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, shared));
  }
  const states = path.join(tmp, 'states.txt');
  const stoppedAt = new Date(Date.now() - 600_000).toISOString();
  const projects = path.dirname(transcript);
  const row = (id, hook) => [id, 'yes', 600, JSON.stringify(hook), -1, 0, -1, 600].join('\t');
  const shellIn = (file, at) => writeFile(file, `${ [toolUse('toolu_1', 'Bash', { command: 'yarn test', run_in_background: true }, at), toolResult('toolu_1', 'Command running in background with ID: b1x2', at)].join('\n') }\n`);

  writeFile(path.join(seed, 'sessions.sh'), `#!/bin/sh\n[ "$1" = states-all ] && cat ${ states }\n[ "$1" = state ] && cat ${ states }\nexit 0\n`, 0o755);
  writeFile(states, `${ [
    row(ID, { event: 'Stop', at: stoppedAt, transcript }),
    row(ID_NOTIFIED, {
      event: 'Notification', notification: 'idle_prompt', at: stoppedAt, transcript: path.join(projects, 'u2.jsonl'),
    }),
    row(ID_BEFORE, { event: 'Stop', at: stoppedAt, transcript: path.join(projects, 'u3.jsonl') }),
  ].join('\n') }\n@@end\n`);
  for (const id of [ID, ID_NOTIFIED, ID_BEFORE]) {
    fs.mkdirSync(path.join(root, 'sessions', id), { recursive: true });
  }
  shellIn(transcript, launched);
  shellIn(path.join(projects, 'u2.jsonl'), launched);
  // This pod started an hour ago (proc below): a shell launched two hours ago went with the one before.
  shellIn(path.join(projects, 'u3.jsonl'), new Date(Date.now() - 2 * 3600_000).toISOString());
  writeFile(path.join(tmp, 'proc/1/stat'), `1 (boot sh) S ${ Array.from({ length: 18 }, () => '0').join(' ') } 0 0 0\n`);
  writeFile(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ nowS - 3600 }\n`);
  writeFile(path.join(tmp, 'token'), TOKEN, 0o600);
  execFileSync('chmod', ['-R', 'a+rX', root]);
  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      STATE_API_PORT:       String(PORT),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: root,
      STATE_API_PROC:       path.join(tmp, 'proc'),
      STATE_API_AGED_MS:    '300',
      STATE_API_WAIT_MS:    '4000',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try {
      await ask('/healthz');
      break;
    } catch {
      await sleep(100);
    }
  }
});

after(() => {
  child?.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('agents-api: a conversation stopped with a background shell going is working, and idle once the shell reports', async() => {
  const stateOf = async(id = ID) => (await ask('/conversations')).conversations?.find((c) => c.id === id);
  const first = await stateOf();

  assert.deepEqual([first?.state, first?.background], ['working', true]);
  assert.deepEqual([(await stateOf(ID_NOTIFIED))?.state, (await stateOf(ID_NOTIFIED))?.background], ['working', true], 'stopped on an idle prompt: its shell still counts');
  assert.deepEqual([(await stateOf(ID_BEFORE))?.state, (await stateOf(ID_BEFORE))?.background], ['idle', false], 'a shell from before this pod went with it');
  fs.appendFileSync(transcript, `${ notice('b1x2', 'completed', new Date().toISOString()) }\n`);
  let after = first;

  for (let i = 0; i < 30 && after?.state === 'working'; i++) {
    await sleep(300);
    after = await stateOf();
  }
  assert.deepEqual([after?.state, after?.background], ['idle', false]);
});
