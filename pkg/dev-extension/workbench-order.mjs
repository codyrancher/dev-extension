// The Workbench's order (the person, 2026-12-01: "the order should be similar to the workspaces, but some of them
// don't have a workspace"): every card in the sidebar's ranks (stage-derive.mjs attentionRank) - an agent asking, then
// what is the person's to move, then what waits on somebody else, then what is moving or not started, done last. A card
// with a workspace is ranked as its workspace is, or by its own state when that is more urgent (a red check under a PR
// in review); one without by its own state alone, the tone its left edge is drawn in (next-up-tone.mjs). Inside a
// rank, a milestone due soon first, then the kind of work, then by the last change (workbenchWithin), Dependabot's cards last
// and in their own order (WORKBENCH_AS_RANKED); while focus is in the list it is held
// still (NextUpWidget's frozen order), so nothing shuffles under the pointer. Pure, for tests/workbench-order.test.mjs.

import { ATTENTION_RANK } from './stage-derive.mjs';
import { milestoneDue } from './next-up-refs.mjs';
import { ROOM_LINE } from './room-words.mjs';

/** A card's tone (next-up-tone.mjs) as the sidebar's rank. */
export const TONE_RANK = {
  asking:     ATTENTION_RANK.asking,
  attention:  ATTENTION_RANK.mine,
  error:      ATTENTION_RANK.mine,
  waiting:    ATTENTION_RANK.theirs,
  working:    ATTENTION_RANK.moving,
  background: ATTENTION_RANK.moving,
  muted:      ATTENTION_RANK.moving,
  done:       ATTENTION_RANK.done,
};

/** Before every rank of the sidebar's: a workspace to delete frees memory and disk now (the person, 2026-12-24). */
export const CLEANUP_RANK = 0.5;

/** Just before In progress: what waits in line for room on this Rancher (room.ts), whose rows are no cards. */
export const IN_LINE_RANK = ATTENTION_RANK.moving - 0.5;

/** A card's rank: its tone's, and its workspace's (attentionRank) when it has one, whichever needs the person more. */
export function workbenchRank(tone, workspaceRank = 0, task = '') {
  if (task === 'workspace-merged') {
    return CLEANUP_RANK;
  }
  const own = TONE_RANK[tone] ?? ATTENTION_RANK.moving;

  return workspaceRank > 0 ? Math.min(own, workspaceRank) : own;
}

/**
 * What kind of work a card's task is (next-up.mjs placedAs), for the order inside a section (the design review,
 * 2026-12-01: "unblocking a teammate beats starting backlog"): 0 somebody waits on the person's review; 1 checks fail on
 * the person's open pull request; 2 nobody is asked to review it again (the person, 2026-12-28: "after reviews in
 * priority", "coming after the CI failing"); 3 a reviewer waits on the person's answer; 4 it is stuck (conflicts, nobody
 * asked yet, a draft's red checks); 5 work under way; 6 not started; 7 Dependabot's bumps and advisories, after all of
 * the person's own, as in Next up's table (the person, 2026-12-23: "I should see my workspaces that are already in code
 * or draft pr to come before dependabot"). A task not listed is 5.
 */
export const WORKBENCH_KIND = {
  'review-post': 0, 'review-findings': 0, 'review-response': 0, 'review-look-again': 0, 'review-asked': 0, 'review-unstarted': 0,
  'pr-red': 1, rerequest: 2,
  'reply-drafts': 3, 'changes-requested': 3, 'fix-feedback': 3,
  conflicts: 4, 'draft-red': 4, 'needs-reviewers': 4, 'jira-urgent': 4,
  'issue-not-started': 6, 'docs-not-started': 6, 'jira-bug': 6, 'pick-up': 6,
  dependabot: 7,
};

/**
 * Waiting on others has its own kinds (the design review's second round, 2026-12-01: the section is where the
 * person decides whom to nudge): 0 the person's own work waiting on somebody - the longest waiting first; 1 what the
 * person reviewed and its author now moves - the latest activity first, so one abandoned for weeks sinks; 2 a
 * Dependabot card (its review's workspace waiting), after both.
 */
