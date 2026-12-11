// Step B4a of the data-model refactor: GitHub targeted reads (proposed-model.md §6, step 15), in
// external-services-api's GitHub store (agents/docs/data-model/refactor-plan.md, step B).
//
// What is pinned here:
//   - the event-to-part map, whole: every event type and pull request action it names, an unknown
//     type or action read whole, and a feed page's events for one item put together;
//   - what a moved clock reads (the head, the checks, the state, mergeability, the review decision,
//     `updatedAt`), what a meta read that changed says moved with it, and what a write confirms;
//   - the store run whole against a fake GitHub: a comment, a review and a push each read their
//     parts and no others, a recheck repeats only those, an open item is revalidated after an hour
//     and a closed one never, the clock asks for mergeability with the preview and falls back
//     without it, and what is kept on disk makes a restart read only what moved;
//   - GET /github/ci from the store, in the shape it answered when it read GitHub on every call;
//   - the browser no longer looks up a fix's pull request: the PR tab takes the status's;
//   - what did not move: the versions, agents-api's, the agent pod's hashed seed files.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { githubService, GH_SERVICE_VERSION } from '../ext-api/github-service.mjs';
import { EXT_HTTP_VERSION } from '../ext-api/ext-http.mjs';
import { EXT_SERVICES_VERSION, EXT_SERVICES_SINCE } from '../dev-api/external-services.mjs';
import {
  EVENT_PARTS, PULL_ACTION_PARTS, PULL_PARTS, PUSH_PARTS, PART_FROM, PART_SHAPE, CLOCK_ACCEPT, CLOCK_MERGE_FIELDS, REVALIDATE_MS,
  eventParts, feedMoves, clockOf, clockParts, clockMoved, clockQuery, clockFieldsRefused, metaParts, metaCounts, writeParts, writeEffect,
  partsUnion, isFullRead, partCurrent, itemOpen, ciFromParts, newItem,
} from '../ext-api/github-store.mjs';
import { latestRuns } from '../ci-runs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');

// ── The event-to-part map ─────────────────────────────────────────────────────────────────────

test('the map: each event type to the parts it moved', () => {
  assert.deepEqual(eventParts('IssueCommentEvent', 'created'), ['discussion'], 'a comment on the conversation');
  assert.deepEqual(eventParts('IssueCommentEvent', 'edited'), ['discussion'], 'edited or deleted alike');
  assert.deepEqual(eventParts('PullRequestReviewEvent', 'created'), ['comments', 'reviews'], 'a review and the inline comments it left');
  assert.deepEqual(eventParts('PullRequestReviewEvent', 'dismissed'), ['comments', 'reviews']);
  assert.deepEqual(eventParts('PullRequestReviewCommentEvent', 'created'), ['comments', 'reviews'], 'a review comment, and the review it belongs to');
  assert.deepEqual(eventParts('PullRequestReviewThreadEvent', 'resolved'), ['comments']);
  assert.deepEqual(eventParts('IssuesEvent', 'labeled'), ['meta'], 'an issue event on a pull request\'s number is a field of it');
  assert.deepEqual(eventParts('PushEvent'), ['meta', 'files', 'commits', 'checks'], 'a push: the head and what hangs off it');
  assert.deepEqual(PUSH_PARTS, ['meta', 'files', 'commits', 'checks']);
});

test('the map: a pull request\'s own events by action', () => {
  assert.deepEqual(eventParts('PullRequestEvent', 'synchronize'), PUSH_PARTS, 'a push to its branch');
  for (const action of ['closed', 'reopened', 'edited', 'assigned', 'unassigned', 'labeled', 'unlabeled', 'review_requested', 'review_request_removed',
    'ready_for_review', 'converted_to_draft', 'milestoned', 'demilestoned', 'locked', 'unlocked', 'auto_merge_enabled', 'auto_merge_disabled']) {
    assert.deepEqual(eventParts('PullRequestEvent', action), ['meta'], action);
  }
  assert.deepEqual(eventParts('PullRequestEvent', 'opened'), PULL_PARTS, 'just opened: nothing held to read a part of');
});

test('the map: an unknown type, an unknown action, or no action at all is a full read', () => {
  assert.deepEqual(eventParts('SomethingNewEvent', 'created'), PULL_PARTS);
  assert.deepEqual(eventParts('PullRequestEvent', 'something_new'), PULL_PARTS);
  assert.deepEqual(eventParts('PullRequestEvent', ''), PULL_PARTS);
  assert.deepEqual(eventParts(''), PULL_PARTS);
  assert.equal(isFullRead(eventParts('SomethingNewEvent')), true);
});

test('the map is whole: every entry is parts, in order, and every type and action has a test above', () => {
  const tested = new Set(['IssueCommentEvent', 'PullRequestReviewEvent', 'PullRequestReviewCommentEvent', 'PullRequestReviewThreadEvent', 'IssuesEvent', 'PushEvent']);

  assert.deepEqual(Object.keys(EVENT_PARTS).sort(), [...tested].sort(), 'a type added to the map is added to the test');
  for (const [type, parts] of Object.entries(EVENT_PARTS)) {
    assert.deepEqual(partsUnion(parts), eventParts(type), `${ type }: only parts, in PULL_PARTS order`);
    assert.ok(parts.length && !isFullRead(parts), `${ type }: some parts, not all - all is what an unknown type gets`);
  }
  assert.equal(Object.keys(PULL_ACTION_PARTS).length, 18, 'an action added to the map is added to the test');
  for (const [action, parts] of Object.entries(PULL_ACTION_PARTS)) {
    assert.ok(parts.every((p) => PULL_PARTS.includes(p)) && !isFullRead(parts), action);
  }
});

test('parts put together keep their order and drop what is not a part', () => {
  assert.deepEqual(partsUnion(['checks', 'meta'], ['discussion', 'meta', 'issue', '']), ['meta', 'discussion', 'checks']);
  assert.deepEqual(partsUnion(), []);
  assert.deepEqual(PULL_PARTS, ['meta', 'files', 'comments', 'discussion', 'reviews', 'commits', 'checks']);
  assert.equal(isFullRead(PULL_PARTS), true);
  assert.equal(isFullRead(PUSH_PARTS), false);
  assert.equal(isFullRead(null), false);
});

// ── The feed ──────────────────────────────────────────────────────────────────────────────────

const ev = (id, type, payload, actor = 'someone') => ({
  id: String(id), type, actor: { login: actor }, payload, created_at: `2026-11-14T10:00:${ String(id).slice(-2) }Z`,
});

test('a feed page: every event naming an item since the last one seen, its parts put together', () => {
  const page = [
    ev(205, 'PullRequestReviewEvent', { action: 'created', pull_request: { number: 5 } }, 'carol'),
    ev(204, 'IssueCommentEvent', { action: 'created', issue: { number: 5 } }),
    ev(203, 'PullRequestEvent', { action: 'labeled', number: 6 }),
    ev(202, 'IssueCommentEvent', { action: 'created', issue: { number: 6 } }),
    ev(201, 'IssuesEvent', { action: 'closed', issue: { number: 9 } }),
    ev(200, 'IssueCommentEvent', { action: 'created', issue: { number: 7 } }),
  ];
  const moves = feedMoves(page, { after: '200' });

  assert.deepEqual([...moves.numbers.keys()].sort(), [5, 6, 9]);
  assert.deepEqual(moves.numbers.get(5).parts, ['comments', 'discussion', 'reviews'], 'a comment and a review on one item: both');
  assert.equal(moves.numbers.get(5).type, 'PullRequestReviewEvent', 'what happened to it last is still the newest');
  assert.equal(moves.numbers.get(5).actor, 'carol');
  assert.deepEqual(moves.numbers.get(6).parts, ['meta', 'discussion']);
  assert.deepEqual(moves.numbers.get(9).parts, ['meta'], 'an issue\'s parts are moot - it is one read - but said all the same');
  assert.equal(moves.numbers.has(7), false, 'seen before');
});

