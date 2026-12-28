// dev-api, as ui-aggregator-api reads it (step C3): its interface over HTTP, never its stores.
//
// The partition puts the extension's reads behind the aggregator, each still answered by dev-api's
// code. The aggregator is its own process (the plan's Step C), so it reaches dev-api the way any other
// service in the cluster does: over the pod network, at dev-api's Service, with a short timeout. A
// dev-api that is down, slow or rolling makes the calls that need it fail, and only those: nothing
// here is asked by the readiness check, the clock or discovery, because an aggregator that is not
// Ready is an APIService that is not available, and that stalls namespace deletion on the cluster.
//
// Each call carries two things, and dev-api believes the second only because of the first:
//
//   - `Authorization: Bearer` with a token this process mints for its own ServiceAccount with the
//     audience `dev-api` (the TokenRequest API). dev-api asks the apiserver whose it is with a
//     TokenReview naming that audience, and believes a caller only from this account
//     (dev-api/caller-identity.mjs). A token for that audience is refused by the apiserver itself, so
//     dev-api never holds anything that works against the cluster, and this process never sends its
//     own apiserver token anywhere but the apiserver. Chosen over mutual TLS because it is the
//     pattern dev-api already uses towards external-services-api (ext-api/caller-auth.mjs), it needs
//     no listener of dev-api's to change (it serves plain HTTP on 8080 to the apiserver's service
//     proxy, which presents no client certificate), and it names the account rather than whoever
//     holds a key: nothing new to keep or rotate, and a minted token ends within the hour.
//   - `x-dev-caller`: the person the front proxy vouched for on this request (front-proxy.mjs), as
//     base64url JSON of `{ username, uid?, groups, extra }`. Since C4a dev-api records it where each
//     write is recorded (dev-api/caller-writes.mjs); nothing decides by it yet (step 13, C6). Only a
//     vouched identity is ever sent, so a body, a query or a header of the request can never become
//     the caller.
//
// Since C4a the client also writes (`write`), for the page's writes to dev-api (dev-api-writes.mjs).
// A write cannot be treated as a read: sent twice, it may be made twice. So its answer says whether
// it reached dev-api. Never reached (no token, no connection, dev-api's gate would not take the caller,
// so no handler ran) is a 503, which the page may send again by dev-api's service proxy; reached and
// answered is dev-api's own answer, its failures marked UI_AGG_ANSWERED_BY so the page shows them
// rather than sending them again; reached and not answered is a 502 or a 504, which the page shows as
// a change that may or may not have been made. node:http rather than fetch, because fetch gives up
// waiting for an answer after five minutes and a workspace's prepare may take ten.
//
// Since C5 the client also opens dev-api's streams (`open`), for the page's sockets and event streams
// (streams.mjs): the same token and caller, on a WebSocket's upgrade or a GET whose answer runs on, and
// since P1.3 on every read the page makes through devapis/proxy, which streams.mjs passes on the same way. A
// stream that never reached dev-api is a 503, as a write's is; dev-api's own refusal is marked as its
// own. node:http again, because it hands over the upgraded socket as it is, which is what lets the
// bytes be piped without being read.
import { UI_AGG_NAME, UI_AGG_NAMESPACE, UI_AGG_ANSWERED_BY } from './names.mjs';
import { uiAggVouched } from './front-proxy.mjs';
import { uiAggStatus } from './documents.mjs';

const uiAggDevApiHttp = process.getBuiltinModule('node:http');

/** dev-api's Service, in the namespace both run in. */
export const UI_AGG_DEV_API = 'http://dev-api.dev-system.svc:8080';
/** The audience the token is minted for, and the one dev-api reviews it against. */
export const UI_AGG_DEV_API_AUDIENCE = 'dev-api';
/** The header that carries the caller, which dev-api believes only with this account's token. */
export const UI_AGG_CALLER_HEADER = 'x-dev-caller';
/** dev-api answers both reads from memory: a call that takes longer than this is a dev-api in trouble. */
export const UI_AGG_DEV_API_TIMEOUT_MS = 5_000;
/** How long a minted token is asked for, and how long before its end another is minted. */
const UI_AGG_DEV_API_TOKEN_S = 3600;
const UI_AGG_DEV_API_MARGIN_MS = 10 * 60_000;
/** The longest a write waits for dev-api's answer: the page gives a workspace's prepare ten minutes. */
export const UI_AGG_DEV_API_WRITE_MS = 11 * 60_000;
/**
 * The most of a write's body passed on: far above the page's largest (a Strata picture as base64, a
 * conversation's image of at most 1 MB), and a bound on what one request can make dev-api hold.
 */
