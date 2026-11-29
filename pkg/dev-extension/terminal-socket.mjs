// A conversation's terminal on a WebSocket: what the page, dev-api and agents-api agree on.
//
// Until step A5b of the data-model refactor (agents/docs/data-model/refactor-plan.md) a page's terminal on
// one of the agent pod's conversations was the apiserver's exec subresource, opened from the
// browser into the pod. Now the page opens `/conversations/{id}/terminal` on dev-api, dev-api passes
// the socket through to agents-api's `/conversations/terminal`, and agents-api attaches the
// conversation's pane under a PTY of its own (seed/agent/pty-relay.py). What goes over the socket is
// what the exec subresource sent, so the page's terminal changed only in where it connects: the
// channel protocols below, and how the command ended as a Kubernetes Status on channel 3.
//
// What is new is the refusal. An exec the apiserver would not open never opened; this socket opens
// and says why not - agents-api not answering yet, too many terminals - as a Status and a close
// code, and the Status says whether waiting will mend it (`retryAfterSeconds`). The page retries
// those by itself, for `TERMINAL_RETRY_MS`, and shows the rest.
//
// Imported by the page, inlined into dev-api (gen-dev-api.mjs: every name here lands in the server's
// scope, so they all start with `terminal`/`TERMINAL_`) and copied flat into the agent pod's /seed
// (gen-seed.mjs). So it imports nothing and uses nothing a browser lacks.

/** The page's: a text frame of the channel's digit and base64. */
export const TERMINAL_BASE64 = 'base64.channel.k8s.io';
/** The same channels as binary frames, for a client that would rather: a byte of channel, then the bytes. */
export const TERMINAL_V4 = 'v4.channel.k8s.io';
export const TERMINAL_PROTOCOLS = [TERMINAL_BASE64, TERMINAL_V4];

/** How a pane is attached: the agent (claude, or agy), or a plain shell. seed/shell.sh's fourth argument. */
export const TERMINAL_MODES = ['claude', 'agy', 'shell'];
export const TERMINAL_SIZE_MAX = 1000;

/**
 * How long a page goes on asking for a terminal that is not there yet, from the first refusal: the
 * two minutes dev-api's background callers wait out a rollout for (AGENTS_API_PATIENCE_MS), which is
 * the kubelet's sync of a new seed and the replacement that picks it up.
 */
export const TERMINAL_RETRY_MS = 120_000;
/** The longest wait between two of those asks. */
export const TERMINAL_RETRY_STEP_MS = 5_000;

/**
 * Close codes, beyond 1000 (the command ended, and the Status before it says how), 1001 (going
 * away) and 1012 (agents-api restarting). A refusal is 4000 and the HTTP status agents-api refused
 * with, or 4503 when nothing answered.
 */
export const TERMINAL_CLOSE_ENDED = 1000;
export const TERMINAL_CLOSE_RESTART = 1012;
export const TERMINAL_CLOSE_UNANSWERED = 4503;

/** What the page says while it asks again for a socket that never opened, or dropped with nothing said. */
export const TERMINAL_NOT_YET = 'The terminal is not connected (dev-api may be being replaced); trying again.';

/**
 * The protocols a client offered that this speaks, in the client's order: the first is the one to
 * answer with. `header` is `Sec-WebSocket-Protocol` as it arrived, or a list.
 *
 * @param {string|string[]|undefined} header
 * @returns {string[]}
 */
export function terminalProtocols(header) {
  const offered = (Array.isArray(header) ? header : String(header || '').split(','))
    .map((p) => String(p).trim())
    .filter(Boolean);

  return offered.filter((p) => TERMINAL_PROTOCOLS.includes(p));
}

/**
 * What a terminal is asked for, checked: how the pane is attached and the size to start it at.
 * `params` is the ask's URLSearchParams: on dev-api the path's last segment (socket-ask.mjs), since an
 * upgrade's query does not get through the service proxy, and on agents-api the query dev-api sends.
 * A size that is not given is 80x24; the page sends the one it measured, so the pane is drawn right
 * from the first frame rather than after a resize.
 *
 * @param {URLSearchParams} params
 * @returns {{ mode: string, cols: number, rows: number } | { bad: string }}
 */
export function terminalAsk(params) {
  const mode = params.get('mode') || 'claude';

  if (!TERMINAL_MODES.includes(mode)) {
    return { bad: `mode is one of ${ TERMINAL_MODES.join(', ') }.` };
  }
  const size = [['cols', 80], ['rows', 24]].map(([name, otherwise]) => {
    const raw = params.get(name);

    return raw === null || raw === '' ? otherwise : Number(raw);
  });

  if (size.some((n) => !Number.isInteger(n) || n < 1 || n > TERMINAL_SIZE_MAX)) {
    return { bad: `cols and rows are whole numbers from 1 to ${ TERMINAL_SIZE_MAX }.` };
  }

  return { mode, cols: size[0], rows: size[1] };
}

