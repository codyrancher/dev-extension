/**
 * How often the hub reads a path that is pushed when it changes, and the memo that keeps the reads
 * it still makes cheap (step 5 of the data-model refactor, agents/docs/data-model/proposed-model.md §6).
 *
 * `/vpn` and `/tools/<ws>` are published by the routes that change them, so their read on a timer
 * is only a floor: how stale a change nobody announced can get. Most of the time nothing is moving
 * and a minute is plenty. What is not announced is a thing moving on its own - the VPN pod working
 * through a login, a tool's pod becoming ready or a stopped one draining - and only then is the
 * floor short. Each floor is a function of the path's last answer, which the hub asks after every
 * read.
 *
 * No imports, because scripts/gen-dev-api.mjs inlines this into server.mjs; the clock comes in as
 * an argument, so tests/refactor-step5.test.mjs runs all of it as it is.
 */

/**
 * A loop whose last page has left is kept this long with its answer in hand. A navigation closes
 * the event stream and opens another at once, and without this every topic was read again on the
 * way back in.
 */
export const HUB_LINGER_MS = 30_000;

export const VPN_IDLE_EVERY_MS = 60_000;
export const VPN_BUSY_EVERY_MS = 5_000;

/** The phases the VPN pod passes through by itself, which nothing in dev-api is told about. */
const VPN_MOVING_PHASES = ['starting', 'connecting', 'challenge', 'reconnecting'];

/**
 * How long until `/vpn` is read again, from what it last answered.
 *
 * @param {object|undefined} status The last answer of GET /vpn.
 * @param {boolean} loggingIn Whether a login is under way in this process.
 * @returns {number} Milliseconds.
 */
export function vpnWatchEvery(status, loggingIn = false) {
  if (loggingIn || VPN_MOVING_PHASES.includes(status?.phase)) {
    return VPN_BUSY_EVERY_MS;
  }
  // Something is waiting on a login that the store cannot make yet, or that could not be read. The
  // person fills it in on Settings, which writes the Secret directly, so this read is the only way the
  // prompt finds out; a read that failed is tried again as soon.
  if (status?.asks?.length && status.configured !== true) {
    return VPN_BUSY_EVERY_MS;
  }

  return VPN_IDLE_EVERY_MS;
}

export const TOOLS_IDLE_EVERY_MS = 60_000;
export const TOOLS_BUSY_EVERY_MS = 10_000;

/**
 * How long until `/tools/<ws>` is read again, from what it last answered: short while one of its
 * leased tools is coming up or going away. The shared ones (the browser, rancher-master) are not
 * started or stopped from here, so they never hold the floor down.
 *
 * @param {object|undefined} answer The last answer of GET /tools/<ws>: `{ workspace, tools }`.
 * @returns {number} Milliseconds.
 */
export function toolsWatchEvery(answer) {
  const tools = Array.isArray(answer?.tools) ? answer.tools : [];
  const moving = tools.some((tool) => tool && !tool.shared && tool.running && (!tool.ready || tool.removing));

  return moving ? TOOLS_BUSY_EVERY_MS : TOOLS_IDLE_EVERY_MS;
}

/**
 * When a loop a page has just come back to should read: at once if a change was announced while
 * nobody was watching, or if its floor has passed; otherwise when the floor falls due.
 *
 * @param {object} watch `readAt` (0 when it never read), `every` (its floor now), `stale`.
 * @param {number} now The clock.
 * @returns {number} Milliseconds from now.
 */
export function hubReadIn({ readAt = 0, every = 0, stale = false }, now) {
  if (stale || !readAt) {
    return 0;
  }

  return Math.max(0, readAt + every - now);
}

export const SECRET_STORES_HOLD_MS = 30_000;
export const RANCHER_MASTER_HOLD_MS = 30_000;

/**
 * One value, loaded at most once per `holdMs` however many callers ask for it.
 *
 * Callers asking while a load is on its way share it. A failed load is not kept, so the next caller
 * tries again. `forget()` drops the value, and a load already on its way when it was called does
 * not put its older answer back; `get(true)` is a forget and a fresh load. `put(value)` holds a
 * value this process has just written, so reading it back costs nothing.
 *
 * @param {number} holdMs How long a loaded value is trusted.
 * @param {() => Promise<any>} load What to load.
 * @param {() => number} [now] The clock, for the tests.
 */
export function heldFor(holdMs, load, now = () => Date.now()) {
  let held = null;
  let loading = null;
  let generation = 0;

  function forget() {
    generation++;
    held = null;
    loading = null;
  }

  function put(value) {
    generation++;
    held = { at: now(), value };
    loading = null;
  }

  function get(fresh = false) {
    if (fresh) {
      forget();
    }
    if (held && now() - held.at < holdMs) {
      return Promise.resolve(held.value);
    }
    if (loading) {
      return loading;
    }
    const from = generation;
    const at = now();
    const answer = Promise.resolve()
      .then(load)
      .then((value) => {
        if (from === generation) {
          held = { at, value };
        }

        return value;
      })
      .finally(() => {
        if (loading === answer) {
          loading = null;
        }
      });

    loading = answer;

    return answer;
  }

  return { get, forget, put };
}
