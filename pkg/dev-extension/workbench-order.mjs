// The Workbench's order (the person, 2026-12-01: "the order should be similar to the workspaces, but some of them
// don't have a workspace"): every card in the sidebar's ranks (stage-derive.mjs attentionRank) - an agent asking, then
// what is the person's to move, then what waits on somebody else, then what is moving or not started, done last. A card
// with a workspace is ranked as its workspace is, or by its own state when that is more urgent (a red check under a PR
// in review); one without by its own state alone, the tone its left edge is drawn in (next-up-tone.mjs). Inside a
// rank, a milestone due soon first, then the kind of work, then by the last change (workbenchWithin); while focus is in the list it is held
// still (NextUpWidget's frozen order), so nothing shuffles under the pointer. Pure, for tests/workbench-order.test.mjs.

import { ATTENTION_RANK } from './stage-derive.mjs';
import { milestoneDue } from './next-up-refs.mjs';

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

/** A card's rank: its tone's, and its workspace's (attentionRank) when it has one, whichever needs the person more. */
export function workbenchRank(tone, workspaceRank = 0) {
  const own = TONE_RANK[tone] ?? ATTENTION_RANK.moving;

  return workspaceRank > 0 ? Math.min(own, workspaceRank) : own;
}

/**
 * What kind of work a card's task is, for the order inside a section (the design review, 2026-12-01: "unblocking a
 * teammate beats starting backlog"): 0 somebody waits on the person's review; 1 a reviewer waits on the person's
 * answer; 2 the person's pull request is stuck (conflicts, red checks, nobody asked); 3 work under way; 4 not started.
 * A task not listed is 3.
 */
export const WORKBENCH_KIND = {
  'review-post': 0, 'review-findings': 0, 'review-response': 0, 'review-look-again': 0, 'review-asked': 0, 'review-unstarted': 0,
  'reply-drafts': 1, 'changes-requested': 1, 'fix-feedback': 1, rerequest: 1,
  conflicts: 2, 'pr-red': 2, 'needs-reviewers': 2, 'jira-urgent': 2,
  'issue-not-started': 4, 'docs-not-started': 4, 'jira-bug': 4, 'pick-up': 4,
};

/**
 * What orders a card inside its section, `{ soon, due, kind, milestone, updated }` (workbenchOrder compares them in
 * that order). `soon` 0 is a milestone overdue or due within two weeks - drawn red or amber (next-up-refs.mjs
 * milestoneDue) - soonest first; then the kind of work (WORKBENCH_KIND); then a card with a milestone (Jira's fix
 * version too) before one without; then by the date the card says ("Updated 3 days ago": its pull request's, else its
 * issue's) - the most recent first, except in Waiting on others, where the longest waiting is first (who to nudge).
 */
export function workbenchWithin({ milestone = null, refs = [], task = '' } = {}, now = Date.now()) {
  const due = Date.parse(milestone?.due || '');
  const soon = ['error', 'attention'].includes(milestoneDue(milestone?.due, now)?.tone);
  const dated = (refs || []).filter((r) => r?.updatedAt && Number.isFinite(Date.parse(r.updatedAt)));
  const lead = dated.find((r) => r.kind === 'pr') || dated[0];

  return {
    soon:      soon ? 0 : 1,
    due:       soon ? due : 0,
    kind:      WORKBENCH_KIND[task] ?? 3,
    milestone: milestone?.title ? 0 : 1,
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
    // Waiting on others: the longest waiting first; everywhere else the latest change first. Undated cards last.
    const stale = a.rank === ATTENTION_RANK.theirs;
    const when = (x.updated && y.updated) ? (stale ? x.updated - y.updated : y.updated - x.updated) : (y.updated ? 1 : 0) - (x.updated ? 1 : 0);

    return (x.soon - y.soon) || (x.due - y.due) || (x.kind - y.kind) || (x.milestone - y.milestone) || when;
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
    rank: ATTENTION_RANK.asking, id: 'asking', title: 'Agents asking you', hint: 'Stopped until you answer', cap: Infinity,
  },
  {
    rank: ATTENTION_RANK.mine, id: 'mine', title: 'Your turn', hint: 'Yours to move: a review, feedback, a fix', cap: 6,
  },
  {
    rank: ATTENTION_RANK.theirs, id: 'theirs', title: 'Waiting on others', hint: 'A reviewer, a check or the reporter has it', cap: 3,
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

/**
 * The ordered cards as sections, `[{ ...section, items, shown }]`, only those with cards: `shown` its first `cap`, and
 * WORKBENCH_STEP more for each time the person asked (`opened[id]`, a count; `true` for every one).
 */
export function workbenchSections(items, rankOf, opened = {}) {
  return WORKBENCH_SECTIONS.map((section) => {
    const mine = (items || []).filter((item) => (rankOf(item) || ATTENTION_RANK.moving) === section.rank);
    const asked = opened[section.id];
    const count = asked === true ? mine.length : section.cap + (Number(asked) || 0) * WORKBENCH_STEP;

    return { ...section, items: mine, shown: mine.slice(0, count) };
  }).filter((section) => section.items.length);
}