/**
 * A Kubernetes Status, as the exec subresource sends one on channel 3: `Success`, or a `Failure`
 * with a message. An exit code goes where the exec subresource put it (`details.causes`, reason
 * `ExitCode`), which pod.ts reads; `retryAfterSeconds` is what tells the page to ask again.
 *
 * @returns {object}
 */
export function terminalStatus({
  ok = false, message = '', reason = '', code = 0, exitCode = null, retryAfterSeconds = 0,
} = {}) {
  if (ok) {
    return { metadata: {}, status: 'Success' };
  }
  const details = {
    ...(retryAfterSeconds > 0 ? { retryAfterSeconds: Math.ceil(retryAfterSeconds) } : {}),
    ...(exitCode !== null ? { causes: [{ reason: 'ExitCode', message: String(exitCode) }] } : {}),
  };

  return {
    metadata: {},
    status:   'Failure',
    message,
    reason:   reason || (exitCode !== null ? 'NonZeroExitCode' : 'InternalError'),
    ...(code ? { code } : {}),
    ...(Object.keys(details).length ? { details } : {}),
  };
}

/** A close frame's reason is at most 123 bytes of UTF-8; a longer one is cut at a character. */
export function terminalReason(text) {
  let reason = String(text || '');
  const encoder = new TextEncoder();

  while (encoder.encode(reason).length > 123) {
    reason = reason.slice(0, -1);
  }

  return reason;
}

/**
 * What a refusal says to the page: the close code, its reason, and the Status that goes before it.
 *
 * `answer` is how agents-api answered the upgrade: `status` its HTTP status (0 when nothing answered),
 * `error` what it said or why nothing did, and `lacking` when it is up and does not serve the route
 * (a 404 from the version dev-api reads: started before the seed had it). The ones waiting mends -
 * nothing answering, a route not there yet, a token being learned, a gateway's error - carry
 * `retryAfterSeconds`; the rest - too many terminals, a bad ask, a pod that cannot make a PTY - are
 * said and left for a person.
 *
 * @param {{ status?: number, error?: string, lacking?: boolean }} answer
 * @returns {{ code: number, reason: string, status: object }}
 */
export function terminalRefusal({ status = 0, error = '', lacking = false } = {}) {
  const http = Number(status) || 0;
  let message = String(error || '').trim();
  let retry = 0;

  if (!http) {
    message = `The agent pod's terminal service did not answer${ message ? ` (${ message })` : '' }; trying again.`;
    retry = 2;
  } else if (http === 404 && lacking) {
    message = 'The agent pod\'s service does not serve terminals yet (it is being replaced with this release\'s); trying again.';
    retry = 5;
  } else if (http === 401) {
    message = 'The agent pod\'s terminal service did not take dev-api\'s token; trying again.';
    retry = 2;
  } else if ([502, 503, 504].includes(http)) {
    message = `${ (message || `The agent pod's terminal service answered ${ http }`).replace(/\.$/, '') }; trying again.`;
    retry = 2;
  } else {
    message = message || `The agent pod's terminal service refused this terminal (${ http }).`;
  }
  const code = http ? 4000 + Math.min(Math.max(http, 0), 999) : TERMINAL_CLOSE_UNANSWERED;

  return {
    code,
    reason: terminalReason(message),
    status: terminalStatus({
      message, code: http || 503, reason: retry ? 'ServiceUnavailable' : 'Refused', retryAfterSeconds: retry,
    }),
  };
}

/**
 * Whether a terminal that closed should be opened again by itself, and when.
 *
 * `status` is the last Status heard on it, null for none. One that says to wait (`retryAfterSeconds`)
 * is asked again; one that says anything else is final - the command ended, or a refusal waiting will
 * not mend - and left for a person to reconnect, as an exec's end always was. No Status at all is a
 * socket that never opened (a dev-api from before this route, or none answering) or one dropped on
 * the way (a dev-api replaced, the network), and that is asked again too: tmux kept the pane, so
 * opening it again only redraws it. `since` is when this spell of asking began (0 for not yet), and
 * past TERMINAL_RETRY_MS of it the asking stops and says so.
 *
 * @returns {{ retry: boolean, delayMs: number, said: string }}
 */
export function terminalRetry({
  status = null, since = 0, now = Date.now(), attempt = 0,
} = {}) {
  const after = Number(status?.details?.retryAfterSeconds) || 0;

  if (status && !after) {
    return { retry: false, delayMs: 0, said: '' };
  }
  const said = status?.message || TERMINAL_NOT_YET;

  if (since && now - since >= TERMINAL_RETRY_MS) {
    return { retry: false, delayMs: 0, said: `${ said.replace(/; trying again\.$/, '.') } Gave up after ${ TERMINAL_RETRY_MS / 60_000 } minutes: reconnect to try again.` };
  }

  return { retry: true, delayMs: Math.max(after * 1000, Math.min(1000 * (2 ** Math.max(0, attempt)), TERMINAL_RETRY_STEP_MS)), said };
}
