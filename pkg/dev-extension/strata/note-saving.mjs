/**
 * One note's writing on its way to dev-api, so that none of it is lost.
 *
 * What is typed is kept in this browser first and sent a moment after the typing stops; the copy goes once dev-api holds
 * the same text. A save that fails (offline, dev-api restarting) is tried again until it lands, on this page or, from
 * the copy, on the next one. One save is out at a time and what to send is asked again when it ends, so an older save
 * never lands after a newer one, and an undo typed while one is out is not taken for no change.
 *
 * The note is read before each write. Text there that is neither what this page last knew nor something it sent was
 * written elsewhere: another tab, a phone, the person's agent. That version is kept as a note of its own and this page's
 * text is then saved, so nobody's writing is overwritten and the typing is never interrupted by a question.
 *
 * Each page keeps a copy of its own, so two tabs on one note never write over each other's. A copy whose page has gone is
 * taken up by the next page to look: its words go on in the note when they were typed over what the note still says, and
 * are a note of their own otherwise.
 */

/** How long after the last change a note is saved. */
export const NOTE_SAVE_WAIT_MS = 800;

/** How long after each save that failed the next one is tried; the last holds from then on. */
export const NOTE_RETRY_MS = [2000, 5000, 15_000, 30_000];

/**
 * How old a copy is before its page counts as gone when it did not say so as it closed (a crash, a phone). A page still
 * up writes its copy again with each save it tries, and a browser lets a page it has put away run once a minute.
 */
export const NOTE_KEPT_STALE_MS = 120_000;

/** The longest text kept in the browser: pasted pictures are in the text, and the browser's few megabytes are shared. */
export const NOTE_KEPT_MAX = 1_000_000;

const NO_TEXT = { title: '', content: '' };

function noteText(note) {
  return { title: String(note?.title || ''), content: String(note?.content || '') };
}

function sameText(a, b) {
  return a.title === b.title && a.content === b.content;
}

/** A text's mark, to know it again by: what a copy says was sent, without the texts themselves. */
function noteMark({ title, content }) {
  const all = `${ title }\n${ content }`;
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;

  for (let i = 0; i < all.length; i++) {
    a = Math.imul(a ^ all.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ all.charCodeAt(i), 1597334677);
  }

  return [all.length, a >>> 0, b >>> 0].join('.');
}

/** What every copy's key begins with, whoever's it is. */
export const NOTE_KEPT_PREFIX = 'dev-extension.note.';

/** Whether this browser keeps a copy of any note: what a page asks before it loads the notes to send them. */
export function notesKept() {
  try {
    return Object.keys(window.localStorage).some((key) => key.startsWith(NOTE_KEPT_PREFIX));
  } catch {
    return false;
  }
}

/**
 * The copies kept in `store` (localStorage) under `prefix`, which names whose notes they are, one for each page that has
 * something unsaved: `{ id, page, text, base, sent, at, left }`. `base` is the text the note had when this was typed, null
 * for a note not made yet; `sent` the marks of what was sent and never answered; `left` that its page said it was closing.
 */
export function noteCopies(store, prefix, now = Date.now) {
  const keyOf = (id, page) => `${ prefix }${ id }|${ page }`;

  function read(key) {
    try {
      const kept = JSON.parse(store.getItem(key) || 'null');
      const cut = key.lastIndexOf('|');

      return kept?.text ? {
        id: key.slice(prefix.length, cut), page: key.slice(cut + 1), text: noteText(kept.text), base: kept.base ? noteText(kept.base) : null, sent: [].concat(kept.sent || []), at: Number(kept.at) || 0, left: !!kept.left,
      } : null;
    } catch {
      return null;
    }
  }

  function all() {
    try {
      return Object.keys(store || {}).filter((key) => key.startsWith(prefix) && key.includes('|')).map(read).filter(Boolean).sort((a, b) => b.at - a.at);
    } catch {
      return [];
    }
  }

  /** How long until a copy's page counts as gone: 0 once it has. */
  const goneIn = (copy) => (copy.left ? 0 : Math.max(0, copy.at + NOTE_KEPT_STALE_MS - now()));

  return {
    goneIn,
    has:  (id, page) => !!store && store.getItem(keyOf(id, page)) !== null,
    /** The copies of one note, the newest first. */
    of:   (id) => all().filter((copy) => copy.id === id),
    /** The notes with a copy whose page has gone. */
    left: () => [...new Set(all().filter((copy) => !goneIn(copy)).map((copy) => copy.id))],

    /** Keep a page's copy. False when this browser did not: what is typed is then only on the page. */
    write(id, page, {
      text, base, sent = [], left = false,
    }) {
      try {
        if (store && text.content.length + (base?.content.length || 0) <= NOTE_KEPT_MAX) {
          store.setItem(keyOf(id, page), JSON.stringify({
            text, base, sent, at: now(), ...(left ? { left } : {}),
          }));

          return true;
        }
      } catch { /* Full, or a browser that will not remember. */ }
      // An older text of the page's would be taken for its last.
      store?.removeItem(keyOf(id, page));

      return false;
    },

    /** Take a copy away; with `text`, only while it still says that: not one its page has written since. */
    clear(id, page, text = null) {
      const kept = store && read(keyOf(id, page));

      if (kept && (!text || sameText(kept.text, text))) {
        store.removeItem(keyOf(id, page));
      }
    },
  };
}