export const UI_AGG_DEV_API_BODY_LIMIT = 16 * 1024 * 1024;
/** The field dev-api's gate puts on its refusals (C4a): no handler ran, so the write never happened. */
export const UI_AGG_CALLER_REFUSED = 'callerRefused';

/**
 * The headers of dev-api's answer that are the caller's to see as well (W4), passed back on every refusal it forwards
 * (a write's, a read's, a stream's, an upgrade's): `Retry-After`, when a held or busy answer is worth asking again. dev-api's other headers are
 * its own, and a read's are UI_AGG_GET_SAYS (streams.mjs).
 */
export const UI_AGG_DEV_API_SAYS = ['retry-after'];

/** The headers of `headers` (a response's, lower-cased) named in UI_AGG_DEV_API_SAYS, as strings. */
export function uiAggDevApiSaid(headers) {
  return Object.fromEntries(UI_AGG_DEV_API_SAYS.filter((name) => headers?.[name] != null).map((name) => [name, String(headers[name])]));
}

/** `text` as JSON, or null when it is none. */
function uiAggJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The caller as the header carries it: the vouched identity's user, and nothing else. */
export function uiAggCallerHeader(identity) {
  const { username, uid, groups, extra } = identity.user;

  return Buffer.from(JSON.stringify({
    username, ...(uid ? { uid } : {}), groups, extra,
  }), 'utf8').toString('base64url');
}

/**
 * The client. `kube` is the process's apiserver client (it mints the token); `fetch` and `now` are
 * for the tests. `get(identity, path)` answers dev-api's parsed JSON, or throws an Error whose message
 * says why dev-api could not be read; the route answers that as a 503, so the page falls back.
 */
