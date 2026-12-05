/**
 * A dialog's own history entry: the mark it is pushed with, and whether a Back landed on it.
 *
 * A layer that Back closes (the conversation dialog, the conversation list) keeps an entry at the same address while it
 * is up, pushed as `{ ...history.state, [key]: mark }`. The spread has to stay: it keeps vue-router's position, and the
 * marks of the layers under it, which they read to tell that a Back has not gone past them. So a mark is copied into
 * every entry pushed over it, and an entry outlives the page that pushed it: a reload (a Live tab reloads onto each
 * build) stays on the entry it was on, marks and all, and the page that comes up pushes its own over it.
 *
 * A mark that said only what kind of layer it was (`true`, a count) was then found on entries that were not the
 * layer's own. Its × goes back through history and closes on the pop that leaves its mark behind; it landed on a copy,
 * took it for its own entry, and did nothing, so it took two or three presses to close (2026-12-05). A mark is an id of
 * the one entry it was pushed for, never given to another, in this page or a reload of it.
 *
 * Pure, for node tests: every name here starts with `historyEntry`.
 */

let historyEntrySeq = 0;

/** A mark no other entry has or will have. `kind` says whose it is, for a person reading `history.state`. */
export function historyEntryMark(kind = 'layer') {
  historyEntrySeq += 1;

  return `${ kind }:${ Date.now().toString(36) }.${ historyEntrySeq }.${ Math.random().toString(36).slice(2, 8) }`;
}

/** The state of a new entry marked `mark` under `key`, pushed over the entry whose state is `state` (history.state). */
export function historyEntryState(state, key, mark) {
  return { ...(state && typeof state === 'object' ? state : {}), [key]: mark };
}

/** Whether `state` (history.state) is the entry pushed with `mark` under `key`, or an entry pushed over it. */
export function historyEntryIs(state, key, mark) {
  return !!mark && !!state && typeof state === 'object' && state[key] === mark;
}