/**
 * The saving of the note `id`. `read()` answers it from dev-api, null when there is no such note; `create(text)` and
 * `write(text, over)` send it, `over` being the version it was read at; `keepOther(text, as)` keeps a version written
 * elsewhere as another note, `as` its id when it must be kept once, and answers that note; `queue(work)` runs a save in
 * its turn among the page's other writes; `copies` is noteCopies', `page` this page's name in them. `state` is the
 * page's to watch: `{ exists, deleted, problem, other, look }`, `look` counting the times it should call `refresh`. It
 * outlives the page that asked for it: what is not saved goes on being sent.
 */
export function noteSaving({
  id, state, copies, queue, read, create, write, keepOther, page = crypto.randomUUID(),
}) {
  let text = NO_TEXT;
  /** What dev-api last said it holds. */
  let saved = NO_TEXT;
  /** What else may be there without anybody else having written it: the marks of texts sent whose answer never came. */
  let sent = new Set();
  /** The text last kept in the browser, and whether it was. */
  let wrote = null;
  let kept = true;
  let timer = null;
  let looking = null;
  let busy = null;
  let again = false;
  let failures = 0;
  let landed = 0;

  /** A save that is out counts, whatever is typed now, as does one never answered: dev-api may hold something else. */
  const unsent = () => !!busy || !!sent.size || !sameText(text, saved);

  /** The copies of this note other pages keep, and those whose page has gone. */
  const others = () => copies.of(id).filter((copy) => copy.page !== page);
  const left = () => others().filter((copy) => !copies.goneIn(copy));

  /** The browser's copy as things stand: there while something is not saved, with what it was typed over. */
  function keep(leaving = false) {
    if (!unsent()) {
      copies.clear(id, page);
      wrote = null;
      kept = true;
      state.problem = '';

      return;
    }
    // Taken away by another page, which sends it: dev-api may then hold what this one had typed.
    if (wrote && kept && !copies.has(id, page)) {
      sent.add(noteMark(wrote));
    }
    wrote = text;
    kept = copies.write(id, page, {
      text, base: state.exists ? saved : null, sent: [...sent], left: leaving,
    });
  }

  /** Go on from the copy another page left: this page's own from here, and only then no longer the other's. */
  function take(copy) {
    text = copy.text;
    copy.sent.forEach((mark) => sent.add(mark));
    keep();
    if (kept) {
      copies.clear(id, copy.page, copy.text);
    }
  }

  /** The words other pages left that are not in this one's, each kept as a note. Answers the marks of what those knew. */
  async function keepLeft(going) {
    const known = new Set();

    for (const copy of left()) {
      const mark = noteMark(copy.text);
      const here = sameText(copy.text, going);

      if (here && !kept) {
        continue;
      }
      if (!here && !sameText(copy.text, saved) && !sent.has(mark) && (copy.text.title || copy.text.content)) {
        state.other = await keepOther(copy.text, copy.page);
        [mark, ...copy.sent, ...(copy.base ? [noteMark(copy.base)] : [])].forEach((one) => known.add(one));
      }
      copies.clear(id, copy.page, copy.text);
    }

    return known;
  }

  async function send(going) {
    const known = await keepLeft(going);

    if (state.exists && !sent.size && sameText(going, saved)) {
      return;
    }
    for (let tries = 0; ; tries++) {
      const there = await read();
      const now = there && noteText(there);

      if (now && ![saved, going, wrote].some((ours) => ours && sameText(ours, now)) && !sent.has(noteMark(now)) && !known.has(noteMark(now))) {
        state.other = await keepOther(now);
        known.add(noteMark(now));
      }
      sent.add(noteMark(going));
      keep();
      try {
        if (!there) {
          await create(going);
        } else if (!sameText(now, going)) {
          await write(going, there.version);
        }
      } catch (e) {
        // Written elsewhere between the read and this: read again, so that version is kept too.
        if (e?.status === 409 && there?.version && tries < 3) {
          continue;
        }
        throw e;
      }
      saved = going;
      sent = new Set();
      landed++;
      state.exists = true;
      state.deleted = !!there?.deleted;

      return;
    }
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => save(), ms);
  }

  /** A copy whose page may still be up is looked at again once it would have gone. */
  function lookLater() {
    const waits = others().map(copies.goneIn);

    clearTimeout(looking);
    if (waits.length) {
      looking = setTimeout(() => state.look++, Math.min(...waits) + 1);
    }
  }

  /** Send what is not saved, now. Resolves when that has ended, saved or not: `state.problem` says which. */
  function save(evenBlank = false) {
    clearTimeout(timer);
    if (busy) {
      again = true;

      return busy;
    }
    if (!unsent() && !left().length && (state.exists || !evenBlank)) {
      return Promise.resolve();
    }
    busy = queue(async() => {
      do {
        again = false;
        await send(text);
      } while (again && !sameText(text, saved));
    }).then(() => {
      busy = null;
      failures = 0;
      state.problem = '';
      keep();
      lookLater();
    }, (e) => {
      busy = null;
      // Written again, so that no other page takes this one for gone.
      keep();
      // A refusal is said in dev-api's words; no answer, or one from a service coming back up, is not about the note.
      state.problem = e?.status >= 400 && e.status < 500 && e.message ? e.message : 'Workbench is not answering just now.';
      schedule(NOTE_RETRY_MS[Math.min(failures++, NOTE_RETRY_MS.length - 1)]);
    });

    return busy;
  }

  const [newest] = copies.of(id);

  state.exists = !!newest?.base;
  if (newest) {
    saved = newest.base || NO_TEXT;
    take(newest);
  }

  return {
    state,

    /** The text to show: what was typed here and is not saved yet, else what dev-api holds. */
    text: () => text,

    unsent,

    save,

    /** How many saves have landed: taken before the note is read, for `open` to know a read that is older than one. */
    landed: () => landed,

    /** The page is being closed: what is not saved is the next page's to send, at once. */
    leave() {
      if (unsent()) {
        keep(true);
      }
    },

    /** What is typed is on this page alone: not saved, and not kept in the browser. */
    atRisk: () => unsent() && !kept,

    /**
     * A page shows the note as dev-api answered it, null for one not made yet. Text typed here and not saved stays, and
     * so does text saved since the note was read, when `landed()` was `since`.
     */
    open(note, since = landed) {
      if (since === landed) {
        const typed = unsent();

        state.exists = !!note;
        state.deleted = !!note?.deleted;
        if (!typed || (!busy && note && sameText(noteText(note), text))) {
          text = noteText(note);
          saved = text;
          sent = new Set();
          keep();
        }
      }
      if (unsent() || left().length) {
        save();
      } else {
        lookLater();
      }
    },

    /** The note as typed now. */
    changed(now) {
      if (sameText(now, text)) {
        return;
      }
      text = noteText(now);
      keep();
      schedule(NOTE_SAVE_WAIT_MS);
    },

    /** Make the note if it is not there yet, blank or not: a label, a pin or a picture needs one to be on. */
    async ensure() {
      if (!state.exists) {
        await save(true);
      }
      if (!state.exists) {
        const why = state.problem;

        // With nothing typed there is nothing to go on trying to save.
        keep();
        throw new Error(why || 'The note could not be made.');
      }
    },

    /** Let go of what is not saved: a note deleted before it could be made. */
    forget() {
      clearTimeout(timer);
      text = saved;
      sent = new Set();
      keep();
    },

    /**
     * The page is looked at again: send what is waiting or, with nothing waiting, take what was typed over this text in a
     * tab that has gone. Answers the note as it is now when there is something new to show, which `text()` then is and
     * may be ahead of it; null otherwise.
     */
    async refresh() {
      if (unsent()) {
        save();

        return null;
      }
      const shown = text;
      const note = await read();

      // Typed in while it was read: the save that follows compares the two.
      if (!note || unsent() || text !== shown) {
        return null;
      }
      const same = sameText(noteText(note), shown) && !!note.deleted === state.deleted;

      saved = noteText(note);
      text = saved;
      state.deleted = !!note.deleted;
      const next = left().find((copy) => (copy.base && sameText(copy.base, saved)) || copy.sent.includes(noteMark(saved)));

      if (next && !sameText(next.text, saved)) {
        take(next);
        save();

        return note;
      }
      if (left().length) {
        save();
      } else {
        lookLater();
      }

      return same ? null : note;
    },
  };
}
