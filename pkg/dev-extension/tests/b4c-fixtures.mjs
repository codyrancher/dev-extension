// Step B4c's fixtures: one change per GitHub event name, described once and rendered twice - as the
// GraphQL nodes the events poll reads (GITHUB_NODES_QUERY's shape) and as the detail the GitHub store
// holds, built from REST answers by the store's own PART_FROM and assemblePull (and an issue by
// issueDetailFrom) - so the two generators are given the same change in the shape each really sees.
// Not a test file itself (no `.test.`), so only the tests that import it run it.
import {
  PART_FROM, assemblePull, issueDetailFrom,
} from '../ext-api/github-store.mjs';

export const ME = 'mona';
export const SOMEONE = 'alice';
export const T0 = '2026-11-12T10:00:00Z';
export const T1 = '2026-11-12T10:03:00Z';
/** When the change itself happened on GitHub: between the two reads. */
export const TC = '2026-11-12T10:01:30Z';
const GEN = '2026-11-01T00:00:00.000Z';

/** An item as both halves see it, before anything happens to it. */
export function world(kind, over = {}) {
  const number = over.number || (kind === 'pr' ? 202 : 101);
  const repo = over.repo || 'rancher/dashboard';

  return {
    kind,
    repo,
    number,
    title:        'Keep the requested page',
    url:          `https://github.com/${ repo }/${ kind === 'pr' ? 'pull' : 'issues' }/${ number }`,
    state:        'open',
    stateReason:  null,
    draft:        false,
    body:         'The body.',
    lastEditedAt: null,
    updatedAt:    T0,
    author:       kind === 'pr' ? SOMEONE : 'reporter',
    labels:       ['area/auth'],
    assignees:    [],
    reviewers:    [],
    comments:     [{
      id: 5001, author: SOMEONE, body: 'First.', at: '2026-11-11T09:00:00Z', editedAt: null,
    }],
    threads:  kind === 'pr' ? [{
      id: 7001, author: SOMEONE, body: 'Why this?', at: '2026-11-11T09:30:00Z', editedAt: null, path: 'shell/a.vue',
    }] : [],
    reviews:  [],
    commits:  kind === 'pr' ? [{
      sha: 'aaa111', msg: 'First go', login: SOMEONE, date: '2026-11-11T08:00:00Z',
    }] : [],
    head:     kind === 'pr' ? 'aaa111' : '',
    branch:   'keep-page',
    checks:   kind === 'pr' ? 'PENDING' : '',
    mergedAt: null,
    mergedBy: '',
    ...over,
  };
}

// ── The poll's shape ──────────────────────────────────────────────────────────────────────────

const gid = (w) => `${ w.kind === 'pr' ? 'PR' : 'I' }_${ w.repo.replace(/\W/g, '') }${ w.number }`;

/** The item as GITHUB_NODES_QUERY answers it. */
export function pollNode(w) {
  const comment = (c, anchor) => ({
    id: `${ anchor }_${ c.id }`, url: `${ w.url }#${ anchor === 'IC' ? 'issuecomment-' : 'discussion_r' }${ c.id }`, body: c.body, createdAt: c.at, lastEditedAt: c.editedAt || null, author: { login: c.author },
  });
  const base = {
    __typename:   w.kind === 'pr' ? 'PullRequest' : 'Issue',
    id:           gid(w),
    number:       w.number,
    title:        w.title,
    url:          w.url,
    state:        w.state === 'open' ? 'OPEN' : w.state === 'merged' ? 'MERGED' : 'CLOSED',
    body:         w.body,
    lastEditedAt: w.lastEditedAt,
    updatedAt:    w.updatedAt,
    createdAt:    '2026-11-01T00:00:00Z',
    repository:   { nameWithOwner: w.repo },
    author:       { login: w.author },
    labels:       { nodes: w.labels.map((name) => ({ name })) },
    assignees:    { nodes: w.assignees.map((login) => ({ login })) },
    comments:     { nodes: w.comments.map((c) => comment(c, 'IC')) },
  };

  if (w.kind !== 'pr') {
    return { ...base, stateReason: w.stateReason };
  }

  return {
    ...base,
    isDraft:        w.draft,
    merged:         w.state === 'merged',
    mergedAt:       w.mergedAt,
    mergedBy:       w.mergedBy ? { login: w.mergedBy } : null,
    headRefOid:     w.head,
    headRefName:    w.branch,
    baseRefName:    'master',
    reviewRequests: { nodes: w.reviewers.map((login) => ({ requestedReviewer: { __typename: 'User', login } })) },
    reviews:        {
      nodes: w.reviews.map((r) => ({
        id: `PRR_${ r.id }`, url: `${ w.url }#pullrequestreview-${ r.id }`, state: r.state, body: r.body, submittedAt: r.at, author: { login: r.author }, commit: { oid: r.commit },
      })),
    },
    reviewThreads: { nodes: w.threads.map((c) => ({ path: c.path, comments: { nodes: [{ ...comment(c, 'PRRC'), path: c.path }] } })) },
    commits:       {
      nodes: w.commits.map((c, i) => ({
        commit: {
          oid: c.sha, messageHeadline: c.msg, committedDate: c.date, author: { name: c.login, user: { login: c.login } }, statusCheckRollup: i === w.commits.length - 1 && w.checks ? { state: w.checks } : null,
        },
      })),
    },
  };
}

