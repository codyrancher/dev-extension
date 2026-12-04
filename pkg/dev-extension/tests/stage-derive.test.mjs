// A workspace's stage, worked out once for the dashboard and dev-api alike.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  reviewWork, fixWork, toDerived, reconcileRecord, displayOf, activityTimes, stageInputs, isFixWorkspace, basisOf, isBot,
} from '../stage-derive.mjs';
import { identityFromName, identityOf } from '../workspace-identity.mjs';

const ME = 'mona';
const T0 = '2026-11-01T10:00:00Z';
const T1 = '2026-11-02T10:00:00Z';

const pr = (over = {}) => ({
  meta: {
    number: 9, title: 'A fix', url: 'u', author: 'dev', state: 'OPEN', merged: false, approved: false, draft: false, reviewers: [], ...(over.meta || {}),
  },
  commits:        over.commits || [{ date: T0, login: 'dev' }],
  reviewComments: over.reviewComments || [],
  discussion:     over.discussion || [],
  reviews:        over.reviews || [],
  localComments:  over.localComments || [],
  run:            over.run || null,
  viewer:         ME,
  ...(over.threads ? { threads: over.threads } : {}),
});

test('names: a pull request, an issue, a SURE bug - and a PR number is not a Jira key', () => {
  // Since step 17 what a workspace is for is its labels; a name is read (TRANSITIONAL) by one rule.
  const numbers = (name) => {
    const { pr, issue, bug } = identityFromName(name);

    return { pr, issue, bug };
  };

  assert.deepEqual(numbers('lte-pr-19711'), { pr: 19711, issue: 0, bug: '' });
  assert.deepEqual(numbers('issue-42'), { pr: 0, issue: 42, bug: '' });
  assert.deepEqual(numbers('sure-123'), { pr: 0, issue: 0, bug: 'SURE-123' });
  assert.equal(isFixWorkspace(identityOf({ name: 'issue-42' })), true);
  assert.equal(isFixWorkspace(identityOf({ name: 'lte-pr-1' })), false);
  assert.equal(isFixWorkspace(identityOf({ name: 'scratch' }), 'developer'), true);
  // The labels decide, whatever the name: a fix labelled so is one, a review labelled so is not, and a
  // developer's role makes no review or bug a fix.
  assert.equal(isFixWorkspace({ kind: 'fix', issue: 7 }), true);
  assert.equal(isFixWorkspace({ kind: 'review', pr: 7 }, 'developer'), false);
  assert.equal(isFixWorkspace({ kind: 'bug', bug: 'SURE-1' }, 'developer'), false);
  assert.equal(isFixWorkspace({ kind: 'other' }), false);
});

test('a review: the agent at work, findings to go through, waiting, answered, approved', () => {
  assert.equal(reviewWork(pr({ run: { state: 'running' } }), 'working').stage, 'agent');
  assert.equal(reviewWork(pr({ localComments: [{ submitted_at: null }] }), 'idle').stage, 'findings');

  const reviewed = { reviews: [{ author: ME, state: 'COMMENTED', submittedAt: T0 }] };

  assert.equal(reviewWork(pr(reviewed), 'idle').stage, 'submitted');
  // A push is not an answer.
  assert.equal(reviewWork(pr({ ...reviewed, commits: [{ date: T1, login: 'dev' }] }), 'idle').stage, 'submitted');
  assert.equal(reviewWork(pr({ ...reviewed, discussion: [{ author: 'dev', createdAt: T1 }] }), 'idle').stage, 'response');
  assert.equal(reviewWork(pr({ ...reviewed, meta: { reviewers: [ME] } }), 'idle').label, 'asked you to look again');
  assert.equal(reviewWork(pr({ reviews: [{ author: ME, state: 'APPROVED', submittedAt: T0 }] }), 'idle').stage, 'approved');
  // Merged is a step of its own since 2026-11-19, not Approved labelled "Merged".
  assert.deepEqual(reviewWork(pr({ meta: { merged: true } }), 'idle'), { label: '', tone: 'green', stage: 'merged' });
});

