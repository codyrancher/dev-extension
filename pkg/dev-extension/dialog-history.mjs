/**
 * A dialog on a phone as a layer that Back closes: while it is up it has an entry in history at the same address, the
 * way Android's own dialogs take the back gesture.
 *
 * Without one, Back left the page from under the dialog. From Workbench's first entry, that meant leaving to the page
 * under it: the Rancher login page that a GitHub sign-in leaves there. UiModal (DevModal) is every dialog, so the entry
 * is kept here, for all of them, at 760px and under. A layer that keeps an entry of its own opts out: the conversation
 * dialog, the conversation list, and a workspace over the page, along with the dialogs inside that, which it gives
 * entries of its own.
 *
 * - Opened: the entry goes in after the render that opened the dialog. It waits for a navigation still on its way (a
 *   page that opens a dialog from its address and then takes the address off with router.replace would otherwise
 *   replace the dialog's entry), and for the Backs of the layers the same tap closed (historyEntryWhenStill).
 * - Only with the user's activation, and only for the top dialog. An entry pushed without a press may make the browser
 *   skip the page's entry on Back (Chrome's history manipulation intervention). So a dialog that opened by itself, or
 *   that is still up after a Back took its entry (its host kept it), takes its entry at the next press instead.
 * - Back took the entry: the dialog asks its host to close, with why 'back'.
 * - Closed by its own ×, Escape, veil or ‹: it goes back through its entry first, and asks its host to close once the
 *   Back has landed. So a host whose close changes the address (router.replace) changes the page's own entry, not the
 *   dialog's.
 * - Closed by its host (a button inside, a route change): the entry is taken once a page it opened has been pushed, and
 *   only while history is still on it. An entry whose address was replaced under it is not gone back from, since that
 *   would bring the old address back. It becomes the entry under it instead.
 * - On a dialog's entry with no dialog up (Back from a page a dialog opened, a reload with one open, Forward), history
 *   steps off it, so Back never does nothing.
 *
 * Every Back goes through historyEntryBack, so none goes below the entry of the page it is over.
 */
import {
  HISTORY_ENTRY_DEPTH_KEY, HISTORY_ENTRY_TOP_KEY, HISTORY_ENTRY_BACK_MS,
  historyEntryBack, historyEntryBacksAway, historyEntryDepth, historyEntryMark, historyEntryState, historyEntryTop,
  historyEntryWhenStill,
} from './history-entry.mjs';

/** The key the dialogs' entries are marked under: the marks of the dialog entries an entry stands on, its own last. */
export const DIALOG_HISTORY_KEY = 'devDialogs';

/** How long a navigation may take before it no longer holds a dialog's entry back (one that failed without a word). */
export const DIALOG_ROUTE_WAIT_MS = 8000;

/** The events that carry a person's activation: a dialog waiting for one takes its entry after it. */
const DIALOG_ACTIVATIONS = ['pointerdown', 'pointerup', 'click', 'keydown'];

/** The dialogs up with an entry wanted, oldest first; and the closed ones whose entry is still to be taken. */
const dialogsUp = [];
const dialogsLeaving = new Set();
/** Those waiting for a press to take their entry. */
const dialogsArmed = new Set();
/** The navigations on their way, by router. */
const dialogRouters = new WeakMap();
let dialogPopsHeard = false;

/** The marks of the dialog entries `state` stands on, its own last. */
export function dialogHistoryMarks(state) {
  const marks = state && typeof state === 'object' ? state[DIALOG_HISTORY_KEY] : null;

  return Array.isArray(marks) ? marks.filter((mark) => typeof mark === 'string') : [];
}

/** Whether `state` is a dialog's own entry, pushed with `mark` (not one pushed over it). */
function dialogEntryIs(state, mark) {
  const marks = dialogHistoryMarks(state);

  return !!mark && historyEntryTop(state) === DIALOG_HISTORY_KEY && marks[marks.length - 1] === mark;
}

/** Whether the browser says this press gave the page its activation; a browser that cannot say is taken at its word. */
function dialogActive() {
  const activation = globalThis.navigator?.userActivation;

  return !activation || activation.isActive !== false;
}

