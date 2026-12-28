// The Workbench's order (workbench-order.mjs): the sidebar's ranks, for cards with a workspace and without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TONE_RANK, workbenchRank, workbenchOrder, WORKBENCH_SECTIONS, workbenchSections, workbenchWithin, WORKBENCH_KIND, spread, workbenchEpic,
} from '../workbench-order.mjs';
import { ATTENTION_RANK } from '../stage-derive.mjs';
import { mineItems } from '../next-up.mjs';
import { nextUpTone } from '../next-up-tone.mjs';
import { nextUpKindOf } from '../next-up-filter.mjs';

test('every tone has the sidebar\'s rank: asking, the person\'s, somebody else\'s, moving, done', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(TONE_RANK)), {
    asking: 1, attention: 2, error: 2, waiting: 3, working: 4, background: 4, muted: 4, done: 5,
  });
  assert.equal(workbenchRank('waiting'), ATTENTION_RANK.theirs);
  assert.equal(workbenchRank('error', ATTENTION_RANK.theirs), ATTENTION_RANK.mine, 'a red check under a PR in review: the more urgent');
  assert.equal(workbenchRank('waiting', ATTENTION_RANK.asking), ATTENTION_RANK.asking, 'its agent asking: first');
  assert.equal(workbenchRank('unknown'), ATTENTION_RANK.moving);
});

test('ranked, and each rank kept in the order it came: nothing shuffles', () => {
  const items = [
    { key: 'done', r: 5 }, { key: 'theirs-1', r: 3 }, { key: 'mine', r: 2 }, { key: 'asking', r: 1 }, { key: 'theirs-2', r: 3 }, { key: 'moving', r: 4 },
  ];

  assert.deepEqual(workbenchOrder(items, (i) => i.r).map((i) => i.key), ['asking', 'mine', 'theirs-1', 'theirs-2', 'moving', 'done']);
});

test('an own pull request with nothing to do is still a card, in Development: waiting, or a draft to finish', () => {
  const pr = (extra) => ({
    repo: 'rancher/dashboard', number: 19996, title: 'Remove GitRepoRestrictions', url: 'u', reviewers: ['octo-reviewer'], reviewDecision: 'REVIEW_REQUIRED', checks: { failing: 0, pending: 0, total: 49 }, body: 'x'.repeat(80), ...extra,
  });
  const [waiting] = mineItems([pr({})]);

  // The reviewers are the card's review row; its line adds what the row does not say (the design review, 2026-12-01).
  assert.deepEqual([waiting.task, waiting.why, nextUpKindOf(waiting)], ['pr-ongoing', '', 'development']);
  assert.equal(nextUpTone(waiting).tone, 'waiting');
  assert.equal(mineItems([pr({ checks: { failing: 0, pending: 3, total: 49 } })])[0].why, '3 checks running');
  // How long it waited is the references' "Updated"; its draft or approval are its chips (the second round).
  assert.equal(mineItems([pr({ updatedAt: new Date(Date.now() - 9 * 86_400_000).toISOString() })])[0].why, '');
  assert.equal(mineItems([pr({ reviewDecision: 'APPROVED' })])[0].why, '');
  const [draft] = mineItems([pr({ draft: true, checks: { failing: 0, pending: 1, total: 4 } })]);

  assert.deepEqual([draft.task, nextUpTone(draft).tone], ['pr-ongoing', 'attention']);
  assert.deepEqual(mineItems([pr({ checks: { failing: 2, pending: 0, total: 49 } })]).map((i) => i.task), ['pr-red'], 'a task: its own card, no ongoing one');
});

