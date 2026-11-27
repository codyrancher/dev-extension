/**
 * The pull request view's questions, answered from data: its state, who reviewed it and how, whether
 * it can be merged, the checks, the order of the conversation and the index of comments.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  prState, mergeability, reviewerStates, checkRows, threadStates, timeline, indexEntries, filterEntries, stepEntry, reviewWords
} from '../components/pr/pr-view.mjs';

test('the state: merged and closed before draft, and a draft before open', () => {
  assert.equal(prState({ state: 'OPEN' }).label, 'open');
  assert.equal(prState({ state: 'OPEN', draft: true }).label, 'draft');
  assert.equal(prState({ state: 'CLOSED', merged: true, draft: true }).label, 'merged');
  assert.equal(prState({ state: 'CLOSED' }).label, 'closed');
});

test('mergeability in GitHub\'s words, and nothing once it is merged or closed', () => {
  assert.equal(mergeability({ state: 'OPEN', mergeableState: 'clean' }).label, 'Ready to merge');
  assert.equal(mergeability({ state: 'OPEN', mergeableState: 'dirty' }).tone, 'error');
  assert.match(mergeability({ state: 'OPEN', mergeableState: 'blocked' }).label, /blocked/);
  assert.equal(mergeability({ state: 'OPEN', mergeable: false }).tone, 'error');
  assert.match(mergeability({ state: 'OPEN' }).label, /still checking/);
  assert.equal(mergeability({ state: 'CLOSED', merged: true, mergeableState: 'clean' }), null);
  assert.equal(mergeability({ state: 'CLOSED' }), null);
});

test('reviewers: the latest verdict stands through a later comment, the author and pending reviews say nothing, and those asked are listed', () => {
  const meta = { author: 'dev', reviewers: ['carol', 'alice'] };
  const reviews = [
    { author: 'alice', state: 'CHANGES_REQUESTED', submittedAt: '2026-11-01T10:00:00Z' },
    { author: 'alice', state: 'COMMENTED', submittedAt: '2026-11-02T10:00:00Z' },
    { author: 'bob', state: 'COMMENTED', submittedAt: '2026-11-02T11:00:00Z' },
    { author: 'bob', state: 'APPROVED', submittedAt: '2026-11-03T11:00:00Z' },
    { author: 'dev', state: 'COMMENTED', submittedAt: '2026-11-03T12:00:00Z' },
    { author: 'me', state: 'PENDING', submittedAt: '' },
  ];
  const got = reviewerStates(meta, reviews);
  const by = Object.fromEntries(got.map((r) => [r.login, r]));

  assert.deepEqual(got.map((r) => r.login).sort(), ['alice', 'bob', 'carol']);
  assert.equal(by.alice.state, 'CHANGES_REQUESTED');
  assert.equal(by.alice.requested, true, 'asked again after reviewing');
  assert.equal(by.bob.state, 'APPROVED');
  assert.equal(by.bob.label, 'approved');
  assert.equal(by.carol.state, 'REQUESTED');
  assert.equal(reviewWords('CHANGES_REQUESTED').tone, 'error');
});

test('checks: the newest run of each name, failing first, then running, then passed', () => {
  const rows = checkRows([
    { id: 1, name: 'lint', status: 'completed', conclusion: 'failure', completed_at: '2026-11-01T10:00:00Z', html_url: 'u1' },
    { id: 2, name: 'lint', status: 'completed', conclusion: 'success', completed_at: '2026-11-01T11:00:00Z', html_url: 'u2' },
    { id: 3, name: 'unit', status: 'completed', conclusion: 'failure', completed_at: '2026-11-01T11:00:00Z', html_url: 'u3' },
    { id: 4, name: 'e2e', status: 'in_progress', started_at: '2026-11-01T11:00:00Z', details_url: 'u4' },
    { id: 5, name: 'docs', status: 'completed', conclusion: 'skipped', completed_at: '2026-11-01T11:00:00Z' },
  ]);

  assert.deepEqual(rows.map((r) => [r.name, r.state]), [['unit', 'failing'], ['e2e', 'running'], ['lint', 'passed'], ['docs', 'skipped']]);
  assert.equal(rows.find((r) => r.name === 'lint').url, 'u2', 'the re-run replaced the failure');
  assert.equal(rows.find((r) => r.name === 'e2e').url, 'u4');
});

test('thread states by the comment that starts each thread', () => {
  assert.deepEqual(threadStates([{ commentId: 7, resolved: true, outdated: false }, { commentId: null, resolved: true }]), { 7: { resolved: true, outdated: false } });
});

const thread = (id, at, extra = {}) => ({
  id, where: extra.where || `a.js:${ id }`, who: 'rev', thread: [{ id, who: 'rev', body: `said ${ id }`, at }], drafts: [], pending: false, ...extra,
});

test('the timeline: in the order things were said, a quiet "commented" review left out, adjacent commits together', () => {
  const items = timeline({
    author:  'dev',
    threads: [thread(1, '2026-11-02T10:00:00Z'), thread(2, '2026-11-04T10:00:00Z', { where: 'discussion' })],
    reviews: [
      { id: 10, author: 'rev', state: 'COMMENTED', body: '', submittedAt: '2026-11-02T10:01:00Z' },
      { id: 11, author: 'rev', state: 'CHANGES_REQUESTED', body: 'Please fix', submittedAt: '2026-11-02T10:02:00Z' },
      { id: 12, author: 'me', state: 'PENDING', body: 'draft', submittedAt: '' },
      { id: 13, author: 'dev', state: 'COMMENTED', body: 'Done', submittedAt: '2026-11-05T10:00:00Z' },
    ],
    commits: [
      { sha: 'a', date: '2026-11-01T10:00:00Z' },
      { sha: 'b', date: '2026-11-03T10:00:00Z' },
      { sha: 'c', date: '2026-11-03T11:00:00Z' },
    ],
  });

  assert.deepEqual(items.map((i) => i.key), ['c:a', 't:1', 'r:11', 'c:b', 't:2', 'r:13']);
  assert.deepEqual(items[3].commits.map((c) => c.sha), ['b', 'c']);
  assert.equal(items[2].review.label, 'requested changes');
  assert.equal(items[5].review.byAuthor, true);
});

test('the index: threads with their state, comments under the PR never unresolved, local comments always pending', () => {
  const entries = indexEntries({
    threads: [
      thread(1, '2026-11-02T10:00:00Z'),
      thread(2, '2026-11-01T10:00:00Z', { drafts: [{ id: 5, status: 'approved' }, { id: 6, status: 'pending' }] }),
      thread(3, '2026-11-03T10:00:00Z', { where: 'discussion' }),
      thread(4, '2026-11-04T10:00:00Z', { pending: true }),
    ],
    states: { 1: { resolved: true, outdated: true } },
    local:  [{ id: 9, path: '', body: 'Overall **fine**', status: 'approved', author: 'you' }, { id: 8, path: 'b.js', line: 3, body: 'nit', status: 'pending' }],
  });

  assert.deepEqual(entries.map((e) => e.key), ['t:2', 't:1', 't:3', 't:4', 'l:9', 'l:8']);
  const by = Object.fromEntries(entries.map((e) => [e.key, e]));

  assert.equal(by['t:1'].resolved, true);
  assert.equal(by['t:1'].unresolved, false);
  assert.equal(by['t:2'].unresolved, true);
  assert.equal(by['t:2'].pending, true);
  assert.equal(by['t:2'].drafts, 2);
  assert.equal(by['t:2'].draftsGood, 1);
  assert.equal(by['t:3'].kind, 'discussion');
  assert.equal(by['t:3'].unresolved, false);
  assert.equal(by['t:4'].pending, true);
  assert.equal(by['l:9'].where, 'Review summary');
  assert.equal(by['l:9'].preview, 'Overall fine');
  assert.equal(by['l:8'].where, 'b.js:3');
  assert.equal(by['l:8'].status, 'pending');

  assert.deepEqual(filterEntries(entries, 'unresolved').map((e) => e.key), ['t:2', 't:4']);
  assert.deepEqual(filterEntries(entries, 'pending').map((e) => e.key), ['t:2', 't:4', 'l:9', 'l:8']);
  assert.equal(filterEntries(entries, 'all').length, 6);
});

test('next and previous wrap round, and start at an end when nothing is current', () => {
  const entries = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];

  assert.equal(stepEntry(entries, null, 1).key, 'a');
  assert.equal(stepEntry(entries, null, -1).key, 'c');
  assert.equal(stepEntry(entries, 'c', 1).key, 'a');
  assert.equal(stepEntry(entries, 'a', -1).key, 'c');
  assert.equal(stepEntry(entries, 'b', 1).key, 'c');
  assert.equal(stepEntry([], 'a', 1), null);
});

test('discussions are found again by their conversations\' titles, keyed as they are kept open', async() => {
  const { discussionsFound } = await import('../components/pr/pr-view.mjs');
  const threads = [
    { id: 1, where: 'a.js:3', thread: [{ id: 1 }, { id: 2 }], drafts: [{ id: 7 }] },
    { id: 5, where: 'discussion', thread: [{ id: 5 }], drafts: [] },
  ];
  const local = [{ id: 3, path: 'b.js', line: 4 }, { id: 4, path: '' }];
  const found = discussionsFound([
    { id: 'c1', title: 'Discuss thread #1' },
    { id: 'c2', title: 'Discuss reply #2' },
    { id: 'c3', title: 'Discuss draft #7' },
    { id: 'c4', title: 'Discuss comment #3' },
    { id: 'c5', title: 'Discuss comment #4' },
    { id: 'c6', title: 'Discuss thread #5' },
    { id: 'c7', title: 'Discuss thread #99' },
    { id: 'c8', title: 'Fix #13537' },
    { id: 'c9', title: 'Discuss thread #1' },
  ], { threads, local });

  assert.deepEqual(found.map((d) => [d.key, d.anchor, d.where]), [
    ['gh1', 't:1', 'a.js:3 · thread'],
    ['gh2', 't:1', 'a.js:3 · reply'],
    ['rd7', 't:1', 'a.js:3 · draft'],
    ['3', 'l:3', 'b.js:4'],
    ['4', 'l:4', 'Review summary'],
    ['gh5', 't:5', 'Conversation · thread'],
  ]);
});

test('a review\'s threads: its author\'s inline comments since their previous review, replies bringing their thread', async() => {
  const { reviewThreadRoots } = await import('../components/pr/pr-view.mjs');
  // rancher/dashboard#19878, as the store had it on 2026-11-26.
  const reviews = [
    { author: 'marcelo', state: 'CHANGES_REQUESTED', submittedAt: '2026-11-23T10:04:13Z' },
    { author: 'cody', state: 'COMMENTED', submittedAt: '2026-11-23T14:42:56Z' },
    { author: 'marcelo', state: 'CHANGES_REQUESTED', submittedAt: '2026-11-24T13:10:47Z' },
    { author: 'cody', state: 'COMMENTED', submittedAt: '2026-11-24T15:29:06Z' },
    { author: 'marcelo', state: 'APPROVED', submittedAt: '2026-11-24T21:01:21Z' },
  ];
  const comments = [
    { id: 1, author: 'marcelo', createdAt: '2026-11-23T10:04:13Z' },
    { id: 2, author: 'marcelo', createdAt: '2026-11-23T10:04:13Z' },
    { id: 3, author: 'cody', createdAt: '2026-11-23T14:42:53Z', inReplyTo: 1 },
    { id: 4, author: 'cody', createdAt: '2026-11-23T14:42:54Z', inReplyTo: 2 },
    { id: 5, author: 'marcelo', createdAt: '2026-11-24T13:10:46Z' },
    { id: 6, author: 'marcelo', createdAt: '2026-11-24T13:10:47Z', inReplyTo: 3 },
    { id: 7, author: 'marcelo', createdAt: '2026-11-24T21:01:21Z' },
    { id: 8, author: 'marcelo', createdAt: '2026-11-25T09:00:00Z', pending: true },
  ];

  assert.deepEqual(reviewThreadRoots(reviews[0], reviews, comments), [1, 2]);
  assert.deepEqual(reviewThreadRoots(reviews[1], reviews, comments), [1, 2]);
  assert.deepEqual(reviewThreadRoots(reviews[2], reviews, comments), [5, 1], 'a reply in an older thread brings that thread');
  assert.deepEqual(reviewThreadRoots(reviews[4], reviews, comments), [7], 'the pending one is in no review yet');
  assert.deepEqual(reviewThreadRoots({ author: '', submittedAt: '' }, reviews, comments), []);
});

test('the timeline: a review\'s own threads are drawn under it, after its words, and not again on their own', async() => {
  const { timeline: tl } = await import('../components/pr/pr-view.mjs');
  const comments = [
    { id: 1, author: 'rev', createdAt: '2026-11-02T10:00:00Z' },
    { id: 2, author: 'dev', createdAt: '2026-11-02T11:00:00Z', inReplyTo: 1 },
    { id: 3, author: 'rev', createdAt: '2026-11-03T09:59:59Z' },
  ];
  const items = tl({
    threads: [thread(1, '2026-11-02T10:00:00Z'), thread(3, '2026-11-03T09:59:59Z'), thread(9, '2026-11-02T12:00:00Z', { where: 'discussion' })],
    reviews: [
      { id: 10, author: 'rev', state: 'CHANGES_REQUESTED', body: 'Two things left:', submittedAt: '2026-11-02T10:00:00Z' },
      { id: 11, author: 'dev', state: 'COMMENTED', body: '', submittedAt: '2026-11-02T11:00:01Z' },
      { id: 12, author: 'rev', state: 'COMMENTED', body: '', submittedAt: '2026-11-03T10:00:00Z' },
    ],
    comments,
  });

  assert.deepEqual(items.map((i) => i.key), ['r:10', 't:9', 'r:12'], 'the reply\'s quiet review is left out; its thread is under review 10');
  assert.deepEqual(items[0].threads.map((c) => c.id), [1]);
  assert.deepEqual(items[2].threads.map((c) => c.id), [3], 'a "commented" review with a thread of its own is drawn');
});

test('a review id on the comments is taken at its word', async() => {
  const { reviewThreadRoots, reviewStartedRoots } = await import('../components/pr/pr-view.mjs');
  const comments = [
    { id: 1, author: 'rev', createdAt: '2026-11-02T10:00:00Z', reviewId: 10 },
    { id: 2, author: 'dev', createdAt: '2026-11-05T11:00:00Z', inReplyTo: 1, reviewId: 11 },
  ];
  const reviews = [{ id: 10, author: 'rev', submittedAt: '2026-11-09T00:00:00Z' }, { id: 11, author: 'dev', submittedAt: '2026-11-05T11:00:00Z' }];

  assert.deepEqual(reviewThreadRoots(reviews[0], reviews, comments), [1]);
  assert.deepEqual(reviewThreadRoots(reviews[1], reviews, comments), [1], 'a reply brings its thread');
  assert.deepEqual(reviewStartedRoots(reviews[1], reviews, comments), [], 'but did not start it');
  assert.deepEqual(reviewStartedRoots(reviews[0], reviews, comments), [1]);
});

test('the timeline\'s events, in GitHub\'s words, a run of them together, and the ones it has already left out', async() => {
  const { timeline: tl, eventWords } = await import('../components/pr/pr-view.mjs');
  const items = tl({
    threads: [thread(1, '2026-11-02T10:00:00Z', { where: 'discussion' })],
    events:  [
      { id: 1, event: 'ready_for_review', actor: { login: 'dev' }, created_at: '2026-11-01T09:00:00Z' },
      { id: 2, event: 'review_requested', actor: { login: 'dev' }, requested_reviewer: { login: 'rev' }, created_at: '2026-11-01T09:00:01Z' },
      { id: 3, event: 'subscribed', actor: { login: 'rev' }, created_at: '2026-11-01T09:00:02Z' },
      { id: 4, event: 'head_ref_force_pushed', actor: { login: 'dev' }, created_at: '2026-11-03T09:00:00Z' },
    ],
  });

  assert.deepEqual(items.map((i) => i.kind), ['events', 'thread', 'events']);
  assert.deepEqual(items[0].events.map((e) => `${ e.who } ${ e.what }`), ['dev marked this pull request as ready for review', 'dev requested a review from rev']);
  assert.equal(eventWords({ event: 'milestoned', milestone: { title: 'v2.17.0' } }), 'added this to the v2.17.0 milestone');
  assert.equal(eventWords({ event: 'review_requested', requested_team: { name: 'ui' } }), 'requested a review from the ui team');
  assert.equal(eventWords({ event: 'mentioned' }), '');
});

test('#19956: a reply drafted to a review summary, on a pull request with no inline comments, is under its review, in the index and counted', async() => {
  const { draftsBeyondThreads, timeline: tl, indexEntries: ix, filterEntries: fe } = await import('../components/pr/pr-view.mjs');
  const reviews = [{ id: 6043251896, author: 'aalves08', state: 'CHANGES_REQUESTED', body: 'A few things.', submittedAt: '2026-11-24T10:00:00Z' }];
  const replyDrafts = [
    { id: 1, in_reply_to: 6043251896, body: 'The reload E2E test now waits for the replayed preference save.', author: 'agent', created_at: '2026-11-24T16:33:49Z' },
    { id: 2, in_reply_to: 12345, body: 'Answers a comment since deleted.', status: 'approved' },
  ];
  const { byReview, unplaced } = draftsBeyondThreads(replyDrafts, [], reviews);

  assert.deepEqual([...byReview.keys()], [6043251896]);
  assert.equal(byReview.get(6043251896)[0].status, 'pending');
  assert.deepEqual(unplaced.map((d) => d.id), [2]);

  const items = tl({ reviews, reviewDrafts: byReview });

  assert.deepEqual(items.map((i) => i.key), ['r:6043251896']);
  assert.deepEqual(items[0].drafts.map((d) => d.id), [1]);

  const entries = ix({ reviews, reviewDrafts: byReview, unplaced });

  assert.deepEqual(fe(entries, 'pending').map((e) => [e.key, e.drafts, e.draftsGood]), [['r:6043251896', 1, 0], ['u:2', 1, 1]]);

  // A draft a thread holds is that thread's, and not placed twice.
  const held = draftsBeyondThreads(replyDrafts, [{ id: 9, drafts: [{ id: 1 }] }], reviews);

  assert.equal(held.byReview.size, 0);
  // A quiet "commented" review with a draft answering it is drawn, for the draft.
  assert.equal(tl({ reviews: [{ ...reviews[0], state: 'COMMENTED', body: '' }], reviewDrafts: byReview }).length, 1);
});
