// external-services-api over HTTP: who is let in, which route answers, and how.
//
// Everything but the health check and the spec is behind the caller check (caller-auth.mjs): a
// ServiceAccount token minted for this service, of an account on the allowlist. The Service is a
// ClusterIP in dev-system, so nothing outside the cluster reaches it at all; inside it, the check is
// what keeps a pod that can open a socket from acting on GitHub as the owner.
//
// Whose request it is travels in `x-dev-owner`, the person dev-api acts for, believed only from an
// allowed caller. Since multi-user phase 2 (version 8) it is the only thing that chooses whose token a
// GitHub, Jira or Confluence call is made with, and whose GitHub store answers it: a call to any of
// them that names nobody is refused before any store is read (S18). `x-dev-secret-owner`, dev-api's
// DEV_SECRET_OWNER, is still read in R1, only counted and for the change stream (person-store.mjs).
//
// No answer carries a token, but for the credential routes (step B3). The service never puts one in
// any other answer, and `send` checks anyway: a JSON answer holding the text of any token this
// process has read - GitHub's, Jira's or Confluence's - is refused rather than sent.
//
// The credential routes (credential-service.mjs) are the exception, and kept apart for it. They
// answer a workspace's own account and nothing else - not even dev-api - and a workspace's account
// is answered on them and nowhere else; the owner headers are not read for it, since whose
// workspace it is comes from its Installation. Their answers are plain text written by
// `extHttpSecret`, which nothing logs.
//
// Inlined into server.mjs; its top-level names start with `extHttp`/`EXT_HTTP`.
import { GH_RAW_MAX_BYTES, failure } from './github-service.mjs';
import { JIRA_ATTACHMENT_MAX_BYTES } from './jira-service.mjs';
import { EXT_PERSON_NOBODY } from './person-store.mjs';
import {
  CRED_GIT_PATH, CRED_GH_PATH, CRED_WHOAMI_PATH, CRED_RANCHER_PATH, CRED_REDEEM_PATH, CRED_INPUT_MAX, CRED_TICKET_MAX,
} from './credential-service.mjs';

/**
 * The service's version, as every answer's `x-external-services-api` header and the health check
 * say it. 1 was step B1's, GitHub alone; 2 is B2's, which added Jira and Confluence and changed
 * nothing of GitHub's; 3 is B3's, which added the workspaces' credential routes and changed nothing
 * else; 4 is B4b's, whose `/github/write` also sets an issue's board status (`set-issue-status`),
 * which a B3 service would refuse as a write it does not make; 5 is B4c's, which holds the items the
 * events poll watches and answers `?peek=1` on an item, for dev-api's events shadow, where a B4b
 * service would ignore the parameter and read GitHub for an item it does not hold; 8 is multi-user
 * phase 2's, which answers each person from their own store and GitHub store and refuses a GitHub,
 * Jira or Confluence call naming nobody, where a 7 would answer it with the standing owner's token
 * and the standing owner's store. dev-api asks an answer for the version that serves what it is calling
 * (dev-api/external-services.mjs, EXT_SERVICES_SINCE), so a dev-api newer than this process is told
 * plainly that Jira is not here yet rather than handed a 404 that reads like Jira's own; a
 * workspace's helper reads the same header when it is refused, to say the service is older than it.
 */
export const EXT_HTTP_VERSION = 8;

/** The routes that act for a person, and are refused without one (S18). */
const EXT_HTTP_PERSON = /^\/(?:github|jira|confluence)\//;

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

/** A request's body as bytes, refused past `max`. */
function extHttpBytes(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > max) {
        reject(failure(413, 'That body is too large.'));
        req.destroy();

        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function extHttpBody(req) {
  const text = (await extHttpBytes(req, EXT_HTTP_BODY_MAX)).toString('utf8');

  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw failure(400, 'The body is not JSON.');
  }
}

/** The owner a header names, or '' for one that is not a name. */
export function extHttpOwner(value) {
  const name = String(value || '').trim();

  return EXT_HTTP_OWNER.test(name) ? name : '';
}

/**
 * The routes. Each answers JSON from a handler `(m, url, body)`; the stream and the bodies that are
 * not JSON - GitHub's raw body, a Jira attachment's bytes either way - are served by the handler
 * factory below. `jira` and `confluence` are their services (jira-service.mjs, confluence-service.mjs);
 * `credentials` is step B3's, whose own routes are a workspace's and served by the handler, and of
 * which dev-api gets only the counts.
 */
