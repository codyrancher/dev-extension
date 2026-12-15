// Proof-checked CDP relay to each person's own GitHub browser pod (multi-user phase 4, P4.2;
// designs/multi-user/phase4-plan.md, 2.1; F21.1, F31.5, S11).
//
// Workspaces no longer talk to `dev-system/github-browser` directly: `GITHUB_BROWSER_CDP` points at
// `http://dev-api.dev-system.svc.cluster.local:8080/browser/cdp`. Every HTTP `/json/*` call and every
// WebSocket `/devtools/*` upgrade carries `x-dev-proof` (or comes from a proven person or agent pod),
// resolves the actor's own browser Service (`dev-u-<id>/browser` or adopted `dev-system/github-browser`),
// and proxies with `Host: 127.0.0.1:9222` to satisfy Chromium's DNS-rebinding check. An unproven
// workspace pod (bare `kubectl exec`) is always refused with 403.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `browserRelay` or
// `BROWSER_RELAY_`. `httpModule`, `netModule`, and `lookup` are handed in so the bundle declares them once.
import { personBrowserPlace, PERSON_BROWSER_PORTS } from './person-browser.mjs';

/** Route prefix on dev-api for the CDP relay. */
export const BROWSER_RELAY_PREFIX = '/browser/cdp';
/** Upstream Host header Chromium's CDP accepts. */
export const BROWSER_RELAY_HOST = `127.0.0.1:${ PERSON_BROWSER_PORTS.cdp }`;
/** Allowed HTTP methods on CDP endpoints. */
export const BROWSER_RELAY_METHODS = ['GET', 'PUT', 'POST', 'DELETE'];
/** Allowed upstream CDP paths (after stripping `/browser/cdp`). */
const BROWSER_RELAY_PATH_RE = /^\/(?:json(?:\/[A-Za-z0-9._~:/@-]*)?|devtools\/[A-Za-z0-9._~:/@-]+)$/;
/** Upgrade headers forwarded to Chromium's WebSocket server. */
const BROWSER_RELAY_WS_HEADERS = [
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
];

/** The relay URL handed to workspace pods in `GITHUB_BROWSER_CDP`. */
export function browserRelayUrl(devApiBase) {
  return `${ String(devApiBase || '').replace(/\/+$/, '') }${ BROWSER_RELAY_PREFIX }`;
}

/**
 * Whether `caller` (from `routeGuard.caller`) is proven to reach the CDP relay (F31.5).
 * A person, an agent pod, or a workspace pod carrying a verified `x-dev-proof` passes;
 * an unproven workspace pod (even in compat/report mode) or anonymous caller is refused with 403.
 */
export function browserRelayCheckCaller(caller) {
  if (!caller || typeof caller !== 'object') {
    return { ok: false, status: 403, error: 'A proven caller is required to reach the browser CDP relay.' };
  }
  if (caller.class === 'person' || caller.class === 'agent') {
    return { ok: true };
  }
  if (caller.class === 'workspace' && caller.proof?.person) {
    return { ok: true };
  }

  return { ok: false, status: 403, error: 'Workspace pods must present a valid command proof (x-dev-proof) to reach the browser CDP relay.' };
}

/**
 * Resolve the actor identity for CDP routing (F21.1): for a workspace command carrying `x-dev-proof`,
 * always route to the proof's actor (`caller.proof.person`) rather than the workspace owner so a
 * collaborator's browser commands hit the collaborator's own browser pod.
 */
export function browserRelayActorOf(caller) {
  if (!caller || typeof caller !== 'object') {
    return '';
  }
  if (caller.class === 'workspace') {
    return String(caller.proof?.person || '').trim();
  }

  return String(caller.owner || caller.username || (Array.isArray(caller.names) ? caller.names[0] : '') || '').trim();
}

/** Resolve `person`'s browser pod target `{ namespace, service, adopted, host, port }`, or null. */
export function browserRelayTarget(person) {
  const place = personBrowserPlace(person);

  if (!place) {
    return null;
  }

  return {
    namespace: place.namespace,
    service:   place.service,
    adopted:   place.adopted,
    host:      `${ place.service }.${ place.namespace }.svc.cluster.local`,
    port:      PERSON_BROWSER_PORTS.cdp,
  };
}

/** Strip `/browser/cdp` and validate the upstream CDP path + query; returns '' when invalid. */
export function browserRelayPath(pathname, search = '') {
  const raw = String(pathname || '');

  if (!raw.startsWith(BROWSER_RELAY_PREFIX)) {
    return '';
  }
  const rest = raw.slice(BROWSER_RELAY_PREFIX.length) || '/json/version';

  if (rest.includes('..') || !BROWSER_RELAY_PATH_RE.test(rest)) {
    return '';
  }

  return `${ rest }${ String(search || '') }`;
}

/**
 * Rewrite `webSocketDebuggerUrl` values in Chromium `/json/*` responses so clients that follow them
 * connect back through dev-api's `/browser/cdp` relay instead of `127.0.0.1:9222`.
 */
