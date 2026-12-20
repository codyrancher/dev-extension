// Where a chat's log goes for the question card at its end (spec QH2; ask-inline-design.md section 1). The drawer's
// ChatPane and InlineChat's ChatTurns each scroll their own log, and both keep to these two rules.

/** The room left above a card shown from its top, as a landing leaves it (design/attention.ts). */
export const ASK_TOP_GAP = 8;

/**
 * Where a card is shown when it is brought into view: whole at the end when it fits, else from its top, so it reads
 * from its first line while its answer row holds to the bottom of the view (ChatQuestion's StickyBar). `null` is the
 * end of the log; a number is the scrollTop that puts the card's top at the top.
 *
 * @param {{ scrollTop: number, clientHeight: number, getBoundingClientRect(): DOMRect } | null} log
 * @param {{ offsetHeight: number, getBoundingClientRect(): DOMRect } | null} card
 */
export function askTop(log, card) {
  if (!log || !card || card.offsetHeight <= log.clientHeight) {
    return null;
  }

  return Math.max(0, Math.round(log.scrollTop + card.getBoundingClientRect().top - log.getBoundingClientRect().top - ASK_TOP_GAP));
}

/**
 * Whether a change in the log's size is followed to the bottom, for a log that is there. What the history drew is
 * followed, and so is the log's own box changing. What the open card drew inside itself (a countdown, the next of
 * several questions, a picker's rows) is not: once it is in view, nothing in it moves the view. A card that has just
 * arrived is not followed either, because its arrival placed it (askTop).
 *
 * `seen` holds the last sizes for the caller, and is updated on every call.
 *
 * @param {{ stack?: number, card?: object | null, height?: number }} seen
 * @param {number} stack the height of what the log holds
 * @param {object | null} card the open card's element, or null
 * @param {number} height its height
 */
export function followsGrowth(seen, stack, card, height) {
  const before = { stack: seen.stack ?? stack, card: seen.card ?? null, height: seen.height ?? 0 };

  seen.stack = stack;
  seen.card = card || null;
  seen.height = card ? height : 0;
  if (!card) {
    return true;
  }
  if (before.card !== card) {
    return false;
  }
  const grew = height - before.height;

  return !(grew !== 0 && stack - before.stack === grew);
}