test('a feed page: an unknown type naming an item reads it whole; one naming nothing is nothing; a push is a branch', () => {
  const moves = feedMoves([
    ev(303, 'SomethingNewEvent', { pull_request: { number: 5 } }),
    ev(302, 'IssueCommentEvent', { action: 'created', issue: { number: 5 } }),
    ev(301, 'WatchEvent', { action: 'started' }),
    ev(300, 'PushEvent', { ref: 'refs/heads/fix' }),
  ], { after: '299' });

  assert.deepEqual(moves.numbers.get(5).parts, PULL_PARTS, 'whole, whatever else named it');
  assert.equal(moves.numbers.size, 1, 'a star names no item');
  assert.deepEqual([...moves.branches], ['fix']);
  assert.equal(feedMoves([ev(400, 'IssueCommentEvent', { issue: { number: 5 } })]).numbers.size, 0, 'a first read still reports nothing');
});

// ── The clock ─────────────────────────────────────────────────────────────────────────────────

const CLOCK = {
  kind: 'pr', updatedAt: 't1', state: 'OPEN', head: 'abc', checks: 'SUCCESS', mergeable: 'MERGEABLE', mergeState: 'CLEAN', decision: 'REVIEW_REQUIRED',
};

test('the clock query asks for mergeability and the review decision, or not, by alias as before', () => {
  const q = clockQuery([{ repo: 'o/r', number: 5 }]);

  assert.match(q, /c0: repository\(owner: "o", name: "r"\) \{ issueOrPullRequest\(number: 5\)/);
  assert.match(q, /\.\.\. on PullRequest \{ updatedAt state headRefOid mergeable mergeStateStatus reviewDecision commits\(last: 1\)/);
  assert.match(q, /\.\.\. on Issue \{ updatedAt state \}/, 'an issue has none of them');
  const plain = clockQuery([{ repo: 'o/r', number: 5 }], { merge: false });

  assert.doesNotMatch(plain, /mergeable|mergeStateStatus|reviewDecision/);
  assert.deepEqual(CLOCK_MERGE_FIELDS, ['mergeable', 'mergeStateStatus', 'reviewDecision']);
  assert.equal(CLOCK_ACCEPT, 'application/vnd.github.merge-info-preview+json');
  assert.equal(clockFieldsRefused('GitHub 200: Field \'mergeStateStatus\' doesn\'t exist on type \'PullRequest\''), true);
  assert.equal(clockFieldsRefused('GitHub 502: Bad gateway'), false);
  assert.deepEqual(clockOf({
    __typename: 'PullRequest', updatedAt: 't1', state: 'OPEN', headRefOid: 'abc', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'REVIEW_REQUIRED', commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
  }), CLOCK);
});

test('a moved clock reads what moved', () => {
  assert.deepEqual(clockParts(CLOCK, { ...CLOCK }), [], 'still');
  assert.deepEqual(clockParts(CLOCK, { ...CLOCK, head: 'def', updatedAt: 't2' }), ['meta', 'files', 'commits', 'checks'], 'a push, a fork\'s too');
  assert.deepEqual(clockParts(CLOCK, { ...CLOCK, checks: 'FAILURE' }), ['checks'], 'the checks alone: a check finishing moves no updatedAt');
  assert.deepEqual(clockParts(CLOCK, { ...CLOCK, state: 'MERGED', updatedAt: 't2' }), ['meta']);
  assert.deepEqual(clockParts(CLOCK, { ...CLOCK, updatedAt: 't2' }), ['meta'], 'meta, which says what else moved (metaParts)');
  assert.deepEqual(clockParts(CLOCK, { ...CLOCK, mergeable: 'CONFLICTING', mergeState: 'DIRTY' }), ['meta'], 'its base moved under it: what revalidation was for');
  assert.deepEqual(clockParts(CLOCK, { ...CLOCK, mergeState: 'BEHIND' }), ['meta']);
  assert.deepEqual(clockParts(CLOCK, { ...CLOCK, decision: 'APPROVED' }), ['meta', 'reviews'], 'a decision: the reviews, and the reviewer it took off the list');
  assert.deepEqual(clockParts(CLOCK, { ...CLOCK, mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' }), [], 'GitHub working it out again: its answer is what is read');
  assert.deepEqual(clockParts({ ...CLOCK, mergeable: 'UNKNOWN' }, CLOCK), ['meta'], 'and the answer is');
  assert.deepEqual(clockParts(null, CLOCK), PULL_PARTS, 'no last clock: nothing says what happened in between');
  assert.deepEqual(clockParts({ ...CLOCK, kind: 'issue' }, CLOCK), PULL_PARTS);
  assert.deepEqual(clockParts(CLOCK, null), []);
  assert.equal(clockMoved(CLOCK, { ...CLOCK, checks: 'FAILURE' }), true);
  assert.equal(clockMoved(CLOCK, { ...CLOCK, mergeable: 'UNKNOWN' }), false);
  const plain = {
    ...CLOCK, mergeable: '', mergeState: '', decision: '',
  };

  assert.deepEqual(clockParts(plain, { ...plain }), [], 'a clock read without the new fields is still still');
});

// ── What meta says ────────────────────────────────────────────────────────────────────────────

const META_RAW = {
  number: 5, title: 'Fix it', body: '', html_url: 'https://github.com/o/r/pull/5', user: { login: 'dev' }, state: 'open', draft: false, base: { ref: 'main' },
  head: { ref: 'fix', sha: 'abc', repo: { full_name: 'o/r' } }, additions: 1, deletions: 0, changed_files: 1, requested_reviewers: [{ login: 'alice' }],
  requested_teams: [], merged: false, mergeable: true, mergeable_state: 'clean', labels: [], assignees: [], updated_at: '2026-11-14T10:00:00Z',
  comments: 0, review_comments: 0, commits: 1,
};
const metaPart = (over = {}) => ({ value: PART_FROM.meta({ ...META_RAW, ...over }), counts: metaCounts({ ...META_RAW, ...over }) });

test('a meta read that changed says which other parts moved with it', () => {
  const was = metaPart();

  assert.deepEqual(metaCounts(META_RAW), { comments: 0, reviewComments: 0, commits: 1 });
  assert.deepEqual(metaParts(was, metaPart({ title: 'Fix it properly', updated_at: '2026-11-14T10:05:00Z' })), [], 'a field of its own explains its updatedAt');
  assert.deepEqual(metaParts(was, metaPart({ comments: 1, updated_at: '2026-11-14T10:05:00Z' })), ['discussion'], 'a comment the feed has not delivered yet');
  assert.deepEqual(metaParts(was, metaPart({ review_comments: 2 })), ['comments']);
  assert.deepEqual(metaParts(was, metaPart({ head: { ref: 'fix', sha: 'def', repo: { full_name: 'fork/r' } }, commits: 2 })), ['files', 'commits', 'checks'], 'a push to a fork');
  assert.deepEqual(metaParts(was, metaPart({ base: { ref: 'release-2.13' } })), ['files', 'commits'], 'a new base');
  assert.deepEqual(metaParts(was, metaPart({ additions: 9 })), ['files']);
  assert.deepEqual(metaParts(was, metaPart({ requested_reviewers: [] })), ['reviews'], 'a reviewer off the list is a review');
  assert.deepEqual(metaParts(was, metaPart({ updated_at: '2026-11-14T10:05:00Z' })), ['reviews'], 'updated with nothing to show for it: a review with no inline comments');
  assert.deepEqual(metaParts(was, metaPart({ mergeable: false, mergeable_state: 'dirty' })), [], 'mergeability alone moves no part');
  assert.deepEqual(metaParts({ value: was.value }, metaPart()), ['comments', 'discussion', 'commits'], 'counters not held yet (kept from before B4a): read once');
  assert.deepEqual(metaParts(undefined, metaPart()), [], 'a first read is a whole read anyway');
});

test('a write is confirmed by reading the parts it touched', () => {
  const me = { login: 'alice' };
  const review = writeEffect('POST', '/repos/o/r/pulls/5/reviews', { event: 'COMMENT', comments: [{ path: 'a.js', line: 1, body: 'hm' }] }, { id: 77, user: me, state: 'COMMENTED' });

  assert.deepEqual(writeParts('/repos/o/r/pulls/5/reviews', review.ops), ['meta', 'comments', 'reviews']);
  const comment = writeEffect('POST', '/repos/o/r/issues/5/comments', { body: 'ok' }, { id: 3, user: me, body: 'ok' });

  assert.deepEqual(writeParts('/repos/o/r/issues/5/comments', comment.ops), ['meta', 'discussion']);
  assert.deepEqual(writeParts('/repos/o/r/pulls/5/merge', writeEffect('PUT', '/repos/o/r/pulls/5/merge', {}, { merged: true }).ops), ['meta']);
  assert.deepEqual(writeParts('/repos/o/r/actions/runs/77/rerun-failed-jobs', []), ['checks'], 'a re-run is the checks');
  assert.deepEqual(writeParts('/repos/o/r/actions/jobs/78/rerun', []), ['checks']);
  assert.deepEqual(writeParts('/repos/o/r/git/refs/heads/fix', []), PULL_PARTS, 'nothing edited: read whole');
});

test('open, closed and merged', () => {
  const pr = newItem('o/r', 5);

  assert.equal(itemOpen(pr), true, 'not read yet');
  pr.kind = 'pr';
  pr.detail = { meta: { state: 'OPEN', merged: false } };
  assert.equal(itemOpen(pr), true);
  pr.detail.meta.state = 'DRAFT';
  assert.equal(itemOpen(pr), true);
  pr.detail.meta = { state: 'CLOSED', merged: true };
  assert.equal(itemOpen(pr), false);
  pr.detail.meta = { state: 'CLOSED', merged: false };
  assert.equal(itemOpen(pr), false);
  const issue = Object.assign(newItem('o/r', 9), { kind: 'issue', detail: { meta: { state: 'open' } } });

  assert.equal(itemOpen(issue), true);
  issue.detail.meta.state = 'closed';
  assert.equal(itemOpen(issue), false);
});

// ── CI from the store ─────────────────────────────────────────────────────────────────────────

const RUNS = {
  total_count: 4,
  check_runs: [
    {
      id: 11, name: 'unit', status: 'completed', conclusion: 'failure', started_at: '2026-11-14T10:00:00Z', completed_at: '2026-11-14T10:04:00Z',
      details_url: 'https://github.com/o/r/actions/runs/1/job/901', html_url: 'https://github.com/o/r/runs/11', output: { title: 'Unit tests failed', summary: `${ 'x'.repeat(700) }`, annotations_count: 2 }, app: { slug: 'github-actions' },
    },
    {
      id: 12, name: 'lint', status: 'completed', conclusion: 'success', started_at: '2026-11-14T10:00:00Z', completed_at: '2026-11-14T10:01:00Z',
      details_url: 'https://github.com/o/r/actions/runs/1/job/902', html_url: 'https://github.com/o/r/runs/12', output: { title: null, summary: null, annotations_count: 0 },
    },
    {
      id: 10, name: 'unit', status: 'completed', conclusion: 'success', started_at: '2026-11-14T09:00:00Z', completed_at: '2026-11-14T09:04:00Z',
      details_url: 'https://github.com/o/r/actions/runs/0/job/900', html_url: 'https://github.com/o/r/runs/10', output: { title: 'old', summary: '', annotations_count: 0 },
    },
    {
      id: 14, name: 'e2e', status: 'completed', conclusion: 'cancelled', started_at: '2026-11-14T10:00:00Z', completed_at: '2026-11-14T10:09:00Z',
      details_url: 'https://ci.example/build/14', html_url: 'https://github.com/o/r/runs/14', output: { title: 'Cancelled', summary: 'by a push', annotations_count: 0 },
    },
  ],
};
const STATUS = {
  state: 'failure',
  statuses: [
    { id: 21, context: 'ci/jenkins', state: 'failure', description: 'Jenkins said no', target_url: 'https://ci/1', created_at: '2026-11-14T10:00:00Z' },
    { id: 22, context: 'ci/dco', state: 'success', description: 'ok', target_url: 'https://ci/2', created_at: '2026-11-14T10:00:00Z' },
  ],
};

/** What GET /github/ci answered before step B4a, when it read GitHub on every call: the code as it was. */
function ciAsItWas(num, meta, checkRuns, statuses) {
  const BAD_CONCLUSIONS = ['failure', 'timed_out', 'startup_failure', 'action_required', 'cancelled'];
  const jobIdFrom = (url) => {
    const m = String(url || '').match(/\/job\/(\d+)/);

    return m ? Number(m[1]) : null;
  };
  const sha = meta.head?.sha;
  const checks = latestRuns(checkRuns)
    .filter((r) => BAD_CONCLUSIONS.includes(String(r.conclusion || '').toLowerCase()))
    .map((r) => ({
      id:          r.id,
      kind:        'check',
      name:        r.name,
      conclusion:  r.conclusion,
      url:         r.html_url,
      title:       r.output?.title || null,
      summary:     (r.output?.summary || '').slice(0, 600) || null,
      annotations: r.output?.annotations_count || 0,
      jobId:       jobIdFrom(r.details_url || r.html_url),
    }));

  for (const st of statuses?.statuses || []) {
    if (['failure', 'error'].includes(String(st.state || '').toLowerCase())) {
      checks.push({
        id: st.id, kind: 'status', name: st.context, conclusion: st.state, url: st.target_url, title: st.description || null, summary: null, annotations: 0, jobId: null,
      });
    }
  }

  return { pr: num, sha, checks };
}

test('the failing checks from the held parts are what reading GitHub answered', () => {
  const parts = {
    meta:      { value: PART_FROM.meta(META_RAW) },
    checkRuns: { value: PART_FROM.checkRuns(RUNS) },
    statuses:  { value: PART_FROM.statuses(STATUS) },
  };
  const answer = ciFromParts(5, parts);

  assert.deepEqual(answer, ciAsItWas(5, META_RAW, RUNS, STATUS));
  assert.deepEqual(answer.checks.map((c) => [c.id, c.kind, c.jobId]), [[11, 'check', 901], [14, 'check', null], [21, 'status', null]]);
  assert.equal(answer.checks[0].summary.length, 600);
  assert.deepEqual(Object.keys(answer.checks[0]), ['id', 'kind', 'name', 'conclusion', 'url', 'title', 'summary', 'annotations', 'jobId'], 'the documented shape');
  assert.deepEqual(ciFromParts(5, {}), { pr: 5, sha: '', checks: [] });
});

test('the check parts keep the ids and what each run said, cut where the answer cut it, in a new shape', () => {
  const run = PART_FROM.checkRuns(RUNS).check_runs[0];

  assert.equal(run.id, 11);
  assert.deepEqual(run.output, { title: 'Unit tests failed', summary: 'x'.repeat(600), annotations_count: 2 });
  assert.equal(run.app, undefined, 'only what is read');
  assert.deepEqual(PART_FROM.statuses(STATUS).statuses[0], {
    id: 21, context: 'ci/jenkins', state: 'failure', description: 'Jenkins said no', created_at: '2026-11-14T10:00:00Z', target_url: 'https://ci/1',
  });
  assert.deepEqual(PART_SHAPE, {
    meta: 2, checkRuns: 2, statuses: 2, reviews: 2,
  });
  assert.equal(partCurrent('checkRuns', { value: {} }), false, 'held from before: read again without its ETag');
  assert.equal(partCurrent('checkRuns', { shape: 2 }), true);
  assert.equal(partCurrent('files', { value: [] }), true, 'a part whose shape never changed');
  assert.equal(partCurrent('meta', null), false);
});

// ── The store, run whole against a fake GitHub ─────────────────────────────────────────────────
//
// One repository, o/r: pull request #5 (eight REST resources with ETags, its checks by head) and
// issue #9 (GraphQL). A clock for each, an event feed, a review to post. GitHub's calls are recorded
// with the media type asked for, so a test can say which parts a read asked for and no more.

const TOKEN = 'ghp_alice_DO_NOT_PRINT_00b4a';
const stores = { items: [{ metadata: { name: 'dev-secrets-alice' }, data: { GH_TOKEN: Buffer.from(TOKEN).toString('base64') } }] };

function fakeGithub({ refuseMerge = false } = {}) {
  const calls = [];
  const gh = {
    meta:       structuredClone(META_RAW),
    files:      [{ filename: 'a.js', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1 @@' }],
    comments:   [],
    discussion: [],
    reviews:    [],
    pending:    {},
    commits:    [{ sha: 'abc', commit: { message: 'Fix it', author: { name: 'dev' }, committer: { date: '2026-11-14T10:00:00Z' } }, author: { login: 'dev' } }],
    checks:     { abc: { runs: structuredClone(RUNS), status: structuredClone(STATUS) } },
    clock:      structuredClone(CLOCK),
    issue:      {
      number: 9, title: 'It broke', body: 'b', url: 'https://github.com/o/r/issues/9', state: 'OPEN', createdAt: '2026-11-01T00:00:00Z', updatedAt: 'i1', closedAt: null,
      author: { login: 'dev' }, labels: { nodes: [] }, assignees: { nodes: [] }, milestone: null, comments: { totalCount: 0, nodes: [] },
    },
    events: [ev(100, 'WatchEvent', { action: 'started' })],
  };
  const tag = (text) => `"${ crypto.createHash('sha1').update(text).digest('hex').slice(0, 12) }"`;
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const call = {
      method, path: `${ u.pathname }${ u.search }`, etag: headers['if-none-match'] || '', accept: headers.accept || '', status: 0, query: '',
    };
    const answer = (response) => {
      call.status = response.status;

      return response;
    };

    assert.equal(headers.authorization, `Bearer ${ TOKEN }`, 'every call carries the standing owner\'s token');
    calls.push(call);
    const conditional = (value, extra = {}) => {
      const text = JSON.stringify(value);
      const etag = tag(text);

      if (call.etag === etag) {
        return answer(new Response(null, { status: 304, headers: { etag } }));
      }

      return answer(new Response(text, {
        status: 200, headers: {
          'content-type': 'application/json', etag, 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': '1800000000', ...extra,
        },
      }));
    };

    if (u.pathname === '/graphql') {
      const { query, variables } = JSON.parse(init.body);

      call.query = query;
      if (refuseMerge && /mergeStateStatus/.test(query)) {
        return answer(json(200, { errors: [{ message: 'Field \'mergeStateStatus\' doesn\'t exist on type \'PullRequest\'' }] }));
      }
      if (/issue\(number: \$number\)/.test(query)) {
        return answer(json(200, { data: { repository: { issue: variables.number === 9 ? gh.issue : null } } }));
      }
      if (/reviewThreads/.test(query)) {
        return answer(json(200, { data: { repository: { pullRequest: variables.number === 5 ? { reviewThreads: { nodes: gh.threads || [] } } : null } } }));
      }
      const data = { rateLimit: { remaining: 4900, resetAt: '2026-11-14T11:00:00Z' } };

      for (const m of query.matchAll(/(c\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ issueOrPullRequest\(number: (\d+)\)/g)) {
        const c = gh.clock;
        const merge = /mergeStateStatus/.test(query) ? { mergeable: c.mergeable, mergeStateStatus: c.mergeState, reviewDecision: c.decision } : {};

        data[m[1]] = {
          issueOrPullRequest: m[4] === '5' ? {
            __typename: 'PullRequest', updatedAt: c.updatedAt, state: c.state, headRefOid: c.head, ...merge, commits: { nodes: [{ commit: { statusCheckRollup: { state: c.checks } } }] },
          } : (m[4] === '9' ? { __typename: 'Issue', updatedAt: gh.issue.updatedAt, state: gh.issue.state } : null),
        };
      }

      return answer(json(200, { data }, { 'x-ratelimit-remaining': '4321', 'x-ratelimit-reset': '1800000000' }));
    }
    const p = u.pathname;
    const pendingOf = /^\/repos\/o\/r\/pulls\/5\/reviews\/(\d+)\/comments$/.exec(p);
    const checksOf = /^\/repos\/o\/r\/commits\/(\w+)\/(check-runs|status)$/.exec(p);

    if (method === 'GET' && pendingOf) {
      return conditional(gh.pending[pendingOf[1]] || []);
    }
    if (method === 'GET' && checksOf) {
      const held = gh.checks[checksOf[1]] || { runs: { total_count: 0, check_runs: [] }, status: { state: 'pending', statuses: [] } };

      return conditional(checksOf[2] === 'status' ? held.status : held.runs);
    }
    const parts = {
      '/repos/o/r/pulls/5':           gh.meta,
      '/repos/o/r/pulls/5/files':     gh.files,
      '/repos/o/r/pulls/5/comments':  gh.comments,
      '/repos/o/r/issues/5/comments': gh.discussion,
      '/repos/o/r/pulls/5/reviews':   gh.reviews,
      '/repos/o/r/pulls/5/commits':   gh.commits,
    };

    if (method === 'GET' && p === '/repos/o/r/pulls/5' && gh.failMeta) {
      return answer(json(502, { message: 'Server Error' }));
    }
    if (method === 'GET' && parts[p]) {
      return conditional(parts[p]);
    }
    if (p === '/user') {
      return answer(json(200, { login: 'alice' }));
    }
    if (p === '/repos/o/r/events') {
      return conditional(gh.events, { 'x-poll-interval': '60' });
    }
    if (method === 'POST' && p === '/repos/o/r/pulls/5/reviews') {
      return answer(json(200, { id: 77, user: { login: 'alice' }, state: 'COMMENTED', submitted_at: '2026-11-14T10:05:00Z' }));
    }

    return answer(json(404, { message: `Not Found: ${ method } ${ p }` }));
  }

  return { fetch, calls, gh };
}

/** Alice's GitHub store, as ext-api's server.mjs makes one per person since multi-user phase 2: its loops act as her. */
function made({ gh = fakeGithub(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-b4a-')) } = {}) {
  const svc = githubService({
    fetch: gh.fetch, store: async(owner) => (owner === 'alice' ? stores.items[0] : null), asking: () => ({ owner: 'alice' }), fs, path, dir,
  });

  return { svc, gh, dir };
}

/** Until no read is under way or due: the store's reads are started from setImmediate. */
async function settle(svc) {
  for (let i = 0; i < 400; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    const items = [...svc.state.items.values()];

    if (!svc.state.draining && items.every((item) => !item.inflight && (!item.dirty || item.retryAt > Date.now()))) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('the store did not settle');
}

const WANTED = {
  items: [{ repo: 'o/r', number: 5, kind: 'pr', workspace: 'lte-pr-5' }, { repo: 'o/r', number: 9, kind: 'issue', workspace: 'lte-issue-9' }],
  watch: [],
};

/** A store that has read both items whole, its feed and its clock: where every scenario starts. */
async function primed(options) {
  const it = made(options);

  it.svc.wanted(WANTED);
  await it.svc.tick();
  await settle(it.svc);

  return it;
}

/** The part of #5 a REST call read, '' for anything else. */
function partOf(call) {
  const p = call.path;

  if (call.method !== 'GET') {
    return '';
  }
  if (p === '/repos/o/r/pulls/5') {
    return 'meta';
  }
  const rules = [
    [/^\/repos\/o\/r\/pulls\/5\/files/, 'files'], [/^\/repos\/o\/r\/pulls\/5\/comments/, 'comments'], [/^\/repos\/o\/r\/issues\/5\/comments/, 'discussion'],
    [/^\/repos\/o\/r\/pulls\/5\/reviews\/\d+\/comments/, 'pending'], [/^\/repos\/o\/r\/pulls\/5\/reviews/, 'reviews'], [/^\/repos\/o\/r\/pulls\/5\/commits/, 'commits'],
    [/^\/repos\/o\/r\/commits\/\w+\/(check-runs|status)/, 'checks'],
  ];

  return rules.find(([re]) => re.test(p))?.[1] || '';
}

/** Which parts of #5 were read since call `from`, in PULL_PARTS order (and `pending` last). */
function partsSince(gh, from) {
  const seen = new Set(gh.calls.slice(from).map(partOf).filter(Boolean));

  return [...partsUnion([...seen]), ...(seen.has('pending') ? ['pending'] : [])];
}

const restSince = (gh, from) => gh.calls.slice(from).filter((c) => c.path !== '/graphql' && !c.path.startsWith('/repos/o/r/events') && c.path !== '/user');
const item5 = (svc) => svc.state.items.get('o/r#5');

/** Let the feed be read on the next tick, with these events on top. */
function feedSays(svc, gh, ...events) {
  gh.gh.events.unshift(...events);
  svc.state.feeds.get('o/r').nextAt = 0;
}

test('primed: both items read whole once, each with the clock it shows', async() => {
  const { svc, gh } = await primed();

  assert.equal(item5(svc).detail.meta.title, 'Fix it');
  assert.equal(svc.state.items.get('o/r#9').detail.meta.title, 'It broke');
  assert.deepEqual(item5(svc).clock, CLOCK);
  assert.deepEqual(item5(svc).readClock, CLOCK, 'the clock its detail is known to show');
  assert.ok(item5(svc).fullAt > 0);
  assert.equal(svc.state.feeds.get('o/r').newest, '100');
  assert.ok(gh.calls.every((c) => c.path !== '/graphql' || !/issueOrPullRequest/.test(c.query) || c.accept === CLOCK_ACCEPT), 'every clock query asks for the preview');
});

test('a comment on the pull request reads its discussion and nothing else', async() => {
  const { svc, gh } = await primed();
  const from = gh.calls.length;

  gh.gh.discussion.push({ id: 31, user: { login: 'carol' }, body: 'Looks close', created_at: '2026-11-14T10:06:00Z' });
  feedSays(svc, gh, ev(201, 'IssueCommentEvent', { action: 'created', issue: { number: 5 } }, 'carol'));
  await svc.tick();
  await settle(svc);
  assert.deepEqual(partsSince(gh, from), ['discussion']);
  assert.deepEqual(item5(svc).detail.discussion.map((c) => c.body), ['Looks close']);
  assert.deepEqual(svc.status().recent[0], {
    key: 'o/r#5', rev: item5(svc).rev, why: 'feed', parts: ['discussion'], at: svc.status().recent[0].at,
  });
});

test('a review reads the reviews and the inline comments, and the viewer\'s pending ones with them', async() => {
  const { svc, gh } = await primed();
  const from = gh.calls.length;

  gh.gh.reviews.push({ id: 78, user: { login: 'carol' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-14T10:06:00Z' }, { id: 79, user: { login: 'alice' }, state: 'PENDING' });
  gh.gh.comments.push({ id: 41, path: 'a.js', line: 1, user: { login: 'carol' }, body: 'Not this', created_at: '2026-11-14T10:06:00Z', diff_hunk: '@@' });
  gh.gh.pending['79'] = [{ id: 42, path: 'a.js', line: 1, user: { login: 'alice' }, body: 'mine, unsent', created_at: '2026-11-14T10:07:00Z' }];
  feedSays(svc, gh, ev(201, 'PullRequestReviewEvent', { action: 'created', pull_request: { number: 5 } }, 'carol'));
  await svc.tick();
  await settle(svc);
  assert.deepEqual(partsSince(gh, from), ['comments', 'reviews', 'pending']);
  assert.deepEqual(item5(svc).detail.reviews.map((r) => r.state), ['CHANGES_REQUESTED']);
  assert.deepEqual(item5(svc).detail.reviewComments.map((c) => [c.id, c.pending]), [[41, false], [42, true]]);
});

test('a push to the branch reads the head and what hangs off it: meta, files, commits, the new head\'s checks', async() => {
  const { svc, gh } = await primed();
  const from = gh.calls.length;

  gh.gh.meta.head.sha = 'def';
  gh.gh.meta.commits = 2;
  gh.gh.meta.updated_at = '2026-11-14T10:06:00Z';
  gh.gh.commits.push({ sha: 'def', commit: { message: 'Again', author: { name: 'dev' }, committer: { date: '2026-11-14T10:06:00Z' } }, author: { login: 'dev' } });
  gh.gh.files[0].additions = 2;
  gh.gh.checks.def = { runs: { total_count: 0, check_runs: [] }, status: { state: 'pending', statuses: [] } };
  feedSays(svc, gh, ev(201, 'PushEvent', { ref: 'refs/heads/fix' }, 'dev'));
  await svc.tick();
  await settle(svc);
  assert.deepEqual(partsSince(gh, from), ['meta', 'files', 'commits', 'checks']);
  assert.ok(gh.calls.slice(from).some((c) => c.path.startsWith('/repos/o/r/commits/def/check-runs')), 'the new head\'s');
  assert.equal(item5(svc).detail.meta.headSha, 'def');
  assert.equal(item5(svc).detail.commits.length, 2);
  assert.equal(item5(svc).detail.meta.ci, null, 'the new head has no checks yet');
});

test('an event the map does not know reads the item whole; a label reads meta alone', async() => {
  const { svc, gh } = await primed();
  let from = gh.calls.length;

  feedSays(svc, gh, ev(201, 'SomethingNewEvent', { pull_request: { number: 5 } }));
  await svc.tick();
  await settle(svc);
  assert.deepEqual(partsSince(gh, from), PULL_PARTS);
  assert.ok(restSince(gh, from).every((c) => c.etag && c.status === 304), 'whole, each part with its ETag');

  from = gh.calls.length;
  gh.gh.meta.labels = [{ name: 'bug' }];
  gh.gh.meta.updated_at = '2026-11-14T10:07:00Z';
  feedSays(svc, gh, ev(202, 'PullRequestEvent', { action: 'labeled', number: 5 }));
  await svc.tick();
  await settle(svc);
  assert.deepEqual(partsSince(gh, from), ['meta'], 'the label explains the update: nothing else is read');
  assert.deepEqual(item5(svc).detail.meta.labels, ['bug']);
});

test('the clock: the checks alone, mergeability as meta, UNKNOWN waited out, the decision as the reviews', async() => {
  const { svc, gh } = await primed();
  const clockTick = async() => {
    const from = gh.calls.length;

    svc.state.clock.nextAt = 0;
    await svc.tick();
    await settle(svc);

    return partsSince(gh, from);
  };

  gh.gh.clock.checks = 'PENDING';
  gh.gh.checks.abc.runs.check_runs.push({
    id: 15, name: 'late', status: 'in_progress', conclusion: null, started_at: '2026-11-14T10:10:00Z', completed_at: null, html_url: 'https://github.com/o/r/runs/15',
  });
  assert.deepEqual(await clockTick(), ['checks']);
  assert.equal(item5(svc).detail.meta.ci.pending, 1);

  gh.gh.clock.mergeable = 'UNKNOWN';
  gh.gh.clock.mergeState = 'UNKNOWN';
  assert.deepEqual(await clockTick(), [], 'GitHub still working it out');
  gh.gh.clock.mergeable = 'CONFLICTING';
  gh.gh.clock.mergeState = 'DIRTY';
  gh.gh.meta.mergeable = false;
  gh.gh.meta.mergeable_state = 'dirty';
  assert.deepEqual(await clockTick(), ['meta'], 'its base moved under it');
  assert.equal(item5(svc).detail.meta.mergeableState, 'dirty');

  gh.gh.clock.decision = 'CHANGES_REQUESTED';
  gh.gh.clock.updatedAt = 't2';
  gh.gh.meta.updated_at = '2026-11-14T10:08:00Z';
  gh.gh.meta.requested_reviewers = [];
  gh.gh.reviews.push({ id: 80, user: { login: 'alice' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-14T10:08:00Z' });
  assert.deepEqual(await clockTick(), ['meta', 'reviews']);
  assert.deepEqual(item5(svc).detail.meta.reviewers, []);
  assert.deepEqual(item5(svc).detail.reviews.map((r) => r.author), ['alice']);
});

test('the clock\'s updatedAt with the feed late: meta, and the part its counter says moved', async() => {
  const { svc, gh } = await primed();
  let from = gh.calls.length;

  gh.gh.discussion.push({ id: 32, user: { login: 'carol' }, body: 'Before the feed', created_at: '2026-11-14T10:06:00Z' });
  gh.gh.meta.comments = 1;
  gh.gh.meta.updated_at = '2026-11-14T10:06:00Z';
  gh.gh.clock.updatedAt = 't2';
  svc.state.clock.nextAt = 0;
  await svc.tick();
  await settle(svc);
  assert.deepEqual(partsSince(gh, from), ['meta', 'discussion']);
  assert.deepEqual(item5(svc).detail.discussion.map((c) => c.body), ['Before the feed']);

  // A review with no inline comments: nothing in meta but its time.
  from = gh.calls.length;
  gh.gh.reviews.push({ id: 81, user: { login: 'carol' }, state: 'COMMENTED', submitted_at: '2026-11-14T10:09:00Z' });
  gh.gh.meta.updated_at = '2026-11-14T10:09:00Z';
  gh.gh.clock.updatedAt = 't3';
  svc.state.clock.nextAt = 0;
  await svc.tick();
  await settle(svc);
  assert.deepEqual(partsSince(gh, from), ['meta', 'reviews']);
  assert.equal(item5(svc).detail.reviews.length, 1);
});

test('a hint whose read found nothing yet is read again once, for the same parts', async() => {
  const { svc, gh } = await primed();

  // The clock moves before REST does: its meta read is a 304.
  gh.gh.clock.updatedAt = 't2';
  svc.state.clock.nextAt = 0;
  await svc.tick();
  await settle(svc);
  assert.ok(item5(svc).recheckAt > Date.now(), 'a recheck is due');
  assert.deepEqual(item5(svc).recheckParts, ['meta']);

  const from = gh.calls.length;

  gh.gh.meta.title = 'Fix it, renamed';
  gh.gh.meta.updated_at = '2026-11-14T10:10:00Z';
  item5(svc).recheckAt = 1;
  await svc.tick();
  await settle(svc);
  assert.deepEqual(partsSince(gh, from), ['meta'], 'the recheck repeats meta, and only meta');
  assert.equal(item5(svc).detail.meta.title, 'Fix it, renamed');
  assert.equal(svc.status().recent[0].why, 'recheck');
  assert.equal(item5(svc).recheckAt, 0);
});

test('revalidation: an open item whole an hour after its last whole read, a closed one never', async() => {
  const { svc, gh } = await primed();
  const tick = async() => {
    const from = gh.calls.length;

    await svc.tick();
    await settle(svc);

    return from;
  };

  assert.equal(REVALIDATE_MS, 60 * 60_000);
  let from = await tick();

  assert.deepEqual(partsSince(gh, from), [], 'not due');
  item5(svc).fullAt = Date.now() - REVALIDATE_MS - 1;
  svc.state.items.get('o/r#9').fullAt = Date.now() - REVALIDATE_MS - 1;
  from = await tick();
  assert.deepEqual(partsSince(gh, from), PULL_PARTS);
  assert.ok(restSince(gh, from).every((c) => c.etag && c.status === 304), 'with its ETags: an unchanged one costs nothing against the rate');
  assert.ok(gh.calls.slice(from).some((c) => /issue\(number: \$number\)/.test(c.query)), 'the open issue too');
  assert.ok(Date.now() - item5(svc).fullAt < 5_000);
  assert.equal(svc.status().revalidate.marked, 2);
  assert.equal(svc.status().readsBy.revalidate, 2);

  // Merged: the clock still reads it, and a revalidation never does.
  gh.gh.meta.merged = true;
  gh.gh.meta.state = 'closed';
  gh.gh.clock.state = 'MERGED';
  svc.state.clock.nextAt = 0;
  await tick();
  assert.equal(item5(svc).detail.meta.merged, true);
  item5(svc).fullAt = 0;
  from = await tick();
  assert.deepEqual(partsSince(gh, from), [], 'never revalidated');
  assert.deepEqual(svc.status().revalidate, {
    every: REVALIDATE_MS, open: 1, closed: 1, marked: 2,
  });
});

test('a write is confirmed by reading only what it touched', async() => {
  const { svc, gh } = await primed();

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const done = await svc.write({ method: 'POST', path: '/repos/o/r/pulls/5/reviews', body: { event: 'COMMENT', body: 'ok' } });

    assert.equal(done.item.changed, true);
    assert.equal(svc.status().recent[0].why, 'write', 'the write itself, on the item at once');
    mock.timers.tick(3_000);
    assert.deepEqual(svc.status().waiting.find((w) => w.key === 'o/r#5'), {
      key: 'o/r#5', why: 'confirm', parts: ['meta', 'reviews'], retryAt: null,
    });
  } finally {
    mock.timers.reset();
  }
  const from = gh.calls.length;

  await settle(svc);
  assert.deepEqual(partsSince(gh, from), ['meta', 'reviews']);
});

test('dev-api\'s events poll reads meta and what meta says; another reason reads whole', async() => {
  const { svc } = await primed();

  svc.state.running = false;
  assert.deepEqual(svc.mark({ items: [{ repo: 'o/r', number: 5 }], why: 'events-poll' }), { marked: 1 });
  assert.deepEqual(svc.status().waiting.find((w) => w.key === 'o/r#5').parts, ['meta']);
  item5(svc).dirty = '';
  item5(svc).want = null;
  svc.mark({ items: [{ repo: 'o/r', number: 5 }], why: 'someone-else' });
  assert.deepEqual(svc.status().waiting.find((w) => w.key === 'o/r#5').parts, PULL_PARTS);
});

test('marks put their parts together until a read takes them; a failed read keeps what it was for', async() => {
  const { svc, gh } = await primed();

  gh.gh.failMeta = true;
  svc.state.running = false;
  svc.mark({ items: [{ repo: 'o/r', number: 5 }], why: 'events-poll' });
  item5(svc).want = partsUnion(item5(svc).want, ['discussion']);
  assert.deepEqual(item5(svc).want, ['meta', 'discussion']);
  const [refreshed] = await svc.refresh([{ repo: 'o/r', number: 5 }]);

  assert.match(refreshed.error, /502/, 'GitHub would not answer for the pull request');
  assert.equal(item5(svc).dirty, 'refresh');
  assert.deepEqual(item5(svc).want, PULL_PARTS, 'a refresh is whole, and a failed one is still owed whole');
  assert.ok(item5(svc).retryAt > Date.now());
});

// ── GET /github/ci from the store ─────────────────────────────────────────────────────────────

test('/ci from the store: no call to GitHub for a held pull request whose checks are done, in the shape it always had', async() => {
  const { svc, gh } = await primed();
  const from = gh.calls.length;
  const answer = await svc.ci('o/r', 5);

  assert.equal(gh.calls.length, from, 'nothing read');
  assert.deepEqual(answer, ciAsItWas(5, gh.gh.meta, gh.gh.checks.abc.runs, gh.gh.checks.abc.status), 'what three reads answered');
});

test('/ci reads the checks first while some still run, at most every fifteen seconds', async() => {
  const { svc, gh } = await primed();

  gh.gh.checks.abc.runs.check_runs.push({
    id: 15, name: 'late', status: 'in_progress', conclusion: null, started_at: '2026-11-14T10:10:00Z', completed_at: null, html_url: 'https://github.com/o/r/runs/15',
  });
  gh.gh.clock.checks = 'PENDING';
  svc.state.clock.nextAt = 0;
  await svc.tick();
  await settle(svc);
  // The late one fails while another already has: no rollup moves, so no clock does.
  gh.gh.checks.abc.runs.check_runs[4] = {
    ...gh.gh.checks.abc.runs.check_runs[4], status: 'completed', conclusion: 'failure', completed_at: '2026-11-14T10:20:00Z', output: { title: 'Late', summary: 's', annotations_count: 0 },
  };
  item5(svc).checksAt = 0;
  let from = gh.calls.length;
  const answer = await svc.ci('o/r', 5);

  assert.deepEqual(partsSince(gh, from), ['checks']);
  assert.ok(answer.checks.some((c) => c.id === 15 && c.title === 'Late'), 'the run that failed after the rollup did');
  from = gh.calls.length;
  await svc.ci('o/r', 5);
  assert.equal(gh.calls.length, from, 'all done: answered from the store');
});

test('/ci for a pull request nothing holds reads it whole and holds it; an issue has no checks', async() => {
  const { svc, gh } = made();
  const answer = await svc.ci('o/r', 5);

  assert.deepEqual(partsSince(gh, 0), PULL_PARTS);
  assert.deepEqual(answer, ciAsItWas(5, gh.gh.meta, gh.gh.checks.abc.runs, gh.gh.checks.abc.status));
  assert.equal(svc.list().items[0].viewed, true, 'held, as a page\'s read holds it');
  const from = gh.calls.length;

  await svc.ci('o/r', 5);
  assert.equal(gh.calls.length, from, 'a second look is free');

  const primedOne = await primed();

  await assert.rejects(primedOne.svc.ci('o/r', 9), (e) => e.status === 404 && /issue/.test(e.message));
});

test('/ci reads checks held from before B4a once, without their ETags, and answers with their ids', async() => {
  const { svc, gh } = await primed();
  const parts = item5(svc).parts;

  // As B1 kept them: no shape, no ids, no output.
  for (const name of ['checkRuns', 'statuses']) {
    delete parts[name].shape;
  }
  parts.checkRuns.value.check_runs.forEach((r) => {
    delete r.id; delete r.output;
  });
  parts.statuses.value.statuses.forEach((s) => {
    delete s.id; delete s.description;
  });
  let from = gh.calls.length;
  const answer = await svc.ci('o/r', 5);
  const reads = gh.calls.slice(from);

  assert.deepEqual(reads.map(partOf), ['checks', 'checks']);
  assert.ok(reads.every((c) => !c.etag && c.status === 200), 'read whole: a 304 would keep the old shape');
  assert.deepEqual(answer, ciAsItWas(5, gh.gh.meta, gh.gh.checks.abc.runs, gh.gh.checks.abc.status));
  from = gh.calls.length;
  await svc.ci('o/r', 5);
  assert.equal(gh.calls.length, from, 'once');
});

// ── The clock's fields, asked for and refused ──────────────────────────────────────────────────

test('a GitHub that refuses the mergeability fields: the clock asks without them, once told, and keeps working', async() => {
  const { svc, gh } = await primed({ gh: fakeGithub({ refuseMerge: true }) });
  const asked = gh.calls.filter((c) => /mergeStateStatus/.test(c.query));

  assert.equal(asked.length, 1, 'refused once, not asked again');
  assert.equal(asked[0].accept, CLOCK_ACCEPT);
  assert.equal(svc.status().clock.fields, 'plain');
  assert.match(svc.status().clock.plainBecause, /mergeStateStatus/);
  assert.equal(svc.status().clock.error, '');
  assert.equal(item5(svc).clock.head, 'abc');
  assert.equal(item5(svc).clock.mergeable, '');
  const from = gh.calls.length;

  gh.gh.clock.checks = 'FAILURE';
  svc.state.clock.nextAt = 0;
  await svc.tick();
  await settle(svc);
  assert.deepEqual(partsSince(gh, from), ['checks'], 'the clock reads, without mergeability');

  const asking = await primed();

  assert.equal(asking.svc.status().clock.fields, 'mergeability');
  assert.equal(asking.svc.status().clock.plainBecause, '');
});

// ── What is kept on disk ──────────────────────────────────────────────────────────────────────

test('kept on disk: the clock each item shows and its last whole read; a restart reads only what moved', async() => {
  const { svc, gh, dir } = await primed();
  const doc = JSON.parse(fs.readFileSync(path.join(dir, 'o__r__5.json'), 'utf8'));

  assert.deepEqual(doc.clock, CLOCK);
  assert.equal(doc.fullAt, item5(svc).fullAt);
  svc.stop();

  const again = made({ gh, dir });
  let from = gh.calls.length;

  again.svc.wanted(WANTED);
  await again.svc.tick();
  await settle(again.svc);
  assert.deepEqual(partsSince(gh, from), [], 'nothing moved while it was down: nothing read');
  assert.equal(again.svc.state.items.get('o/r#5').rev, item5(svc).rev);

  from = gh.calls.length;
  gh.gh.clock.checks = 'FAILURE';
  again.svc.state.clock.nextAt = 0;
  await again.svc.tick();
  await settle(again.svc);
  assert.deepEqual(partsSince(gh, from), ['checks']);
});

test('a file from before B4a is read whole once; what it kept of the pending review is not lost by a narrower read', async() => {
  const { svc, gh, dir } = await primed();

  gh.gh.reviews.push({ id: 79, user: { login: 'alice' }, state: 'PENDING' });
  gh.gh.pending['79'] = [{ id: 42, path: 'a.js', line: 1, user: { login: 'alice' }, body: 'mine, unsent', created_at: '2026-11-14T10:07:00Z' }];
  await svc.refresh([{ repo: 'o/r', number: 5 }]);
  svc.stop();
  const file = path.join(dir, 'o__r__5.json');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));

  assert.equal(doc.pending.length, 1);
  delete doc.clock;
  delete doc.fullAt;
  fs.writeFileSync(file, JSON.stringify(doc));

  const again = made({ gh, dir });
  let from = gh.calls.length;

  again.svc.wanted(WANTED);
  await again.svc.tick();
  await settle(again.svc);
  assert.deepEqual(partsSince(gh, from), [...PULL_PARTS, 'pending'], 'no clock kept: read whole');

  // And a narrower read after a restart keeps the pending comment it did not read again.
  again.svc.stop();
  const third = made({ gh, dir });

  third.svc.wanted(WANTED);
  await third.svc.tick();
  await settle(third.svc);
  from = gh.calls.length;
  gh.gh.discussion.push({ id: 33, user: { login: 'carol' }, body: 'hi', created_at: '2026-11-14T10:11:00Z' });
  feedSays(third.svc, gh, ev(201, 'IssueCommentEvent', { action: 'created', issue: { number: 5 } }));
  await third.svc.tick();
  await settle(third.svc);
  assert.deepEqual(partsSince(gh, from), ['discussion']);
  assert.ok(third.svc.state.items.get('o/r#5').detail.reviewComments.some((c) => c.pending && c.body === 'mine, unsent'));
});

test('the status says what each read was for and what it read', async() => {
  const { svc } = await primed();
  const status = svc.status();

  for (const key of ['running', 'rev', 'items', 'reading', 'waiting', 'failing', 'reads', 'changes', 'clock', 'feeds', 'revalidated', 'rate', 'recent', 'wanted', 'readsBy', 'partReads', 'revalidate']) {
    assert.ok(key in status, key);
  }
  assert.equal(status.reads, Object.values(status.readsBy).reduce((a, b) => a + b, 0));
  assert.ok(status.partReads.meta >= 1 && status.partReads.issue >= 1);
  assert.equal(status.clock.fields, 'mergeability');
  assert.ok(status.recent.every((r) => Array.isArray(r.parts)));
});

// ── The browser stopped looking up a fix's pull request ────────────────────────────────────────

/** Every page source: the bundle's own files, not the services', the generated or the tests. */
function pageSources() {
  const root = path.join(here, '..');
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);

      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !['node_modules', 'dev-api', 'ext-api', 'tests', 'seed', 'agent-seed', 'builder', 'dist-pkg'].includes(entry.name)) {
          walk(full);
        }
      } else if (/\.(ts|vue|mjs|js)$/.test(entry.name) && !/\.generated\.ts$/.test(entry.name)) {
        out.push([rel, fs.readFileSync(full, 'utf8')]);
      }
    }
  };

  walk(root);

  return out;
}

test('the page asks GitHub for no fix\'s pull request: the lookups are gone and nothing calls them', () => {
  const github = read('github.ts');

  assert.doesNotMatch(github, /export async function (linkedPullRequest|branchPullRequest)\b/);
  assert.doesNotMatch(github, /LINKED_PR_QUERY|BRANCH_PR_QUERY|CROSS_REFERENCED_EVENT|pullRequests\(headRefName/);
  for (const [file, text] of pageSources()) {
    assert.doesNotMatch(text, /\b(linkedPullRequest|branchPullRequest)\b/, file);
  }
  assert.doesNotMatch(read('workspace-status.ts'), /\bnoteBranch\b|\bbranches\[/, 'the branch was noted only to look its pull request up');
  assert.doesNotMatch(read('workspace-rail.ts'), /\bnoteBranch\b/);
});

test('the PR tab takes its pull request from the status, and opens when the status names one', () => {
  const rail = read('components/WorkspaceRail.vue');
  const tab = /<WorkspacePr\s+v-else-if="modal === 'pr'"\s+:workspace="workspace"\s+:pr="\(status && status\.pr\) \|\| pr"\s+:issue="issue"[^>]*\/>/;

  assert.match(rail, tab);
  const pr = read('components/WorkspacePr.vue');

  assert.doesNotMatch(pr, /from '\.\.\/github'/);
  assert.match(pr, /number\.value = props\.pr \|\| 0;/);
  assert.match(pr, /watch\(\(\) => props\.pr, async\(pr\) => \{\s+if \(pr && !begun && !unmounted\) \{\s+await resolveNumber\(\);\s+await begin\(\);/);
  const status = read('workspace-status.ts');

  // A fix's pull request is the status's `pr`, taken from dev-api's; since step 9 the tab reads no
  // fix itself, so there is no reading here that could name another.
  assert.match(status, /pr: {9}s\.pr \|\| 0,/);
  assert.doesNotMatch(status, /prDetail\(/);
});

test('dev-api is still the one that links a fix to its pull request, and /ci passes the store\'s answer on', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /async function linkedPullRequestOf\(repo, issue\)/);
  assert.match(server, /async function branchPullRequestOf\(repo, branch\)/);
  // Since step 14 the repository is prRepoOf's: the keyed path's, or the number-only alias's.
  assert.match(server, /\['GET', \/\^\\\/my-work\\\/pr\\\/\(\\d\+\)\\\/ci\$\/, async\(m, url\) => ciFailures\(await prRepoOf\(url, m\[1\]\), Number\(m\[1\]\)\), 'p'\]/);
  assert.match(server, /return githubCall\(`\/github\/ci\/\$\{ repo \}\/\$\{ num \}`\);/);
});

// ── What did not move ─────────────────────────────────────────────────────────────────────────

test('no version moved: no answer changed shape; agents-api and the agent pod\'s hashed files are as they were', () => {
  // B4a moved no version: GitHub's answers kept their shapes and /github/status only gained fields.
  // Step B4b moved it to 4 for an issue's board status, and only for that (EXT_SERVICES_SINCE), and
  // B4c to 5 for the events shadow's read of the store (tests/refactor-stepB4c.test.mjs).
  assert.ok(EXT_HTTP_VERSION >= 4);
  assert.equal(EXT_SERVICES_SINCE.issueStatus, 4);
  assert.equal(EXT_SERVICES_VERSION, EXT_HTTP_VERSION);
  assert.equal(GH_SERVICE_VERSION, 1, 'the stream\'s frames are as they were');
  assert.equal(EXT_SERVICES_SINCE.github, 1);
  assert.match(read('seed/agent/state-api.mjs'), /^const VERSION = 3;$/m);
  const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(here, '..', file))).digest('hex');

  // As at 2152ac42: a change to these rolls the agent pod, which ends every conversation.
  assert.equal(sha('seed/agent/boot.sh'), '0111b73f26c4b9c0f379ff25d907ca7594803dd1eacdb4763dfd2e6618eaa111');
  // terminal-tools.sh rolls no pod since 2026-12-07 (agent.ts agentBootVersion); multi-user P3.2 added TOOLS_SHARED to it.
  assert.equal(sha('seed/terminal-tools.sh'), 'd3b6170bef3057f336f5b699886651e0be4d7c0544b746a63ab3c2fd0bda8e92');
  assert.equal(sha('seed/tmux.conf'), '83dcb71db9ace93ae97854d30091623eb0c4de08c14509f7ad3013e350bc3d31');
});
