/**
 * A dialog's own history entry: the mark it is pushed with, and whether a Back landed on it.
 *
 * A layer that Back closes (the conversation dialog, the conversation list) keeps an entry at the same address while it
 * is up, pushed as `{ ...history.state, [key]: mark }`. The spread has to stay: it keeps vue-router's position, and the
 * marks of the layers under it, which they read to tell that a Back has not gone past them. So a mark is copied into
 * every entry pushed over it, and an entry outlives the page that pushed it: a reload (a Live tab reloads onto each
 * build) stays on the entry it was on, marks and all, and the page that comes up pushes its own over it.
 *
 * A mark that said only what kind of layer it was (`true`, a count) was then found on entries that were not the
 * layer's own. Its × goes back through history and closes on the pop that leaves its mark behind; it landed on a copy,
 * took it for its own entry, and did nothing, so it took two or three presses to close (2026-12-05). A mark is an id of
 * the one entry it was pushed for, never given to another, in this page or a reload of it.
 *
 * And every Back a layer takes goes through `historyEntryBack`, which never goes below the entry of the page the layers
 * are over. history.back() is a task, and history.state is the entry it leaves until it lands, so a layer that went back
 * on what history.state said could go back again for an entry another was already taking: on 2026-12-16 the phone's ☰
 * did that and went back three times for two entries, onto the Rancher login page a sign-in leaves under Workbench's
 * first entry, which read as being logged out. Each entry a layer pushes counts the layer entries it stands on
 * (`devLayers`; a page's own entry, which vue-router pushes, has none), and a Back is taken only while the entry history
 * is on has more of them than the Backs already on their way. Where the browser can say (the Navigation API), it is also
 * refused unless the entry it lands on is this same page.
 *
 * Every name here starts with `historyEntry` (or HISTORY_ENTRY_). The Back takes the window it works on, for node tests.
 */

let historyEntrySeq = 0;

/** How many layer entries an entry stands on, its own included: 0 on a page's own entry. */
export const HISTORY_ENTRY_DEPTH_KEY = 'devLayers';

/** Which layer pushed an entry (its key): an entry over it copies the marks under it, never this. */
export const HISTORY_ENTRY_TOP_KEY = 'devLayerTop';

/** How long a Back may take to land before it no longer counts against the next one. */
export const HISTORY_ENTRY_BACK_MS = 1500;

/** A mark no other entry has or will have. `kind` says whose it is, for a person reading `history.state`. */
export function historyEntryMark(kind = 'layer') {
  historyEntrySeq += 1;

  return `${ kind }:${ Date.now().toString(36) }.${ historyEntrySeq }.${ Math.random().toString(36).slice(2, 8) }`;
}

