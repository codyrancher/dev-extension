// The GitHub store's pure half: keys, what counts as a change, how a pull request is put
// together from its REST parts, what the event feed and the clock say moved, and the list line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  itemKey, parseItemKey, itemFileName, newItem, takeDetail, isWanted, PART_FROM, assemblePull,
  issueDetailFrom, itemSummary, clockQuery, clockOf, clockMoved, feedMoves, newerId, textHash, threadsFrom,
} from '../ext-api/github-store.mjs';
import { ciFromRest } from '../ci-runs.mjs';

test('keys round-trip and make safe file names', () => {
  assert.equal(itemKey('rancher/dashboard', '19811'), 'rancher/dashboard#19811');
  assert.deepEqual(parseItemKey('rancher/security-ui-exts#857'), { repo: 'rancher/security-ui-exts', number: 857 });
  assert.equal(parseItemKey('nope'), null);
  assert.equal(parseItemKey('a/b#x'), null);
  assert.equal(itemFileName('rancher/dashboard#1'), 'rancher__dashboard__1.json');
});

test('a read that brings back the same thing does not move the revision', () => {
  const item = newItem('o/r', 1);

  assert.equal(takeDetail(item, 'pr', { meta: { title: 'a' } }, 1000), true);
  assert.equal(item.rev, 1);
  assert.equal(item.changedAt, 1000);
  assert.equal(takeDetail(item, 'pr', { meta: { title: 'a' } }, 2000), false);
  assert.equal(item.rev, 1);
  assert.equal(item.readAt, 2000, 'the read is still recorded');
  assert.equal(item.changedAt, 1000);
  assert.equal(takeDetail(item, 'pr', { meta: { title: 'b' } }, 3000), true);
  assert.equal(item.rev, 2);
});

test('a read keeps a mark that arrived while it was reading', () => {
  const item = newItem('o/r', 1);

  item.dirty = 'feed';
  takeDetail(item, 'pr', {}, 1);
  assert.equal(item.dirty, 'feed');
});

test('an item is held while a workspace is about it or a page asked lately', () => {
  const item = newItem('o/r', 1);

  assert.equal(isWanted(item, 100), false);
  item.roles.viewedUntil = 200;
  assert.equal(isWanted(item, 100), true);
  assert.equal(isWanted(item, 300), false);
  item.roles.workspaces = ['pr-1'];
  assert.equal(isWanted(item, 300), true);
});

test('textHash tells different answers apart', () => {
  assert.equal(textHash('abc'), textHash('abc'));
  assert.notEqual(textHash('abc'), textHash('abd'));
  assert.notEqual(textHash(''), textHash(' '));
});

const META = {
  number: 5, title: 'Fix it', body: null, html_url: 'https://github.com/o/r/pull/5', user: { login: 'dev' }, state: 'open', draft: false,
  base: { ref: 'master' }, head: { ref: 'fix', sha: 'abc', repo: { full_name: 'fork/r' } }, additions: 3, deletions: 1, changed_files: 2,
  requested_reviewers: [{ login: 'me' }], requested_teams: [{ slug: 'ui' }], merged: false, mergeable: true, mergeable_state: 'clean',
  labels: [{ name: 'bug' }], assignees: [{ login: 'dev' }], updated_at: '2026-11-12T10:00:00Z',
};

