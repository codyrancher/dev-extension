// A conversation's chat, pushed on a WebSocket: what the page, dev-api and agents-api agree on.
//
// Until step A5c of the data-model refactor (agents/docs/data-model/refactor-plan.md) an open chat was read
// by asking. Every 1.5 seconds the page asked dev-api for `/agents-api/chat` from the offset it held,
// dev-api asked agents-api, and agents-api ran the chat's read (chat-read.mjs): about forty requests
// a minute each way per open chat, nearly all of them answered with nothing new. Now the page opens
// `/conversations/{id}/chat` on dev-api, dev-api passes the socket through to agents-api's
// `/conversations/chat` as it does a terminal's, and agents-api runs the same read when something it
// reads has changed and sends it. An idle open chat is a socket and nothing else. What the page asks
// for travels in the path to dev-api (socket-ask.mjs), since an upgrade's query does not get through
// the service proxy, and as a query from dev-api to agents-api.
//
// What goes over it, as JSON text frames:
//
//   agents-api to the page
//     { kind: 'read', n, text, off, soff, sub, asked }  one read: `text` is framed with the nonce `n`
//         (chat-frames.mjs), and was asked from `off` and, for the subagent `sub`, from `soff`.
//         `asked` is the highest ask it answers, 0 for none.
//     { kind: 'same', asked }   an ask whose read found nothing new.
//     { kind: 'error', error, asked }  a read that failed; the socket goes on, and so do the reads.
//     { kind: 'beat' }          nothing has changed for a while, and the socket is still there.
//     { kind: 'refused', status, error, retryAfterSeconds }  why there is no stream, just before the
//         close: dev-api's word for a refusal of agents-api's or of its own.
//   the page to agents-api
//     { ask, sub }              read now - somebody did something and wants to see what it did -
//         following the subagent `sub` ('' for the main conversation); a different one starts from 0.
//     { ask, resync: { off, soff, sub } }  read from these: a frame did not join what the page holds.
//
// Imported by the page, inlined into dev-api (gen-dev-api.mjs: every name here lands in the server's
// scope, so they all start with `chatSocket`/`CHAT_SOCKET_`) and copied flat into the agent pod's
// /seed (gen-seed.mjs). So it imports nothing and uses nothing a browser lacks.

/** Which CLI holds the pane, which says where its transcript is: chat-read.mjs. */
export const CHAT_SOCKET_CLIS = ['claude', 'agy'];
/** Which transport drives a conversation's chat: legacy tmux scraping or a structured ProviderAdapter. */
export const CHAT_SOCKET_ADAPTERS = ['tmux', 'acp', 'stream-json'];
/** Client-to-server commands accepted over `/conversations/{id}/chat` for structured adapters. */
export const CHAT_SOCKET_COMMANDS = [
  'send_turn',
  'interrupt',
  'respond_request',
  'respond_input',
  'set_model',
  'set_mode',
  'handoff_to_tmux',
  'handoff_to_adapter',
  'set_adapter',
  'warm',
  'joins_turns',
];
/** Server-to-client canonical frames emitted by ProviderAdapter-backed conversations. */
export const CHAT_SOCKET_ADAPTER_FRAMES = ['adapter_state', 'adapter_event', 'adapter_ack'];
/** The shapes agents-api's `/chat` takes (state-api.mjs, chatArgs), so the two reads refuse alike. */
const CHAT_SOCKET_SUB = /^[A-Za-z0-9_-]{1,120}$/;
const CHAT_SOCKET_PROJ = /^[A-Za-z0-9_.-]{1,200}$/;
const CHAT_SOCKET_HOME = /^\/[A-Za-z0-9_./-]{1,200}$/;

/** agents-api restarting: the page opens it again in a second. A refusal is 4000 and the HTTP status, or 4503 for no answer. */
export const CHAT_SOCKET_CLOSE_RESTART = 1012;
export const CHAT_SOCKET_CLOSE_UNANSWERED = 4503;
/** agents-api sends a frame at least this often, and a socket the page has heard nothing on for twice that is gone. */
export const CHAT_SOCKET_BEAT_MS = 25_000;
export const CHAT_SOCKET_SILENCE_MS = 70_000;
/** How long the page waits for a socket's first read before it reads by asking instead. */
export const CHAT_SOCKET_OPEN_MS = 10_000;
/** The first wait before a stream is opened again, and the longest, doubling in between. */
export const CHAT_SOCKET_RETRY_FIRST_MS = 1_000;
export const CHAT_SOCKET_RETRY_LONGEST_MS = 60_000;
export const CHAT_SOCKET_RETRY_VISIBLE_MS = 5_000;

/**
 * What a chat's socket is asked for, checked: where each transcript has been read to, which subagent
 * is being followed, and what the read needs to find the transcript (chat-read.mjs). `params` is the
 * ask's URLSearchParams: the path's last segment on dev-api (socket-ask.mjs), the query on agents-api.
 * The id is the path's or agents-api's own parameter, checked by each.
 *
 * @param {URLSearchParams} params
 * @returns {{ off: number, soff: number, sub: string, proj: string, home: string, cli: string } | { bad: string }}
 */
