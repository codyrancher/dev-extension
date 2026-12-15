/**
 * Per-tab `?dev-hooks=on|off` state (`live-hooks/phase1-plan.md` §2.4, `S-8` prep).
 *
 * Mirrors `channel.ts`'s per-tab `sessionStorage` + URL-stripping pattern so hooks state never
 * leaks across unrelated tabs. Automated / E2E tabs (`visit-gate.mjs` `automationOf`) default to
 * hooks-off unless a spec explicitly opts in with `?dev-hooks=on` or `sessionStorage['dev.hooks'] = 'on'`.
 *
 * Every browser host function (`sessionStorage.getItem`, `sessionStorage.setItem`,
 * `history.replaceState`) is called on its receiver so Chrome never throws "Illegal invocation".
 */
import { automationOf } from '../visit-gate.mjs';

/** Query parameter that toggles hooks for the current tab: `?dev-hooks=on` or `?dev-hooks=off`. */
export const HOOKS_PARAM = 'dev-hooks';

/** Per-tab sessionStorage key storing `'on'` or `'off'`. */
export const HOOKS_KEY = 'dev.hooks';

/** Hook API surface version reported on `window.__devHooks`. */
export const HOOKS_VERSION = '1.0';

const TAB_STATE_SYM = Symbol.for('dev-extension.hooks.tabState');

/**
 * Strip `dev-hooks` from a query string while keeping every other parameter verbatim (no
 * `URLSearchParams` re-encoding of `%20` to `+`).
 */
export function withoutHooksParam(search) {
  if (!search || search === '?') {
    return search || '';
  }
  const kept = String(search).replace(/^\?/, '').split('&').filter((pair) => {
    const name = pair.split('=')[0];

    try {
      return decodeURIComponent(name.replace(/\+/g, ' ')) !== HOOKS_PARAM;
    } catch {
      return name !== HOOKS_PARAM;
    }
  });

  return kept.length ? `?${ kept.join('&') }` : '';
}

/** Strip `dev-hooks` from a full path (`/a/b?x=1&dev-hooks=off#h`), keeping path, other params, and hash. */
export function withoutHooksParamIn(fullPath) {
  const text = String(fullPath || '');
  const hashAt = text.indexOf('#');
  const head = hashAt < 0 ? text : text.slice(0, hashAt);
  const hash = hashAt < 0 ? '' : text.slice(hashAt);
  const queryAt = head.indexOf('?');

  if (queryAt < 0) {
    return text;
  }

  return `${ head.slice(0, queryAt) }${ withoutHooksParam(head.slice(queryAt)) }${ hash }`;
}

/** Whether `search` contains a `dev-hooks` parameter (even with an invalid or empty value). */
export function hasHooksParam(search) {
  if (!search) {
    return false;
  }

  return new RegExp(`(^|[?&])${ HOOKS_PARAM }(=|&|$)`).test(String(search));
}

/** Parse `?dev-hooks=on|off` from a query string; returns `null` when absent or invalid. */
export function hooksParam(search) {
  const pairs = String(search || '').replace(/^\?/, '').split('&');
  let asked = null;

  for (const pair of pairs) {
    const at = pair.indexOf('=');
    const name = at < 0 ? pair : pair.slice(0, at);

    if (name === HOOKS_PARAM) {
      asked = at < 0 ? '' : pair.slice(at + 1);
    }
  }

  return asked === 'on' || asked === 'off' ? asked : null;
}

/** Strip `dev-hooks` from the window's address bar via `history.replaceState`. */
function stripHooksParamFromLocation(win) {
  try {
    const loc = win?.location;

    if (!loc) {
      return;
    }
    const pathname = loc.pathname || '';
    const search = loc.search || '';
    const hash = loc.hash || '';
    const next = withoutHooksParam(search);

    if (next !== search && win.history && typeof win.history.replaceState === 'function') {
      win.history.replaceState(win.history.state ?? null, '', `${ pathname }${ next }${ hash }`);
    }
  } catch {
    // A URL that cannot be rewritten keeps its parameter; sessionStorage already holds the state.
  }
}