/** Count the navigations `router` has on their way, from now on. */
function dialogRouterTrack(router) {
  if (!router || typeof router.beforeEach !== 'function' || typeof router.afterEach !== 'function') {
    return null;
  }
  let track = dialogRouters.get(router);

  if (!track) {
    track = { going: 0, waiting: [], timer: null };
    const ended = () => {
      track.going = Math.max(0, track.going - 1);
      if (!track.going) {
        clearTimeout(track.timer);
        track.waiting.splice(0).forEach((fn) => fn());
      }
    };

    dialogRouters.set(router, track);
    router.beforeEach(() => {
      track.going += 1;
      clearTimeout(track.timer);
      track.timer = setTimeout(() => {
        track.going = 1;
        ended();
      }, DIALOG_ROUTE_WAIT_MS);
    });
    router.afterEach(() => ended());
    // A navigation that throws ends here, not in afterEach.
    router.onError?.(() => ended());
  }

  return track;
}

/** Run `fn` once `router` has no navigation on its way (now, if it has none). */
function dialogWhenRouted(router, fn) {
  const track = dialogRouterTrack(router);

  if (!track || !track.going) {
    fn();
  } else {
    track.waiting.push(fn);
  }
}

/** A press: the dialogs waiting for one try for their entry once what the press does has been done. */
function dialogPressed() {
  setTimeout(() => {
    const armed = [...dialogsArmed];

    dialogsArmed.clear();
    DIALOG_ACTIVATIONS.forEach((type) => globalThis.window?.removeEventListener?.(type, dialogPressed, true));
    // One that still cannot (not on top yet, or no activation yet: a touch gives it at the release) waits again.
    armed.forEach((dialog) => dialog.want());
  }, 0);
}

/**
 * Off a dialog's entry that no dialog up owns and no closed one is taking. After a reload, a page a dialog opened, or a
 * Forward, the entry under it is the same page, so stepping back changes nothing on screen.
 */
export function dialogHistoryStepOff() {
  const state = globalThis.history?.state;

  if (historyEntryTop(state) !== DIALOG_HISTORY_KEY) {
    return false;
  }
  const marks = dialogHistoryMarks(state);
  const top = marks[marks.length - 1];
  const owned = [...dialogsUp, ...dialogsLeaving].some((dialog) => dialog.owns(top));

  return !owned && historyEntryBack();
}

function dialogPop() {
  const state = globalThis.history?.state;

  [...dialogsUp].reverse().forEach((dialog) => dialog.popped(state));
  dialogHistoryStepOff();
}

/** Listen for pops, after the Backs on their way are counted (history-entry.mjs counts them first). */
function dialogHearPops() {
  if (dialogPopsHeard || !globalThis.window?.addEventListener) {
    return;
  }
  dialogPopsHeard = true;
  historyEntryBacksAway();
  globalThis.window.addEventListener('popstate', dialogPop);
}

/**
 * The page's part, once: count `router`'s navigations from the start, listen for pops, and step off a dialog's entry a
 * reload came back on once the router is up.
 */
export function dialogHistoryStart(router = null) {
  dialogRouterTrack(router);
  dialogHearPops();
  Promise.resolve(router?.isReady?.()).catch(() => undefined).then(() => setTimeout(() => dialogHistoryStepOff(), 0));
}

/**
 * One dialog's entry. `shut(why)` asks its host to close it, `narrow()` says whether the screen is a phone's, `isTop()`
 * whether it is the top dialog, and `router` is vue-router's (null in an app of its own). Answers
 * `{ open, leave, close, ... }`: the dialog calls `open` once it is up, `leave(why)` for its own ways out (true: the
 * Back is on its way, and `shut(why)` follows when it lands), and `close` as it goes.
 */
