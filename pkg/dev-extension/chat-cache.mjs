/**
 * What this browser keeps of the conversations it has read (2026-12-03).
 *
 * Opening a conversation read its transcript from nothing: the last megabyte of it, through dev-api, before
 * anything was drawn. On a phone that is seconds of an empty chat, and when that one read failed the chat said
 * so in red over nothing at all. Closing the drawer threw the read away, so opening it again paid for it again.
 *
 * So the newest part of each conversation read here is kept, and opening it again draws that at once and reads
 * on from where it ends - the same read from an offset that every poll makes - instead of from nothing:
 *
 * - **In memory** for the life of the tab, so closing and opening the drawer, or moving between pages, finds
 *   the conversation as it was left (CHAT_CACHE_MEMORY conversations).
 * - **In IndexedDB** for a reload or a new tab. Not localStorage: that is about 5 MB for the whole origin, which
 *   is Rancher's own origin and shared with the dashboard, it is synchronous, and one long conversation's
 *   tail is a tenth of it or more; a full store would break Rancher's own writes. IndexedDB is asynchronous and
 *   its quota is a share of the disk. A browser that has none (a private window) keeps the memory half only.
 *
 * Kept by owner (the Rancher principal, as `currentOwner` gives it) and conversation id, so one person's
 * conversation never opens for another person on the same browser. Bounded: the newest CHAT_CACHE_LINES records
 * of a transcript up to CHAT_CACHE_BYTES, and the newest CHAT_CACHE_CONVERSATIONS conversations up to
 * CHAT_CACHE_TOTAL_BYTES together, none older than CHAT_CACHE_KEEP_MS.
 *
 * Kept as stale, not as true. A different transcript (a `/clear`, a `/resume`) or a shorter one is a restart to
 * the read (readSpan), which empties the view and reads from 0; one rewritten in place is found when the first
 * read from the kept offset does not begin with a whole record (chatCacheJoins), and is read again from 0.
 *
 * Only what the chat draws is kept (chatLeanLine): the records it reads, the tool results cut where it cuts them,
 * and none of the CLI's own bookkeeping - the API requests it logs, file snapshots, the files an @-mention read,
 * a tool's raw result beside the one it was given.
 *
 * The pure half is importless so `node --test` loads it as it is; the store at the end takes its IndexedDB.
 */

export const CHAT_CACHE_DB = 'dev-extension.chat-cache';
/** Conversations kept by this browser, everyone's together, newest first. */
export const CHAT_CACHE_CONVERSATIONS = 12;
/** Conversations held in memory for the life of the tab. */
export const CHAT_CACHE_MEMORY = 8;
/** The newest records of one transcript that are kept. */
export const CHAT_CACHE_LINES = 400;
/** The most bytes (UTF-8, as kept) of one transcript. */
export const CHAT_CACHE_BYTES = 512 * 1024;
/** The most bytes of every kept transcript together. */
export const CHAT_CACHE_TOTAL_BYTES = 4 * 1024 * 1024;
/** A conversation not opened for this long is not kept. */
export const CHAT_CACHE_KEEP_MS = 14 * 24 * 60 * 60_000;
/** How much of a tool's result the chat draws (ChatPane's `t.result.slice(0, 6000)`), and one more for its "…". */
export const CHAT_CACHE_RESULT_CHARS = 6001;
/** A record bigger than this once leaned is kept without its pictures: a screenshot is most of a record that size. */
export const CHAT_CACHE_LINE_BYTES = 128 * 1024;

/**
 * The claude records the chat reads, by `type`: the turns, the CLI's notes, and what the state is derived from
 * (chat-transcript.mjs, chat-state.mjs). Anything else - `api-request`, `api-request-blob`, `file-history-*`,
 * `data-flow-records` and whatever a later CLI adds - is its own bookkeeping, never drawn, and not kept.
 */
export const CHAT_CACHE_CLAUDE_TYPES = [
  'user', 'assistant', 'system', 'summary', 'attachment', 'queue-operation', 'last-prompt', 'continued-in', 'relocated',
  'ended-by-model', 'mode', 'permission-mode', 'ai-title', 'custom-title', 'cost-state',
];

