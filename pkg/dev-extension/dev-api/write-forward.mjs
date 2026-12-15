// Writes made where the lease is (step 12 of the data-model refactor, CO-13).
//
// For the seconds of a roll two dev-api processes serve, and a write landing on the one that does not
// hold the lease (holder-lease.mjs) used to be made there: a GitHub write held in that process's memory
// and never confirmed, a token claim granted beside the holder's, a stage written with no event, a
// conversation's ring that rang nothing. Now that process passes the write to the holder over the pod
// network, at the address the Lease names, and hands back the holder's answer as it came. Reads stay
// where they land, as do streams (an upgrade is never a write here).
//
//   - Every write is passed on but the few in WRITE_FORWARD_LOCAL, which hold nothing of dev-api's.
//   - The caller's headers go with it - the aggregator's token and `x-dev-caller`, which the holder's own
//     gate checks again - with the method, the path, the query and the body as they came.
//   - `x-dev-api-hop` names the process that passed it on: a process that does not hold the lease and
//     is handed a write with it answers 503 rather than passing it on again.
//   - `x-dev-api-from` is the address the write first came from, since the holder tells an agent's
//     workspace by it; the holder believes it only from a dev-api pod (server.mjs, callerOf).
//   - No holder to be had, or one that cannot be reached: 503 with `Retry-After` and `retryInMs`, and
//     nothing written here.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `writeForward` or `WRITE_FORWARD_`. node:http's `request` is handed in.

/** The process that passed a write on; a write carrying it is never passed on again. */
export const WRITE_FORWARD_HOP = 'x-dev-api-hop';
/** The address a passed-on write first came from. */
export const WRITE_FORWARD_FROM = 'x-dev-api-from';
/** On every answer: the process that answered. */
export const WRITE_FORWARD_POD = 'x-dev-api-pod';
/** On a passed-on write's answer: the process that passed it on. */
export const WRITE_FORWARD_VIA = 'x-dev-api-via';
/** On a 503 of this file's: `not-holder` (the process passed to has let go) or `unreachable`. */
export const WRITE_FORWARD_BUSY = 'x-dev-api-busy';
/** When a refused write may be sent again: the next look at the Lease, or a holder's start. */
export const WRITE_FORWARD_RETRY_MS = 2_000;
/** The longest a connection to the holder may take: a pod that is gone does not answer a SYN. */
export const WRITE_FORWARD_CONNECT_MS = 3_000;
/** The longest a passed-on write waits for its answer: the aggregator's own bound, for a prepare's ten minutes. */
export const WRITE_FORWARD_WAIT_MS = 11 * 60_000;
/** The most of a body passed on: the aggregator's limit, far above a page's largest write. */
export const WRITE_FORWARD_BODY_MAX = 16 * 1024 * 1024;
/** How long a stopping process keeps answering while its endpoint leaves the Service. */
export const WRITE_FORWARD_DRAIN_MS = 5_000;

/**
 * The writes made where they land, and why. Everything else that is not a read is passed to the holder.
 */
export const WRITE_FORWARD_LOCAL = [
  // A conversation's pane: typed into, its keys pressed, its thinking set, an image written beside it.
  // agents-api is their one writer and takes them one at a time per conversation; dev-api keeps nothing
  // of them, and a keystroke refused for a roll would be a keystroke lost.
  { methods: ['POST'], pattern: /^\/conversations\/[^/]+\/(type|keys|thinking|image)$/ },
  // Jira's own API, passed through to external-services-api, which holds the token; nothing of it is kept here.
  { methods: ['POST', 'PUT', 'PATCH', 'DELETE'], pattern: /^\/jira\// },
];

/** Whether a request is a write the holder makes: not a read, and not one of WRITE_FORWARD_LOCAL. */
export function writeForwardWanted(method, pathname) {
  const verb = String(method || 'GET').toUpperCase();

  if (verb === 'GET' || verb === 'HEAD' || verb === 'OPTIONS') {
    return false;
  }

  return !WRITE_FORWARD_LOCAL.some((l) => l.methods.includes(verb) && l.pattern.test(String(pathname || '')));
}

/** Connection-level headers, which belong to one hop, and the two this file sets itself. */
const WRITE_FORWARD_DROP = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'expect', 'content-length', WRITE_FORWARD_HOP, WRITE_FORWARD_FROM]);

/**
 * The headers a write is passed on with: the caller's, less the connection's, with the hop, the first address and the
 * body's length. A workspace command's `x-dev-proof` goes too: the holder places the write's caller again, and the
 * proof is part of who that is. It goes only to another dev-api.
 */
export function writeForwardHeaders(headers, { pod, from, length }) {
  const out = {};

  for (const [key, value] of Object.entries(headers || {})) {
    if (value !== undefined && !WRITE_FORWARD_DROP.has(key.toLowerCase())) {
      out[key] = value;
    }
  }
  out[WRITE_FORWARD_HOP] = String(pod || 'dev-api');
  out[WRITE_FORWARD_FROM] = String(from || '').replace(/^::ffff:/, '');
  out['content-length'] = String(length || 0);

  return out;
}

