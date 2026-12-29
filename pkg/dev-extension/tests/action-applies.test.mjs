// Only the actions that make sense now (the person, 2026-11-29: "Only show actions if they make sense given the
// context. If CI is passing, don't show restart ci."). One rule, action-applies.mjs, read by the workspace's actions
// row (stage-facts.mjs, WorkspaceRail.vue), the pull request view's header (pr-view.mjs) and Next up (next-up.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  actionApplies, applicableAction, ciStateOf, mostLikely, actionKind,
} from '../action-applies.mjs';
import { stageFacts } from '../stage-facts.mjs';
import { prFace, prMenu, reviewerStates, rerequestEligible } from '../components/pr/pr-view.mjs';
import { mineItems } from '../next-up.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
// The stage's own Restart CI, as stage-actions.ts writes it.
const RESTART_CI = Function(`return ${ read('stage-actions.ts').match(/const RESTART_CI: StageButton = (\{[^;]+\});/)[1] }`)();
const ADD_REVIEWER = { label: 'Add reviewer', run: 'openAddReviewer' };
const MERGE = { label: 'Merge', run: 'merge' };
const MARK_READY = { label: 'Mark ready for review', run: 'markReady' };
const open = (facts = {}) => ({ pr: 7, open: true, ...facts });
const runs = (action) => (action ? [action.primary?.run || null, ...action.tools.map((b) => b.run)] : null);

test('CI as one word: failing, running, passing, none (no checks) and unknown (not read)', () => {
  assert.equal(ciStateOf(undefined), '');
  assert.equal(ciStateOf(null), 'none');
  assert.equal(ciStateOf({ failing: 0, pending: 0, total: 0 }), 'none');
  assert.equal(ciStateOf({ failing: 2, pending: 1, total: 9 }), 'failing');
  assert.equal(ciStateOf({ failing: 0, pending: 3, total: 9 }), 'running');
  assert.equal(ciStateOf({ failing: 0, pending: 0, total: 9 }), 'passing');
});

test('Restart CI: only on a failed or cancelled CI, never passing, running or not read yet', () => {
  for (const id of ['rerunCi', 'rerun-failed']) {
    assert.equal(actionKind(id), 'restart-ci');
    assert.equal(actionApplies(id, open({ ci: 'failing' })), true, 'CI failed');
    assert.equal(actionApplies(id, open({ ci: 'passing' })), false, 'CI passing');
    assert.equal(actionApplies(id, open({ ci: 'running' })), false, 'CI running');
    assert.equal(actionApplies(id, open({ ci: 'none' })), false, 'no checks');
    assert.equal(actionApplies(id, open({ ci: 'passing', cancelled: 1 })), true, 'a cancelled check');
    assert.equal(actionApplies(id, { pr: 7, ci: '' }), false, 'CI not read yet');
    assert.equal(actionApplies(id, open({ open: false, ci: 'failing' })), false, 'merged or closed');
  }
  assert.equal(actionApplies('fix-ci', open({ ci: 'failing' })), true);
  assert.equal(actionApplies('fix-ci', open({ ci: 'passing' })), false);
});

test('Mark ready: only a draft whose checks pass', () => {
  assert.equal(actionApplies('markReady', open({ draft: true, ci: 'passing' })), true);
  assert.equal(actionApplies('markReady', open({ draft: true, ci: 'none' })), true, 'a repository with no CI');
  assert.equal(actionApplies('markReady', open({ draft: true, ci: 'failing' })), false);
  assert.equal(actionApplies('markReady', open({ draft: true, ci: 'running' })), false);
  assert.equal(actionApplies('markReady', open({ draft: true, ci: '' })), false);
  assert.equal(actionApplies('markReady', open({ draft: false, ci: 'passing' })), false);
});

test('Request reviewers: nobody asked, or somebody to ask again; Re-request: somebody to ask again', () => {
  assert.equal(actionApplies('openAddReviewer', open({ asked: 0, again: 0 })), true);
  assert.equal(actionApplies('openAddReviewer', open({ asked: 1, again: 0 })), false);
  assert.equal(actionApplies('openAddReviewer', open({ asked: 1, again: 1 })), true);
  assert.equal(actionApplies('rerequest', open({ asked: 0, again: 0 })), false);
  assert.equal(actionApplies('rerequest', open({ asked: 0, again: 2 })), true);
});