export function extHttpRoutes(service, auth, calls, jira, confluence, credentials, connections) {
  const item = '([\\w.-]+)\\/([\\w.-]+)\\/(\\d+)';
  const re = (tail) => new RegExp(`^${ tail }$`);

  return [
    ['GET', re('\\/system\\/calls'), (m, url) => calls.report(Number(url.searchParams.get('minutes')) || 5)],
    ['GET', re('\\/system\\/auth'), () => auth.report()],
    ['GET', re('\\/system\\/credentials'), () => credentials.report()],
    ['GET', re('\\/github\\/items'), () => service.list()],
    ['GET', re(`\\/github\\/items\\/${ item }`), (m, url) => (url.searchParams.get('peek') === '1' ?
      service.peek(`${ m[1] }/${ m[2] }`, Number(m[3])) :
      service.detail(`${ m[1] }/${ m[2] }`, Number(m[3]), ['pr', 'issue'].includes(url.searchParams.get('kind')) ? url.searchParams.get('kind') : ''))],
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
    // Jira, since step B2: one REST call as dev-api makes it (jira-service.mjs says why so narrow).
    ['POST', re('\\/jira\\/rest'), (m, url, body) => jira.rest(body)],
    // Confluence, since step B2: the routes dev-api served, whole (confluence-service.mjs).
    ['GET', re('\\/confluence\\/search'), (m, url) => confluence.search(url.searchParams)],
    ['GET', re('\\/confluence\\/pages\\/(\\d+)'), (m) => confluence.page(m[1])],
    ['GET', re('\\/confluence\\/rest'), (m, url) => confluence.rest(url.searchParams.get('path'))],
    // A credential checked with its provider before the page saves it (onboarding P3): what it meant, never the value.
    ['POST', re('\\/connections\\/check'), (m, url, body) => connections.check(body)],
  ];
}

/**
 * A credential route's answer: plain text, never cached, never logged, and not put through `send`'s
 * guard, whose whole point is that no other answer may carry what this one does.
 */
