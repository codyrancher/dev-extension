/**
 * While a guided tour plays, the page sends no write (tour-play.ts). A tour is data an agent wrote, and the data can
 * name any button: this is what makes "a tour shows and never changes anything" true of every tour, not only of one
 * whose check passed. The same rule the tours' checks have always held the page to, now held by the page itself:
 *
 *   - passed: Rancher's who-am-I (a POST that reads) and Rancher's own preference saves, which it makes on its own as
 *     a person moves between pages and which a tour cannot avoid, and likewise a workspace page's own visit writes
 *     (tour-writes.mjs says which);
 *   - answered as saved, never sent: the Workbench's preferences (a tab, a view, a filter a tour shows), so the page
 *     draws what it would and the person's own are as they were on the next load; but the player's own note that the
 *     tour was played is sent, or What's new would call it new for ever;
 *   - refused: every other write. The tour's card says one was stopped (`onBlocked`).
 *
 * And this browser's own copy of the person's preferences: what the page writes to those localStorage keys while a
 * tour plays is noted, and put back when the tour ends (putBackTourStorage; tour-writes.mjs says which keys). Whether
 * the tour changed a choice the page now holds in memory, by either road, is tourChoicesHeld: the page shows it until
 * it draws again, which is why a tour's end can pass through another page (tour-play.ts).
 *
 * Reads go through untouched. Installed on the first tour and never taken out: wrappers others put on `fetch` after
 * this one stay theirs, and with no tour playing this hands every call straight on.
 */

import {
  tourWriteRule, tourStorageNote, tourStoragePutBack, tourStorageNotes, tourWriteIsChoice, tourWriteIsPlayed, TOUR_STORAGE_COPIES
} from './tour-writes.mjs';

type StorageNotes = Record<string, { before: string | null; wrote: string | null }>;
type Guard = { blocked: (what: string) => void; noted: () => void; choices: number };

let installed = false;
/** The tour's guard while one plays, else null: who hears of a write stopped or a key noted, and the choices held. */
let guard: Guard | null = null;
/** The localStorage keys the page wrote while a tour played, kept until they are put back. */
let notes: StorageNotes = {};
let storageRead: (key: string) => string | null = () => null;
let storageWrite: (key: string, value: string | null) => void = () => {};

/** A request's path, without the host, for the card to name. */
function pathOf(url: string): string {
  try {
    return new URL(url, window.location.href).pathname;
  } catch (e) {
    return String(url).split('?')[0];
  }
}

function install(): void {
  if (installed) {
    return;
  }
  installed = true;

  const fetchBefore = window.fetch;

  window.fetch = function(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (!guard) {
      return fetchBefore.call(this, input, init);
    }
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method || (typeof input === 'object' && 'method' in input ? input.method : 'GET');
    const rule = tourWriteRule(method, url);

    if (rule === 'read' || rule === 'pass') {
      return fetchBefore.call(this, input, init);
    }
    if (rule === 'echo') {
      const body = typeof init?.body === 'string' ? init.body : '{}';

      if (tourWriteIsPlayed(body)) {
        return fetchBefore.call(this, input, init);
      }
      if (tourWriteIsChoice(body)) {
        guard.choices += 1;
      }

      return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    guard.blocked(`${ String(method).toUpperCase() } ${ pathOf(url) }`);

    return Promise.resolve(new Response(JSON.stringify({ message: 'A guided tour is playing: nothing is saved while it does.' }), {
      status: 403, headers: { 'Content-Type': 'application/json' },
    }));
  };

  const proto = XMLHttpRequest.prototype;
  const openBefore = proto.open;
  const sendBefore = proto.send;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  proto.open = function(this: any, method: string, url: string | URL, ...rest: any[]) {
    this.__tourWrite = { method, url: String(url) };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (openBefore as any).call(this, method, url, ...rest);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  proto.send = function(this: any, body?: Document | XMLHttpRequestBodyInit | null) {
    const asked = this.__tourWrite || { method: 'GET', url: '' };
    const rule = guard ? tourWriteRule(asked.method, asked.url) : 'read';

    if (rule === 'read' || rule === 'pass' || rule === 'echo') {
      // Rancher's own calls come this way; the Workbench's preferences go by fetch, so an echo here is passed too
      return sendBefore.call(this, body);
    }
    guard?.blocked(`${ String(asked.method).toUpperCase() } ${ pathOf(asked.url) }`);
    // As a request that never got out: the caller's error path, with nothing sent
    setTimeout(() => {
      this.dispatchEvent(new ProgressEvent('error'));
      this.dispatchEvent(new ProgressEvent('loadend'));
    }, 0);
  };

  installStorage();
}

/** The page's copies of the person's preferences in localStorage: written as the page always writes them, and noted. */
function installStorage(): void {
  let local: Storage | null = null;

  try {
    local = window.localStorage;
  } catch (e) {
    // Storage blocked: the page keeps nothing in this browser, so there is nothing to put back.
    return;
  }
  const store = Storage.prototype;
  const getBefore = store.getItem;
  const setBefore = store.setItem;
  const removeBefore = store.removeItem;
  const note = (key: string, write: () => void, on: Storage) => {
    const before = getBefore.call(on, key);

    write();
    notes = tourStorageNote(notes, key, before, getBefore.call(on, key));
    guard?.noted();
  };

  storageRead = (key) => getBefore.call(local, key);
  storageWrite = (key, value) => (value === null ? removeBefore.call(local, key) : setBefore.call(local, key, value));
  store.setItem = function(this: Storage, key: string, value: string) {
    if (!guard || this !== local || !TOUR_STORAGE_COPIES.includes(String(key))) {
      return setBefore.call(this, key, value);
    }
    note(String(key), () => setBefore.call(this, key, value), this);
  };
  store.removeItem = function(this: Storage, key: string) {
    if (!guard || this !== local || !TOUR_STORAGE_COPIES.includes(String(key))) {
      return removeBefore.call(this, key);
    }
    note(String(key), () => removeBefore.call(this, key), this);
  };
}

/**
 * Turn the guard on for a tour; `onBlocked` hears each write it stops, `onNoted` each localStorage key it notes.
 * Returns the switch that turns it off, which turns off this tour's guard only: a later tour's stays on.
 */
export function guardTourWrites(onBlocked: (what: string) => void, { onNoted = () => {} }: { onNoted?: () => void } = {}): () => void {
  install();
  const mine: Guard = { blocked: onBlocked, noted: onNoted, choices: 0 };

  guard = mine;

  return () => {
    if (guard === mine) {
      guard = null;
    }
  };
}

/**
 * Whether the tour changed one of the person's choices that the page now holds in memory: a preference it saved and
 * this answered without sending (the inbox's marks aside), or a copy of one it wrote to localStorage, not put back yet.
 */
export function tourChoicesHeld(): boolean {
  return (guard?.choices || 0) > 0 || Object.values(notes).some((n) => n.before !== n.wrote);
}

/** The localStorage keys noted so far, to keep with the tour across a reload. */
export function tourStorageKept(): StorageNotes {
  return notes;
}

/**
 * Put back what the page wrote to localStorage while the tour played, and forget it: the tour's end, or its stop.
 * `kept` is what a tour had noted before a reload, put back as the tour resumes, before any page reads it.
 */
export function putBackTourStorage(kept: unknown = null): void {
  install();
  for (const { key, value } of tourStoragePutBack(kept === null ? notes : tourStorageNotes(kept), storageRead)) {
    try {
      storageWrite(key, value);
    } catch (e) {
      // Storage full or blocked now: what is left is the page's own copy, and the person's saved choices still win.
    }
  }
  notes = {};
}