test('a pull request is put together from its parts the way GET /my-work/pr/{n} always answered', () => {
  const parts = {
    meta:       PART_FROM.meta(META),
    reviews:    PART_FROM.reviews([
      { id: 1, user: { login: 'a' }, state: 'APPROVED', submitted_at: '2026-11-12T11:00:00Z' },
      { id: 2, user: { login: 'b' }, state: 'COMMENTED', submitted_at: '2026-11-12T11:05:00Z' },
      { id: 3, user: { login: 'me' }, state: 'PENDING' },
    ]),
    comments:   PART_FROM.comments([{
      id: 9, path: 'a.ts', line: 4, user: { login: 'b' }, body: 'hm', created_at: '2026-11-12T11:06:00Z', in_reply_to_id: null, diff_hunk: '@@',
    }]),
    discussion: PART_FROM.discussion([{ id: 7, user: { login: 'c' }, body: 'hi', created_at: '2026-11-12T09:00:00Z' }]),
    commits:    PART_FROM.commits([{ sha: 'abc', commit: { message: 'one\ntwo', author: { name: 'Dev', date: 'x' }, committer: { date: '2026-11-12T08:00:00Z' } }, author: { login: 'dev' } }]),
    files:      PART_FROM.files([{ filename: 'a.ts', status: 'modified', additions: 3, deletions: 1, patch: '@@' }]),
    checkRuns:  PART_FROM.checkRuns({ check_runs: [{ name: 'ci', status: 'completed', conclusion: 'failure', details_url: 'u', completed_at: '1' }] }),
    statuses:   PART_FROM.statuses({ statuses: [] }),
  };
  const pending = [{ id: 10, path: 'b.ts', line: 1, user: { login: 'me' }, body: 'mine', created_at: 'z' }];
  const d = assemblePull('o/r', parts, pending);

  assert.equal(d.meta.state, 'OPEN');
  assert.equal(d.meta.body, '');
  assert.equal(d.meta.headSha, 'abc');
  assert.equal(d.meta.headRepo, 'fork/r');
  assert.deepEqual(d.meta.reviewers, ['me']);
  assert.deepEqual(d.meta.reviewTeams, ['ui']);
  assert.equal(d.meta.approved, true);
  assert.deepEqual(d.meta.approvedBy, ['a']);
  assert.deepEqual(d.meta.ci, {
    pending: 0, failing: 1, total: 1, failingUrl: 'u',
  });
  assert.equal(d.meta.repo, 'o/r');
  assert.deepEqual(d.reviews.map((r) => r.author), ['a', 'b'], 'a pending review is not a submitted one');
  assert.equal(d.reviews[0].id, undefined, 'the review id is kept in the part, not in the answer');
  assert.deepEqual(d.reviewComments.map((c) => [c.id, c.pending]), [[9, false], [10, true]]);
  assert.equal(d.commits[0].message, 'one');
  assert.equal(d.commits[0].login, 'dev');
  assert.equal(d.discussion[0].author, 'c');
});

test('review threads: who said the last word and whether anyone resolved it, once read', () => {
  const answer = {
    repository: {
      pullRequest: {
        reviewThreads: {
          nodes: [
            { isResolved: false, isOutdated: true, comments: { nodes: [{ author: { login: 'reviewer' }, createdAt: '2026-11-12T11:00:00Z' }] } },
            { isResolved: true, isOutdated: false, comments: { nodes: [] } },
          ],
        },
      },
    },
  };
  const threads = threadsFrom(answer);

  assert.deepEqual(threads, [
    {
      resolved: false, outdated: true, lastAuthor: 'reviewer', lastAt: '2026-11-12T11:00:00Z',
    },
    {
      resolved: true, outdated: false, lastAuthor: '', lastAt: null,
    },
  ]);
  assert.equal(threadsFrom({ repository: { pullRequest: null } }), null, 'no pull request is no answer, not no threads');
  assert.deepEqual(assemblePull('o/r', { meta: PART_FROM.meta(META), threads }).threads, threads);
  assert.equal('threads' in assemblePull('o/r', { meta: PART_FROM.meta(META) }), false, 'not read yet is not none');
  assert.deepEqual(PART_FROM.reviews([{ id: 1, user: { login: 'a' }, state: 'COMMENTED', body: '  ' }, { id: 2, user: { login: 'a' }, state: 'COMMENTED', body: 'why?' }]).map((r) => r.said), [false, true]);
});

