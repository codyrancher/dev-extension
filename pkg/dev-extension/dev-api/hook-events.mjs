// Per-person custom hook events ring buffer and generic session-expired asks (Hook Primitives v1.2).
//
// Inlined into dev-api/server.mjs by scripts/gen-dev-api.mjs, so every top-level identifier starts
// with `hookEvents` or `HOOK_EVENTS_`.
import pathHookEv from 'node:path';
import cryptoHookEv from 'node:crypto';
import { artifactFs } from './artifacts.mjs';
import { PERSON_RECORD_MOUNTS } from './person-record.mjs';

const fsHookEv = artifactFs(PERSON_RECORD_MOUNTS.users);

/** Maximum events retained per person in the ring buffer. */
export const HOOK_EVENTS_MAX = 200;
/** Maximum serialized JSON payload size per event in bytes (16 KiB). */
export const HOOK_EVENTS_MAX_BYTES = 16 * 1024;
/** Maximum active session-expired asks per person. */
export const HOOK_EVENTS_MAX_ASKS = 20;
/** Per-person write rate limit (60 writes/min). */
export const HOOK_EVENTS_RATE_LIMIT = 60;
export const HOOK_EVENTS_RATE_WINDOW_MS = 60_000;
/** Grammar for event `source` and `type` segments. */
export const HOOK_EVENTS_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** Grammar for session-ask `id`. */
export const HOOK_EVENTS_ASK_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Safe Workbench-relative route path grammar for `mode: 'route'`. */
const HOOK_EVENTS_ROUTE_RE = /^[a-z0-9:_-]+(?:\/[a-z0-9:_-]+)*$/;
const HOOK_EVENTS_DEFAULT_REASON = 'Your session expired and needs you to sign in again.';

function hookEventsFail(status, message, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

function hookEventsWriteTextSafe(file, text) {
  try {
    fsHookEv.mkdirSync(pathHookEv.dirname(file), { recursive: true });
    const tmp = `${ file }.${ process.pid }.tmp`;

    fsHookEv.writeFileSync(tmp, text, 'utf8');
    fsHookEv.renameSync(tmp, file);

    return true;
  } catch (e) {
    if (e?.code === 'EROFS' || e?.code === 'EACCES' || e?.code === 'EPERM') {
      return false;
    }
    throw e;
  }
}

function hookEventsIsPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function hookEventsIsValidUrl(raw) {
  const s = String(raw || '').trim();

  if (!s) {
    return true;
  }
  if (s.length > 512 || /\s/.test(s)) {
    return false;
  }

  return s.startsWith('https://') || s.startsWith('http://') || s.startsWith('/dashboard/');
}

/** Validate a `POST /me/hook-events` request body. */
export function hookEventsValidateEvent(body) {
  if (!hookEventsIsPlainObject(body)) {
    throw hookEventsFail(400, 'Event body must be a JSON object.');
  }
  const source = String(body.source ?? '').trim();

  if (!HOOK_EVENTS_SLUG_RE.test(source)) {
    throw hookEventsFail(400, `Field "source" must match ${ HOOK_EVENTS_SLUG_RE }.`);
  }
  const type = String(body.type ?? '').trim();

  if (!HOOK_EVENTS_SLUG_RE.test(type)) {
    throw hookEventsFail(400, `Field "type" must match ${ HOOK_EVENTS_SLUG_RE }.`);
  }
  const title = String(body.title ?? '').trim();

  if (!title || title.length > 200) {
    throw hookEventsFail(400, 'Field "title" is required and must be 1..200 characters.');
  }
  const summary = body.summary === undefined || body.summary === null ? '' : String(body.summary).trim();

  if (summary.length > 500) {
    throw hookEventsFail(400, 'Field "summary" must be at most 500 characters.');
  }
  const url = body.url === undefined || body.url === null ? '' : String(body.url).trim();

  if (url && !hookEventsIsValidUrl(url)) {
    throw hookEventsFail(400, 'Field "url" must be an https://, http://, or /dashboard/... URL of at most 512 characters.');
  }
  let data = {};

  if (body.data !== undefined && body.data !== null) {
    if (!hookEventsIsPlainObject(body.data)) {
      throw hookEventsFail(400, 'Field "data" must be a plain JSON object.');
    }
    data = body.data;
  }
  const payload = {
    source, type, title, summary, url, data,
  };
  const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');

  if (bytes > HOOK_EVENTS_MAX_BYTES) {
    throw hookEventsFail(413, `Event payload is ${ bytes } bytes, exceeding the ${ HOOK_EVENTS_MAX_BYTES }-byte limit.`);
  }

  return payload;
}

/** Validate a `POST /me/session-asks` request body. */
export function hookEventsValidateAsk(body) {
  if (!hookEventsIsPlainObject(body)) {
    throw hookEventsFail(400, 'Session ask body must be a JSON object.');
  }
  const source = String(body.source ?? '').trim();

  if (!HOOK_EVENTS_SLUG_RE.test(source)) {
    throw hookEventsFail(400, `Field "source" must match ${ HOOK_EVENTS_SLUG_RE }.`);
  }
  const id = body.id === undefined || body.id === null || String(body.id).trim() === ''
    ? `${ source }-session`
    : String(body.id).trim();

  if (!HOOK_EVENTS_ASK_ID_RE.test(id)) {
    throw hookEventsFail(400, `Field "id" must match ${ HOOK_EVENTS_ASK_ID_RE }.`);
  }
  const label = String(body.label ?? '').trim();

  if (!label || label.length > 60) {
    throw hookEventsFail(400, 'Field "label" is required and must be 1..60 characters.');
  }
  const reasonRaw = body.reason === undefined || body.reason === null || String(body.reason).trim() === ''
    ? HOOK_EVENTS_DEFAULT_REASON
    : String(body.reason).trim();

  if (reasonRaw.length > 200) {
    throw hookEventsFail(400, 'Field "reason" must be at most 200 characters.');
  }
  const mode = body.mode === undefined || body.mode === null || String(body.mode).trim() === ''
    ? 'browser'
    : String(body.mode).trim().toLowerCase();

  if (mode !== 'browser' && mode !== 'route') {
    throw hookEventsFail(400, 'Field "mode" must be "browser" or "route".');
  }
  const rawUrl = String(body.url ?? '').trim();

  if (!rawUrl || rawUrl.length > 512) {
    throw hookEventsFail(400, 'Field "url" is required and must be at most 512 characters.');
  }
  let url = rawUrl;

  if (mode === 'browser') {
    const okScheme = (rawUrl.startsWith('https://') && rawUrl.length > 8) || (rawUrl.startsWith('http://') && rawUrl.length > 7);

    if (!okScheme || /\s/.test(rawUrl)) {
      throw hookEventsFail(400, 'Field "url" must be a valid https:// or http:// URL when mode is "browser".');
    }
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(rawUrl) || rawUrl.includes('..') || rawUrl.includes('//')) {
      throw hookEventsFail(400, 'Field "url" must be a safe Workbench-relative route path when mode is "route".');
    }
    const clean = rawUrl.replace(/^\/+|\/+$/g, '');

    if (!clean || !HOOK_EVENTS_ROUTE_RE.test(clean)) {
      throw hookEventsFail(400, 'Field "url" must be a safe Workbench-relative route path when mode is "route".');
    }
    url = clean;
  }

  return {
    id,
    source,
    label,
    reason: reasonRaw,
    url,
    mode,
  };
}