// ── The store's shape ─────────────────────────────────────────────────────────────────────────

/** A head's checks as GitHub's two REST answers give them, for a rollup of `checks`. */
function restChecks(checks) {
  const run = (status, conclusion) => ({
    check_runs: [{
      id: 1, name: 'test', status, conclusion, started_at: T0, completed_at: conclusion ? TC : null, details_url: 'https://github.com/x/actions/runs/1/job/2', html_url: 'https://github.com/x/runs/1', output: { title: '', summary: '' },
    }],
  });

  return {
    checkRuns: checks === 'SUCCESS' ? run('completed', 'success') : checks === 'FAILURE' ? run('completed', 'failure') : checks === 'PENDING' ? run('in_progress', null) : { check_runs: [] },
    statuses:  { statuses: [] },
  };
}

/** The item as the store holds it - its answer to GET /github/items/{o}/{r}/{n} - with its list line. */
export function storeItem(w, { rev = 1, line = { watch: { reviewed: true }, workspaces: [] } } = {}) {
  const key = `${ w.repo }#${ w.number }`;
  const item = {
    key, repo: w.repo, number: w.number, kind: w.kind, rev, gen: GEN, line: { key, ...line },
  };

  if (w.kind !== 'pr') {
    return {
      ...item,
      detail: issueDetailFrom(w.repo, {
        number:      w.number,
        title:       w.title,
        body:        w.body,
        url:         w.url,
        state:       w.state === 'open' ? 'OPEN' : 'CLOSED',
        stateReason: w.stateReason,
        createdAt:   '2026-11-01T00:00:00Z',
        updatedAt:   w.updatedAt,
        closedAt:    null,
        author:      { login: w.author },
        labels:      { nodes: w.labels.map((name) => ({ name })) },
        assignees:   { nodes: w.assignees.map((login) => ({ login })) },
        milestone:   null,
        comments:    {
          totalCount: w.comments.length,
          nodes:      w.comments.map((c) => ({
            databaseId: c.id, body: c.body, createdAt: c.at, author: { login: c.author },
          })),
        },
      }),
    };
  }
  const { checkRuns, statuses } = restChecks(w.checks);
  const parts = {
    meta: PART_FROM.meta({
      number:              w.number,
      title:               w.title,
      body:                w.body,
      html_url:            w.url,
      user:                { login: w.author },
      state:               w.state === 'open' ? 'open' : 'closed',
      draft:               w.draft,
      base:                { ref: 'master' },
      head:                { ref: w.branch, sha: w.head, repo: { full_name: w.repo } },
      additions:           3,
      deletions:           1,
      changed_files:       1,
      requested_reviewers: w.reviewers.map((login) => ({ login })),
      requested_teams:     [],
      merged:              w.state === 'merged',
      merged_at:           w.mergedAt,
      closed_at:           w.state === 'open' ? null : w.mergedAt || TC,
      updated_at:          w.updatedAt,
      mergeable:           true,
      mergeable_state:     'clean',
      labels:              w.labels.map((name) => ({ name })),
      assignees:           w.assignees.map((login) => ({ login })),
    }),
    files:      PART_FROM.files([{
      filename: 'shell/a.vue', status: 'modified', additions: 3, deletions: 1, patch: '@@ -1 +1 @@',
    }]),
    comments: PART_FROM.comments(w.threads.map((c) => ({
      id: c.id, path: c.path, line: 1, side: 'RIGHT', user: { login: c.author }, body: c.body, created_at: c.at, in_reply_to_id: null, original_line: 1, diff_hunk: '@@ -1 +1 @@', position: 1,
    }))),
    discussion: PART_FROM.discussion(w.comments.map((c) => ({
      id: c.id, user: { login: c.author }, body: c.body, created_at: c.at,
    }))),
    reviews: PART_FROM.reviews(w.reviews.map((r) => ({
      id: r.id, user: { login: r.author }, state: r.state, submitted_at: r.at, body: r.body, commit_id: r.commit,
    }))),
    commits: PART_FROM.commits(w.commits.map((c) => ({
      sha: c.sha, commit: { message: c.msg, author: { name: c.login, date: c.date }, committer: { date: c.date } }, author: { login: c.login },
    }))),
    checkRuns: PART_FROM.checkRuns(checkRuns),
    statuses:  PART_FROM.statuses(statuses),
  };

  return { ...item, detail: assemblePull(w.repo, parts) };
}