export const WORKBENCH_THEIRS_KIND = { 'pr-ongoing': 0, 'docs-in-progress': 0, dependabot: 2 };

/**
 * Tasks whose cards keep Next up's own order among themselves, the order they came in: no milestone or date moves them.
 * Dependabot orders its cards itself (next-up.mjs dependabotItems: by its review's verdict and checks, an advisory by
 * its severity), and a bump's milestone is the release it ships in, not a deadline of the person's: a bump in a
 * milestone due soon does not jump ahead of the person's own work.
 */
export const WORKBENCH_AS_RANKED = ['dependabot'];

/** An epic is a plan, not a fix to start (the design review's second round): as late as work not started. */
export const workbenchEpic = (item) => /^\s*\[epic\]/i.test(String(item?.title || '').replace(/^#\d+\s+/, '')) || (item?.labels || item?.data?.issue?.labels || []).some((l) => /(^|\/)epic$/i.test(String(l?.name || l)));

/**
 * What orders a card inside its section, `{ soon, due, kind, milestone, updated }` (workbenchOrder compares them in
 * that order). `soon` 0 is a milestone overdue or due within two weeks - drawn red or amber (next-up-refs.mjs
 * milestoneDue) - soonest first; then the kind of work (WORKBENCH_KIND); then a card with a milestone (Jira's fix
 * version too) before one without; then by the date the card says ("Updated 3 days ago": its pull request's, else its
 * issue's) - the most recent first, except in Waiting on others, where the longest waiting is first (who to nudge).
 */
export function workbenchWithin({
  milestone = null, refs = [], task = '', epic = false,
} = {}, now = Date.now()) {
  const ranked = WORKBENCH_AS_RANKED.includes(task);
  const due = Date.parse(milestone?.due || '');
  const soon = !ranked && ['error', 'attention'].includes(milestoneDue(milestone?.due, now)?.tone);
  const dated = ranked ? [] : (refs || []).filter((r) => r?.updatedAt && Number.isFinite(Date.parse(r.updatedAt)));
  const lead = dated.find((r) => r.kind === 'pr') || dated[0];

  return {
    soon:      soon ? 0 : 1,
    due:       soon ? due : 0,
    kind:      epic ? 6 : (WORKBENCH_KIND[task] ?? 5),
    theirs:    WORKBENCH_THEIRS_KIND[task] ?? 1,
    milestone: milestone?.title && !ranked ? 0 : 1,
    updated:   lead ? Date.parse(lead.updatedAt) : 0,
  };
}

/**
 * The cards in rank order. Inside a rank, by `withinOf(item)` (workbenchWithin's answer) when given, else in the order
 * they came in. `rankOf(item)` is workbenchRank's answer for a card.
 */
export function workbenchOrder(items, rankOf, withinOf = null) {
  const by = (a, b) => {
    if (!a.within || !b.within) {
      return 0;
    }
    const x = a.within;
    const y = b.within;
    // Waiting on others: the person's own work first, the longest waiting first; what they reviewed after it, and
    // everywhere else, the latest change first. Undated cards last.
    const theirs = a.rank === ATTENTION_RANK.theirs;
    const kind = theirs ? x.theirs - y.theirs : x.kind - y.kind;
    const stale = theirs && x.theirs === 0;
    const when = (x.updated && y.updated) ? (stale ? x.updated - y.updated : y.updated - x.updated) : (y.updated ? 1 : 0) - (x.updated ? 1 : 0);

    return (x.soon - y.soon) || (x.due - y.due) || kind || (x.milestone - y.milestone) || when;
  };

  return (items || []).map((item, at) => ({
    item, at, rank: rankOf(item), within: withinOf ? withinOf(item) : null,
  }))
    .sort((a, b) => (a.rank - b.rank) || by(a, b) || (a.at - b.at))
    .map((x) => x.item);
}

/**
 * The Workbench's sections, in rank order (the designer's pass, 2026-12-01: a hundred cards in one stream hid what
 * waits on others behind what is the person's): each rank its own heading, count and few words, its first cards on
 * show and the rest behind its own Show more. An agent asking is never folded away.
 */
export const WORKBENCH_SECTIONS = [
  {
    rank: CLEANUP_RANK, id: 'cleanup', title: 'Ready to delete', hint: 'Merged: the workspace only takes up memory and disk now', cap: 3,
  },
  {
    rank: ATTENTION_RANK.asking, id: 'asking', title: 'Agents asking you', hint: 'Stopped until you answer', cap: Infinity,
  },
  {
    rank: ATTENTION_RANK.mine, id: 'mine', title: 'Your turn', hint: 'Yours to move: a review, feedback, a fix', cap: 6,
    // A review, a red pull request and a re-request are never behind Show more while one of each is there.
    keep: [0, 1, 2],
  },
  {
    rank: ATTENTION_RANK.theirs, id: 'theirs', title: 'Waiting on others', hint: 'Someone else moves next: a reviewer, the author, a check', cap: 3,
  },
  {
    rank: IN_LINE_RANK, id: 'in-line', title: ROOM_LINE.title, hint: ROOM_LINE.about, cap: Infinity,
  },
  {
    rank: ATTENTION_RANK.moving, id: 'moving', title: 'In progress', hint: 'An agent is working, or it has not started', cap: 3,
  },
  {
    rank: ATTENTION_RANK.done, id: 'done', title: 'Ready to wrap up', hint: 'Approved or ready: merge it, mark it ready', cap: 3,
  },
];

/** How many more cards a section's Show more brings: a step, not the whole of a long section at once. */
export const WORKBENCH_STEP = 20;

/** At most this many cards of one kind among a section's first ones. */
export const WORKBENCH_PER_KIND = 3;

/**
 * A section's first `cap` cards with no more than WORKBENCH_PER_KIND of one kind (`kindOf`), the rest after them in
 * their order (the design review's second round: six reviews first hid the person's own red pull requests behind Show
 * more). Fewer kinds than that fill up from the rest, in order. Each kind in `keep` that has a card has a place held for
 * its first one.
 */
export function spread(items, cap, kindOf = null, keep = []) {
  if (!kindOf || !Number.isFinite(cap) || items.length <= cap) {
    return items;
  }
  const first = [];
  const later = [];
  const count = new Map();
  const held = new Set(items.map(kindOf).filter((kind) => keep.includes(kind)));

  for (const item of items) {
    const kind = kindOf(item);
    const had = count.get(kind) || 0;

    if (first.length + held.size - (held.has(kind) ? 1 : 0) < cap && had < WORKBENCH_PER_KIND) {
      first.push(item);
      held.delete(kind);
      count.set(kind, had + 1);
    } else {
      later.push(item);
    }
  }
  while (first.length < cap && later.length) {
    first.push(later.shift());
  }

  return [...first, ...later];
}

/**
 * The ordered cards as sections, `[{ ...section, items, shown }]`, only those with cards: `shown` its first `cap`, and
 * WORKBENCH_STEP more for each time the person asked (`opened[id]`, a count; `true` for every one). `lines` is what waits
 * in line: the items of its own section, which shows no cards.
 */
export function workbenchSections(items, rankOf, opened = {}, kindOf = null, lines = []) {
  return WORKBENCH_SECTIONS.map((section) => {
    if (section.rank === IN_LINE_RANK) {
      return { ...section, items: lines, shown: [] };
    }
    const mine = spread((items || []).filter((item) => (rankOf(item) || ATTENTION_RANK.moving) === section.rank), section.cap, kindOf, section.keep);
    const asked = opened[section.id];
    const count = asked === true ? mine.length : section.cap + (Number(asked) || 0) * WORKBENCH_STEP;

    return { ...section, items: mine, shown: mine.slice(0, count) };
  }).filter((section) => section.items.length);
}
