/**
 * The events shadow: step B4c of the data-model refactor (proposed-model.md, step 20, in shadow).
 *
 * Today the events poll (automation-events.mjs) reads every item that moved a second time, as GraphQL
 * nodes, and diffs that against its own copy in `state.json` to say what happened. The GitHub store in
 * external-services-api already reads the same items as REST parts and keeps their detail, so step 20
 * makes the events from the store instead: the old detail against the new. The owner's automations run
 * on these events, so before anything fires from the store the store's events are made beside the
 * poll's, written to a log of their own, never put to an automation, and compared with what the poll
 * recorded (shadowCompare). The switch is made when the comparison says the two agree on real traffic.
 *
 * The rules here are the poll's (itemEvents), re-pointed at the store's detail: the same names, the
 * same subjects and, wherever the detail holds the data, the same payload. SHADOW_RULES says per event
 * what the store cannot see; a COMMENTED review (SHADOW_REVIEW_SAYS) is the one case that stays on the
 * poll outright. Pure, for the tests (tests/refactor-stepB4c.test.mjs); server.mjs follows
 * the change stream, keeps the snapshots and serves the comparison.
 *
 * Inlined into server.mjs by the bundler, so every top-level name here starts with `shadow`/`SHADOW_`.
 */
import { EVENT_NAMES, eventHash, makeEvent } from './automation-events.mjs';

/**
 * Every GitHub event name, and how much of it the store makes: `store` every case the poll does,
 * `part` some (the note says which stay on the poll). A note is what the comparison's reader needs to
 * judge an `only-poll`, a latency or a payload; the rules are served with the comparison. What each
 * rule reads of the detail is in agents/docs/data-model/refactor-plan.md, B4c.
 */
const SHADOW_EDIT = 'Seen at the next read of the item\'s comments: when its clock or feed moves it, else at the hourly revalidation, since an edit moves no counter.';
const SHADOW_FIRST = 'The store reads a pull request\'s first hundred; on one with more, a new one is not in it.';
const SHADOW_ROLLUP = 'GitHub\'s rollup, approximated: a cancelled or action-required run is neither pending nor failing to the store.';

export const SHADOW_RULES = {
  ...Object.fromEntries(EVENT_NAMES.github.map((name) => [name, { from: 'store' }])),
  'issue.comment-edited': { from: 'store', note: SHADOW_EDIT },
  'issue.body-edited':    { from: 'store', note: 'No editedAt in the payload: the store keeps no lastEditedAt.' },
  'pr.review-requested':  { from: 'store', note: 'An item the store did not hold before the poll found it is announced at the store\'s first read of it, after the poll.' },
  'pr.commented':         { from: 'store', note: SHADOW_FIRST },
  'pr.review-commented':  { from: 'store', note: SHADOW_FIRST },
  'pr.comment-edited':    { from: 'store', note: SHADOW_EDIT },
  'pr.reviewed':          { from: 'part', note: 'APPROVED, CHANGES_REQUESTED and DISMISSED from the store; a COMMENTED review stays on the poll, since it is an event only with a body and the store keeps none. No review id, url or body in the payload.' },
  'pr.checks-passed':     { from: 'store', note: SHADOW_ROLLUP },
  'pr.checks-failed':     { from: 'store', note: SHADOW_ROLLUP },
  'pr.merged':            { from: 'store', note: 'No actor: the store keeps no merged_by.' },
  'pr.body-edited':       { from: 'store', note: 'No editedAt in the payload.' },
};

/** The review states that are an event whatever the review says: the poll's REVIEW_SAYS. */
export const SHADOW_REVIEW_SAYS = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);

/**
 * How many entries of a pull request's list the store reads: one page, oldest first. A list that long
 * may have more past it, which the store does not hold, so an entry that appears in it is one that slid
 * in when an older one was deleted rather than something just said.
 */
export const SHADOW_PAGE = 100;

/** How many comments an issue's read holds: its last thirty, the same window as the poll's. */
export const SHADOW_ISSUE_WINDOW = 30;

/** One item's events from one diff, at most: the poll's cap, for the same reason. */
const SHADOW_ITEM_CAP = 30;

/** How much of a comment or a body an event carries: the poll's figure. */
const SHADOW_TEXT_MAX = 4000;

