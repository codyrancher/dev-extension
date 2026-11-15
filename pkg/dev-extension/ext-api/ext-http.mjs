// external-services-api over HTTP: who is let in, which route answers, and how.
//
// Everything but the health check and the spec is behind the caller check (caller-auth.mjs): a
// ServiceAccount token minted for this service, of an account on the allowlist. The Service is a
// ClusterIP in dev-system, so nothing outside the cluster reaches it at all; inside it, the check is
// what keeps a pod that can open a socket from acting on GitHub as the owner.
//
// Whose request it is travels in two headers dev-api sets: `x-dev-owner`, the person a caller of
// dev-api's was placed as (an agent's workspace owner, '' for a page), and `x-dev-secret-owner`,
// dev-api's DEV_SECRET_OWNER. They choose whose GitHub token a call is made with, by the same rule
// dev-api used (../secret-stores.mjs), and they are believed only from an allowed caller.
//
// No answer carries a token. The service never puts one in an answer, and `send` checks anyway:
// a JSON answer holding the text of any token this process has read is refused rather than sent.
//
// Inlined into server.mjs; its top-level names start with `extHttp`/`EXT_HTTP`.
import { GH_SERVICE_VERSION, GH_RAW_MAX_BYTES, failure } from './github-service.mjs';

/** A person's name as a store's suffix, or a store's whole name: a DNS label, a little longer. */
const EXT_HTTP_OWNER = /^[a-z0-9]([a-z0-9.-]{0,250}[a-z0-9])?$/;
/**
 * The longest a JSON body may be. A review is tens of kilobytes; a strata backup's blob is the
 * biggest thing passed on - one picture, up to STRATA_IMAGE_MAX (20 MiB), as base64.
 */
const EXT_HTTP_BODY_MAX = 32 * 1024 * 1024;
/**
 * Set on a refusal of the caller itself, so a caller can tell "you may not call me" from GitHub's own
 * 401 or 403 passed on - a write the token may not make - which waiting or a new token do not mend.
 */
export const EXT_HTTP_REFUSED = 'x-caller-refused';
/** A stream that has sent nothing for this long sends a comment, so a follower can tell it is alive. */
export const EXT_HTTP_BEAT_MS = 25_000;
const EXT_HTTP_REQUEST_MS = 150_000;

function extHttpBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > EXT_HTTP_BODY_MAX) {
        reject(failure(413, 'That body is too large.'));
        req.destroy();

        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');

      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(failure(400, 'The body is not JSON.'));
      }
    });
    req.on('error', reject);
  });
}

/** The owner a header names, or '' for one that is not a name. */
export function extHttpOwner(value) {
  const name = String(value || '').trim();

  return EXT_HTTP_OWNER.test(name) ? name : '';
}

/**
 * The routes. Each answers JSON from a handler `(m, url, body)`; the stream and the raw body are
 * served by the handler factory below, since they are not JSON.
 */
export function extHttpRoutes(service, auth, calls) {
  const item = '([\\w.-]+)\\/([\\w.-]+)\\/(\\d+)';
  const re = (tail) => new RegExp(`^${ tail }$`);

  return [
    ['GET', re('\\/system\\/calls'), (m, url) => calls.report(Number(url.searchParams.get('minutes')) || 5)],
    ['GET', re('\\/system\\/auth'), () => auth.report()],
    ['GET', re('\\/github\\/items'), () => service.list()],
    ['GET', re(`\\/github\\/items\\/${ item }`), (m, url) => service.detail(`${ m[1] }/${ m[2] }`, Number(m[3]), ['pr', 'issue'].includes(url.searchParams.get('kind')) ? url.searchParams.get('kind') : '')],
    ['GET', re('\\/github\\/status'), () => service.status()],
    ['POST', re('\\/github\\/write'), (m, url, body) => service.write(body)],
    ['POST', re('\\/github\\/refresh'), async(m, url, body) => {
      const refs = (Array.isArray(body?.items) ? body.items : [])
        .map((r) => ({ repo: String(r?.repo || ''), number: Number(r?.number) || 0 }))
        .filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r.repo) && r.number > 0)
        .slice(0, 20);

      return { items: await service.refresh(refs) };
    }],
    ['PUT', re('\\/github\\/wanted'), (m, url, body) => service.wanted(body)],
    ['POST', re('\\/github\\/mark'), (m, url, body) => service.mark(body)],
    ['GET', re('\\/github\\/viewer'), async() => ({ login: await service.viewer() })],
    ['POST', re('\\/github\\/rest'), (m, url, body) => service.rest(body)],
    ['POST', re('\\/github\\/graphql'), (m, url, body) => service.graphql(body)],
    ['GET', re(`\\/github\\/ci\\/${ item }`), (m) => service.ci(`${ m[1] }/${ m[2] }`, Number(m[3]))],
    ['GET', re(`\\/github\\/ci\\/${ item }\\/(\\d+)`), (m) => service.ciDetail(`${ m[1] }/${ m[2] }`, Number(m[3]), Number(m[4]))],
    ['GET', re(`\\/github\\/ci\\/${ item }\\/(\\d+)\\/log`), (m) => service.ciLog(`${ m[1] }/${ m[2] }`, Number(m[3]), Number(m[4]))],
    ['GET', re('\\/github\\/dependabot\\/([\\w.-]+)\\/([\\w.-]+)'), (m) => service.dependabot(`${ m[1] }/${ m[2] }`)],
    ['GET', re(`\\/github\\/dependabot\\/${ item }\\/review-context`), (m) => service.dependabotContext(`${ m[1] }/${ m[2] }`, Number(m[3]))],
  ];
}