export function browserRelayRewriteBody(text, hostHeader) {
  const host = String(hostHeader || '').trim();

  if (!host || !text) {
    return String(text || '');
  }

  return String(text).replace(/ws:\/\/[^/"\s]+(\/devtools\/[^"\s]*)/g, `ws://${ host }${ BROWSER_RELAY_PREFIX }$1`);
}

/** Resolve a target hostname to an IPv4/IPv6 address unless it is already an IP or localhost. */
async function browserRelayResolve(host, lookup) {
  if (host === 'localhost' || /^[0-9.]+$/.test(host)) {
    return host;
  }
  const res = await lookup(host);

  return typeof res === 'string' ? res : res.address;
}

/** Proxy one HTTP CDP request to `target` with `Host: 127.0.0.1:9222`, rewriting debugger URLs in JSON. */
export async function browserRelayHttp({
  req, res, target, upstreamPath, lookup, httpModule, timeoutMs = 15_000,
}) {
  let ip;

  try {
    ip = await browserRelayResolve(target.host, lookup);
  } catch (e) {
    if (!res.headersSent) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `Your agents' browser is not reachable: ${ e?.message || e }` }));
    }

    return;
  }

  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const fail = (e) => {
      if (!res.headersSent) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `Your agents' browser is not answering: ${ e?.message || e }` }));
      }
      done();
    };
    let upstream;

    try {
      upstream = httpModule.request({
        host:    ip,
        port:    target.port,
        method:  req.method,
        path:    upstreamPath,
        headers: { host: BROWSER_RELAY_HOST, accept: req.headers?.accept || '*/*' },
        timeout: timeoutMs,
      }, (upRes) => {
        const chunks = [];
        const contentType = String(upRes.headers?.['content-type'] || '');

        upRes.on('data', (c) => chunks.push(c));
        upRes.on('end', () => {
          const raw = Buffer.concat(chunks);
          const isJson = contentType.includes('json') || upstreamPath.startsWith('/json');
          const fwdHost = String(req.headers?.['x-forwarded-host'] || '').trim();
          const rewriteHost = /^127\.0\.0\.1:\d+$/.test(fwdHost) ? fwdHost : req.headers?.host;
          const body = isJson ? Buffer.from(browserRelayRewriteBody(raw.toString('utf8'), rewriteHost), 'utf8') : raw;

          if (!res.headersSent) {
            res.writeHead(upRes.statusCode || 502, {
              'content-type':   contentType || 'application/json',
              'content-length': body.length,
              'cache-control':  'no-store',
            });
          }
          res.end(body);
          done();
        });
        upRes.on('error', () => {
          if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'The browser closed the CDP response.' }));
          }
          done();
        });
      });
    } catch (e) {
      fail(e);

      return;
    }

    upstream.on('timeout', () => upstream.destroy(new Error('CDP request timed out.')));
    upstream.on('error', fail);
    req.on?.('close', () => {
      if (!res.writableEnded) {
        upstream.destroy();
      }
    });
    upstream.end();
  });
}

/** Proxy a WebSocket `/browser/cdp/devtools/*` upgrade to `target` with `Host: 127.0.0.1:9222`. */
export async function browserRelayUpgrade({
  req, socket, head, target, upstreamPath, lookup, netModule,
}) {
  let ip;

  try {
    ip = await browserRelayResolve(target.host, lookup);
  } catch (e) {
    if (!socket.destroyed && socket.writable) {
      socket.end(`HTTP/1.1 503 Service Unavailable\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n${ JSON.stringify({ error: `Your agents' browser is not reachable: ${ e?.message || e }` }) }`);
    }

    return;
  }
  const lines = [
    `GET ${ upstreamPath } HTTP/1.1`,
    `Host: ${ BROWSER_RELAY_HOST }`,
    'Upgrade: websocket',
    'Connection: Upgrade',
  ];

  for (const h of BROWSER_RELAY_WS_HEADERS) {
    const val = req.headers?.[h];

    if (val) {
      lines.push(`${ h }: ${ val }`);
    }
  }
  let upstream;

  try {
    upstream = netModule.connect({ host: ip, port: target.port });
  } catch (e) {
    if (!socket.destroyed && socket.writable) {
      socket.end(`HTTP/1.1 503 Service Unavailable\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n${ JSON.stringify({ error: `Your agents' browser is not answering: ${ e?.message || e }` }) }`);
    }

    return;
  }

  upstream.on('connect', () => {
    upstream.write(`${ lines.join('\r\n') }\r\n\r\n`);
    if (head && head.length) {
      upstream.write(head);
    }
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const tearDown = () => {
    upstream.destroy();
    socket.destroy();
  };

  upstream.on('error', () => {
    if (!socket.destroyed && socket.writable) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\n\r\n');
    }
    tearDown();
  });
  socket.on('error', tearDown);
  socket.on('close', () => upstream.destroy());
  upstream.on('close', () => socket.destroy());
}
