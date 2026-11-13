/**
 * The GitHub store: every issue and pull request a workspace is about, or a page has asked for,
 * held here whole and kept current - and the one copy every reader is served from.
 *
 * Before this, the same pull request was read from GitHub by three loops in this process (the
 * events poll, the status tick, every hub watch of /my-work/pr/N) and by every open page on its
 * own timers, each keeping its own copy for its own length of time. A change reached a stage when
 * the slowest of them next looked, which could be fifteen minutes, and two panels on one screen
 * could disagree about the same pull request because they had read it a minute apart.
 *
 * Now there is one copy per item, here. What moves it:
 *
 *   - **The repository's event feed** (`GET /repos/{repo}/events`), a minute apart, which names
 *     the issue or pull request behind every comment, review, assignment, label, open and close.
 *     Revalidated with its ETag, so a quiet repository costs nothing against the rate limit.
 *   - **A clock read** of every held item every CLOCK_POLL_MS: one GraphQL query for all of them,
 *     asking each its `updatedAt`, its head commit and its checks' rollup. The feed carries no
 *     check runs and no pushes to a fork's branch; this does, and it is the backstop for a feed
 *     GitHub delivers late.
 *   - **A write** made through dev-api, or one a page reports having made (POST /github/refresh).
 *   - **A revalidation of everything** every REVALIDATE_MS, for what moves no clock at all - a
 *     pull request turning unmergeable because its base moved. Every resource is read with the
 *     ETag it last came with, so an unchanged one answers 304 and costs nothing.
 *
 * An item that changed has its revision bumped, and whoever is listening is told: the hub pushes
 * it to the pages watching it, and the workspaces it belongs to have their stages derived again.
 *
 * Pure, for the tests (tests/github-store.test.mjs). server.mjs does the reading, the storing and
 * the clocks.
 */

export const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

/** How often every held item's clock is read. One query for all of them; a point an hour per 180. */
export const CLOCK_POLL_MS = 20_000;

/** A repository's event feed, at least this far apart. GitHub's X-Poll-Interval can only lengthen it. */
export const FEED_POLL_MS = 60_000;

/** Every held item read again this often, whatever was heard. ETags make an unchanged one free. */
export const REVALIDATE_MS = 10 * 60_000;

/** A page's read keeps an item held this long after the last time any page asked for it. */
export const VIEWED_KEEP_MS = 30 * 60_000;

/** Reads in flight at once. A fresh start reads every workspace's item; GitHub minds a stampede. */
export const READ_CONCURRENCY = 3;

/** After a read fails, how long before that item is tried again. */
export const RETRY_MS = 60_000;

/** Items one clock query asks about. GitHub's node limit is far above this; its timeout is not. */
export const CLOCK_BATCH = 80;

export function itemKey(repo, number) {
  return `${ repo }#${ Number(number) }`;
}

export function parseItemKey(key) {
  const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(String(key || ''));

  return m ? { repo: m[1], number: Number(m[2]) } : null;
}

/** Where an item is persisted, as a file name: the key with nothing a path would mind. */
export function itemFileName(key) {
  return `${ String(key).replace(/[^\w.-]+/g, '__') }.json`;
}

/** FNV-1a over a string, as hex: enough to tell one answer from the next, which is all it is for. */
export function textHash(text) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;

  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);

    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }

  return `${ h1.toString(16).padStart(8, '0') }${ h2.toString(16).padStart(8, '0') }${ text.length.toString(16) }`;
}

export function newItem(repo, number) {
  return {
    key:       itemKey(repo, number),
    repo,
    number:    Number(number),
    kind:      '',
    rev:       0,
    hash:      '',
    detail:    null,
    parts:     {},
    readAt:    0,
    changedAt: 0,
    clock:     null,
    dirty:     '',
    error:     '',
    retryAt:   0,
    roles:     { workspaces: [], watch: {}, viewedUntil: 0 },
  };
}

/**
 * Take a fresh read of an item. True when it differs from what was held, in which case its
 * revision moves; a read that brings back the same thing only says when it was read.
 */
