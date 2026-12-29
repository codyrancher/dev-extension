// Next up and the Workbench put the person's own work before Dependabot (the person, 2026-12-23: "I should see my
// workspaces that are already in code or draft pr to come before dependabot", and "i do prefer reviews to continue to
// take precedent"). Dependabot is the last task of Smaller tasks, and in the Workbench the last kind of work in a
// section, in its own order: a review for others first, then everything of theirs from a branch with no PR to one
// waiting on a merge, then the bumps and advisories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import {
  NEXT_UP_ORDER, nextUp, workspaceItems, mineItems, reviewingItems, dependabotItems, otherItems, placedAs,
} from '../next-up.mjs';
import {
  nextUpRefs, nextUpMilestone, milestoneDue, repoBadge, codePrs, updatedLine, prDecision, prReviewers,
} from '../next-up-refs.mjs';
import { nextUpRepoOf } from '../next-up-filter.mjs';
import { nextUpBoards, issueLabels } from '../next-up-labels.mjs';
import { nextUpTone } from '../next-up-tone.mjs';
import { issueTracks, isDocsRepo } from '../link-rules.mjs';
import { attentionRank, CHECKS_LABEL } from '../stage-derive.mjs';
import {
  workbenchRank, workbenchOrder, workbenchSections, workbenchWithin, workbenchEpic, WORKBENCH_KIND, WORKBENCH_THEIRS_KIND, WORKBENCH_AS_RANKED,
} from '../workbench-order.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const AT = Date.parse('2026-12-23T12:00:00Z');
const ago = (min) => new Date(AT - min * 60_000).toISOString();
const REPO = 'example-org/app';
const GREEN = { failing: 0, pending: 0, total: 4 };
const ws = (name) => ({ name, repo: REPO, identity: { kind: 'fix', issue: Number(name.split('-').pop()) }, owner: '' });

/** The person's queue, shaped as theirs was, with neutral names: every source's builder, as the widget calls them. */
function queue() {
  const statuses = {
    // Code, no PR yet: resting (its conversation rested idle) and running with nothing working.
    'lte-issue-101': { kind: 'fix', stage: 'code', label: 'no PR yet', pr: 0, agent: 'idle', title: 'FAKE resting fix', readAt: ago(4000) },
    'lte-issue-102': { kind: 'fix', stage: 'code', label: 'no PR yet', pr: 0, agent: 'none', title: 'FAKE running fix', readAt: ago(30) },
    // The agent's draft, to read and mark ready.
    'lte-issue-103': { kind: 'fix', stage: 'draft', label: 'draft', pr: 203, agent: 'idle', title: 'FAKE agent draft', readAt: ago(60) },
  };
  const conversations = [
    { id: 'p-lte-issue-101-1', workspace: 'lte-issue-101', state: 'idle', resting: true },
    { id: 'p-lte-issue-103-1', workspace: 'lte-issue-103', state: 'idle' },
  ];
  const own = workspaceItems({
    statuses, workspaces: ['lte-issue-101', 'lte-issue-102', 'lte-issue-103'].map(ws), conversations, agentStarted: (name) => conversations.some((c) => c.workspace === name),
  });
  const pr = (number, extra) => ({
    repo: REPO, number, title: `FAKE PR ${ number }`, updatedAt: ago(number), createdAt: ago(9000), pushedAt: ago(number), reviewers: [], body: 'x'.repeat(80), checks: GREEN, ...extra,
  });
  const mine = mineItems([
    pr(204, { draft: true }), // a green draft: Mark ready
    pr(205, { draft: true, checks: { failing: 0, pending: 2, total: 4 } }), // a draft whose checks run: In progress
    pr(206, { approved: true, mergeState: 'clean', reviewers: ['a-reviewer'] }), // approved and green: Merge
    pr(207, { reviewers: ['a-reviewer'] }), // waiting on its reviewer: In progress
  ]);
  const reviews = reviewingItems([{ repo: REPO, number: 301, title: 'FAKE theirs', author: 'a-teammate', reviewRequested: true, updatedAt: ago(5) }]);
  const bots = dependabotItems({
    repo:    REPO,
    groups:  [{ slug: 'adv-1', severity: 'high', title: 'FAKE advisory', createdAt: ago(10) }],
    prs:     [
      { number: 401, ci: GREEN, updatedAt: ago(1) },
      { number: 402, ci: { failing: 1, pending: 0, total: 4 }, updatedAt: ago(2) },
      { number: 403, ci: GREEN, updatedAt: ago(3) },
    ],
    reviews: { 403: { verdict: 'merge' } },
  });

  return [...own, ...mine, ...reviews, ...bots];
}

