// What the pull request view shows, worked out from what dev-api and GitHub answer.
//
// Plain functions over plain data, so the node tests can load them: the view is a modal full of
// state and none of these needs any of it. Each is about one question the view has to answer the
// way GitHub's own page would - what state the pull request is in, who has reviewed it and how,
// whether it can be merged, what the checks say, and in what order everything was said - and the
// index that jumps between the comments.

/** The pull request's state as GitHub labels it: a draft is open, but it is the draft that matters. */
export function prState(meta = {}) {
  if (meta.merged) {
    return { label: 'merged', tone: 'merged' };
  }
  if (String(meta.state || '').toUpperCase() === 'CLOSED') {
    return { label: 'closed', tone: 'closed' };
  }
  if (meta.draft) {
    return { label: 'draft', tone: 'neutral' };
  }

  return { label: 'open', tone: 'open' };
}

const MERGEABILITY = {
  clean:     { label: 'Ready to merge', tone: 'done' },
  has_hooks: { label: 'Ready to merge', tone: 'done' },
  unstable:  { label: 'Mergeable, with checks failing', tone: 'attention' },
  blocked:   { label: 'Merging is blocked until the required reviews and checks pass', tone: 'attention' },
  behind:    { label: 'Behind the base branch', tone: 'attention' },
  dirty:     { label: 'Has conflicts with the base branch', tone: 'error' },
  draft:     { label: 'A draft cannot be merged', tone: 'muted' },
};

/**
 * Whether it can be merged, in GitHub's words for `mergeable_state`.
 *
 * Nothing for a pull request that is already merged or closed: the question is over. `unknown` is
 * GitHub still working it out, which it does lazily after a push.
 */
export function mergeability(meta = {}) {
  if (meta.merged || String(meta.state || '').toUpperCase() === 'CLOSED') {
    return null;
  }
  const known = MERGEABILITY[String(meta.mergeableState || '').toLowerCase()];

  if (known) {
    return known;
  }
  if (meta.mergeable === false) {
    return { label: 'Has conflicts with the base branch', tone: 'error' };
  }

  return { label: 'GitHub is still checking whether it can be merged', tone: 'muted' };
}

const REVIEW_WORDS = {
  APPROVED:          { label: 'approved', tone: 'done' },
  CHANGES_REQUESTED: { label: 'requested changes', tone: 'error' },
  COMMENTED:         { label: 'commented', tone: 'muted' },
  DISMISSED:         { label: 'review dismissed', tone: 'muted' },
  REQUESTED:         { label: 'review requested', tone: 'attention' },
};

/** How a review's state reads, as a label and a tone. */
export function reviewWords(state) {
  return REVIEW_WORDS[String(state || '').toUpperCase()] || { label: String(state || '').toLowerCase(), tone: 'muted' };
}

/**
 * Each reviewer once, with where they stand: their latest approval or request for changes, which
 * a later plain comment does not undo (GitHub's own rule), else that they commented; and anyone
 * asked who has not reviewed yet. A pending review is the viewer's unsent one and says nothing yet.
 */
export function reviewerStates(meta = {}, reviews = []) {
  const byWho = new Map();

  for (const r of [...reviews].sort((a, b) => (Date.parse(a.submittedAt || a.at || '') || 0) - (Date.parse(b.submittedAt || b.at || '') || 0))) {
    const who = r.author || '';
    const state = String(r.state || '').toUpperCase();

    if (!who || state === 'PENDING' || who === meta.author) {
      continue;
    }
    const was = byWho.get(who);
    // A comment after an approval or a change request leaves the verdict standing.
    const verdict = state === 'COMMENTED' && was && was.state !== 'COMMENTED' ? was.state : state;

    byWho.set(who, { login: who, state: verdict, at: r.submittedAt || r.at || '' });
  }
  for (const who of meta.reviewers || []) {
    if (!byWho.has(who)) {
      byWho.set(who, { login: who, state: 'REQUESTED', at: '' });
    } else {
      // Asked again after reviewing: GitHub shows them as waiting to be heard from.
      byWho.set(who, { ...byWho.get(who), requested: true });
    }
  }

  return [...byWho.values()].map((r) => ({ ...r, ...reviewWords(r.state) }));
}

