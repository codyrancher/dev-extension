// A developer workspace's Approved stage (stage-derive.mjs, stage-actions.ts, workspace-rail.ts): approved and merged
// were one stage, `merged` labelled "Approved", so the stepper read Merged while the pull request was still open, the
// actions were Merged's, and every automation waiting on `stage.changed` to `merged` ran on the approval.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fixWork, FIX_ORDER } from '../stage-derive.mjs';
import { myWorkReadPath } from '../dev-api/my-work-queue.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const pr = (meta) => ({ meta: { number: 7, state: 'OPEN', ...meta }, reviews: [], threads: [], discussion: [], reviewComments: [] });

test('approved is its own stage, between Feedback and Merged; merged and closed stay on Merged', () => {
  assert.deepEqual(fixWork(pr({ approved: true }), 'none'), { label: 'ready to merge', tone: 'green', stage: 'approved' });
  assert.equal(fixWork(pr({ approved: true, merged: true }), 'none').stage, 'merged');
  assert.deepEqual(fixWork(pr({ state: 'CLOSED' }), 'none'), {
    label: '', tone: 'muted', stage: 'merged', stageLabel: 'Closed',
  });
  assert.deepEqual(FIX_ORDER.slice(-3), ['feedback', 'approved', 'merged']);
  assert.match(read('workspace-rail.ts'), /export const FIX_STEPS: RailStep\[\] = \['assess', 'code', 'draft', 'review', 'feedback', 'approved', 'merged'\]/);
  assert.match(read('workspace-status.ts'), /export type FixStage = 'assess' \| 'code' \| 'draft' \| 'review' \| 'feedback' \| 'approved' \| 'merged';/);
});