test('a review for others, then the person\'s own work at Code and Draft and on, then Dependabot in its own order', () => {
  const { items } = nextUp(queue(), { now: AT });

  assert.deepEqual(items.map((i) => [i.task, i.key]), [
    ['review-asked', `${ REPO }#301`],
    ['no-pr', 'ws:lte-issue-101'],
    ['no-pr', 'ws:lte-issue-102'],
    ['draft-to-read', `${ REPO }#203`],
    ['draft-green', `${ REPO }#204`],
    // In progress, oldest first as before: the one waiting on its reviewer, then the draft whose checks run.
    ['pr-ongoing', `${ REPO }#207`],
    ['pr-ongoing', `${ REPO }#205`],
    ['merge', `${ REPO }#206`],
    // Its own order: the cleared bump, the high advisory, the green bump, the red bump.
    ['dependabot', 'bot:403'],
    ['dependabot', 'alert:adv-1'],
    ['dependabot', 'bot:401'],
    ['dependabot', 'bot:402'],
  ]);
});

test('Dependabot is the last of Smaller tasks; every other task keeps its place', () => {
  const smaller = NEXT_UP_ORDER.find((g) => g.id === 'smaller');

  assert.deepEqual(smaller.tasks, ['conflicts', 'draft-red', 'needs-reviewers', 'no-pr', 'draft-to-read', 'draft-green', 'behind', 'thin', 'docs-in-progress', 'pr-ongoing', 'merge', 'dependabot']);
  assert.deepEqual(NEXT_UP_ORDER.map((g) => g.id), ['cleanup', 'agents', 'reviews', 'own-pr', 'responding', 'issues', 'smaller', 'other'], 'a workspace to delete first, and reviews still above the person\'s work');
  assert.equal(NEXT_UP_ORDER.filter((g) => g.tasks.flat().includes('dependabot')).length, 1, 'in one group only');
});

// ── As the Workbench draws it ──

/** NextUpWidget's own method or computed `signature`, run with `globals` as its module's imports. */
function widget(signature, globals = {}) {
  const source = read('components/home/widgets/NextUpWidget.vue');
  const start = source.indexOf(`    ${ signature } {\n`);

  assert.ok(start > 0, `NextUpWidget has ${ signature }`);
  const body = source.slice(start + signature.length + 7, source.indexOf('\n    },\n', start));
  const params = /\(([^)]*)\)/.exec(signature)[1].split(',').map((p) => p.trim()).filter(Boolean);
  // eslint-disable-next-line no-new-func
  const fn = new Function(...Object.keys(globals), ...params, body);

  return function(...args) {
    return fn.call(this, ...Object.values(globals), ...args);
  };
}

/** workspace-status.ts's `name`, its types stripped. */
function fromStatus(name) {
  const source = read('workspace-status.ts');
  const at = source.indexOf(`export function ${ name }(`);

  // eslint-disable-next-line no-new-func
  return new Function('attentionTone', 'CHECKS_LABEL', `${ stripTypeScriptTypes(source.slice(at, source.indexOf('\n}\n', at) + 3)).replace('export function', 'function') }\nreturn ${ name };`);
}

const attentionTone = fromStatus('attentionTone')(undefined, CHECKS_LABEL);
const attentionReason = fromStatus('attentionReason')(attentionTone, CHECKS_LABEL);

/**
 * The board over `groups` (nextUp's), through the widget's own infoOf, rankOf, withinOf, ordered, flat and sections: what
 * it draws, each section whole (past every Show more), as `[section id, [keys]]`.
 */
function drawn(groups, { statuses, workspaceRows, issueRows }) {
  const infoOf = widget('infoOf(item)', {
    nextUpRefs, prDecision, prReviewers, attentionTone, attentionReason, agentBackgroundOf: () => false, nextUpMilestone, milestoneDue, repoBadge, nextUpRepoOf, codePrs, issueTracks, nextUpBoards, issueLabels, updatedLine, nextUpTone,
  });
  const self = {
    live: groups, frozen: null, frozenFlat: null, frozenRanks: null, whole: {}, resolved: {}, started: {}, made: {}, cleared: {},
    work: { login: 'a-person' }, data: { statuses, heard: true, conversations: [] }, workspaceRows, queueRows: { prRows: {}, issueRows }, filterContext: {}, openByIssue: new Map(),
    infoOf,
    rankOf:          widget('rankOf(item)', { workbenchRank, attentionRank }),
    withinOf:        widget('withinOf(item)', { workbenchWithin, workbenchEpic, placedAs }),
    docsIssueOf:     widget('docsIssueOf(item)', { isDocsRepo }),
    workspaceNameOf: widget('workspaceNameOf(item)'),
  };
  const computed = (signature, globals) => Object.defineProperty(self, signature.replace('()', ''), { get: () => widget(signature, globals).call(self) });

  computed('refsContext()');
  computed('ordered()', { workbenchOrder });
  computed('flat()');
  computed('sections()', { workbenchSections });

  return self.sections.map((section) => [section.id, section.items.map((i) => i.key)]);
}