/** How far apart in time a poll event and a shadow event with the same name and subject may be paired. */
export const SHADOW_TOLERANCE_MS = 15 * 60_000;

/** The payload facts the owner's automations' conditions read, compared on each matched pair. */
export const SHADOW_FACTS = [
  'roles.assignee', 'roles.requested', 'roles.reviewer', 'roles.author', 'draft', 'state', 'newCommits', 'myReview.state', 'review.state',
];

const shadowClip = (text) => {
  const s = String(text || '');

  return s.length > SHADOW_TEXT_MAX ? `${ s.slice(0, SHADOW_TEXT_MAX) }…` : s;
};
const shadowList = (value) => (Array.isArray(value) ? value.filter(Boolean) : []);

/**
 * Whether the events poll covers an item, as its store line says: the poll watches the person's part
 * in it (`watch`, from the poll's own searches) or a workspace is about it. The store also holds what a
 * page looked at lately; the poll makes no events for those, so neither does the shadow.
 */
export function shadowInScope(line) {
  return Object.keys(line?.watch || {}).length > 0 || shadowList(line?.workspaces).length > 0;
}

/** GitHub's check rollup, from the store's counts: a failure wins over what is still running, as GitHub's does. */
export function shadowChecks(ci) {
  if (!ci || !Number(ci.total)) {
    return '';
  }
  if (Number(ci.failing) > 0) {
    return 'FAILURE';
  }

  return Number(ci.pending) > 0 ? 'PENDING' : 'SUCCESS';
}

/** The person's part in an item, from the detail alone; the poll's rolesOf, less its search hints. */
function shadowRolesOf(detail, kind, line, me) {
  const meLower = String(me || '').toLowerCase();
  const is = (login) => !!meLower && String(login || '').toLowerCase() === meLower;
  const m = detail?.meta || {};

  return {
    assignee:  shadowList(m.assignees).some(is),
    requested: kind === 'pr' && shadowList(m.reviewers).some(is),
    reviewer:  kind === 'pr' && shadowList(detail?.reviews).some((r) => is(r.author)),
    author:    is(m.author),
    workspace: shadowList(line?.workspaces).length > 0,
  };
}

/** The oldest stamp in a window that is full, or '' when the window holds everything there is. */
function shadowFloor(stamps, size) {
  return stamps.length >= size ? [...stamps].sort()[0] || '' : '';
}

/** A review's key: the store's detail carries no review id, and an author submits one review at a time. */
const shadowReviewKey = (r) => `${ r.author || '' }|${ r.submittedAt || '' }`;

/**
 * The commit the person's latest review was of. The store's reviews do not keep it, so it is worked
 * out: the head when the review was first seen, if the head had not moved in the same read, else the
 * newest commit made no later than the review. The poll reads it off the review itself.
 */
function shadowMyReviewCommit(mine, before, commits, head) {
  if (!mine) {
    return '';
  }
  const key = shadowReviewKey(mine);

  if (before?.mine?.review === key) {
    return before.mine.commit || '';
  }
  if (before && !(key in (before.reviews || {})) && before.head === head) {
    return head;
  }
  const made = commits.filter((c) => c.date && String(c.date) <= String(mine.submittedAt || ''));

  return made.length ? String(made[made.length - 1].sha || '') : '';
}

/**
 * What is kept of one item between reads: the poll's itemSnapshot, from the store's detail. Comments
 * are kept by a hash of their body, since the detail has no edit stamp; reviews by author and time.
 */