/** Convert a stored hook event into an automation event for `recordAutoEvents`. */
export function hookEventsToAutoEvent(event) {
  return {
    id:      event.id,
    source:  'hook',
    name:    `hook.${ event.source }.${ event.type }`,
    at:      event.at,
    subject: `${ event.source }:${ event.type }`,
    title:   event.title,
    url:     event.url || '',
    actor:   event.owner,
    owner:   event.owner,
    payload: {
      source:  event.source,
      type:    event.type,
      summary: event.summary || '',
      data:    event.data || {},
    },
  };
}

/**
 * Create a per-person hook events ring buffer and session-asks store backed by `<root>/events.jsonl`
 * and `<root>/session-asks.json`.
 */
export function hookEventsCreate({
  rootFor = null,
  now = () => Date.now(),
  rateLimit = HOOK_EVENTS_RATE_LIMIT,
  rateWindowMs = HOOK_EVENTS_RATE_WINDOW_MS,
} = {}) {
  const eventCache = new Map();
  const askCache = new Map();
  const rateBuckets = new Map();

  function personKey(person) {
    const key = String(person?.userId || person?.owner || '').trim();

    if (!key) {
      throw hookEventsFail(401, 'Authentication is required.');
    }

    return key;
  }

  function rootDir(person) {
    const dir = typeof rootFor === 'function' ? rootFor(person) : '';

    return dir ? String(dir) : '';
  }

  function checkRate(key) {
    const t = now();
    const cutoff = t - rateWindowMs;
    const list = (rateBuckets.get(key) || []).filter((ts) => ts > cutoff);

    if (list.length >= rateLimit) {
      const retryAfterSec = Math.max(1, Math.ceil((list[0] + rateWindowMs - t) / 1000));

      rateBuckets.set(key, list);
      throw hookEventsFail(429, `Hook event write rate limit exceeded (${ rateLimit } writes per minute). Try again in ${ retryAfterSec }s.`, { retryAfterSec });
    }
    list.push(t);
    rateBuckets.set(key, list);
  }

  function loadEvents(person, key) {
    if (eventCache.has(key)) {
      return eventCache.get(key);
    }
    const dir = rootDir(person);
    let list = [];

    if (dir) {
      try {
        const text = fsHookEv.readFileSync(pathHookEv.join(dir, 'events.jsonl'), 'utf8');

        list = text
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .slice(-HOOK_EVENTS_MAX);
      } catch {}
    }
    eventCache.set(key, list);

    return list;
  }

  function saveEvents(person, list) {
    const dir = rootDir(person);

    if (!dir) {
      return;
    }
    const text = list.length ? `${ list.map((e) => JSON.stringify(e)).join('\n') }\n` : '';

    hookEventsWriteTextSafe(pathHookEv.join(dir, 'events.jsonl'), text);
  }

  function loadAsks(person, key) {
    if (askCache.has(key)) {
      return askCache.get(key);
    }
    const dir = rootDir(person);
    const map = new Map();

    if (dir) {
      try {
        const parsed = JSON.parse(fsHookEv.readFileSync(pathHookEv.join(dir, 'session-asks.json'), 'utf8'));
        const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.asks) ? parsed.asks : []);

        for (const ask of items) {
          if (ask && typeof ask.id === 'string' && ask.id) {
            map.set(ask.id, ask);
          }
        }
      } catch {}
    }
    askCache.set(key, map);

    return map;
  }

  function saveAsks(person, map) {
    const dir = rootDir(person);

    if (!dir) {
      return;
    }
    const list = [...map.values()];

    hookEventsWriteTextSafe(pathHookEv.join(dir, 'session-asks.json'), `${ JSON.stringify({ asks: list }, null, 2) }\n`);
  }

  return {
    emit(person, body) {
      const key = personKey(person);

      checkRate(key);
      const valid = hookEventsValidateEvent(body);
      const ts = now();
      const rand = cryptoHookEv.randomBytes(4).toString('hex');
      const event = {
        id:        `hev-${ ts }-${ rand }`,
        owner:     String(person?.owner || key),
        source:    valid.source,
        type:      valid.type,
        eventName: `hook.${ valid.source }.${ valid.type }`,
        title:     valid.title,
        summary:   valid.summary,
        url:       valid.url,
        data:      valid.data,
        at:        new Date(ts).toISOString(),
      };
      const list = loadEvents(person, key);

      list.push(event);
      while (list.length > HOOK_EVENTS_MAX) {
        list.shift();
      }
      saveEvents(person, list);

      return { event };
    },

    list(person, {
      source = '', type = '', since = '', limit = 50,
    } = {}) {
      const key = personKey(person);
      const list = loadEvents(person, key);
      const cleanSource = String(source || '').trim();
      const cleanType = String(type || '').trim();
      const sinceMs = since ? Date.parse(String(since)) : NaN;
      const filtered = [];

      for (let i = list.length - 1; i >= 0; i--) {
        const ev = list[i];

        if (cleanSource && ev.source !== cleanSource) {
          continue;
        }
        if (cleanType && ev.type !== cleanType) {
          continue;
        }
        if (Number.isFinite(sinceMs) && Date.parse(ev.at || '') <= sinceMs) {
          continue;
        }
        filtered.push(ev);
      }
      const cap = Math.min(Math.max(Math.floor(Number(limit) || 50), 1), HOOK_EVENTS_MAX);

      return {
        events: filtered.slice(0, cap),
        total:  filtered.length,
      };
    },

    listAsks(person) {
      const key = personKey(person);
      const map = loadAsks(person, key);
      const asks = [...map.values()].sort((a, b) => (Date.parse(b.at || b.createdAt || '') || 0) - (Date.parse(a.at || a.createdAt || '') || 0));

      return { asks };
    },

    upsertAsk(person, body) {
      const key = personKey(person);

      checkRate(key);
      const valid = hookEventsValidateAsk(body);
      const map = loadAsks(person, key);
      const existing = map.get(valid.id);

      if (!existing && map.size >= HOOK_EVENTS_MAX_ASKS) {
        throw hookEventsFail(409, `Maximum of ${ HOOK_EVENTS_MAX_ASKS } active session asks reached. Clear one before adding another.`);
      }
      const ts = now();
      const at = new Date(ts).toISOString();
      const ask = {
        id:          valid.id,
        source:      valid.source,
        label:       valid.label,
        reason:      valid.reason,
        url:         valid.url,
        mode:        valid.mode,
        at,
        createdAt:   existing?.createdAt || at,
        fingerprint: `${ valid.id }:${ ts }`,
      };

      map.set(valid.id, ask);
      saveAsks(person, map);

      return { ask };
    },

    deleteAsk(person, rawId) {
      const key = personKey(person);
      const id = String(rawId || '').trim();

      if (!HOOK_EVENTS_ASK_ID_RE.test(id)) {
        throw hookEventsFail(400, `Session ask id "${ id.slice(0, 64) }" must match ${ HOOK_EVENTS_ASK_ID_RE }.`);
      }
      const map = loadAsks(person, key);
      const deleted = map.delete(id);

      if (deleted) {
        saveAsks(person, map);
      }

      return { ok: true, deleted };
    },

    reset() {
      eventCache.clear();
      askCache.clear();
      rateBuckets.clear();
    },
  };
}