/** The person's board as it was read (2026-12-23), with neutral names: what each source gives, as Next up builds it. */
function board() {
  const due = (days) => new Date(AT + days * 86_400_000).toISOString();
  // Their own issues, in a release far off; the bumps carry a release due in five days.
  const later = { milestone: 'v9.2.0', milestoneDue: due(90) };
  const soon = { milestone: 'v9.1.0', milestoneDue: due(5) };
  const issueRows = Object.fromEntries([101, 102, 103, 105].map((n) => [`${ REPO }#${ n }`, { number: n, updatedAt: ago(18 * 60), ...later }]));
  const statuses = {
    // Code, no PR yet, nothing running: resting, and running with nobody at it.
    'lte-issue-101': { kind: 'fix', stage: 'code', tone: 'muted', label: 'no PR yet', pr: 0, agent: 'idle', title: 'FAKE resting fix' },
    'lte-issue-102': { kind: 'fix', stage: 'code', tone: 'muted', label: 'no PR yet', pr: 0, agent: 'none', title: 'FAKE running fix' },
    // The agent's draft, to read and mark ready.
    'lte-issue-103': { kind: 'fix', stage: 'draft', tone: 'attention', label: 'draft', pr: 203, agent: 'idle', title: 'FAKE agent draft' },
  };
  const names = Object.keys(statuses);
  const workspaceRows = Object.fromEntries(names.map((name) => [name, { name, repo: REPO }]));
  const conversations = [
    { id: 'p-lte-issue-101-1', workspace: 'lte-issue-101', state: 'idle', resting: true },
    { id: 'p-lte-issue-103-1', workspace: 'lte-issue-103', state: 'idle' },
  ];
  const own = workspaceItems({
    statuses, workspaces: names.map(ws), conversations, agentStarted: (name) => conversations.some((c) => c.workspace === name),
  });
  // Their pull requests, each with its issue and its milestone; all of them older than the bumps.
  const pr = (number, extra) => ({
    repo: REPO, number, title: `FAKE PR ${ number }`, updatedAt: ago(2 * 24 * 60 + number), createdAt: ago(9000), pushedAt: ago(3000), commentedAt: ago(2000), reviewers: ['a-reviewer'], body: 'x'.repeat(80), checks: GREEN, ...later, ...extra,
  });
  const mine = mineItems([
    pr(211, { reviewDecision: 'CHANGES_REQUESTED' }), // feedback to answer
    pr(212, { mergeState: 'dirty' }), // conflicts with its base
    pr(213, { draft: true, reviewers: [], checks: { failing: 0, pending: 2, total: 4 } }), // a draft of theirs, checks running
    pr(214, {}), // waiting on its reviewer
  ]);
  const reviews = reviewingItems([{ repo: REPO, number: 301, title: 'FAKE theirs', author: 'a-teammate', reviewRequested: true, updatedAt: ago(5 * 24 * 60), data: {} }]);
  // An issue of theirs, assigned and not started.
  const issues = otherItems({ issues: [{ repo: REPO, number: 105, title: 'FAKE not started', url: '', assignedAt: ago(9000), createdAt: ago(9000), ...later }] });
  const bump = (number, minutes, ci) => ({ number, ci, updatedAt: ago(minutes), ...soon });
  const bots = dependabotItems({
    repo:   REPO,
    groups: [
      { slug: 'adv-high', severity: 'high', title: 'FAKE high advisory', createdAt: ago(10) },
      { slug: 'adv-medium', severity: 'medium', title: 'FAKE medium advisory', createdAt: ago(10) },
    ],
    // The newest of all: a red bump, a green one, an older red one.
    prs: [bump(401, 49, { failing: 1, pending: 0, total: 4 }), bump(402, 50, GREEN), bump(403, 600, { failing: 2, pending: 0, total: 4 })],
  });
  const { groups } = nextUp([...own, ...mine, ...reviews, ...issues, ...bots], { now: AT });

  return { groups, statuses, workspaceRows, issueRows };
}