export function shadowSnapshot(item, me, before = null) {
  const kind = item.kind === 'pr' ? 'pr' : 'issue';
  const detail = item.detail || {};
  const m = detail.meta || {};
  const pr = kind === 'pr';
  const talk = pr ? shadowList(detail.discussion) : shadowList(detail.comments);
  const threads = pr ? shadowList(detail.reviewComments).filter((c) => !c.pending) : [];
  const reviews = pr ? shadowList(detail.reviews).filter((r) => r.state !== 'PENDING') : [];
  const commits = pr ? shadowList(detail.commits) : [];
  const head = pr ? String(m.headSha || '') : '';
  const meLower = String(me || '').toLowerCase();
  const mine = reviews
    .filter((r) => meLower && String(r.author || '').toLowerCase() === meLower && r.submittedAt)
    .sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)))
    .pop();
  const state = pr ? (m.merged ? 'merged' : (m.state === 'CLOSED' ? 'closed' : 'open')) : String(m.state || '').toLowerCase();

  return {
    key:         String(item.key || ''),
    rev:         Number(item.rev) || 0,
    gen:         String(item.gen || ''),
    kind,
    repo:        String(item.repo || m.repo || ''),
    number:      Number(item.number || m.number) || 0,
    title:       String(m.title || ''),
    url:         String(m.url || ''),
    state,
    draft:       !!m.draft,
    body:        eventHash(m.body || ''),
    labels:      shadowList(m.labels).map(String).sort(),
    assignees:   shadowList(m.assignees).map(String).sort(),
    roles:       shadowRolesOf(detail, kind, item.line, me),
    talk:        Object.fromEntries(talk.map((c) => [String(c.id), eventHash(c.body || '')])),
    talkFloor:   pr ? '' : shadowFloor(talk.map((c) => c.createdAt || ''), SHADOW_ISSUE_WINDOW),
    talkFull:    pr && talk.length >= SHADOW_PAGE,
    threads:     Object.fromEntries(threads.map((c) => [String(c.id), eventHash(c.body || '')])),
    threadsFull: threads.length >= SHADOW_PAGE,
    reviews:     Object.fromEntries(reviews.map((r) => [shadowReviewKey(r), String(r.state || '')])),
    reviewsFull: reviews.length >= SHADOW_PAGE,
    mine:        mine ? { review: shadowReviewKey(mine), state: String(mine.state || ''), at: String(mine.submittedAt || ''), commit: shadowMyReviewCommit(mine, before, commits, head) } : null,
    commits:     commits.map((c) => String(c.sha || '')),
    head,
    checks:      pr ? shadowChecks(m.ci) : '',
    updatedAt:   String(m.updatedAt || ''),
  };
}

/** Whether to keep an item's snapshot: the person is part of it, or the poll covers it anyway. */
export function shadowInvolved(snapshot, line) {
  const r = snapshot?.roles || {};

  return !!(r.assignee || r.requested || r.reviewer || r.author || r.workspace) || shadowInScope(line);
}

/** What every event about an item says of it, as the poll's itemFacts does, so conditions read the same. */
function shadowFacts(item, s) {
  const m = item.detail?.meta || {};
  const facts = {
    kind: s.kind, repo: s.repo, number: s.number, title: s.title, url: s.url, state: s.state, draft: s.draft, author: String(m.author || ''), labels: s.labels, assignees: s.assignees, roles: s.roles,
  };

  if (s.kind !== 'pr') {
    return facts;
  }
  const commit = s.mine?.commit || '';
  const at = commit ? s.commits.lastIndexOf(commit) : -1;

  return {
    ...facts,
    branch:       String(m.headRef || ''),
    base:         String(m.baseRef || ''),
    head:         s.head,
    myReview:     s.mine ? { state: s.mine.state, at: s.mine.at, commit, url: '' } : null,
    newCommits:   !!(s.mine && commit && s.head && commit !== s.head),
    commitsSince: !s.mine || !commit || commit === s.head ? 0 : at >= 0 ? s.commits.length - 1 - at : null,
  };
}

const SHADOW_TERMINAL = { SUCCESS: 'checks-passed', FAILURE: 'checks-failed', ERROR: 'checks-failed' };

/**
 * The events between what was kept of an item and what the store holds now: the poll's itemEvents,
 * rule for rule. `item` is the store's answer for one item (`kind`, `detail`, `rev`, `gen`) with its
 * list `line` (`watch`, `workspaces`). `before` null is an item the shadow has not kept: `quiet` when
 * it was held before the shadow's baseline, else new, and announced as the poll announces one.
 */
