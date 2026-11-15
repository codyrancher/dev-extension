// What a page's socket to dev-api is asked for, carried in its path rather than its query.
//
// A page reaches dev-api through Rancher's proxy and then the apiserver's service proxy
// (`/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/...`), and on
// that route the query string of a WebSocket upgrade does not arrive: dev-api is handed the path and
// nothing after the `?`. A plain request's query arrives; an upgrade's does not. Found live on 0.3.775,
// where every chat's push was refused "Bad proj." for a query that was whole in the browser - and it
// had been so for A5b's terminal from the start, which opened as claude at 80x24 whatever it asked for
// until its first resize, so a shell-mode terminal attached the agent instead.
//
// So the ask goes in the path, as one last segment: the query it would have been, in base64url -
// `/conversations/{id}/chat/<ask>`, `/conversations/{id}/terminal/<ask>`. dev-api reads it back into
// URLSearchParams and checks it exactly as it checked the query, and still reads a query for a caller
// that reaches it directly (a test, a port-forward) or a page from before this. From dev-api to
// agents-api, over the pod network, a query arrives and is used as it always was.
//
// Imported by the page and inlined into dev-api (gen-dev-api.mjs: every name here lands in the server's
// scope, so they all start with `socketAsk`/`SOCKET_ASK_`). It imports nothing and uses nothing a
// browser lacks.

/** Far more than any ask (a chat's is about 200 characters) and far under any proxy's URL limit. */
export const SOCKET_ASK_MAX = 2048;
const SOCKET_ASK_SEGMENT = /^[A-Za-z0-9_-]+$/;
/** A query as URLSearchParams writes one: printable ASCII, its other characters percent-encoded. */
const SOCKET_ASK_QUERY = /^[\x20-\x7e]*$/;

/**
 * A query as a path segment: base64url, unpadded. '' for an empty one, which a caller leaves out of
 * the path altogether.
 *
 * @param {string} query What URLSearchParams' toString gives.
 * @returns {string}
 */
export function socketAskSegment(query) {
  const text = String(query ?? '');

  if (!SOCKET_ASK_QUERY.test(text)) {
    throw new Error('A socket\'s ask is a query string, which is ASCII.');
  }

  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The ask a segment carries, or null for a segment that is not one: too long, not base64url, not
 * the encoding of a query, or not written the one way socketAskSegment writes it.
 *
 * @param {string} segment
 * @returns {URLSearchParams|null}
 */
export function socketAskOf(segment) {
  const text = String(segment || '');

  if (!text || text.length > SOCKET_ASK_MAX || !SOCKET_ASK_SEGMENT.test(text) || text.length % 4 === 1) {
    return null;
  }
  let query;

  try {
    query = atob(`${ text.replace(/-/g, '+').replace(/_/g, '/') }${ '='.repeat((4 - (text.length % 4)) % 4) }`);
  } catch {
    return null;
  }
  // Written back the same, or it carried bits a page never sends.
  if (!SOCKET_ASK_QUERY.test(query) || socketAskSegment(query) !== text) {
    return null;
  }

  return new URLSearchParams(query);
}

/**
 * What a socket was asked for: the path's segment when it has one, else the request's own query.
 * Null when the segment is there and is not an ask, which the caller refuses as a bad ask.
 *
 * @param {URL} url The upgrade's URL.
 * @param {string} [segment] The path's last segment, when the route took one.
 * @returns {URLSearchParams|null}
 */
export function socketAskParams(url, segment = '') {
  return segment ? socketAskOf(segment) : url.searchParams;
}
