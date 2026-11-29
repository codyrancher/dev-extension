// My Work's rows (row-actions.mjs): one primary button per row from the row's state, never a disabled
// one, "Start a workspace without an agent" behind the caret, and the list rules each widget applies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ACTIONS, needsOf, rowActions, prRows, issueRows, alertRows, sortReviewing, nextUpActions, NEXT_UP, NEXT_UP_VERBS, waitingOnMe,
  subjectOf, parseIssueKey, parseWorkLink, firstWork, inRepos,
} from '../row-actions.mjs';
import { LIST_ACTIONS } from '../home-layout.mjs';

const ids = (actions) => [actions.primary.id, ...actions.menu.map((one) => one.id)];
const green = { state: 'SUCCESS', failing: 0, pending: 0, total: 3 };
const red = { state: 'FAILURE', failing: 2, pending: 0, total: 3 };
const pending = { state: 'PENDING', failing: 0, pending: 1, total: 3 };

test('a pull request waiting on me: findings, then an open review, then Review; Start workspace only behind the caret', () => {
  const pr = { number: 1, runs: [{ id: 1 }], url: 'u', checks: red };

  assert.equal(rowActions('review', pr).primary.id, 'review');
  assert.deepEqual(ids(rowActions('review', pr)), ['review', 'start-workspace', 'rerun', 'open-github', 'copy-link']);
  assert.equal(rowActions('review', pr).menu.find((m) => m.id === 'start-workspace').label, 'Start a workspace without an agent');
  assert.equal(rowActions('review', pr, { workspace: 'pr-1' }).primary.id, 'open-review');
  assert.equal(rowActions('review', pr, { workspace: 'pr-1', findings: true }).primary.id, 'go-findings');
  assert.ok(!ids(rowActions('review', pr, { workspace: 'pr-1' })).includes('start-workspace'), 'no second workspace');
  assert.ok(!ids(rowActions('review', { ...pr, runs: [] })).includes('rerun'));
});

test('my pull request: Fix CI when red, Merge when approved and green and not a draft, never a disabled Merge', () => {
  const pr = { number: 2, runs: [], approved: false, draft: false };

  assert.equal(rowActions('mine', { ...pr, checks: red, runs: [{ id: 9 }] }).primary.id, 'fix-ci');
  assert.ok(!ids(rowActions('mine', { ...pr, checks: red, approved: true })).includes('merge'), 'no Merge on a red row, not even disabled');
  assert.equal(rowActions('mine', { ...pr, checks: green, approved: true, mergeState: 'CLEAN' }).primary.id, 'merge');
  assert.equal(ACTIONS.merge.confirm, true, 'Merge asks first');
  assert.equal(rowActions('mine', { ...pr, checks: pending, approved: true }).primary.id, 'open-github');
  assert.equal(rowActions('mine', { ...pr, checks: green, approved: true, draft: true }).primary.id, 'open-github');
  assert.ok(ids(rowActions('mine', { ...pr, draft: true, checks: green })).includes('mark-ready'));
  assert.equal(rowActions('mine', { ...pr, checks: green }, { workspace: 'issue-5' }).primary.id, 'open-workspace');
  assert.ok(ids(rowActions('mine', pr)).includes('start-workspace'));
  for (const row of [pr, { ...pr, checks: red }, { ...pr, checks: green, approved: true, mergeState: 'CLEAN' }, { ...pr, draft: true, checks: green }]) {
    const actions = rowActions('mine', row);

    assert.ok(!actions.primary.disabled && actions.menu.every((m) => !m.disabled), 'nothing is offered disabled');
    assert.equal(new Set(ids(actions)).size, ids(actions).length, 'no action twice');
  }
});