export function shadowItemEvents(before, item, { me = '', now, quiet = false } = {}) {
  const s = shadowSnapshot(item, me, before);
  const facts = shadowFacts(item, s);
  const subject = `${ s.repo }#${ s.number }`;
  const detail = item.detail || {};
  const m = detail.meta || {};
  const events = [];
  const meLower = String(me || '').toLowerCase();
  const add = (what, { actor = '', at = now, payload = {}, key = '', title = '' } = {}) => {
    events.push(makeEvent({
      source:  'github',
      name:    `${ s.kind }.${ what }`,
      at,
      subject,
      title:   title || s.title,
      url:     payload.comment?.url || payload.review?.url || s.url,
      actor,
      payload: { ...facts, ...payload, self: !!actor && !!meLower && actor.toLowerCase() === meLower },
      // Its own id space: a shadow event is never the poll's, even when it is about the same change.
      key:     `shadow|${ subject }|${ s.kind }.${ what }|${ key || at }`,
    }));
  };
  const role = s.roles;

  if (!before) {
    // As the poll: why it is new is what it is, and one here only because it was reviewed is history.
    if (!quiet && s.state === 'open') {
      if (role.requested) {
        add('review-requested', { key: `rr|${ s.updatedAt }` });
      } else if (role.assignee) {
        add('assigned', { key: `assigned|${ s.updatedAt }` });
      } else if (role.author && s.kind === 'pr') {
        add('opened', { actor: me, key: 'opened' });
      }
    }

    return { snapshot: s, events };
  }
  const was = before.roles || {};

  if (was.assignee && !role.assignee) {
    add('unassigned', { key: `unassigned|${ s.updatedAt }` });
  } else if (!was.assignee && role.assignee) {
    add('assigned', { key: `assigned|${ s.updatedAt }` });
  }
  if (!was.requested && role.requested && s.state === 'open') {
    add('review-requested', { key: `rr|${ s.updatedAt }` });
  }
  if (before.state !== s.state) {
    if (s.state === 'merged') {
      add('merged', { at: m.mergedAt || now, payload: { from: before.state, to: s.state }, key: 'merged' });
    } else if (s.state === 'closed') {
      add('closed', { payload: { from: before.state, to: s.state, reason: String(m.stateReason || '').toLowerCase() }, key: `closed|${ s.updatedAt }` });
    } else if (s.state === 'open') {
      add('reopened', { payload: { from: before.state, to: s.state }, key: `reopened|${ s.updatedAt }` });
    }
  }
  if (s.kind === 'pr' && before.draft !== s.draft && s.state === 'open') {
    add(s.draft ? 'converted-to-draft' : 'ready-for-review', { key: `draft|${ s.draft }|${ s.updatedAt }` });
  }
  if (before.title !== s.title) {
    add('title-edited', { payload: { from: before.title, to: s.title }, key: `title|${ eventHash(s.title) }` });
  }
  if (before.body !== s.body) {
    // The store keeps no lastEditedAt; the item's own updatedAt, which the edit moved, is the nearest.
    add('body-edited', { at: m.updatedAt || now, payload: { body: shadowClip(m.body), editedAt: '' }, key: `body|${ s.body }` });
  }
  for (const label of s.labels.filter((l) => !(before.labels || []).includes(l))) {
    add('labeled', { payload: { label }, key: `labeled|${ label }|${ s.updatedAt }`, title: `${ s.title } +${ label }` });
  }
  for (const label of (before.labels || []).filter((l) => !s.labels.includes(l))) {
    add('unlabeled', { payload: { label }, key: `unlabeled|${ label }|${ s.updatedAt }`, title: `${ s.title } −${ label }` });
  }

  // A comment's url is GitHub's own anchor for its id, which is how the poll's carries it.
  const said = (list, held, { full, floor, what, anchor }) => {
    for (const c of list) {
      const id = String(c.id);
      const stamp = eventHash(c.body || '');
      const comment = {
        id: c.id, url: `${ s.url }#${ anchor }${ c.id }`, author: String(c.author || ''), body: shadowClip(c.body), createdAt: c.createdAt || '', ...(c.path ? { path: c.path } : {}),
      };

      if (!(id in (held || {}))) {
        if (!full && (!floor || (c.createdAt || '') >= floor)) {
          add(what, { actor: comment.author, at: c.createdAt || now, payload: { comment }, key: `c|${ id }` });
        }
      } else if (held[id] !== stamp) {
        add('comment-edited', { actor: comment.author, payload: { comment, editedAt: '' }, key: `e|${ id }|${ stamp }` });
      }
    }
  };

  if (s.kind === 'issue') {
    said(shadowList(detail.comments), before.talk, { full: false, floor: before.talkFloor, what: 'commented', anchor: 'issuecomment-' });
  } else {
    said(shadowList(detail.discussion), before.talk, { full: !!before.talkFull, floor: '', what: 'commented', anchor: 'issuecomment-' });
    said(shadowList(detail.reviewComments).filter((c) => !c.pending), before.threads, { full: !!before.threadsFull, floor: '', what: 'review-commented', anchor: 'discussion_r' });

    for (const r of shadowList(detail.reviews)) {
      const key = shadowReviewKey(r);

      if (key in (before.reviews || {}) || r.state === 'PENDING' || before.reviewsFull) {
        continue;
      }
      // A COMMENTED review is an event only when it has a body, and the store keeps none: those stay
      // on the poll (SHADOW_RULES). The rest say something whatever their body.
      if (!SHADOW_REVIEW_SAYS.has(r.state)) {
        continue;
      }
      add('reviewed', {
        actor:   String(r.author || ''),
        at:      r.submittedAt || now,
        payload: {
          review: {
            id: '', url: '', state: String(r.state || '').toLowerCase(), author: String(r.author || ''), body: '',
          },
        },
        key: `r|${ key }`,
      });
    }

    if (s.head && before.head && s.head !== before.head) {
      const held = new Set(before.commits || []);
      const fresh = shadowList(detail.commits).filter((c) => !held.has(String(c.sha || '')));
      const pusher = fresh.length ? String(fresh[fresh.length - 1].login || '') : '';

      add('pushed', {
        actor:   pusher,
        payload: {
          from:    before.head,
          to:      s.head,
          forced:  !s.commits.includes(before.head),
          commits: fresh.slice(-20).map((c) => ({
            oid: String(c.sha || ''), message: String(c.message || ''), author: String(c.login || c.author || ''), at: c.date || '',
          })),
        },
        key:   `push|${ s.head }`,
        title: `${ s.title } (${ fresh.length } commit${ fresh.length === 1 ? '' : 's' })`,
      });
    }
    // Only where checks land, as the poll: pending is every push's, and that is the push's event.
    if (s.checks !== before.checks && SHADOW_TERMINAL[s.checks]) {
      add(SHADOW_TERMINAL[s.checks], { payload: { from: String(before.checks || '').toLowerCase(), to: s.checks.toLowerCase(), head: s.head }, key: `checks|${ s.head }|${ s.checks }` });
    }
  }

  events.sort((a, b) => String(a.at).localeCompare(String(b.at)));

  return { snapshot: s, events: events.slice(0, SHADOW_ITEM_CAP) };
}