/** How many layer entries the entry whose state is `state` stands on, its own included. */
export function historyEntryDepth(state) {
  const n = Number(state && typeof state === 'object' ? state[HISTORY_ENTRY_DEPTH_KEY] : 0);

  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** The key of the layer that pushed the entry whose state is `state`, or '' for a page's own entry. */
export function historyEntryTop(state) {
  return historyEntryDepth(state) && typeof state[HISTORY_ENTRY_TOP_KEY] === 'string' ? state[HISTORY_ENTRY_TOP_KEY] : '';
}

/**
 * The state of a new entry marked `mark` under `key`, pushed over the entry whose state is `state` (history.state): one
 * more layer entry than the entry under it, and this layer's.
 */
export function historyEntryState(state, key, mark) {
  return {
    ...(state && typeof state === 'object' ? state : {}),
    [key]:                     mark,
    [HISTORY_ENTRY_DEPTH_KEY]: historyEntryDepth(state) + 1,
    [HISTORY_ENTRY_TOP_KEY]:   key,
  };
}

/** Whether `state` (history.state) is the entry pushed with `mark` under `key`, or an entry pushed over it. */
export function historyEntryIs(state, key, mark) {
  return !!mark && !!state && typeof state === 'object' && state[key] === mark;
}

/** The Backs asked for and not landed yet, and what waits for them, by the history they were asked of. */
const historyEntryAway = new WeakMap();

/** The window and history a layer works on: the page's own, or a test's. */
function historyEntryEnv(env = {}) {
  return { win: env.win || globalThis.window, history: env.history || globalThis.history };
}

function historyEntryTrack({ win, history }) {
  let track = historyEntryAway.get(history);

  if (!track) {
    track = {
      away: 0, timer: null, waiting: [], ours: false, ahead: 0, aheadTimer: null,
    };
    historyEntryAway.set(history, track);
    // Capture, and before a layer's own listener (each pushes through historyEntryWhenStill before it listens): a layer
    // that goes back again from a pop then counts right.
    win?.addEventListener?.('popstate', () => {
      track.ours = track.away > 0 || track.ahead > 0;
      if (track.away > 0) {
        track.away -= 1;
        historyEntryLanded(track);
      } else if (track.ahead > 0) {
        track.ahead -= 1;
        historyEntryLanded(track);
      }
    }, true);
  }

  return track;
}

/**
 * Once no Back is on its way: what waited for that, after the pop's own listeners have run. One of those may go back
 * again (a step off an entry nobody owns), and what waited then waits for that Back too.
 */
function historyEntryLanded(track) {
  if (track.away > 0 || track.ahead > 0) {
    return;
  }
  clearTimeout(track.timer);
  clearTimeout(track.aheadTimer);
  track.timer = null;
  track.aheadTimer = null;
  const waiting = track.waiting.splice(0);

  if (waiting.length) {
    setTimeout(() => waiting.forEach((fn) => {
      if (track.away > 0 || track.ahead > 0) {
        track.waiting.push(fn);
      } else {
        fn();
      }
    }), 0);
  }
}

/**
 * Whether the browser says the entry `away + 1` Backs down is this page (the Navigation API): this document, or this
 * same address loaded again (a reload keeps a layer's entry and the page's under it). Anything else - the Rancher login
 * page a sign-in leaves under Workbench's first entry, another site, no entry at all - is refused. A browser that
 * cannot say is left to the count.
 */
export function historyEntryLandsHere(win, away = 0) {
  const nav = win?.navigation;

  if (!nav || typeof nav.entries !== 'function' || !nav.currentEntry) {
    return true;
  }
  const at = Number(nav.currentEntry.index);

  if (!Number.isInteger(at) || at < 0) {
    return true;
  }
  const entry = nav.entries()[at - 1 - away];

  return !!entry && (entry.sameDocument === true || (!!entry.url && entry.url === nav.currentEntry.url));
}

/** The layers whose entries only they take (historyEntryOnlyOwn). */
const historyEntryOwnOnly = new Set();

/**
 * Only the layer `key` takes its entries. The phone's nav puts its entry in on the press, over the layers the press
 * closes, which then go without a Back of their own: one taken through the nav's entry takes it, and the nav with it.
 * Their entries are left under the nav's, and stepped off when Back lands there (historyEntryOwner, and each layer's
 * own step off).
 */
export function historyEntryOnlyOwn(key) {
  historyEntryOwnOnly.add(String(key));
}

/**
 * A layer's Back: taken, and true, only while the entry history is on stands on more layer entries than the Backs already
 * on their way, lands on this page, and is not an entry only its own layer takes (`key`: the layer asking); false, and
 * nothing done, otherwise, and the layer closes without one.
 */
export function historyEntryBack(env = {}) {
  const { win, history } = historyEntryEnv(env);

  if (!history || typeof history.back !== 'function') {
    return false;
  }
  const track = historyEntryTrack({ win, history });
  const top = historyEntryTop(history.state);

  if (historyEntryOwnOnly.has(top) && env.key !== top) {
    return false;
  }
  if (historyEntryDepth(history.state) - track.away < 1 || !historyEntryLandsHere(win, track.away)) {
    return false;
  }
  track.away += 1;
  clearTimeout(track.timer);
  // A Back that never lands here (the page went, the browser dropped it) stops counting after a while.
  track.timer = setTimeout(() => {
    track.away = 0;
    historyEntryLanded(track);
  }, HISTORY_ENTRY_BACK_MS);
  history.back();

  return true;
}

/**
 * A layer's Forward, onto the entry a Back has just left: for a layer that takes that entry over (an ask a dialog's host
 * put up in answer to the Back, which takes the dialog's entry). A traversal adds no entry, so the browser never takes
 * it for a page trapping its Back, press or none. Taken, and true, only where the entry after this one is this page
 * (where the browser can say, the Navigation API); false, and nothing done, otherwise.
 */
export function historyEntryForward(env = {}) {
  const { win, history } = historyEntryEnv(env);

  if (!history || typeof history.forward !== 'function') {
    return false;
  }
  const nav = win?.navigation;

  if (nav && typeof nav.entries === 'function' && nav.currentEntry && Number.isInteger(Number(nav.currentEntry.index))) {
    const next = nav.entries()[Number(nav.currentEntry.index) + 1];

    if (!next || !(next.sameDocument === true || (!!next.url && next.url === nav.currentEntry.url))) {
      return false;
    }
  }
  const track = historyEntryTrack({ win, history });

  track.ahead += 1;
  clearTimeout(track.aheadTimer);
  // A Forward that never lands stops counting after a while, as a Back does.
  track.aheadTimer = setTimeout(() => {
    track.ahead = 0;
    historyEntryLanded(track);
  }, HISTORY_ENTRY_BACK_MS);
  history.forward();

  return true;
}

/**
 * Run `fn` (a layer pushing its entry) now, or once the Backs (and Forwards) on their way have landed: an entry pushed
 * before then is the one they take, and the layer that pushed it closes as it opens. Answers whether it ran now.
 */
export function historyEntryWhenStill(fn, env = {}) {
  const { win, history } = historyEntryEnv(env);
  const track = history ? historyEntryTrack({ win, history }) : null;

  if (!track || (track.away < 1 && !(track.ahead > 0))) {
    fn();

    return true;
  }
  track.waiting.push(fn);

  return false;
}

/**
 * Whether the pop being handled was a layer's own Back or Forward (historyEntryBack's, historyEntryForward's), rather
 * than the browser's Back or Forward, a gesture, or another script's. Read it in a popstate listener added after historyEntryBacksAway.
 */
export function historyEntryPopWasOurs(env = {}) {
  const { win, history } = historyEntryEnv(env);

  return history ? historyEntryTrack({ win, history }).ours : false;
}

/** Who holds the entries of each layer key (historyEntryOwner), and the histories whose pops are heard for them. */
const historyEntryOwners = new Map();
const historyEntryOwnersHeard = new WeakSet();

/**
 * Off the entry history is on when it is a layer `key`'s that no layer up holds: `owns(mark)` says whether one does. A
 * layer the nav closed under its entry left its own there, and so does a reload or a Forward; the entry under it is the
 * same page, so stepping back changes nothing on screen, and Back never does nothing. Once no Back is on its way, or a
 * step off would be taken from where that Back lands. Answers whether it stepped off now.
 */
export function historyEntryStepOff(env = {}) {
  const { history } = historyEntryEnv(env);
  const state = history?.state;
  const top = historyEntryTop(state);
  const owns = top ? historyEntryOwners.get(top) : null;

  if (!owns || owns(state[top])) {
    return false;
  }

  return historyEntryBack(env);
}

/**
 * A layer that puts entries in under `key` says which are held (`owns(mark)`: its layer is up), so that a pop landing on
 * one nobody holds steps off it (historyEntryStepOff). Once per key; the pops are heard once per history.
 */
export function historyEntryOwner(key, owns, env = {}) {
  const { win, history } = historyEntryEnv(env);

  historyEntryOwners.set(String(key), owns);
  if (!history || !win?.addEventListener || historyEntryOwnersHeard.has(history)) {
    return;
  }
  historyEntryOwnersHeard.add(history);
  // Counted first (a capture listener), so a pop is counted against the Backs on their way before this reads them.
  historyEntryTrack({ win, history });
  win.addEventListener('popstate', () => {
    // The page's history, while it is still the one the page has (a test's tab is replaced by the next one's).
    if (!env.history && globalThis.history !== history) {
      return;
    }
    historyEntryWhenStill(() => historyEntryStepOff({ win, history }), { win, history });
  });
}

/**
 * Start counting the Backs on their way before listening for pops yourself (a layer that never pushes through
 * historyEntryWhenStill first): answers how many there are now.
 */
export function historyEntryBacksAway(env = {}) {
  const { win, history } = historyEntryEnv(env);

  return history ? historyEntryTrack({ win, history }).away : 0;
}