export function chatSocketAsk(params) {
  const sub = params.get('sub') || '';
  const proj = params.get('proj') || '';
  const home = params.get('home') || '';
  const cli = params.get('cli') || 'claude';
  const adapter = params.get('adapter') || '';
  const [off, soff] = ['off', 'soff'].map((name) => Number(params.get(name) || 0));

  if (sub && !CHAT_SOCKET_SUB.test(sub)) {
    return { bad: 'Bad sub.' };
  }
  if (!CHAT_SOCKET_PROJ.test(proj)) {
    return { bad: 'Bad proj.' };
  }
  // `..` separately from the pattern: a path of only safe characters can still walk upwards.
  if (!CHAT_SOCKET_HOME.test(home) || home.includes('..')) {
    return { bad: 'Bad home.' };
  }
  if (!CHAT_SOCKET_CLIS.includes(cli)) {
    return { bad: 'Bad cli.' };
  }
  if (adapter && !CHAT_SOCKET_ADAPTERS.includes(adapter)) {
    return { bad: 'Bad adapter.' };
  }
  if (![off, soff].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    return { bad: 'Bad off.' };
  }

  return adapter
    ? {
      off, soff, sub, proj, home, cli, adapter,
    }
    : {
      off, soff, sub, proj, home, cli,
    };
}

/** The query a checked ask travels as: the page's to dev-api, and dev-api's to agents-api. */
export function chatSocketQuery(ask) {
  const q = {
    off: String(ask.off), soff: String(ask.soff), sub: ask.sub, proj: ask.proj, home: ask.home, cli: ask.cli,
  };

  if (ask.adapter) {
    q.adapter = ask.adapter;
  }

  return new URLSearchParams(q).toString();
}

/**
 * One of the page's messages, checked: `{ ask, sub }` with `sub` null when it named none, `{ ask,
 * resync }`, or a structured adapter command `{ cmd, ... }`; null for anything else, which
 * agents-api ignores.
 *
 * @param {string} text
 */
export function chatSocketMessage(text) {
  let said;

  try {
    said = JSON.parse(text);
  } catch {
    return null;
  }
  if (!said || typeof said !== 'object') {
    return null;
  }
  if (typeof said.cmd === 'string') {
    const cmd = said.cmd;

    if (!CHAT_SOCKET_COMMANDS.includes(cmd)) {
      return null;
    }
    const rawId = said.cmdId !== undefined ? said.cmdId : said.id;
    const cmdId = typeof rawId === 'string' && rawId.length <= 120 ? rawId : '';
    const base = cmdId ? { cmd, cmdId } : { cmd };

    // `messageId`: the page's own name for the message, the same when it sends it again, so it is taken once.
    if (cmd === 'send_turn') {
      if (typeof said.text !== 'string' || !said.text.trim()) {
        return null;
      }
      if (said.attachments !== undefined && !Array.isArray(said.attachments)) {
        return null;
      }

      const { messageId } = said;
      const named = typeof messageId === 'string' && messageId && messageId.length <= 120 ? { messageId } : {};

      return { ...base, ...named, text: said.text, attachments: said.attachments || [] };
    }
    // `joins_turns`: this page can be sent only the turns that changed, and joins them to those it has.
    if (cmd === 'interrupt' || cmd === 'handoff_to_tmux' || cmd === 'joins_turns') {
      return base;
    }
    // Start a resting chat's agent with no turn (chats P1, CC-4): nothing but its id.
    if (cmd === 'warm') {
      return Object.keys(said).every((key) => ['cmd', 'cmdId', 'id'].includes(key)) ? base : null;
    }
    if (cmd === 'respond_request') {
      if (typeof said.requestId !== 'string' || !said.requestId || said.requestId.length > 200 || said.decision === undefined) {
        return null;
      }

      return { ...base, requestId: said.requestId, decision: said.decision };
    }
    if (cmd === 'respond_input') {
      if (typeof said.requestId !== 'string' || !said.requestId || said.requestId.length > 200 || said.answers === undefined) {
        return null;
      }

      return { ...base, requestId: said.requestId, answers: said.answers };
    }
    if (cmd === 'set_model') {
      if (typeof said.model !== 'string' || said.model.length > 120) {
        return null;
      }
      if (said.effort !== undefined && (typeof said.effort !== 'string' || said.effort.length > 32)) {
        return null;
      }

      return said.effort !== undefined ? { ...base, model: said.model, effort: said.effort } : { ...base, model: said.model };
    }
    if (cmd === 'set_mode') {
      if (typeof said.mode !== 'string' || said.mode.length > 64) {
        return null;
      }

      return { ...base, mode: said.mode };
    }
    if (cmd === 'handoff_to_adapter') {
      if (said.adapter !== undefined && (!CHAT_SOCKET_ADAPTERS.includes(said.adapter) || said.adapter === 'tmux')) {
        return null;
      }

      return said.adapter ? { ...base, adapter: said.adapter } : base;
    }
    if (cmd === 'set_adapter') {
      if (!CHAT_SOCKET_ADAPTERS.includes(said.adapter)) {
        return null;
      }

      return { ...base, adapter: said.adapter };
    }

    return null;
  }
  const ask = Number(said?.ask);
  const isSub = (sub) => typeof sub === 'string' && (sub === '' || CHAT_SOCKET_SUB.test(sub));
  const isOffset = (n) => Number.isSafeInteger(n) && n >= 0;

  if (!Number.isSafeInteger(ask) || ask < 1) {
    return null;
  }
  if (said.resync !== undefined) {
    const { off, soff, sub = '' } = said.resync || {};

    return isOffset(off) && isOffset(soff) && isSub(sub) ? { ask, resync: { off, soff, sub } } : null;
  }
  if (said.sub !== undefined && !isSub(said.sub)) {
    return null;
  }

  return { ask, sub: said.sub === undefined ? null : said.sub };
}