/**
 * The checks on the head commit, failing first, then running, then the rest by name.
 *
 * `runs` is GitHub's check runs for the commit; the newest run of each name is the one that counts,
 * which is how GitHub's own checks box reads (a re-run replaces the old result rather than adding
 * to it).
 */
export function checkRows(runs = []) {
  const latest = new Map();

  for (const r of runs) {
    const at = r.completed_at || r.started_at || '';
    const was = latest.get(r.name);

    if (!was || at >= (was.completed_at || was.started_at || '')) {
      latest.set(r.name, r);
    }
  }
  const rank = (row) => (row.state === 'failing' ? 0 : row.state === 'running' ? 1 : row.state === 'passed' ? 2 : 3);

  return [...latest.values()].map((r) => {
    const conclusion = String(r.conclusion || '');
    const state = r.status !== 'completed' ? 'running' : ['failure', 'timed_out', 'startup_failure', 'action_required'].includes(conclusion) ? 'failing' : ['success', 'neutral'].includes(conclusion) ? 'passed' : 'skipped';

    return {
      id: r.id, name: String(r.name || 'check'), state, conclusion: conclusion || String(r.status || ''), url: r.html_url || r.details_url || '',
    };
  }).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/**
 * The replies drafted for the person that no thread holds (2026-11-26). A draft answering a comment in
 * a thread, or a comment under the pull request, is in that thread's card already (workspace-rail.ts
 * `threads`); one answering a review's own summary has no thread to be in, and was dropped from every
 * view and count - on #19956, the only draft there was. Those go under their review (`byReview`, by
 * GitHub's review id); one answering nothing on the pull request any more is `unplaced`, to be seen and
 * discarded. Each in the shape the cards draw a draft in.
 */
export function draftsBeyondThreads(replyDrafts = [], threads = [], reviews = []) {
  const held = new Set(threads.flatMap((c) => (c.drafts || []).map((d) => Number(d.id))));
  const reviewIds = new Set(reviews.map((r) => Number(r.id)).filter(Boolean));
  const byReview = new Map();
  const unplaced = [];

  for (const r of replyDrafts) {
    if (held.has(Number(r.id))) {
      continue;
    }
    const draft = {
      id: Number(r.id), inReplyTo: Number(r.in_reply_to), body: String(r.body || ''), who: r.author || 'agent', at: r.created_at || '', status: r.status === 'approved' ? 'approved' : 'pending',
    };

    if (reviewIds.has(draft.inReplyTo)) {
      byReview.set(draft.inReplyTo, [...(byReview.get(draft.inReplyTo) || []), draft]);
    } else {
      unplaced.push(draft);
    }
  }

  return { byReview, unplaced };
}

/** Resolved and outdated, by the id of the comment that starts each thread (dev-api's `/threads`). */
export function threadStates(threads = []) {
  const out = {};

  for (const t of threads) {
    if (t && t.commentId != null) {
      out[t.commentId] = { resolved: !!t.resolved, outdated: !!t.outdated };
    }
  }

  return out;
}

const at = (iso) => Date.parse(iso || '') || 0;

/**
 * Everything said on the pull request, in the order it was said, as GitHub's conversation tab has
 * it: each comment under the pull request, each review with its verdict and its words and the threads
 * it started under it, the threads no review holds, and the commits pushed between them, a run of
 * them together.
 *
 * `threads` are the rail's thread cards (workspace-rail.ts `threads`): a review thread or a comment
 * on the conversation, each with its messages. `comments` are the store's review comments, which say
 * who started each thread and when - which review it was started in (reviewStartedRoots). A review
 * is drawn when it said something or started a thread; a plain "commented" with neither is the
 * review behind a reply, and the reply is in its thread already.
 */
export function timeline({
  threads = [], reviews = [], commits = [], author = '', comments = [], events = [], reviewDrafts = new Map(),
} = {}) {
  const items = [];
  const byId = new Map(threads.map((c) => [Number(c.id), c]));
  const held = new Set();

  for (const r of reviews) {
    const state = String(r.state || '').toUpperCase();
    const body = String(r.body || '').trim();

    if (state === 'PENDING') {
      continue;
    }
    const own = reviewStartedRoots(r, reviews, comments).map((id) => byId.get(id)).filter(Boolean);
    const drafts = reviewDrafts.get(Number(r.id)) || [];

    if (state === 'COMMENTED' && !body && !own.length && !drafts.length) {
      continue;
    }
    own.forEach((c) => held.add(Number(c.id)));
    items.push({
      kind: 'review', key: `r:${ r.id }`, at: r.submittedAt || '', review: { ...r, body, ...reviewWords(state), author: r.author || '', byAuthor: !!author && r.author === author }, threads: own, drafts,
    });
  }
  for (const c of threads) {
    const first = (c.thread || [])[0];

    if (!held.has(Number(c.id))) {
      items.push({ kind: 'thread', key: `t:${ c.id }`, at: first?.at || c.at || '', thread: c });
    }
  }
  for (const c of commits) {
    items.push({ kind: 'commit', key: `c:${ c.sha }`, at: c.date || '', commit: c });
  }
  for (const e of events) {
    const said = eventWords(e);

    if (said) {
      items.push({ kind: 'event', key: `e:${ e.id }`, at: e.created_at || '', event: { who: e.actor?.login || '', what: said } });
    }
  }
  // A thread's first comment is stamped a second before the review it is in: the review goes first.
  const rank = { review: 0, thread: 1, commit: 2, event: 3 };

  items.sort((a, b) => at(a.at) - at(b.at) || rank[a.kind] - rank[b.kind]);

  // Commits next to each other are one entry, as "added 3 commits" is on GitHub.
  const out = [];

  for (const item of items) {
    const last = out[out.length - 1];

    if (item.kind === 'commit' && last?.kind === 'commits') {
      last.commits.push(item.commit);
    } else if (item.kind === 'commit') {
      out.push({
        kind: 'commits', key: item.key, at: item.at, commits: [item.commit],
      });
    } else if (item.kind === 'event' && last?.kind === 'events') {
      last.events.push({ ...item.event, at: item.at });
    } else if (item.kind === 'event') {
      out.push({
        kind: 'events', key: item.key, at: item.at, events: [{ ...item.event, at: item.at }],
      });
    } else {
      out.push(item);
    }
  }

  return out;
}

/**
 * What one of GitHub's pull request events says, as its page says it; '' for an event it does not
 * draw (subscribed, mentioned, the commits and comments the timeline has already).
 */
export function eventWords(e = {}) {
  const who = (u) => u?.login || u?.name || 'somebody';
  const words = {
    review_requested:        () => `requested a review from ${ e.requested_reviewer ? who(e.requested_reviewer) : `the ${ e.requested_team?.name || 'team' } team` }`,
    review_request_removed:  () => `removed the request for a review from ${ e.requested_reviewer ? who(e.requested_reviewer) : `the ${ e.requested_team?.name || 'team' } team` }`,
    ready_for_review:        () => 'marked this pull request as ready for review',
    convert_to_draft:        () => 'marked this pull request as a draft',
    head_ref_force_pushed:   () => 'force-pushed the branch',
    head_ref_deleted:        () => 'deleted the branch',
    head_ref_restored:       () => 'restored the branch',
    base_ref_changed:        () => 'changed the base branch',
    assigned:                () => `assigned ${ who(e.assignee) }`,
    unassigned:              () => `unassigned ${ who(e.assignee) }`,
    milestoned:              () => `added this to the ${ e.milestone?.title || '' } milestone`,
    demilestoned:            () => `removed this from the ${ e.milestone?.title || '' } milestone`,
    labeled:                 () => `added the ${ e.label?.name || '' } label`,
    unlabeled:               () => `removed the ${ e.label?.name || '' } label`,
    renamed:                 () => `changed the title from "${ e.rename?.from || '' }" to "${ e.rename?.to || '' }"`,
    closed:                  () => 'closed this pull request',
    reopened:                () => 'reopened this pull request',
    merged:                  () => 'merged this pull request',
    review_dismissed:        () => 'dismissed a review',
    auto_merge_enabled:      () => 'turned auto-merge on',
    auto_merge_disabled:     () => 'turned auto-merge off',
  }[e.event];

  return words ? words() : '';
}

/**
 * The index of every comment: each thread on the diff, each comment under the pull request, and
 * each of the person's own comments not yet submitted - with what makes it worth finding.
 *
 * `unresolved` is a review thread nobody has resolved (a comment under the pull request cannot be
 * resolved, so it is never in that list). `pending` is anything of the person's that GitHub has not
 * published: a local comment, a comment in their unsubmitted GitHub review, or a reply an agent
 * drafted for them. The order is the timeline's for the threads, then the local comments in the
 * order they were filed, so the list reads like the page.
 */
export function indexEntries({
  threads = [], states = {}, local = [], reviews = [], reviewDrafts = new Map(), unplaced = [],
} = {}) {
  // The words, not the markup: an attachment marker or a picture is not something to read in a list.
  const flat = (text) => String(text || '')
    .replace(/\[\[attach:[^\]]*\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  const out = [];

  for (const c of [...threads].sort((a, b) => at((a.thread || [])[0]?.at || a.at) - at((b.thread || [])[0]?.at || b.at))) {
    const discussion = c.where === 'discussion';
    const state = states[c.id] || null;
    const drafts = c.drafts || [];
    const first = (c.thread || [])[0] || {};

    out.push({
      key:        `t:${ c.id }`,
      kind:       discussion ? 'discussion' : 'thread',
      where:      discussion ? 'Conversation' : c.where,
      // A file and a line, drawn as a path (UiPath keeps the name and line when room runs out); none for a comment under the PR.
      path:       discussion ? '' : c.where,
      who:        first.who || c.who || '',
      preview:    flat(first.body || c.body),
      messages:   (c.thread || []).length,
      at:         first.at || c.at || '',
      resolved:   !!state?.resolved,
      outdated:   !!state?.outdated,
      unresolved: !discussion && !state?.resolved,
      pending:    !!c.pending || drafts.length > 0,
      drafts:     drafts.length,
      draftsGood: drafts.filter((d) => d.status === 'approved').length,
      // The thread's last word, for "Since your review" (Next up, 2026-11-27).
      lastAt:     (c.thread || []).slice(-1)[0]?.at || first.at || c.at || '',
      lastWho:    (c.thread || []).slice(-1)[0]?.who || first.who || c.who || '',
    });
  }
  for (const r of reviews) {
    const drafts = reviewDrafts.get(Number(r.id)) || [];

    if (drafts.length) {
      out.push({
        key:        `r:${ r.id }`,
        kind:       'review',
        where:      `${ r.author || 'Somebody' }'s review`,
        path:       '',
        who:        drafts[0].who,
        preview:    flat(drafts[0].body),
        messages:   1,
        at:         r.submittedAt || '',
        resolved:   false,
        outdated:   false,
        unresolved: false,
        pending:    true,
        drafts:     drafts.length,
        draftsGood: drafts.filter((d) => d.status === 'approved').length,
      });
    }
  }
  for (const d of unplaced) {
    out.push({
      key: `u:${ d.id }`, kind: 'draft', where: 'A reply to nothing here now', path: '', who: d.who, preview: flat(d.body), messages: 1, at: d.at, resolved: false, outdated: false, unresolved: false, pending: true, drafts: 1, draftsGood: d.status === 'approved' ? 1 : 0,
    });
  }
  for (const c of local) {
    out.push({
      key:        `l:${ c.id }`,
      kind:       'local',
      where:      c.path ? `${ c.path }${ c.line ? `:${ c.line }` : '' }` : 'Review summary',
      path:       c.path ? `${ c.path }${ c.line ? `:${ c.line }` : '' }` : '',
      who:        c.author === 'you' || !c.author ? 'you' : c.author,
      preview:    flat(c.body),
      messages:   1,
      at:         c.created_at || '',
      resolved:   false,
      outdated:   false,
      unresolved: false,
      pending:    true,
      status:     c.status === 'approved' ? 'approved' : 'pending',
    });
  }

  return out;
}

/** The entries one filter keeps: `all`, `unresolved` or `pending`. */
export function filterEntries(entries, filter = 'all', since = null) {
  if (filter === 'unresolved') {
    return entries.filter((e) => e.unresolved);
  }
  if (filter === 'pending') {
    return entries.filter((e) => e.pending);
  }
  if (filter === 'since-review') {
    return saidSinceReview(entries, since);
  }

  return entries;
}

// ── Since your last review (Next up's findings modal, 2026-11-27) ──

/**
 * Where the person's last review of a pull request stands: when it was submitted, the commit it was
 * of when that is known, and the commits pushed after it. The commits after `commitId` when the review
 * names one, else those dated after the review: what "the code since your review" is.
 */
export function sinceReviewOf({ reviews = [], commits = [], viewer = '' } = {}) {
  const me = String(viewer || '').toLowerCase();
  const mine = reviews.filter((r) => me && String(r.author || '').toLowerCase() === me && (r.submittedAt || r.submitted_at))
    .sort((a, b) => at(a.submittedAt || a.submitted_at) - at(b.submittedAt || b.submitted_at)).pop();

  if (!mine) {
    return null;
  }
  const when = mine.submittedAt || mine.submitted_at;
  const commitId = String(mine.commitId || mine.commit_id || '');
  const index = commitId ? commits.findIndex((c) => c.sha === commitId) : -1;
  const after = index >= 0 ? commits.slice(index + 1) : commits.filter((c) => at(c.date || c.at) > at(when));

  return { at: when, commitId, viewer: me, shas: after.map((c) => c.sha) };
}

/** The index entries somebody other than the person added to after their last review: "Since your review". */
export function saidSinceReview(entries, since) {
  if (!since?.at) {
    return [];
  }

  return entries.filter((e) => ['thread', 'discussion'].includes(e.kind) && at(e.lastAt || e.at) > at(since.at) &&
    String(e.lastWho || e.who || '').toLowerCase() !== since.viewer);
}

// ── end of since your last review ──

/**
 * The entry after (or before, `step` -1) the current one, wrapping round; the first when nothing is
 * current. What the keyboard's next and previous walk.
 */
export function stepEntry(entries, currentKey, step = 1) {
  if (!entries.length) {
    return null;
  }
  const here = entries.findIndex((e) => e.key === currentKey);

  if (here < 0) {
    return step > 0 ? entries[0] : entries[entries.length - 1];
  }

  return entries[(here + step + entries.length) % entries.length];
}

/**
 * The discussions with an agent this pull request has had, found by their conversations' titles.
 *
 * Which discussions are open is kept (open-discussions.ts); one that was closed is not, but its
 * conversation is still in the workspace, named for what it is about (CommentDiscussion's `title`):
 * `Discuss comment #<your comment>`, `Discuss thread #<thread>`, `Discuss reply #<your pending reply>`,
 * `Discuss draft #<drafted reply>`. Each comes back as the key its discussion is open under (`key`, as
 * the view and the rail keep it), the index entry it belongs to (`anchor`), and where that is.
 * A title naming nothing on this pull request is someone else's and left out.
 */
export function discussionsFound(conversations = [], { threads = [], local = [] } = {}) {
  const out = [];
  const seen = new Set();

  for (const conversation of conversations) {
    const m = /^Discuss (comment|thread|reply|draft) #(\d+)$/.exec(String(conversation?.title || ''));

    if (!m) {
      continue;
    }
    const [, kind, raw] = m;
    const id = Number(raw);
    let found = null;

    if (kind === 'comment') {
      const c = local.find((x) => Number(x.id) === id);

      found = c && {
        key: String(id), anchor: `l:${ id }`, where: c.path ? `${ c.path }${ c.line ? `:${ c.line }` : '' }` : 'Review summary', path: c.path ? `${ c.path }${ c.line ? `:${ c.line }` : '' }` : '', kind: 'comment',
      };
    } else {
      const t = threads.find((x) => (kind === 'thread' && Number(x.id) === id) ||
        (kind === 'reply' && (x.thread || []).some((msg) => Number(msg.id) === id)) ||
        (kind === 'draft' && (x.drafts || []).some((d) => Number(d.id) === id)));

      found = t && {
        key: kind === 'draft' ? `rd${ id }` : `gh${ id }`, anchor: `t:${ t.id }`, where: `${ t.where === 'discussion' ? 'Conversation' : t.where } · ${ kind }`, path: t.where === 'discussion' ? '' : t.where, kind,
      };
    }
    if (found && !seen.has(found.key)) {
      seen.add(found.key);
      out.push({ ...found, conversation: conversation.id || '' });
    }
  }

  return out;
}

/**
 * The threads one review started: the first comments of threads among its inline comments. A
 * comment that says which review it was in (`reviewId`, GitHub's pull_request_review_id) is taken
 * at its word; one that does not is placed by time, as reviewThreadRoots does.
 */
export function reviewStartedRoots(review, reviews = [], comments = []) {
  if (comments.some((c) => c.reviewId)) {
    return comments.filter((c) => !c.inReplyTo && Number(c.reviewId) === Number(review?.id)).map((c) => Number(c.id));
  }
  const roots = new Set(comments.filter((c) => !c.inReplyTo).map((c) => Number(c.id)));
  const own = new Set(comments.filter((c) => !c.inReplyTo && c.author === review?.author).map((c) => Number(c.id)));

  return reviewThreadRoots(review, reviews, comments).filter((id) => roots.has(id) && own.has(id) && inWindow(review, reviews, comments.find((c) => Number(c.id) === id)));
}

function inWindow(review, reviews, comment) {
  const t = Date.parse(comment?.createdAt || '') || 0;
  const end = Date.parse(review?.submittedAt || '') || 0;
  const start = Math.max(0, ...reviews
    .filter((r) => r.author === review?.author && (Date.parse(r.submittedAt || '') || 0) < end)
    .map((r) => Date.parse(r.submittedAt || '') || 0));

  return t > start && t <= end + 2000;
}

/**
 * The threads one review started or answered in: the first comment of each thread its inline
 * comments are in.
 *
 * The store keeps no review id on a comment, but GitHub allows one pending review per person per pull
 * request, so every inline comment someone wrote between their previous review and this one was
 * written in this one: it is drafted into the pending review and goes out when the review is
 * submitted. (Measured on rancher/dashboard#19878: each comment's time is at or a second before its
 * review's.) A reply counts too, and brings the thread it is in. A comment still pending is in no
 * submitted review yet.
 */
export function reviewThreadRoots(review, reviews = [], comments = []) {
  const byId = new Map(comments.map((c) => [Number(c.id), c]));
  const rootOf = (c) => {
    let cur = c;

    for (let i = 0; i < 50 && cur.inReplyTo && byId.has(Number(cur.inReplyTo)); i++) {
      cur = byId.get(Number(cur.inReplyTo));
    }

    return cur;
  };

  // GitHub's own word for which review a comment was in, where the comments carry it.
  if (comments.some((c) => c.reviewId)) {
    return [...new Set(comments.filter((c) => Number(c.reviewId) === Number(review?.id)).map((c) => Number(rootOf(c).id)))];
  }
  const who = review?.author || '';
  const at = Date.parse(review?.submittedAt || '') || 0;

  if (!who || !at) {
    return [];
  }
  const before = Math.max(0, ...reviews
    .filter((r) => r.author === who && (Date.parse(r.submittedAt || '') || 0) < at)
    .map((r) => Date.parse(r.submittedAt || '') || 0));
  const out = [];

  for (const c of comments) {
    const t = Date.parse(c.createdAt || '') || 0;

    // Two seconds' grace after the review: GitHub stamps the two in the same request.
    if (c.author === who && !c.pending && t > before && t <= at + 2000) {
      const root = Number(rootOf(c).id);

      if (!out.includes(root)) {
        out.push(root);
      }
    }
  }

  return out;
}