// The person, 2026-11-29: "Only show actions if they make sense given the context." The rule is action-applies.mjs,
// read with the row's own facts (stage-facts.mjs queueFacts), as the workspace page and the pull request view read it.
test('my pull request\'s row actions only when they make sense: Mark ready, Merge, Fix CI and Rerun by the row\'s state', () => {
  const pr = {
    number: 6, runs: [], approved: false, draft: false, url: 'u',
  };
  const has = (row, id) => ids(rowActions('mine', row)).includes(id);

  // Mark ready: a draft whose checks pass; not while they fail, run or are not read.
  assert.ok(has({ ...pr, draft: true, checks: green }, 'mark-ready'));
  assert.ok(!has({ ...pr, draft: true, checks: red, runs: [{ id: 1 }] }, 'mark-ready'), 'a red draft: no Mark ready');
  assert.ok(!has({ ...pr, draft: true, checks: pending }, 'mark-ready'));
  assert.ok(!has({ ...pr, draft: true }, 'mark-ready'), 'checks not read');
  assert.ok(!has({ ...pr, checks: green }, 'mark-ready'), 'not a draft');
  assert.equal(rowActions('mine', { ...pr, draft: true, checks: red, runs: [{ id: 1 }] }).primary.id, 'fix-ci', 'a red draft fixes its CI first');
  // Fix CI and Rerun failed jobs: a red CI only.
  assert.ok(!has({ ...pr, checks: green }, 'fix-ci') && !has({ ...pr, checks: green, runs: [{ id: 1 }] }, 'rerun'));
  assert.ok(!has({ ...pr, checks: pending, runs: [{ id: 1 }] }, 'rerun'), 'not while running');
  assert.ok(has({ ...pr, checks: red, runs: [{ id: 1 }] }, 'fix-ci') && has({ ...pr, checks: red, runs: [{ id: 1 }] }, 'rerun'));
  // Merge: approved, green and mergeable as GitHub says, never a draft.
  const approved = { ...pr, approved: true, checks: green };

  assert.ok(has({ ...approved, mergeState: 'CLEAN' }, 'merge'));
  assert.ok(has({ ...approved, mergeState: 'HAS_HOOKS' }, 'merge'));
  for (const mergeState of ['BLOCKED', 'BEHIND', 'DIRTY', 'UNKNOWN', '']) {
    assert.ok(!has({ ...approved, mergeState }, 'merge'), mergeState || 'not read');
  }
  assert.ok(!has({ ...approved, mergeState: 'CLEAN', draft: true }, 'merge'));
  assert.ok(!has({ ...approved, mergeState: 'CLEAN', checks: pending }, 'merge'));
  // Nothing applies: the row's one control is the always-there link, never an empty or disabled one.
  const none = rowActions('mine', { ...pr, checks: green });

  assert.deepEqual(ids(none), ['open-github', 'start-workspace', 'copy-link']);
  assert.ok(!none.primary.disabled && none.menu.every((m) => !m.disabled));
});

test('a pull request waiting on me: Start the review only when the person has not reviewed it, Rerun only on red', () => {
  const pr = { number: 8, runs: [{ id: 1 }], url: 'u', checks: red };

  assert.equal(rowActions('review', pr).primary.id, 'review');
  assert.equal(rowActions('review', { ...pr, reviewedAt: '2026-11-20T00:00:00Z' }).primary.id, 'open-github', 'reviewed: no fresh review');
  assert.ok(!ids(rowActions('review', { ...pr, myReviewState: 'APPROVED' })).includes('review'));
  assert.ok(!ids(rowActions('review', { ...pr, checks: green })).includes('rerun'), 'green: nothing to rerun');
  assert.ok(ids(rowActions('review', pr)).includes('rerun'));
});

test('an issue: its workspace when there is one, else Start fix; Unfollow for a followed one', () => {
  const issue = { number: 3 };

  assert.equal(rowActions('issue', issue).primary.id, 'fix');
  assert.deepEqual(ids(rowActions('issue', issue)), ['fix', 'start-workspace', 'open-github', 'copy-link']);
  assert.deepEqual(ids(rowActions('issue', issue, { workspace: 'issue-3' })), ['open-workspace', 'fix', 'open-github', 'copy-link']);
  assert.ok(ids(rowActions('issue', { ...issue, followed: true })).includes('unfollow'));
});