test('a fix: assess and code before a PR, then draft, review, feedback, merged', () => {
  assert.equal(fixWork(null, 'working', false).stage, 'assess');
  assert.equal(fixWork(null, 'idle', true).stage, 'code');
  assert.equal(fixWork(null, 'idle', true).soft, true);
  assert.equal(fixWork(pr({ meta: { draft: true } }), 'idle').stage, 'draft');
  assert.equal(fixWork(pr(), 'idle').stage, 'review');
  assert.equal(fixWork(pr({ discussion: [{ author: 'reviewer', createdAt: T1 }] }), 'idle').stage, 'feedback');
  assert.equal(fixWork(pr({ meta: { merged: true } }), 'idle').stage, 'merged');
});

test('a fix\'s feedback: what is waiting on the author, and what a push does not answer', () => {
  const T2 = '2026-11-03T10:00:00Z';
  const stage = (over, agent = 'idle') => fixWork(pr(over), agent);
  const thread = (lastAuthor, resolved = false) => ({ resolved, lastAuthor });

  // A thread whose last word is the reviewer's is the author's to answer, and a push does not answer it:
  // that is the case that read "In review" before (lte-issue-7468, 2026-11-12).
  assert.equal(stage({ threads: [thread('reviewer')], commits: [{ date: T2, login: 'dev' }] }).stage, 'feedback');
  assert.equal(stage({ threads: [thread('reviewer'), thread('reviewer')] }).label, '2 threads to answer');
  // Answered in the thread, or resolved by anyone, it is the reviewer's again.
  assert.equal(stage({ threads: [thread('dev')] }).stage, 'review');
  assert.equal(stage({ threads: [thread('reviewer', true)] }).stage, 'review');
  // Asked to look again: GitHub took the reviewer off the list when they reviewed, so their name back
  // on it is the author handing the thread back.
  assert.equal(stage({ threads: [thread('reviewer')], meta: { reviewers: ['reviewer'] } }).stage, 'review');
  // A bot's last word is nobody's turn.
  assert.equal(stage({ threads: [thread('github-actions[bot]')] }).stage, 'review');

  // A change request stands until the reviewer is asked again or dismisses it, whatever is pushed.
  const asked = { reviews: [{ author: 'reviewer', state: 'CHANGES_REQUESTED', submittedAt: T1, said: true }], threads: [] };

  assert.equal(stage({ ...asked, commits: [{ date: T2, login: 'dev' }] }).label, 'changes requested by reviewer');
  assert.equal(stage({ ...asked, meta: { reviewers: ['reviewer'] } }).stage, 'review', 'asked again (PR #18864)');
  assert.equal(stage({ ...asked, reviews: [...asked.reviews, { author: 'reviewer', state: 'DISMISSED', submittedAt: T2 }] }).stage, 'review');
  // Approved since: the request no longer stands (whether the PR as a whole is approved is the store's `approved`).
  assert.equal(stage({ ...asked, reviews: [...asked.reviews, { author: 'reviewer', state: 'APPROVED', submittedAt: T2 }] }).stage, 'review');

  // The conversation tab: a comment from somebody else since the author last said anything. A push is
  // not saying anything; a word anywhere on the pull request is.
  const remark = { discussion: [{ author: 'reviewer', createdAt: T1 }], threads: [] };

  assert.equal(stage({ ...remark, commits: [{ date: T2, login: 'dev' }] }).label, '1 comment to answer');
  assert.equal(stage({ ...remark, discussion: [...remark.discussion, { author: 'dev', createdAt: T2 }] }).stage, 'review');
  assert.equal(stage({ ...remark, reviews: [{ author: 'dev', state: 'COMMENTED', submittedAt: T2 }] }).stage, 'review');
  // Still requested is no answer to a comment on the conversation tab, which takes nobody off the list.
  assert.equal(stage({ ...remark, meta: { reviewers: ['reviewer'] } }).stage, 'feedback');
  // A review's summary is a remark; an empty one only carries its inline comments, which its threads are.
  assert.equal(stage({ threads: [], reviews: [{ author: 'reviewer', state: 'COMMENTED', submittedAt: T1, said: true }] }).stage, 'feedback');
  assert.equal(stage({ threads: [], reviews: [{ author: 'reviewer', state: 'COMMENTED', submittedAt: T1, said: false }] }).stage, 'review');

  // Before the store holds the threads, the inline comments are counted as remarks.
  assert.equal(stage({ reviewComments: [{ author: 'reviewer', createdAt: T1 }] }).stage, 'feedback');
  assert.equal(stage({ reviewComments: [{ author: 'reviewer', createdAt: T1 }], threads: [] }).stage, 'review', 'held threads decide');

  // Feedback is shown while an agent works, and everything is said at once.
  assert.equal(stage({ ...asked, threads: [thread('reviewer')], discussion: remark.discussion }, 'working').label,
    '1 thread to answer · changes requested by reviewer · 1 comment to answer');
  // A closed pull request waits on nobody.
  assert.equal(stage({ ...asked, meta: { state: 'CLOSED' } }).stageLabel, 'Closed');
  // The stage's inputs carry the threads only once read, and a review's summary flag.
  assert.equal('threads' in stageInputs(pr()), false);
  assert.deepEqual(stageInputs(pr({ threads: [{ resolved: false, lastAuthor: 'r', lastAt: T1, outdated: true }] })).threads, [{ resolved: false, lastAuthor: 'r' }]);
  assert.equal(stageInputs(pr(asked)).reviews[0].said, true);
});

