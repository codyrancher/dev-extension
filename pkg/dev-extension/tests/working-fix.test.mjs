// A fix whose agent is working keeps a card on My Work (working-fix-brief spec v1): while its agent works with no pull
// request, a fix workspace is its issue's card, In progress, "Open it" at the conversation at work, with its issue's
// labels, milestone and board column, so a view keeps it as it keeps the issue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TASKS, nextUp, nextUpRowActions, workspaceItems, otherItems, workspaceLinkOf, prepLineOf, groupOf,
} from '../next-up.mjs';
import { nextUpTone } from '../next-up-tone.mjs';
import { workbenchRank, WORKBENCH_SECTIONS } from '../workbench-order.mjs';
import { attentionRank } from '../stage-derive.mjs';
import { feedOf } from '../assistant-feed.mjs';
import { nextUpKindOf, nextUpRepoOf } from '../next-up-filter.mjs';
import { nextUpRefs, nextUpMilestone } from '../next-up-refs.mjs';
import { nextUpBoardStatus } from '../next-up-labels.mjs';
import { parseView, viewFacts, viewKeeps } from '../workbench-views.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const now = new Date('2026-12-10T12:00:00Z');
const REPO = 'rancher/dashboard';
const WS = 'lte-issue-18338';

/** A method of NextUpWidget, run against a `this` of the test's own (the assistant-cards tests' way). */
function method(signature, globals = {}) {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const start = widget.indexOf(`    ${ signature } {\n`);

  assert.ok(start > 0, `NextUpWidget has ${ signature }`);
  const body = widget.slice(start + signature.length + 7, widget.indexOf('\n    },\n', start));
  const params = /\(([^)]*)\)/.exec(signature)[1].split(',').map((p) => p.trim()).filter(Boolean);
  // eslint-disable-next-line no-new-func
  const fn = new Function(...Object.keys(globals), ...params, body);

  return function(...args) {
    return fn.call(this, ...Object.values(globals), ...args);
  };
}

const issue = {
  repo: REPO, number: 18338, title: 'Harvester VM list loses its filter', url: `https://github.com/${ REPO }/issues/18338`, labels: ['area/harvester', 'kind/bug'],
  milestone: 'v2.14.0', projectStatus: { name: 'In Progress', color: 'YELLOW' },
};
const workspaces = [{ name: WS, repo: REPO, title: issue.title }];
const fixStatus = (extra = {}) => ({
  [WS]: {
    kind: 'fix', stage: 'assess', agent: 'working', pr: 0, title: issue.title, label: 'Reading the issue', ...extra,
  },
});
const working = [{ id: `${ WS }_fix-1`, workspace: WS, state: 'working' }];
const items = (args = {}) => workspaceItems({
  workspaces, statuses: fixStatus(), conversations: working, agentStarted: (name) => name === WS, issueOf: (w) => (w.name === WS ? issue : null), ...args,
});

test('a fix whose agent is working with no pull request is its issue\'s card: In progress, Open it at the conversation at work', () => {
  const cards = items();

  assert.deepEqual(cards.map((i) => [i.task, i.conversation, i.subject]), [['fix-running', `${ WS }_fix-1`, `ws:${ WS }`]]);
  const face = nextUpRowActions(cards[0], now).primary;

  assert.deepEqual([face.label, face.rule, face.starts], ['Open it', 'workspace', undefined], 'it opens, never starts');
  assert.equal(TASKS['fix-running'].primary.starts, undefined);
  assert.deepEqual(workspaceLinkOf(cards[0]), { open: 'conversation', focus: `${ WS }_fix-1` });
  assert.equal(nextUpTone(cards[0]).tone, 'working', 'its own tone with its workspace not read yet');
  assert.equal(nextUpTone(cards[0], { workspace: { tone: 'working' } }).tone, 'working');
  assert.equal(groupOf(cards[0]).id, 'issues');
  // Its line is what its status says: the stage, then the label.
  assert.equal(prepLineOf(cards[0])?.text, 'Assess · Reading the issue');
  assert.equal(prepLineOf(items({ statuses: fixStatus({ stage: 'code', label: '' }) })[0])?.text, 'Code');
  // Its status's agent alone says it works (no conversation in it working yet): the card too, with no conversation to name.
  const byStatus = items({ conversations: [{ id: 'c0', workspace: WS, state: 'idle' }] });

  assert.deepEqual(byStatus.map((i) => [i.task, workspaceLinkOf(i)]), [['fix-running', { open: 'conversation', focus: 'stopped' }]]);
  // A conversation working while the status still says idle: the conversation is the fact of now.
  assert.deepEqual(items({ statuses: fixStatus({ agent: 'idle' }) }).map((i) => i.task), ['fix-running']);
});

test('once its agent stops, the card is what it was before: Stalled at assess, no PR at code', () => {
  const stopped = [{ id: `${ WS }_fix-1`, workspace: WS, state: 'idle' }];

  assert.deepEqual(items({ statuses: fixStatus({ agent: 'idle' }), conversations: stopped }).map((i) => i.task), ['stalled']);
  assert.deepEqual(items({ statuses: fixStatus({ agent: 'idle', stage: 'code' }), conversations: stopped }).map((i) => i.task), ['no-pr']);
  assert.deepEqual(items({ statuses: fixStatus({ agent: 'finished', stage: 'code' }), conversations: [] }).map((i) => i.task), ['no-pr']);
});

