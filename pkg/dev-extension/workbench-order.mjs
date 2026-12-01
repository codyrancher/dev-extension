// The Workbench's order (the person, 2026-12-01: "the order should be similar to the workspaces, but some of them
// don't have a workspace"): every card in the sidebar's ranks (stage-derive.mjs attentionRank) - an agent asking, then
// what is the person's to move, then what waits on somebody else, then what is moving or not started, done last. A card
// with a workspace is ranked as its workspace is, or by its own state when that is more urgent (a red check under a PR
// in review); one without by its own state alone, the tone its left edge is drawn in (next-up-tone.mjs). Inside a
// rank the list keeps the order it had, so nothing shuffles. Pure, for tests/workbench-order.test.mjs.

import { ATTENTION_RANK } from './stage-derive.mjs';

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

/** The cards in rank order, each rank in the order it came in. `rankOf(item)` is workbenchRank's answer for a card. */
export function workbenchOrder(items, rankOf) {
  return (items || []).map((item, at) => ({ item, at, rank: rankOf(item) }))
    .sort((a, b) => (a.rank - b.rank) || (a.at - b.at))
    .map((x) => x.item);
}
