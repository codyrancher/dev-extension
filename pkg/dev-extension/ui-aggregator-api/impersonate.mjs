// Acting as the caller: the one way ui-aggregator-api makes a request to the apiserver as the person
// whose request it is serving (step C2).
//
// The process's ServiceAccount may `impersonate` users, groups, uids and the four extras Rancher sends
// (ui-aggregator-install.mjs). Kubernetes cannot narrow that right to "whoever is calling": with it the
// account can act as anyone, so this code is the narrowing, and it is part of the cluster's trust base.
// It holds to these rules:
//
//   - the identity is one front-proxy.mjs vouched for, which it does only for a request that carried
//     the front proxy's certificate; an object built anywhere else (from a body, a query, a header this
//     process read itself) is refused, however it is shaped, and a vouched identity is frozen;
//   - every Impersonate-* header is built here, from that identity and nothing else: the user, one
//     Impersonate-Group line per group (so a comma stays inside its group), the uid when there is one,
//     and one Impersonate-Extra-<key> line per value;
//   - some identities are refused before anything is sent: a service account (the account holds no
//     right to impersonate one, and the page's callers are people), a member of system:masters (a group
//     no authorizer checks, so a request made as one is never authorized at all; such a caller can make
//     the change directly), and an identity carrying an extra outside the four (acting as part of an
//     identity would be acting as someone else);
//   - every call, and every refusal, is reported to `onCall`, which the service logs and counts.
//
// node:https rather than fetch, because fetch joins two lines of one header with ", ", which would make
// two groups one group with a comma in its name. It is taken with process.getBuiltinModule for the
// reason x509.mjs gives.

import { UI_AGG_FORWARDED_EXTRAS } from './names.mjs';
import { uiAggVouched } from './front-proxy.mjs';
import { uiAggStatus } from './documents.mjs';

const uiAggCallerHttps = process.getBuiltinModule('node:https');

/** What a refusal says, by why: the message in the 403 the caller reads. */
const UI_AGG_NOT_AS = {
  'no-identity':         'ui-aggregator-api acts only as a caller the apiserver\'s front proxy named on this request',
  'service-account':     'ui-aggregator-api does not act as service accounts; make this change with the account itself',
  'system-masters':      'ui-aggregator-api never acts as a member of system:masters, which no authorizer checks; make this change directly',
  'extra-not-forwarded': `ui-aggregator-api forwards only the extras ${ UI_AGG_FORWARDED_EXTRAS.join(', ') }, and would be acting as part of this identity`,
};

/**
 * The Impersonate-* headers for `identity`, as `{ headers }`, or `{ refused, detail }`. Header values
 * that are lists go out as one header line each.
 */
export function uiAggImpersonation(identity) {
  if (!uiAggVouched(identity) || !identity.user?.username || !identity.frontProxy) {
    return { refused: 'no-identity', detail: '' };
  }
  const {
    username, uid, groups = [], extra = {},
  } = identity.user;

  if (username.startsWith('system:serviceaccount:')) {
    return { refused: 'service-account', detail: username };
  }
  if (groups.includes('system:masters')) {
    return { refused: 'system-masters', detail: username };
  }
  const stray = Object.keys(extra).filter((key) => !UI_AGG_FORWARDED_EXTRAS.includes(key));

  if (stray.length) {
    return { refused: 'extra-not-forwarded', detail: stray.join(', ') };
  }
  const headers = { 'Impersonate-User': username };

  if (groups.length) {
    headers['Impersonate-Group'] = [...groups];
  }
  if (uid) {
    headers['Impersonate-Uid'] = uid;
  }
  // The apiserver lower-cases the key and then percent-decodes it; the forwarded keys are plain words.
  for (const [key, values] of Object.entries(extra)) {
    headers[`Impersonate-Extra-${ encodeURIComponent(key) }`] = [...values];
  }

  return { headers };
}

