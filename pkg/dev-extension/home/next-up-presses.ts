// The person's last press anywhere on the page, for Next up's runners (next-up-press.mjs): a split button's
// pick and a menu item hand on an id, not their event, so the press is heard here as it happens, in the
// capture phase, and a runner is given it only while it is fresh. A timer or a watcher that reached a
// runner finds no press within the window and does nothing.
let last: Event | null = null;
let at = 0;
let listening = false;

/** How long a press stays the one that asked: a confirmation in between is answered by its own press. */
const FRESH_MS = 1500;

function hear(event: Event) {
  if (event.isTrusted) {
    last = event;
    at = Date.now();
  }
}

/** Start hearing presses (once per page). */
export function listenForPresses() {
  if (listening || typeof window === 'undefined') {
    return;
  }
  listening = true;
  window.addEventListener('click', hear, true);
  window.addEventListener('keydown', hear, true);
}

/** The press that is asking now, or null when none is fresh. */
export function pressNow(): Event | null {
  return last && Date.now() - at < FRESH_MS ? last : null;
}
