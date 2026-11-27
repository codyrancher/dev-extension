// A finished task leaves Next up at once (nextup-done-removal.md): what to do with each `dev:task-done` event the
// workspace sends after a write of the person's succeeded. Pure, its effects handed in, so a node test counts them.
//
// - The card goes at once: `finish(detail, at)` records the mark that hides it (next-up.mjs finishedHides) until a
//   read shows a newer reason for it.
// - Then that subject alone is read again at once, ignoring the per-PR throttle: when the workspace modal closes,
//   or TASK_DONE_REREAD_MS after the event when none is open (`reread(details)`, one call for all that piled up).

/** How long after a finished task with no modal open its subject is read again. */
export const TASK_DONE_REREAD_MS = 2000;

/**
 * `{ finish(detail, at), reread(details[]), modalOpen(), later(fn, ms) }` → `{ heard(detail), modalClosed() }`.
 * `heard` takes each event's detail; `modalClosed` is called when the last workspace modal closes.
 */
export function taskDoneFollower({
  finish, reread, modalOpen = () => false, later = (fn, ms) => setTimeout(fn, ms), now = () => Date.now(),
}) {
  let waiting = [];
  let timer = false;

  const flush = () => {
    timer = false;
    if (!waiting.length) {
      return;
    }
    const details = waiting;

    waiting = [];
    reread(details);
  };

  return {
    heard(detail) {
      if (!detail || typeof detail !== 'object') {
        return;
      }
      finish(detail, now());
      waiting.push(detail);
      if (!modalOpen() && !timer) {
        timer = true;
        later(flush, TASK_DONE_REREAD_MS);
      }
    },

    modalClosed() {
      flush();
    },
  };
}