test('the store: hard facts win, soft guesses only move forward, a hand-set stage holds', () => {
  const opts = { now: T1, fallbackRepo: 'rancher/dashboard' };
  const soft = toDerived('fix', { stage: 'code', soft: true }, 0, 'rancher/dashboard');
  const hard = toDerived('fix', { stage: 'review' }, 9, 'rancher/dashboard');

  // Nothing stored: whatever was derived.
  assert.deepEqual(reconcileRecord(undefined, soft, opts).record.stage, 'code');
  // A soft guess forward from a soft stage, but never back from a hard one.
  assert.equal(reconcileRecord({ stage: 'assess', hard: false, repo: 'rancher/dashboard' }, soft, opts).record.stage, 'code');
  assert.equal(reconcileRecord({ stage: 'review', hard: true, repo: 'rancher/dashboard' }, soft, opts).write, false);
  // A hand-set stage holds against a soft guess. Against a hard fact it holds when that is the fact
  // it was chosen against (`basis`, step 9: CO-1), and yields to any other. A hold from before
  // `basis` was kept, or one chosen while the derivation was a guess, yields to any hard fact.
  const manual = {
    stage: 'draft', manual: true, hard: true, repo: 'rancher/dashboard', basis: basisOf(hard),
  };
  const merged = toDerived('fix', { stage: 'merged' }, 9, 'rancher/dashboard');

  assert.equal(reconcileRecord(manual, soft, opts).write, false);
  assert.equal(reconcileRecord(manual, hard, opts).write, false, 'a hard derivation equal to basis keeps the hold');
  assert.equal(reconcileRecord(manual, hard, opts).record.manual, true);
  assert.equal(reconcileRecord(manual, merged, opts).record.manual, false, 'a different one releases it');
  assert.equal(reconcileRecord(manual, merged, opts).record.stage, 'merged');
  assert.equal(reconcileRecord({ ...manual, basis: undefined }, hard, opts).record.manual, false, 'no basis: any hard fact');
  assert.equal(reconcileRecord({ ...manual, basis: basisOf(soft) }, hard, opts).record.manual, false, 'chosen over a guess');
  // The same stage again is no write.
  const stored = reconcileRecord(undefined, hard, opts).record;

  assert.equal(reconcileRecord(stored, hard, { ...opts, now: '2026-11-03T00:00:00Z' }).write, false);
  // Another repository's record is not this workspace's.
  assert.equal(reconcileRecord({ ...stored, repo: 'rancher/other' }, hard, opts).write, true);
});