export function dialogHistory({
  shut = () => undefined, narrow = () => true, isTop = () => true, router = null,
} = {}) {
  /** The mark of its entry while history holds it, or ''. */
  let mark = '';
  /** Why it is going back through its own entry, until that Back lands. */
  let leaving = '';
  /** The entry of a dialog closed by its host, until it is taken. */
  let left = '';
  let gone = false;
  /** Where its entry was pushed: the address, vue-router's position, and the layers it stood on. */
  let at = { href: '', position: NaN, depth: 0, top: '' };
  let timer = null;

  const dialog = {
    owns: (m) => !!m && (m === mark || m === left),

    /** Its entry, now or at the next press: only on a phone, for the top dialog, with the person's activation. */
    want() {
      if (gone || mark || !narrow()) {
        return;
      }
      if (!isTop() || !dialogActive()) {
        dialog.arm();

        return;
      }
      // After the render that opened it, and the navigation and the Backs that started with it.
      setTimeout(() => dialogWhenRouted(router, () => historyEntryWhenStill(() => {
        if (gone || mark) {
          return;
        }
        // The activation ran out while it waited (a slow page): the next press.
        if (!dialogActive()) {
          dialog.arm();

          return;
        }
        try {
          const state = globalThis.history.state;
          const m = historyEntryMark('dialog');

          globalThis.history.pushState(historyEntryState(state, DIALOG_HISTORY_KEY, [...dialogHistoryMarks(state), m]), '');
          mark = m;
          at = {
            href: globalThis.location?.href || '', position: Number(state?.position), depth: historyEntryDepth(state), top: historyEntryTop(state),
          };
        } catch {
          // A browser that will not take the entry still closes the dialog by ×, the veil and Escape.
        }
      })), 0);
    },

    arm() {
      if (gone || dialogsArmed.has(dialog)) {
        return;
      }
      if (!dialogsArmed.size) {
        DIALOG_ACTIVATIONS.forEach((type) => globalThis.window?.addEventListener?.(type, dialogPressed, true));
      }
      dialogsArmed.add(dialog);
    },

    open() {
      dialogHearPops();
      dialogRouterTrack(router);
      dialogsUp.push(dialog);
      dialog.want();
    },

    /** Its own way out: back through its entry while history is on it. */
    leave(why) {
      if (leaving) {
        return true;
      }
      if (!mark || !dialogEntryIs(globalThis.history?.state, mark) || !historyEntryBack()) {
        return false;
      }
      leaving = why || 'button';
      clearTimeout(timer);
      // A Back the browser dropped: the dialog closes all the same.
      timer = setTimeout(() => {
        if (leaving && mark) {
          const said = leaving;

          leaving = '';
          mark = '';
          shut(said);
        }
      }, HISTORY_ENTRY_BACK_MS + 100);

      return true;
    },

    /** A pop: its entry gone (Back took it, or its own Back landed) and it asks to close; still there, nothing. */
    popped(state) {
      if (!mark) {
        return;
      }
      const position = Number(state?.position);

      // A page pushed over the dialog's entry, and an entry over that page's: the dialog's is still under them.
      if (Number.isFinite(position) && Number.isFinite(at.position) && position > at.position) {
        return;
      }
      if (dialogHistoryMarks(state).includes(mark)) {
        return;
      }
      const said = leaving || 'back';

      mark = '';
      leaving = '';
      clearTimeout(timer);
      shut(said);
      // A host that kept it up: its entry again at the next press.
      setTimeout(() => {
        if (!gone && !mark) {
          dialog.arm();
        }
      }, 0);
    },

    /** It is going: its entry with it, once a page it opened is in and if history is still on it. */
    close() {
      gone = true;
      dialogsArmed.delete(dialog);
      const up = dialogsUp.indexOf(dialog);

      if (up >= 0) {
        dialogsUp.splice(up, 1);
      }
      clearTimeout(timer);
      if (!mark || leaving) {
        // No entry, or the Back that takes it is on its way.
        return;
      }
      left = mark;
      mark = '';
      dialogsLeaving.add(dialog);
      setTimeout(() => dialogWhenRouted(router, () => dialog.settle()), 0);
    },

    settle() {
      const m = left;

      left = '';
      dialogsLeaving.delete(dialog);
      const state = globalThis.history?.state;

      if (!dialogEntryIs(state, m)) {
        // A page went over it, or it is gone already: the step off takes it when Back lands there.
        return;
      }
      if ((globalThis.location?.href || '') === at.href && historyEntryBack()) {
        return;
      }
      // Its address was replaced under it (or the Back is refused): the entry becomes the one it stood on, at the new
      // address, rather than a Back that would bring the old address back.
      const next = { ...state };
      const marks = dialogHistoryMarks(state).filter((one) => one !== m);

      if (marks.length) {
        next[DIALOG_HISTORY_KEY] = marks;
      } else {
        delete next[DIALOG_HISTORY_KEY];
      }
      if (at.depth > 0) {
        next[HISTORY_ENTRY_DEPTH_KEY] = at.depth;
        next[HISTORY_ENTRY_TOP_KEY] = at.top;
      } else {
        delete next[HISTORY_ENTRY_DEPTH_KEY];
        delete next[HISTORY_ENTRY_TOP_KEY];
      }
      try {
        globalThis.history.replaceState(next, '');
      } catch {
        // Left as it is: the step off takes it if Back ever lands there.
      }
    },
  };

  return dialog;
}