test('changes asked for after an approval undo it', () => {
  const d = assemblePull('o/r', {
    meta:    PART_FROM.meta(META),
    reviews: PART_FROM.reviews([
      { id: 1, user: { login: 'a' }, state: 'APPROVED' },
      { id: 2, user: { login: 'b' }, state: 'CHANGES_REQUESTED' },
    ]),
  });

  assert.equal(d.meta.approved, false);
  assert.deepEqual(d.meta.approvedBy, ['a']);
  assert.equal(d.meta.ci, null);
  assert.deepEqual(d.files, []);
});

test('a re-run check replaces the run it re-ran', () => {
  const ci = ciFromRest({
    check_runs: [
      { name: 'ci', status: 'completed', conclusion: 'failure', completed_at: '1' },
      { name: 'ci', status: 'in_progress', started_at: '2' },
    ],
  }, { statuses: [{ context: 'bot', state: 'success', created_at: '1' }] });

  assert.deepEqual(ci, {
    pending: 1, failing: 0, total: 2, failingUrl: null,
  });
});

test('an issue reads as the issue sheet wants it', () => {
  const d = issueDetailFrom('o/r', {
    number:    3,
    title:     'Broken',
    body:      'see',
    url:       'u',
    state:     'OPEN',
    author:    { login: 'x' },
    labels:    { nodes: [{ name: 'bug' }] },
    assignees: { nodes: [{ login: 'me' }] },
    comments:  { totalCount: 41, nodes: [{ databaseId: 1, body: 'b', createdAt: 't', author: { login: 'y' } }] },
  });

  assert.equal(d.meta.state, 'open');
  assert.deepEqual(d.meta.labels, ['bug']);
  assert.equal(d.commentCount, 41);
  assert.deepEqual(d.comments, [{
    id: 1, author: 'y', body: 'b', createdAt: 't',
  }]);
});

test('the list line says what a row needs and nothing that moves on its own', () => {
  const item = newItem('o/r', 5);

  item.roles.workspaces = ['lte-pr-5'];
  assert.equal(itemSummary(item, 0).title, undefined, 'an unread item is just its key');
  takeDetail(item, 'pr', assemblePull('o/r', {
    meta:       PART_FROM.meta({ ...META, merged: true, state: 'closed' }),
    discussion: PART_FROM.discussion([{ id: 1, user: { login: 'c' }, body: 'x', created_at: '2026-11-12T09:00:00Z' }]),
    reviews:    PART_FROM.reviews([{ id: 1, user: { login: 'a' }, state: 'APPROVED', submitted_at: '2026-11-12T12:00:00Z' }]),
    commits:    PART_FROM.commits([{ sha: 'a', commit: { committer: { date: '2026-11-12T08:00:00Z' } } }]),
  }), Date.parse('2026-11-12T13:00:00Z'));
  const line = itemSummary(item, 0);

  assert.equal(line.state, 'merged');
  assert.equal(line.lastCommentAt, '2026-11-12T12:00:00Z');
  assert.equal(line.lastCommitAt, '2026-11-12T08:00:00Z');
  assert.deepEqual(line.workspaces, ['lte-pr-5']);
  assert.equal(line.comments, 1);
  assert.equal(line.checkedAt, '2026-11-12T13:00:00.000Z');
  assert.equal(line.body, undefined, 'bodies stay out of the list');
});

