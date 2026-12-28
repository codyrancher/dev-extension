// The page's streams, through ui-aggregator-api with the caller (step C5).
//
//   GET /apis/<group>/<version>/namespaces/dev-system/streams/<kind>/proxy<dev-api's route>
//   is dev-api's  GET <dev-api's route>,  passed through
//
// The partition says streams (the hub's pushes, the chat, the terminals) are a WebSocket pass-through.
// Until C5 the page opened each on dev-api through the apiserver's service proxy, which carries no
// person; now each goes to this process through the apiserver, which authenticates the person, and on
// to dev-api's own pass-through with this process's token and the caller (dev-api.mjs, `open`), which
// dev-api's gate checks on the upgrade as on every other request.
//
// The shape: a `proxy` subresource of `streams`, named for the kind of stream, with dev-api's own route
// after it, the ask still in its path (socket-ask.mjs: an upgrade's query is lost on the service proxy's
// road, and the page keeps one form for both roads). Chosen for three reasons, as `devapis` was (C4a):
//   - the apiserver authorizes the person before it forwards anything, for `get` (an upgrade is a GET)
//     on `streams/proxy` named for the kind, so a role can grant reading chats and the hub and not
//     typing into terminals, which `services/proxy` never could;
//   - the apiserver treats a `proxy` subresource as long-running (kube-apiserver's
//     BasicLongRunningRequestCheck: the verbs watch and proxy, the subresources attach, exec, proxy, log
//     and portforward, read in 1.36's source), so neither its 60 s request timeout nor its in-flight and
//     fairness limits apply to a stream open for hours; a subresource named `chat` or `terminal` would be
//     cut off at 60 s;
//   - the route after `proxy` is dev-api's, unchanged, so the page swaps only the base of the URL and
//     this process checks the route against one pattern per kind rather than mapping anything.
//
// The kinds, and nothing else (a route not here is a 404, before dev-api is asked):
//   - `hub`: dev-api's `/events`, the socket every page holds (WebSocket);
//   - `chat`: `/conversations/<id>/chat/<ask>`, an open chat's push (WebSocket);
//   - `terminal`: `/conversations/<id>/terminal/<ask>`, a conversation's terminal (WebSocket);
//   - `agents`: `/agents-api/stream?watch=...`, the agent pod's pushed reads (an event stream: a plain GET,
//     whose query arrives, so its ask stays where dev-api reads it);
//   - `machine-terminal`: `/me/machine-workspaces/<name>/terminals/<tab>/terminal/<ask>`, a machine workspace's
//     terminal tab (WebSocket; designs/machines/p1-plan.md, step B2), whose being the caller's is dev-api's to say.
//
// Bytes, not frames: once dev-api has answered the upgrade, its answer goes back as it came and the two
// connections are piped to each other, never decoded or re-encoded here. Nagle is off on both, and either
// side closing ends the other. A plain GET of a WebSocket's path is answered 426 without asking dev-api:
// it is how the page learns, after a socket that did not open, that this road is here (the browser shows
// a page nothing of a refused handshake), as against a 404 or a 503 that says it is absent.
//
// Since P1.3 the event stream's pass-through also carries every read the page makes through
// `devapis/<area>/proxy` (dev-api-writes.mjs): the same GET, opened the same way, and passed on as it
// arrives, so a hub's event stream, a picture, a video's ranges and a share's tarball each come as dev-api
// sent them, and nothing waits for a whole answer. The apiserver does not cut it off either: `proxy` is a
// long-running subresource, as above.

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_NAMESPACE, UI_AGG_STREAMS, UI_AGG_PROXY, UI_AGG_ANSWERED_BY, UI_AGG_ANSWERED_HEADER,
} from './names.mjs';
import { uiAggStatus } from './documents.mjs';

/** A conversation's id as dev-api's routes take it, and an ask in the path as dev-api reads one. */
const UI_AGG_STREAM_ID = '(?:agent(?:_[a-z0-9-]+)?-\\d+|[phm]-[a-z0-9-]+(?:_[a-z0-9-]+)?-\\d+)';
const UI_AGG_STREAM_ASK = '(?:/[A-Za-z0-9_-]{1,2048})?';