/** The attachments the chat draws or derives from (attachmentNote, and chat-state's model and queued messages). */
export const CHAT_CACHE_ATTACHMENTS = [
  'hook_system_message', 'hook_non_blocking_error', 'hook_error_during_execution', 'hook_cancelled', 'hook_blocking_error',
  'hook_stopped_continuation', 'file', 'pdf_reference', 'max_turns_reached', 'plan_mode', 'plan_mode_exit', 'queued_command', 'model',
];

const CLAUDE_TYPES = new Set(CHAT_CACHE_CLAUDE_TYPES);
const ATTACHMENTS = new Set(CHAT_CACHE_ATTACHMENTS);

/** The key a conversation is kept under: whose, and which. '' when either is unknown, which keeps nothing. */
export function chatCacheKey(owner, id) {
  return owner && id ? `${ owner }|${ id }` : '';
}

/** A string's length in UTF-8, without encoding it. */
export function utf8Length(text) {
  let n = 0;

  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);

    if (c < 0x80) {
      n += 1;
    } else if (c < 0x800) {
      n += 2;
    } else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xFC00) === 0xDC00) {
      n += 4;
      i++;
    } else {
      n += 3;
    }
  }

  return n;
}

function cut(text) {
  return typeof text === 'string' && text.length > CHAT_CACHE_RESULT_CHARS ? text.slice(0, CHAT_CACHE_RESULT_CHARS) : text;
}

/** An image block without its picture: the chat then names it rather than drawing it. */
function withoutPicture(block) {
  if (block?.type === 'image') {
    return { type: 'image', source: { type: 'omitted' } };
  }
  if (block?.type === 'tool_result' && Array.isArray(block.content)) {
    return { ...block, content: block.content.map(withoutPicture) };
  }

  return block;
}

function leanBlock(block) {
  if (!block || typeof block !== 'object') {
    return block;
  }
  if (block.type === 'thinking' && 'signature' in block) {
    const { signature, ...rest } = block; // eslint-disable-line no-unused-vars

    return rest;
  }
  if (block.type === 'redacted_thinking') {
    // Its data is ciphertext, and the chat says only "(Thinking redacted)".
    return { type: 'redacted_thinking' };
  }
  if (block.type === 'tool_result') {
    if (Array.isArray(block.content)) {
      return { ...block, content: block.content.map((c) => (c?.type === 'text' ? { ...c, text: cut(c.text) } : c)) };
    }

    return { ...block, content: cut(block.content) };
  }

  return block;
}

/**
 * One transcript record as it is kept, or null when it is not: a record the chat does not read, or one that
 * does not parse (the cut line a byte-cut read begins with).
 *
 * An agy step is kept whole: each is a turn or a tool call the chat draws. A claude record keeps what the chat
 * reads of it: `toolUseResult` (the tool's raw result, an Edit's whole original file among it) becomes `true`,
 * which is all that is asked of it; a thinking block loses its signature, redacted thinking its ciphertext, an
 * @-mentioned file its contents (the chat says "Read <path> (N lines)"); a tool's result is cut where the chat
 * cuts it. A record still bigger than CHAT_CACHE_LINE_BYTES is kept without its pictures.
 */
export function chatLeanLine(line) {
  let entry;

  try {
    entry = JSON.parse(String(line));
  } catch {
    return null;
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return null;
  }
  if (typeof entry.step_index === 'number' && typeof entry.source === 'string') {
    return String(line);
  }
  if (!CLAUDE_TYPES.has(entry.type)) {
    return null;
  }
  const out = { ...entry };

  if (out.type === 'attachment') {
    const a = out.attachment;

    if (!a || !ATTACHMENTS.has(a.type)) {
      return null;
    }
    if ((a.type === 'file' || a.type === 'pdf_reference') && a.content && typeof a.content === 'object') {
      const lines = a.content.file?.numLines;

      out.attachment = { ...a, content: lines === undefined ? {} : { file: { numLines: lines } } };
    }
  }
  if (out.toolUseResult !== undefined) {
    out.toolUseResult = true;
  }
  if (Array.isArray(out.message?.content)) {
    out.message = { ...out.message, content: out.message.content.map(leanBlock) };
  }
  const lean = JSON.stringify(out);

  if (lean.length > CHAT_CACHE_LINE_BYTES && Array.isArray(out.message?.content)) {
    return JSON.stringify({ ...out, message: { ...out.message, content: out.message.content.map(withoutPicture) } });
  }

  return lean;
}

