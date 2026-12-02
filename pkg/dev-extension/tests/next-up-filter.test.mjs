// Next up's filter (next-up-filter.mjs): which of Review, Development and New work each card is in, fed cards as
// next-up.mjs builds them from dev-api's answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NEXT_UP_FILTERS, nextUpFilterId, closedIssueKey, issuesWithMyPr, nextUpKindOf, nextUpFilterCounts, filterNextUpGroups,
  nextUpRepoId, nextUpRepoOf, nextUpRepoGroups, nextUpRepoLabel, nextUpKeeps, nextUpHidden, withoutHidden, issueHasMyPr,
  NEXT_UP_MILESTONE_PREF, NEXT_UP_NO_MILESTONE, nextUpMilestoneChoice, nextUpMilestoneOf, nextUpMilestoneGroups, nextUpMilestoneLabel,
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
  assert.deepEqual(NEXT_UP_FILTERS.map((f) => f.label), ['All', 'Review', 'Development', 'New work', 'Documentation', 'New doc']);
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

test('an assigned issue that an open PR of the person\'s closes ("Fixes #n") is left to that PR\'s card', () => {
  const withPr = issuesWithMyPr([pr(18229, { issue: { number: 15411, url: 'https://github.com/rancher/dashboard/issues/15411' } })]);
  const hasPr = (i) => withPr.has(`${ i.repo.toLowerCase() }#${ i.number }`);
  const items = otherItems({ issues: [issue(15411, { projectStatus: { name: 'Review' } }), issue(30)], hasPr });

  assert.deepEqual(items.map((i) => [i.number, i.task]), [[30, 'issue-not-started']]);
  // Without the check (a caller from before it), every assigned issue is still listed.
  assert.equal(otherItems({ issues: [issue(15411), issue(30)] }).length, 2);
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
    all: 4, review: 1, development: 1, new: 1, documentation: 0, newdoc: 0,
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

test('a repository choice is owner/name or a whole owner, in lower case; anything else is every repository', () => {
  assert.equal(nextUpRepoId('Rancher/Dashboard'), 'rancher/dashboard');
  assert.equal(nextUpRepoId('Harvester/*'), 'harvester/*');
  assert.equal(nextUpRepoId(''), '');
  assert.equal(nextUpRepoId('not a repo'), '');
  assert.equal(nextUpRepoId('*/*'), '');
  assert.equal(nextUpRepoId(undefined), '');
  assert.deepEqual(['', 'harvester/*', 'rancher/dashboard'].map(nextUpRepoLabel), ['All repositories', 'All harvester', 'rancher/dashboard']);
});

test('a card\'s repository is its own, else its workspace\'s, else rancher/dashboard for a workspace that names none; the drawer and Jira have none', () => {
  assert.deepEqual(cards.map((c) => nextUpRepoOf(c, ctx)), ['rancher/dashboard', 'harvester/harvester-ui-extension', 'rancher/dashboard', 'harvester/harvester-ui-extension', 'harvester/harvester', '']);
  assert.equal(nextUpRepoOf({ origin: 'workspace', workspace: 'lte-other' }, ctx), 'rancher/dashboard');
  assert.equal(nextUpRepoOf({ origin: 'drawer', workspace: '' }, ctx), '');
});

test('the picker lists owners, the most cards first, each with its repositories the most first', () => {
  const { total, owners } = nextUpRepoGroups(cards, ctx);

  assert.equal(total, 6);
  assert.deepEqual(owners.map((o) => [o.id, o.count, o.repos.map((r) => `${ r.name } ${ r.count }`)]), [
    ['harvester/*', 3, ['harvester-ui-extension 2', 'harvester 1']],
    ['rancher/*', 2, ['dashboard 2']],
  ]);
});

test('the picker counts within the chosen type of work, keeps a chosen repository or owner at 0, and searches owner/name', () => {
  assert.deepEqual(nextUpRepoGroups(cards, ctx, { filter: 'review' }).owners.map((o) => [o.owner, o.count]), [['harvester', 1], ['rancher', 1]]);
  const kept = nextUpRepoGroups(cards, ctx, { filter: 'new', repo: 'rancher/dashboard' });

  assert.equal(kept.total, 1);
  assert.deepEqual(kept.owners.map((o) => [o.owner, o.repos.map((r) => `${ r.name } ${ r.count }`)]), [['harvester', ['harvester 1', 'harvester-ui-extension 0']], ['rancher', ['dashboard 0']]]);
  assert.deepEqual(nextUpRepoGroups(cards, ctx, { filter: 'new', repo: 'longhorn/*' }).owners.map((o) => [o.owner, o.count]), [['harvester', 1], ['rancher', 0], ['longhorn', 0]]);
  assert.deepEqual(nextUpRepoGroups(cards, ctx, { search: 'ui-ext' }).owners.map((o) => [o.owner, o.repos.map((r) => r.name)]), [['harvester', ['harvester-ui-extension']]]);
  assert.deepEqual(nextUpRepoGroups(cards, ctx, { search: 'RANCHER' }).owners.map((o) => o.owner), ['rancher']);
});

test('a whole owner keeps every repository of that owner and no other', () => {
  assert.deepEqual(cards.filter((c) => nextUpKeeps(c, { repo: 'harvester/*' }, ctx)).map((c) => c.key), ['r2', 'a1', 'n1']);
  assert.deepEqual(nextUpFilterCounts(cards, ctx, 'harvester/*'), {
    all: 3, review: 1, development: 1, new: 1, documentation: 0, newdoc: 0,
  });
  assert.equal(nextUpKeeps({ origin: 'pr', repo: 'harvesterx/thing', cls: 'work', task: 'pr-red' }, { repo: 'harvester/*' }, ctx), false);
});

test('the filter\'s counts are within the chosen repository', () => {
  assert.deepEqual(nextUpFilterCounts(cards, ctx), {
    all: 6, review: 2, development: 2, new: 1, documentation: 0, newdoc: 0,
  });
  assert.deepEqual(nextUpFilterCounts(cards, ctx, 'harvester/harvester-ui-extension'), {
    all: 2, review: 1, development: 1, new: 0, documentation: 0, newdoc: 0,
  });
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

// ── Left out of Next up ──

test('a Harvester PR\'s "Related Issue" links it like a "Fixes #n": the issue is Development, and its own card goes', () => {
  const withPr = issuesWithMyPr([pr(1216, { repo: 'harvester/harvester-ui-extension', relatedIssue: { number: 12118, url: 'https://github.com/harvester/harvester/issues/12118' } })]);

  assert.deepEqual([...withPr], ['harvester/harvester#12118']);
});

test('a repository is left out by name or by its whole owner; a card with none never is', () => {
  const hidden = ['octo-user/*', 'rancher/ux'];

  assert.equal(nextUpHidden('octo-user/dashboard', hidden), true);
  assert.equal(nextUpHidden('rancher/ux', hidden), true);
  assert.equal(nextUpHidden('rancher/dashboard', hidden), false);
  assert.equal(nextUpHidden('', hidden), false);
  assert.equal(nextUpHidden('rancher/dashboard', []), false);
});

test('left-out repositories leave Next up: the cards, the snoozed ones and the counts; the picker still lists them, marked', () => {
  const listed = { items: cards, groups: [{ id: 'g', items: cards.slice(0, 4), snoozed: cards.slice(4) }] };
  const hidden = ['harvester/*'];
  const left = withoutHidden(listed, hidden, ctx);

  assert.deepEqual(left.items.map((c) => c.key), ['r1', 'd1', 'x1']);
  assert.deepEqual(left.groups[0].items.map((c) => c.key), ['r1', 'd1']);
  assert.deepEqual(left.groups[0].snoozed.map((c) => c.key), ['x1']);
  assert.equal(withoutHidden(listed, [], ctx), listed);
  const picker = nextUpRepoGroups(cards, ctx, { hidden: ['harvester/*', 'rancher/dashboard'] });

  assert.equal(picker.total, 1, 'only the Jira bug, which has no repository, is still in');
  assert.deepEqual(picker.owners.map((o) => [o.owner, o.hidden, o.repos.map((r) => `${ r.name }:${ r.hidden }`)]), [
    ['harvester', true, ['harvester-ui-extension:true', 'harvester:true']],
    ['rancher', false, ['dashboard:true']],
  ]);
});

test('every repository with cards in any type of work keeps its row in a tab with none of them, at 0, below the ones it has', () => {
  // The Documentation tab with only Harvester's docs: Rancher's and Longhorn's rows stay (the person, 2026-12-01).
  const mixed = [
    { key: 'a', origin: 'docs', task: 'docs-in-progress', repo: 'harvester/docs', data: {} },
    { key: 'b', origin: 'pr', task: 'pr-red', repo: 'rancher/dashboard', data: {} },
    { key: 'c', origin: 'pr', task: 'pr-red', repo: 'rancher/dashboard', data: {} },
    { key: 'd', origin: 'pr', task: 'pr-red', repo: 'longhorn/longhorn-ui', data: {} },
  ];
  const doc = nextUpRepoGroups(mixed, ctx, { filter: 'documentation' });

  assert.deepEqual(doc.owners.map((o) => [o.owner, o.count]), [['harvester', 1], ['rancher', 0], ['longhorn', 0]], 'then the most in every type');
  assert.equal(doc.total, 1);
});

test('what is left out keeps its row at 0 when it has no cards, so it can be ticked back', () => {
  const picker = nextUpRepoGroups(cards, ctx, { hidden: ['octo-user/*', 'rancher/ux'] });
  const rows = Object.fromEntries(picker.owners.map((o) => [o.owner, [o.hidden, o.count, o.repos.map((r) => `${ r.name }:${ r.count }:${ r.hidden }`)]]));

  assert.deepEqual(rows['octo-user'], [true, 0, []]);
  assert.ok(rows.rancher[2].includes('ux:0:true'));
});

test('an issue is already a PR of the person\'s: an open one of theirs closes or names it, or its timeline holds one of theirs that does, open or merged', () => {
  const issue = { repo: 'harvester/harvester', number: 12135 };

  assert.equal(issueHasMyPr(issue), false);
  assert.equal(issueHasMyPr(issue, new Set(['harvester/harvester#12135'])), true, 'from the PR\'s side');
  assert.equal(issueHasMyPr({ ...issue, prs: [{ repo: 'harvester/harvester-ui-extension', number: 1263, state: 'MERGED', merged: true, related: true }] }), true, 'merged, its Related Issue: nothing left for them');
  assert.equal(issueHasMyPr({ ...issue, prs: [{ number: 5, state: 'OPEN', merged: false, closes: true }] }), true);
  assert.equal(issueHasMyPr({ ...issue, prs: [{ number: 6, state: 'CLOSED', merged: false, closes: true }] }), false, 'a closed, unmerged PR links nothing');
  // rancher/dashboard#13946 (2026-12-01): a merged PR that only mentions it is not its.
  assert.equal(issueHasMyPr({ ...issue, prs: [{ number: 18624, state: 'MERGED', merged: true }] }), false, 'a mention links nothing');
});

// ── Milestones (2026-12-01) ──

const ms = (title, owner = 'rancher', due = '') => ({ title, url: title ? `https://github.com/${ owner }/x/milestone/1` : '', due });
const msCards = [
  { key: 'a', origin: 'pr', task: 'pr-red', repo: 'rancher/dashboard', m: ms('v2.17.0') },
  { key: 'b', origin: 'pr', task: 'review-asked', repo: 'rancher/dashboard', m: ms('v2.18.0'), data: { pr: { reviewRequested: true } } },
  { key: 'c', origin: 'issue', task: 'issue-not-started', repo: 'rancher/rancher', m: ms('v2.17.0') },
  { key: 'd', origin: 'pr', task: 'pr-red', repo: 'harvester/harvester-ui-extension', m: ms('v1.10.0', 'harvester', '2026-12-18T00:00:00Z') },
  { key: 'e', origin: 'pr', task: 'pr-red', repo: 'harvester/harvester-ui-extension', m: ms('v1.11.0', 'harvester') },
  { key: 'f', origin: 'pr', task: 'pr-red', repo: 'harvester/docs', m: ms('Planning', 'harvester') },
  { key: 'g', origin: 'pr', task: 'pr-red', repo: 'rancher/dashboard', m: ms('') },
  { key: 'h', origin: 'agent', task: 'agent-question', workspace: '', m: null },
  { key: 'i', origin: 'pr', task: 'pr-red', repo: 'rancher/dashboard', m: ms('v2.16.1') },
];
const msCtx = { milestoneOf: (item) => item.m };

test('a milestone is its owner\'s, as `owner/title`; work with none is "~none"; a card that is not work has none at all', () => {
  assert.deepEqual(msCards.map((c) => nextUpMilestoneOf(c, msCtx)?.id ?? null), ['rancher/v2.17.0', 'rancher/v2.18.0', 'rancher/v2.17.0', 'harvester/v1.10.0', 'harvester/v1.11.0', 'harvester/Planning', NEXT_UP_NO_MILESTONE, null, 'rancher/v2.16.1']);
  assert.equal(nextUpMilestoneOf({ origin: 'bug', m: { title: 'v2.13.1', url: '' } }, { milestoneOf: (i) => i.m }).id, 'jira/v2.13.1');
  assert.deepEqual(['Rancher/v2.17.0', '~none', 'nope', '/x', 'a/', ''].map(nextUpMilestoneChoice), ['rancher/v2.17.0', '~none', '', '', '', '']);
  assert.equal(NEXT_UP_MILESTONE_PREF, 'focus.nextUpMilestones');
});

test('one release per product, ticked together, keeps both; none chosen keeps every card; "~none" keeps the unplanned work', () => {
  const keep = (milestones) => msCards.filter((c) => nextUpKeeps(c, { milestones }, msCtx)).map((c) => c.key);

  assert.deepEqual(keep([]), msCards.map((c) => c.key));
  assert.deepEqual(keep(['rancher/v2.17.0', 'harvester/v1.10.0']), ['a', 'c', 'd'], 'rancher\'s v2.17.0 from two repositories');
  assert.deepEqual(keep(['~none']), ['g']);
  assert.deepEqual(nextUpFilterCounts(msCards, msCtx, '', ['rancher/v2.17.0']).all, 2);
  assert.deepEqual(filterNextUpGroups([{ id: 'x', items: msCards, snoozed: [] }], 'all', msCtx, 'harvester/*', ['harvester/v1.10.0'])[0].items.map((c) => c.key), ['d']);
});

test('the picker: by owner, each owner\'s milestones due first then by version, counted in the tab and the repository', () => {
  const all = nextUpMilestoneGroups(msCards, msCtx);

  assert.deepEqual(all.owners.map((o) => [o.owner, o.milestones.map((m) => `${ m.title } ${ m.count }`)]), [
    ['rancher', ['v2.16.1 1', 'v2.17.0 2', 'v2.18.0 1']],
    ['harvester', ['v1.10.0 1', 'v1.11.0 1', 'Planning 1']],
  ]);
  assert.deepEqual([all.any, all.total, all.none.count], [9, 9, 1]);
  const review = nextUpMilestoneGroups(msCards, msCtx, { filter: 'review' });

  assert.deepEqual(review.owners.find((o) => o.owner === 'rancher').milestones.map((m) => `${ m.title } ${ m.count }`), ['v2.16.1 0', 'v2.17.0 0', 'v2.18.0 1'], 'every row stays, at 0 where the tab has none');
  const harvester = nextUpMilestoneGroups(msCards, msCtx, { repo: 'harvester/*', milestones: ['rancher/v2.17.0'] });

  assert.deepEqual(harvester.owners.map((o) => [o.owner, o.milestones.map((m) => `${ m.title } ${ m.count } ${ m.chosen }`)]), [
    ['harvester', ['v1.10.0 1 false', 'v1.11.0 1 false', 'Planning 1 false']],
    ['rancher', ['v2.17.0 0 true']],
  ], 'the repository\'s owner only, and a chosen one out of it at 0, to untick');
  assert.deepEqual(nextUpMilestoneGroups(msCards, msCtx, { search: 'v1.1' }).owners.map((o) => o.milestones.map((m) => m.title)), [['v1.10.0', 'v1.11.0']]);
  assert.equal(nextUpMilestoneGroups(msCards, msCtx, { hidden: ['harvester/*'] }).owners.length, 1, 'left out of Next up, left out here');
});

test('the button says any milestone, the one chosen, or how many', () => {
  assert.deepEqual([[], ['harvester/v1.10.0'], ['~none'], ['rancher/v2.17.0', 'harvester/v1.10.0']].map(nextUpMilestoneLabel), ['Any milestone', 'harvester v1.10.0', 'No milestone', '2 milestones']);
});

test('a teammate\'s PR that links an issue is not the person\'s own PR of it', () => {
  const issue = { repo: 'harvester/harvester', number: 12345 };

  assert.equal(issueHasMyPr({ ...issue, prs: [{ number: 1300, state: 'OPEN', merged: false, related: true, mine: false }] }), false);
  assert.equal(issueHasMyPr({ ...issue, prs: [{ number: 1300, state: 'OPEN', merged: false, related: true, mine: true }] }), true);
});
