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
 *   that is still up after a Back took its entry (its host kept it), takes its entry at the next press instead. A back
 *   gesture or the browser's Back takes that activation away until the next press, whatever navigator.userActivation
 *   still says: Chrome 156 then marks every entry of the page skippable on a push (DevTools reports it as
 *   NavigationEntryMarkedSkippable), and the next Back leaves Workbench.
 * - Back took the entry: the dialog asks its host to close, with why 'back'.
 * - A host that keeps it up and asks over it (discard what you typed?): the ask takes the entry that Back left, by going
 *   forward onto it, which adds no entry and needs no press. So Back with the ask up is Keep editing and stays on the
 *   page, and once the ask is gone the dialog under it takes the entry back the same way. An ask closed with its entry
 *   (☰ closes it and keeps the sheet) gives the entry back to the dialog it took it from, where it is: that dialog's
 *   own entry again, under the nav's. It went back through it before, or stayed under the nav's for a step off, and
 *   left the sheet up with no entry under it, so the Back after the nav's left Workbench (2026-12-19, a busy phone).
 * - Not while the nav covers it (☰ opened the nav over it): its entry would go over the nav's, so Back would take it
 *   and ask before the nav closed. It waits for the next press.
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
  historyEntryBack, historyEntryBacksAway, historyEntryDepth, historyEntryForward, historyEntryMark, historyEntryPopWasOurs,
  historyEntryState, historyEntryTop, historyEntryWhenStill,
} from './history-entry.mjs';

/** The key the dialogs' entries are marked under: the marks of the dialog entries an entry stands on, its own last. */
export const DIALOG_HISTORY_KEY = 'devDialogs';

/** How long a navigation may take before it no longer holds a dialog's entry back (one that failed without a word). */
export const DIALOG_ROUTE_WAIT_MS = 8000;

/** The events that may carry a person's activation: a dialog waiting for one tries for its entry after each. */
const DIALOG_ACTIVATIONS = ['pointerdown', 'pointerup', 'mousedown', 'touchend', 'click', 'keydown'];

/**
 * Whether a press that gives the page its activation (the HTML standard's activation-triggering input events): a key
 * other than Escape, a mouse's press, or the release of a touch or a pen.
 */
function dialogPressGrants(e) {
  if (e.type === 'keydown') {
    return e.key !== 'Escape';
  }
  if (e.type === 'pointerdown') {
    return e.pointerType === 'mouse';
  }
  if (e.type === 'pointerup') {
    return e.pointerType !== 'mouse';
  }

  return e.type === 'mousedown' || e.type === 'touchend';
}

/** The events that may give that activation. */
const DIALOG_GRANTS = ['keydown', 'mousedown', 'pointerdown', 'pointerup', 'touchend'];

/** A Back or Forward of the browser's (not a layer's own) since the last press that gave the page its activation. */
let dialogPopSincePress = false;

/** The dialogs up with an entry wanted, oldest first; and the closed ones whose entry is still to be taken. */
const dialogsUp = [];
const dialogsLeaving = new Set();
/** What waits for those entries to be taken (dialogHistoryWhenLeft). */
const dialogsLeftWaiting = [];
/** Those waiting for a press to take their entry. */
const dialogsArmed = new Set();
/** The navigations on their way, by router. */
const dialogRouters = new WeakMap();
let dialogPopsHeard = false;
/** The entry a Back took from a dialog, until the dialog then on top has had the chance to take it (dialogAdopt). */
let dialogFreed = null;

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

/**
 * Whether a push now keeps the page's entries out of the browser's skipping: the browser says the page has its
 * activation (a browser that cannot say is taken at its word), and no Back or Forward of the browser's came after it.
 */
function dialogActive() {
  const activation = globalThis.navigator?.userActivation;

  return !dialogPopSincePress && (!activation || activation.isActive !== false);
}

/**
 * Once the host of the dialog a Back took the entry of has answered (closed it, or kept it and asked over it): the
 * dialog then on top, if it is another one and has no entry, takes the entry that Back left.
 */
function dialogAdopt(freed) {
  if (dialogFreed !== freed) {
    return;
  }
  dialogFreed = null;
  const top = dialogsUp[dialogsUp.length - 1];

  if (top && top !== freed.by) {
    top.adopt(freed);
  }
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
 * Run `fn` once every closed dialog's entry has been taken, or found gone: their Backs are on their way by then, so an
 * entry pushed after waiting for those (historyEntryWhenStill) is not the one they take. Now, if none is leaving.
 */
export function dialogHistoryWhenLeft(fn) {
  if (dialogsLeaving.size) {
    dialogsLeftWaiting.push(fn);
  } else {
    fn();
  }
}

function dialogLeft(dialog) {
  dialogsLeaving.delete(dialog);
  if (!dialogsLeaving.size) {
    dialogsLeftWaiting.splice(0).forEach((fn) => fn());
  }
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

  if (!historyEntryPopWasOurs()) {
    dialogPopSincePress = true;
  }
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
  DIALOG_GRANTS.forEach((type) => globalThis.window.addEventListener(type, (e) => {
    if (dialogPressGrants(e)) {
      dialogPopSincePress = false;
    }
  }, true));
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
  /** The dialog it took its entry from (`adopt`): an ask's, from the dialog it asks over. */
  let from = null;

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
        // The activation ran out while it waited (a slow page), or the nav opened over it meanwhile: the next press.
        if (!dialogActive() || !isTop()) {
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

    /**
     * Its entry from the dialog a Back just took it from (`freed`): forward onto it, if it is the entry after this one,
     * at this address. Answers whether it went.
     */
    adopt(freed) {
      if (gone || mark || leaving || !narrow() || !isTop() || !freed?.mark) {
        return false;
      }
      if ((globalThis.location?.href || '') !== freed.at.href) {
        return false;
      }
      try {
        if (!historyEntryForward()) {
          return false;
        }
      } catch {
        return false;
      }
      mark = freed.mark;
      at = freed.at;
      from = freed.by;
      clearTimeout(timer);
      // A Forward the browser dropped: no entry after all, so the next press.
      timer = setTimeout(() => {
        if (mark === freed.mark && !leaving && !dialogEntryIs(globalThis.history?.state, mark)) {
          mark = '';
          dialog.arm();
        }
      }, HISTORY_ENTRY_BACK_MS + 100);

      return true;
    },

    /**
     * Its entry again, from the dialog that took it (`adopt`) and is going with it: where it is, the current entry or
     * one under the nav's, at this address. Answers whether it took it.
     */
    takeBack(m, where) {
      if (gone || mark || leaving || !narrow() || !m || (globalThis.location?.href || '') !== where.href) {
        return false;
      }
      if (!dialogHistoryMarks(globalThis.history?.state).includes(m)) {
        return false;
      }
      mark = m;
      at = where;
      dialogsArmed.delete(dialog);
      clearTimeout(timer);

      return true;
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
      // Its entry, for the dialog on top once the host has answered: an ask it puts over this one, or the one under it.
      const freed = { by: dialog, mark, at };

      dialogFreed = freed;
      setTimeout(() => dialogAdopt(freed), 0);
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
      // An ask's entry, for the dialog it asks over, which stays.
      if (from?.takeBack(mark, at)) {
        mark = '';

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
      try {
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
      } finally {
        // Its Back is on its way (or there was none to take): what waited for the closed dialogs' entries goes on.
        dialogLeft(dialog);
      }
    },
  };

  return dialog;
}