// ── One change per event name ─────────────────────────────────────────────────────────────────

const moved = (w, over) => ({ ...w, updatedAt: TC, ...over });
const actorOf = (who) => (who === 'me' ? ME : SOMEONE);

/**
 * Per GitHub event name: the item's kind, what it was (`before`, or null for one new to both), and
 * what happened to it (`change`, given who did it). Each is the change GitHub would show for that
 * event, as near as the corpus says: a reply in a thread is a comment and a COMMENTED review with no
 * body, as GitHub makes it; a push turns the checks back to pending.
 */
export const B4C_CASES = {
  'issue.assigned':       { kind: 'issue', change: (w) => moved(w, { assignees: [ME] }) },
  'issue.unassigned':     { kind: 'issue', before: { assignees: [ME] }, change: (w) => moved(w, { assignees: [] }) },
  'issue.commented':      {
    kind: 'issue', before: { assignees: [ME] }, change: (w, who) => moved(w, {
      comments: [...w.comments, {
        id: 5002, author: actorOf(who), body: 'Seen it too.', at: TC, editedAt: null,
      }],
    }),
  },
  'issue.comment-edited': {
    kind: 'issue', before: { assignees: [ME] }, change: (w, who) => moved(w, {
      comments: w.comments.map((c) => ({
        ...c, author: actorOf(who), body: `${ c.body } (edited)`, editedAt: TC,
      })),
    }),
  },
  'issue.closed':         { kind: 'issue', before: { assignees: [ME] }, change: (w) => moved(w, { state: 'closed', stateReason: 'COMPLETED' }) },
  'issue.reopened':       { kind: 'issue', before: { assignees: [ME], state: 'closed', stateReason: 'COMPLETED' }, change: (w) => moved(w, { state: 'open', stateReason: 'REOPENED' }) },
  'issue.title-edited':   { kind: 'issue', before: { assignees: [ME] }, change: (w) => moved(w, { title: `${ w.title }, again` }) },
  'issue.body-edited':    { kind: 'issue', before: { assignees: [ME] }, change: (w) => moved(w, { body: 'A better body.', lastEditedAt: TC }) },
  'issue.labeled':        { kind: 'issue', before: { assignees: [ME] }, change: (w) => moved(w, { labels: [...w.labels, 'bot/ready-for-triage'] }) },
  'issue.unlabeled':      { kind: 'issue', before: { assignees: [ME] }, change: (w) => moved(w, { labels: [] }) },
  'pr.review-requested':  { kind: 'pr', before: { reviews: [] }, change: (w) => moved(w, { reviewers: [ME] }) },
  'pr.opened':            { kind: 'pr', before: null, base: { author: ME }, change: (w) => w },
  'pr.assigned':          { kind: 'pr', before: { author: ME }, change: (w) => moved(w, { assignees: [ME] }) },
  'pr.unassigned':        { kind: 'pr', before: { author: ME, assignees: [ME] }, change: (w) => moved(w, { assignees: [] }) },
  'pr.commented':         {
    kind: 'pr', before: { reviewers: [ME] }, change: (w, who) => moved(w, {
      comments: [...w.comments, {
        id: 5002, author: actorOf(who), body: 'Looks close.', at: TC, editedAt: null,
      }],
    }),
  },
  'pr.comment-edited': {
    kind: 'pr', before: { reviewers: [ME] }, change: (w, who) => moved(w, {
      comments: w.comments.map((c) => ({
        ...c, author: actorOf(who), body: `${ c.body } (edited)`, editedAt: TC,
      })),
    }),
  },
  'pr.reviewed': {
    kind: 'pr', before: { reviewers: [ME] }, change: (w, who) => moved(w, {
      reviewers: [],
      reviews:   [...w.reviews, {
        id: 9001, author: actorOf(who), state: who === 'me' ? 'APPROVED' : 'CHANGES_REQUESTED', body: '', at: TC, commit: w.head,
      }],
    }),
  },
  'pr.review-commented': {
    kind: 'pr', before: { reviewers: [ME] }, change: (w, who) => moved(w, {
      threads: [...w.threads, {
        id: 7002, author: actorOf(who), body: 'Because the guard needs it.', at: TC, editedAt: null, path: 'shell/a.vue',
      }],
      reviews: [...w.reviews, {
        id: 9002, author: actorOf(who), state: 'COMMENTED', body: '', at: TC, commit: w.head,
      }],
    }),
  },
  'pr.pushed': {
    kind: 'pr', before: { reviewers: [ME], checks: 'SUCCESS' }, change: (w, who) => moved(w, {
      head:    'bbb222',
      checks:  'PENDING',
      commits: [...w.commits, {
        sha: 'bbb222', msg: 'Address the review', login: actorOf(who), date: TC,
      }],
    }),
  },
  'pr.checks-passed':     { kind: 'pr', before: { reviewers: [ME] }, change: (w) => moved(w, { checks: 'SUCCESS' }) },
  'pr.checks-failed':     { kind: 'pr', before: { reviewers: [ME] }, change: (w) => moved(w, { checks: 'FAILURE' }) },
  'pr.merged':            {
    kind: 'pr', before: { author: ME, checks: 'SUCCESS' }, change: (w, who) => moved(w, {
      state: 'merged', mergedAt: TC, mergedBy: actorOf(who),
    }),
  },
  'pr.closed':             { kind: 'pr', before: { author: ME }, change: (w) => moved(w, { state: 'closed' }) },
  'pr.reopened':           { kind: 'pr', before: { author: ME, state: 'closed' }, change: (w) => moved(w, { state: 'open' }) },
  'pr.ready-for-review':   { kind: 'pr', before: { author: ME, draft: true }, change: (w) => moved(w, { draft: false }) },
  'pr.converted-to-draft': { kind: 'pr', before: { author: ME }, change: (w) => moved(w, { draft: true }) },
  'pr.title-edited':       { kind: 'pr', before: { author: ME }, change: (w) => moved(w, { title: 'Keep the requested page across logins' }) },
  'pr.body-edited':        { kind: 'pr', before: { author: ME }, change: (w) => moved(w, { body: 'Fixes #4152.', lastEditedAt: TC }) },
  'pr.labeled':            { kind: 'pr', before: { author: ME }, change: (w) => moved(w, { labels: [...w.labels, 'require backport/v1.10'] }) },
  'pr.unlabeled':          { kind: 'pr', before: { author: ME }, change: (w) => moved(w, { labels: [] }) },
};