/** The holder's answer's headers as they are handed back: less its connection's, with who passed it on. */
export function writeForwardAnswerHeaders(headers, via) {
  const out = {};

  for (const [key, value] of Object.entries(headers || {})) {
    if (value !== undefined && !['connection', 'keep-alive', 'transfer-encoding'].includes(key.toLowerCase())) {
      out[key] = value;
    }
  }
  out[WRITE_FORWARD_VIA] = String(via || '');

  return out;
}

/** A write this process may neither make nor pass on: `{ status, headers, body }`, a 503 that says when to try again. */
export function writeForwardBusy(why, { kind = 'unreachable', holder = '', retryMs = WRITE_FORWARD_RETRY_MS } = {}) {
  const seconds = Math.max(1, Math.ceil(retryMs / 1000));

  return {
    status:  503,
    headers: { 'retry-after': String(seconds), [WRITE_FORWARD_BUSY]: kind },
    body:    {
      error: `${ why } Nothing was written; send it again in ${ seconds } s.`, retryInMs: retryMs, holder, notWritten: true,
    },
  };
}

/** A write's answer as the holder made it, saying which process made it and whether it came passed on. */
export function writeForwardServed(answer, { pod, holder, hop }) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer) || 'servedBy' in answer) {
    return answer;
  }

  return { ...answer, servedBy: { pod, holder: !!holder, forwardedBy: String(hop || '') } };
}

/** A request's body as bytes, to pass on; past `max` it is read to its end and refused (`code` TOO_LARGE). */
export function writeForwardBody(req, max = WRITE_FORWARD_BODY_MAX) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= max) {
        chunks.push(chunk);
      }
    });
    req.on('end', () => (size > max ? reject(Object.assign(new Error(`a write is passed on up to ${ max } bytes`), { code: 'TOO_LARGE' })) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

/**
 * One write sent to the holder at `ip`:`port`: `{ status, headers, body }` with the body as bytes, or a
 * rejection whose `reached` says whether a connection was made (not reached: nothing was sent, so it may
 * go elsewhere; reached: the write may or may not have been made, so it goes nowhere else).
 */
export function writeForwardSend({
  request, ip, port, method, path, headers, body, connectMs = WRITE_FORWARD_CONNECT_MS, waitMs = WRITE_FORWARD_WAIT_MS,
}) {
  return new Promise((resolve, reject) => {
    let reached = false;
    const sent = request({
      host: ip, port, method, path, headers, agent: false, timeout: waitMs,
    }, (answer) => {
      const chunks = [];

      answer.on('data', (chunk) => chunks.push(chunk));
      answer.on('end', () => resolve({ status: answer.statusCode, headers: answer.headers, body: Buffer.concat(chunks) }));
      answer.on('error', (e) => reject(Object.assign(e, { reached: true })));
    });
    const connecting = setTimeout(() => !reached && sent.destroy(Object.assign(new Error(`no connection to ${ ip } within ${ connectMs } ms`), { code: 'ETIMEDOUT' })), connectMs);

    sent.on('socket', (socket) => socket.once('connect', () => {
      reached = true;
      clearTimeout(connecting);
    }));
    sent.on('timeout', () => sent.destroy(Object.assign(new Error(`no answer within ${ waitMs } ms`), { code: 'TIMEOUT' })));
    sent.on('error', (e) => {
      clearTimeout(connecting);
      reject(Object.assign(e, { reached }));
    });
    sent.end(body);
  });
}

/**
 * The counters on /system/calls: writes passed on by route and the holder's status, the ones refused
 * because no holder could be reached (by route), and the ones refused for being passed on already or
 * for an older holder that could not be told who sent them.
 */
export function writeForwardCounter(now = () => Date.now()) {
  const forwarded = {};
  const unreachable = {};
  const refused = {};
  let last = null;

  const bump = (table, route, key) => {
    table[route] = table[route] || {};
    table[route][key] = (table[route][key] || 0) + 1;
  };

  return {
    forwarded(route, status, to) {
      bump(forwarded, route, String(status));
      last = { route, status, to, at: new Date(now()).toISOString() };
    },
    unreachable(route, holder) {
      unreachable[route] = (unreachable[route] || 0) + 1;
      last = { route, status: 503, to: holder || '', at: new Date(now()).toISOString() };
    },
    refused(route, why) {
      bump(refused, route, why);
    },
    report() {
      const sum = (table) => Object.values(table).reduce((n, v) => n + (typeof v === 'number' ? v : Object.values(v).reduce((a, b) => a + b, 0)), 0);

      return {
        forwarded, unreachable, refused, totals: { forwarded: sum(forwarded), unreachable: sum(unreachable), refused: sum(refused) }, last,
      };
    },
  };
}