export function uiAggDevApiClient({
  kube, url = UI_AGG_DEV_API, namespace = UI_AGG_NAMESPACE, fetch = globalThis.fetch, timeoutMs = UI_AGG_DEV_API_TIMEOUT_MS, now = () => Date.now(),
}) {
  const counts = {
    url, calls: 0, ok: 0, failed: 0, minted: 0, lastError: '', lastOkAt: '',
  };
  let held = null;
  let minting = null;

  /** This account's token for dev-api, minted when there is none or it is near its end; one mint at a time. */
  function token() {
    if (held && held.until > now()) {
      return Promise.resolve(held.token);
    }
    if (!minting) {
      minting = kube(`/api/v1/namespaces/${ namespace }/serviceaccounts/${ UI_AGG_NAME }/token`, {
        method: 'POST',
        body:   JSON.stringify({
          apiVersion: 'authentication.k8s.io/v1', kind: 'TokenRequest', spec: { audiences: [UI_AGG_DEV_API_AUDIENCE], expirationSeconds: UI_AGG_DEV_API_TOKEN_S },
        }),
      }).then((answer) => {
        const minted = String(answer?.status?.token || '');
        const ends = Date.parse(answer?.status?.expirationTimestamp || '') || now() + UI_AGG_DEV_API_TOKEN_S * 1000;

        if (!minted) {
          throw new Error('the TokenRequest answered no token');
        }
        counts.minted += 1;
        held = { token: minted, until: ends - UI_AGG_DEV_API_MARGIN_MS };

        return minted;
      }, (e) => {
        throw new Error(`could not mint a token for dev-api: ${ e?.message || e }`);
      }).finally(() => {
        minting = null;
      });
    }

    return minting;
  }

  async function call(identity, path) {
    if (!uiAggVouched(identity)) {
      throw new Error('no caller the front proxy vouched for');
    }
    const response = await fetch(`${ url }${ path }`, {
      headers: { accept: 'application/json', authorization: `Bearer ${ await token() }`, [UI_AGG_CALLER_HEADER]: uiAggCallerHeader(identity) },
      signal:  AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    const body = uiAggJson(text);
    if (!response.ok) {
      // A refused token may be one that ended early (a clock, a restarted apiserver): mint afresh next time.
      if (response.status === 401) {
        held = null;
      }
      throw new Error(`dev-api answered ${ path } with ${ response.status }${ body?.error ? `: ${ body.error }` : '' }`);
    }
    if (!body || typeof body !== 'object') {
      throw new Error(`dev-api answered ${ path } with something that is not JSON`);
    }

    return body;
  }

  /** One read of dev-api as `identity`; counted, and its failure said in the error's message. */
  async function get(identity, path) {
    counts.calls += 1;
    try {
      const body = await call(identity, path);

      counts.ok += 1;
      counts.lastOkAt = new Date(now()).toISOString();

      return body;
    } catch (e) {
      // fetch says only "fetch failed" for a refused or unresolved connection; the cause says which.
      const cause = e?.cause?.code || e?.cause?.message || '';
      const why = e?.name === 'TimeoutError' ? `dev-api did not answer ${ path } within ${ timeoutMs } ms` : `${ e?.message || e }${ cause ? ` (${ cause })` : '' }`;

      counts.failed += 1;
      counts.lastError = why;
      throw new Error(why);
    }
  }

  /**
   * One write to dev-api as `identity`, its body read from `from` (the request the apiserver forwarded)
   * as it arrives: `{ status, type, text }` for dev-api's success, `{ status, body }` otherwise (see the
   * top of this file for which failure is which). Never rejects.
   */
  async function write(identity, {
    method, path, type = '', reason = '', from, limit = UI_AGG_DEV_API_BODY_LIMIT, waitMs = UI_AGG_DEV_API_WRITE_MS,
  }) {
    const fail = (status, reason, why) => {
      counts.failed += 1;
      counts.lastError = why;

      return { status, body: uiAggStatus(status, reason, why) };
    };
    let bearer;

    counts.calls += 1;
    if (!uiAggVouched(identity)) {
      return fail(403, 'Forbidden', 'no caller the front proxy vouched for');
    }
    try {
      bearer = await token();
    } catch (e) {
      return fail(503, 'ServiceUnavailable', `${ e?.message || e }, so ${ method } ${ path } was not sent`);
    }

    return new Promise((resolve) => {
      let reached = false;
      let size = 0;
      const request = uiAggDevApiHttp.request(`${ url }${ path }`, {
        method,
        agent:   false,
        timeout: waitMs,
        headers: {
          // Node says of a POST's body that it is there, and nothing of a DELETE's: dev-api then ran the DELETE, took its
          // body for a request of its own and answered 400 for what had been done (V59).
          'transfer-encoding': 'chunked',
          accept: 'application/json', authorization: `Bearer ${ bearer }`, [UI_AGG_CALLER_HEADER]: uiAggCallerHeader(identity), ...(type ? { 'content-type': type } : {}), ...(reason ? { 'x-dev-admin-reason': reason } : {}),
        },
      }, (response) => {
        const chunks = [];

        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', (e) => resolve(fail(502, 'InternalError', `dev-api's answer to ${ method } ${ path } broke off (${ e?.message || e }); the change may or may not have been made`)));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = response.statusCode;
          const body = uiAggJson(text);
          if (body?.[UI_AGG_CALLER_REFUSED]) {
            held = status === 401 ? null : held;

            return resolve(fail(503, 'ServiceUnavailable', `dev-api would not take the caller from ui-aggregator-api, so it did not run ${ method } ${ path }: ${ body.error || status }`));
          }
          counts.ok += 1;
          counts.lastOkAt = new Date(now()).toISOString();
          if (status >= 200 && status < 300) {
            return resolve({ status, type: response.headers['content-type'] || 'application/json', text });
          }
          resolve({ status, body: { ...(body && typeof body === 'object' && !Array.isArray(body) ? body : { error: text.slice(0, 2000) || `HTTP ${ status }` }), [UI_AGG_ANSWERED_BY]: 'dev-api' }, headers: uiAggDevApiSaid(response.headers) });
        });
      });
      // Connected within the read's timeout, or given up as never reached: a dev-api pod that is gone
      // can leave a connection hanging for minutes, and nothing has been sent until it connects.
      const connecting = setTimeout(() => !reached && request.destroy(Object.assign(new Error(`no connection within ${ timeoutMs } ms`), { code: 'ETIMEDOUT' })), timeoutMs);

      request.on('socket', (socket) => socket.once('connect', () => {
        reached = true;
        clearTimeout(connecting);
      }));
      request.on('timeout', () => request.destroy(Object.assign(new Error(`no answer within ${ waitMs } ms`), { code: 'TIMEOUT' })));
      request.on('error', (e) => {
        clearTimeout(connecting);
        if (e?.code === 'TOO_LARGE') {
          return resolve(fail(413, 'RequestEntityTooLarge', `a write is passed on to dev-api up to ${ limit } bytes; this one is longer`));
        }
        if (!reached) {
          return resolve(fail(503, 'ServiceUnavailable', `dev-api could not be reached for ${ method } ${ path } (${ e?.code || e?.message || e }), so nothing was sent`));
        }
        resolve(fail(e?.code === 'TIMEOUT' ? 504 : 502, e?.code === 'TIMEOUT' ? 'Timeout' : 'InternalError', `dev-api was reached for ${ method } ${ path } and did not answer (${ e?.message || e }); the change may or may not have been made, so it is not sent again`));
      });
      from.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          request.destroy(Object.assign(new Error('too large'), { code: 'TOO_LARGE' }));
        }
      });
      // The apiserver giving up on the request mid-body ends this one too, rather than leaving dev-api waiting.
      from.on('error', (e) => request.destroy(e));
      from.pipe(request);
    });
  }

  /**
   * One of dev-api's streams opened as `identity` (C5): a WebSocket's upgrade when `headers` carry one,
   * else a plain GET whose answer runs on (an event stream). Never rejects; resolves one of:
   *   - `{ status: 101, response, socket, head }`: dev-api took the upgrade, and `socket` is the pipe's
   *     other end, `head` what dev-api sent after its answer;
   *   - `{ status, response }`: an event stream's 2xx, whose body runs on, or since P1.3 any read's 2xx
   *     or 304 (a 304 is the browser's copy still good, which it must see as it came);
   *   - `{ status, body }`: no stream. dev-api's gate not taking the caller, no token, or no connection
   *     within the read's timeout is a 503 (nothing ran); any other answer is dev-api's own, marked
   *     UI_AGG_ANSWERED_BY so the page shows it rather than reading it as an absent aggregator.
   */
  async function open(identity, { path, headers = {} }) {
    counts.calls += 1;
    if (!uiAggVouched(identity)) {
      counts.failed += 1;

      return { status: 403, body: uiAggStatus(403, 'Forbidden', 'no caller the front proxy vouched for') };
    }
    let bearer;

    try {
      bearer = await token();
    } catch (e) {
      counts.failed += 1;
      counts.lastError = `${ e?.message || e }, so no stream was opened`;

      return { status: 503, body: uiAggStatus(503, 'ServiceUnavailable', counts.lastError) };
    }

    return new Promise((resolve) => {
      let reached = false;
      let done = false;
      const settle = (answer, ok = true) => {
        if (!done) {
          done = true;
          counts[ok ? 'ok' : 'failed'] += 1;
          if (ok) {
            counts.lastOkAt = new Date(now()).toISOString();
          } else {
            counts.lastError = answer.body.message;
          }
          resolve(answer);
        }
      };
      const request = uiAggDevApiHttp.request(`${ url }${ path }`, {
        method:  'GET',
        agent:   false,
        headers: { ...headers, authorization: `Bearer ${ bearer }`, [UI_AGG_CALLER_HEADER]: uiAggCallerHeader(identity) },
      });
      // As a write's: a dev-api pod that is gone can leave a connection hanging for minutes.
      const connecting = setTimeout(() => !reached && request.destroy(Object.assign(new Error(`no connection within ${ timeoutMs } ms`), { code: 'ETIMEDOUT' })), timeoutMs);

      request.on('socket', (socket) => {
        // Nagle off: a keystroke is a few bytes, and must not wait for an acknowledgement to go.
        socket.setNoDelay(true);
        socket.once('connect', () => {
          reached = true;
          clearTimeout(connecting);
        });
      });
      request.on('upgrade', (response, socket, head) => settle({
        status: 101, response, socket, head,
      }));
      request.on('response', (response) => {
        if ((response.statusCode >= 200 && response.statusCode < 300) || response.statusCode === 304) {
          return settle({ status: response.statusCode, response });
        }
        const chunks = [];

        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', () => settle({ status: 502, body: uiAggStatus(502, 'InternalError', `dev-api's refusal of ${ path } broke off`) }, false));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').slice(0, 4000);
          const body = uiAggJson(text);
          if (body?.[UI_AGG_CALLER_REFUSED]) {
            held = response.statusCode === 401 ? null : held;

            return settle({ status: 503, body: uiAggStatus(503, 'ServiceUnavailable', `dev-api would not take the caller from ui-aggregator-api, so it opened no stream: ${ body.error || response.statusCode }`) }, false);
          }
          settle({ status: response.statusCode, body: { ...(body && typeof body === 'object' && !Array.isArray(body) ? body : { error: text || `HTTP ${ response.statusCode }` }), [UI_AGG_ANSWERED_BY]: 'dev-api' }, headers: uiAggDevApiSaid(response.headers) });
        });
      });
      request.on('error', (e) => {
        clearTimeout(connecting);
        settle(reached
          ? { status: 502, body: uiAggStatus(502, 'InternalError', `dev-api was reached for ${ path } and broke off (${ e?.code || e?.message || e })`) }
          : { status: 503, body: uiAggStatus(503, 'ServiceUnavailable', `dev-api could not be reached for ${ path } (${ e?.code || e?.message || e }), so no stream was opened`) }, false);
      });
      request.end();
    });
  }

  /** What `/status` says of dev-api: counts and the last failure, never a token or a caller. */
  function report() {
    return { ...counts, tokenHeld: !!held && held.until > now() };
  }

  return {
    get, write, open, report,
  };
}