test('a Dependabot pull request: Approve & merge only on a MERGE verdict with green CI; Forget review names the PR', () => {
  const pr = { number: 44, ci: green };

  assert.equal(rowActions('bot', pr).primary.label, 'Review');
  assert.equal(rowActions('bot', pr, { review: { verdict: 'merge' } }).primary.id, 'bot-merge');
  assert.equal(rowActions('bot', { ...pr, ci: red }, { review: { verdict: 'merge' } }).primary.label, 'Review again');
  assert.equal(rowActions('bot', pr, { review: { verdict: 'stop' } }).primary.label, 'Review again');
  const forget = rowActions('bot', pr, { review: { verdict: 'merge' } }).menu.find((m) => m.id === 'bot-forget');

  assert.equal(forget.label, 'Forget review for #44');
});

test('an advisory starts a fix; a Jira bug offers its step, else opens in Jira', () => {
  assert.equal(rowActions('advisory', { url: 'x' }).primary.id, 'alert-fix');
  assert.deepEqual(ids(rowActions('advisory', { url: 'x' })), ['alert-fix', 'open-advisory']);
  assert.equal(rowActions('jira', {}, { triage: 'Reproduce' }).primary.label, 'Reproduce');
  assert.equal(rowActions('jira', {}).primary.id, 'open-jira');
});

test('Configure\'s "Actions offered" hides actions, but a row always keeps one that works', () => {
  const pr = { number: 1, runs: [{ id: 1 }] };
  const shown = ['open-github'];

  assert.deepEqual(ids(rowActions('review', pr, {}, shown)), ['open-github']);
  assert.equal(rowActions('mine', { checks: red }, {}, ['open-github']).primary.id, 'open-github');
  for (const kind of Object.keys(LIST_ACTIONS)) {
    assert.equal(LIST_ACTIONS[kind][0].value, 'open-github', `${ kind }'s always-there action`);
  }
});

test('every action that starts work asks the setup gate for what it needs', () => {
  for (const [id, action] of Object.entries(ACTIONS)) {
    if (action.starts) {
      assert.ok(needsOf(id).length, `${ id } starts work and needs something`);
      assert.ok(needsOf(id).includes('agent') || id === 'start-workspace', `${ id } runs an agent`);
    }
  }
  assert.deepEqual(needsOf('jira-triage'), ['jira', 'agent']);
  assert.deepEqual(needsOf('open-github'), []);
});

test('the PR list: waiting on me puts what is asked of me by name first, approved last; filters and repos apply', () => {
  const work = {
    reviewing: [
      { key: 'a', repo: 'rancher/rancher', reviewRequested: false, reviewedAt: '2026-01-02', updatedAt: '2026-01-01', approved: false },
      { key: 'b', repo: 'rancher/dashboard', reviewRequested: true, updatedAt: '2026-01-01', approved: false },
      { key: 'c', repo: 'rancher/dashboard', assigned: true, updatedAt: '2026-01-03', approved: false },
      { key: 'd', repo: 'rancher/dashboard', reviewRequested: true, approved: true, updatedAt: '2026-01-05' },
      { key: 'e', repo: 'rancher/dashboard', reviewRequested: true, draft: true, updatedAt: '2026-01-04' },
    ],
    mine: [
      { key: 'm1', repo: 'x/y', checks: green, approved: true, updatedAt: '2026-01-09' },
      { key: 'm2', repo: 'x/y', checks: red, updatedAt: '2026-01-01' },
    ],
  };
  const keys = (rows) => rows.map((r) => r.key);

  assert.deepEqual(keys(prRows(work, { source: 'review', include: ['requested', 'assigned', 'reviewed'], hideApproved: true })), ['e', 'c', 'b', 'a']);
  assert.deepEqual(keys(prRows(work, { source: 'review', include: ['requested', 'assigned', 'reviewed'], hideApproved: false })).at(-1), 'd');
  assert.deepEqual(keys(prRows(work, { source: 'review', include: ['requested'], hideDrafts: true })), ['b', 'd']);
  assert.deepEqual(keys(prRows(work, { source: 'review', without: ['rancher/rancher'] })), ['e', 'c', 'b', 'd'], 'Exclude removes that repository from this widget');
  assert.deepEqual(keys(prRows(work, { source: 'review', repos: ['RANCHER/rancher'] })), ['a']);
  assert.deepEqual(keys(prRows(work, { source: 'mine' })), ['m2', 'm1'], 'red first, approved last');
  assert.deepEqual(keys(prRows(work, { source: 'review', sort: 'updated' }))[0], 'd');
  assert.deepEqual(keys(sortReviewing([])), []);
  assert.deepEqual(inRepos([{ repo: 'A/B' }], [], ['a/b']), []);
});