/**
 * One case as both worlds: `[before, after]`, `before` null for an item new to both. `repo` and
 * `number` place it (the corpus's subject); `who` is the actor, `me` or `someone`.
 */
export function b4cCase(name, { repo, number, who = 'someone' } = {}) {
  const c = B4C_CASES[name];
  const at = {
    ...(repo ? { repo } : {}), ...(number ? { number } : {}), ...(c.base || {}),
  };
  const before = c.before === null ? null : world(c.kind, { ...at, ...(c.before || {}) });
  const after = c.change(before || world(c.kind, { ...at, updatedAt: TC }), who);

  return [before, after];
}

/**
 * Every case at once through the poll's own `githubRound` (handed in, so the same fixtures can be run
 * against the poll as it was before step B4c): a first round, the baseline, then the round that sees
 * every change. Its output is what the poll's generator is pinned on.
 */
export function b4cPollRounds(githubRound) {
  const pairs = Object.keys(B4C_CASES).map((name, i) => b4cCase(name, { number: 3000 + i, who: i % 2 ? 'me' : 'someone' }));
  const first = githubRound({ items: {}, baselined: false }, pairs.filter(([before]) => before).map(([before]) => pollNode(before)), { me: ME, now: T0 });
  const second = githubRound(first, pairs.map(([, after]) => pollNode(after)), { me: ME, now: T1 });

  return { first, second };
}
