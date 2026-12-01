// Next up's filter (next-up-filter.mjs): which of Review, Development and New work each card is in, fed cards as
// next-up.mjs builds them from dev-api's answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NEXT_UP_FILTERS, nextUpFilterId, closedIssueKey, issuesWithMyPr, nextUpKindOf, nextUpFilterCounts, filterNextUpGroups,
  nextUpRepoId, nextUpRepoOf, nextUpRepoChips, nextUpKeeps,
} from '../next-up-filter.mjs';
import {
  workspaceItems, mineItems, reviewingItems, otherItems, agentItems,
} from '../next-up.mjs';
import { devSettingsUse, devSettingsFrom } from '../dev-settings.mjs';

devSettingsUse(devSettingsFrom({ extensionRepo: 'octo-org/dev-extension-priv', skillsRepo: 'octo-org/skills-priv' }));

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const pr = (number, extra = {}) => ({
  repo: 'rancher/dashboard', number, title: `PR ${ number }`, url: `https://github.com/rancher/dashboard/pull/${ number }`, updatedAt: ago(30), createdAt: ago(600), pushedAt: ago(30), fresh: true, reviewers: [], body: 'x'.repeat(80), ...extra,
});
const issue = (number, extra = {}) => ({
  repo: 'rancher/dashboard', number, title: `Issue ${ number }`, url: `https://github.com/rancher/dashboard/issues/${ number }`, createdAt: ago(900), ...extra,
});

test('the chips are All, Review, Development and New work, and an unknown choice is All', () => {
  assert.deepEqual(NEXT_UP_FILTERS.map((f) => f.label), ['All', 'Review', 'Development', 'New work']);
  assert.equal(nextUpFilterId('review'), 'review');
  assert.equal(nextUpFilterId('nonsense'), 'all');
  assert.equal(nextUpFilterId(undefined), 'all');
});

test('the issue a PR closes is read from its link, which can name another repository', () => {
  assert.equal(closedIssueKey(pr(1, { issue: { number: 42, url: 'https://github.com/Rancher/Dashboard/issues/42' } })), 'rancher/dashboard#42');
  assert.equal(closedIssueKey(pr(1, { repo: 'harvester/harvester-ui-extension', issue: { number: 7, url: 'https://github.com/harvester/harvester/issues/7' } })), 'harvester/harvester#7');
  assert.equal(closedIssueKey(pr(1, { issue: { number: 9 } })), 'rancher/dashboard#9');
  assert.equal(closedIssueKey(pr(1)), '');
  assert.deepEqual([...issuesWithMyPr([pr(1, { issue: { number: 42 } }), pr(2)])], ['rancher/dashboard#42']);
});

test('a review requested from the person is Review, and so is a re-look at one they reviewed', () => {
  const items = reviewingItems([pr(10, { reviewRequested: true }), pr(11, { reviewRequested: false, reviewedAt: ago(120), myReviewState: 'COMMENTED', pushedAt: ago(5) })], []);

  assert.deepEqual(items.map((i) => [i.number, i.task, nextUpKindOf(i)]), [[10, 'review-asked', 'review'], [11, 'review-response', 'review']]);
});

test('a PR assigned to the person and not asked of them as a review is Development', () => {
  const items = reviewingItems([], [{ ...pr(12, { reviewRequested: false }), assigned: true }]);

  assert.equal(items.length, 1);
  assert.equal(nextUpKindOf(items[0]), 'development');
});

test('every card about the person\'s own PR is Development', () => {
  const items = mineItems([pr(20, { reviewDecision: 'CHANGES_REQUESTED', reviewers: [] , commentedAt: ago(10), pushedAt: ago(60) }), pr(21, { checks: { failing: 2, pending: 0, total: 5 } })]);

  assert.ok(items.length >= 2);
  assert.ok(items.every((i) => nextUpKindOf(i) === 'development'), items.map((i) => i.task).join(', '));
});

test('an assigned issue is New work, and Development once a PR of the person\'s closes it', () => {
  const items = otherItems({ issues: [issue(30), issue(31, { projectStatus: { name: 'In Progress' } })] });
  const withPr = issuesWithMyPr([pr(40, { issue: { number: 31, url: 'https://github.com/rancher/dashboard/issues/31' } })]);

  assert.deepEqual(items.map((i) => [i.number, nextUpKindOf(i, { withPr })]), [[30, 'new'], [31, 'development']]);
});