/** Each kind of stream: the one dev-api route it opens, and whether that is a WebSocket. */
export const UI_AGG_STREAM_ROUTES = {
  hub:      { socket: true, route: /^\/events$/ },
  chat:     { socket: true, route: new RegExp(`^/conversations/${ UI_AGG_STREAM_ID }/chat${ UI_AGG_STREAM_ASK }$`) },
  terminal: { socket: true, route: new RegExp(`^/conversations/${ UI_AGG_STREAM_ID }/terminal${ UI_AGG_STREAM_ASK }$`) },
  agents:   { socket: false, route: /^\/agents-api\/stream$/ },
  'machine-terminal': { socket: true, route: new RegExp(`^/me/machine-workspaces/[a-z0-9][a-z0-9-]{0,62}/terminals/[a-z0-9]{1,16}/terminal${ UI_AGG_STREAM_ASK }$`) },
};

const UI_AGG_STREAM_PATH = new RegExp(`^/apis/${ UI_AGG_GROUP.replace(/\./g, '\\.') }/${ UI_AGG_VERSION }/namespaces/([^/]+)/${ UI_AGG_STREAMS }/([a-z0-9][a-z0-9-]*)/${ UI_AGG_PROXY }(/.*)?$`);

/** The namespace, kind and dev-api route (without its query) a request addresses, when it is a stream's; else null. */
export function uiAggStreamTarget(pathname) {
  const match = UI_AGG_STREAM_PATH.exec(String(pathname || ''));

  return match ? { namespace: match[1], kind: match[2], path: match[3] || '/' } : null;
}

/** The route as the log and the counts say it: without the ask, which names paths in the pod. */
export function uiAggStreamShown(target) {
  return target.path.split('/').slice(0, 4).join('/');
}

/** A refusal made here, as `{ status, body }`. */
function uiAggStreamRefused(status, reason, message) {
  return { status, body: uiAggStatus(status, reason, message) };
}

/**
 * Whether a request for a stream goes on to dev-api: null when it does, else the `{ status, body }` to
 * answer with. `upgrade` is the request's Upgrade header ('' for a plain GET). None of these is a 503
 * but for having no client for dev-api, and none a 404 but for what is not here, since the page reads
 * those two as an absent aggregator.
 */
export function uiAggStreamRefusal({
  target, method, upgrade = '', devApi = true,
}) {
  const kind = Object.hasOwn(UI_AGG_STREAM_ROUTES, target.kind) ? UI_AGG_STREAM_ROUTES[target.kind] : null;
  const what = `a ${ target.kind } stream`;

  if (target.namespace !== UI_AGG_NAMESPACE) {
    return uiAggStreamRefused(404, 'NotFound', `${ UI_AGG_STREAMS } are in ${ UI_AGG_NAMESPACE }, beside dev-api`);
  }
  if (!kind || !kind.route.test(target.path)) {
    return uiAggStreamRefused(404, 'NotFound', `${ uiAggStreamShown(target) } is not ${ what } ui-aggregator-api opens`);
  }
  if (method !== 'GET') {
    return uiAggStreamRefused(405, 'MethodNotAllowed', `${ what } is opened with a GET`);
  }
  if (kind.socket && String(upgrade).toLowerCase() !== 'websocket') {
    return upgrade ? uiAggStreamRefused(400, 'BadRequest', `${ what } is a WebSocket`) : uiAggStreamRefused(426, 'UpgradeRequired', `${ what } is a WebSocket: open it with an upgrade`);
  }
  if (!kind.socket && upgrade) {
    return uiAggStreamRefused(400, 'BadRequest', `${ what } is an event stream, read with a plain GET`);
  }

  return devApi ? null : uiAggStreamRefused(503, 'ServiceUnavailable', 'this process has no client for dev-api');
}