test('sections in rank order, each with its first cards and the rest behind its own Show more; asking never folded', () => {
  const at = (rank, n) => Array.from({ length: n }, (_, i) => ({ key: `${ rank }-${ i }`, r: rank }));
  const items = [...at(1, 9), ...at(2, 8), ...at(3, 2), ...at(5, 4)];
  const sections = workbenchSections(items, (i) => i.r);

  assert.deepEqual(sections.map((s) => [s.id, s.items.length, s.shown.length]), [['asking', 9, 9], ['mine', 8, 6], ['theirs', 2, 2], ['done', 4, 3]], 'no In progress: none of it');
  assert.equal(workbenchSections(items, (i) => i.r, { mine: true }).find((s) => s.id === 'mine').shown.length, 8);
  const long = at(2, 70);

  assert.deepEqual([0, 1, 2, 4].map((n) => workbenchSections(long, (i) => i.r, { mine: n })[0].shown.length), [6, 26, 46, 70], 'twenty more a step');
  assert.deepEqual(WORKBENCH_SECTIONS.map((s) => s.title), ['Ready to delete', 'Agents asking you', 'Your turn', 'Waiting on others', 'In line', 'In progress', 'Ready to wrap up']);
  // What waits for room is no card: its own rows, only when there are any, before what works.
  assert.deepEqual(workbenchSections(at(4, 1), (i) => i.r, {}, null, [{ id: 'q-1' }]).map((s) => [s.id, s.items.length, s.shown.length]), [['in-line', 1, 0], ['moving', 1, 1]]);
});

// ── Inside a section (2026-12-01): due soon, then the kind of work, then a milestone, then the last change ──

const NOW = Date.parse('2026-12-01T12:00:00Z');
const ms = (title, due = '') => ({ title, url: '', due, none: 'No milestone' });
const at = (pr, issue = '') => [issue && { kind: 'issue', updatedAt: issue }, pr && { kind: 'pr', updatedAt: pr }].filter(Boolean);
const within = (milestone, pr, task = '') => workbenchWithin({ milestone, refs: at(pr), task }, NOW);

test('what orders a card inside its section', () => {
  assert.deepEqual(workbenchWithin({ milestone: ms('v1.10.0', '2026-12-10T00:00:00Z'), refs: at('2026-11-01T00:00:00Z'), task: 'review-asked' }, NOW), {
    soon: 0, due: Date.parse('2026-12-10T00:00:00Z'), kind: 0, theirs: 1, milestone: 0, updated: Date.parse('2026-11-01T00:00:00Z'),
  });
  assert.equal(within(ms('v1.9.0', '2026-11-20T00:00:00Z')).soon, 0, 'overdue');
  assert.deepEqual([within(ms('v1.14.0', '2027-01-22T00:00:00Z')).soon, within(ms('v1.14.0', '2027-01-22T00:00:00Z')).milestone], [1, 0], 'due, not soon: a milestone like any other');
  assert.equal(within({ title: 'v2.14.1', url: '', due: '', none: 'No fix version' }).milestone, 0, 'a Jira fix version');
  assert.equal(within(ms('')).milestone, 1);
  assert.equal(within(null).milestone, 1);
  assert.deepEqual(['review-asked', 'changes-requested', 'conflicts', 'issue-in-progress', 'issue-not-started', 'pick-up', 'something-else'].map((t) => WORKBENCH_KIND[t] ?? 3), [0, 1, 2, 3, 4, 4, 3]);
  assert.equal(workbenchWithin({ refs: at('2026-11-30T00:00:00Z', '2026-11-29T00:00:00Z') }, NOW).updated, Date.parse('2026-11-30T00:00:00Z'), 'the pull request\'s date, as the card says');
  assert.equal(workbenchWithin({ refs: at('', '2026-11-29T00:00:00Z') }, NOW).updated, Date.parse('2026-11-29T00:00:00Z'), 'else the issue\'s');
});

