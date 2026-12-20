/**
 * A phone's nav drawer as a layer that Back closes: an entry in history while it is up, at the same address.
 *
 * It had none, so the back gesture that closes a drawer everywhere else left the page from under it: from Workbench's
 * first entry onto the page under it, the Rancher login page a GitHub sign-in leaves, which says "Log in again to
 * continue." with the session still live (2026-12-17, two sign-ins two minutes apart). With an entry, Back takes it and
 * the drawer closes on the page it was opened over.
 *
 * - Opened: its entry goes in on the press, before anything else moves or is awaited, and the drawer is drawn with it, over
 *   whatever stays up. The layers the ☰ closes go after it, without Backs of their own (only the drawer takes its entry,
 *   historyEntryOnlyOwn): their entries are left under the drawer's and stepped off when Back lands there. The entry
 *   waited before for those layers and their Backs, and a Back pressed in the meantime, or a ☰ pressed before the page
 *   had started the drawer's history, found no entry and left Workbench (2026-12-18, a page still loading on a slow
 *   phone). Only a Back already on its way at the press (a layer closed just before) holds the entry, and the drawer
 *   with it, until it lands (historyEntryWhenStill), or it would take the entry and close the drawer as it opens.
 * - Closed any way but Back (☰, the veil, Escape, Conversations): its entry goes too, so none pile up. Not before a
 *   page it opened has been pushed (a nav link closes it as vue-router starts that navigation): a Back on its way then
 *   lands after the push and undoes it. So the close waits for the router's afterEach, and then takes the entry only
 *   if history is still on it (a link to the page it is on pushes nothing). It waits from the press (`routing`): the
 *   router runs Rancher's own guards before the drawer's beforeEach, and they await the store, so that beforeEach can
 *   come a task after the close, and the Back taken then undid the page (2026-12-19, a busy phone).
 * - On a drawer's entry with no drawer up (Back from a page it opened, a reload with it open), history steps off it to
 *   the page's own, so Back never does nothing.
 *
 * Every Back goes through historyEntryBack, so none goes below the entry of the page it is over.
 */
import {
  historyEntryBack, historyEntryBacksAway, historyEntryIs, historyEntryMark, historyEntryOnlyOwn, historyEntryPopWasOurs,
  historyEntryState, historyEntryTop, historyEntryWhenStill,
} from './history-entry.mjs';

/** The key the drawer's entry is marked under. */
export const DRAWER_HISTORY_KEY = 'devDrawer';

historyEntryOnlyOwn(DRAWER_HISTORY_KEY);

/** The drawer's own Back: the one that may take its entry. */
const back = () => historyEntryBack({ key: DRAWER_HISTORY_KEY });

/** How long a close waits for a page it opened before taking the drawer's entry regardless (a navigation that failed). */
export const DRAWER_ROUTE_WAIT_MS = 3000;

/**
 * The drawer's history, for a page whose drawer is closed by `shut()`, only on a phone (`narrow()`); `router`
 * is vue-router's, to see a page it opened being pushed. Answers
 * `{ open, opening, cancel, routing, closed, onPop, stepOff, off }`: the page calls `open(show)` on the press, before
 * anything else (`show` draws the drawer, once its entry is in), `routing` as a page is picked in it, `closed` as the
 * drawer closes, `cancel` to drop an open still waiting, listens for pops with `onPop`, calls `stepOff` once its router
 * is ready, and `off` as it goes.
 */
export function drawerHistory({
  shut = () => undefined, narrow = () => true, router = null,
} = {}) {
  /** The mark of the drawer's entry while history holds it, or ''. */
  let mark = '';
  /** Its entry waits for a Back on its way, and the drawer with it. */
  let pending = false;
  /** That open was dropped: ☰ again, Escape, or a Back pressed before it went in. */
  let cancelled = false;
  /** The entry of a drawer closed some way but Back, until it is taken or found gone. */
  let left = '';
  let started = 0;
  let ended = 0;
  let timer = null;
  let gone = false;

  const state = () => globalThis.history?.state;
  const onTop = (m) => !!m && historyEntryTop(state()) === DRAWER_HISTORY_KEY && historyEntryIs(state(), DRAWER_HISTORY_KEY, m);

  /** Take a closed drawer's entry, once no page it opened is still on its way (`force`: waited long enough). */
  const settle = (force = false) => {
    if (!left || (started > ended && !force)) {
      return;
    }
    const m = left;

    left = '';
    clearTimeout(timer);
    if (onTop(m)) {
      back();
    }
  };

  const stepOff = () => {
    if (pending || left || gone) {
      return;
    }
    const s = state();

    if (historyEntryTop(s) === DRAWER_HISTORY_KEY && !(mark && historyEntryIs(s, DRAWER_HISTORY_KEY, mark))) {
      back();
    }
  };

  // Counted before any pop is listened for, so a pop is counted against the Backs on their way first.
  historyEntryBacksAway();
  const offStart = router?.beforeEach?.(() => {
    started += 1;
  });
  const offEnd = router?.afterEach?.(() => {
    ended = started;
    settle();
  });

  return {
    open(show = () => undefined) {
      if (pending) {
        return;
      }
      if (gone || !narrow() || mark) {
        show();

        return;
      }
      pending = true;
      cancelled = false;
      historyEntryWhenStill(() => {
        pending = false;
        if (gone || cancelled) {
          return;
        }
        if (!mark) {
          try {
            const m = historyEntryMark('drawer');

            globalThis.history.pushState(historyEntryState(state(), DRAWER_HISTORY_KEY, m), '');
            mark = m;
          } catch {
            // A browser that will not take the entry still closes the drawer by ☰, the veil and Escape.
          }
        }
        show();
      });
    },

    /** Whether an open is waiting for a Back on its way: the drawer is not drawn yet. */
    get opening() {
      return pending;
    },

    cancel() {
      cancelled = pending;
    },

    /** A page picked in the drawer, on the press: the close that follows waits for its navigation's afterEach. */
    routing() {
      started += 1;
    },

    closed() {
      if (!mark) {
        return;
      }
      left = mark;
      mark = '';
      clearTimeout(timer);
      setTimeout(() => settle(), 0);
      timer = setTimeout(() => settle(true), DRAWER_ROUTE_WAIT_MS);
    },

    onPop() {
      if (pending) {
        // A Back of the person's before the entry went in: it answered the ☰, which opens nothing now.
        if (!historyEntryPopWasOurs()) {
          cancelled = true;
        }

        return;
      }
      if (mark && !historyEntryIs(state(), DRAWER_HISTORY_KEY, mark)) {
        // Back took the drawer's entry: it closes, with no entry left to take.
        mark = '';
        shut();

        return;
      }
      stepOff();
    },

    stepOff,

    off() {
      gone = true;
      clearTimeout(timer);
      offStart?.();
      offEnd?.();
    },
  };
}