test('drawn, a review for others, then the person\'s own work, then Dependabot in its own order, whatever it was updated or due', () => {
  const { groups, ...context } = board();
  const sections = drawn(groups, context);

  assert.deepEqual(sections, [
    ['mine', [
      `${ REPO }#301`, // a review for others
      `${ REPO }#211`, // feedback to answer
      `${ REPO }#212`, // conflicts
      // Work under way, the latest change first: the two branches and the agent's draft (eighteen hours), then their
      // own draft (two days).
      'ws:lte-issue-101', 'ws:lte-issue-102', `${ REPO }#203`, `${ REPO }#213`,
      `issue:${ REPO }#105`, // assigned, not started
      // Dependabot's own order, though every bump is newer and in a release due sooner than any of the person's work.
      'alert:adv-high', 'bot:402', 'alert:adv-medium', 'bot:403', 'bot:401',
    ]],
    ['theirs', [`${ REPO }#214`]],
  ]);
});

test('Dependabot is the last kind of work in a section, after not started, and keeps the order it came in', () => {
  assert.equal(WORKBENCH_KIND.dependabot, Math.max(...Object.values(WORKBENCH_KIND)));
  assert.ok(WORKBENCH_KIND.dependabot > WORKBENCH_KIND['issue-not-started']);
  assert.ok(WORKBENCH_THEIRS_KIND.dependabot > Math.max(...Object.entries(WORKBENCH_THEIRS_KIND).filter(([t]) => t !== 'dependabot').map(([, k]) => k), 1));
  assert.deepEqual(WORKBENCH_AS_RANKED, ['dependabot']);
  const soonDue = new Date(AT + 3 * 86_400_000).toISOString();
  const bump = workbenchWithin({ task: 'dependabot', milestone: { title: 'v9.1.0', due: soonDue }, refs: [{ kind: 'pr', updatedAt: ago(1) }] }, AT);
  const own = workbenchWithin({ task: 'no-pr', milestone: { title: 'v9.1.0', due: soonDue }, refs: [{ kind: 'pr', updatedAt: ago(1) }] }, AT);

  assert.deepEqual(bump, { soon: 1, due: 0, kind: 7, theirs: 2, milestone: 1, updated: 0 }, 'no milestone, due date or change of its own moves it');
  assert.deepEqual(own, { soon: 0, due: Date.parse(soonDue), kind: 5, theirs: 1, milestone: 0, updated: AT - 60_000 }, 'the person\'s own still are');
  const cards = [{ key: 'b1', task: 'dependabot' }, { key: 'b2', task: 'dependabot' }, { key: 'b3', task: 'dependabot' }];
  const dates = { b1: ago(600), b2: ago(1), b3: ago(60) };

  assert.deepEqual(workbenchOrder(cards, () => 2, (c) => workbenchWithin({ task: c.task, refs: [{ kind: 'pr', updatedAt: dates[c.key] }], milestone: c.key === 'b3' ? { title: 'v9.1.0', due: soonDue } : null }, AT)).map((c) => c.key), ['b1', 'b2', 'b3']);
  // Waiting on others: after the person's own waiting and what they reviewed.
  const waiting = [{ key: 'bot', task: 'dependabot' }, { key: 'reviewed', task: 'review-asked' }, { key: 'own', task: 'pr-ongoing' }];

  assert.deepEqual(workbenchOrder(waiting, () => 3, (c) => workbenchWithin({ task: c.task, refs: [{ kind: 'pr', updatedAt: ago(c.key === 'bot' ? 1 : 600) }] }, AT)).map((c) => c.key), ['own', 'reviewed', 'bot']);
});

test('a bump that is ready to merge is in Ready to wrap up, whatever its review\'s workspace says; reviewed again, it is in progress', () => {
  const pr = { number: 403, packageName: 'a-package', url: '', ci: { failing: 0, pending: 0, total: 3 }, checks: { failing: 0, pending: 0, total: 3 } };
  const groups = nextUp(dependabotItems({ repo: REPO, prs: [pr], reviews: { 403: { verdict: 'MERGE', workspace: 'lte-pr-403' } } })).groups;
  const at = (status) => drawn(groups, { statuses: status ? { 'lte-pr-403': { kind: 'review', pr: 403, stage: 'agent', ...status } } : {}, workspaceRows: {}, issueRows: {} }).map(([id]) => id);

  const said = [null, { agent: 'idle', tone: 'muted', stage: '' }, { agent: 'none', tone: 'attention' }, { agent: 'working', tone: 'working' }, { agent: 'input', tone: 'asking' }].map(at);

  assert.deepEqual(said, [['done'], ['done'], ['done'], ['moving'], ['asking']], JSON.stringify(said));
});