/** Strip `dev-hooks` from the shell's pending initial route copy if supplied (mirrors `channel.ts`). */
function stripPendingHooksRoute(internal) {
  const context = internal?.app?.context;
  const route = context?.route;

  if (!route || typeof route !== 'object' || typeof route.fullPath !== 'string') {
    return;
  }
  route.fullPath = withoutHooksParamIn(route.fullPath);
  if (typeof route.href === 'string') {
    route.href = withoutHooksParamIn(route.href);
  }
  if (route.query && typeof route.query === 'object' && Object.prototype.hasOwnProperty.call(route.query, HOOKS_PARAM)) {
    const query = { ...route.query };

    delete query[HOOKS_PARAM];
    route.query = query;
    if (context.query && typeof context.query === 'object') {
      context.query = query;
    }
  }
}

/** Publish or update the frozen `win.__devHooks` view backed by a symbol on `win`. */
function publishHooksView(win, state, source) {
  const view = Object.freeze({
    state,
    source,
    version: HOOKS_VERSION,
  });

  if (!win || typeof win !== 'object') {
    return view;
  }

  let holder = win[TAB_STATE_SYM];

  if (!holder) {
    holder = { view };
    try {
      Object.defineProperty(win, TAB_STATE_SYM, {
        value:        holder,
        configurable: true,
        enumerable:   false,
      });
      Object.defineProperty(win, '__devHooks', {
        configurable: true,
        enumerable:   false,
        get:          () => holder.view,
      });
    } catch {
      // A read-only window still receives the returned frozen view.
    }
  } else {
    holder.view = view;
  }

  return view;
}

/** Read this tab's stored hooks mode (`'on'` or `'off'`), defaulting to `'off'` under automation/E2E. */
export function readHooksTabState(win = typeof window !== 'undefined' ? window : null) {
  if (!win) {
    return 'on';
  }
  let stored = '';

  try {
    stored = win.sessionStorage ? (win.sessionStorage.getItem(HOOKS_KEY) || '') : '';
  } catch {
    stored = '';
  }

  if (stored === 'off' || stored === 'on') {
    return stored;
  }

  return automationOf(win) ? 'off' : 'on';
}

/** Programmatically switch this tab's hooks mode (`'on'` or `'off'`) and refresh `win.__devHooks`. */
export function setHooksTabState(win, next) {
  if (next !== 'on' && next !== 'off') {
    throw new Error(`Invalid hooks tab state "${ next }": expected "on" or "off"`);
  }
  try {
    if (win?.sessionStorage) {
      win.sessionStorage.setItem(HOOKS_KEY, next);
    }
  } catch {
    // Storage that refuses writes still updates the in-memory view for this document.
  }

  return publishHooksView(win, next, 'api');
}

/**
 * Initialize per-tab hooks state once at Workbench startup.
 *
 * Reads `?dev-hooks=on|off`, writes valid values to `sessionStorage['dev.hooks']`, strips
 * `dev-hooks` (including invalid values) from the address bar and pending route, defaults
 * automated/E2E tabs to `'off'`, and exposes a frozen `window.__devHooks`.
 */
export function initHooksTabState(win = typeof window !== 'undefined' ? window : null, internal = null) {
  if (!win) {
    return Object.freeze({ state: 'on', source: 'default', version: HOOKS_VERSION });
  }

  let search = '';

  try {
    search = win.location?.search || '';
  } catch {
    search = '';
  }

  let state = 'on';
  let source = 'default';

  if (hasHooksParam(search)) {
    const asked = hooksParam(search);

    if (asked) {
      try {
        if (win.sessionStorage) {
          win.sessionStorage.setItem(HOOKS_KEY, asked);
        }
      } catch {
        // Storage that refuses writes still honors the query parameter for this document.
      }
      state = asked;
      source = 'query';
    }
    stripHooksParamFromLocation(win);
    try {
      stripPendingHooksRoute(internal);
    } catch {
      // Shell without a mutable pending route object.
    }
  }

  if (source !== 'query') {
    let stored = '';

    try {
      stored = win.sessionStorage ? (win.sessionStorage.getItem(HOOKS_KEY) || '') : '';
    } catch {
      stored = '';
    }

    if (stored === 'on' || stored === 'off') {
      state = stored;
      source = 'session';
    } else if (automationOf(win)) {
      state = 'off';
      source = 'automation';
    } else {
      state = 'on';
      source = 'default';
    }
  }

  return publishHooksView(win, state, source);
}