test('a workspace\'s cards follow its status: review is Review, a fix with its PR is Development, a fix without one is New work', () => {
  const workspaces = [{ name: 'lte-pr-1', repo: 'rancher/dashboard' }, { name: 'lte-issue-2', repo: 'rancher/dashboard' }, { name: 'lte-issue-3', repo: 'rancher/dashboard' }];
  const statuses = {
    'lte-pr-1':    { kind: 'review', stage: 'response', pr: 1, title: 'A review' },
    'lte-issue-2': { kind: 'fix', stage: 'feedback', pr: 55, title: 'A fix with its PR' },
    'lte-issue-3': { kind: 'fix', stage: 'code', title: 'A fix with no PR yet', agent: 'idle' },
  };
  const items = workspaceItems({ statuses, workspaces });

  assert.deepEqual(items.map((i) => [i.workspace, nextUpKindOf(i, { statuses })]), [['lte-pr-1', 'review'], ['lte-issue-2', 'development'], ['lte-issue-3', 'new']]);
});

test('an agent waiting in a workspace goes where its workspace goes; the drawer\'s agents are under All only', () => {
  const statuses = { 'lte-issue-2': { kind: 'fix', pr: 55 } };
  const asking = { id: 'p-lte-issue-2_fix-1', workspace: 'lte-issue-2', state: 'input', kind: 'claude', attention: { kind: 'question' }, updatedAt: ago(2) };
  const item = { origin: 'workspace', workspace: 'lte-issue-2', cls: 'work', task: 'agent-question', subject: 'rancher/dashboard#55' };

  assert.equal(nextUpKindOf(item, { statuses }), 'development');
  assert.equal(nextUpKindOf({ ...item, origin: 'drawer', workspace: '' }, { statuses }), '');
  assert.equal(nextUpKindOf({ ...item, cls: 'other' }, { statuses }), '');
  // agentItems' cards carry the workspace the rule reads.
  const built = agentItems([asking], { statuses, workspaces: [{ name: 'lte-issue-2', repo: 'rancher/dashboard' }], workspacesLoaded: true });

  assert.ok(built.every((i) => i.workspace === 'lte-issue-2'));
});

test('the pool, Dependabot and Jira bugs are under All only', () => {
  for (const origin of ['pool', 'alert', 'bot', 'bug']) {
    assert.equal(nextUpKindOf({ origin, cls: 'work', task: 'pick-up' }), '');
  }
});

test('counts and the filtered groups, snoozed cards included; All leaves the groups as they are', () => {
  const statuses = { ws: { kind: 'review' } };
  const cards = [
    { key: 'a', origin: 'workspace', workspace: 'ws', cls: 'work', task: 'review-findings' },
    { key: 'b', origin: 'pr', cls: 'work', task: 'pr-red', data: { pr: {} } },
    { key: 'c', origin: 'issue', cls: 'work', task: 'issue-not-started', subject: 'issue:rancher/dashboard#3' },
    { key: 'd', origin: 'alert', cls: 'work', task: 'dependabot' },
  ];
  const groups = [{ id: 'one', items: cards.slice(0, 2), snoozed: [cards[2]] }, { id: 'two', items: [cards[3]], snoozed: [] }];

  assert.deepEqual(nextUpFilterCounts(cards, { statuses }), {
    all: 4, review: 1, development: 1, new: 1,
  });
  assert.equal(filterNextUpGroups(groups, 'all', { statuses }), groups);
  assert.deepEqual(filterNextUpGroups(groups, 'review', { statuses }).map((g) => [g.id, g.items.map((i) => i.key), g.snoozed.map((i) => i.key)]), [['one', ['a'], []], ['two', [], []]]);
  assert.deepEqual(filterNextUpGroups(groups, 'new', { statuses }).map((g) => [g.id, g.items.map((i) => i.key), g.snoozed.map((i) => i.key)]), [['one', [], ['c']], ['two', [], []]]);
});

// ── The repository row ──