/** Why an identity was not acted as, as a Status. */
export function uiAggRefusedAs(refused, detail = '') {
  return uiAggStatus(403, 'Forbidden', `${ UI_AGG_NOT_AS[refused] || refused }${ detail ? ` (${ detail })` : '' }`);
}

/** One request with the pod's own token and the given headers; answers `{ status, body }` and never rejects. */
function uiAggSendAs({
  base, tls, token, method, path, headers, body, contentType, timeoutMs,
}) {
  return new Promise((resolve) => {
    let payload = null;
    let bearer = '';

    try {
      payload = body == null ? null : Buffer.from(JSON.stringify(body));
      bearer = token();
    } catch (e) {
      resolve({ status: 502, body: uiAggStatus(502, 'InternalError', `could not make the request: ${ e?.message || e }`) });

      return;
    }
    const request = uiAggCallerHttps.request({
      ...tls,
      host:    base.hostname,
      port:    base.port || 443,
      method,
      path,
      agent:   false,
      timeout: timeoutMs,
      headers: {
        accept:        'application/json',
        authorization: `Bearer ${ bearer }`,
        ...(payload ? { 'content-type': contentType, 'content-length': payload.length } : {}),
        ...headers,
      },
    }, (response) => {
      const chunks = [];

      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;

        try {
          parsed = text ? JSON.parse(text) : {};
        } catch {
          parsed = uiAggStatus(502, 'InternalError', `the apiserver answered ${ response.statusCode } with something that is not JSON`);
        }
        resolve({ status: response.statusCode, body: parsed });
      });
      response.on('error', (e) => resolve({ status: 502, body: uiAggStatus(502, 'InternalError', `the apiserver's answer broke off: ${ e?.message || e }`) }));
    });

    request.on('timeout', () => request.destroy(new Error(`no answer in ${ timeoutMs } ms`)));
    request.on('error', (e) => resolve({ status: 502, body: uiAggStatus(502, 'InternalError', `could not reach the apiserver: ${ e?.message || e }`) }));
    request.end(payload || undefined);
  });
}

/**
 * The client: `asCaller(identity, { method, path, body, contentType, note })` makes one request to the
 * apiserver as `identity` and answers `{ status, body }`, the apiserver's own answer (a Status when it
 * refused), or the 403 above without sending anything.
 *
 * One answer is changed: the apiserver's 403 for the impersonation itself ("cannot impersonate") is the
 * process's own rights missing, not the person's, which happens while a release's ClusterRole has not
 * landed yet; it is answered 503, which the page takes as "not available" and falls back on.
 *
 * `root` is the apiserver's URL; `token()` reads the pod's token each time (the kubelet replaces it);
 * `tls` is handed to node:https (the tests' CA and server name; in the pod, NODE_EXTRA_CA_CERTS).
 * `onCall` hears `{ identity, method, path, note, status, ms }` or `{ identity, method, path, refused }`.
 */
export function uiAggCallerClient({
  root, token, tls = {}, timeoutMs = 15_000, onCall = () => {}, now = () => Date.now(),
}) {
  const base = new URL(root);

  return async function asCaller(identity, {
    method = 'GET', path, body = null, contentType = 'application/json', note = '',
  }) {
    const as = uiAggImpersonation(identity);

    if (as.refused) {
      onCall({
        identity, method, path, note, refused: as.refused,
      });

      return { status: 403, body: uiAggRefusedAs(as.refused, as.detail) };
    }
    const started = now();
    let answer = await uiAggSendAs({
      base, tls, token, method, path, headers: as.headers, body, contentType, timeoutMs,
    });

    if (answer.status === 403 && /cannot impersonate/.test(String(answer.body?.message || ''))) {
      answer = { status: 503, body: uiAggStatus(503, 'ServiceUnavailable', `ui-aggregator-api may not act as its callers yet (its ClusterRole lacks impersonate): ${ answer.body.message }`) };
    }
    onCall({
      identity, method, path, note, status: answer.status, ms: now() - started,
    });

    return answer;
  };
}
