/**
 * Per-user browser storage scoping (Phase 5, P5.8, F46.1).
 *
 * Keeps browser-local keys (`localStorage` and `sessionStorage`) partitioned by the signed-in
 * person's owner id so switching accounts in the same browser never shows another user's recent
 * workspace, drafts, or remembered UI state on first paint.
 *
 * When no owner has been set yet (for example in unit tests that exercise storage helpers without
 * signing in), `scopedKey` returns the bare key unchanged.
 */

export const LAST_OWNER_KEY = 'dev.last-owner';
export const SCOPE_PREFIX = 'dev.u.';

const SESSION_PREFIXES = ['dev.', 'dev-extension.', 'mc-chat.'];

let currentOwner = '';

function browserStore(kind) {
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

/** The currently active browser viewer's owner id, or '' when unset. */
export function getLocalOwner() {
  return currentOwner;
}

/** Reset the active owner in memory (e.g. on sign-out or between tests). */
export function clearLocalOwner() {
  currentOwner = '';
}

/**
 * Scope a storage key to `owner` (defaults to the active owner). Returns `key` unchanged when no
 * owner is active.
 */
export function scopedKey(key, owner = currentOwner) {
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
    } catch {
      // Storage blocked.
    }
  }
  currentOwner = next;

  return { changed, previous, current: next };
}

/**
 * Read a scoped key from `store`. Never falls back to another user's unscoped key; an optional
 * `legacyOwner` match allows one-time reading of pre-Phase-5 unscoped keys only for that owner.
 */
export function readScoped(store, key, { owner = currentOwner, legacyOwner = '' } = {}) {
  if (!store) {
    return null;
  }
  try {
    const value = store.getItem(scopedKey(key, owner));

    if (value !== null && value !== undefined) {
      return value;
    }
    const who = String(owner || '').trim();

    if (who && legacyOwner && who === String(legacyOwner).trim()) {
      return store.getItem(key);
    }

    return null;
  } catch {
    return null;
  }
}

export function writeScoped(store, key, value, { owner = currentOwner } = {}) {
  if (!store) {
    return;
  }
  try {
    store.setItem(scopedKey(key, owner), String(value));
  } catch {
    // Storage blocked.
  }
}

export function removeScoped(store, key, { owner = currentOwner } = {}) {
  if (!store) {
    return;
  }
  try {
    store.removeItem(scopedKey(key, owner));
  } catch {
    // Storage blocked.
  }
}