test('a pass that finishes with nothing to post leaves Agent review, and nothing else moves a hard stage back or past', () => {
  const opts = { now: T1, fallbackRepo: 'rancher/dashboard' };
  const derive = (d, agent) => toDerived('review', reviewWork(pr(d), agent), 1, 'rancher/dashboard');
  const running = reconcileRecord(undefined, derive({ run: { state: 'running' } }, 'working'), opts).record;

  assert.deepEqual([running.stage, running.hard], ['agent', true]);

  const done = derive({ run: { state: 'complete' } }, 'idle');

  assert.deepEqual([done.stage, done.soft], ['findings', true]);
  assert.equal(reconcileRecord(running, done, opts).record.stage, 'findings', 'the finished pass carries it forward');
  // Only Agent review gives way: a soft guess still never undoes a stored hard stage above it.
  assert.equal(reconcileRecord({ ...running, stage: 'approved' }, done, opts).write, false);
  assert.equal(reconcileRecord({ ...running, stage: 'submitted' }, done, opts).write, false);
  assert.equal(reconcileRecord(running, derive({}, 'idle'), opts).write, false, 'a soft Agent review is no move');
});

test('what the row shows: the derived words when the stages agree, the stage\'s own tone when not', () => {
  const w = { stage: 'feedback', label: 'respond to the review', tone: 'attention' };

  assert.equal(displayOf({ stage: 'feedback', round: 1 }, w).label, 'respond to the review');
  assert.deepEqual(displayOf({ stage: 'draft', manual: true }, w), {
    stage: 'draft', stageLabel: 'Draft PR', reviewed: false, round: 1, label: '', tone: 'attention'
  });
});

test('activity: others and you, bots and unmatched commits left out', () => {
  const d = pr({
    discussion: [{ author: 'dev', createdAt: T1 }, { author: 'dependabot[bot]', createdAt: '2026-11-05T00:00:00Z' }],
    reviews:    [{ author: ME, submittedAt: T0 }],
    commits:    [{ date: '2026-11-04T00:00:00Z', login: '' }],
  });

  assert.deepEqual(activityTimes(d), { othersAt: Date.parse(T1), spokeAt: Date.parse(T0) });
});

test('bots: the [bot] mark, the known apps, and machine accounts named with a -bot suffix', () => {
  for (const login of ['dependabot[bot]', 'github-actions', 'renovate', 'codecov-commenter', 'rancher-ui-project-bot', 'Some-Team-BOT']) {
    assert.equal(isBot(login), true, login);
  }
  for (const login of ['mona', 'robot', 'bottle', 'bot-maker', '', null, undefined]) {
    assert.equal(isBot(login), false, String(login));
  }
  // A -bot account's comment is nobody waiting on an answer.
  const d = pr({ discussion: [{ author: 'rancher-ui-project-bot', createdAt: T1 }], commits: [] });

  assert.equal(activityTimes(d).othersAt, 0);
});

test('the inputs kept between reads carry no diff and no bodies', () => {
  const kept = stageInputs({
    ...pr({ discussion: [{ author: 'dev', createdAt: T1, body: 'long' }] }), files: [{ patch: 'x'.repeat(1000) }],
  });

  assert.equal(kept.files, undefined);
  assert.equal(kept.discussion[0].body, undefined);
  assert.equal(reviewWork(kept, 'idle').stage, reviewWork(pr({ discussion: [{ author: 'dev', createdAt: T1 }] }), 'idle').stage);
});