const statuses = { 'lte-pr-1': { kind: 'review' }, 'lte-issue-9': { kind: 'fix', pr: 9 } };
const cards = [
  { key: 'r1', origin: 'workspace', workspace: 'lte-pr-1', repo: 'rancher/dashboard', cls: 'work', task: 'review-findings' },
  { key: 'r2', origin: 'pr', repo: 'harvester/harvester-ui-extension', cls: 'work', task: 'review-asked', data: { pr: { reviewRequested: true } } },
  { key: 'd1', origin: 'pr', repo: 'Rancher/Dashboard', cls: 'work', task: 'pr-red', data: { pr: {} } },
  { key: 'a1', origin: 'workspace', workspace: 'lte-issue-9', cls: 'work', task: 'agent-question' },
  { key: 'n1', origin: 'issue', repo: 'harvester/harvester', cls: 'work', task: 'issue-not-started', subject: 'issue:harvester/harvester#4' },
  { key: 'x1', origin: 'bug', cls: 'work', task: 'jira-bug' },
];
const ctx = { statuses, workspaceRepos: { 'lte-issue-9': 'harvester/harvester-ui-extension' } };

test('a repository choice is owner/name in lower case; anything else is All repos', () => {
  assert.equal(nextUpRepoId('Rancher/Dashboard'), 'rancher/dashboard');
  assert.equal(nextUpRepoId(''), '');
  assert.equal(nextUpRepoId('not a repo'), '');
  assert.equal(nextUpRepoId(undefined), '');
});

test('a card\'s repository is its own, else its workspace\'s, else rancher/dashboard for a workspace that names none; the drawer and Jira have none', () => {
  assert.deepEqual(cards.map((c) => nextUpRepoOf(c, ctx)), ['rancher/dashboard', 'harvester/harvester-ui-extension', 'rancher/dashboard', 'harvester/harvester-ui-extension', 'harvester/harvester', '']);
  assert.equal(nextUpRepoOf({ origin: 'workspace', workspace: 'lte-other' }, ctx), 'rancher/dashboard');
  assert.equal(nextUpRepoOf({ origin: 'drawer', workspace: '' }, ctx), '');
});

test('the repository chips: All repos first, then by count and name, short names unless two owners share one', () => {
  const chips = nextUpRepoChips(cards, ctx);

  assert.deepEqual(chips.map((c) => [c.label, c.count]), [['All repos', 6], ['dashboard', 2], ['harvester-ui-extension', 2], ['harvester', 1]]);
  assert.equal(chips[1].title, 'rancher/dashboard');
  const twins = nextUpRepoChips([{ origin: 'pr', repo: 'rancher/docs', cls: 'work', task: 'pr-red' }, { origin: 'pr', repo: 'harvester/docs', cls: 'work', task: 'pr-red' }]);

  assert.deepEqual(twins.slice(1).map((c) => c.label), ['harvester/docs', 'rancher/docs']);
});

test('the repository chips count within the chosen filter, and a chosen repository keeps its chip at 0', () => {
  assert.deepEqual(nextUpRepoChips(cards, ctx, { filter: 'review' }).map((c) => [c.label, c.count]), [['All repos', 2], ['dashboard', 1], ['harvester-ui-extension', 1]]);
  assert.deepEqual(nextUpRepoChips(cards, ctx, { filter: 'new', repo: 'rancher/dashboard' }).map((c) => [c.label, c.count]), [['All repos', 1], ['harvester', 1], ['dashboard', 0]]);
});

test('the filter\'s counts are within the chosen repository', () => {
  assert.deepEqual(nextUpFilterCounts(cards, ctx), { all: 6, review: 2, development: 2, new: 1 });
  assert.deepEqual(nextUpFilterCounts(cards, ctx, 'harvester/harvester-ui-extension'), { all: 2, review: 1, development: 1, new: 0 });
});

test('both rows filter together, snoozed cards too; neither chosen leaves the groups as they are', () => {
  const groups = [{ id: 'g', items: cards.slice(0, 4), snoozed: cards.slice(4) }];

  assert.equal(filterNextUpGroups(groups, 'all', ctx, ''), groups);
  assert.deepEqual(filterNextUpGroups(groups, 'all', ctx, 'harvester/harvester-ui-extension')[0].items.map((c) => c.key), ['r2', 'a1']);
  assert.deepEqual(filterNextUpGroups(groups, 'development', ctx, 'rancher/dashboard')[0].items.map((c) => c.key), ['d1']);
  assert.deepEqual(filterNextUpGroups(groups, 'all', ctx, 'harvester/harvester')[0].snoozed.map((c) => c.key), ['n1']);
  assert.equal(nextUpKeeps(cards[5], { filter: 'all', repo: '' }, ctx), true);
  assert.equal(nextUpKeeps(cards[5], { filter: 'all', repo: 'rancher/dashboard' }, ctx), false);
});