export function takeDetail(item, kind, detail, now) {
  const hash = textHash(JSON.stringify(detail));

  item.readAt = now;
  item.error = '';
  item.retryAt = 0;
  if (hash === item.hash && item.kind === kind) {
    return false;
  }
  item.kind = kind;
  item.detail = detail;
  item.hash = hash;
  item.rev += 1;
  item.changedAt = now;

  return true;
}

/** Whether anybody still wants an item held: a workspace is about it, or a page asked lately. */
export function isWanted(item, now) {
  return item.roles.workspaces.length > 0 || item.roles.viewedUntil > now;
}

// ── Pull requests, from REST ─────────────────────────────────────────────────────────────────
//
// A pull request is eight REST resources, each read with its own ETag, and each kept as the part
// of the detail it maps to - so a 304 for one resource reuses that part as it is, and nothing
// that would only be mapped again is held. `assemblePull` puts the parts together.

/** The REST paths behind a pull request's parts. The checks depend on the head, so they come second. */
export function pullPaths(repo, num) {
  return {
    meta:       `/repos/${ repo }/pulls/${ num }`,
    files:      `/repos/${ repo }/pulls/${ num }/files?per_page=100`,
    comments:   `/repos/${ repo }/pulls/${ num }/comments?per_page=100`,
    discussion: `/repos/${ repo }/issues/${ num }/comments?per_page=100`,
    reviews:    `/repos/${ repo }/pulls/${ num }/reviews?per_page=100`,
    commits:    `/repos/${ repo }/pulls/${ num }/commits?per_page=100`,
  };
}

export function checkPaths(repo, sha) {
  return {
    checkRuns: `/repos/${ repo }/commits/${ sha }/check-runs?per_page=100`,
    statuses:  `/repos/${ repo }/commits/${ sha }/status`,
  };
}

/** A review comment as the pages read it. `diff_hunk` is the code as it was when it was left. */
export function reviewCommentFrom(c, pending) {
  return {
    id:           c.id,
    path:         c.path,
    line:         c.line ?? c.original_line ?? null,
    side:         c.side || 'RIGHT',
    author:       c.user?.login,
    body:         c.body,
    createdAt:    c.created_at,
    inReplyTo:    c.in_reply_to_id ?? null,
    pending,
    outdated:     c.line == null && c.original_line != null,
    originalLine: c.original_line ?? null,
    diffHunk:     c.diff_hunk || '',
    position:     c.position ?? c.original_position ?? null,
  };
}

/** Each REST answer as the part of the detail it becomes. */
export const PART_FROM = {
  meta: (meta) => ({
    number:         meta.number,
    title:          meta.title,
    body:           meta.body || '',
    url:            meta.html_url,
    author:         meta.user?.login,
    state:          meta.draft ? 'DRAFT' : (meta.state || '').toUpperCase(),
    baseRef:        meta.base?.ref,
    headRef:        meta.head?.ref,
    headSha:        meta.head?.sha || '',
    headRepo:       meta.head?.repo?.full_name || '',
    additions:      meta.additions,
    deletions:      meta.deletions,
    changedFiles:   meta.changed_files,
    reviewers:      (meta.requested_reviewers || []).map((u) => u?.login).filter(Boolean),
    reviewTeams:    (meta.requested_teams || []).map((t) => t?.slug).filter(Boolean),
    merged:         !!meta.merged,
    mergedAt:       meta.merged_at || null,
    closedAt:       meta.closed_at || null,
    updatedAt:      meta.updated_at || null,
    draft:          !!meta.draft,
    mergeable:      meta.mergeable,
    mergeableState: meta.mergeable_state || null,
    labels:         (meta.labels || []).map((l) => l?.name).filter(Boolean),
    assignees:      (meta.assignees || []).map((u) => u?.login).filter(Boolean),
  }),
  files: (files) => (files || []).map((f) => ({
    path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch || '',
  })),
  comments:   (comments) => (comments || []).map((c) => reviewCommentFrom(c, false)),
  discussion: (comments) => (comments || []).map((c) => ({
    id: c.id, author: c.user?.login, body: c.body, createdAt: c.created_at,
  })),
  // The id stays: a pending review's comments are read by it.
  reviews: (reviews) => (reviews || []).map((r) => ({
    id: r.id, author: r.user?.login || '', state: r.state, submittedAt: r.submitted_at || null,
  })),
  commits: (commits) => (commits || []).map((c) => ({
    sha:     c.sha,
    message: (c.commit?.message || '').split('\n')[0].slice(0, 120),
    author:  c.commit?.author?.name || c.author?.login || 'unknown',
    // The account behind it, where GitHub matched one: `author` is the name in the commit, which
    // is no use for telling your own pushes from somebody else's.
    login:   c.author?.login || c.committer?.login || '',
    // The committer's date: a rebase keeps the author's, and what matters is when it landed.
    date:    c.commit?.committer?.date || c.commit?.author?.date || null,
  })),
  checkRuns: (answer) => ({
    check_runs: (answer?.check_runs || []).map((r) => ({
      name: r.name, status: r.status, conclusion: r.conclusion, started_at: r.started_at, completed_at: r.completed_at, details_url: r.details_url, html_url: r.html_url,
    })),
  }),
  statuses: (answer) => ({
    statuses: (answer?.statuses || []).map((c) => ({
      context: c.context, state: c.state, created_at: c.created_at, target_url: c.target_url,
    })),
  }),
};

