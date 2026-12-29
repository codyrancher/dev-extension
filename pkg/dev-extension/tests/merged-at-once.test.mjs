// The designer, 2026-12-29: a pull request that was just merged goes out of "My pull requests" at once. The queue is
// read again only when GitHub says something changed, and until then its row still offered "Squash and merge".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { homeDataRig } from './home-data-rig.mjs';
import { noteMerged, markMerged, queueWithMerged } from '../merged-prs.mjs';
import { prRows } from '../row-actions.mjs';
import { mineItems, reviewingItems, dependabotItems } from '../next-up.mjs';
import { openPrsByIssue } from '../link-rules.mjs';

const pr = (number, extra = {}) => ({
  repo: 'Example/First', number, key: `example/first#${ number }`, title: `Change ${ number }`, author: 'dev', state: 'OPEN', approved: true, mergeState: 'CLEAN', checks: { total: 2, failing: 0, pending: 0 }, reviewers: [], reviews: [], body: 'x'.repeat(80), ...extra,
});
const work = () => ({
  mine: [pr(11, { body: `Fixes #90 ${ 'x'.repeat(80) }`, issue: { number: 90 } }), pr(12)], reviewing: [pr(13, { author: 'a-writer', reviewRequested: true, fresh: true })], assignedPrs: [], issues: [],
});

test('merged from this page, it leaves the list and My Work at once, and a queue read before GitHub said so can\'t bring it back', async() => {
  const { home, takeQueue } = await homeDataRig();
  const numbers = () => prRows(home.queue.work, { source: 'mine' }).map((row) => row.number);

  takeQueue({ standing: { state: 'fresh' }, work: work() });
  assert.deepEqual(numbers().sort(), [11, 12]);
  const issues = JSON.stringify(Object.keys(openPrsByIssue(home.queue.work.mine)));

  noteMerged('example/first', 11);
  assert.deepEqual(numbers(), [12]);
  assert.deepEqual([...new Set(mineItems(home.queue.work.mine).map((item) => item.subject))], ['example/first#12'], 'no card of it either');
  assert.equal(JSON.stringify(Object.keys(openPrsByIssue(home.queue.work.mine))), issues, 'the issue it closes is not started over');
  takeQueue({ standing: { state: 'fresh' }, work: work() });
  assert.deepEqual(numbers(), [12]);
});

test('somebody else\'s and a bump go the same way, by the repository and the number', () => {
  noteMerged('example/first', 13);
  const after = queueWithMerged(work());

  assert.deepEqual(prRows(after, { source: 'review' }), []);
  assert.deepEqual(reviewingItems(after.reviewing), []);
  const bumps = markMerged([{ number: 13 }, { number: 14 }], 'example/first');

  assert.deepEqual(dependabotItems({ prs: bumps, repo: 'example/first' }).map((item) => item.number), [14]);
  assert.deepEqual(markMerged([{ number: 13 }], 'example/other'), [{ number: 13 }], 'the same number in another repository stays');
  assert.equal(queueWithMerged(null), null);
});

test('every merge says so, and so does GitHub\'s answer that it was merged already', () => {
  const reviews = fs.readFileSync(new URL('../reviews.ts', import.meta.url), 'utf8');

  assert.match(reviews, /const done = await work\(\);\n\n\s+noteMerged\(repo, num\);/, 'only once the merge succeeded');
  assert.match(reviews, /if \(meta\.merged\) \{\n\s+noteMerged\(repo, num\);\n\s+\}\n\s+throw/);
});