test('waiting on me is the review requests, what I reviewed, and the pull requests assigned to me, each once', () => {
  const work = {
    reviewing:   [{ key: 'a', reviewRequested: true }, { key: 'b', reviewRequested: false }],
    assignedPrs: [{ key: 'b', assigned: true }, { key: 'c', assigned: true }],
  };

  assert.deepEqual(waitingOnMe(work).map((pr) => `${ pr.key }${ pr.assigned ? '+assigned' : '' }`), ['a', 'b+assigned', 'c+assigned']);
  assert.deepEqual(prRows(work, { source: 'review', include: ['assigned'] }).map((pr) => pr.key), ['b', 'c'], '"Assigned to me" alone');
  assert.deepEqual(waitingOnMe({ reviewing: [{ key: 'x' }] }).map((pr) => pr.key), ['x'], 'a dev-api from before has no assigned list');
});

test('the issue list: assigned and followed together once, the pool, and board status and milestone filters', () => {
  const work = {
    issues: [
      { key: 'r#1', number: 1, projectStatus: { name: 'Backlog' }, milestone: 'v2.14' },
      { key: 'r#2', number: 2, projectStatus: { name: 'Working' }, milestone: 'v2.15' },
    ],
    unassigned: [{ key: 'r#9', number: 9 }],
  };
  const followed = [{ key: 'r#2', number: 2 }, { key: 'r#7', number: 7 }];
  const keys = (rows) => rows.map((r) => r.key);

  assert.deepEqual(keys(issueRows(work, followed, { source: 'assigned-followed' })), ['r#2', 'r#1', 'r#7']);
  assert.equal(issueRows(work, followed, {}).find((r) => r.key === 'r#7').followed, true);
  assert.deepEqual(keys(issueRows(work, followed, { source: 'followed' })), ['r#2', 'r#7']);
  assert.deepEqual(keys(issueRows(work, followed, { source: 'unassigned' })), ['r#9']);
  assert.deepEqual(keys(issueRows(work, followed, { source: 'assigned', status: 'backlog' })), ['r#1']);
  assert.deepEqual(keys(issueRows(work, followed, { source: 'assigned', milestone: 'v2.15' })), ['r#2']);
});

test('advisories order critical, high, medium, low, and stop at the lowest severity asked for', () => {
  const groups = ['low', 'medium', 'critical', 'high', 'medium'].map((severity, i) => ({ severity, title: String(i) }));

  assert.deepEqual(alertRows(groups).map((g) => g.severity), ['critical', 'high', 'medium', 'medium', 'low']);
  assert.deepEqual(alertRows(groups, 'high').map((g) => g.severity), ['critical', 'high']);
});

