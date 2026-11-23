/**
 * Conversation tabs in the order somebody dragged them into (2026-11-23).
 *
 * A strip drew its conversations in the order they were made, which nobody could change: the one being
 * worked in could sit between two that were done with. ConversationTabbed reorders on a drag, or on
 * Alt+Shift+Left/Right, and says the new order; the strip's owner keeps it here, per strip and in this
 * browser - it is how this person likes the strip laid out, not a fact about the conversations - and
 * draws its tabs in it. A conversation the kept order has not met yet goes at the end, where a new tab
 * has always appeared.
 */
import { readKept, writeKept } from './page-memory.mjs';

const KEY = (strip) => `tab-order:${ strip }`;

/** The order kept for a strip, as tab names; [] for none or one that cannot be read. */
export function readTabOrder(strip) {
  try {
    const order = JSON.parse(readKept(KEY(strip)) || '[]');

    return Array.isArray(order) ? order.filter((name) => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

/** Keep a strip's order. Only the names it had: an ended conversation's name is not carried for ever. */
export function writeTabOrder(strip, order) {
  writeKept(KEY(strip), order.length ? JSON.stringify(order.slice(0, 200)) : '');
}

/** `items` in the kept order, the ones it does not name after them in their own order. */
export function orderedBy(items, order, keyOf = (item) => item.id) {
  const at = new Map((order || []).map((name, i) => [name, i]));
  const known = items.filter((item) => at.has(keyOf(item))).sort((a, b) => at.get(keyOf(a)) - at.get(keyOf(b)));

  return [...known, ...items.filter((item) => !at.has(keyOf(item)))];
}

/**
 * `names` with `moved` taken out and put beside `target` - after it when `after`, else before - or null
 * when that is where it already was, so a drop in place is no reorder.
 */
export function movedTabOrder(names, moved, target, after) {
  if (!names.includes(moved) || !names.includes(target) || moved === target) {
    return null;
  }
  const rest = names.filter((name) => name !== moved);
  const at = rest.indexOf(target) + (after ? 1 : 0);
  const next = [...rest.slice(0, at), moved, ...rest.slice(at)];

  return next.join('\n') === names.join('\n') ? null : next;
}

/** `names` with `moved` stepped `by` places (-1 left, 1 right), or null at the end it is stepping past. */
export function steppedTabOrder(names, moved, by) {
  const from = names.indexOf(moved);
  const to = from + by;

  if (from < 0 || to < 0 || to >= names.length) {
    return null;
  }
  const next = [...names];

  next.splice(from, 1);
  next.splice(to, 0, moved);

  return next;
}
