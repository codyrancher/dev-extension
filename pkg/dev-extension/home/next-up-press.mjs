/**
 * Whether a Next up write comes from the person's own press (the spec's hard rule, 2026-11-27: nothing
 * writes to GitHub, starts an agent, sends keys or marks anything without a press on that item's own
 * control). Every runner in home/next-up-run.ts takes the event that pressed it and refuses without one,
 * so a timer, a watcher or a data update that reached a runner would do nothing. Pure, for tests.
 */

/** The events a press arrives as: a click (Enter and Space on a button are clicks), or a key on a control. */
export const PRESS_EVENTS = ['click', 'keydown', 'keyup', 'pointerup', 'submit'];

/** True only for an event a person made: of a press type, and not synthesized by script when the browser can tell. */
export function pressed(event) {
  return !!event && typeof event === 'object' && PRESS_EVENTS.includes(event.type) && event.isTrusted !== false;
}

/** What a runner answers when it was not pressed: nothing happened, and why. */
export const NOT_PRESSED = Object.freeze({ ok: false, cancelled: true, error: 'Nothing runs without a press.' });
