// Gate background hub sockets, pollers, and settings reads while Workbench has not been set up on this cluster yet.
//
// On a fresh install (before Cluster Setup runs, and while Cluster Setup is installing services), dev-api and
// ui-aggregator-api do not exist yet. Without this hold, main.ts's live feed and settings reader, plus DevShell's
// background watchers, flood the browser console with 404s, WebSocket handshake failures, and 401s on the raw
// service proxy before the aggregator is available.
//
// Defaults to `ready` so standalone unit tests that import events.ts or settings-source.ts without booting main.ts
// run immediately. main.ts calls `holdUntilSetUp()` on boot; install-gate.ts releases it as soon as the cluster is
// confirmed set up (or for non-admins, who probe GET /me directly), or marks it `pending` while setup awaits consent
// or runs, and install-readiness.ts releases it once Cluster Setup finishes.
//
// A plain module, for the node tests and the rigs.

/** Safety bound for the initial `checking` phase only, so an already-set-up cluster never hangs if discovery stalls. */
export const SETUP_CHECK_WAIT_MS = 15_000;

export const setupHold = { state: 'ready', waitMs: SETUP_CHECK_WAIT_MS };

const listeners = new Set();
const onceWaiters = new Set();
let checkTimer = null;

function clearCheckTimer() {
  if (checkTimer) {
    clearTimeout(checkTimer);
    checkTimer = null;
  }
}

/** Whether background dev-api pollers and hub sockets should wait for Cluster Setup. */
export function setupHeld() {
  return setupHold.state !== 'ready';
}

/** Called at product boot (main.ts) so background pollers wait for install-gate.ts's cluster check. */
export function holdUntilSetUp() {
  if (setupHold.state !== 'ready') {
    return;
  }
  setupHold.state = 'checking';
  clearCheckTimer();
  checkTimer = setTimeout(() => {
    checkTimer = null;
    if (setupHold.state === 'checking') {
      releaseSetupHold();
    }
  }, setupHold.waitMs);
  checkTimer?.unref?.();
}

/** Cluster is known to need setup or is currently bootstrapping: hold indefinitely until setup completes. */
export function markSetupPending() {
  clearCheckTimer();
  setupHold.state = 'pending';
}

/** Cluster is set up (or setup finished, or dev-api answered): wake all held pollers and hub watches. */
export function releaseSetupHold() {
  clearCheckTimer();
  const wasHeld = setupHold.state !== 'ready';

  setupHold.state = 'ready';
  if (!wasHeld) {
    return;
  }
  const waiters = [...onceWaiters];

  onceWaiters.clear();
  for (const fn of waiters) {
    try {
      fn();
    } catch {
      // One waiter failing must not block the rest from waking up.
    }
  }
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // One listener failing must not block the rest from waking up.
    }
  }
}

/** Subscribe to setup-hold releases (used by events.ts to wake registered watches). Returns an unsubscribe function. */
export function onSetupReleased(fn) {
  listeners.add(fn);

  return () => listeners.delete(fn);
}

/** Run `fn` now if setup is ready, or once when `releaseSetupHold()` fires. Returns a cancel function. */
export function whenSetupReleased(fn) {
  if (!setupHeld()) {
    fn();

    return () => {};
  }
  onceWaiters.add(fn);

  return () => onceWaiters.delete(fn);
}