test('Merge: approved, clean and green, never a draft', () => {
  const ready = open({
    approved: true, merge: 'clean', ci: 'passing', draft: false,
  });

  assert.equal(actionApplies('merge', ready), true);
  assert.equal(actionApplies('merge', { ...ready, merge: 'has_hooks' }), true);
  for (const [why, facts] of [
    ['not approved', { ...ready, approved: false }],
    ['blocked', { ...ready, merge: 'blocked' }],
    ['behind', { ...ready, merge: 'behind' }],
    ['mergeability not read', { ...ready, merge: '' }],
    ['CI failing', { ...ready, ci: 'failing' }],
    ['CI running', { ...ready, ci: 'running' }],
    ['a draft', { ...ready, draft: true }],
    ['merged', { ...ready, open: false }],
  ]) {
    assert.equal(actionApplies('merge', facts), false, why);
  }
});

test('every other stage action has its condition', () => {
  // Feedback: only with some waiting on the author.
  assert.equal(actionApplies('my-pr-address-feedback', open({ feedback: 2 })), true);
  assert.equal(actionApplies('answerFeedback', open({ feedback: 0 })), false);
  // Branch state.
  assert.equal(actionApplies('update-branch', open({ merge: 'behind' })), true);
  assert.equal(actionApplies('update-branch', open({ merge: 'clean' })), false);
  assert.equal(actionApplies('resolve-conflicts', open({ merge: 'dirty' })), true);
  assert.equal(actionApplies('resolve-conflicts', open({ merge: 'blocked' })), false);
  // Before a pull request: start the fix, open the pull request; after one, neither.
  for (const id of ['startFix', 'openPr']) {
    assert.equal(actionApplies(id, { pr: 0 }), true, id);
    assert.equal(actionApplies(id, open()), false, id);
  }
  // A review: not started again while a pass runs.
  assert.equal(actionApplies('startReview', open({ running: false })), true);
  assert.equal(actionApplies('startReview', open({ running: true })), false);
  assert.equal(actionApplies('startReview', open({ reviewed: true })), false, 'already reviewed: the new commits, not a fresh review');
  // The new commits: only after the person's review, with commits or an answer since, and no pass running.
  assert.equal(actionApplies('reviewAgain', open({ reviewed: true, newCommits: 2 })), true);
  assert.equal(actionApplies('reviewAgain', open({ reviewed: true, responded: true })), true);
  assert.equal(actionApplies('reviewAgain', open({ reviewed: true, newCommits: 0 })), false);
  assert.equal(actionApplies('reviewAgain', open({ reviewed: false, newCommits: 3 })), false);
  assert.equal(actionApplies('reviewAgain', open({ reviewed: true, newCommits: 3, running: true })), false);
  // Approve / Ship it: never on the person's own pull request, never once it is merged.
  assert.equal(actionApplies('openApprove', open()), true);
  assert.equal(actionApplies('openApprove', open({ own: true })), false);
  assert.equal(actionApplies('openApprove', open({ open: false })), false);
  // The findings' verdicts: only with findings to post.
  for (const id of ['requestChanges', 'shipWithComments', 'postComments']) {
    assert.equal(actionApplies(id, open({ findings: 3 })), true, id);
    assert.equal(actionApplies(id, open({ findings: 0 })), false, id);
  }
  assert.equal(actionApplies('send-replies', open({ replies: 1 })), true);
  assert.equal(actionApplies('send-replies', open({ replies: 0 })), false);
  // Reply to the agent: not while it is working. Deleting the workspace, and what no rule knows (a Jira move), stay.
  assert.equal(actionApplies('openTab', { agent: 'input' }), true);
  assert.equal(actionApplies('openTab', { agent: 'working' }), false);
  assert.equal(actionApplies('remove', {}), true);
  assert.equal(actionApplies('openTriage', {}), true);
});

test('a stage action: In review with CI passing offers nothing; failing, Restart CI', () => {
  const review = { headline: 'Waiting for a reviewer', detail: '', primary: null, tools: [RESTART_CI] };
  const passing = applicableAction(review, open({ ci: 'passing' }));

  assert.equal(passing.primary, null);
  assert.deepEqual(passing.tools, [], 'nothing applicable: no split button, not an empty or disabled one');
  assert.deepEqual(runs(applicableAction(review, open({ ci: 'running' }))), [null]);
  assert.deepEqual(runs(applicableAction(review, open({ ci: 'failing' }))), [null, 'rerunCi']);
  assert.equal(applicableAction(null, {}), null);
});