/**
 * The request handler. `asking` is an AsyncLocalStorage the service reads whose request it is
 * serving; `openapi` is served as it is, to anybody, since it says only what the routes are.
 */
export function extHttpHandler({
  service, auth, calls, asking, openapi, log = () => {},
}) {
  const routes = extHttpRoutes(service, auth, calls);
  const head = { 'x-external-services-api': String(GH_SERVICE_VERSION), 'cache-control': 'no-store' };

  /** A JSON answer, unless it holds a token this process has read: then a 500 that says only that. */
  function send(res, status, body, extra = {}) {
    let text = JSON.stringify(body ?? null);

    if (service.tokens().some((token) => text.includes(token))) {
      log('an answer held a token and was not sent');
      status = 500;
      text = JSON.stringify({ error: 'This answer was withheld: it held a credential.' });
    }
    res.writeHead(status, {
      ...head, ...extra, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text),
    });
    res.end(text);
  }

  /** GET /github/stream: server-sent events, a frame a `data:` line, and a comment when quiet. */
  function stream(req, res) {
    res.setTimeout?.(0);
    res.writeHead(200, {
      ...head, 'content-type': 'text/event-stream', connection: 'keep-alive', 'x-accel-buffering': 'no',
    });
    res.write(': open\n\n');
    let beat = Date.now();
    const write = (frame) => {
      const text = JSON.stringify(frame);

      // The same guard as `send`: a frame holding a token is dropped, and the follower's next
      // full frame, or its floor's read, brings what it would have said.
      if (service.tokens().some((token) => text.includes(token))) {
        log('a stream frame held a token and was not sent');

        return;
      }
      res.write(`data: ${ text }\n\n`);
      beat = Date.now();
    };
    const close = service.stream(write);
    const timer = setInterval(() => {
      if (Date.now() - beat >= EXT_HTTP_BEAT_MS) {
        beat = Date.now();
        res.write(': beat\n\n');
      }
    }, 5_000);
    const stop = () => {
      clearInterval(timer);
      close();
    };

    req.on('close', stop);
    res.on('close', stop);
    res.on('error', stop);
  }

  /** GET /github/raw: GitHub's body as it came, or the status it refused with. */
  async function raw(res, url) {
    const upstream = await service.raw({ path: url.searchParams.get('path'), accept: url.searchParams.get('accept') });

    // A caller that goes away mid-body is not this process's error.
    res.on('error', () => {});

    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel?.().catch?.(() => {});

      return send(res, 502, { error: `GitHub GET ${ url.searchParams.get('path') } -> ${ upstream.status }`, status: upstream.status });
    }
    const size = Number(upstream.headers.get('content-length')) || 0;

    if (size > GH_RAW_MAX_BYTES) {
      await upstream.body.cancel().catch(() => {});

      return send(res, 413, { error: `GitHub's answer is ${ size } bytes; at most ${ GH_RAW_MAX_BYTES } are passed on.`, status: upstream.status });
    }
    res.writeHead(200, {
      ...head, 'content-type': upstream.headers.get('content-type') || 'application/octet-stream', 'x-github-status': String(upstream.status),
    });
    let sent = 0;

    for await (const chunk of upstream.body) {
      sent += chunk.length;
      if (sent > GH_RAW_MAX_BYTES || res.destroyed) {
        res.destroy();
        await upstream.body.cancel?.().catch?.(() => {});

        return;
      }
      res.write(chunk);
    }
    res.end();
  }

  return async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://external-services-api');

    res.setTimeout?.(EXT_HTTP_REQUEST_MS, () => {
      try {
        res.destroy();
      } catch { /* already gone */ }
    });

    try {
      // The readiness probe, and the spec: neither says anything a caller could use.
      if (req.method === 'GET' && url.pathname === '/') {
        return send(res, 200, { api: 'ok', service: 'external-services-api', version: GH_SERVICE_VERSION });
      }
      if (req.method === 'GET' && url.pathname === '/openapi.json') {
        return send(res, 200, openapi);
      }

      const allowed = await auth.check(req.headers.authorization);

      if (!allowed.ok) {
        return send(res, allowed.status, { error: allowed.reason }, { [EXT_HTTP_REFUSED]: '1' });
      }
      const context = {
        user:  allowed.user,
        owner: extHttpOwner(req.headers['x-dev-owner']),
        ...(req.headers['x-dev-secret-owner'] !== undefined ? { secretOwner: extHttpOwner(req.headers['x-dev-secret-owner']) } : {}),
      };

      service.heard(context);

      return await asking.run(context, async() => {
        if (req.method === 'GET' && url.pathname === '/github/stream') {
          return stream(req, res);
        }
        if (req.method === 'GET' && url.pathname === '/github/raw') {
          return raw(res, url);
        }
        for (const [method, pattern, handler] of routes) {
          const m = pattern.exec(url.pathname);

          if (m && req.method === method) {
            const body = method === 'GET' ? {} : await extHttpBody(req);

            return send(res, 200, await handler(m, url, body));
          }
        }

        return send(res, 404, { error: 'No such path.' });
      });
    } catch (e) {
      if (res.headersSent) {
        res.destroy();

        return;
      }

      return send(res, e?.status || 500, { error: String(e?.message || e) });
    }
  };
}