/** Whether an event the poll recorded is one the shadow is not meant to make (SHADOW_RULES), and why. */
export function shadowExpected(event) {
  if (event?.name === 'pr.reviewed' && !SHADOW_REVIEW_SAYS.has(String(event.payload?.review?.state || '').toUpperCase())) {
    return 'a COMMENTED review: stays on the poll';
  }

  return '';
}

/** One value of a payload by its dotted path, for the facts compared. */
function shadowAt(payload, dotted) {
  let at = payload;

  for (const part of dotted.split('.')) {
    if (at === null || at === undefined || typeof at !== 'object') {
      return undefined;
    }
    at = at[part];
  }

  return at;
}

function shadowSpread(values) {
  if (!values.length) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

  return {
    count: sorted.length, min: sorted[0], median: pick(0.5), p90: pick(0.9), max: sorted[sorted.length - 1], shadowFirst: sorted.filter((v) => v < 0).length,
  };
}

/** An event as the comparison lists it. */
function shadowLine(e, time) {
  return {
    id: e.id, name: e.name, subject: e.subject, at: e.at, seenAt: time ? new Date(time).toISOString() : '', title: e.title, url: e.url,
  };
}

/**
 * The poll's events against the shadow's, over a window: paired by name and subject, within
 * `toleranceMs` of each other by when each pipeline saw its change - the poll's by `seen` (the time
 * the shadow watched it land in the log; `at` for one it did not), the shadow's by its own `seenAt`.
 * Where two could pair, the one with the same `at` wins (a comment's or a review's time is GitHub's
 * in both), then the nearest. Latency is the shadow's time less the poll's, in seconds: negative is
 * the shadow first. Each matched pair's payload is compared on SHADOW_FACTS, which is what the owner's
 * automations read.
 */