/** Whether dev-api's 101 upgrade headers mark this stream read-only (F26.3: viewer / non-owner). */
export function uiAggStreamReadOnly(headers) {
  const v = headers?.['x-dev-stream-readonly'] ?? headers?.['x-stream-readonly'] ?? headers?.['x-readonly'];

  return v === '1' || v === 'true' || v === true;
}

/**
 * Forward only WebSocket control frames (Close 0x8, Ping 0x9, Pong 0xA) from a read-only client to
 * upstream, dropping all data frames (text/binary/continuation) so a viewer or non-owner can never
 * inject input into another person's terminal or chat stream (F26.3).
 */
export function uiAggPipeReadOnly(socket, up, head) {
  let buf = Buffer.alloc(0);
  const feed = (chunk) => {
    if (!chunk?.length) {
      return;
    }
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    while (buf.length >= 2) {
      const op = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;

      if (len === 126) {
        if (buf.length < 4) {
          return;
        }
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) {
          return;
        }
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      if (len > 16 * 1024 * 1024) {
        socket.destroy();

        return;
      }
      const total = off + (masked ? 4 : 0) + len;

      if (buf.length < total) {
        return;
      }
      const frame = buf.subarray(0, total);

      buf = buf.subarray(total);
      if (op === 0x8 || op === 0x9 || op === 0xa) {
        up.write(frame);
      }
    }
  };

  if (head?.length) {
    feed(head);
  }
  socket.on('data', feed);
}

/** An answer written on a connection handed over for an upgrade, which then closes. */
export function uiAggSocketAnswer(socket, status, body, headers = {}) {
  const text = JSON.stringify(body);
  // dev-api's own, passed back with its refusal (W4): no line break can be in a header received.
  const said = Object.entries(headers || {}).map(([name, value]) => `${ name }: ${ String(value).replace(/[\r\n]/g, '') }\r\n`).join('');

  socket.end(`HTTP/1.1 ${ status } ${ body?.reason || 'Refused' }\r\n${ said }content-type: application/json\r\ncontent-length: ${ Buffer.byteLength(text) }\r\nconnection: close\r\n\r\n${ text }`);
}

/**
 * Open one WebSocket stream and pipe it: the apiserver's upgraded connection (`socket`, and `head`, what
 * came after the request) to dev-api's. dev-api is sent the upgrade's own headers and nothing else of
 * the request; dev-api.mjs adds the token and the caller. Resolves the status answered (101 for a pipe),
 * after `onOpen(close)` for a pipe, whose `close` resolves when either side has gone. Never rejects.
 */
export async function uiAggStreamUpgrade({
  req, socket, head, target, identity, devApi, onOpen = () => {},
}) {
  socket.setNoDelay(true);
  socket.on('error', () => {});
  const refusal = uiAggStreamRefusal({
    target, method: req.method, upgrade: req.headers.upgrade || '', devApi,
  });
  const answer = (status, body, headers = {}) => {
    uiAggSocketAnswer(socket, status, body, headers);

    return status;
  };

  if (refusal) {
    return answer(refusal.status, refusal.body);
  }
  const pass = ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol'].filter((name) => req.headers[name]);
  const opened = await devApi.open(identity, {
    path:    target.path,
    headers: { connection: 'Upgrade', upgrade: 'websocket', ...Object.fromEntries(pass.map((name) => [name, req.headers[name]])) },
  });

  // The caller went while dev-api was being asked: nothing to pipe to.
  if (socket.destroyed) {
    opened.socket?.destroy();
    opened.response?.destroy();

    return 499;
  }
  if (opened.status !== 101) {
    opened.response?.destroy();

    return opened.body ? answer(opened.status, opened.body, opened.headers) : answer(502, uiAggStatus(502, 'InternalError', `dev-api did not upgrade (${ opened.status })`));
  }
  const up = opened.socket;
  const { response } = opened;
  const lines = [];

  for (let i = 0; i < response.rawHeaders.length; i += 2) {
    lines.push(`${ response.rawHeaders[i] }: ${ response.rawHeaders[i + 1] }`);
  }
  up.setNoDelay(true);
  up.on('error', () => {});
  // dev-api's answer as it came (its accept key is for the key the page sent), then the bytes either way.
  socket.write(`HTTP/1.1 101 ${ response.statusMessage || 'Switching Protocols' }\r\n${ lines.join('\r\n') }\r\n\r\n`);
  if (opened.head?.length) {
    socket.write(opened.head);
  }
  if (uiAggStreamReadOnly(response.headers)) {
    uiAggPipeReadOnly(socket, up, head);
  } else {
    if (head?.length) {
      up.write(head);
    }
    socket.pipe(up);
  }
  up.pipe(socket);
  onOpen(new Promise((resolve) => {
    const over = (other) => () => {
      other.end();
      setTimeout(() => other.destroy(), 2_000).unref?.();
      resolve();
    };

    socket.once('close', over(up));
    up.once('close', over(socket));
  }));

  return 101;
}

