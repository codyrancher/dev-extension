// Conversations made whose pane start met the hold on restarts (CC-5): a fork dev-api answered `started: false` with
// `startsLater.held` (W5), its transcript copied and its pane started by dev-api once the hold is over. Until then its
// chat says when, in UP-4's words, rather than that it is resting; after `until` it is an ordinary resting conversation.

import { reactive } from 'vue';

/** By conversation id: `{ busy, until }`, while the hold lasts. */
export const startHolds = reactive({});

const timers = new Map();

/** Forget one: its pane started, or the hold is over. */
export function releaseStart(id) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  delete startHolds[id];
}

/** Keep a held start for `id` until its `until`; nothing for a start that was not held or has no time it goes by. */
export function holdStart(id, held, now = Date.now()) {
  const left = Date.parse(held?.until || '') - now;

  if (!id || !(left > 0)) {
    return false;
  }
  releaseStart(id);
  startHolds[id] = { busy: held.busy ?? null, until: held.until };
  timers.set(id, setTimeout(() => releaseStart(id), left));

  return true;
}

/** The fork answer's hold, kept for its chat (B's W5: `started: false`, `startsLater: { note, held? }`). */
export function holdForkStart(forked, now = Date.now()) {
  return !!forked && forked.started === false && holdStart(String(forked.id || ''), forked.startsLater?.held, now);
}

/** When the held start of `id` goes, or null. */
export function startHeldOf(id) {
  return startHolds[id] || null;
}
