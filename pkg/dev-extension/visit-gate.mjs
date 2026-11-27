/**
 * Whether this tab is a person's visit, which is what a workspace page's writes wait for.
 *
 * Opening a workspace page used to POST `prepare` (which starts the workspace's pod), `presence`
 * and `status/refresh`, and PATCH the person's preferences, the moment it drew. Every agent that
 * took a screenshot of a workspace was starting pods and writing presence as the person. So those
 * writes wait here for a visit: a tab that is in view and has had a real pointer or key press, and
 * that nothing marked as automation. Until then the page draws from reads alone.
 *
 * Focus is not enough on its own: a page driven over CDP reports `document.hasFocus()` true and
 * `navigator.webdriver` false, so neither tells an agent's tab from a person's. A press does, unless
 * the agent presses too, and that is what the marker is for. A capture tool says it is one with any of:
 *
 *   window.__devAutomation = true             (Page.addScriptToEvaluateOnNewDocument)
 *   sessionStorage['dev.automation'] = '1'    (lasts for the tab, across reloads)
 *   ?dev-automation=1 on the address           (kept in sessionStorage from then on)
 *
 * and then nothing it does, clicks included, opens the gate. A headless browser and one launched for
 * WebDriver count as marked. Once open, the gate stays open for the document.
 *
 * Plain JavaScript with the window passed in, so tests/visit-gate.test.mjs runs it as it is.
 */

/** The sessionStorage key, and the address parameter, that mark a tab as automation. */
export const AUTOMATION_KEY = 'dev.automation';
export const AUTOMATION_PARAM = 'dev-automation';

/** The events that only a person's hand (or a script's synthesized input) sends. */
const PRESSES = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'pointermove'];

/** Why this window is automation, or '' for a window nothing marked. */
export function automationOf(win) {
  try {
    if (win.__devAutomation) {
      return 'marker';
    }
  } catch { /* a window that cannot be read is not marked */ }
  let stored = '';

  try {
    stored = win.sessionStorage?.getItem(AUTOMATION_KEY) || '';
  } catch { /* no storage: the other signals still count */ }
  if (stored && stored !== '0') {
    return 'session';
  }
  try {
    const param = new URLSearchParams(win.location?.search || '').get(AUTOMATION_PARAM);

    if (param && param !== '0') {
      try {
        win.sessionStorage?.setItem(AUTOMATION_KEY, '1');
      } catch { /* kept for this document only */ }

      return 'address';
    }
  } catch { /* an address that does not parse is not marked */ }
  const nav = win.navigator || {};

  if (nav.webdriver === true) {
    return 'webdriver';
  }
  if (/HeadlessChrome/.test(nav.userAgent || '')) {
    return 'headless';
  }

  return '';
}

/** Whether the tab is in view now. A prerender is not. */
function inView(win) {
  const doc = win.document;

  if (!doc || doc.prerendering) {
    return false;
  }

  return doc.visibilityState === 'visible';
}

/** Whether this event is a person's input rather than one a script dispatched in the page. */
export function isPress(event) {
  if (!event || event.isTrusted === false) {
    return false;
  }
  // Chrome sends a trusted pointermove of its own when content moves under a resting cursor; that
  // one has no movement, and a hand on a mouse does.
  if (event.type === 'pointermove') {
    return !!(event.movementX || event.movementY);
  }

  return true;
}

/**
 * The gate for one window: `visited()` now, `whenVisited()` as a promise, `onVisit(fn)` as a
 * callback (called at once when the visit has already happened), and `state()` for a live check.
 */
export function createVisitGate(win, { now = () => Date.now() } = {}) {
  const state = {
    open: false, automation: '', reason: '', at: 0, pressed: false
  };
  const waiting = new Set();
  let listening = false;

  const stopListening = () => {
    if (!listening) {
      return;
    }
    listening = false;
    for (const type of PRESSES) {
      win.removeEventListener?.(type, onPress, true);
    }
    win.document?.removeEventListener?.('visibilitychange', check);
  };

  const open = (reason) => {
    state.open = true;
    state.reason = reason;
    state.at = now();
    stopListening();
    for (const fn of [...waiting]) {
      waiting.delete(fn);
      try {
        fn();
      } catch { /* one caller's failure is its own */ }
    }
  };

  function check() {
    if (state.open) {
      return true;
    }
    state.automation = automationOf(win);
    if (state.automation) {
      return false;
    }
    const activated = !!win.navigator?.userActivation?.hasBeenActive;

    if (inView(win) && (state.pressed || activated)) {
      open(state.pressed ? 'press' : 'activation');
    }

    return state.open;
  }

  function onPress(event) {
    if (isPress(event)) {
      state.pressed = true;
      check();
    }
  }

  const listen = () => {
    if (listening || state.open) {
      return;
    }
    listening = true;
    for (const type of PRESSES) {
      win.addEventListener?.(type, onPress, { capture: true, passive: true });
    }
    win.document?.addEventListener?.('visibilitychange', check);
  };

  /** Call `fn` once the visit happens (now, if it has); the returned function cancels that. */
  const onVisit = (fn) => {
    if (check()) {
      fn();

      return () => {};
    }
    waiting.add(fn);
    listen();

    return () => {
      waiting.delete(fn);
    };
  };

  return {
    /** Whether the writes may go now. */
    visited: check,
    onVisit,
    /** A promise that settles on the visit, and never on an automated load. */
    whenVisited: () => new Promise((resolve) => {
      onVisit(resolve);
    }),
    /** What a live check reads (`window.__devVisit`). */
    state() {
      check();

      return { ...state, waiting: waiting.size };
    },
  };
}

let pageGate = null;

/** This page's gate, made on first use and published as `window.__devVisit` for live checks. */
export function pageVisit() {
  if (!pageGate) {
    if (typeof window === 'undefined') {
      // Node, outside a test that builds its own: always a visit, which is what the code did before.
      return {
        visited: () => true, onVisit: (fn) => (fn(), () => {}), whenVisited: () => Promise.resolve(), state: () => ({ open: true })
      };
    }
    pageGate = createVisitGate(window);
    try {
      Object.defineProperty(window, '__devVisit', { configurable: true, get: () => pageGate.state() });
    } catch { /* a live check reads nothing; the gate still works */ }
  }

  return pageGate;
}
