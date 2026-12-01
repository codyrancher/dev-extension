// The Workbench's order (workbench-order.mjs): the sidebar's ranks, for cards with a workspace and without.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TONE_RANK, workbenchRank, workbenchOrder } from '../workbench-order.mjs';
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