/**
 * The request headers a GET passes on to dev-api, and the answer's headers it passes back: a reader's,
 * and the two that keep a person's picture from running as a page on the dashboard's own origin.
 */
const UI_AGG_GET_ASKS = ['accept', 'range', 'if-none-match'];
const UI_AGG_GET_SAYS = [
  'content-type', 'content-length', 'content-range', 'etag', 'accept-ranges', 'cache-control', 'content-security-policy', 'x-content-type-options', 'x-state-api',
];

/** The headers of `from` named in `names`, those it has. */
const uiAggStreamPick = (from, names) => Object.fromEntries(names.filter((name) => from[name]).map((name) => [name, from[name]]));

/**
 * Open one GET on dev-api and pass it on as it arrives: an event stream (C5), and since P1.3 any of
 * dev-api's reads. dev-api is asked with the request's `accept`, `range` and `if-none-match`, and its
 * status and the headers a reader needs (a range's, an etag) come back; nothing is added that dev-api
 * did not say, since a 304's headers update what the browser has kept. A failure dev-api answered says
 * so in UI_AGG_ANSWERED_HEADER. `refusal` is the answer instead of asking dev-api (a stream's own checks
 * by default), `search` the query as it came. Resolves the status answered. Never rejects.
 */
export async function uiAggStreamGet({
  req, res, target, search = '', identity, devApi, refusal = uiAggStreamRefusal({
    target, method: req.method, upgrade: req.headers.upgrade || '', devApi,
  }),
}) {
  const reply = (status, body, headers = {}) => {
    res.writeHead(status, { ...headers, 'content-type': 'application/json', ...(body?.[UI_AGG_ANSWERED_BY] === 'dev-api' ? { [UI_AGG_ANSWERED_HEADER]: 'dev-api' } : {}) });
    res.end(JSON.stringify(body));

    return status;
  };

  if (refusal) {
    return reply(refusal.status, refusal.body);
  }
  const opened = await devApi.open(identity, { path: `${ target.path }${ search }`, headers: uiAggStreamPick(req.headers, UI_AGG_GET_ASKS) });

  if (!opened.response || opened.status === 101) {
    opened.socket?.destroy();

    return reply(opened.body ? opened.status : 502, opened.body || uiAggStatus(502, 'InternalError', 'dev-api upgraded a GET'), opened.headers);
  }
  const up = opened.response;

  // The caller went while dev-api was being asked, and its close has been and gone: nothing would end the stream.
  if (res.destroyed) {
    up.destroy();

    return 499;
  }
  // Unbuffered all the way to the browser: nginx in front of Rancher holds a response back unless told not to.
  res.writeHead(opened.status, { ...uiAggStreamPick(up.headers, UI_AGG_GET_SAYS), 'x-accel-buffering': 'no' });
  res.flushHeaders();
  res.socket?.setNoDelay(true);
  up.on('error', () => res.destroy());
  // The response's close is the caller going (a request's own close is only its body ending).
  res.on('close', () => up.destroy());
  up.pipe(res);

  return opened.status;
}
