/**
 * What this browser keeps of what was being typed and what was open (2026-11-19).
 *
 * A conversation's box held its draft in memory only, so a refresh, a phone reloading a tab it had put
 * away, or a view drawn again because new data arrived took whatever had been typed with it; and what was
 * open (a phone's conversation list, the conversation open over it, a workspace's conversation tab) came
 * back closed or picked again. This keeps both:
 *
 * - **Drafts**, by conversation, in localStorage: written a moment after typing stops (and at once when
 *   the box is emptied, so a sent message never comes back), and when the page is put away. Kept two
 *   weeks. A picture in a draft is kept as the path it is sent as.
 * - **Messages on their way**, by conversation, in localStorage, until the conversation has them.
 * - **What was open**: `session` for this tab alone (a dialog that was open, which a new tab should not
 *   reopen), `local` for this browser (which conversation was picked).
 *
 * localStorage can be missing or throw (a private window, blocked site data); every read and write is
 * guarded, and a browser that will not remember is a page that behaves as it did before.
 */

import { readBare, readScoped, scopedKey, writeScoped } from './local-scope.mjs';

export const DRAFT_KEY = 'mc-chat.drafts';
export const SENDING_KEY = 'mc-chat.pending';
export const DRAFT_KEEP_MS = 14 * 24 * 60 * 60_000;
export const DRAFT_SAVE_MS = 400;
/** The most of one draft kept: a long paste is kept, a runaway one is not. */
export const DRAFT_MAX = 100_000;

function pageStore(kind) {
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

function byConversation(text) {
  try {
    const all = JSON.parse(text || '{}');

    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

/** The person's own under `key`, and what an earlier release kept there, a tab of it still open included. */
function keptMaps(store, key, owner) {
  return [byConversation(store?.getItem(scopedKey(key, owner))), byConversation(readBare(store, key, { owner }))];
}

function draftsIn(store, owner) {
  try {
    const [all, before] = keptMaps(store, DRAFT_KEY, owner);

    for (const [key, draft] of Object.entries(before)) {
      if (!all[key] || Number(draft?.at) > Number(all[key].at)) {
        all[key] = draft;
      }
    }

    return all;
  } catch {
    return {};
  }
}

function sendingIn(store) {
  const [all, before] = keptMaps(store, SENDING_KEY);

  for (const [key, list] of Object.entries(before)) {
    const own = Array.isArray(all[key]) ? all[key] : [];

    all[key] = [...(Array.isArray(list) ? list : []).filter((one) => !own.some((p) => p?.key === one?.key)), ...own];
  }

  return all;
}

/**
 * The messages of the conversation `pane` that are on their way, as this browser keeps them for the person signed in: a
 * view left and opened again still shows what waits, and sends what has not gone.
 */
export function readSending(pane, { store = pageStore('local') } = {}) {
  try {
    const list = sendingIn(store)[pane];

    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function writeSending(pane, list, { store = pageStore('local') } = {}) {
  try {
    const { [pane]: was, ...others } = sendingIn(store);

    writeScoped(store, SENDING_KEY, JSON.stringify(list.length ? { ...others, [pane]: list } : others));
  } catch {
    // A browser that will not remember is not a view that fails.
  }
}

/** The draft kept for `key` (a conversation's pane id), or ''. */
export function readDraft(key, { store = pageStore('local'), now = Date.now(), owner } = {}) {
  const kept = key ? draftsIn(store, owner)[key] : null;

  return kept && now - (Number(kept.at) || 0) < DRAFT_KEEP_MS ? String(kept.text || '') : '';
}

/** Keep `text` as `key`'s draft; nothing but whitespace forgets it. Old drafts go on every write. */
export function writeDraft(key, text, { store = pageStore('local'), now = Date.now(), owner } = {}) {
  if (!key || !store) {
    return;
  }
  try {
    const all = draftsIn(store, owner);

    for (const [k, v] of Object.entries(all)) {
      if (now - (Number(v?.at) || 0) >= DRAFT_KEEP_MS) {
        delete all[k];
      }
    }
    if (String(text || '').trim()) {
      all[key] = { text: String(text).slice(0, DRAFT_MAX), at: now };
    } else {
      delete all[key];
    }
    writeScoped(store, DRAFT_KEY, JSON.stringify(all), { owner });
  } catch {
    // A browser that will not remember is not a box that fails.
  }
}

/**
 * One box's draft, written a moment after the typing stops: `schedule()` on every change, `flush()` when
 * the page is put away or the box changes hands, `cancel()` when what is pending must not be written.
 */
export function draftSaver(save, ms = DRAFT_SAVE_MS) {
  let timer = null;

  return {
    schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        save();
      }, ms);
    },
    flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        save();
      }
    },
    cancel() {
      clearTimeout(timer);
      timer = null;
    },
  };
}

/** A value kept across a refresh: `session` for this tab alone, `local` for this browser. '' when none. */
export function readKept(key, kind = 'local', { owner } = {}) {
  return readScoped(pageStore(kind), `dev-extension.${ key }`, { owner }) || '';
}

/** Keep `value` under `key`; '' forgets it. */
export function writeKept(key, value, kind = 'local', { owner } = {}) {
  writeScoped(pageStore(kind), `dev-extension.${ key }`, value || '', { owner });
}
