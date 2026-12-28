/**
 * Per-user browser storage scoping (Phase 5, P5.8, F46.1).
 *
 * Keeps browser-local keys (`localStorage` and `sessionStorage`) partitioned by the signed-in
 * person's id so switching accounts in the same browser never shows another user's recent
 * workspace, drafts, or remembered UI state on first paint.
 *
 * The shell's store says who that is, asked at each use (localOwnerFrom): signing in as somebody else loads no page
 * anew. With nobody to ask, as in unit tests that exercise storage helpers, `scopedKey` returns the bare key unchanged.
 *
 * Releases up to 0.3.1067 told nobody apart, so what they kept has a bare key. It is the first person's to sign in
 * here after them (BARE_OWNER_KEY), whose reads still find it until the same thing is written again.
 */

export const LAST_OWNER_KEY = 'dev.last-owner';
export const BARE_OWNER_KEY = 'dev.bare-owner';
export const SCOPE_PREFIX = 'dev.u.';

const SESSION_PREFIXES = ['dev.', 'dev-extension.', 'mc-chat.'];

let currentOwner = '';
let askOwner = null;

function browserStore(kind) {
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

function noted(key) {
  try {
    return browserStore('local')?.getItem(key) || '';
  } catch {
    return '';
  }
}

/** Where to ask who is signed in: a function that answers their id, or '' while nobody is known. */
export function localOwnerFrom(ask) {
  askOwner = ask;
}

/**
 * The currently active browser viewer's id, or '' when unset. Before the shell has said who that is, which some modules
 * are read before, the last person signed in here.
 */
export function getLocalOwner() {
  const now = String(askOwner?.() || '').trim();

  if (now && now !== currentOwner) {
    setLocalOwner(now);
  }

  return currentOwner || noted(LAST_OWNER_KEY);
}

/** Reset the active owner in memory (e.g. on sign-out or between tests). */
export function clearLocalOwner() {
  currentOwner = '';
  askOwner = null;
}

/**
 * Scope a storage key to `owner` (defaults to the active owner). Returns `key` unchanged when no
 * owner is active.
 */
export function scopedKey(key, owner = getLocalOwner()) {
  const who = String(owner || '').trim();

  return who ? `${ SCOPE_PREFIX }${ who }.${ key }` : key;
}

/** Remove Workbench sessionStorage entries so a new user never inherits the previous user's tab state. */
export function clearSessionScope(session = browserStore('session')) {
  if (!session) {
    return;
  }
  try {
    const keys = [];

    if (typeof session.length === 'number' && typeof session.key === 'function') {
      for (let i = 0; i < session.length; i++) {
        const k = session.key(i);

        if (k) {
          keys.push(k);
        }
      }
    } else if (session.map instanceof Map) {
      keys.push(...session.map.keys());
    }
    for (const k of keys) {
      if (SESSION_PREFIXES.some((p) => k.startsWith(p))) {
        session.removeItem(k);
      }
    }
  } catch {
    // A browser that blocks storage has nothing to clear.
  }
}

/**
 * Record the signed-in viewer's owner id. When a different person signs in on the same browser
 * profile (`previous && next && previous !== next`), clears session-scoped Workbench keys before
 * first paint and updates `dev.last-owner`.
 */
export function setLocalOwner(owner, { local = browserStore('local'), session = browserStore('session') } = {}) {
  const next = String(owner || '').trim();
  let previous = '';

  try {
    previous = local?.getItem(LAST_OWNER_KEY) || '';
  } catch {
    previous = '';
  }
  const changed = Boolean(previous && next && previous !== next);

  if (changed) {
    clearSessionScope(session);
  }
  if (next) {
    try {
      local?.setItem(LAST_OWNER_KEY, next);
      if (!local?.getItem(BARE_OWNER_KEY)) {
        local?.setItem(BARE_OWNER_KEY, next);
      }
    } catch {
      // Storage blocked.
    }
  }
  currentOwner = next;

  return { changed, previous, current: next };
}

/** What an earlier release kept under the bare `key`, for the person it is taken to be (BARE_OWNER_KEY); null for anyone else. */
export function readBare(store, key, { owner = getLocalOwner(), legacyOwner = noted(BARE_OWNER_KEY) } = {}) {
  const who = String(owner || '').trim();

  try {
    return who && who === String(legacyOwner || '').trim() ? store?.getItem(key) ?? null : null;
  } catch {
    return null;
  }
}

/** Read `key` as `owner` kept it, else as an earlier release did (readBare). Never what another person kept. */
export function readScoped(store, key, { owner = getLocalOwner(), legacyOwner } = {}) {
  try {
    return store?.getItem(scopedKey(key, owner)) ?? readBare(store, key, { owner, legacyOwner });
  } catch {
    return null;
  }
}

/** Keep `value` for `owner`; '' forgets it. What an earlier release kept of it is over with, or it would come back. */
export function writeScoped(store, key, value, { owner = getLocalOwner() } = {}) {
  try {
    if (value === '' || value === null || value === undefined) {
      store?.removeItem(scopedKey(key, owner));
    } else {
      store?.setItem(scopedKey(key, owner), String(value));
    }
    if (readBare(store, key, { owner }) !== null) {
      store.removeItem(key);
    }
  } catch {
    // Storage blocked.
  }
}