/** The newest run of each check, by name: a re-run replaces the run it re-ran. */
export function latestRuns(checkRuns) {
  const latest = new Map();

  for (const r of checkRuns?.check_runs || []) {
    const prev = latest.get(r.name);
    const at = r.completed_at || r.started_at || '';

    if (!prev || at >= (prev.completed_at || prev.started_at || '')) {
      latest.set(r.name, r);
    }
  }

  return [...latest.values()];
}

/** The checks on a commit as counts: what is still running, what came back red, and the first red one. */
export function ciFromRest(checkRuns, statuses) {
  const runs = latestRuns(checkRuns);
  const ctxs = new Map();

  for (const c of statuses?.statuses || []) {
    const prev = ctxs.get(c.context);

    if (!prev || (c.created_at || '') >= (prev.created_at || '')) {
      ctxs.set(c.context, c);
    }
  }

  if (!runs.length && !ctxs.size) {
    return null;
  }

  let pending = 0;
  let failing = 0;
  let total = 0;
  let failingUrl = null;

  for (const r of runs) {
    total++;
    if (r.status !== 'completed') {
      pending++;
    } else if (['failure', 'timed_out', 'startup_failure'].includes(r.conclusion)) {
      failing++;
      failingUrl = failingUrl || r.details_url || r.html_url || null;
    }
  }

  for (const c of ctxs.values()) {
    total++;
    if (c.state === 'pending') {
      pending++;
    } else if (['failure', 'error'].includes(c.state)) {
      failing++;
      failingUrl = failingUrl || c.target_url || null;
    }
  }

  return { pending, failing, total, failingUrl };
}

/**
 * The pull request's detail from its parts: the GitHub half of what GET /my-work/pr/{n} answers.
 * `pending` is the comments of the viewer's own unsubmitted review, which /pulls/{n}/comments
 * leaves out and only the reviews' own comments give.
 */
export function assemblePull(repo, parts, pending = []) {
  const reviews = parts.reviews || [];
  const latestByUser = new Map();

  for (const r of reviews) {
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) {
      latestByUser.set(r.author || '?', r.state);
    }
  }
  const states = [...latestByUser.values()];

  return {
    meta: {
      ...parts.meta,
      approved:   states.includes('APPROVED') && !states.includes('CHANGES_REQUESTED'),
      approvedBy: [...latestByUser.entries()].filter(([, s]) => s === 'APPROVED').map(([u]) => u),
      ci:         ciFromRest(parts.checkRuns, parts.statuses),
      repo,
    },
    commits:        parts.commits || [],
    files:          parts.files || [],
    reviewComments: [...(parts.comments || []), ...pending.map((c) => reviewCommentFrom(c, true))],
    discussion:     parts.discussion || [],
    // Every review submitted, whoever submitted it and from wherever: a review left on GitHub
    // itself counts as submitted.
    reviews:        reviews.filter((r) => r.state !== 'PENDING').map((r) => ({ author: r.author, state: r.state, submittedAt: r.submittedAt })),
  };
}