test('a stage whose own press does not apply: the likeliest of what is left is the face, never one that does not apply', () => {
  const approved = { primary: MERGE, tools: [RESTART_CI] };

  assert.deepEqual(runs(applicableAction(approved, open({
    approved: true, merge: 'clean', ci: 'passing',
  }))), ['merge'], 'green: Merge alone');
  assert.deepEqual(runs(applicableAction(approved, open({
    approved: true, merge: 'unstable', ci: 'failing',
  }))), ['rerunCi'], 'red: Restart CI takes the face');
  assert.deepEqual(runs(applicableAction(approved, open({
    approved: true, merge: 'clean', ci: 'running',
  }))), [null], 'running: nothing yet');
  // A draft with red CI: Restart CI before Add reviewer.
  const draft = { primary: MARK_READY, tools: [ADD_REVIEWER, RESTART_CI] };

  assert.deepEqual(runs(applicableAction(draft, open({
    draft: true, ci: 'failing', asked: 0,
  }))), ['rerunCi', 'openAddReviewer']);
  assert.deepEqual(runs(applicableAction(draft, open({
    draft: true, ci: 'passing', asked: 0,
  }))), ['markReady', 'openAddReviewer']);
  assert.deepEqual(runs(applicableAction(draft, open({
    draft: true, ci: 'passing', asked: 1,
  }))), ['markReady']);
  assert.equal(mostLikely([]), null);
  assert.equal(mostLikely([{ run: 'remove' }, { run: 'openTriage' }]).run, 'remove');
});

// A fix waiting for its reviewer, as lte-issue-14099 / rancher/dashboard#19929 read on 2026-11-29.
const STATUS = {
  kind: 'fix', stage: 'review', pr: 19929, label: 'waiting for a reviewer', tone: 'waiting', agent: 'idle', reviewed: false,
};
const DETAIL = {
  meta: {
    author: 'dev', state: 'OPEN', draft: false, approved: false, reviewers: ['reviewer-one'], mergeableState: 'blocked', ci: {
      pending: 0, failing: 0, total: 48, failingUrl: null,
    },
  },
  reviews: [], threads: [], discussion: [], reviewComments: [], commits: [],
};

test('the rail\'s facts: a fix in review with CI passing has nothing to press, and one with CI failing has Restart CI', () => {
  const review = { primary: null, tools: [RESTART_CI] };
  const facts = stageFacts({ status: STATUS, detail: DETAIL, viewer: 'dev' });

  assert.deepEqual([facts.open, facts.ci, facts.asked, facts.again, facts.feedback, facts.own], [true, 'passing', 1, 0, 0, true]);
  assert.deepEqual(applicableAction(review, facts).tools, []);
  const red = stageFacts({ status: STATUS, detail: { ...DETAIL, meta: { ...DETAIL.meta, ci: { pending: 0, failing: 1, total: 39 } } } });

  assert.deepEqual(runs(applicableAction(review, red)), [null, 'rerunCi']);
  // Before the store has the pull request: nothing that needs it, except what the status says.
  assert.deepEqual(applicableAction(review, stageFacts({ status: STATUS })).tools, []);
  assert.deepEqual(runs(applicableAction(review, stageFacts({ status: { ...STATUS, label: 'CI 2 failing' } }))), [null, 'rerunCi']);
  assert.equal(stageFacts({ status: { ...STATUS, stage: 'feedback' } }).feedback, 1);
});

test('the rail\'s facts read feedback, reviewers and findings as the stage does', () => {
  const detail = {
    ...DETAIL,
    meta: { ...DETAIL.meta, reviewers: [] },
    reviews: [{ author: 'reviewer-one', state: 'CHANGES_REQUESTED', submittedAt: '2026-11-20T00:00:00Z' }],
    threads: [{ resolved: false, lastAuthor: 'reviewer-one' }],
  };
  const facts = stageFacts({ status: { ...STATUS, stage: 'feedback' }, detail });

  assert.deepEqual([facts.asked, facts.again, facts.feedback], [0, 1, 2]);
  assert.equal(actionApplies('my-pr-address-feedback', facts), true);
  assert.equal(actionApplies('openAddReviewer', facts), true);
  // A review's findings: the count the page drew, else the status's reading.
  const findings = { kind: 'review', stage: 'findings', pr: 5, label: 'read the agent\'s findings' };

  assert.equal(stageFacts({ status: findings }).findings, 1);
  assert.equal(stageFacts({ status: { ...findings, label: 'nothing left to review' } }).findings, 0);
  assert.equal(stageFacts({ status: findings, findings: 4 }).findings, 4);
  // A pass under way.
  assert.equal(stageFacts({ status: { ...findings, stage: 'agent', agent: 'working' } }).running, true);
});