test('Your turn: due soon first, then a teammate\'s review before your stuck PR before backlog; then milestone, then the latest', () => {
  const card = (key, milestone, pr, task) => ({ key, r: ATTENTION_RANK.mine, within: within(milestone, pr, task) });
  const items = [
    card('backlog-new', ms('v2.17.0'), '2026-11-30T00:00:00Z', 'issue-not-started'),
    card('review-old', null, '2026-10-01T00:00:00Z', 'review-asked'),
    card('conflicts', ms('v2.17.0'), '2026-11-29T00:00:00Z', 'conflicts'),
    card('review-v217', ms('v2.17.0'), '2026-11-01T00:00:00Z', 'review-asked'),
    card('backlog-due', ms('v1.10.0', '2026-12-05T00:00:00Z'), '2026-08-01T00:00:00Z', 'issue-not-started'),
    card('feedback', null, '2026-11-20T00:00:00Z', 'changes-requested'),
    card('review-new', ms('v2.17.0'), '2026-11-28T00:00:00Z', 'review-asked'),
  ];

  assert.deepEqual(workbenchOrder(items, (i) => i.r, (i) => i.within).map((i) => i.key), [
    'backlog-due', 'review-new', 'review-v217', 'review-old', 'feedback', 'conflicts', 'backlog-new',
  ]);
});

test('Waiting on others: the longest waiting first (who to nudge); undated last; equal ones keep their order', () => {
  const card = (key, pr) => ({ key, r: ATTENTION_RANK.theirs, within: within(null, pr, 'pr-ongoing') });
  const items = [card('3h', '2026-12-01T09:00:00Z'), card('undated-a', ''), card('9d', '2026-11-22T00:00:00Z'), card('1d', '2026-11-30T12:00:00Z'), card('undated-b', '')];


  assert.deepEqual(workbenchOrder(items, (i) => i.r, (i) => i.within).map((i) => i.key), ['9d', '1d', '3h', 'undated-a', 'undated-b']);
  assert.deepEqual(workbenchOrder(items, (i) => i.r).map((i) => i.key)[0], '3h', 'without withinOf: the order they came in');
});

// ── The design review's second round (2026-12-01) ──

test('Waiting on others: your own work first, the longest waiting first; what you reviewed after it, the latest first', () => {
  const card = (key, task, pr) => ({ key, r: ATTENTION_RANK.theirs, within: within(null, pr, task) });
  const items = [
    card('reviewed-43d', 'review-response', '2026-10-19T00:00:00Z'),
    card('mine-2d', 'pr-ongoing', '2026-11-29T00:00:00Z'),
    card('reviewed-1d', 'review-response', '2026-11-30T00:00:00Z'),
    card('docs-9d', 'docs-in-progress', '2026-11-22T00:00:00Z'),
  ];

  assert.deepEqual(workbenchOrder(items, (i) => i.r, (i) => i.within).map((i) => i.key), ['docs-9d', 'mine-2d', 'reviewed-1d', 'reviewed-43d']);
});

test('no more than three of one kind among a section\'s first cards; the rest after them, in order', () => {
  const kinds = ['r1', 'r2', 'r3', 'r4', 'r5', 'f1', 'c1', 'c2', 'b1'];
  const kindOf = (k) => ({ r: 0, f: 1, c: 2, b: 4 }[k[0]]);

  assert.deepEqual(spread(kinds, 6, kindOf), ['r1', 'r2', 'r3', 'f1', 'c1', 'c2', 'r4', 'r5', 'b1']);
  assert.deepEqual(spread(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'], 6, kindOf), ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'], 'one kind: filled from the rest');
  assert.deepEqual(spread(kinds, Infinity, kindOf), kinds, 'a section never folded is not spread');
  assert.deepEqual(spread(kinds, 6), kinds, 'without kinds');
  const [mine] = workbenchSections(kinds.map((key) => ({ key })), () => ATTENTION_RANK.mine, {}, (i) => kindOf(i.key));

  assert.deepEqual(mine.shown.map((i) => i.key), ['r1', 'r2', 'r3', 'f1', 'c1', 'c2']);
});

test('an epic is a plan: as late as work not started', () => {
  assert.equal(workbenchEpic({ title: '#12 [EPIC] Configurable dashboards' }), true);
  assert.equal(workbenchEpic({ labels: ['kind/epic'] }), true);
  assert.equal(workbenchEpic({ data: { issue: { labels: [{ name: 'Epic' }] } } }), true);
  assert.equal(workbenchEpic({ title: 'Fix the epic-sized bug', labels: ['kind/bug'] }), false);
  assert.equal(workbenchWithin({ task: 'issue-in-progress', epic: true }, NOW).kind, 4);
});
