// The Workbench's order (workbench-order.mjs): the sidebar's ranks, for cards with a workspace and without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TONE_RANK, workbenchRank, workbenchOrder, WORKBENCH_SECTIONS, workbenchSections, workbenchWithin,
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

  assert.deepEqual([waiting.task, waiting.why, nextUpKindOf(waiting)], ['pr-ongoing', 'Waiting for @octo-reviewer', 'development']);
  assert.equal(nextUpTone(waiting).tone, 'waiting');
  assert.equal(mineItems([pr({ checks: { failing: 0, pending: 3, total: 49 } })])[0].why, 'Waiting for @octo-reviewer · 3 checks running');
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
  assert.deepEqual(WORKBENCH_SECTIONS.map((s) => s.title), ['Agents asking you', 'Your turn', 'Waiting on others', 'In progress', 'Ready to wrap up']);
});

// ── Inside a section: a milestone due soon first, then any milestone, then none; each by its last change (2026-12-01) ──

const NOW = Date.parse('2026-12-01T12:00:00Z');
const ms = (title, due = '') => ({ title, url: '', due, none: 'No milestone' });
const at = (pr, issue = '') => [issue && { kind: 'issue', updatedAt: issue }, pr && { kind: 'pr', updatedAt: pr }].filter(Boolean);

test('the order inside a section: due soon (red or amber), then any milestone, then none', () => {
  assert.deepEqual(workbenchWithin(ms('v1.10.0', '2026-12-10T00:00:00Z'), at('2026-11-01T00:00:00Z'), NOW), { bucket: 0, due: Date.parse('2026-12-10T00:00:00Z'), updated: Date.parse('2026-11-01T00:00:00Z') });
  assert.equal(workbenchWithin(ms('v1.9.0', '2026-11-20T00:00:00Z'), [], NOW).bucket, 0, 'overdue');
  assert.equal(workbenchWithin(ms('v1.14.0', '2027-01-22T00:00:00Z'), [], NOW).bucket, 1, 'due, not soon: a milestone like any other');
  assert.equal(workbenchWithin(ms('v2.17.0'), [], NOW).bucket, 1);
  assert.equal(workbenchWithin({ title: 'v2.14.1', url: '', due: '', none: 'No fix version' }, [], NOW).bucket, 1, 'a Jira fix version');
  assert.equal(workbenchWithin(ms(''), [], NOW).bucket, 2);
  assert.equal(workbenchWithin(null, [], NOW).bucket, 2);
  assert.equal(workbenchWithin(null, at('2026-11-30T00:00:00Z', '2026-11-29T00:00:00Z'), NOW).updated, Date.parse('2026-11-30T00:00:00Z'), 'the pull request\'s date, as the card says');
  assert.equal(workbenchWithin(null, at('', '2026-11-29T00:00:00Z'), NOW).updated, Date.parse('2026-11-29T00:00:00Z'), 'else the issue\'s');
});

test('ranks first; inside a rank by milestone, then the most recent change; equal ones keep their order', () => {
  const card = (key, r, milestone, pr) => ({ key, r, within: workbenchWithin(milestone, at(pr), NOW) });
  const items = [
    card('none-old', 2, null, '2026-10-01T00:00:00Z'),
    card('v217-old', 2, ms('v2.17.0'), '2026-11-01T00:00:00Z'),
    card('theirs', 3, ms('v1.10.0', '2026-12-05T00:00:00Z'), '2026-11-30T00:00:00Z'),
    card('none-new', 2, null, '2026-11-30T00:00:00Z'),
    card('due-later', 2, ms('v1.10.0', '2026-12-12T00:00:00Z'), '2026-09-01T00:00:00Z'),
    card('v217-new', 2, ms('v2.17.0'), '2026-11-28T00:00:00Z'),
    card('due-first', 2, ms('v1.9.1', '2026-12-03T00:00:00Z'), '2026-08-01T00:00:00Z'),
    card('same-a', 2, null, ''),
    card('same-b', 2, null, ''),
  ];

  assert.deepEqual(workbenchOrder(items, (i) => i.r, (i) => i.within).map((i) => i.key), [
    'due-first', 'due-later', 'v217-new', 'v217-old', 'none-new', 'none-old', 'same-a', 'same-b', 'theirs',
  ]);
  assert.deepEqual(workbenchOrder(items, (i) => i.r).map((i) => i.key).slice(0, 2), ['none-old', 'v217-old'], 'without withinOf: the order they came in');
});