test('the rail asks the rule for its stage actions and its skills, and draws no split button with none', () => {
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /return withDelete\(applicableAction\(stageAction\(s, stage, this\.issue, docsWorkIssueOf\(this\.workspace\), this\.actionFacts\.docsPr, this\.prDetail \? this\.actionFacts : null\), this\.actionFacts\)\);/);
  assert.match(rail, /skillsFor\(this\.status\.kind, this\.shown\)\.filter\(\(b\) => actionApplies\(b\.skill, this\.actionFacts\)\)/);
  assert.match(rail, /return stageFacts\(\{\n\s+status: this\.status, detail: this\.prDetail, viewer: this\.ghLogin, findings: this\.findingCount, drafted: this\.draftedReplies, repo: this\.repo,\n\s+\}\);/);
  // An empty row has no lead; the button is the registry's (action-registry.mjs), and one with nothing that can run now
  // draws nothing (one the person emptied is Edit actions… alone).
  assert.match(rail, /if \(!row\.length\) \{\n\s+return \{ lead: null, rest: \[\] \};/);
  assert.match(rail, /return !!this\.railButton && \(this\.railButton\.items\.length > 0 \|\| this\.railButton\.empty\);/);
  assert.match(rail, /v-if="railShown && steps\.length"/);
});

test('the pull request view\'s header agrees: no Re-run on a passing CI, Mark ready only on a green draft', () => {
  const meta = {
    author: 'me', state: 'OPEN', url: 'https://github.com/o/r/pull/1', reviewers: ['x'], approvedBy: [],
  };
  const reviewers = reviewerStates(meta, []);
  const own = {
    own: true, hosted: true, viewer: 'me', reviewers, eligible: rerequestEligible(reviewers, 'me'), everReviewed: false,
  };
  const ids = (state) => [prFace(state).id, ...prMenu(state).filter((r) => !r.divider).map((r) => r.id)];
  const passing = { ...own, meta: { ...meta, ci: { failing: 0, pending: 0, total: 9 } } };
  const failing = { ...own, meta: { ...meta, ci: { failing: 2, pending: 0, total: 9 } } };

  assert.ok(!ids(passing).includes('rerun-failed') && !ids(passing).includes('fix-ci'));
  assert.ok(ids(failing).includes('rerun-failed') && ids(failing).includes('fix-ci'));
  // A draft: Mark ready while its checks pass, not while they fail or run.
  const draft = (ci) => ({ ...own, meta: { ...meta, draft: true, ci } });

  assert.equal(prFace(draft({ failing: 0, pending: 0, total: 9 })).id, 'ready');
  assert.ok(!ids(draft({ failing: 1, pending: 0, total: 9 })).includes('ready'));
  assert.equal(prFace(draft({ failing: 1, pending: 0, total: 9 })).id, 'fix-ci');
  assert.equal(prFace({ ...draft({ failing: 1, pending: 0, total: 9 }), hosted: false }).id, 'see-checks', 'no agent without a workspace');
  assert.ok(!ids(draft({ failing: 0, pending: 4, total: 9 })).includes('ready'));
  // Nobody to ask again: no "Send and re-request".
  const sent = { ...passing, replies: { all: 2, good: 2 } };

  assert.ok(!ids(sent).includes('send-rerequest'));
});

test('Next up agrees: a running draft is not "Draft is green", an approved PR GitHub blocks is not "Merge"', () => {
  const tasks = (pr) => mineItems([{
    repo: 'rancher/dashboard', number: 3, title: 't', reviewers: ['x'], body: 'x'.repeat(50), ...pr,
  }]).map((i) => i.task);

  assert.ok(tasks({ draft: true, checks: { failing: 0, pending: 0, total: 4 } }).includes('draft-green'));
  assert.ok(!tasks({ draft: true, checks: { failing: 0, pending: 2, total: 4 } }).includes('draft-green'));
  const approved = {
    approved: true, reviewDecision: 'APPROVED', checks: { failing: 0, pending: 0, total: 4 },
  };

  assert.ok(tasks({ ...approved, mergeState: 'CLEAN' }).includes('merge'));
  assert.ok(!tasks({ ...approved, mergeState: 'BLOCKED' }).includes('merge'));
  assert.ok(!tasks({ ...approved, mergeState: 'CLEAN', checks: { failing: 1, pending: 0, total: 4 } }).includes('merge'));
  assert.ok(tasks({ checks: { failing: 1, pending: 0, total: 4 } }).includes('pr-red'));
  assert.ok(!tasks({ checks: { failing: 0, pending: 0, total: 4 } }).includes('pr-red'));
});