/**
 * What is kept of a conversation the view holds, or null when there is nothing to keep.
 *
 * `lines` are the view's lines, oldest first, ending where `offset` minus the `remainder` (a record still being
 * written) ends; the kept copy ends there too, on a whole record, so the next read from its offset begins with
 * one. From the newest back, records are leaned and kept until CHAT_CACHE_LINES or CHAT_CACHE_BYTES; `start` is
 * where the oldest kept record begins in the file, which is where an earlier page is read back from.
 *
 * `memo` (raw line to lean line) saves leaning the same records on every save; it is trimmed to the records
 * this save looked at.
 *
 * @param {{ owner: string, id: string, cli?: string, file: string, offset: number, remainder?: string, lines: string[] }} held
 * @param {{ now?: number, memo?: Map<string, string|null> | null }} [options]
 */
export function chatCacheSnapshot({
  owner, id, cli, file, offset, remainder = '', lines,
}, { now = Date.now(), memo = null } = {}) {
  const key = chatCacheKey(owner, id);
  const end = Number(offset) - utf8Length(String(remainder || ''));

  if (!key || !file || !Array.isArray(lines) || !lines.length || !(end > 0)) {
    return null;
  }
  const kept = [];
  const seen = new Map();
  let bytes = 0;
  let span = 0;
  let start = end;

  for (let i = lines.length - 1; i >= 0 && kept.length < CHAT_CACHE_LINES; i--) {
    const raw = String(lines[i]);
    const lean = memo?.has(raw) ? memo.get(raw) : chatLeanLine(raw);

    seen.set(raw, lean);
    span += utf8Length(raw) + 1;
    if (lean === null) {
      continue;
    }
    const size = utf8Length(lean) + 1;

    if (bytes + size > CHAT_CACHE_BYTES) {
      break;
    }
    kept.push(lean);
    bytes += size;
    start = end - span;
  }
  if (memo) {
    memo.clear();
    for (const [raw, lean] of seen) {
      memo.set(raw, lean);
    }
  }
  if (!kept.length || start < 0) {
    return null;
  }

  return {
    key, owner, id, cli: String(cli || ''), file: String(file), offset: end, start, lines: kept.reverse(), bytes, at: now,
  };
}

/**
 * Whether the first read after a kept copy joins it: 'ok' when its bytes begin with a whole record, 'rewritten'
 * when they do not (the file was rewritten in place, so the kept offset is somewhere in the middle of a record),
 * and 'wait' while the read has not reached the end of its first record.
 */
export function chatCacheJoins(data) {
  const text = String(data ?? '');
  const nl = text.indexOf('\n');

  if (!text) {
    return 'wait';
  }
  if (nl < 0) {
    return text.startsWith('{') ? 'wait' : 'rewritten';
  }
  try {
    const entry = JSON.parse(text.slice(0, nl));

    return entry && typeof entry === 'object' && !Array.isArray(entry) ? 'ok' : 'rewritten';
  } catch {
    return 'rewritten';
  }
}

/**
 * Whether a kept copy may be drawn for this conversation: whose and which it is, its CLI, and its age. `born` is when
 * the conversation was made, in ms, 0 when not known: a copy kept before that is of the last one to have its id.
 */
export function chatCacheFits(snap, {
  owner, id, cli, born = 0, now = Date.now(),
}) {
  return !!snap && snap.key === chatCacheKey(owner, id) && snap.owner === owner && snap.id === id &&
    (!snap.cli || !cli || snap.cli === cli) && Array.isArray(snap.lines) && snap.lines.length > 0 &&
    now - (Number(snap.at) || 0) < CHAT_CACHE_KEEP_MS && (Number(snap.at) || 0) >= born;
}

/**
 * Which kept conversations go: everything past CHAT_CACHE_KEEP_MS, then the oldest past CHAT_CACHE_CONVERSATIONS,
 * then the oldest until the rest fit CHAT_CACHE_TOTAL_BYTES. `index` is `{ key, at, bytes }` for each.
 */