function extHttpSecret(res, head, text) {
  res.writeHead(200, {
    ...head, 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

/** The two routes that carry a Jira attachment's bytes, served by the handler rather than the table. */
export const EXT_HTTP_JIRA_BYTES = /^\/jira\/attachments\/(\d+)$/;
export const EXT_HTTP_JIRA_ATTACH = /^\/jira\/issues\/([A-Z]+-\d+)\/attachments$/;

/**
 * A body passed on as it comes, cut off past `max`: what a caller that goes away mid-body, or an
 * answer longer than it said, costs is this one response.
 */
async function extHttpPipe(res, body, max) {
  let sent = 0;

  for await (const chunk of body) {
    sent += chunk.length;
    if (sent > max || res.destroyed) {
      res.destroy();
      await body.cancel?.().catch?.(() => {});

      return;
    }
    res.write(chunk);
  }
  res.end();
}

/**
 * The request handler. `asking` is an AsyncLocalStorage the service reads whose request it is
 * serving; `openapi` is served as it is, to anybody, since it says only what the routes are.
 * `jira` and `confluence` are step B2's services; GitHub's is `service`, as it was in B1;
 * `credentials` is step B3's (credential-service.mjs).
 */
export function extHttpHandler({
  service, jira, confluence, credentials, connections, auth, calls, asking, openapi, log = () => {},
}) {
  const routes = extHttpRoutes(service, auth, calls, jira, confluence, credentials, connections);
  const head = { 'x-external-services-api': String(EXT_HTTP_VERSION), 'cache-control': 'no-store' };
  /** Every token any of the services has read: what no answer may carry. */
  const held = () => [service, jira, confluence].flatMap((one) => one?.tokens?.() || []);

  /** A JSON answer, unless it holds a token this process has read: then a 500 that says only that. */
  function send(res, status, body, extra = {}) {
    let text = JSON.stringify(body ?? null);

    if (held().some((token) => text.includes(token))) {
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
      if (held().some((token) => text.includes(token))) {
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
    await extHttpPipe(res, upstream.body, GH_RAW_MAX_BYTES);
  }

  /**
   * GET /jira/attachments/{id}: the bytes, streamed, typed as Jira's record of the attachment says.
   * No length is passed on: fetch has already undone any compression Jira sent, so the length
   * Jira's header gives may not be the length of what arrives here.
   */
  async function jiraBytes(res, id) {
    const got = await jira.attachment(id);

    res.on('error', () => {});
    res.writeHead(200, {
      ...head, 'content-type': got.type, 'x-jira-status': String(got.response.status),
    });
    await extHttpPipe(res, got.response.body, JIRA_ATTACHMENT_MAX_BYTES);
  }

  /** POST /jira/issues/{key}/attachments?name=: the request's body is the file. */
  async function jiraUpload(req, res, key, url) {
    const bytes = await extHttpBytes(req, JIRA_ATTACHMENT_MAX_BYTES);

    return send(res, 200, await jira.attach(key, url.searchParams.get('name'), bytes));
  }

  /**
   * A workspace's own account: the credential routes, as that workspace, and nothing else. A
   * refusal is JSON through `send` like any other, and says only what was wrong.
   */
  async function credential(req, res, url, workspace, pod = '') {
    // Multi-user P1.6: each route is handed the request's headers, for the proof its command carries; and the pod the
    // caller's token is bound to, which a release Job's proof must be one of its own (R1).
    const asked = { headers: req.headers, pod };

    if (req.method === 'POST' && url.pathname === CRED_GIT_PATH) {
      return extHttpSecret(res, head, await credentials.git(workspace, (await extHttpBytes(req, CRED_INPUT_MAX)).toString('utf8'), asked));
    }
    if (req.method === 'GET' && url.pathname === CRED_GH_PATH) {
      return extHttpSecret(res, head, await credentials.gh(workspace, asked));
    }
    if (req.method === 'GET' && url.pathname === CRED_WHOAMI_PATH) {
      return send(res, 200, await credentials.whoami(workspace, asked));
    }
    if (req.method === 'GET' && url.pathname === CRED_RANCHER_PATH) {
      return extHttpSecret(res, head, await credentials.rancher(workspace, asked));
    }
    if (req.method === 'POST' && url.pathname === CRED_REDEEM_PATH) {
      return extHttpSecret(res, head, await credentials.redeem(workspace, (await extHttpBytes(req, CRED_TICKET_MAX)).toString('utf8')));
    }

    return send(res, 403, { error: `A workspace's account is answered on ${ CRED_GIT_PATH }, ${ CRED_GH_PATH }, ${ CRED_RANCHER_PATH }, ${ CRED_WHOAMI_PATH } and ${ CRED_REDEEM_PATH }, and nowhere else.` }, { [EXT_HTTP_REFUSED]: '1' });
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
        return send(res, 200, {
          api: 'ok', service: 'external-services-api', version: EXT_HTTP_VERSION, serves: ['github', 'jira', 'confluence', 'credentials'],
        });
      }
      if (req.method === 'GET' && url.pathname === '/openapi.json') {
        return send(res, 200, openapi);
      }

      const allowed = await auth.check(req.headers.authorization);

      if (!allowed.ok) {
        return send(res, allowed.status, { error: allowed.reason }, { [EXT_HTTP_REFUSED]: '1' });
      }
      if (allowed.workspace) {
        return await credential(req, res, url, allowed.workspace, allowed.pod || '');
      }
      // A workspace's credentials go to the workspace's own account, never to another caller's.
      if (url.pathname.startsWith('/credentials/')) {
        return send(res, 403, { error: 'Credentials are given to a workspace\'s own account, and to no other caller.' }, { [EXT_HTTP_REFUSED]: '1' });
      }
      const context = {
        user:  allowed.user,
        owner: extHttpOwner(req.headers['x-dev-owner']),
        ...(req.headers['x-dev-secret-owner'] !== undefined ? { secretOwner: extHttpOwner(req.headers['x-dev-secret-owner']) } : {}),
      };

      service.heard?.(context);
      // R1's change stream may still name nobody (person-store.mjs says whose it follows then); every other call to a
      // person's service names its person, or is answered with no token read and no call made.
      if (!context.owner && EXT_HTTP_PERSON.test(url.pathname) && url.pathname !== '/github/stream') {
        return send(res, 400, { error: EXT_PERSON_NOBODY, noPerson: true });
      }

      return await asking.run(context, async() => {
        if (req.method === 'GET' && url.pathname === '/github/stream') {
          return stream(req, res);
        }
        if (req.method === 'GET' && url.pathname === '/github/raw') {
          return raw(res, url);
        }
        const bytesOf = req.method === 'GET' && EXT_HTTP_JIRA_BYTES.exec(url.pathname);

        if (bytesOf) {
          return jiraBytes(res, bytesOf[1]);
        }
        const attachTo = req.method === 'POST' && EXT_HTTP_JIRA_ATTACH.exec(url.pathname);

        if (attachTo) {
          return jiraUpload(req, res, attachTo[1], url);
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