/** Build a canonical `adapter_state` server-to-client frame. */
export function chatSocketAdapterState(id, state) {
  return { kind: 'adapter_state', id, state };
}

/** Build a canonical `adapter_event` server-to-client frame. */
export function chatSocketAdapterEvent(id, event) {
  return { kind: 'adapter_event', id, event };
}

/** Build a canonical `adapter_ack` server-to-client frame. */
export function chatSocketAdapterAck(cmd, ok, extra = {}) {
  return {
    kind: 'adapter_ack', cmd, ok: Boolean(ok), ...extra,
  };
}

/** True when a decoded server frame belongs to the canonical ProviderAdapter stream. */
export function chatSocketIsAdapterFrame(frame) {
  return Boolean(frame && CHAT_SOCKET_ADAPTER_FRAMES.includes(frame.kind));
}

/** A close frame's reason is at most 123 bytes of UTF-8; a longer one is cut at a character. */
export function chatSocketReason(text) {
  let reason = String(text || '');
  const encoder = new TextEncoder();

  while (encoder.encode(reason).length > 123) {
    reason = reason.slice(0, -1);
  }

  return reason;
}

/**
 * What a refusal says to the page: the close code, its reason, and the frame that goes before it.
 *
 * `answer` is how agents-api answered the upgrade - `status` its HTTP status (0 when nothing answered),
 * `error` what it said or why nothing did, `lacking` when it is up and does not serve the route - or
 * dev-api's own refusal of an ask it could not pass on. The ones waiting mends carry
 * `retryAfterSeconds`; the rest are waited out for longer (chatSocketRetry). Either way the page reads
 * the chat by asking meanwhile, so a refusal costs the chat its push and nothing it shows.
 *
 * @param {{ status?: number, error?: string, lacking?: boolean }} answer
 * @returns {{ code: number, reason: string, frame: object }}
 */
export function chatSocketRefusal({ status = 0, error = '', lacking = false } = {}) {
  const http = Number(status) || 0;
  let message = String(error || '').trim();
  let retry = 0;

  if (!http) {
    message = `agents-api did not answer${ message ? ` (${ message })` : '' }`;
    retry = 2;
  } else if (http === 404 && lacking) {
    message = 'agents-api does not push chats yet (it is being replaced with this release\'s)';
    retry = 5;
  } else if (http === 401) {
    message = 'agents-api did not take dev-api\'s token';
    retry = 2;
  } else if ([502, 503, 504].includes(http)) {
    message = message || `agents-api answered ${ http }`;
    retry = 2;
  } else {
    message = message || `agents-api refused the chat's stream (${ http })`;
  }

  return {
    code:   http ? 4000 + Math.min(Math.max(http, 0), 999) : CHAT_SOCKET_CLOSE_UNANSWERED,
    reason: chatSocketReason(message),
    frame:  {
      kind: 'refused', status: http || 503, error: message, retryAfterSeconds: retry,
    },
  };
}

/**
 * How long the page reads by asking before it opens the stream again, or -1 for not again.
 *
 * `attempt` is how many times in a row it has failed (from 1), doubling from the first wait to the
 * longest and spread over the upper half of it, so the pages a rollout drops do not all come back
 * at once. `refused` is the refusal frame heard before the close, if there was one: one that says to
 * wait is not asked again sooner than it says; one that does not - too many chats in the pod, a pod
 * that cannot push - waits the longest; and a bad ask is this page's own, which asking again cannot
 * mend. `visible`: the page is in view (document.visibilityState), so the doubling stops at 5 s; a refusal
 * that names no wait still waits the longest, and one that names a wait is not asked sooner.
 *
 * @returns {number} milliseconds, or -1
 */
export function chatSocketRetry({
  attempt = 1, refused = null, random = Math.random(), visible = false,
} = {}) {
  if (Number(refused?.status) === 400) {
    return -1;
  }
  const after = (Number(refused?.retryAfterSeconds) || 0) * 1000;
  const longest = visible ? CHAT_SOCKET_RETRY_VISIBLE_MS : CHAT_SOCKET_RETRY_LONGEST_MS;
  const ceiling = refused && !after
    ? CHAT_SOCKET_RETRY_LONGEST_MS
    : Math.min(longest, CHAT_SOCKET_RETRY_FIRST_MS * 2 ** Math.max(0, attempt - 1));

  return Math.max(after, Math.round(ceiling * (0.5 + random / 2)));
}