export function chatCacheEvict(index, now = Date.now()) {
  const newest = [...(index || [])].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
  const gone = [];
  let total = 0;
  let count = 0;

  for (const entry of newest) {
    const bytes = Number(entry.bytes) || 0;

    if (now - (Number(entry.at) || 0) >= CHAT_CACHE_KEEP_MS || count >= CHAT_CACHE_CONVERSATIONS || total + bytes > CHAT_CACHE_TOTAL_BYTES) {
      gone.push(entry.key);
    } else {
      count++;
      total += bytes;
    }
  }

  return gone;
}

/* ── In memory, for the life of the tab ─────────────────────────────────────────────────────── */

const CHAT_CACHE_HELD = new Map();

/** The kept copy held in memory under `key`, or null; reading it makes it the newest. */
export function chatCacheHeld(key) {
  const snap = key ? CHAT_CACHE_HELD.get(key) : null;

  if (!snap) {
    return null;
  }
  CHAT_CACHE_HELD.delete(key);
  CHAT_CACHE_HELD.set(key, snap);

  return snap;
}

/** Hold `snap` in memory, the oldest going past CHAT_CACHE_MEMORY. */
export function chatCacheHold(snap) {
  if (!snap?.key) {
    return;
  }
  CHAT_CACHE_HELD.delete(snap.key);
  CHAT_CACHE_HELD.set(snap.key, snap);
  while (CHAT_CACHE_HELD.size > CHAT_CACHE_MEMORY) {
    CHAT_CACHE_HELD.delete(CHAT_CACHE_HELD.keys().next().value);
  }
}

/** Forget what memory holds under `key`. */
export function chatCacheLetGo(key) {
  CHAT_CACHE_HELD.delete(key);
}

/* ── In IndexedDB, for a reload ──────────────────────────────────────────────────────────────── */

/**
 * The browser's half: `get`, `put` (which evicts) and `drop`, each answering rather than throwing, so a browser
 * that will not keep anything is a chat that reads as it always did. Two stores: `transcripts` holds the kept
 * copies, `index` only `{ key, at, bytes }` for each, so eviction reads a few hundred bytes rather than every
 * transcript. `idb` is the IDBFactory, `indexedDB` in a page.
 */
export function chatCacheStore(idb) {
  let opening = null;

  const open = () => {
    opening ||= new Promise((resolve) => {
      let req;

      try {
        req = idb ? idb.open(CHAT_CACHE_DB, 1) : null;
      } catch {
        req = null;
      }
      if (!req) {
        resolve(null);

        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;

        for (const name of ['transcripts', 'index']) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, { keyPath: 'key' });
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });

    return opening;
  };

  const done = (request) => new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });

  return {
    async get(key) {
      try {
        const db = key ? await open() : null;

        return db ? (await done(db.transaction('transcripts').objectStore('transcripts').get(key))) || null : null;
      } catch {
        return null;
      }
    },

    async put(snap, now = Date.now()) {
      try {
        const db = snap?.key ? await open() : null;

        if (!db) {
          return;
        }
        const write = db.transaction(['transcripts', 'index'], 'readwrite');

        write.objectStore('transcripts').put(snap);
        write.objectStore('index').put({ key: snap.key, at: snap.at, bytes: snap.bytes });
        const index = (await done(write.objectStore('index').getAll())) || [];
        const gone = chatCacheEvict(index, now);

        if (gone.length) {
          const drop = db.transaction(['transcripts', 'index'], 'readwrite');

          for (const key of gone) {
            drop.objectStore('transcripts').delete(key);
            drop.objectStore('index').delete(key);
          }
        }
      } catch {
        // Not kept, then: the next open reads from nothing, as it always did.
      }
    },

    async drop(key) {
      try {
        const db = key ? await open() : null;

        if (db) {
          const drop = db.transaction(['transcripts', 'index'], 'readwrite');

          drop.objectStore('transcripts').delete(key);
          drop.objectStore('index').delete(key);
        }
      } catch {
        // Nothing to drop.
      }
    },
  };
}