export function shadowCompare({
  poll = [], shadow = [], from = 0, to = Date.now(), toleranceMs = SHADOW_TOLERANCE_MS, seen = {}, sample = 30,
} = {}) {
  const pollTime = (e) => Number(seen[e.id]) || Date.parse(e.at) || 0;
  const shadowTime = (e) => Date.parse(e.seenAt || e.at) || 0;
  const polled = poll.filter((e) => e?.source === 'github').map((e) => ({ e, t: pollTime(e) })).filter((x) => x.t >= from && x.t <= to);
  const made = shadow.filter((e) => e?.source === 'github').map((e) => ({ e, t: shadowTime(e) })).filter((x) => x.t >= from - toleranceMs && x.t <= to + toleranceMs);
  const groups = new Map();

  for (const x of made) {
    const key = `${ x.e.name }|${ x.e.subject }`;

    groups.set(key, [...(groups.get(key) || []), x]);
  }
  const byName = {};
  const named = (name) => (byName[name] ||= {
    poll: 0, shadow: 0, matched: 0, onlyPoll: 0, expected: 0, onlyShadow: 0, latency: [], rule: SHADOW_RULES[name]?.from || 'none',
  });
  const facts = Object.fromEntries(SHADOW_FACTS.map((f) => [f, { agree: 0, differ: 0 }]));
  const onlyPoll = [];

  for (const x of [...polled].sort((a, b) => a.t - b.t)) {
    const row = named(x.e.name);
    let best = null;

    row.poll++;
    for (const y of groups.get(`${ x.e.name }|${ x.e.subject }`) || []) {
      const dt = Math.abs(y.t - x.t);

      if (y.paired || dt > toleranceMs) {
        continue;
      }
      const score = [y.e.at === x.e.at ? 0 : 1, dt];

      if (!best || score[0] < best.score[0] || (score[0] === best.score[0] && score[1] < best.score[1])) {
        best = { y, score };
      }
    }
    if (!best) {
      const expected = shadowExpected(x.e);

      row.onlyPoll++;
      row.expected += expected ? 1 : 0;
      onlyPoll.push({ ...shadowLine(x.e, x.t), expected });
      continue;
    }
    best.y.paired = true;
    row.matched++;
    row.latency.push(Math.round((best.y.t - x.t) / 1000));
    for (const f of SHADOW_FACTS) {
      const a = shadowAt(x.e.payload, f);
      const b = shadowAt(best.y.e.payload, f);

      // A fact neither event carries (an issue has no review) is not a disagreement.
      if (a !== undefined || b !== undefined) {
        facts[f][JSON.stringify(a ?? null) === JSON.stringify(b ?? null) ? 'agree' : 'differ']++;
      }
    }
  }
  const onlyShadow = [];

  // A shadow event just outside the window could pair with a poll event inside it; one that did
  // not is counted only when it is inside the window itself.
  for (const x of made.filter((y) => y.t >= from && y.t <= to)) {
    named(x.e.name).shadow++;
    if (!x.paired) {
      named(x.e.name).onlyShadow++;
      onlyShadow.push(shadowLine(x.e, x.t));
    }
  }
  const all = [];
  const rows = {};

  for (const [name, row] of Object.entries(byName).sort(([a], [b]) => a.localeCompare(b))) {
    all.push(...row.latency);
    rows[name] = { ...row, latency: shadowSpread(row.latency) };
  }
  const total = (field) => Object.values(byName).reduce((n, row) => n + row[field], 0);
  const newest = (list) => list.sort((a, b) => String(b.seenAt).localeCompare(String(a.seenAt))).slice(0, sample);

  return {
    window:     { from: new Date(from).toISOString(), to: new Date(to).toISOString(), toleranceS: Math.round(toleranceMs / 1000) },
    totals:     {
      poll: total('poll'), shadow: total('shadow'), matched: total('matched'), onlyPoll: total('onlyPoll'), expected: total('expected'), onlyShadow: total('onlyShadow'),
    },
    latency:    shadowSpread(all),
    byName:     rows,
    facts,
    onlyPoll:   newest(onlyPoll),
    onlyShadow: newest(onlyShadow),
    // A name the poll recorded that no rule covers: one added to the poll and not to the shadow.
    unruled:    Object.keys(rows).filter((name) => !SHADOW_RULES[name]),
  };
}
