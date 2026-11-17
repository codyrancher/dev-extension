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
 *     asking each its `updatedAt`, its head commit, its checks' rollup and (since step B4a) its
 *     mergeability and review decision. The feed carries no check runs and no pushes to a fork's
 *     branch; this does, and it is the backstop for a feed GitHub delivers late.
 *   - **A write** made through external-services-api (a page's, passed on by dev-api), or one a
 *     page reports having made (POST /github/refresh).
 *   - **A revalidation of every open item** every REVALIDATE_MS, for what moves no clock at all -
 *     a comment edited, a review with no inline comments the feed has not delivered. Every resource
 *     is read with the ETag it last came with, so an unchanged one answers 304. A closed or merged
 *     item is never revalidated: the clock and the feed still watch it, and nothing else moves it.
 *
 * Since step B4a a read is targeted: what moved an item says which of its parts are read (the
 * event-to-part map below, `eventParts`, `clockParts`, `metaParts`), and only a change nobody can
 * place - an event type or action not in the map, an item never read - reads all of them. Before
 * it, every hint read all eight resources and read them again fifteen seconds later, and every
 * held item was read whole every ten minutes, closed ones included: about two thirds of the
 * service's GitHub calls.
 *
 * An item that changed has its revision bumped, and whoever is listening is told: the change
 * stream carries it to dev-api, whose hub pushes it to the pages watching it and whose status tick
 * derives the stages of the workspaces it belongs to again.
 *
 * Pure, for the tests (tests/github-store.test.mjs). It lives in external-services-api since step
 * B1 of the data-model refactor, which owns GitHub and its token; github-service.mjs beside it does
 * the reading, the storing and the clocks, and dev-api follows what it publishes.
 */

export const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

/** How often every held item's clock is read. One query for all of them; a point an hour per 180. */
export const CLOCK_POLL_MS = 20_000;

/** A repository's event feed, at least this far apart. GitHub's X-Poll-Interval can only lengthen it. */
export const FEED_POLL_MS = 60_000;

/**
 * An open item is read whole again this often, whatever was heard; a closed or merged one never is.
 * It was ten minutes for every item before step B4a, when mergeability was what it existed for; the
 * clock reads mergeability itself now, so this is only for what moves no clock and the feed missed.
 */
export const REVALIDATE_MS = 60 * 60_000;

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

/**
 * An item not held before. `born` is its gen (versioned-store.mjs): an item let go and wanted again
 * starts its revisions over, and a page that held the old one must not take the new rev 1 as stale.
 */
export function newItem(repo, number, now = Date.now()) {
  return {
    key:       itemKey(repo, number),
    repo,
    number:    Number(number),
    kind:      '',
    rev:       0,
    born:      now,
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

/**
 * Whether anybody still wants an item held: a workspace is about it, a page asked lately, or - since
 * step B4c - the events poll watches the person's part in it (`watch`). The last is what lets the
 * store's own changes be diffed into the automations' events (dev-api/automation-shadow.mjs): an item
 * the store did not hold could not say what happened to it.
 */
export function isWanted(item, now) {
  return item.roles.workspaces.length > 0 || item.roles.viewedUntil > now || Object.keys(item.roles.watch || {}).length > 0;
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
  // The id stays: a pending review's comments are read by it. `said` is whether the review has a
  // summary of its own: one with words and no inline comments is a remark on the conversation tab,
  // which its author waits to have answered, where an empty one only carries its inline comments.
  reviews: (reviews) => (reviews || []).map((r) => ({
    id: r.id, author: r.user?.login || '', state: r.state, submittedAt: r.submitted_at || null, said: !!String(r.body || '').trim(),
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
  // `id` and `output` since step B4a: GET /github/ci/... answers from these rather than reading the
  // check runs again, and its answer names each failing run by id with what the run said of itself.
  // The summary is cut where that answer always cut it.
  checkRuns: (answer) => ({
    check_runs: (answer?.check_runs || []).map((r) => ({
      id:           r.id,
      name:         r.name,
      status:       r.status,
      conclusion:   r.conclusion,
      started_at:   r.started_at,
      completed_at: r.completed_at,
      details_url:  r.details_url,
      html_url:     r.html_url,
      output:       {
        title: r.output?.title || null, summary: (r.output?.summary || '').slice(0, 600) || null, annotations_count: r.output?.annotations_count || 0,
      },
    })),
  }),
  // `id` and `description` since step B4a, for the same answer: a status is named by its id and
  // titled by what it said.
  statuses: (answer) => ({
    statuses: (answer?.statuses || []).map((c) => ({
      id: c.id, context: c.context, state: c.state, description: c.description || null, created_at: c.created_at, target_url: c.target_url,
    })),
  }),
};

/**
 * What each part's kept value looks like, by number. A part held from before its shape last changed
 * is read without its ETag the next time it is read: a 304 would keep the old value for good, and an
 * unchanged check run never answers anything else. 1 for a part not named.
 */
export const PART_SHAPE = {
  meta: 2, checkRuns: 2, statuses: 2, reviews: 2,
};

/**
 * A pull request's review threads, which REST does not give: whether each is resolved, and who said
 * the last word in it. What tells a developer's "the reviewer is waiting on me" from "I am waiting on
 * the reviewer" - a thread's last word somebody else's and nobody has resolved it - which the inline
 * comments alone cannot, since a thread a reviewer resolved looks the same as one still open.
 *
 * Read with GraphQL beside the comments part, whenever that is read: a thread resolved moves no REST
 * resource, but its PullRequestReviewThreadEvent marks the comments (EVENT_PARTS). One point a read.
 */
export const GH_THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) { nodes { isResolved isOutdated comments(last: 1) { nodes { author { login } createdAt } } } }
    }
  }
}`;

/** The threads part from the query's answer; null when the answer has no pull request in it. */
export function threadsFrom(data) {
  const nodes = data?.repository?.pullRequest?.reviewThreads?.nodes;

  if (!Array.isArray(nodes)) {
    return null;
  }

  return nodes.map((t) => {
    const last = t?.comments?.nodes?.[0] || {};

    return {
      resolved: !!t?.isResolved, outdated: !!t?.isOutdated, lastAuthor: last.author?.login || '', lastAt: last.createdAt || null,
    };
  });
}

export function partShape(name) {
  return PART_SHAPE[name] || 1;
}

/** Whether a held part is in the shape this code keeps. */
export function partCurrent(name, part) {
  return !!part && (part.shape || 1) === partShape(name);
}

/**
 * The counters GitHub keeps on a pull request, beside the meta part rather than in it, so the
 * detail every page is pushed does not change shape. A meta read that moves one of them says which
 * other part moved too (metaParts), whether or not the feed has said so yet.
 */
export function metaCounts(meta) {
  return {
    comments: Number(meta?.comments) || 0, reviewComments: Number(meta?.review_comments) || 0, commits: Number(meta?.commits) || 0,
  };
}

// ── Which parts a change touches (step B4a) ──────────────────────────────────────────────────
//
// A pull request is read as seven parts: six REST resources and `checks`, which is two (the head's
// check runs and its combined status) because one is no use without the other. What moved an item
// names the parts that are read. Whatever cannot be placed - an event type or action this does not
// know, an item never read, a page asking for it now - reads all of them: a part read for nothing
// costs a 304, a part missed stays stale until the hourly revalidation.

/** Every part of a pull request, in the order a full read asks for them. */
export const PULL_PARTS = ['meta', 'files', 'comments', 'discussion', 'reviews', 'commits', 'checks'];

/** What a push touches: the head, and everything that hangs off it. */
export const PUSH_PARTS = ['meta', 'files', 'commits', 'checks'];

/** These sets of parts as one, in PULL_PARTS order. Anything that is not a part is dropped. */
export function partsUnion(...sets) {
  const all = new Set(sets.flat().filter(Boolean));

  return PULL_PARTS.filter((name) => all.has(name));
}

/** Whether these parts are all of them: a full read. */
export function isFullRead(parts) {
  return PULL_PARTS.every((name) => (parts || []).includes(name));
}

/**
 * A repository event's type, and for a pull request's own events the action, to the parts it
 * moved. An issue's events need no map: an issue is one GraphQL read, whatever moved.
 *
 *   - a comment on the conversation tab is the discussion;
 *   - a review is its state and the inline comments it left, and a review comment, or a thread
 *     resolved, is the inline comments (and the review a comment always belongs to);
 *   - an issue event on a pull request's number is a label, an assignee, a milestone: meta;
 *   - a push is the head and everything that hangs off it.
 */
export const EVENT_PARTS = {
  IssueCommentEvent:             ['discussion'],
  PullRequestReviewEvent:        ['reviews', 'comments'],
  PullRequestReviewCommentEvent: ['comments', 'reviews'],
  PullRequestReviewThreadEvent:  ['comments'],
  IssuesEvent:                   ['meta'],
  PushEvent:                     PUSH_PARTS,
};

/**
 * A pull request's own events, by action. Everything but a push and an opening is a field of the
 * pull request itself; an edit that moved its base is seen in meta and reads files and commits from
 * there (metaParts). `opened` is not here: a pull request just opened has nothing held to read only
 * a part of.
 */
export const PULL_ACTION_PARTS = {
  synchronize:            PUSH_PARTS,
  closed:                 ['meta'],
  reopened:               ['meta'],
  edited:                 ['meta'],
  assigned:               ['meta'],
  unassigned:             ['meta'],
  labeled:                ['meta'],
  unlabeled:              ['meta'],
  review_requested:       ['meta'],
  review_request_removed: ['meta'],
  ready_for_review:       ['meta'],
  converted_to_draft:     ['meta'],
  milestoned:             ['meta'],
  demilestoned:           ['meta'],
  locked:                 ['meta'],
  unlocked:               ['meta'],
  auto_merge_enabled:     ['meta'],
  auto_merge_disabled:    ['meta'],
};

/** The parts an event moved; every part for a type or a pull request action not in the map. */
export function eventParts(type, action = '') {
  if (type === 'PullRequestEvent') {
    return partsUnion(PULL_ACTION_PARTS[action] || PULL_PARTS);
  }

  return partsUnion(EVENT_PARTS[type] || PULL_PARTS);
}

/**
 * The parts a write made here touched, read again to confirm it. The write's own edits name them,
 * with meta for the `updatedAt` that says GitHub has settled; a re-run is the checks; a write that
 * edits nothing on the item (a branch removed) is read whole.
 */
export function writeParts(path, ops) {
  if (/\/actions\/(runs|jobs)\/\d+\//.test(String(path || ''))) {
    return ['checks'];
  }
  if (!ops?.length) {
    return PULL_PARTS;
  }

  return partsUnion(['meta'], ops.map((op) => op.part));
}

function sameJson(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * What a meta read that changed says about the other parts: the ones it moved, whatever named the
 * read. `before` and `after` are the meta part as held (`{value, counts}`).
 *
 *   - a new head is a push nobody reported (a fork's): its commits, files and checks;
 *   - a new base changes the diff and the commits in it;
 *   - a moved size is the files;
 *   - a moved counter is its part: comments the discussion, review comments the inline comments,
 *     commits the commits;
 *   - a moved list of requested reviewers is a review (which takes its reviewer off the list);
 *   - an `updatedAt` that moved with nothing else in meta is something meta does not show - most
 *     often a review with no inline comments - so the reviews.
 *
 * Counters not held yet (a meta part kept from before step B4a) read their parts once.
 */
export function metaParts(before, after) {
  const b = before?.value;
  const a = after?.value;

  if (!b || !a) {
    return [];
  }
  const parts = [];

  if (b.headSha !== a.headSha) {
    parts.push('files', 'commits', 'checks');
  }
  if (b.baseRef !== a.baseRef) {
    parts.push('files', 'commits');
  }
  if (b.additions !== a.additions || b.deletions !== a.deletions || b.changedFiles !== a.changedFiles) {
    parts.push('files');
  }
  const was = before.counts;
  const now = after.counts || {};

  if (!was) {
    parts.push('discussion', 'comments', 'commits');
  } else {
    if (was.comments !== now.comments) {
      parts.push('discussion');
    }
    if (was.reviewComments !== now.reviewComments) {
      parts.push('comments');
    }
    if (was.commits !== now.commits) {
      parts.push('commits');
    }
  }
  if (!sameJson(b.reviewers, a.reviewers) || !sameJson(b.reviewTeams, a.reviewTeams)) {
    parts.push('reviews');
  }
  if (!parts.length && b.updatedAt !== a.updatedAt) {
    const quiet = (m) => ({
      ...m, updatedAt: null, mergeable: null, mergeableState: null,
    });

    if (sameJson(quiet(b), quiet(a))) {
      parts.push('reviews');
    }
  }

  return partsUnion(parts);
}

/** Whether an item is still open: only an open one is revalidated. One not read yet counts as open. */
export function itemOpen(item) {
  const m = item?.detail?.meta;

  if (!m) {
    return true;
  }
  if (item.kind === 'issue') {
    return String(m.state || '').toLowerCase() === 'open';
  }

  return !m.merged && m.state !== 'CLOSED';
}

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

/** The conclusions a failing check is listed for: a cancelled or blocked run is not a pass either. */
export const CI_BAD_CONCLUSIONS = ['failure', 'timed_out', 'startup_failure', 'action_required', 'cancelled'];

/** The Actions job behind a check run's link, or null for a check that is not one. */
export function ciJobId(url) {
  const m = String(url || '').match(/\/job\/(\d+)/);

  return m ? Number(m[1]) : null;
}

/**
 * A pull request's failing checks from its held parts: what GET /github/ci/{o}/{r}/{n} answers,
 * `{pr, sha, checks}`, in the shape it answered when it read the pull request and both check
 * resources itself on every call (before step B4a). Each failing run with what it said of itself,
 * then each failing status.
 */
export function ciFromParts(num, parts) {
  const sha = parts?.meta?.value?.headSha || '';
  const checks = latestRuns(parts?.checkRuns?.value)
    .filter((r) => CI_BAD_CONCLUSIONS.includes(String(r.conclusion || '').toLowerCase()))
    .map((r) => ({
      id:          r.id,
      kind:        'check',
      name:        r.name,
      conclusion:  r.conclusion,
      url:         r.html_url,
      title:       r.output?.title || null,
      summary:     (r.output?.summary || '').slice(0, 600) || null,
      annotations: r.output?.annotations_count || 0,
      jobId:       ciJobId(r.details_url || r.html_url),
    }));

  for (const st of parts?.statuses?.value?.statuses || []) {
    if (['failure', 'error'].includes(String(st.state || '').toLowerCase())) {
      checks.push({
        id: st.id, kind: 'status', name: st.context, conclusion: st.state, url: st.target_url, title: st.description || null, summary: null, annotations: 0, jobId: null,
      });
    }
  }

  return { pr: num, sha, checks };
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
    reviews:        reviews.filter((r) => r.state !== 'PENDING').map((r) => ({
      author: r.author, state: r.state, submittedAt: r.submittedAt, said: !!r.said,
    })),
    // Only once read: no threads is a fact about the pull request, threads not read yet is not.
    ...(Array.isArray(parts.threads) ? { threads: parts.threads } : {}),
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

/** An item's gen: when it was first held. '' for one kept from before items had one. */
export function itemGen(item) {
  return item.born ? new Date(item.born).toISOString() : '';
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
    gen:        itemGen(item),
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

/**
 * The media type the clock query is sent with. `mergeStateStatus` was introduced behind GitHub's
 * merge-info preview; asking for the preview makes the field there whether or not it still needs
 * asking for, and GitHub ignores a preview it no longer has. gh sends the same for the same field.
 */
export const CLOCK_ACCEPT = 'application/vnd.github.merge-info-preview+json';

/** The fields step B4a added to the clock, which a GitHub that refuses them is asked without. */
export const CLOCK_MERGE_FIELDS = ['mergeable', 'mergeStateStatus', 'reviewDecision'];

/**
 * One query for many items' clocks: when each was last touched, its head, its checks, and (with
 * `merge`, since step B4a) whether it can be merged and what its reviews decided - the two things
 * that move with no `updatedAt`, which the ten-minute revalidation used to exist for. Scalars, so
 * they cost no rate-limit points.
 */
export function clockQuery(refs, { merge = true } = {}) {
  const pull = `updatedAt state headRefOid${ merge ? ` ${ CLOCK_MERGE_FIELDS.join(' ') }` : '' }`;
  const fields = refs.map((r, i) => {
    const [owner, name] = r.repo.split('/');

    return `c${ i }: repository(owner: ${ JSON.stringify(owner) }, name: ${ JSON.stringify(name) }) { issueOrPullRequest(number: ${ Number(r.number) }) {
      __typename
      ... on Issue { updatedAt state }
      ... on PullRequest { ${ pull } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
    } }`;
  });

  return `query { rateLimit { remaining resetAt } ${ fields.join('\n') } }`;
}

/** Whether a failed clock query was GitHub refusing the fields step B4a added, so it is asked without them. */
export function clockFieldsRefused(message) {
  return new RegExp(`\\b(${ CLOCK_MERGE_FIELDS.join('|') })\\b`).test(String(message || ''));
}

export function clockOf(node) {
  if (!node?.__typename) {
    return null;
  }

  return {
    kind:       node.__typename === 'PullRequest' ? 'pr' : 'issue',
    updatedAt:  node.updatedAt || '',
    state:      node.state || '',
    head:       node.headRefOid || '',
    checks:     node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state || '',
    mergeable:  node.mergeable || '',
    mergeState: node.mergeStateStatus || '',
    decision:   node.reviewDecision || '',
  };
}

/**
 * The parts a clock that moved says to read, since step B4a; none when it did not move.
 *
 *   - a new head is a push, to the pull request's branch or a fork's: meta, files, commits, checks;
 *   - the checks' rollup is the checks;
 *   - the state, the mergeability, or `updatedAt` is meta - and a meta read that changed says
 *     which other parts moved with it (metaParts), so a comment the feed has not delivered yet is
 *     still read, from its counter;
 *   - the review decision is the reviews, and meta for the reviewer it took off the list.
 *
 * Mergeability moving to UNKNOWN is GitHub working it out again (its base moved); its answer
 * moves the clock again, and that is read. No last clock, or a different kind of item, is a full
 * read: nothing says what happened in between.
 */
export function clockParts(before, after) {
  if (!after) {
    return [];
  }
  if (!before || before.kind !== after.kind) {
    return [...PULL_PARTS];
  }
  const moved = (key) => (before[key] || '') !== (after[key] || '');
  const settled = (key) => moved(key) && after[key] !== 'UNKNOWN';
  const parts = [];

  if (moved('head')) {
    parts.push(...PUSH_PARTS);
  }
  if (moved('checks')) {
    parts.push('checks');
  }
  if (moved('state') || moved('updatedAt') || settled('mergeable') || settled('mergeState')) {
    parts.push('meta');
  }
  if (moved('decision')) {
    parts.push('reviews', 'meta');
  }

  return partsUnion(parts);
}

/** Whether a clock says the item moved since the last one. No last clock is a yes: read it once. */
export function clockMoved(before, after) {
  return clockParts(before, after).length > 0;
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
 *   - `numbers`: the issues and pull requests named, each with what happened to it last and
 *     (since step B4a) `parts`, the parts every event naming it moved (eventParts), together. An
 *     event of a type not in the map that names an issue or pull request reads all of it.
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
      // A type this does not know that still names an issue or a pull request: read all of it.
      number = Number(p.pull_request?.number || p.issue?.number || p.number) || 0;
      break;
    }
    if (!number) {
      continue;
    }
    const parts = eventParts(e.type, p.action || '');
    const held = numbers.get(number);

    if (held) {
      held.parts = partsUnion(held.parts, parts);
    } else {
      numbers.set(number, {
        type: e.type, action: p.action || '', actor: e.actor?.login || '', at: e.created_at || '', parts,
      });
    }
  }

  return {
    numbers, branches, concerns, newest,
  };
}

// ── Writes: what a change made here does to the item, before GitHub's reads say so ───────────
//
// A write's own answer is the first word on what it did: the review it posted, the reply, the
// comment it edited, the pull request after its reviewers changed. GitHub's reads trail its
// writes - a review requesting changes, read back two seconds later, came back with the review
// and without its comment, and the rest arrived with the clock half a minute on - so the store
// does not wait for them. A write made through this service is turned into edits of the parts it
// touched (`writeEffect`), the edits are put on the item at once and pushed, and they are held
// over every read until a read shows them (`withWrites`) or WRITE_HOLD_MS passes. Reads go on
// confirming at CONFIRM_MS, so what GitHub settles on - a review's effect on `updated_at`, a
// decision - follows within seconds, and a read that lags cannot take the write back off a page.

/** How long a write's answer is held over reads that do not show it yet. */
export const WRITE_HOLD_MS = 2 * 60_000;

/** When a written item is read again to confirm the write, after it. */
export const CONFIRM_MS = [3_000, 10_000, 30_000];

const RP = '/repos/([\\w.-]+/[\\w.-]+)';
const wp = (tail) => new RegExp(`^${ RP }${ tail }$`);

/** The writes made for a page: each method and path pattern passed to GitHub, and no other. */
export const GITHUB_WRITES = [
  ['POST', wp('/pulls/(\\d+)/reviews')],
  ['POST', wp('/pulls/(\\d+)/comments/(\\d+)/replies')],
  ['POST', wp('/issues/(\\d+)/comments')],
  ['PATCH', wp('/pulls/comments/(\\d+)')],
  ['DELETE', wp('/pulls/comments/(\\d+)')],
  ['PATCH', wp('/issues/comments/(\\d+)')],
  ['DELETE', wp('/issues/comments/(\\d+)')],
  ['PUT', wp('/pulls/(\\d+)/merge')],
  ['POST', wp('/pulls/(\\d+)/requested_reviewers')],
  ['DELETE', wp('/pulls/(\\d+)/requested_reviewers')],
  ['PATCH', wp('/pulls/(\\d+)')],
  ['PATCH', wp('/issues/(\\d+)')],
  ['POST', wp('/issues/(\\d+)/assignees')],
  ['DELETE', wp('/issues/(\\d+)/assignees')],
  ['POST', wp('/issues/(\\d+)/labels')],
  ['PUT', wp('/issues/(\\d+)/labels')],
  ['DELETE', wp('/issues/(\\d+)/labels/[^/]+')],
  ['POST', wp('/actions/runs/(\\d+)/rerun-failed-jobs')],
  ['POST', wp('/actions/jobs/(\\d+)/rerun')],
  ['DELETE', wp('/git/refs/heads/[\\w./-]+')],
];

/** Whether this write is made for a page. */
export function writeAllowed(method, path) {
  return GITHUB_WRITES.some(([m, re]) => m === method && re.test(String(path || '')));
}

function writeNumberAt(url, kind) {
  return Number(new RegExp(`/${ kind }/(\\d+)$`).exec(String(url || ''))?.[1]) || 0;
}

/**
 * What a write did, from its own answer: the item it is about (from the path, the answer, or the
 * caller's `asked` {repo, number} where neither says), the edits to its parts, and what to fetch to
 * finish them - a posted review's own inline comments, which its answer leaves out.
 *
 * Edits (`ops`) are made to the parts' values (a pull request's) or to `meta` and `discussion` (an
 * issue's, see applyToIssue):
 *   { part, add }       a list entry, by id; `match` {path, body} stands in for an id not known yet
 *   { part, replace }   a list entry, by id
 *   { part, remove }    a list entry's id
 *   { part: 'meta', merge }    fields of the pull request or issue
 *   { part: 'meta', without }  logins to take out of meta lists - a review answers a request for one
 */
export function writeEffect(method, path, request, response, asked = null, now = Date.now()) {
  const at = new Date(now).toISOString();
  const r = response && typeof response === 'object' ? response : {};
  const req = request && typeof request === 'object' ? request : {};
  let m;
  const out = (repo, number, ops = [], fetch = []) => ({
    item: repo && number ? { repo, number: Number(number) } : (asked?.repo && asked?.number ? { repo: asked.repo, number: Number(asked.number) } : null),
    ops,
    fetch,
  });

  if (method === 'POST' && (m = wp('/pulls/(\\d+)/reviews').exec(path))) {
    const [, repo, n] = m;
    const login = r.user?.login || '';
    const inline = Array.isArray(req.comments) ? req.comments : [];
    const ops = [{ part: 'reviews', add: PART_FROM.reviews([r])[0] }];

    if (login) {
      ops.push({ part: 'meta', without: { reviewers: [login] } });
    }
    // The inline comments, as they were sent, until their own read gives them ids.
    inline.forEach((c, i) => ops.push({
      part:  'comments',
      add:   {
        ...reviewCommentFrom({
          id: `posted-${ r.id }-${ i }`, path: c.path, line: c.line ?? null, side: c.side || 'RIGHT', user: r.user, body: c.body, created_at: r.submitted_at || at,
        }, false),
        startLine: c.start_line ?? null,
      },
      match: { path: c.path, body: c.body },
    }));

    return out(repo, n, ops, r.id && inline.length ? [{ path: `/repos/${ repo }/pulls/${ n }/reviews/${ r.id }/comments?per_page=100`, part: 'comments' }] : []);
  }
  if (method === 'POST' && (m = wp('/pulls/(\\d+)/comments/(\\d+)/replies').exec(path))) {
    return out(m[1], m[2], [{ part: 'comments', add: reviewCommentFrom(r, false) }]);
  }
  if (method === 'POST' && (m = wp('/issues/(\\d+)/comments').exec(path))) {
    return out(m[1], m[2], [{ part: 'discussion', add: PART_FROM.discussion([r])[0] }]);
  }
  if ((m = wp('/pulls/comments/(\\d+)').exec(path))) {
    const n = writeNumberAt(r.pull_request_url, 'pulls');

    return method === 'DELETE'
      ? out(asked?.repo || m[1], asked?.number || 0, [{ part: 'comments', remove: Number(m[2]) }])
      : out(m[1], n || asked?.number, [{ part: 'comments', replace: reviewCommentFrom(r, false) }]);
  }
  if ((m = wp('/issues/comments/(\\d+)').exec(path))) {
    const n = writeNumberAt(r.issue_url, 'issues');

    return method === 'DELETE'
      ? out(asked?.repo || m[1], asked?.number || 0, [{ part: 'discussion', remove: Number(m[2]) }])
      : out(m[1], n || asked?.number, [{ part: 'discussion', replace: PART_FROM.discussion([r])[0] }]);
  }
  if (method === 'PUT' && (m = wp('/pulls/(\\d+)/merge').exec(path))) {
    return out(m[1], m[2], r.merged ? [{
      part: 'meta', merge: {
        merged: true, state: 'CLOSED', mergedAt: at, closedAt: at,
      },
    }] : []);
  }
  if ((m = wp('/pulls/(\\d+)/requested_reviewers').exec(path))) {
    const meta = r.number ? PART_FROM.meta(r) : null;

    return out(m[1], m[2], meta ? [{ part: 'meta', merge: { reviewers: meta.reviewers, reviewTeams: meta.reviewTeams } }] : []);
  }
  if (method === 'PATCH' && (m = wp('/pulls/(\\d+)').exec(path))) {
    const meta = r.number ? PART_FROM.meta(r) : null;

    // What an edit of a pull request can change, and nothing it only happened to answer with.
    return out(m[1], m[2], meta ? [{
      part: 'meta', merge: {
        title: meta.title, body: meta.body, state: meta.state, draft: meta.draft, baseRef: meta.baseRef,
      },
    }] : []);
  }
  if (method === 'PATCH' && (m = wp('/issues/(\\d+)').exec(path))) {
    const merge = {};

    for (const [key, value] of [['title', r.title], ['body', r.body], ['state', r.state]]) {
      if (value != null) {
        merge[key] = value;
      }
    }
    if (Array.isArray(r.labels)) {
      merge.labels = r.labels.map((l) => l?.name).filter(Boolean);
    }
    if (Array.isArray(r.assignees)) {
      merge.assignees = r.assignees.map((u) => u?.login).filter(Boolean);
    }

    return out(m[1], m[2], Object.keys(merge).length ? [{ part: 'meta', merge }] : []);
  }
  if ((m = wp('/issues/(\\d+)/assignees').exec(path))) {
    return out(m[1], m[2], Array.isArray(r.assignees) ? [{ part: 'meta', merge: { assignees: r.assignees.map((u) => u?.login).filter(Boolean) } }] : []);
  }
  if ((m = wp('/issues/(\\d+)/labels(?:/[^/]+)?').exec(path))) {
    return out(m[1], m[2], Array.isArray(response) ? [{ part: 'meta', merge: { labels: response.map((l) => l?.name).filter(Boolean) } }] : []);
  }

  // A re-run, a branch removed: nothing in the answer to put on the item, only reads to confirm.
  return out(asked?.repo || '', asked?.number || 0);
}

function writeListOf(values, part) {
  return Array.isArray(values[part]) ? values[part] : [];
}

function writeSameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether what was read already says what an edit says. */
export function opReflected(values, op) {
  if (op.part === 'meta') {
    const meta = values.meta || {};

    if (op.merge) {
      return Object.entries(op.merge).every(([key, value]) => value === undefined || writeSameJson(meta[key], value));
    }
    if (op.without) {
      return Object.entries(op.without).every(([key, gone]) => !(meta[key] || []).some((x) => gone.includes(x)));
    }

    return true;
  }
  const list = writeListOf(values, op.part);

  if (op.add) {
    return list.some((e) => e.id === op.add.id || (op.match && e.path === op.match.path && e.body === op.match.body && !String(e.id).startsWith('posted-')));
  }
  if (op.replace) {
    return list.some((e) => e.id === op.replace.id && writeSameJson(e, op.replace));
  }
  if (op.remove != null) {
    return !list.some((e) => e.id === op.remove);
  }

  return true;
}

/** The parts' values with these edits made. Nothing given is changed in place. */
export function applyOps(values, ops) {
  const next = { ...values };

  for (const op of ops) {
    if (op.part === 'meta') {
      const meta = { ...(next.meta || {}) };

      if (op.merge) {
        for (const [key, value] of Object.entries(op.merge)) {
          if (value !== undefined) {
            meta[key] = value;
          }
        }
      }
      for (const [key, gone] of Object.entries(op.without || {})) {
        meta[key] = (meta[key] || []).filter((x) => !gone.includes(x));
      }
      next.meta = meta;
      continue;
    }
    const list = writeListOf(next, op.part);

    if (op.add) {
      // A stand-in for an id not known yet goes once the real entry is there.
      const there = list.some((e) => e.id === op.add.id || (op.match && e.path === op.match.path && e.body === op.match.body));

      next[op.part] = there ? list : [...list, op.add];
    } else if (op.replace) {
      next[op.part] = list.map((e) => (e.id === op.replace.id ? op.replace : e));
    } else if (op.remove != null) {
      next[op.part] = list.filter((e) => e.id !== op.remove);
    }
  }

  return next;
}

/**
 * What was read, with the writes made here that it does not show yet put back on it. `held` is
 * [{ op, at }]; what comes back is the values to assemble and the writes still worth holding -
 * those not yet reflected and not older than WRITE_HOLD_MS.
 */
export function withWrites(values, held, now = Date.now()) {
  // A read that says the item was updated at or after the write was made after it: its own fields
  // are what GitHub settled on, including anything changed since, and the write's are not held
  // over them. Two seconds either way for the two clocks.
  const updated = Date.parse(values.meta?.updatedAt || '') || 0;
  const still = (held || []).filter((h) => now - h.at < WRITE_HOLD_MS && !opReflected(values, h.op) &&
    !(h.op.part === 'meta' && updated && updated >= h.at - 2000));

  return { values: still.length ? applyOps(values, still.map((h) => h.op)) : values, held: still };
}

/**
 * Edits made ready for an item of this kind: a pull request's state is GitHub's uppercase one
 * (PART_FROM.meta) and an issue's lowercase, whichever endpoint answered.
 */
export function opsFor(kind, ops) {
  return ops.map((op) => (op.part === 'meta' && op.merge?.state
    ? { ...op, merge: { ...op.merge, state: kind === 'issue' ? String(op.merge.state).toLowerCase() : String(op.merge.state).toUpperCase() } }
    : op));
}

/**
 * An issue's detail with edits made: its `meta`, and its `comments` as the `discussion` part. The
 * comment count moves with what was added or taken away.
 */
export function applyToIssue(detail, ops) {
  const before = detail.comments || [];
  const values = applyOps({ meta: detail.meta, discussion: before }, opsFor('issue', ops));

  return {
    ...detail,
    meta:         values.meta,
    comments:     values.discussion,
    commentCount: Math.max(0, Number(detail.commentCount || 0) + values.discussion.length - before.length),
  };
}