test('an agent asking is the one card: never a running card beside it', () => {
  assert.deepEqual(items({ conversations: [{ id: 'q', workspace: WS, state: 'input' }], statuses: fixStatus({ agent: 'input' }) }), []);
  assert.deepEqual(items({ conversations: [...working, { id: 'q', workspace: WS, state: 'input' }] }), [], 'one working, another asking');
  assert.deepEqual(items({ conversations: [{ id: 'q', workspace: WS, state: 'idle', question: { tool: 'AskUserQuestion' } }], statuses: fixStatus({ agent: 'working' }) }), [], 'a question waiting');
  assert.deepEqual(items({ statuses: fixStatus({ agent: 'input' }) }), [], 'the status says it asks');
});

test('a fix that already has a card keeps it, and one with no agent started or done elsewhere gets none', () => {
  // A pull request: its own card, never this one.
  assert.deepEqual(items({ statuses: fixStatus({ pr: 20100, stage: 'draft' }) }).map((i) => i.task), ['draft-to-read']);
  assert.deepEqual(items({ statuses: fixStatus({ pr: 20100, stage: 'review' }) }), [], 'in review: the pull request\'s own card is the one');
  assert.deepEqual(items({ statuses: fixStatus({ pr: 20100, stage: 'feedback' }) }).map((i) => i.task), ['fix-feedback']);
  // Drafted replies are the workspace's card while it works.
  assert.deepEqual(items({ context: { [`ws:${ WS }`]: { drafts: [{ id: 1 }] } } }).map((i) => i.task), ['reply-drafts']);
  // No agent known to have started: the issue keeps its own card (otherItems), so none here.
  assert.deepEqual(items({ agentStarted: () => false }), []);
  // Its issue closed, or its code done elsewhere: nothing is left in it.
  assert.deepEqual(items({ statuses: fixStatus({ issueState: 'closed' }) }), []);
  assert.deepEqual(items({ issueDone: () => true }), []);
});

test('one card for one issue: the issue\'s own gives way, and the running card is in the New work tab', () => {
  const all = [
    ...items(),
    ...otherItems({ issues: [issue], hasWorkspace: () => true, workspaceOf: () => WS }),
  ];
  const shown = nextUp(all, { now: now.getTime() }).items;

  assert.deepEqual(shown.map((i) => i.task), ['fix-running']);
  assert.equal(nextUpKindOf(shown[0], { statuses: fixStatus() }), 'new', 'a fix with no pull request is New work');
});

test('its facts are its issue\'s, so a label: view keeps it as it keeps the issue', () => {
  const card = items()[0];

  assert.deepEqual(card.data.issue.labels, issue.labels);
  // The widget's own viewFactsFor, with no queue row to fall back on: the card carries its issue.
  const viewFactsFor = method('viewFactsFor(item)', {
    nextUpRefs, nextUpBoardStatus, viewFacts, nextUpRepoOf, nextUpMilestone,
  });
  const self = {
    viewFactsCache: new Map(), refsContext: { statuses: fixStatus(), workspaceRows: {}, prRows: {}, issueRows: {} }, cardTitle: (item) => item.title, filterContext: {}, work: { login: 'me' },
  };
  const facts = viewFactsFor.call(self, card);

  assert.deepEqual([facts.labels, facts.milestone, facts.boards.map((b) => b.name)], [['area/harvester', 'kind/bug'], 'v2.14.0', ['in progress']]);
  assert.equal(viewKeeps(parseView('label:area/harvester'), facts), true);
  assert.equal(viewKeeps(parseView('label:area/fleet'), facts), false);
  // Its label pills are the issue's, as an issue card's are.
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /labels: {4}item\.origin === 'issue' \|\| item\.task === 'fix-running' \? issueLabels\(item\.data\?\.issue\) : \[\]/);
  // With no queue row for its issue (not assigned to the person), the card stands without one.
  assert.deepEqual(items({ issueOf: () => null })[0].data.issue, undefined);
});

test('In progress on the board whatever its status says before it catches up, and the Assistant\'s Needs you leaves it out', () => {
  const rankOf = method('rankOf(item)', { workbenchRank, attentionRank });
  // The status lags: its agent not yet "working", its stage drawn as the person's (muted at assess).
  const statuses = fixStatus({ agent: 'idle', tone: 'muted' });
  const card = items({ statuses })[0];
  const self = { data: { statuses }, infoOf: (item) => ({ tone: nextUpTone(item, { workspace: { tone: 'muted' } }) }) };
  const section = WORKBENCH_SECTIONS.find((s) => s.rank === rankOf.call(self, card)).id;

  assert.equal(attentionRank(statuses[WS]), 2, 'the status alone would say Your turn');
  assert.equal(section, 'moving', 'In progress');
  const message = {
    key: 'f', fp: 'f', kind: 'issue-assigned', level: 'needs', title: 'Fix it', subject: { ref: `${ REPO }#18338` }, updatedAt: now.toISOString(),
  };
  const feed = feedOf([message], {}, now.getTime(), { sectionOf: () => section });

  assert.deepEqual(feed.sections.find((s) => s.id === 'now')?.items || [], [], 'not in Needs you');
  assert.equal(feed.shown[0].held, 'moving', 'held in In progress');
});