test('the clock query asks every item by alias, and a clock that moved says so', () => {
  const q = clockQuery([{ repo: 'o/r', number: 1 }, { repo: 'a/b', number: 2 }]);

  assert.match(q, /c0: repository\(owner: "o", name: "r"\) \{ issueOrPullRequest\(number: 1\)/);
  assert.match(q, /c1: repository\(owner: "a", name: "b"\)/);
  assert.match(q, /rateLimit/);

  const pr = clockOf({
    __typename: 'PullRequest', updatedAt: 't1', state: 'OPEN', headRefOid: 'h', commits: { nodes: [{ commit: { statusCheckRollup: { state: 'PENDING' } } }] },
  });

  // Since step B4a the clock also carries mergeability and the review decision ('' when not asked).
  assert.deepEqual(pr, {
    kind: 'pr', updatedAt: 't1', state: 'OPEN', head: 'h', checks: 'PENDING', mergeable: '', mergeState: '', decision: '',
  });
  assert.equal(clockOf(null), null);
  assert.equal(clockOf({ __typename: 'Issue', updatedAt: 't', state: 'OPEN' }).kind, 'issue');
  assert.equal(clockMoved(null, pr), true, 'never seen: read it once');
  assert.equal(clockMoved(pr, { ...pr }), false);
  assert.equal(clockMoved(pr, { ...pr, checks: 'SUCCESS' }), true, 'a check finishing moves no updatedAt');
  assert.equal(clockMoved(pr, { ...pr, head: 'h2' }), true, 'a push to a fork');
  assert.equal(clockMoved(pr, null), false);
});

test('event ids compare as the growing numbers they are', () => {
  assert.equal(newerId('100', '99'), true);
  assert.equal(newerId('99', '100'), false);
  assert.equal(newerId('100', '100'), false);
  assert.equal(newerId('5', ''), true);
});

const FEED = [
  {
    id: '105', type: 'PullRequestReviewEvent', actor: { login: 'a' }, payload: { action: 'created', pull_request: { number: 5 } }, created_at: 't5',
  },
  {
    id: '104', type: 'IssueCommentEvent', actor: { login: 'b' }, payload: { action: 'created', issue: { number: 3 } },
  },
  {
    id: '103', type: 'PushEvent', payload: { ref: 'refs/heads/fix-branch' },
  },
  {
    id: '102', type: 'PullRequestEvent', payload: { action: 'review_requested', number: 8, requested_reviewer: { login: 'Me' } },
  },
  {
    id: '101', type: 'IssuesEvent', payload: { action: 'labeled', issue: { number: 3 } },
  },
  {
    id: '100', type: 'IssuesEvent', payload: { action: 'assigned', issue: { number: 4 }, assignee: { login: 'me' } },
  },
];

test('a first read of a feed reports nothing: it all happened before anybody listened', () => {
  const moves = feedMoves(FEED, { me: 'me' });

  assert.equal(moves.numbers.size, 0);
  assert.equal(moves.branches.size, 0);
  assert.equal(moves.concerns, false);
  assert.equal(moves.newest, '105');
});

test('a feed says which items moved since the last event seen, and whether any concerns the viewer', () => {
  const moves = feedMoves(FEED, { after: '100', me: 'me' });

  assert.deepEqual([...moves.numbers.keys()].sort(), [3, 5, 8]);
  assert.equal(moves.numbers.get(3).type, 'IssueCommentEvent', 'the newest thing that happened to it');
  assert.equal(moves.numbers.get(5).actor, 'a');
  assert.deepEqual([...moves.branches], ['fix-branch']);
  assert.equal(moves.concerns, true, 'a review asked of the viewer, matched without regard to case');
  assert.equal(moves.newest, '105');
  assert.equal(feedMoves(FEED, { after: '105', me: 'me' }).numbers.size, 0);
  assert.equal(feedMoves(FEED, { after: '102', me: 'someone-else' }).concerns, false);
});

/* ── Writes made through dev-api ───────────────────────────────────────────────────────────── */

const W = await import('../ext-api/github-store.mjs');
const me = { login: 'codyrancher' };

test('only the writes a page makes are passed to GitHub', () => {
  assert.ok(W.writeAllowed('POST', '/repos/rancher/dashboard/pulls/9/reviews'));
  assert.ok(W.writeAllowed('DELETE', '/repos/rancher/dashboard/pulls/comments/123'));
  assert.ok(W.writeAllowed('PUT', '/repos/rancher/dashboard/pulls/9/merge'));
  assert.ok(W.writeAllowed('POST', '/repos/rancher/dashboard/actions/runs/77/rerun-failed-jobs'));
  assert.equal(W.writeAllowed('DELETE', '/repos/rancher/dashboard'), false, 'not a repository');
  assert.equal(W.writeAllowed('PUT', '/repos/rancher/dashboard/contents/x.md'), false, 'not a file');
  assert.equal(W.writeAllowed('GET', '/repos/rancher/dashboard/pulls/9'), false, 'reads are not writes');
  assert.equal(W.writeAllowed('POST', '/repos/rancher/dashboard/pulls/9/reviews/../../../hooks'), false);
});

test('a review asking for changes is on the item at once: the review, its comments, and me off the reviewers', () => {
  const effect = W.writeEffect('POST', '/repos/rancher/security-ui-exts/pulls/857/reviews', {
    event: 'REQUEST_CHANGES', body: 'see inline', comments: [{ path: 'a.vue', line: 12, side: 'RIGHT', body: 'Automatic removal assumes the worst' }],
  }, {
    id: 99, user: me, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-13T15:00:37Z',
  }, null, Date.parse('2026-11-13T15:00:38Z'));

  assert.deepEqual(effect.item, { repo: 'rancher/security-ui-exts', number: 857 });
  assert.deepEqual(effect.fetch, [{ path: '/repos/rancher/security-ui-exts/pulls/857/reviews/99/comments?per_page=100', part: 'comments' }]);
  const values = W.applyOps({
    meta: { reviewers: ['codyrancher', 'someone'], updatedAt: '2026-11-13T14:00:00Z' }, reviews: [], comments: [],
  }, effect.ops);

  assert.deepEqual(values.reviews, [{
    id: 99, author: 'codyrancher', state: 'CHANGES_REQUESTED', submittedAt: '2026-11-13T15:00:37Z', said: false,
  }]);
  assert.deepEqual(values.meta.reviewers, ['someone']);
  assert.equal(values.comments.length, 1);
  assert.equal(values.comments[0].body, 'Automatic removal assumes the worst');
  assert.equal(values.comments[0].author, 'codyrancher');
  const detail = W.assemblePull('rancher/security-ui-exts', values, []);

  assert.deepEqual(detail.reviews.map((r) => r.state), ['CHANGES_REQUESTED'], 'what the stage reads');
});

test('a read that has not caught up cannot take the write back off; one that has, ends it', () => {
  const at = Date.parse('2026-11-13T15:00:38Z');
  const ops = W.writeEffect('POST', '/repos/a/b/pulls/9/reviews', {}, { id: 99, user: me, state: 'APPROVED', submitted_at: '2026-11-13T15:00:37Z' }).ops;
  const held = ops.map((op) => ({ op, at }));
  const stale = { meta: { reviewers: ['codyrancher'], updatedAt: '2026-11-13T14:00:00Z' }, reviews: [] };
  const lagging = W.withWrites(stale, held, at + 3_000);

  assert.equal(lagging.values.reviews.length, 1, 'still shown');
  assert.equal(lagging.held.length, 2);
  const caughtUp = W.withWrites({
    meta: { reviewers: [], updatedAt: '2026-11-13T15:00:37Z' }, reviews: [{ id: 99, author: 'codyrancher', state: 'APPROVED', submittedAt: '2026-11-13T15:00:37Z' }],
  }, held, at + 10_000);

  assert.equal(caughtUp.held.length, 0, 'the read shows it: nothing held');
  assert.equal(W.withWrites(stale, held, at + W.WRITE_HOLD_MS + 1).held.length, 0, 'and nothing is held for ever');
});

test('a read made after the write is GitHub\'s word on the item\'s own fields, even where they moved on since', () => {
  const at = Date.parse('2026-11-13T15:00:38Z');
  const held = [{ op: { part: 'meta', merge: { reviewers: ['a'] } }, at }];
  const later = { meta: { reviewers: ['a', 'b'], updatedAt: '2026-11-13T15:01:10Z' } };

  assert.deepEqual(W.withWrites(later, held, at + 40_000).values.meta.reviewers, ['a', 'b'], 'someone else added since: not undone');
});

test('a reply, an edit and a delete are each one edit, and a comment\'s pull request is told when the path cannot say', () => {
  const reply = W.writeEffect('POST', '/repos/a/b/pulls/9/comments/5/replies', { body: 'ok' }, {
    id: 6, user: me, body: 'ok', path: 'x.js', line: 3, in_reply_to_id: 5, created_at: '2026-11-13T15:00:00Z',
  });

  assert.equal(reply.ops[0].add.inReplyTo, 5);
  const edit = W.writeEffect('PATCH', '/repos/a/b/pulls/comments/6', { body: 'better' }, {
    id: 6, user: me, body: 'better', path: 'x.js', line: 3, pull_request_url: 'https://api.github.com/repos/a/b/pulls/9',
  });

  assert.deepEqual(edit.item, { repo: 'a/b', number: 9 });
  assert.equal(W.applyOps({ comments: [reply.ops[0].add] }, edit.ops).comments[0].body, 'better');
  const gone = W.writeEffect('DELETE', '/repos/a/b/pulls/comments/6', undefined, null, { repo: 'a/b', number: 9 });

  assert.deepEqual(gone.item, { repo: 'a/b', number: 9 });
  assert.deepEqual(W.applyOps({ comments: [reply.ops[0].add] }, gone.ops).comments, []);
  assert.equal(W.writeEffect('DELETE', '/repos/a/b/pulls/comments/6', undefined, null).item, null, 'no number anywhere: nothing to put it on');
});

test('a merge, reviewers and an edit of the pull request change only what they changed', () => {
  const merged = W.applyOps({ meta: { state: 'OPEN', merged: false } }, W.writeEffect('PUT', '/repos/a/b/pulls/9/merge', {}, { merged: true, sha: 'abc' }).ops).meta;

  assert.equal(merged.merged, true);
  assert.equal(merged.state, 'CLOSED');
  const pr = {
    number: 9, title: 'T2', body: 'B', state: 'open', draft: false, base: { ref: 'main' }, head: { sha: 'new' }, updated_at: '2026-11-13T15:00:00Z', requested_reviewers: [{ login: 'x' }], requested_teams: [],
  };
  const reviewers = W.writeEffect('POST', '/repos/a/b/pulls/9/requested_reviewers', { reviewers: ['x'] }, pr).ops[0].merge;

  assert.deepEqual(reviewers, { reviewers: ['x'], reviewTeams: [] });
  const edit = W.writeEffect('PATCH', '/repos/a/b/pulls/9', { title: 'T2' }, pr).ops[0].merge;

  assert.deepEqual(Object.keys(edit).sort(), ['baseRef', 'body', 'draft', 'state', 'title'], 'not the head or the time it happened to answer with');
  assert.deepEqual(W.opsFor('pr', [{ part: 'meta', merge: { state: 'closed' } }])[0].merge.state, 'CLOSED');
});

test('an issue\'s comment and assignees go on its own detail, and its count moves', () => {
  const comment = W.writeEffect('POST', '/repos/a/b/issues/12/comments', { body: 'hi' }, {
    id: 1, user: me, body: 'hi', created_at: '2026-11-13T15:00:00Z',
  });
  const assigned = W.writeEffect('POST', '/repos/a/b/issues/12/assignees', { assignees: ['codyrancher'] }, { assignees: [me] });
  const detail = W.applyToIssue({ meta: { state: 'open', assignees: [] }, comments: [], commentCount: 4 }, [...comment.ops, ...assigned.ops]);

  assert.deepEqual(detail.comments.map((c) => c.body), ['hi']);
  assert.equal(detail.commentCount, 5);
  assert.deepEqual(detail.meta.assignees, ['codyrancher']);
  const closed = W.applyToIssue({ meta: { state: 'open' }, comments: [] }, W.writeEffect('PATCH', '/repos/a/b/issues/12', { state: 'closed' }, { state: 'closed' }).ops);

  assert.equal(closed.meta.state, 'closed');
});
