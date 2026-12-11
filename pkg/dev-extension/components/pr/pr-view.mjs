// What the pull request view shows, worked out from what dev-api and GitHub answer.
//
// Plain functions over plain data, so the node tests can load them: the view is a modal full of
// state and none of these needs any of it. Each is about one question the view has to answer the
// way GitHub's own page would - what state the pull request is in, who has reviewed it and how,
// whether it can be merged, what the checks say, and in what order everything was said - and the
// conversation's feed, with what each entry counts under and whether it is drawn whole or folded.
import { isBot } from '../../stage-derive.mjs';
import { actionApplies, ciStateOf } from '../../action-applies.mjs';
import { docsWorkCodeRepoOf } from '../../docs-work.mjs';
import { replyEffect, bothEffect, postEffect } from '../../review-post.mjs';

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

/** Resolved, outdated and who resolved it ('' when unknown), by the id of the comment that starts each thread (dev-api's `/threads`). */
export function threadStates(threads = []) {
  const out = {};

  for (const t of threads) {
    if (t && t.commentId != null) {
      out[t.commentId] = { resolved: !!t.resolved, outdated: !!t.outdated, resolvedBy: t.resolvedBy || '' };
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
      items.push({
        kind: 'event', key: `e:${ e.id }`, at: e.created_at || '', event: { who: e.actor?.login || '', what: said, type: String(e.event || ''), subject: e.requested_reviewer?.login || e.requested_team?.name || '' },
      });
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
 * The tracker's open discussions that start collapsed to their one row (pr-modal design §5.4, §5.6): each one open
 * (`open`, by the key it is open under: a finding's id, `rd<id>`, `gh<id>`), except one asking the person something or
 * holding an answer they have not read (`marks` by the same key, 'asks' or 'new'), and one opened here by a press or
 * named by a link (`opened`). Remembered as open is not reason enough to draw a whole conversation on every visit.
 */
export function collapsedDiscussions(open = {}, { marks = {}, opened = {} } = {}) {
  return Object.fromEntries(Object.entries(open).filter(([key, on]) => on && !opened[key] && !marks[key]).map(([key]) => [key, true]));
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

// ── The pull request view's layout (pr-modal design, 2026-11-27) ──
//
// What the view says before anything is opened: one sentence that names what blocks the merge, one split button
// whose face is the most likely next press, and a conversation whose settled parts fold to a row each. Each is a
// pure function of a `state` the view composes from what it has read, so the node tests hold the rules.

const ms = (iso) => Date.parse(iso || '') || 0;

/** "3 d ago", "1 h ago", "5 min ago", "just now": how long ago, in the sentence's words. */
export function agoWords(iso, now = Date.now()) {
  const short = ageShort(iso, now);

  return !short ? '' : short === 'now' ? 'just now' : `${ short } ago`;
}

/** "36 d", "3 h", "5 min", "now": an age at a row's right end. '' with no time. */
export function ageShort(iso, now = Date.now()) {
  const t = ms(iso);

  if (!t) {
    return '';
  }
  const s = Math.max(0, Math.round((now - t) / 1000));

  if (s < 60) {
    return 'now';
  }
  if (s < 3600) {
    return `${ Math.floor(s / 60) } min`;
  }
  if (s < 86400) {
    return `${ Math.floor(s / 3600) } h`;
  }

  return `${ Math.floor(s / 86400) } d`;
}

/** "@a", "@a and @b", "@a, @b and @c"; the viewer reads "you". */
export function people(logins = [], viewer = '') {
  const named = logins.map((l) => (viewer && String(l).toLowerCase() === String(viewer).toLowerCase() ? 'you' : `@${ l }`));

  if (named.length <= 1) {
    return named.join('');
  }

  return `${ named.slice(0, -1).join(', ') } and ${ named[named.length - 1] }`;
}

const plural = (n, one, many = `${ one }s`) => `${ n } ${ n === 1 ? one : many }`;

/** Whether GitHub says the branch conflicts with its base. */
function conflicted(meta = {}) {
  return String(meta.mergeableState || '').toLowerCase() === 'dirty' || meta.mergeable === false;
}

function closedOrMerged(meta = {}) {
  return !!meta.merged || String(meta.state || '').toUpperCase() === 'CLOSED';
}

/** Merged or closed, said the same way on anybody's pull request. */
function endLead(state) {
  const m = state.meta || {};

  if (m.merged) {
    const when = agoWords(m.mergedAt || state.mergedAt || '', state.now);

    return { tone: 'accent', lead: `Merged${ state.mergedBy ? ` by @${ state.mergedBy }` : '' }${ when ? ` ${ when }` : '' }.` };
  }

  return { tone: 'muted', lead: 'Closed without merging.' };
}

/** Who has approved, from GitHub's list and the reviewers' own latest verdicts, the viewer left out where asked. */
function approvers(state, withoutViewer = false) {
  const me = String(state.viewer || '').toLowerCase();
  const all = [...new Set([...(state.meta?.approvedBy || []), ...(state.reviewers || []).filter((r) => r.state === 'APPROVED').map((r) => r.login)])];

  return withoutViewer ? all.filter((l) => String(l).toLowerCase() !== me) : all;
}

/** Everyone asked to review now: requested and not reviewed yet, or reviewed and asked again. */
export function requestedNow(reviewers = []) {
  return reviewers.filter((r) => r.state === 'REQUESTED' || r.requested);
}

/** Who can be asked again: their latest verdict is changes requested, commented or dismissed, and nobody is asking them now. */
export function rerequestEligible(reviewers = [], author = '') {
  return reviewers.filter((r) => r.login !== author && ['CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED'].includes(r.state) && !r.requested).map((r) => r.login);
}

function ownLead(state) {
  const m = state.meta || {};
  const reviewers = state.reviewers || [];

  if (closedOrMerged(m)) {
    return endLead(state);
  }
  if (m.draft) {
    return { tone: 'muted', lead: 'Draft: nobody is asked to look yet.' };
  }
  if (conflicted(m)) {
    return { tone: 'error', lead: `Conflicts with ${ m.baseRef || 'the base branch' }.` };
  }
  const standing = reviewers.filter((r) => r.state === 'CHANGES_REQUESTED' && !r.requested).map((r) => r.login);

  if (standing.length) {
    return { tone: 'error', lead: `Changes requested by ${ people(standing, state.viewer) }.` };
  }
  const asked = requestedNow(reviewers);
  const approved = approvers(state);

  if (!asked.length && !approved.length) {
    const dismissed = reviewers.filter((r) => r.state === 'DISMISSED').map((r) => r.login);
    const commented = reviewers.filter((r) => r.state === 'COMMENTED').map((r) => r.login);

    if (dismissed.length) {
      const whose = dismissed.map((l) => `@${ l }'s`);
      const said = whose.length === 1 ? `${ whose[0] } review was dismissed` : `${ whose.slice(0, -1).join(', ') } and ${ whose[whose.length - 1] } reviews were dismissed`;

      return { tone: 'attention', lead: `Nobody is asked to review: ${ said }.` };
    }
    if (commented.length) {
      return { tone: 'attention', lead: `Nobody is asked to review: ${ people(commented, state.viewer) } commented.` };
    }

    return { tone: 'attention', lead: 'Nobody is asked to review yet.' };
  }
  if (asked.length) {
    const again = asked.filter((r) => r.requested);
    const at = (login) => state.requestedAt?.[login] || '';

    if (asked.length === 1) {
      const one = asked[0];
      const when = agoWords(at(one.login), state.now);

      if (one.requested) {
        return { tone: 'muted', lead: `Waiting on ${ people([one.login], state.viewer) }, asked again${ when ? ` ${ when }` : '' }.` };
      }

      return { tone: 'muted', lead: `Waiting on ${ people([one.login], state.viewer) }${ when ? `, requested ${ when }` : '' }.` };
    }
    if (again.length === asked.length) {
      const when = agoWords(asked.map((r) => at(r.login)).sort().pop(), state.now);

      return { tone: 'muted', lead: `Waiting on ${ people(asked.map((r) => r.login), state.viewer) }, asked again${ when ? ` ${ when }` : '' }.` };
    }

    return { tone: 'muted', lead: `Waiting on ${ people(asked.map((r) => r.login), state.viewer) }.` };
  }
  const by = `Approved by ${ people(approved, state.viewer) }.`;
  const merge = String(m.mergeableState || '').toLowerCase();

  if (merge === 'clean' || merge === 'has_hooks') {
    return { tone: 'done', lead: `${ by } Ready to merge.` };
  }
  if (merge === 'behind') {
    return { tone: 'attention', lead: `${ by } Behind ${ m.baseRef || 'the base branch' }.` };
  }

  return { tone: 'done', lead: by };
}

const MY_VERDICT = {
  CHANGES_REQUESTED: 'You asked for changes',
  APPROVED:          'You approved',
  COMMENTED:         'You commented',
  DISMISSED:         'Your review was dismissed',
};

function reviewerLead(state) {
  const m = state.meta || {};

  if (closedOrMerged(m)) {
    return endLead(state);
  }
  const newCommits = state.since?.shas?.length || 0;

  if (state.myReview && newCommits) {
    return { tone: 'attention', lead: `${ plural(newCommits, 'commit') } since your review.` };
  }
  const me = String(state.viewer || '').toLowerCase();
  const asked = !!me && (m.reviewers || []).some((l) => String(l).toLowerCase() === me);

  if (asked && (!state.myReview || (state.reviewers || []).some((r) => String(r.login).toLowerCase() === me && r.requested))) {
    return { tone: 'attention', lead: 'Your review is requested.' };
  }
  if (state.myReview) {
    const when = agoWords(state.myReview.at, state.now);

    return { tone: 'muted', lead: `${ MY_VERDICT[state.myReview.state] || 'You reviewed it' }${ when ? ` ${ when }` : '' }.` };
  }

  return { tone: 'muted', lead: 'You haven\'t reviewed it.' };
}

/** The checks clause: failing, else running, else nothing (the word "checks" is never said of green ones). */
function checksClause(ci = {}) {
  if (ci.failing) {
    return { text: `${ plural(ci.failing, 'check') } failing`, tone: 'error', to: 'checks' };
  }
  if (ci.pending) {
    return { text: `${ plural(ci.pending, 'check') } running`, tone: 'muted', to: 'checks' };
  }

  return null;
}

/**
 * A reviewer's clause about their threads and who mentioned them, in the Conversation walk's Yours numbers
 * (walk.mjs yoursHeadline), so the header and the walk give one answer. The person's threads come first, counted
 * only by what happened in them: "Your 3 threads: 1 replied, 2 code changed", "Your thread: replied", or "...:
 * nothing new", or, when something Yours counts from could not be read (`unread`), "...: no replies", which is all
 * that is known. A mention is somebody else's comment, said after them by who made it, as the head row names who
 * replied: ", and dev mentioned you", "... and a and b mentioned you", "... and 3 people mentioned you", or alone
 * where the person has no thread. `yours` is `{ mine, count, summary, mentionedBy, unread }`; none before their
 * first review, while Yours is read (`count` null), or where Yours is not offered (`yours` null). It links to Yours,
 * and asks for attention while Yours has anything in it.
 */
function yoursClause(yours) {
  if (!yours || yours.count == null) {
    return null;
  }
  const who = yours.mentionedBy || [];
  const mention = !who.length ? '' : `${ who.length > 2 ? `${ who.length } people` : who.join(' and ') } mentioned you`;
  // One thread can only have one of anything, so it is said without the count: "Your thread: replied".
  const whose = yours.mine === 1 ? 'Your thread' : `Your ${ yours.mine } threads`;
  const said = yours.mine === 1 ? String(yours.summary || '').replace(/^1 /, '') : yours.summary;
  const mine = !yours.mine ? '' : `${ whose }: ${ yours.count ? said : yours.unread ? 'no replies' : 'nothing new' }`;

  if (!mine && !mention) {
    return null;
  }

  return { text: mine && mention ? `${ mine }, and ${ mention }` : mine || mention, tone: yours.count || who.length ? 'attention' : 'muted', to: 'yours' };
}

/**
 * The one sentence under the title that names what blocks the merge, and who (pr-modal design §4.1): a lead, with
 * its dot's tone, and at most two clauses, each a place in the view (`to`: checks, needs-you, yours, description,
 * agent) or none. `state` is what the view has read:
 * `{ own, viewer, meta, reviewers (reviewerStates), requestedAt { login: iso }, mergedBy, since (sinceReviewOf),
 * myReview { state, at }, threads { open, waitOnYou }, yours { mine, count, summary, mentionedBy, unread } (yoursClause),
 * checklist { ticked, total }, runFailed, now }`.
 */
export function prStatusLine(state = {}) {
  const m = state.meta || {};
  const head = state.own ? ownLead(state) : reviewerLead(state);
  const clauses = [];

  if (!closedOrMerged(m)) {
    const t = state.threads || {};
    const checks = checksClause(m.ci || {});

    if (state.own) {
      if (checks) {
        clauses.push(checks);
      }
      if (t.open) {
        clauses.push(t.waitOnYou ? { text: `${ plural(t.open, 'open thread') }, ${ t.waitOnYou } wait${ t.waitOnYou === 1 ? 's' : '' } on you`, tone: 'attention', to: 'needs-you' } : { text: `${ plural(t.open, 'open thread') }, all answered by you`, tone: 'muted', to: 'needs-you' });
      }
      const list = state.checklist || {};

      if (list.total && list.ticked < list.total) {
        clauses.push({ text: `Checklist ${ list.ticked }/${ list.total }`, tone: 'attention', to: 'description' });
      }
    } else {
      const yours = yoursClause(state.yours);

      if (yours) {
        clauses.push(yours);
      }
      if (checks) {
        clauses.push(checks);
      }
      const others = approvers(state, true);

      if (others.length) {
        clauses.push({ text: `Approved by ${ people(others, state.viewer) }`, tone: 'done', to: '' });
      }
      if (state.runFailed) {
        clauses.push({ text: 'The agent\'s review failed', tone: 'error', to: 'agent' });
      }
    }
  }

  return { ...head, clauses: clauses.slice(0, 2) };
}

const GITHUB = 'icon-external-link';

/** A face that leaves for GitHub: no "…", the external glyph, secondary. */
function away(id, label, href) {
  return {
    id, label, variant: 'secondary', external: true, href,
  };
}

function toGo(tally) {
  return tally ? tally.all - tally.good : 0;
}

/**
 * What the view has read, as the facts the one rule of what makes sense now reads (action-applies.mjs), so this header
 * and the workspace's actions row offer the same things. Checks not counted read as none, as they always have here.
 */
export function viewFacts(state) {
  const m = state.meta || {};
  const reviewers = state.reviewers || [];

  return {
    open:       !closedOrMerged(m),
    ci:         ciStateOf(m.ci ?? null),
    cancelled:  Number(m.ci?.cancelled) || 0,
    draft:      !!m.draft,
    approved:   approvers(state).length > 0,
    merge:      String(m.mergeableState || '').toLowerCase(),
    asked:      requestedNow(reviewers).length,
    again:      (state.eligible || []).length,
    feedback:   (Number(state.needsYou) || 0) + reviewers.filter((r) => r.state === 'CHANGES_REQUESTED').length,
    findings:   state.findings?.all || 0,
    replies:    state.replies?.all || 0,
    reviewed:   !!state.myReview,
    newCommits: state.since?.shas?.length || 0,
    running:    !!state.runActive,
    own:        !!state.own,
    docsPr:     !!docsWorkCodeRepoOf(state.repo),
  };
}

/**
 * The header's split button's face: the one most likely press (pr-modal design §3.2), the first matching row wins.
 * `{ id, label, variant, external, href? }`; `variant` is primary when the press writes or decides, secondary when it
 * goes somewhere. `state` is prStatusLine's, plus
 * `{ hosted, replies (repliesTally, gone drafts counted to go), findings (findingsTally), needsYou, eligible,
 * everReviewed, myReview, runActive, runShown, runExists, findingAfterNewCommits, githubPending, filed }`.
 */
export function prFace(state = {}) {
  const face = faceOf(state);

  // One filled button at a time (§3.1): while a staged item is still to go, its Mark good is the filled one, so a
  // face that writes ("See the new commits" over a finding filed before the new commits) is drawn secondary until
  // the items are gone through.
  return face.variant === 'primary' && (toGo(state.findings) || toGo(state.replies)) ? { ...face, variant: 'secondary' } : face;
}

/**
 * "Review 3 findings and 2 replies": what the Conversation tab's boxes still have to go, findings and drafted
 * replies together, since they are gone through in one walk (2026-12-05).
 */
function goThroughWords(findings, replies) {
  const parts = [
    toGo(findings) ? plural(toGo(findings), 'finding') : '',
    toGo(replies) ? plural(toGo(replies), 'reply', 'replies') : '',
  ].filter(Boolean);

  return `Review ${ parts.join(' and ') }`;
}

function faceOf(state) {
  const m = state.meta || {};
  const url = m.url || '';
  const ci = m.ci || {};
  const facts = viewFacts(state);
  const can = (id) => actionApplies(id, facts);
  const github = away('open-github', 'Open on GitHub', url);
  const otherwise = state.githubPending ? away('finish-github', 'Finish on GitHub', `${ url }/files`) : github;
  const replies = state.replies;
  const findings = state.findings;
  const repliesFace = () => {
    if (replies && toGo(replies)) {
      return { id: 'go-replies', label: goThroughWords(findings, replies), variant: 'secondary', external: false };
    }
    if (replies?.all) {
      return {
        id: 'send-replies', label: `Send ${ plural(replies.all, 'reply', 'replies') }`, variant: 'primary', external: false, description: replyEffect(replies.all),
      };
    }

    return null;
  };

  if (closedOrMerged(m)) {
    return github;
  }
  if (state.own) {
    const reply = repliesFace();

    if (reply) {
      return reply;
    }
    // A draft whose checks have not passed is not ready: what to do about its CI comes first (action-applies.mjs).
    if (m.draft && can('mark-ready')) {
      return { id: 'ready', label: 'Mark ready for review', variant: 'primary', external: false };
    }
    if (conflicted(m)) {
      return away('conflicts', 'Resolve conflicts on GitHub', `${ url }/conflicts`);
    }
    if (ci.failing) {
      return { id: 'see-checks', label: ci.failing === 1 ? 'See the failing check' : 'See failing checks', variant: 'secondary', external: false };
    }
    if (state.needsYou) {
      return { id: 'read-feedback', label: 'Read the feedback', variant: 'secondary', external: false };
    }
    const asked = requestedNow(state.reviewers || []).length;

    if (can('rerequest') && !asked) {
      return { id: 'rerequest', label: 'Re-request review…', variant: 'primary', external: false };
    }
    if (!asked && !state.everReviewed) {
      return { id: 'request-reviewers', label: 'Request reviewers…', variant: 'primary', external: false };
    }
    if (can('merge')) {
      return { id: 'merge', label: 'Squash and merge', variant: 'primary', external: false };
    }
    if (facts.approved && can('update-branch')) {
      return away('update-branch', 'Update branch on GitHub', url);
    }

    return otherwise;
  }
  if (state.runActive) {
    return { id: state.runShown ? 'hide-agent' : 'show-agent', label: state.runShown ? 'Hide the agent' : 'Show the agent', variant: 'secondary', external: false };
  }
  if (state.myReview && state.since?.shas?.length && !state.findingAfterNewCommits) {
    // Both read as Next up's card does; in a workspace the press still runs the rail's review of the new commits.
    return state.hosted ? { id: 'review-new-commits', label: 'See the new commits', variant: 'primary', external: false } : { id: 'see-new-commits', label: 'See the new commits', variant: 'secondary', external: false };
  }
  // Until every finding and every drafted reply is marked good, going through them (the person, 2026-12-05: "mark
  // everything good before submitting"); then posting.
  if (toGo(findings) || (findings?.all && toGo(replies))) {
    return {
      id: toGo(findings) ? 'go-findings' : 'go-replies', label: goThroughWords(findings, replies), variant: 'secondary', external: false,
    };
  }
  if (findings?.all) {
    // It names the verdict it posts with, which the caret then leaves out (the person, 2026-12-05: "There's no ask for
    // changes open in the tab even when I marked comments as good").
    return { id: 'post-findings', label: findingsAlone(faceVerdict(state), findings.all), variant: 'primary', external: false };
  }
  const reply = repliesFace();

  if (reply) {
    return reply;
  }
  if (state.needsYou) {
    return { id: 'read-replies', label: 'Read the replies', variant: 'secondary', external: false };
  }
  if (!state.myReview && !state.filed && !state.runExists) {
    return { id: 'start-review', label: 'Start the review', variant: 'primary', external: false };
  }

  return otherwise;
}

/** The verdicts findings post as, in the caret's words (the face uses the stage's own, findingVerdict). */
export const POST_ROWS = [
  { verdict: 'requestChanges', label: 'Post and ask for changes' },
  { verdict: 'shipWithComments', label: 'Post and approve' },
  { verdict: 'postComments', label: 'Post as comments only' },
];

/**
 * The verdict the face's post-findings uses: the stage's own (`state.verdict`), asking for changes when it names none,
 * and comments only on the person's own pull request, where GitHub refuses the others.
 */
function faceVerdict(state) {
  if (state.own) {
    return 'postComments';
  }

  return POST_ROWS.some((r) => r.verdict === state.verdict) ? state.verdict : 'requestChanges';
}

/** A POST_ROWS verdict's words for the findings alone, counted: "Post 1 finding as comments only". */
function findingsAlone(verdict, n) {
  const what = plural(n, 'finding');

  return { requestChanges: `Post ${ what } and ask for changes`, shipWithComments: `Post ${ what } and approve`, postComments: `Post ${ what } as comments only` }[verdict];
}

/**
 * Approving with nothing posted, the findings kept and marked skipped: one row with these words in the pull request
 * view's caret and in the findings section's (FindingsSection.vue), both run by the section's `shipWithout()`.
 */
export const SHIP_WITHOUT = { id: 'ship-without', label: 'Ship it without comments' };

/**
 * The split button's caret (pr-modal design §3.3), as UiSplitButton's `menu`: `{ id, label, icon?, description?,
 * disabled? }` rows (`description` what a send records, or what a waiting row waits on) in three
 * groups (this decision's alternatives; the agent; Open on GitHub last), `{ id, divider: true }` between two groups
 * that have rows. The face's own row never appears. `state` is prFace's, plus `{ verdict, prLevelFinding }`.
 */
export function prMenu(state = {}) {
  const m = state.meta || {};
  const ci = m.ci || {};
  const face = prFace(state);
  const open = !closedOrMerged(m);
  const url = m.url || '';
  const not = (id) => face.id !== id;
  const findings = state.findings;
  const replies = state.replies;
  const facts = viewFacts(state);
  const can = (id) => actionApplies(id, facts);
  const first = [];
  const agent = [];

  if (open) {
    // Drafted replies, whatever the face (the person, 2026-12-04: "Replies needs the ability to just post as comment
    // as well, not just findings"): each send waits on the rest while one is still to go. A reply send is always a
    // review that comments, so none of them carries a verdict.
    if (replies?.all) {
      const left = toGo(replies);
      const wait = left ? { disabled: true, description: left === 1 ? 'Mark the last one good first' : `Mark the other ${ left } good first` } : null;

      if (not('send-replies')) {
        first.push({ id: 'send-replies', label: `Send ${ plural(replies.all, 'reply', 'replies') }`, ...(wait || { description: replyEffect(replies.all) }) });
      }
      if (can('rerequest')) {
        first.push({ id: 'send-rerequest', label: 'Send and re-request review', ...(wait || { description: replyEffect(replies.all, true) }) }, { id: 'rerequest-only', label: 'Re-request review only…' });
      }
    }
    if (findings && toGo(findings) >= 2) {
      first.push({ id: 'mark-all', label: `Mark all ${ toGo(findings) } good` });
    }
    if (findings?.all && !toGo(findings)) {
      // The person's own pull request posts as comments only (GitHub refuses the rest), and its face never posts.
      const used = state.own ? '' : faceVerdict(state);
      const rows = state.own ? POST_ROWS.filter((r) => r.verdict === 'postComments') : POST_ROWS;

      // Beside drafted replies each row counts what it posts, so posting the findings alone reads as that; its second
      // line says what GitHub records (R27), as the findings sheet's caret did until it went (2026-12-06).
      first.push(...rows.filter((r) => r.verdict !== used).map((r) => ({
        id: `post:${ r.verdict }`, label: replies?.all ? findingsAlone(r.verdict, findings.all) : r.label, description: postEffect(r.verdict, findings.all),
      })));
      if (replies?.all && !toGo(replies)) {
        first.push({
          id: 'post-all-comments', label: `Post ${ plural(findings.all, 'finding') } and ${ plural(replies.all, 'reply', 'replies') } as comments only`, description: bothEffect(findings.all, replies.all),
        });
      }
    }
    if (!state.own && findings?.all && !state.prLevelFinding) {
      first.push({ id: 'add-summary', label: 'Add a summary…' });
    }
    // Never on the person's own pull request (GitHub refuses it), and not once every finding is skipped: that is
    // this row already pressed.
    if (!state.own && !(findings && !findings.all && findings.skipped)) {
      first.push({ ...SHIP_WITHOUT, description: postEffect('ship', findings?.all || 0) });
    }
    if (state.own && can('rerequest') && !replies && not('rerequest')) {
      first.push({ id: 'rerequest', label: 'Re-request review…' });
    }
    if (state.own && ci.failing && not('see-checks')) {
      first.push({ id: 'see-checks', label: 'See failing checks' });
    }
    if (state.own && can('restart-ci')) {
      first.push({ id: 'rerun-failed', label: 'Re-run failed checks' });
    }
    if (state.own && can('merge') && not('merge')) {
      first.push({ id: 'merge', label: 'Squash and merge' });
    }
    if (state.own && can('mark-ready') && not('ready')) {
      first.push({ id: 'ready', label: 'Mark ready for review' });
    }
    if (state.githubPending && not('finish-github')) {
      first.push({
        id: 'finish-github', label: 'Finish on GitHub', icon: GITHUB, href: `${ url }/files`,
      });
    }
    if (state.own) {
      if (state.hosted && can('address-feedback')) {
        agent.push({ id: 'address-feedback', label: 'Address feedback with the agent' });
      }
      if (state.hosted && can('fix-ci')) {
        agent.push({ id: 'fix-ci', label: 'Fix checks with the agent' });
      }
    } else {
      if (state.hosted && !state.myReview && !state.filed && !state.runExists && not('start-review')) {
        agent.push({ id: 'start-review', label: 'Start the review' });
      }
      if (state.hosted && can('review-again') && not('review-new-commits')) {
        agent.push({ id: 'review-new-commits', label: 'See the new commits' });
      }
      if (state.runExists && not('show-agent') && not('hide-agent')) {
        agent.push(state.runShown ? { id: 'hide-agent', label: 'Hide the agent' } : { id: 'show-agent', label: 'Show the agent' });
      }
      if (state.runActive || state.runIdle) {
        agent.push({ id: 'stop-agent', label: 'Stop the agent' });
      }
    }
  }
  const last = not('open-github') ? [{
    id: 'open-github', label: 'Open on GitHub', icon: GITHUB, href: url,
  }] : [];
  const rows = [];

  [first, agent, last].filter((group) => group.length).forEach((group, n) => {
    if (n) {
      rows.push({ id: `divider-${ n }`, divider: true });
    }
    rows.push(...group);
  });

  return rows;
}

/** Event kinds that change who the pull request waits on: each stays a line of its own in the feed. */
export const WHO_UP = ['review_requested', 'review_request_removed', 'review_dismissed', 'ready_for_review', 'convert_to_draft', 'merged', 'closed', 'reopened'];

/** The name an "N updates" row gives each other kind of event. */
const UPDATE_KINDS = {
  head_ref_force_pushed: 'force-push',
  milestoned:            'milestone',
  demilestoned:          'milestone',
  labeled:               'label',
  unlabeled:             'label',
  assigned:              'assignment',
  unassigned:            'assignment',
  renamed:               'rename',
  base_ref_changed:      'base change',
  auto_merge_enabled:    'auto-merge',
  auto_merge_disabled:   'auto-merge',
  head_ref_deleted:      'branch',
  head_ref_restored:     'branch',
  subscribed:            'subscribe',
};

/** One who's-up line's words, a run of the same kind by the same actor said once. */
function whoUpWords(line, viewer) {
  const subjects = people(line.subjects, viewer);

  if (line.type === 'review_requested') {
    return `@${ line.who } requested ${ line.subjects.length > 1 ? 'reviews' : 'a review' } from ${ subjects || 'a team' }`;
  }
  if (line.type === 'review_request_removed') {
    return `@${ line.who } removed the review request for ${ subjects || 'a team' }`;
  }

  return `@${ line.who } ${ line.what }`;
}

/** The words of a body, flat, for a folded row's preview. */
function flatText(text, max = 80) {
  return String(text || '')
    .replace(/\[\[attach:[^\]]*\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\|[^\n]*\|/g, ' ')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const lower = (s) => String(s || '').toLowerCase();

/**
 * One thread or PR-level comment as a feed entry: drawn whole when it needs the person, else a folded row with its one
 * badge; and which chips it counts under.
 */
function threadEntry(card, ctx, parent = '') {
  const { states, viewer, own, since, marks, viewerLast } = ctx;
  const me = lower(viewer);
  const messages = card.thread || [];
  const posted = messages.filter((t) => !t.pending);
  const first = messages[0] || {};
  const last = posted[posted.length - 1] || first;
  const comment = card.where === 'discussion';
  const key = `t:${ card.id }`;
  const who = first.who || card.who || '';
  const lastAt = last.at || card.at || '';
  const base = {
    key, kind: comment ? 'comment' : 'thread', parent, thread: card, at: first.at || card.at || '', lastAt, lastWho: last.who || '',
    who, more: Math.max(0, messages.length - 1), place: comment ? '' : (card.where || card.path || ''), preview: flatText(first.body || card.body),
    lastPreview: flatText(last.body), outdated: !!states[card.id]?.outdated,
    mark: marks[key] || '', badge: null, whole: false, fold: true, draft: false, needsYou: false, waiting: false, since: false, counted: true, resolved: false,
    mine: !!me && messages.some((t) => !t.pending && lower(t.who) === me),
  };

  if (isBot(who)) {
    return { ...base, kind: 'bot', counted: false, mark: '' };
  }
  const state = states[card.id] || {};
  const lastIsMe = !!me && lower(last.who) === me;
  const mine = !!me && messages.some((t) => lower(t.who) === me);
  const pendingMine = messages.some((t) => t.pending && (!me || lower(t.who) === me));
  const drafts = card.drafts || [];

  base.since = !!since?.at && ms(lastAt) > ms(since.at) && !!last.who && lower(last.who) !== me && !own;
  if (drafts.length) {
    const good = drafts.every((d) => d.status === 'approved');

    return {
      ...base, draft: true, trackerId: card.id, needsYou: true, badge: good ? { label: 'draft · good', tone: 'done' } : { label: 'draft · to go', tone: 'attention' },
    };
  }
  if (pendingMine) {
    return { ...base, needsYou: true, badge: { label: 'in your GitHub review', tone: 'attention' } };
  }
  const asks = base.mark === 'asks';

  if (comment) {
    const newer = !!last.who && !lastIsMe && ms(lastAt) > viewerLast && (own || viewerLast > 0);

    return newer || asks ? {
      ...base, whole: true, fold: false, needsYou: true,
    } : base;
  }
  if (state.resolved) {
    return {
      ...base, resolved: true, needsYou: asks, badge: { label: 'resolved', tone: 'muted' },
    };
  }
  if (lastIsMe) {
    return {
      ...base, waiting: true, needsYou: asks, badge: state.outdated ? { label: 'outdated', tone: 'muted' } : { label: 'waiting on them', tone: 'muted' },
    };
  }
  // Someone else spoke last: it waits on the person when it is theirs (their pull request, or a thread they are in).
  const theirs = own || mine;

  return {
    ...base, whole: true, fold: false, needsYou: theirs || asks,
  };
}

/**
 * The Conversation tab's feed (pr-modal design §7.2), oldest first: `timeline()`'s items as entries, each drawn
 * whole (`whole`) or as a folded row (`fold`) with at most one `badge`, and what each counts under: `needsYou`,
 * `waiting`, `since` (others' words after the person's last review, and pushes of the commits since it). A review is
 * its header entry, then its threads as entries with `parent` its key; a run of who's-up events by one actor within
 * ten minutes is one `who` line; any other run of events is one `updates` row; commits pushed together are a `push`
 * row. A thread holding a reply draft is a `draft` row that lands on its tracker item (`trackerId`). Bots are rows,
 * never `counted` as conversation (they count only under All, as every row does: chipCounts).
 */
export function feedEntries({
  items = [], states = {}, viewer = '', own = false, since = null, marks = {}, now = Date.now(),
} = {}) {
  const me = lower(viewer);
  const spoke = [];

  for (const item of items) {
    if (item.kind === 'thread') {
      spoke.push(...(item.thread.thread || []).filter((t) => !t.pending && lower(t.who) === me).map((t) => ms(t.at)));
    } else if (item.kind === 'review') {
      if (lower(item.review.author) === me) {
        spoke.push(ms(item.at));
      }
      for (const t of item.threads || []) {
        spoke.push(...(t.thread || []).filter((x) => !x.pending && lower(x.who) === me).map((x) => ms(x.at)));
      }
    }
  }
  const ctx = {
    states, viewer, own, since, marks, viewerLast: me ? Math.max(0, ...spoke) : 0,
  };
  const newShas = new Set(since?.shas || []);
  const out = [];

  for (const item of items) {
    if (item.kind === 'thread') {
      out.push(threadEntry(item.thread, ctx));
    } else if (item.kind === 'review') {
      const r = item.review;
      const key = `r:${ r.id }`;
      const bot = isBot(r.author);

      out.push({
        key, kind: bot ? 'bot' : 'review', review: r, at: item.at, lastAt: item.at, who: r.author, place: '', preview: flatText(r.body), badge: null,
        whole: !bot, fold: bot, draft: false, needsYou: false, waiting: false, since: false, counted: false, parent: '', mark: '',
      });
      for (const t of item.threads || []) {
        out.push(threadEntry(t, ctx, key));
      }
      if ((item.drafts || []).length) {
        const good = item.drafts.every((d) => d.status === 'approved');

        out.push({
          key: `${ key }:drafts`, kind: 'thread', parent: key, at: item.drafts[0].at || item.at, lastAt: item.drafts[0].at || item.at, who: item.drafts[0].who || 'agent', more: item.drafts.length - 1, place: '', preview: flatText(item.drafts[0].body),
          draft: true, trackerId: `review-${ r.id }`, needsYou: true, waiting: false, since: false, counted: true, whole: false, fold: true, mark: '', badge: good ? { label: 'draft · good', tone: 'done' } : { label: 'draft · to go', tone: 'attention' },
        });
      }
    } else if (item.kind === 'commits') {
      const who = item.commits[0]?.login || item.commits[0]?.author || '';

      out.push({
        key: item.key, kind: 'push', commits: item.commits, at: item.at, lastAt: item.at, who, place: '', badge: null, whole: false, fold: true, draft: false,
        needsYou: false, waiting: false, since: !own && item.commits.some((c) => newShas.has(c.sha)), counted: false, parent: '', mark: '',
        text: `${ who ? `@${ who }` : 'Somebody' } pushed ${ plural(item.commits.length, 'commit') }`,
      });
    } else if (item.kind === 'events') {
      let run = null;
      const flush = () => {
        if (run) {
          const kinds = [...new Set(run.map((e) => UPDATE_KINDS[e.type] || 'update'))];

          out.push({
            key: `u:${ run[0].key }`, kind: 'updates', events: run, at: run[0].at, lastAt: run[run.length - 1].at, who: '', place: '', badge: null, whole: false, fold: true, draft: false,
            needsYou: false, waiting: false, since: false, counted: false, parent: '', mark: '', text: `${ plural(run.length, 'update') } · ${ kinds.join(', ') }`,
          });
          run = null;
        }
      };

      item.events.forEach((e, n) => {
        const ev = { ...e, key: `${ item.key }.${ n }` };

        if (!WHO_UP.includes(e.type)) {
          run = run || [];
          run.push(ev);

          return;
        }
        flush();
        const last = out[out.length - 1];

        if (last?.kind === 'who' && last.type === e.type && last.actor === e.who && ms(e.at) - ms(last.lastAt) <= 10 * 60_000) {
          if (e.subject && !last.subjects.includes(e.subject)) {
            last.subjects.push(e.subject);
          }
          last.lastAt = e.at;
          last.text = whoUpWords({ ...last, who: last.actor }, viewer);

          return;
        }
        const line = {
          key: `w:${ ev.key }`, kind: 'who', type: e.type, actor: e.who, subjects: e.subject ? [e.subject] : [], what: e.what, at: e.at, lastAt: e.at, who: e.who, place: '', badge: null,
          whole: true, fold: false, draft: false, needsYou: false, waiting: false, since: false, counted: false, parent: '', mark: '',
        };

        line.text = whoUpWords({ ...line, who: line.actor }, viewer);
        out.push(line);
      });
      flush();
    }
  }

  return out.map((e) => ({ ...e, age: ageShort(e.lastAt || e.at, now) }));
}

/**
 * The chips over the feed (§7.1): Needs you, Waiting on others, All, and Since your review (someone else's PR the
 * person reviewed). Each is the number of entries its filter matches (filterEntries), so a chip says what pressing it
 * draws: All is every entry, bots, "N updates" rows, pushes, who's-up lines and reviews among them; Needs you never
 * counts a bot. A review's header kept under another filter only to head a matching thread is not one of its matches.
 * Since your review counts each new commit in the push rows it matches, as the row says them ("pushed 6 commits") and
 * the status sentence does ("6 commits since your review").
 */
export function chipCounts(entries = [], { own = false, since = null } = {}) {
  const shas = new Set(since?.shas || []);
  const said = (e) => (e.kind === 'push' ? (e.commits || []).filter((c) => shas.has(c.sha)).length : 1);

  return {
    needsYou: entries.filter((e) => e.needsYou).length,
    waiting:  entries.filter((e) => e.waiting).length,
    all:      entries.length,
    since:    !own && since ? entries.filter((e) => e.since).reduce((n, e) => n + said(e), 0) : null,
    outside:  !own && since ? entries.filter(isOutside).length : null,
  };
}

/**
 * Someone else's words since the person's last review outside the threads they are in: a thread or a comment under
 * the pull request, never a bot, a review's header, a push or an update row, and never a thread holding their draft.
 * The "Not in your threads" filter, and the findings section's Comments link.
 */
export function isOutside(e = {}) {
  return (e.kind === 'thread' || e.kind === 'comment') && !!e.counted && !!e.since && !e.mine && !e.draft;
}

/** The filter a name means: `pending` and `unresolved`, the old index's, are Needs you now. */
export function filterName(filter = 'all') {
  return ['pending', 'unresolved', 'needs-you'].includes(filter) ? 'needs-you' : ['waiting', 'since-review', 'outside'].includes(filter) ? filter : 'all';
}

/**
 * The entries one filter keeps: `needs-you` (and its old names `pending`, `unresolved`), `waiting`, `since-review`,
 * `outside` (isOutside) or `all`. Under a filter a review's header stays when one of its threads does; an entry without the feed's flags
 * (an older index entry) is placed by saidSinceReview.
 */
export function filterEntries(entries = [], filter = 'all', since = null) {
  const name = filterName(filter);

  if (name === 'all') {
    return entries;
  }
  const keep = (e) => (name === 'needs-you' ? !!e.needsYou : name === 'waiting' ? !!e.waiting : name === 'outside' ? isOutside(e) : (e.since === undefined ? saidSinceReview([e], since).length > 0 : !!e.since));
  const kept = new Set(entries.filter(keep).map((e) => e.key));

  return entries.filter((e) => kept.has(e.key) || (e.kind === 'review' && entries.some((c) => c.parent === e.key && kept.has(c.key))));
}

/** Where the feed opens (§7.1): the first non-empty of Needs you, Since your review, Waiting on others, All. */
export function openingFilter(counts = {}) {
  if (counts.needsYou) {
    return 'needs-you';
  }
  if (counts.since) {
    return 'since-review';
  }
  if (counts.waiting) {
    return 'waiting';
  }

  return 'all';
}

// ── The tabs (the split of 2026-12-04, and the walk of 2026-12-05) ───────────────────────────────────────────────
//
// The Conversation tab holds only what was said (the person, 2026-12-04: "only conversation level details in this
// tab"), drawn as one walk through it since 2026-12-05 (review/walk.mjs): every thread whole, the person's staged
// findings and drafted replies in them, and a box per thing that needs the person. The rest of the feed is another
// tab's (entryTab): a push is the Commits tab's, and the activity (labels, assignments, a title or base change, ready
// for review, a force-push) is the Overview tab's, under the facts it changed; the summary's sentence is over the
// tabs, and the checks are the Checks tab's.

/** The kinds of rows, each with the icon and hue its rows are drawn with (ui/tokens HUES): Overview's activity. */
export const FEED_KINDS = [
  { id: 'commits', label: 'Commits', icon: 'icon-commit', hue: 'teal' },
  { id: 'drafts', label: 'Drafts', icon: 'dev-agent', hue: 'violet' },
  { id: 'threads', label: 'Threads', icon: 'icon-comment', hue: 'blue' },
  { id: 'outdated', label: 'Outdated', icon: 'icon-history', hue: 'gray' },
  { id: 'resolved', label: 'Resolved', icon: 'icon-checkmark', hue: 'green' },
  { id: 'reviews', label: 'Reviews', icon: 'icon-show', hue: 'green' },
  { id: 'activity', label: 'Activity', icon: 'icon-list-flat', hue: 'orange' },
  { id: 'bots', label: 'Bots', icon: 'icon-quick-action', hue: 'mauve' },
];

/** The pull request view's tabs, in their order. */
export const PR_TABS = ['overview', 'conversation', 'commits', 'checks', 'files'];

/**
 * The tab a name means now: the Findings and Replies tabs, gone into the walk on 2026-12-05, are the Conversation tab's,
 * so a link or a kept view naming either still lands there; '' for a name that is no tab.
 */
export function tabName(name = '') {
  const n = String(name || '');

  return ['findings', 'replies'].includes(n) ? 'conversation' : PR_TABS.includes(n) ? n : '';
}

/**
 * The tab a link's place (`?focus=`, WorkspacePr's jumpToKey) is on, known before anything of the pull request is read,
 * so the view's first frame is that tab and never another first (the person, 2026-12-06: "less popping, especially when
 * linking to modals"). '' when only what is read can say: an activity entry, the face, the code since a review.
 */
export function focusTab(focus = '') {
  const key = String(focus || '');

  if (key.startsWith('tab:')) {
    return tabName(key.slice('tab:'.length));
  }
  if (key.startsWith('check:')) {
    return 'checks';
  }
  if (key === 'commits:since-review' || key.startsWith('c:')) {
    return 'commits';
  }
  if (['reviewers', 'approvals', 'description', 'summary', 'checklist'].includes(key)) {
    return 'overview';
  }
  // The walk's: a finding, a drafted reply, a thread, a review, a discussion, and every "first thing that needs you".
  if (/^(filter|first|discussion):/.test(key) || ['post', 'verdict', 'send', 'your-review'].includes(key) || /^(l|rd|t|r):|^review-/.test(key) || (/^u:/.test(key) && !/^u:e:/.test(key))) {
    return 'conversation';
  }

  return '';
}

/**
 * The tab an entry of the feed is drawn in: `commits` for a push, `overview` for the activity (a who's-up line or an
 * "N updates" row), `conversation` for everything said.
 */
export function entryTab(e = {}) {
  if (e.kind === 'push') {
    return 'commits';
  }

  return e.kind === 'who' || e.kind === 'updates' ? 'overview' : 'conversation';
}

/**
 * Where a link's key lands now that pushes and activity are other tabs' (the person, 2026-12-04): `{ tab, key }` for
 * an entry, or the description and reviewers on Overview (`summary`, `description` and `checklist` the description,
 * as the summary row that held it); `{ tab: 'commits', sha }` for a push (its first commit) or any commit of the pull
 * request (`c:<sha>`); null for a key that names nothing read yet.
 */
export function linkHome(key = '', { entries = [], commits = [] } = {}) {
  const k = String(key || '');

  if (['summary', 'description', 'checklist'].includes(k)) {
    return { tab: 'overview', key: 'description' };
  }
  if (k === 'reviewers' || k === 'approvals') {
    return { tab: 'overview', key: 'reviewers' };
  }
  const entry = entries.find((e) => e.key === k);

  if (entry) {
    const tab = entryTab(entry);

    return tab === 'commits' ? { tab, sha: String(entry.commits?.[0]?.sha || '') } : { tab, key: k };
  }
  if (k.startsWith('c:') && commits.some((c) => c.sha === k.slice(2))) {
    return { tab: 'commits', sha: k.slice(2) };
  }

  return null;
}

/** The kind of a row: the icon and hue it is drawn with. */
export function entryKind(e = {}) {
  if (e.kind === 'push') {
    return 'commits';
  }
  if (e.draft) {
    return 'drafts';
  }
  if (e.kind === 'review') {
    return 'reviews';
  }
  if (e.kind === 'bot') {
    return 'bots';
  }
  if (e.kind === 'who' || e.kind === 'updates') {
    return 'activity';
  }
  if (e.resolved) {
    return 'resolved';
  }

  return e.outdated ? 'outdated' : 'threads';
}

/**
 * What a row says on its one line: the title (what a thread is about, in its first words; who reviewed; what was
 * pushed; what an activity line says), the place, its state badges, the latest words (the last reply and who wrote
 * it, when there is one), and the age.
 */
export function feedRow(e = {}) {
  const badges = [];

  if (e.badge) {
    badges.push(e.badge);
  } else if (e.needsYou && (e.kind === 'thread' || e.kind === 'comment')) {
    badges.push(e.mine ? { label: 'answered', tone: 'done' } : { label: 'new', tone: 'accent' });
  }
  if (e.outdated && !badges.some((b) => b.label === 'outdated')) {
    badges.push({ label: 'outdated', tone: 'muted' });
  }
  if (e.mark) {
    badges.push(e.mark === 'asks' ? { label: 'agent asks', tone: 'asking' } : { label: 'new answer', tone: 'accent' });
  }
  if (e.kind === 'review') {
    return {
      title: e.who ? `@${ e.who }` : 'A review', place: '', words: e.preview || '', badges: e.review?.label ? [{ label: e.review.label, tone: e.review.tone || 'muted' }] : [], age: e.age || '',
    };
  }
  if (e.kind === 'push') {
    const latest = (e.commits || [])[(e.commits || []).length - 1];

    return {
      title: e.text || 'Pushed', place: '', words: latest ? `${ String(latest.sha || '').slice(0, 7) } ${ String(latest.message || '').split('\n')[0] }`.trim() : '', badges: e.since ? [{ label: 'new', tone: 'accent' }] : [], age: e.age || '',
    };
  }
  if (e.kind === 'who' || e.kind === 'updates') {
    return {
      title: e.text || '', place: '', words: '', badges: [], age: e.age || '',
    };
  }
  if (e.kind === 'bot') {
    return {
      title: e.who ? `@${ e.who }` : 'A bot', place: '', words: e.preview || '', badges: [{ label: 'bot', tone: 'muted' }], age: e.age || '',
    };
  }

  return {
    title:  e.preview || (e.kind === 'comment' ? 'A comment' : 'A thread'),
    place:  e.place || (e.kind === 'comment' ? 'Conversation' : ''),
    words:  e.more && e.lastWho ? `${ e.lastWho }: ${ e.lastPreview || '' }`.trim() : (e.who ? `@${ e.who }` : ''),
    badges,
    age:    e.age || '',
  };
}

/**
 * What the Checks tab says beside its name, since the checks live only there: how many are failing, else running,
 * else that they pass (a tick where the tab is narrow); nothing before any has reported.
 */
export function checksTabCount(ci = {}, narrow = false) {
  const total = Number(ci.total) || 0;
  const bad = Number(ci.failing) || 0;
  const running = Number(ci.pending) || 0;

  if (bad) {
    return { count: narrow ? bad : `${ bad } failing`, tone: 'error' };
  }
  if (running) {
    return { count: narrow ? running : `${ running } running`, tone: 'attention' };
  }

  return total ? { count: narrow ? '✓' : 'passing', tone: 'done' } : { count: '', tone: '' };
}

/**
 * The view's tabs in order (§6, the person's split of 2026-12-04, and the walk of 2026-12-05), each
 * `{ id, label, count, countTone, title }`. A count says only what needs the person, each thing once, never a total;
 * the totals are the titles.
 * - Overview: no count. Its title names what it holds, the activity among it.
 * - Conversation: the walk's (review/walk.mjs walkCounts): the findings and drafted replies still to go and the
 *   threads with new comments (or, on the person's own, waiting on their answer), nothing counted twice; `walk` is
 *   `{ count, title }`.
 * - Commits: the commits since the person's review (none on their own pull request).
 * - Checks: failing, else running, else passing. Files changed: no count; its title is the diff's size.
 *
 * `entries` is the feed (feedEntries), `since` sinceReviewOf, `ci` the meta's checks.
 */
export function prTabs({
  walk = null, entries = [], own = false, since = null, commits = 0, files = 0, additions = 0, deletions = 0, ci = {},
} = {}) {
  const needs = walk?.count || 0;
  const updates = entries.filter((e) => entryTab(e) === 'overview').reduce((n, e) => n + (e.kind === 'updates' ? (e.events || []).length : 1), 0);
  const fresh = own ? 0 : (since?.shas?.length || 0);
  const passed = Math.max(0, (ci.total || 0) - (ci.failing || 0) - (ci.pending || 0));
  const checks = checksTabCount(ci);

  return [
    {
      id: 'overview', label: 'Overview', count: '', countTone: '', title: `The reviewers, the details and the description${ updates ? `, and ${ plural(updates, 'update') } of them` : '' }`,
    },
    {
      id: 'conversation', label: 'Conversation', count: needs || '', countTone: 'attention', title: walk?.title || 'What was said, thread by thread',
    },
    {
      id: 'commits', label: 'Commits', count: fresh ? `${ fresh } new` : '', countTone: 'accent', title: `${ plural(commits, 'commit') }${ fresh ? `, ${ fresh } since your review` : '' }`,
    },
    {
      id: 'checks', label: 'Checks', count: checks.count, countTone: checks.tone, title: ci.total ? `${ ci.total } checks: ${ passed } passed, ${ ci.failing || 0 } failing, ${ ci.pending || 0 } running` : 'No checks have reported',
    },
    {
      id: 'files', label: 'Files changed', count: '', countTone: '', title: `${ plural(files, 'file') } · +${ additions } −${ deletions }`,
    },
  ];
}