test('Next up: every rule of the queue has a button from its Focus card, in the six verbs, with Snooze and Done behind it', () => {
  const priority = fs.readFileSync(new URL('../priority.ts', import.meta.url), 'utf8');
  const table = priority.slice(priority.indexOf('export const RULES'), priority.indexOf('\n};\n', priority.indexOf('export const RULES')));
  const rules = [...table.matchAll(/^\s{2}'?([\w-]+)'?:\s*\{/gm)].map((m) => m[1]);

  assert.ok(rules.length > 20, 'the rules were read');
  for (const rule of rules) {
    assert.ok(NEXT_UP[rule], `${ rule } has a Next up button`);
    assert.ok(NEXT_UP_VERBS.includes(NEXT_UP[rule].verb), `${ rule }: ${ NEXT_UP[rule].verb }`);
  }

  const red = nextUpActions({ rule: 'mine-red', what: 'PR #5', url: 'https://github.com/o/r/pull/5', workspace: '' });

  assert.equal(red.primary.id, 'fix-ci');
  assert.deepEqual(red.menu.map((m) => m.id), ['url', 'snooze', 'done']);
  assert.equal(nextUpActions({ rule: 'review-findings', what: 'PR #5', workspace: 'pr-5' }).primary.label, 'Go through findings');
  assert.equal(nextUpActions({ rule: 'review-findings', what: 'PR #5', url: 'https://github.com/o/r/pull/5' }).primary.id, 'url', 'no workspace: its link');
  assert.equal(nextUpActions({ rule: 'stalled', what: 'x' }).primary.id, 'done', 'nowhere to go: Done, never nothing');
  assert.equal(nextUpActions({ rule: 'issue-started', what: 'Issue #7', url: 'https://github.com/o/r/issues/7' }).primary.id, 'fix');
  assert.equal(nextUpActions({ rule: 'advisory-high', key: 'alert:ghsa-1', what: 'Advisory' }).primary.id, 'fix');
  assert.equal(nextUpActions({ rule: 'manual', what: 'x' }).menu.some((m) => m.id === 'done'), false, 'Done is not offered twice');
});

test('what an item is about, and what people type and paste', () => {
  assert.deepEqual(subjectOf({ url: 'https://github.com/rancher/dashboard/pull/19799', what: 'PR #19799' }), { repo: 'rancher/dashboard', pr: 19799, issue: 0, alert: '' });
  assert.deepEqual(subjectOf({ what: 'Issue #12', key: 'issue:x' }), { repo: '', pr: 0, issue: 12, alert: '' });
  assert.equal(subjectOf({ key: 'alert:ghsa-x' }).alert, 'ghsa-x');
  assert.equal(parseIssueKey('19152', 'rancher/dashboard'), 'rancher/dashboard#19152');
  assert.equal(parseIssueKey('#19152', 'rancher/dashboard'), 'rancher/dashboard#19152');
  assert.equal(parseIssueKey('a/b#3', 'rancher/dashboard'), 'a/b#3');
  assert.equal(parseIssueKey('https://github.com/a/b/issues/4', ''), 'a/b#4');
  assert.equal(parseIssueKey('nope', 'rancher/dashboard'), null);
  assert.deepEqual(parseWorkLink('see https://github.com/a/b/pull/12#discussion'), { kind: 'pr', repo: 'a/b', number: 12 });
  assert.deepEqual(parseWorkLink('https://github.com/a/b/issues/3'), { kind: 'issue', repo: 'a/b', number: 3 });
  assert.equal(parseWorkLink('19152'), null);
});

test('the first piece of work: the top review request and the top assigned issue, by number and title', () => {
  const work = {
    reviewing: [{ number: 5, title: 'old', reviewRequested: false }, { number: 6, title: 'Asked', reviewRequested: true }],
    issues: [{ key: 'r#1', number: 1, title: 'Bug', projectStatus: null }],
  };

  assert.deepEqual(firstWork(work).map((w) => w.label), ['Review #6: Asked', 'Fix #1: Bug']);
  assert.deepEqual(firstWork({ reviewing: [], issues: [] }), []);
});
