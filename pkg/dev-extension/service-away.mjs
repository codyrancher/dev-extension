// Whether Workbench's service (dev-api) is answering this page at all, for the shell's one line about it (DevShell.vue).
// Every page reads through it, and while it was away, as in a release, each page said its own untrue thing and none
// said why. It is away when reads of two different routes failed at the road to it, none has been answered and no push
// has come since the first of them.

/** The road's own answers for a service with nothing behind it. A read the browser never sent (0) says nothing of it. */
const NOBODY_THERE = new Set([502, 503, 504]);

/** With no read for this long (a hidden tab makes none), what failed before says nothing about now. */
const STALE_MS = 60_000;

/** How long before it is said, and before it is no longer called a restart. */
const SAID_AFTER_MS = 10_000;
const TOO_LONG_MS = 120_000;

let since = 0;
let last = 0;
const failed = new Set();

/** Something came from it: a push, or a read's answer. */
export function serviceHeard() {
  since = 0;
  failed.clear();
}

/** One read of it, by its route's shape and the status it ended with (page-calls.ts notes every one). */
export function serviceRead(route, status, now = Date.now()) {
  if (status === 200) {
    serviceHeard();
  } else if (NOBODY_THERE.has(status)) {
    if (!since || now - last > STALE_MS) {
      serviceHeard();
      since = now;
    }
    last = now;
    failed.add(route);
  }
}

/** '' while it answers, 'restarting' once it has not for ten seconds, 'silent' after two minutes. */
export function serviceAway(now = Date.now()) {
  const forMs = since && failed.size > 1 && now - last <= STALE_MS ? now - since : 0;

  return forMs < SAID_AFTER_MS ? '' : forMs < TOO_LONG_MS ? 'restarting' : 'silent';
}
