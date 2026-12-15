/**
 * The pull request view's questions, answered from data: its state, who reviewed it and how, whether
 * it can be merged, the checks, the order of the conversation and the index of comments.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  prState, mergeability, reviewerStates, checkRows, threadStates, timeline, feedEntries, chipCounts, filterEntries, openingFilter, stepEntry, reviewWords,
  prStatusLine, prFace, prMenu, rerequestEligible, agoWords, collapsedDiscussions,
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
  assert.deepEqual(threadStates([{ commentId: 7, resolved: true, outdated: false }, { commentId: null, resolved: true }]), { 7: { resolved: true, outdated: false, resolvedBy: '' } });
  assert.equal(threadStates([{ commentId: 8, resolved: true, resolvedBy: 'dev' }])[8].resolvedBy, 'dev', 'who resolved it, when GitHub says');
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

// A thread card as workspace-rail.ts `threads()` draws one: its messages, oldest first.
const card = (id, msgs, extra = {}) => ({
  id, where: extra.where || `a.js:${ id }`, path: extra.where === 'discussion' ? '' : `a.js`, drafts: [], pending: false,
  thread: msgs.map(([who, at, more = {}], n) => ({
    id: id * 100 + n, who, body: `${ who } said`, at, pending: false, ...more,
  })),
  ...extra,
});
const NOW = Date.parse('2026-11-27T12:00:00Z');

test('the feed: whole when it waits on the person, a folded row with one badge otherwise; bots and events counted only under All', () => {
  const items = timeline({
    author:  'me',
    threads: [
      card(1, [['rev', '2026-11-20T10:00:00Z'], ['me', '2026-11-20T11:00:00Z']]),
      card(2, [['rev', '2026-11-20T12:00:00Z']]),
      card(3, [['rev', '2026-11-20T13:00:00Z'], ['me', '2026-11-20T14:00:00Z']]),
      card(4, [['rev', '2026-11-21T10:00:00Z']], { drafts: [{ id: 50, status: 'pending' }] }),
      card(5, [['rev', '2026-11-21T11:00:00Z'], ['me', '2026-11-21T12:00:00Z']]),
      card(6, [['github-actions[bot]', '2026-11-19T10:00:00Z']], { where: 'discussion' }),
      card(7, [['rancher-ui-project-bot', '2026-11-19T11:00:00Z']], { where: 'discussion' }),
      card(8, [['rev', '2026-11-22T10:00:00Z']], { where: 'discussion' }),
      card(9, [['rev', '2026-11-22T11:00:00Z'], ['me', '2026-11-22T12:00:00Z', { pending: true }]]),
    ],
    events: [
      { id: 1, event: 'milestoned', actor: { login: 'me' }, milestone: { title: 'v2.18.0' }, created_at: '2026-11-19T09:00:00Z' },
      { id: 2, event: 'head_ref_force_pushed', actor: { login: 'me' }, created_at: '2026-11-19T09:01:00Z' },
      { id: 3, event: 'review_requested', actor: { login: 'me' }, requested_reviewer: { login: 'rev' }, created_at: '2026-11-19T09:02:00Z' },
      { id: 4, event: 'review_requested', actor: { login: 'me' }, requested_reviewer: { login: 'two' }, created_at: '2026-11-19T09:05:00Z' },
      { id: 5, event: 'review_dismissed', actor: { login: 'me' }, created_at: '2026-11-19T09:30:00Z' },
    ],
  });
  const entries = feedEntries({
    items, states: { 3: { resolved: true }, 5: { outdated: true } }, viewer: 'me', own: true, now: NOW,
  });
  const by = Object.fromEntries(entries.map((e) => [e.key, e]));

  assert.equal(by['t:1'].badge.label, 'waiting on them');
  assert.equal(by['t:1'].fold, true);
  assert.equal(by['t:1'].waiting, true);
  assert.equal(by['t:2'].whole, true, 'someone else spoke last: it needs the person');
  assert.equal(by['t:2'].needsYou, true);
  assert.equal(by['t:2'].badge, null);
  assert.equal(by['t:3'].badge.label, 'resolved');
  assert.equal(by['t:3'].needsYou || by['t:3'].waiting, false);
  assert.equal(by['t:4'].draft, true, 'a draft lands on its tracker item');
  assert.equal(by['t:4'].trackerId, 4);
  assert.equal(by['t:4'].badge.label, 'draft · to go');
  assert.equal(by['t:4'].whole, false);
  assert.equal(by['t:5'].badge.label, 'outdated');
  assert.equal(by['t:6'].kind, 'bot');
  assert.equal(by['t:7'].kind, 'bot', 'a -bot login is a bot');
  assert.equal(by['t:8'].whole, true, 'a PR-level comment newer than the person\'s last word');
  assert.equal(by['t:9'].badge.label, 'in your GitHub review');
  for (const e of entries) {
    assert.ok(!e.badge || typeof e.badge.label === 'string', 'one badge per row');
  }
  // A discussion asking the person marks its entry and counts it as needing them, even when settled (§5.6).
  const asked = Object.fromEntries(feedEntries({
    items, states: { 3: { resolved: true }, 5: { outdated: true } }, viewer: 'me', own: true, now: NOW, marks: { 't:1': 'asks', 't:3': 'asks', 't:2': 'new' },
  }).map((e) => [e.key, e]));

  assert.equal(asked['t:1'].mark, 'asks');
  assert.equal(asked['t:3'].mark, 'asks');
  assert.equal(asked['t:3'].needsYou, true, 'a resolved thread whose discussion asks still needs the person');
  assert.equal(asked['t:2'].mark, 'new');
  assert.equal(by['t:1'].mark, '', 'no discussion, no mark');
  const kinds = entries.filter((e) => !e.key.startsWith('t:')).map((e) => [e.kind, e.text]);

  assert.deepEqual(kinds, [
    ['updates', '2 updates · milestone, force-push'],
    ['who', '@me requested reviews from @rev and @two'],
    ['who', '@me dismissed a review'],
  ], 'a run of the same who\'s-up kind within ten minutes is one line; the rest is one updates row');
  assert.equal(by['t:2'].age, '7 d');

  const counts = chipCounts(entries, { own: true });

  // Each chip is the rows its filter draws: All has the two bots, the updates row and the two who's-up lines too.
  assert.deepEqual(counts, {
    needsYou: 4, waiting: 2, all: 12, since: null, outside: null,
  });
  assert.equal(counts.all, filterEntries(entries, 'all').length);
  assert.equal(counts.needsYou, filterEntries(entries, 'needs-you').length, 'no bot needs the person');
  assert.equal(counts.waiting, filterEntries(entries, 'waiting').length);
  assert.equal(openingFilter(counts), 'needs-you');
  assert.deepEqual(filterEntries(entries, 'needs-you').map((e) => e.key), ['t:2', 't:4', 't:8', 't:9']);
  assert.deepEqual(filterEntries(entries, 'pending').map((e) => e.key), filterEntries(entries, 'needs-you').map((e) => e.key), 'pending is an alias');
  assert.deepEqual(filterEntries(entries, 'unresolved').map((e) => e.key), filterEntries(entries, 'needs-you').map((e) => e.key), 'unresolved is an alias');
  assert.deepEqual(filterEntries(entries, 'waiting').map((e) => e.key), ['t:1', 't:5']);
  assert.equal(filterEntries(entries, 'all').length, entries.length);
});

test('the feed as a reviewer: a review\'s threads under it, Since your review counts the commits, others\' threads are not the person\'s', () => {
  const comments = [
    { id: 1, author: 'me', createdAt: '2026-11-10T10:00:00Z', reviewId: 10 },
    { id: 2, author: 'other', createdAt: '2026-11-10T11:00:00Z', reviewId: 20 },
  ];
  const items = timeline({
    author:   'dev',
    comments,
    threads:  [
      card(1, [['me', '2026-11-10T10:00:00Z'], ['dev', '2026-11-12T10:00:00Z']]),
      card(2, [['other', '2026-11-10T11:00:00Z'], ['dev', '2026-11-12T11:00:00Z']]),
    ],
    reviews:  [
      { id: 10, author: 'me', state: 'CHANGES_REQUESTED', body: 'Some things', submittedAt: '2026-11-10T10:00:01Z' },
      { id: 20, author: 'other', state: 'COMMENTED', body: '', submittedAt: '2026-11-10T11:00:01Z' },
    ],
    commits:  [{ sha: 'a', date: '2026-11-09T10:00:00Z', login: 'dev' }, { sha: 'b', date: '2026-11-11T10:00:00Z', login: 'dev' }, { sha: 'c', date: '2026-11-11T10:05:00Z', login: 'dev' }],
  });
  const since = { at: '2026-11-10T10:00:01Z', viewer: 'me', shas: ['b', 'c'] };
  const entries = feedEntries({
    items, viewer: 'me', own: false, since, now: NOW,
  });
  const by = Object.fromEntries(entries.map((e) => [e.key, e]));

  assert.equal(by['t:1'].parent, 'r:10');
  assert.equal(by['t:1'].needsYou, true, 'the person\'s thread, answered');
  assert.equal(by['t:2'].needsYou, false, 'someone else\'s thread is not the person\'s to answer');
  assert.equal(by['t:2'].since, true);
  const push = entries.find((e) => e.kind === 'push' && e.since);

  assert.equal(push.text, '@dev pushed 2 commits');
  const counts = chipCounts(entries, { own: false, since });

  assert.equal(counts.since, 2 + 2, 'two threads others spoke in, and the two commits since in the push row it shows');
  assert.equal(openingFilter(counts), 'needs-you');
  // Under a filter a review's header stays for its matching thread, and is not counted: the thread is the match.
  assert.deepEqual(filterEntries(entries, 'needs-you').map((e) => e.key), ['r:10', 't:1']);
  assert.equal(counts.needsYou, 1);
  // All matches every entry: the two pushes, the two reviews and their two threads.
  assert.deepEqual(entries.map((e) => e.kind), ['push', 'review', 'thread', 'review', 'thread', 'push']);
  assert.equal(counts.all, 6);
});

test('chips count what pressing them shows: C (#19961), all events, a bot and pushes, reads All 7, not 0', () => {
  const items = timeline({
    author:  'reviewer-three',
    threads: [card(1, [['github-actions[bot]', '2026-11-24T10:00:00Z']], { where: 'discussion' })],
    commits: [{ sha: 'a', date: '2026-11-25T10:00:00Z', login: 'reviewer-three' }, { sha: 'b', date: '2026-11-25T10:01:00Z', login: 'reviewer-three' }],
    events:  [
      { id: 1, event: 'milestoned', actor: { login: 'reviewer-three' }, milestone: { title: 'v2.18.0' }, created_at: '2026-11-24T09:00:00Z' },
      { id: 2, event: 'review_requested', actor: { login: 'reviewer-three' }, requested_reviewer: { login: 'me' }, created_at: '2026-11-24T09:01:00Z' },
      { id: 3, event: 'assigned', actor: { login: 'reviewer-three' }, assignee: { login: 'reviewer-three' }, created_at: '2026-11-24T09:02:00Z' },
      { id: 4, event: 'head_ref_force_pushed', actor: { login: 'reviewer-three' }, created_at: '2026-11-26T09:00:00Z' },
      { id: 5, event: 'ready_for_review', actor: { login: 'reviewer-three' }, created_at: '2026-11-26T09:01:00Z' },
    ],
  });
  const entries = feedEntries({
    items, viewer: 'me', own: false, now: NOW,
  });

  assert.deepEqual(entries.map((e) => e.kind), ['updates', 'who', 'updates', 'bot', 'push', 'updates', 'who']);
  const counts = chipCounts(entries, { own: false });

  assert.deepEqual(counts, {
    needsYou: 0, waiting: 0, all: 7, since: null, outside: null,
  });
  assert.equal(openingFilter(counts), 'all');
  // A review standing alone (its words, no thread) is a row of its own under All.
  const reviewed = feedEntries({
    items: timeline({ reviews: [{ id: 9, author: 'x', state: 'APPROVED', body: 'LGTM', submittedAt: '2026-11-26T10:00:00Z' }] }), viewer: 'me', now: NOW,
  });

  assert.equal(chipCounts(reviewed).all, 1);
});

test('a tracker discussion put back with the view starts as its row, unless it asks, has news, or was pressed or linked open', () => {
  const open = {
    12: true, rd5: true, gh7: true, gh8: true, 13: true, gh9: false,
  };

  assert.deepEqual(collapsedDiscussions(open, {
    marks:  { 12: 'new', rd5: 'asks' },
    opened: { gh7: true, 13: false },
  }), { gh8: true, 13: true }, 'a closed one is not drawn at all, so it is not collapsed either');
  assert.deepEqual(collapsedDiscussions(open), {
    12: true, rd5: true, gh7: true, gh8: true, 13: true,
  });
  assert.deepEqual(collapsedDiscussions(), {});
});

test('the sentence names the blocker and who (§4.1)', () => {
  const meta = {
    author: 'me', state: 'OPEN', baseRef: 'master', ci: { total: 49, failing: 0, pending: 0 }, reviewers: [], approvedBy: [],
  };
  // B: a dismissed review, nobody asked, CI green.
  const b = prStatusLine({
    own: true, viewer: 'me', meta, reviewers: reviewerStates(meta, [{ author: 'reviewer-two', state: 'DISMISSED', submittedAt: '2026-11-01T00:00:00Z' }]), threads: { open: 5, waitOnYou: 0 }, now: NOW,
  });
  const said = (line) => `${ line.lead } ${ line.clauses.map((c) => c.text).join('. ') }`;

  assert.equal(b.lead, 'Nobody is asked to review: @reviewer-two\'s review was dismissed.');
  assert.equal(b.tone, 'attention');
  assert.equal(said(b), 'Nobody is asked to review: @reviewer-two\'s review was dismissed. 5 open threads, all answered by you');
  assert.doesNotMatch(said(b), /check/);
  // A: changes requested, one check failing.
  const aMeta = { ...meta, ci: { total: 49, failing: 1, pending: 0 } };
  const a = prStatusLine({
    own: true, viewer: 'me', meta: aMeta, reviewers: reviewerStates(aMeta, [{ author: 'reviewer-one', state: 'CHANGES_REQUESTED', submittedAt: '2026-11-01T00:00:00Z' }]), threads: { open: 4, waitOnYou: 4 }, now: NOW,
  });

  assert.equal(a.lead, 'Changes requested by @reviewer-one.');
  assert.equal(a.tone, 'error');
  assert.deepEqual(a.clauses.map((c) => [c.text, c.to]), [['1 check failing', 'checks'], ['4 open threads, 4 wait on you', 'needs-you']]);
  // Waiting, approved, conflicts, draft, merged.
  const asked = { ...meta, reviewers: ['a'] };

  assert.equal(prStatusLine({
    own: true, viewer: 'me', meta: asked, reviewers: reviewerStates(asked, []), requestedAt: { a: '2026-11-25T12:00:00Z' }, now: NOW,
  }).lead, 'Waiting on @a, requested 2 d ago.');
  const approved = { ...meta, approvedBy: ['a'], mergeableState: 'clean' };

  assert.equal(prStatusLine({ own: true, viewer: 'me', meta: approved, reviewers: reviewerStates(approved, [{ author: 'a', state: 'APPROVED', submittedAt: '2026-11-25T12:00:00Z' }]) }).lead, 'Approved by @a. Ready to merge.');
  assert.equal(prStatusLine({ own: true, viewer: 'me', meta: { ...approved, mergeableState: 'behind' }, reviewers: [] }).lead, 'Approved by @a. Behind master.');
  assert.equal(prStatusLine({ own: true, viewer: 'me', meta: { ...meta, mergeableState: 'dirty' }, reviewers: [] }).lead, 'Conflicts with master.');
  assert.equal(prStatusLine({ own: true, viewer: 'me', meta: { ...meta, draft: true }, reviewers: [] }).lead, 'Draft: nobody is asked to look yet.');
  assert.equal(prStatusLine({ own: true, viewer: 'me', meta: { ...meta }, reviewers: [] }).lead, 'Nobody is asked to review yet.');
  assert.equal(prStatusLine({
    own: true, viewer: 'me', meta: { ...meta, merged: true, mergedAt: '2026-11-24T12:00:00Z' }, mergedBy: 'x', now: NOW,
  }).lead, 'Merged by @x 3 d ago.');
  assert.equal(prStatusLine({ own: true, viewer: 'me', meta: { ...meta, ci: { failing: 0, pending: 3 } }, reviewers: [] }).clauses[0].text, '3 checks running');
  assert.equal(prStatusLine({ own: true, viewer: 'me', meta, reviewers: [], checklist: { ticked: 7, total: 9 } }).clauses[0].text, 'Checklist 7/9');
  // As a reviewer: C, then D.
  const theirs = {
    ...meta, author: 'reviewer-three', reviewers: ['me', 'reviewer-four'], ci: { failing: 1 },
  };

  assert.equal(prStatusLine({ own: false, viewer: 'me', meta: theirs, reviewers: reviewerStates(theirs, []) }).lead, 'Your review is requested.');
  const d0 = {
    own: false, viewer: 'me', meta: { ...theirs, reviewers: [], ci: { failing: 2 } }, myReview: { state: 'CHANGES_REQUESTED', at: '2026-11-20T00:00:00Z' }, since: { shas: [1, 2, 3, 4, 5, 6] }, threads: { mine: 5, mineAnswered: 3 }, reviewers: [],
  };
  const d = prStatusLine(d0);

  // The reviewer's thread clause is the walk's Yours (pr-walk-ownership.test.mjs), not this older count.
  assert.equal(said(d), '6 commits since your review. 2 checks failing');
  assert.equal(said(prStatusLine({ ...d0, yours: { mine: 5, count: 2, summary: '1 replied, 1 code changed' } })), '6 commits since your review. Your 5 threads: 1 replied, 1 code changed. 2 checks failing');
  assert.equal(prStatusLine({
    own: false, viewer: 'me', meta: { ...theirs, reviewers: [] }, myReview: { state: 'APPROVED', at: '2026-11-24T12:00:00Z' }, reviewers: [], now: NOW,
  }).lead, 'You approved 3 d ago.');
  assert.equal(agoWords('2026-11-27T11:00:00Z', NOW), '1 h ago');
  for (const line of [a, b, d]) {
    assert.doesNotMatch(said(line), /Merging is blocked/);
  }
});

test('the face: the first matching row wins (§3.2), and the caret groups the rest with Open on GitHub last (§3.3)', () => {
  const meta = {
    author: 'me', state: 'OPEN', url: 'https://github.com/o/r/pull/1', ci: { failing: 1 }, reviewers: [], approvedBy: [],
  };
  const reviewers = reviewerStates(meta, [{ author: 'reviewer-one', state: 'CHANGES_REQUESTED', submittedAt: '2026-11-01T00:00:00Z' }]);
  const own = {
    own: true, hosted: true, viewer: 'me', meta, reviewers, eligible: rerequestEligible(reviewers, 'me'), everReviewed: true,
  };
  const labels = (rows) => rows.map((r) => (r.divider ? '┊' : r.label));
  // A: 4 drafts, 1 good.
  const a = { ...own, replies: { all: 4, good: 1, ready: false }, needsYou: 4 };

  assert.deepEqual(prFace(a), { id: 'go-replies', label: 'Review 3 replies', variant: 'secondary', external: false });
  // The sends are offered while replies are to go, each waiting on the rest (tests/reply-comments.test.mjs).
  assert.deepEqual(labels(prMenu(a)), ['Send 4 replies', 'Send and re-request review', 'Re-request review only…', 'See failing checks', 'Re-run failed checks', '┊', 'Address feedback with the agent', 'Fix checks with the agent', '┊', 'Open on GitHub']);
  const aGood = { ...a, replies: { all: 4, good: 4, ready: true } };

  assert.deepEqual(prFace(aGood), {
    id: 'send-replies', label: 'Send 4 replies', variant: 'primary', external: false, description: 'Comments on GitHub with 4 replies, without a verdict',
  });
  assert.deepEqual(labels(prMenu(aGood)).slice(0, 4), ['Send and re-request review', 'Re-request review only…', 'See failing checks', 'Re-run failed checks']);
  assert.equal(prFace({ ...a, replies: { all: 1, good: 0 } }).label, 'Review 1 reply');
  // B: nothing unsent, a dismissed review, nobody asked.
  const bMeta = { ...meta, ci: { failing: 0 } };
  const bReviewers = reviewerStates(bMeta, [{ author: 'reviewer-two', state: 'DISMISSED', submittedAt: '2026-11-01T00:00:00Z' }]);
  const b = {
    ...own, meta: bMeta, reviewers: bReviewers, eligible: rerequestEligible(bReviewers, 'me'), needsYou: 0,
  };

  assert.deepEqual(prFace(b), { id: 'rerequest', label: 'Re-request review…', variant: 'primary', external: false });
  assert.deepEqual(labels(prMenu(b)), ['Open on GitHub']);
  assert.equal(prMenu(b).pop().href, 'https://github.com/o/r/pull/1');
  // The person's own PR never offers approval or a review.
  for (const state of [a, aGood, b]) {
    for (const row of [prFace(state), ...prMenu(state)]) {
      assert.doesNotMatch(String(row.label || ''), /Ship it|Approve|Start the review|See the new commits|Mark all/);
    }
  }
  assert.equal(prFace({ ...b, eligible: [], everReviewed: false }).label, 'Request reviewers…');
  assert.equal(prFace({ ...b, meta: { ...bMeta, draft: true } }).label, 'Mark ready for review');
  assert.deepEqual(prFace({ ...b, meta: { ...bMeta, mergeableState: 'dirty' } }), {
    id: 'conflicts', label: 'Resolve conflicts on GitHub', variant: 'secondary', external: true, href: 'https://github.com/o/r/pull/1/conflicts',
  });
  const approved = { ...bMeta, approvedBy: ['x'], mergeableState: 'clean' };

  assert.equal(prFace({ ...b, meta: approved, eligible: [], reviewers: [] }).label, 'Squash and merge');
  assert.equal(prFace({ ...b, meta: { ...approved, mergeableState: 'behind' }, eligible: [], reviewers: [] }).id, 'update-branch');
  assert.equal(prFace({ ...b, meta: { ...bMeta, reviewers: ['x'] }, reviewers: reviewerStates({ ...bMeta, reviewers: ['x'] }, []), eligible: [] }).id, 'open-github');
  assert.equal(prFace({
    ...b, meta: { ...bMeta, reviewers: ['x'] }, reviewers: reviewerStates({ ...bMeta, reviewers: ['x'] }, []), eligible: [], githubPending: 2,
  }).label, 'Finish on GitHub');
  // C: reviewing, 9 findings, the agent idle.
  const cMeta = { ...meta, author: 'reviewer-three', ci: { failing: 1 } };
  const c = {
    own: false, hosted: true, viewer: 'me', meta: cMeta, reviewers: [], findings: { all: 9, good: 0, ready: false }, filed: true, runExists: true, runIdle: true, prLevelFinding: true,
  };

  assert.equal(prFace(c).label, 'Review 9 findings');
  assert.deepEqual(labels(prMenu(c)), ['Mark all 9 good', 'Ship it without comments', '┊', 'Show the agent', 'Stop the agent', '┊', 'Open on GitHub']);
  const cGood = { ...c, findings: { all: 9, good: 9, ready: true } };

  assert.deepEqual(prFace(cGood), { id: 'post-findings', label: 'Post 9 findings and ask for changes', variant: 'primary', external: false });
  // The face names its verdict, the caret holds the other two, so every verdict is in view (2026-12-05).
  assert.equal(prFace({ ...cGood, verdict: 'shipWithComments' }).label, 'Post 9 findings and approve');
  assert.equal(prFace({ ...cGood, verdict: 'postComments' }).label, 'Post 9 findings as comments only');
  for (const verdict of ['', 'requestChanges', 'shipWithComments', 'postComments']) {
    const all = [prFace({ ...cGood, verdict }).label, ...labels(prMenu({ ...cGood, verdict }))].join(' | ');

    assert.match(all, /ask for changes/, `verdict ${ verdict || '(none)' }: asking for changes is offered`);
    assert.match(all, /approve/, `verdict ${ verdict || '(none)' }: approving is offered`);
    assert.match(all, /comments only/, `verdict ${ verdict || '(none)' }: comments only is offered`);
  }
  assert.deepEqual(labels(prMenu(cGood)).slice(0, 3), ['Post and approve', 'Post as comments only', 'Ship it without comments']);
  assert.deepEqual(labels(prMenu({ ...cGood, verdict: 'postComments' })).slice(0, 2), ['Post and ask for changes', 'Post and approve']);
  assert.ok(labels(prMenu({ ...c, prLevelFinding: false })).includes('Add a summary…'));
  // D: a re-review, one finding filed after the newest commit; then older than it.
  const d = {
    own: false, hosted: true, viewer: 'me', meta: cMeta, reviewers: [], findings: { all: 1, good: 0 }, filed: true, myReview: { state: 'CHANGES_REQUESTED' }, since: { shas: ['a', 'b'] }, findingAfterNewCommits: true, prLevelFinding: true,
  };

  assert.equal(prFace(d).label, 'Review 1 finding');
  // The caret's row keeps its id (the rail's action of that name) and reads as Next up's card does.
  assert.deepEqual(prMenu(d).filter((r) => r.id === 'review-new-commits'), [{ id: 'review-new-commits', label: 'See the new commits' }]);
  assert.deepEqual(labels(prMenu(d)), ['Ship it without comments', '┊', 'See the new commits', '┊', 'Open on GitHub']);
  // The finding is still to go, so its Mark good stays the one filled button and the face is drawn secondary.
  assert.deepEqual(prFace({ ...d, findingAfterNewCommits: false }), { id: 'review-new-commits', label: 'See the new commits', variant: 'secondary', external: false });
  assert.deepEqual(prFace({ ...d, findingAfterNewCommits: false, findings: { all: 1, good: 1 } }), { id: 'review-new-commits', label: 'See the new commits', variant: 'primary', external: false });
  assert.deepEqual(prFace({ ...d, findingAfterNewCommits: false, hosted: false }), { id: 'see-new-commits', label: 'See the new commits', variant: 'secondary', external: false });
  assert.equal(prFace({ ...c, runActive: true }).label, 'Show the agent');
  assert.equal(prFace({
    own: false, viewer: 'me', meta: cMeta, reviewers: [],
  }).label, 'Start the review');
  assert.equal(prFace({ ...c, meta: { ...cMeta, merged: true } }).label, 'Open on GitHub');
  // No workspace: nothing that starts the agent.
  assert.ok(!labels(prMenu({ ...a, hosted: false })).some((l) => /with the agent/.test(l)));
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
    { author: 'mona', state: 'COMMENTED', submittedAt: '2026-11-23T14:42:56Z' },
    { author: 'marcelo', state: 'CHANGES_REQUESTED', submittedAt: '2026-11-24T13:10:47Z' },
    { author: 'mona', state: 'COMMENTED', submittedAt: '2026-11-24T15:29:06Z' },
    { author: 'marcelo', state: 'APPROVED', submittedAt: '2026-11-24T21:01:21Z' },
  ];
  const comments = [
    { id: 1, author: 'marcelo', createdAt: '2026-11-23T10:04:13Z' },
    { id: 2, author: 'marcelo', createdAt: '2026-11-23T10:04:13Z' },
    { id: 3, author: 'mona', createdAt: '2026-11-23T14:42:53Z', inReplyTo: 1 },
    { id: 4, author: 'mona', createdAt: '2026-11-23T14:42:54Z', inReplyTo: 2 },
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
  const { draftsBeyondThreads, timeline: tl, feedEntries: fe } = await import('../components/pr/pr-view.mjs');
  const reviews = [{ id: 6043251896, author: 'reviewer-three', state: 'CHANGES_REQUESTED', body: 'A few things.', submittedAt: '2026-11-24T10:00:00Z' }];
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

  // In the feed the review's draft is a row under it that lands on its tracker item, and needs the person.
  const entries = fe({ items, viewer: 'me', own: true });

  assert.deepEqual(entries.map((e) => [e.key, e.draft, e.trackerId || '', e.needsYou]), [['r:6043251896', false, '', false], ['r:6043251896:drafts', true, 'review-6043251896', true]]);

  // A draft a thread holds is that thread's, and not placed twice.
  const held = draftsBeyondThreads(replyDrafts, [{ id: 9, drafts: [{ id: 1 }] }], reviews);

  assert.equal(held.byReview.size, 0);
  // A quiet "commented" review with a draft answering it is drawn, for the draft.
  assert.equal(tl({ reviews: [{ ...reviews[0], state: 'COMMENTED', body: '' }], reviewDrafts: byReview }).length, 1);
});
