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
//     base64url JSON of `{ username, uid?, groups, extra }`. dev-api records it for the steps that need
//     "owner on writes" (C4, step 13); nothing in dev-api acts on it yet. Only a vouched identity is
//     ever sent, so a body, a query or a header of the request can never become the caller.
import { UI_AGG_NAME, UI_AGG_NAMESPACE } from './names.mjs';
import { uiAggVouched } from './front-proxy.mjs';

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
    let body = null;

    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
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

  /** What `/status` says of dev-api: counts and the last failure, never a token or a caller. */
  function report() {
    return { ...counts, tokenHeld: !!held && held.until > now() };
  }

  return { get, report };
}
