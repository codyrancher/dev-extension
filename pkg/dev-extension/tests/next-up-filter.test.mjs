// Next up's filter (next-up-filter.mjs): which of Review, Development and New work each card is in, fed cards as
// next-up.mjs builds them from dev-api's answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NEXT_UP_FILTERS, nextUpFilterId, closedIssueKey, issuesWithMyPr, nextUpKindOf, nextUpFilterCounts, filterNextUpGroups,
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