test('Approved offers Merge and Restart CI; Merged offers neither, and a closed one says Closed', () => {
  const actions = read('stage-actions.ts');
  const approved = actions.slice(actions.indexOf("    case 'approved':\n      // Approved and not merged"), actions.indexOf("    case 'merged':"));
  const merged = actions.slice(actions.indexOf("    case 'merged':"), actions.indexOf('  if (s.kind === \'review\') {'));

  assert.match(approved, /primary: \{ label: 'Squash and merge', run: 'merge', arg: 'merge' \}, tools: \[\{ label: 'Merge', run: 'merge', arg: 'merge-commit' \}, RESTART_CI\]/);
  assert.match(actions, /const RESTART_CI: StageButton = \{ label: 'Re-run failed checks', run: 'rerunCi', title: 'Run the failed jobs of every workflow run behind a failing check again' \};/);
  assert.match(merged, /headline: s\.stageLabel === 'Closed' \? 'Closed' : 'Merged'/);
  assert.match(merged, /primary: null, tools: \[\{ label: 'Delete the workspace', run: 'remove' \}\]/);
  assert.doesNotMatch(merged, /Approved|run: 'merge'/);
  assert.match(read('components/WorkspaceRail.vue'), /async rerunCi\(\) \{\n\s+const pr = this\.status\?\.pr;/);
});

test('Restart CI reruns the runs behind the failing checks; an approval\'s words are a read dev-api allows', () => {
  const reviews = read('reviews.ts');

  // dev-api's rerun since 2026-11-20 (ci-flakes.mjs), the one the agents' CI watch shares.
  assert.match(reviews, /export async function rerunPrCi\(num: number, repo: string\): Promise<number> \{[^}]*const done = await api\(prPath\(repo, num, '\/ci\/rerun'\), \{ method: 'POST', body: '\{\}' \}\);/);
  assert.equal(myWorkReadPath('/repos/rancher/dashboard/pulls/19883/reviews?per_page=100'), '/repos/rancher/dashboard/pulls/19883/reviews?per_page=100');
  assert.equal(myWorkReadPath('/repos/rancher/dashboard/pulls/19883/reviews/1/comments'), '', 'only the list');
});

test('For review shows the CI and the approval, and an approved fix lets its dev server go like a merged one', () => {
  const rail = read('components/WorkspaceRail.vue');

  // ── workspace design (2026-11-27) ── the review links are WorkspaceLinks, fed the rail's chips.
  const links = read('components/WorkspaceLinks.vue');

  assert.match(links, /data-testid="dev-for-review-ci"/);
  assert.match(links, /data-testid="dev-for-review-approval"/);
  assert.match(rail, /:ci="forReviewCi"\n\s*:approval="approvalChip"/);
  // With a Pull request link, Your threads and the CI chip are its view's Conversation and Checks tab.
  assert.match(rail, /forReviewCi\(\) \{\n\s+return this\.forReviewHasPr \? null : this\.ciChip;/);
  // With a pull request, what its view covers is left out of the links, and the Pull request link counts it all.
  assert.match(rail, /\.filter\(\(section\) => !PR_VIEW_SECTIONS\.includes\(section\.id\)\)\n\s+\.map\(\(section\) => \(section\.id === 'pull-request' \? \{ \.\.\.section, attention: section\.covered \|\| undefined \} : section\)\);/);
  assert.match(rail, /label: `Checks \$\{ ci\.failing \} failing\$\{ read\?\.flakesOnly \? ' · known flake' : '' \}`,\n\s+badge: `\$\{ ci\.failing \} failing\$\{ read\?\.flakesOnly \? ' · flake' : '' \}`,\n\s+tone:  'error',/);
  assert.match(rail, /return this\.isOwner && this\.status\?\.kind === 'fix' && \['review', 'approved', 'merged'\]\.includes\(this\.status\?\.stage\);/);
  assert.match(rail, /!this\.devServer\.running \|\| !this\.idleStage\)/);
});

test('a hover card shuts on a scroll outside it, rather than riding along with the list', () => {
  const card = read('components/HoverCard.vue');

  assert.match(card, /window\.addEventListener\('scroll', this\.dropOnScroll, \{ capture: true, passive: true \}\);/);
  assert.match(card, /if \(panel && event\.target instanceof Node && panel\.contains\(event\.target\)\) \{\n\s+return;\n\s+\}\n\s+this\.\$emit\('drop'\);/);
  assert.match(card, /window\.removeEventListener\('scroll', this\.dropOnScroll, \{ capture: true \}\);/);
});

test('a review has the same two steps: Approved while the author merges, then Merged', async () => {
  const { reviewWork, REVIEW_ORDER } = await import('../stage-derive.mjs');
  const review = (meta, reviews = []) => ({ meta: { number: 8, state: 'OPEN', author: 'dev', ...meta }, reviews, localComments: [], threads: [], discussion: [], reviewComments: [], viewer: 'me' });

  assert.equal(reviewWork(review({}, [{ author: 'me', state: 'APPROVED', submittedAt: '2026-11-18T10:00:00Z' }]), 'idle').stage, 'approved');
  assert.equal(reviewWork(review({ merged: true, approved: true }), 'idle').stage, 'merged');
  assert.deepEqual(REVIEW_ORDER.slice(-2), ['approved', 'merged']);

  const actions = read('stage-actions.ts');
  const review2 = actions.slice(actions.indexOf("  if (s.kind === 'review') {"));

  assert.match(review2, /case 'approved':[\s\S]*?headline: 'Approved', detail: 'Your review is done and the author merges/);
  assert.match(review2, /case 'merged':[\s\S]*?headline: 'Merged', detail: 'Nothing is waiting on you\./);
  assert.doesNotMatch(review2, /s\.label === 'Merged'/);
});

test('Restart CI from In review on: In review and Feedback have it as well as Approved (2026-11-19)', () => {
  const actions = read('stage-actions.ts');
  const fix = actions.slice(actions.indexOf("    case 'review':\n      return {\n        headline: 'Waiting for a reviewer'"), actions.indexOf("    case 'merged':"));

  assert.equal((fix.match(/tools: \[(?:\{[^}]*\}, )?RESTART_CI\]/g) || []).length, 3, 'In review, Feedback and Approved');
  assert.match(fix, /primary: null, tools: \[RESTART_CI\]/);
  assert.match(fix, /case 'feedback':[\s\S]*?primary: null, tools: \[RESTART_CI\]/);
  // And a draft's (2026-11-20): its CI runs as well, and red is what keeps it from being marked ready.
  assert.match(actions, /primary: \{ label: 'Mark ready for review', run: 'markReady' \}, tools: \[\{ label: 'Request reviewers…', run: 'openAddReviewer' \}, RESTART_CI\]/);
});