// ── Issues, from GraphQL ─────────────────────────────────────────────────────────────────────

export const ISSUE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      number title body url state stateReason createdAt updatedAt closedAt
      author { login }
      labels(first: 30) { nodes { name } }
      assignees(first: 10) { nodes { login } }
      milestone { title url dueOn }
      comments(last: 30) { totalCount nodes { databaseId body createdAt author { login } } }
    }
  }
}`;

export function issueDetailFrom(repo, issue) {
  return {
    meta: {
      number:      issue.number,
      title:       issue.title || '',
      body:        issue.body || '',
      url:         issue.url || '',
      author:      issue.author?.login || '',
      state:       String(issue.state || '').toLowerCase(),
      stateReason: issue.stateReason || null,
      createdAt:   issue.createdAt || null,
      updatedAt:   issue.updatedAt || null,
      closedAt:    issue.closedAt || null,
      labels:      (issue.labels?.nodes || []).map((n) => n?.name).filter(Boolean),
      assignees:   (issue.assignees?.nodes || []).map((n) => n?.login).filter(Boolean),
      milestone:   issue.milestone ? { title: issue.milestone.title, url: issue.milestone.url, dueOn: issue.milestone.dueOn } : null,
      repo,
    },
    comments: (issue.comments?.nodes || []).map((c) => ({
      id: c.databaseId, author: c.author?.login || '', body: c.body || '', createdAt: c.createdAt,
    })),
    commentCount: Number(issue.comments?.totalCount || 0),
  };
}

// ── What the list carries ────────────────────────────────────────────────────────────────────

function newestStamp(...stamps) {
  let best = '';

  for (const s of stamps.flat()) {
    if (s && s > best) {
      best = s;
    }
  }

  return best || null;
}

/**
 * One line of GET /github/items: enough to draw a row, a chip or a stage without the whole
 * detail, which is what a page asks for when it opens the item. Small on purpose - the list goes
 * to every page watching it whenever any item in it moves.
 */
export function itemSummary(item, now) {
  const base = {
    key:        item.key,
    repo:       item.repo,
    number:     item.number,
    kind:       item.kind,
    rev:        item.rev,
    checkedAt:  item.readAt ? new Date(item.readAt).toISOString() : null,
    changedAt:  item.changedAt ? new Date(item.changedAt).toISOString() : null,
    error:      item.error || '',
    workspaces: item.roles.workspaces,
    watch:      item.roles.watch,
    viewed:     item.roles.viewedUntil > now,
  };
  const d = item.detail;

  if (!d) {
    return base;
  }
  const m = d.meta || {};

  if (item.kind === 'issue') {
    return {
      ...base,
      title:         m.title,
      url:           m.url,
      author:        m.author,
      state:         m.state,
      labels:        m.labels,
      assignees:     m.assignees,
      comments:      d.commentCount,
      lastCommentAt: newestStamp((d.comments || []).map((c) => c.createdAt)),
      updatedAt:     m.updatedAt,
    };
  }

  return {
    ...base,
    title:          m.title,
    url:            m.url,
    author:         m.author,
    state:          m.merged ? 'merged' : (m.state === 'CLOSED' ? 'closed' : 'open'),
    draft:          !!m.draft,
    headSha:        m.headSha,
    headRef:        m.headRef,
    baseRef:        m.baseRef,
    approved:       !!m.approved,
    approvedBy:     m.approvedBy || [],
    reviewers:      m.reviewers || [],
    labels:         m.labels || [],
    assignees:      m.assignees || [],
    ci:             m.ci || null,
    mergeableState: m.mergeableState || null,
    additions:      m.additions,
    deletions:      m.deletions,
    changedFiles:   m.changedFiles,
    comments:       (d.discussion || []).length + (d.reviewComments || []).filter((c) => !c.pending).length,
    lastCommitAt:   newestStamp((d.commits || []).map((c) => c.date)),
    lastCommentAt:  newestStamp(
      (d.discussion || []).map((c) => c.createdAt),
      (d.reviewComments || []).filter((c) => !c.pending).map((c) => c.createdAt),
      (d.reviews || []).map((r) => r.submittedAt),
    ),
    updatedAt:      m.updatedAt,
  };
}

// ── The clock read ───────────────────────────────────────────────────────────────────────────

/** One query for many items' clocks: when each was last touched, its head, and its checks. */
export function clockQuery(refs) {
  const fields = refs.map((r, i) => {
    const [owner, name] = r.repo.split('/');

    return `c${ i }: repository(owner: ${ JSON.stringify(owner) }, name: ${ JSON.stringify(name) }) { issueOrPullRequest(number: ${ Number(r.number) }) {
      __typename
      ... on Issue { updatedAt state }
      ... on PullRequest { updatedAt state headRefOid commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
    } }`;
  });

  return `query { rateLimit { remaining resetAt } ${ fields.join('\n') } }`;
}

export function clockOf(node) {
  if (!node?.__typename) {
    return null;
  }

  return {
    kind:      node.__typename === 'PullRequest' ? 'pr' : 'issue',
    updatedAt: node.updatedAt || '',
    state:     node.state || '',
    head:      node.headRefOid || '',
    checks:    node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state || '',
  };
}

/** Whether a clock says the item moved since the last one. No last clock is a yes: read it once. */
export function clockMoved(before, after) {
  if (!after) {
    return false;
  }
  if (!before) {
    return true;
  }

  return before.updatedAt !== after.updatedAt || before.state !== after.state || before.head !== after.head || before.checks !== after.checks;
}

// ── The event feed ───────────────────────────────────────────────────────────────────────────

/** Event ids are decimal strings that only grow; compared as numbers, which they outgrow. */
export function newerId(a, b) {
  const x = String(a || '');
  const y = String(b || '');

  return x.length !== y.length ? x.length > y.length : x > y;
}

/**
 * What a page of a repository's events (newest first) says moved since the event `after`.
 *
 *   - `numbers`: the issues and pull requests named, each with what happened to it last.
 *   - `branches`: branches pushed to - a pull request from this repository's own branch moved.
 *   - `concerns`: something new may involve the viewer (a review asked of them, an assignment) -
 *     the lists of their work want reading again sooner than their own poll would.
 *   - `newest`: the id to remember for next time.
 *
 * A first read (no `after`) reports nothing: everything on it happened before anybody listened.
 */
export function feedMoves(events, { after = '', me = '' } = {}) {
  const numbers = new Map();
  const branches = new Set();
  let concerns = false;
  let newest = after;
  const mine = String(me || '').toLowerCase();
  const isMe = (login) => !!mine && String(login || '').toLowerCase() === mine;

  for (const e of events || []) {
    if (!e?.id) {
      continue;
    }
    if (!newest || newerId(e.id, newest)) {
      newest = e.id;
    }
    if (!after || !newerId(e.id, after)) {
      continue;
    }
    const p = e.payload || {};
    let number = 0;

    switch (e.type) {
    case 'PullRequestEvent':
      number = Number(p.number || p.pull_request?.number) || 0;
      if ((p.action === 'review_requested' && isMe(p.requested_reviewer?.login)) || (p.action === 'assigned' && isMe(p.assignee?.login))) {
        concerns = true;
      }
      break;
    case 'PullRequestReviewEvent':
    case 'PullRequestReviewCommentEvent':
    case 'PullRequestReviewThreadEvent':
      number = Number(p.pull_request?.number) || 0;
      break;
    case 'IssueCommentEvent':
      number = Number(p.issue?.number) || 0;
      break;
    case 'IssuesEvent':
      number = Number(p.issue?.number) || 0;
      if (p.action === 'assigned' && isMe(p.assignee?.login)) {
        concerns = true;
      }
      break;
    case 'PushEvent': {
      const ref = String(p.ref || '');

      if (ref.startsWith('refs/heads/')) {
        branches.add(ref.slice('refs/heads/'.length));
      }
      break;
    }
    default:
      break;
    }
    if (number && !numbers.has(number)) {
      numbers.set(number, { type: e.type, action: p.action || '', actor: e.actor?.login || '', at: e.created_at || '' });
    }
  }

  return {
    numbers, branches, concerns, newest,
  };
}
