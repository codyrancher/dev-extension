// What the pull request view offers once a reviewer who asked for changes has been asked to look again: their changes
// are no longer the author's to address, and are still a reason not to merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { prFace, prMenu, viewFacts, reviewerStates, rerequestEligible } from '../components/pr/pr-view.mjs';
import { stageFacts } from '../stage-facts.mjs';

const at = (day) => `2026-11-0${ day }T00:00:00Z`;
const reviews = [
  { author: 'reviewer-one', state: 'CHANGES_REQUESTED', submittedAt: at(1) }, { author: 'reviewer-two', state: 'APPROVED', submittedAt: at(2) },
];

function own(asked) {
  const meta = {
    author: 'me', state: 'OPEN', url: 'https://github.com/o/r/pull/1', ci: {}, reviewers: asked, approvedBy: ['reviewer-two'], approved: false, mergeableState: 'clean',
  };
  const reviewers = reviewerStates(meta, reviews);

  return {
    own: true, hosted: true, viewer: 'me', meta, reviewers, eligible: rerequestEligible(reviewers, 'me'), everReviewed: true, needsYou: 0,
  };
}
const ids = (state) => [prFace(state), ...prMenu(state)].map((row) => row.id);

test('changes a reviewer asked for are the author\'s to address until that reviewer is asked again', () => {
  assert.ok(ids(own([])).includes('address-feedback'));
  assert.ok(!ids(own(['reviewer-one'])).includes('address-feedback'), 'nothing is left to address');
});

test('an approval does not offer the merge while another reviewer\'s changes stand or are being looked at again', () => {
  assert.ok(!ids(own([])).includes('merge'));
  assert.ok(!ids(own(['reviewer-one'])).includes('merge'));
  assert.ok(ids({ ...own([]), reviewers: reviewerStates(own([]).meta, reviews.slice(1)), eligible: [] }).includes('merge'), 'with only the approval it does');
});

test('the view and the workspace\'s actions row read the same feedback and the same approval', () => {
  for (const asked of [[], ['reviewer-one']]) {
    const state = own(asked);
    const row = stageFacts({ status: { kind: 'fix', stage: 'review', pr: 1 }, detail: { meta: state.meta, reviews, threads: [], discussion: [], reviewComments: [] }, viewer: 'me' });
    const view = viewFacts(state);

    assert.deepEqual([view.feedback, view.approved, view.asked, view.again], [row.feedback, row.approved, row.asked, row.again]);
  }
});

test('what waits on the person comes before the agent at work, except the commits it is already at', () => {
  const theirs = {
    own: false, hosted: true, viewer: 'me', meta: { author: 'dev', state: 'OPEN', url: 'https://github.com/o/r/pull/1', ci: {} }, reviewers: [], myReview: { state: 'COMMENTED' }, since: { shas: ['a'] }, filed: true, runActive: true, runShown: true, runExists: true,
  };

  assert.equal(prFace(theirs).label, 'See the new commits');
  assert.ok(ids(theirs).includes('hide-agent'), 'the agent is still in the caret');
  assert.equal(prFace({ ...theirs, runOnNewCommits: true }).label, 'Hide the agent', 'a second pass over the same commits is not started');
  assert.equal(prFace({ ...theirs, runOnNewCommits: true, needsYou: 2 }).label, 'Read the replies');
  assert.equal(prFace({ ...theirs, since: { shas: [] }, replies: { all: 1, good: 1 } }).label, 'Hide the agent', 'nothing is sent while it is at work');
});

test('on the Checks tab the button is what to do about the failing checks, not the way to them', () => {
  const red = { ...own([]), meta: { ...own([]).meta, ci: { total: 3, failing: 1 } } };

  assert.equal(prFace(red).id, 'see-checks');
  assert.deepEqual([prFace({ ...red, onChecks: true }).label, prFace({ ...red, onChecks: true }).variant], ['Fix checks with the agent', 'primary']);
  assert.deepEqual(prMenu({ ...red, onChecks: true }).filter((r) => ['fix-ci', 'see-checks'].includes(r.id)), [], 'said once');
  assert.equal(prFace({ ...red, onChecks: true, hosted: false }).id, 'see-checks', 'no workspace to fix them in');
});
