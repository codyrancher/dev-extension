// ui-aggregator-api: a Kubernetes aggregated API that knows who is calling (step C1).
//
// The owner's partition (agents/docs/data-model/refactor-plan.md): ui-aggregator-api becomes the only thing
// the extension talks to for extension-specific actions, registered as an APIService so the apiserver
// authenticates the person and forwards who they are. It runs as its own process (server.mjs, its own
// Deployment), not in dev-api's: while its APIService is unavailable, discovery of its group fails,
// and while any group's discovery fails the namespace controller finishes no namespace deletion on
// the cluster. So its availability must not follow dev-api's crashes and releases, and the process is
// kept small: it needs nothing of dev-api to say who is calling. It is handed `kube` (the apiserver
// client) and `log`, and since C3 `devApi`, dev-api's interface over HTTP (dev-api.mjs, built in
// server.mjs), never a reach into dev-api's state. Only the routes that read dev-api ever call it.
//
// What it does:
//   - reads the front proxy's CA and header names (front-proxy.mjs) and keeps its CA and serving
//     certificate (serving-cert.mjs), and the APIService's caBundle in step with them;
//   - listens with HTTPS, asking every client for a certificate and trusting only the front proxy's CA
//     for it, and answers documents.mjs's documents to the callers it vouches for;
//   - answers two paths without the front proxy: `/readyz`, which is the pod's readiness (serving TLS
//     with a certificate the APIService trusts, and not stopping), so the Service routes only to a pod
//     that can answer; and `/status`, which the page reads through the apiserver's service proxy
//     (which reaches only a Ready pod) before it creates the APIService with the caBundle it names;
//   - since C2, answers a workspace's scale (workspace-scale.mjs) by changing the workspace's Deployment
//     as the caller (impersonate.mjs). That route is entered only with an identity the front proxy
//     vouched for on this request, and every call made as someone is logged with who, what and the
//     answer, and counted in `/status`'s `impersonated`;
//   - since C3, answers the workspace list and the workspaces' statuses (workspace-reads.mjs) from
//     dev-api, read over HTTP with this process's token and the caller (dev-api.mjs). A dev-api that
//     does not answer is a 503 on those routes alone; readiness, discovery and the clock never ask it;
//   - since C4a, forwards the page's writes to dev-api (dev-api-writes.mjs) with the caller, so dev-api
//     knows who made each one. Logged with who, what and the answer, and counted in `/status`'s
//     `forwarded`; as the reads, a dev-api that does not answer fails those writes alone;
//   - since C4b, makes the page's remaining Kubernetes writes as the caller (kube-writes.mjs), each one
//     resource and verb on one kind of object, entered as the scale's route is and logged and counted
//     with it in `impersonated`;
//   - since C5, opens the page's streams on dev-api with the caller and pipes them (streams.mjs): a
//     WebSocket's upgrade, which arrives as the listener's `upgrade` event and is vouched for by the
//     same front proxy check as a request, and an event stream, a GET whose answer runs on. Logged with
//     who, and counted in `/status`'s `streams`; as the reads and writes, a dev-api that does not answer
//     fails those streams alone, and readiness never asks it;
//   - since P1.3, passes the page's reads of dev-api through (a GET on devapis/proxy) with the caller,
//     as the event stream is passed (streams.mjs), so a page's every read reaches dev-api as the person.
//     Counted by status in `/status`'s `devApi.reads` beside C3's, and not logged one by one: a page
//     reads every few seconds.
//
// node:https is taken with process.getBuiltinModule for the reason x509.mjs gives.

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_GROUP_VERSION, UI_AGG_APISERVICE, UI_AGG_NAME, UI_AGG_NAMESPACE, UI_AGG_PORT, UI_AGG_SERVICE_PORT, UI_AGG_TLS_SECRET, UI_AGG_READY_PATH,
  UI_AGG_STATE_PATH,
} from './names.mjs';
import {
  UI_AGG_AUTH_NAMESPACE, UI_AGG_AUTH_CONFIGMAP, uiAggFrontProxyConfig, uiAggIdentity, uiAggRefusalMessage,
} from './front-proxy.mjs';
import { uiAggAnswer, uiAggStatus } from './documents.mjs';
import { uiAggCallerClient } from './impersonate.mjs';
import { uiAggScaleTarget, uiAggScale, UI_AGG_BODY_LIMIT } from './workspace-scale.mjs';
import { uiAggReadTarget, uiAggRead } from './workspace-reads.mjs';
import { uiAggDevApiTarget, uiAggDevApiWrite, uiAggDevApiRefusal } from './dev-api-writes.mjs';
import { uiAggKubeTarget, uiAggKubeWrite, UI_AGG_KUBE_BODY_LIMIT } from './kube-writes.mjs';
import {
  uiAggStreamTarget, uiAggStreamShown, uiAggStreamUpgrade, uiAggStreamGet, uiAggSocketAnswer,
} from './streams.mjs';
import {
  uiAggDnsNames, uiAggFromSecret, uiAggSecretData, uiAggTlsPlan, uiAggIssue, uiAggCaBundle, uiAggSameBundle, uiAggBundleTrusts, uiAggCertFacts,
} from './serving-cert.mjs';

const uiAggHttps = process.getBuiltinModule('node:https');

/**
 * How often a serving process looks again: the front proxy's settings, the Secret (renewed, or
 * replaced by the other pod of a roll) and the APIService's caBundle. Three GETs every ten minutes; a
 * certificate is renewed 60 days before it ends, so this is not what makes renewal timely, it is what
 * notices a change made by someone else.
 */
export const UI_AGG_TICK_MS = 10 * 60_000;
/** How often a process that is not serving yet tries again: its rights may land seconds after it starts. */
export const UI_AGG_RETRY_MS = 15_000;
/** A refusal for an untrusted certificate re-reads the front proxy's CA (it may have rotated), at most this often. */
const UI_AGG_REREAD_MS = 60_000;

/**
 * Whether a process should be routed to, and why not: serving TLS, with a certificate the APIService
 * trusts when there is one, and not stopping.
 */
export function uiAggReadiness({ serving, draining, trusted, lastError }) {
  if (draining) {
    return { ready: false, why: 'stopping' };
  }
  if (!serving) {
    return { ready: false, why: `not serving yet${ lastError ? `: ${ lastError }` : '' }` };
  }
  if (trusted === false) {
    return { ready: false, why: 'the APIService does not trust the CA this process serves from' };
  }

  return { ready: true, why: '' };
}

/**
 * A request's body as text, or null when it is longer than `limit`. A longer one is read to its end
 * and dropped rather than cut off, so the connection is still there to answer the 413 on. Rejects when
 * the connection breaks off.
 */
function uiAggReadBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= limit) {
        chunks.push(chunk);
      }
    });
    req.on('end', () => resolve(size > limit ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * The service. `kube(path, init)` is the apiserver client: it answers the parsed body, or throws an
 * Error carrying the HTTP `status`. `version` is the release whose source it runs (the source
 * ConfigMap's `version`), said in its status so the page can tell which release is serving.
 *
 * `apiserver`, `token` and `apiserverTls` are for the calls made as a caller (impersonate.mjs): the
 * apiserver's URL, a function that reads the pod's token, and what node:https needs to trust the
 * apiserver beyond NODE_EXTRA_CA_CERTS (only the tests set it).
 *
 * `devApi` is dev-api's client (dev-api.mjs's `uiAggDevApiClient`), asked only by the routes that read,
 * write or (since C5) open a stream through dev-api.
 * Without one those answer 503, as they do while dev-api is down.
 */
export function uiAggregator({
  kube, log = () => {}, port = UI_AGG_PORT, host = '0.0.0.0', namespace = UI_AGG_NAMESPACE, version = '', now = () => Date.now(),
  apiserver = 'https://kubernetes.default.svc', token = () => '', apiserverTls = {}, devApi = null,
}) {
  const dnsNames = uiAggDnsNames(namespace);
  const secretPath = `/api/v1/namespaces/${ namespace }/secrets/${ UI_AGG_TLS_SECRET }`;
  const apiServicePath = `/apis/apiregistration.k8s.io/v1/apiservices/${ UI_AGG_APISERVICE }`;
  const state = {
    frontProxy:   null,
    frontAt:      0,
    material:     null,
    bundle:       '',
    applied:      '',
    apiService:   { exists: null, trusted: null, patchedAt: 0 },
    answered:     0,
    refused:      {},
    lastRefusal:  null,
    renewed:      null,
    servingSince: 0,
    checkedAt:    0,
    lastError:    '',
    draining:     false,
    // Every call made as a caller, and every refusal to make one (impersonate.mjs). Counts and the
    // last write's what and answer; who is in the log, not here, since anyone in the pod network may
    // read /status.
    impersonated: {
      writes: 0, reads: 0, byStatus: {}, refused: {}, lastWrite: null,
    },
    // The reads answered from dev-api (C3), and since P1.3 those passed through, by status: a 503 here
    // is dev-api not answering.
    devApiReads:  {},
    // Every request to devapis/proxy (C4a), forwarded to dev-api or refused before it: counts by status
    // and the last one's what and answer; who is in the log.
    forwarded:    { writes: 0, byStatus: {}, lastWrite: null },
    // Every stream asked for (C5): by kind and by the status it was answered with (101 for a pipe),
    // how many are open now, and the last one's kind and answer; who is in the log.
    streams:      {
      opened: 0, open: 0, byKind: {}, byStatus: {}, last: null,
    },
  };
  let server = null;
  let running = null;
  let rereadAt = 0;

  const orNull = (path) => kube(path).catch((e) => {
    if (e?.status === 404) {
      return null;
    }
    throw e;
  });

  async function readFrontProxy() {
    const configMap = await kube(`/api/v1/namespaces/${ UI_AGG_AUTH_NAMESPACE }/configmaps/${ UI_AGG_AUTH_CONFIGMAP }`);
    const config = uiAggFrontProxyConfig(configMap?.data);

    if (!config) {
      throw new Error(`${ UI_AGG_AUTH_NAMESPACE }/${ UI_AGG_AUTH_CONFIGMAP } configures no front proxy (no requestheader-client-ca-file or username header)`);
    }
    state.frontProxy = config;
    state.frontAt = now();
  }

  /**
   * The Secret, made or renewed when it needs to be, and the APIService's caBundle brought to it.
   * Answers a warning to report, or ''.
   *
   * Two processes run this at once during a rolling update. The Secret is written with its
   * resourceVersion (or created), so one write wins and the other gets a 409, reads the winner's and
   * uses that. The caBundle is set to what the Secret says after it is written and before the new
   * certificate goes on the listener, so the apiserver is told about a new CA before it meets a
   * certificate from it. When the caBundle cannot be set, a listener already serving a certificate the
   * APIService trusts keeps it; one with nothing trusted to serve takes the new one and is not Ready.
   */
  async function syncTls() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const secret = await orNull(secretPath);
      const apiService = await orNull(apiServicePath);
      const trusted = apiService?.spec?.caBundle ? Buffer.from(apiService.spec.caBundle, 'base64').toString('utf8') : '';
      let material = uiAggFromSecret(secret);
      const plan = uiAggTlsPlan(material, now(), dnsNames);

      if (plan.action !== 'keep') {
        material = uiAggIssue(plan.action, material, now(), dnsNames, trusted);
        const body = {
          apiVersion: 'v1',
          kind:       'Secret',
          // An existing Secret keeps its type, which the apiserver will not change.
          type:       secret?.type || 'kubernetes.io/tls',
          metadata:   {
            ...(secret?.metadata || {}), namespace, name: UI_AGG_TLS_SECRET, labels: { ...(secret?.metadata?.labels || {}), app: UI_AGG_NAME },
          },
          data: uiAggSecretData(material),
        };

        try {
          await (secret ? kube(secretPath, { method: 'PUT', body: JSON.stringify(body) }) : kube(`/api/v1/namespaces/${ namespace }/secrets`, { method: 'POST', body: JSON.stringify(body) }));
        } catch (e) {
          if (e?.status === 409) {
            continue;
          }
          throw e;
        }
        state.renewed = { action: plan.action, why: plan.why, at: new Date(now()).toISOString() };
        log(`${ plan.why }, so a new ${ plan.action === 'ca' ? 'CA and serving certificate were' : 'serving certificate was' } written to ${ namespace }/${ UI_AGG_TLS_SECRET }`);
      }
      const bundle = uiAggCaBundle(material, now());

      state.apiService.exists = !!apiService;
      state.apiService.trusted = apiService ? true : null;
      if (apiService && !uiAggSameBundle(trusted, bundle)) {
        try {
          await kube(apiServicePath, { method: 'PATCH', body: JSON.stringify({ spec: { caBundle: Buffer.from(bundle, 'utf8').toString('base64') } }) });
          state.apiService.patchedAt = now();
          log(`the APIService ${ UI_AGG_APISERVICE }'s caBundle was brought to the CA in ${ UI_AGG_TLS_SECRET }`);
        } catch (e) {
          // Keep serving what the apiserver trusts, when that is what this process already serves;
          // the new certificate waits for a tick that can tell the APIService about it.
          if (server && state.material && uiAggBundleTrusts(trusted, state.material) && !uiAggBundleTrusts(trusted, material)) {
            return `could not set the APIService's caBundle, so the new certificate waits: ${ e?.message || e }`;
          }
          state.apiService.trusted = uiAggBundleTrusts(trusted, material);
          state.material = material;
          state.bundle = bundle;

          return `could not set the APIService's caBundle: ${ e?.message || e }`;
        }
      }
      state.material = material;
      state.bundle = bundle;

      return '';
    }
    throw new Error(`${ UI_AGG_TLS_SECRET } changed under this process three times in a row`);
  }

  /** The TLS context: the serving certificate, and the front proxy's CA as the only one client certificates may chain to. */
  function context() {
    return {
      key: state.material['tls.key'], cert: state.material['tls.crt'], ca: state.frontProxy.ca, minVersion: 'TLSv1.2',
    };
  }

  function readiness() {
    return uiAggReadiness({
      serving: !!server, draining: state.draining, trusted: state.apiService.trusted, lastError: state.lastError,
    });
  }

  function reply(res, status, body, type = 'application/json') {
    res.writeHead(status, { 'content-type': type });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  }

  /** What impersonate.mjs reports of each call: logged with who, what and the answer, and counted. */
  function noteCaller({
    identity, method, path, note, status, ms, refused,
  }) {
    const counts = state.impersonated;
    const who = identity?.user?.username || 'no one';
    const what = `${ method } ${ String(path || '').split('?')[0] }${ note ? ` (${ note })` : '' }`;

    if (refused) {
      counts.refused[refused] = (counts.refused[refused] || 0) + 1;
      log(`refused to act as ${ who }: ${ what }: ${ refused }`);

      return;
    }
    counts.byStatus[status] = (counts.byStatus[status] || 0) + 1;
    if (method === 'GET') {
      counts.reads += 1;

      return;
    }
    counts.writes += 1;
    counts.lastWrite = { what, status, at: new Date(now()).toISOString() };
    log(`as ${ who }: ${ what } answered ${ status } in ${ ms } ms`);
  }

  const asCaller = uiAggCallerClient({
    root: apiserver, token, tls: apiserverTls, onCall: noteCaller, now,
  });
  const adminCache = new Map();

  async function checkAdmin(identity) {
    const g = identity?.user?.groups || [];

    if (g.includes('system:masters')) {
      return true;
    }
    const u = String(identity?.user?.username || '').trim();

    if (!u) {
      return false;
    }
    const k = `${ u }\0${ g.join('\0') }`;
    const hit = adminCache.get(k);

    if (hit && hit.until > now()) {
      return hit.allowed;
    }
    const r = await asCaller(identity, {
      method: 'POST', path: '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews', body: { apiVersion: 'authorization.k8s.io/v1', kind: 'SelfSubjectAccessReview', spec: { resourceAttributes: { verb: '*', resource: '*' } } }, note: 'admin check',
    });
    const ok = r.status === 200 || r.status === 201;
    const allowed = ok && r.body?.status?.allowed === true;

    if (ok) {
      if (adminCache.size >= 256) {
        adminCache.delete(adminCache.keys().next().value);
      }
      adminCache.set(k, { allowed, until: now() + 60_000 });
    }

    return allowed;
  }

  /** A workspace's scale, for a caller the front proxy vouched for. Never rejects. */
  async function scaleRoute(req, res, url, target, identity) {
    try {
      const text = req.method === 'GET' ? '' : await uiAggReadBody(req, UI_AGG_BODY_LIMIT);

      if (text === null) {
        return reply(res, 413, uiAggStatus(413, 'RequestEntityTooLarge', `a workspace's scale is a few hundred bytes; this body is over ${ UI_AGG_BODY_LIMIT }`));
      }
      const answer = await uiAggScale({
        method: req.method, target, query: url.searchParams, contentType: req.headers['content-type'], text, identity, asCaller,
      });

      reply(res, answer.status, answer.body);
    } catch (e) {
      log(`a workspace's scale failed: ${ e?.message || e }`);
      if (!res.headersSent) {
        reply(res, 500, uiAggStatus(500, 'InternalError', String(e?.message || e)));
      }
    }
  }

  /** One of C4b's writes, made as a caller the front proxy vouched for. Never rejects. */
  async function kubeWriteRoute(req, res, url, target, identity) {
    try {
      const text = req.method === 'DELETE' ? '' : await uiAggReadBody(req, UI_AGG_KUBE_BODY_LIMIT);

      if (text === null) {
        return reply(res, 413, uiAggStatus(413, 'RequestEntityTooLarge', `${ target.resource } takes a body of at most ${ UI_AGG_KUBE_BODY_LIMIT } bytes`));
      }
      const answer = await uiAggKubeWrite({
        method: req.method, target, query: url.searchParams, contentType: req.headers['content-type'], text, identity, asCaller,
      });

      reply(res, answer.status, answer.body);
    } catch (e) {
      log(`a write of ${ target.resource } failed: ${ e?.message || e }`);
      if (!res.headersSent) {
        reply(res, 500, uiAggStatus(500, 'InternalError', String(e?.message || e)));
      }
    }
  }

  /** A read of the workspace list or the statuses, answered from dev-api. Never rejects. */
  async function readRoute(req, res, url, target, identity) {
    try {
      const answer = await uiAggRead({
        method: req.method, target, query: url.searchParams, identity, devApi, isAdmin: checkAdmin,
      });

      state.devApiReads[answer.status] = (state.devApiReads[answer.status] || 0) + 1;
      reply(res, answer.status, answer.body);
    } catch (e) {
      log(`a read of ${ target.resource } failed: ${ e?.message || e }`);
      if (!res.headersSent) {
        reply(res, 500, uiAggStatus(500, 'InternalError', String(e?.message || e)));
      }
    }
  }

  /** A write for dev-api, for a caller the front proxy vouched for: forwarded, logged and counted. Never rejects. */
  async function forwardRoute(req, res, url, target, identity) {
    const started = now();
    const what = `${ req.method } ${ target.path }`;
    let answer;

    try {
      answer = await uiAggDevApiWrite({
        method: req.method, target, search: url.search, type: req.headers['content-type'], reason: String(req.headers['x-dev-admin-reason'] || ''), from: req, identity, devApi,
      });
    } catch (e) {
      answer = { status: 500, body: uiAggStatus(500, 'InternalError', String(e?.message || e)) };
    }
    const counts = state.forwarded;

    counts.writes += 1;
    counts.byStatus[answer.status] = (counts.byStatus[answer.status] || 0) + 1;
    counts.lastWrite = { what, status: answer.status, at: new Date(now()).toISOString() };
    log(`for ${ identity.user.username }: ${ what } answered ${ answer.status } in ${ now() - started } ms`);
    if (!res.headersSent) {
      reply(res, answer.status, answer.text ?? answer.body, answer.type);
    }
  }

  /**
   * Who is calling, as the front proxy's certificate and headers say (front-proxy.mjs), counted: the
   * same check for a request and for a WebSocket's upgrade, which arrives on the same TLS connection.
   */
  function identify(req) {
    const peer = req.socket.getPeerCertificate?.() || {};
    const tls = {
      hasCertificate: Object.keys(peer).length > 0,
      authorized:     req.socket.authorized === true,
      commonName:     [].concat(peer?.subject?.CN || '')[0],
    };
    const identity = uiAggIdentity(tls, req.headersDistinct || {}, state.frontProxy);

    if (identity.refused) {
      state.refused[identity.refused] = (state.refused[identity.refused] || 0) + 1;
      state.lastRefusal = { why: identity.refused, at: new Date(now()).toISOString() };
      // The front proxy's CA may have been rotated since it was read: read it again, not too often.
      if (identity.refused === 'untrusted' && now() - rereadAt > UI_AGG_REREAD_MS) {
        rereadAt = now();
        readFrontProxy().then(listen).catch(() => {});
      }
    } else {
      state.answered += 1;
    }

    return identity;
  }

  /** One stream asked for, counted and logged with who (C5). */
  function noteStream(identity, target, status, started) {
    const counts = state.streams;

    counts.opened += 1;
    counts.byKind[target.kind] = (counts.byKind[target.kind] || 0) + 1;
    counts.byStatus[status] = (counts.byStatus[status] || 0) + 1;
    counts.last = { kind: target.kind, status, at: new Date(now()).toISOString() };
    log(`for ${ identity.user.username }: ${ target.kind } stream ${ uiAggStreamShown(target) } answered ${ status } in ${ now() - started } ms`);
  }

  /**
   * A WebSocket's upgrade: only a stream's path, for a caller the front proxy vouched for on this
   * connection, piped to dev-api (streams.mjs). Anything else is answered on the socket and closed.
   */
  function upgrade(req, socket, head) {
    socket.on('error', () => {});
    const started = now();
    const url = new URL(req.url || '/', 'https://ui-aggregator-api');
    const identity = identify(req);
    const target = identity.user ? uiAggStreamTarget(url.pathname) : null;

    if (!identity.user) {
      return uiAggSocketAnswer(socket, 401, uiAggStatus(401, 'Unauthorized', uiAggRefusalMessage(identity.refused)));
    }
    if (!target) {
      return uiAggSocketAnswer(socket, 404, uiAggStatus(404, 'NotFound', `${ url.pathname } is not a stream of ${ UI_AGG_GROUP_VERSION }`));
    }
    uiAggStreamUpgrade({
      req,
      socket,
      head,
      target,
      identity,
      devApi,
      onOpen: (closed) => {
        state.streams.open += 1;
        closed.then(() => {
          state.streams.open -= 1;
        });
      },
    }).then((status) => noteStream(identity, target, status, started), (e) => {
      log(`a ${ target.kind } stream failed: ${ e?.message || e }`);
      socket.destroy();
    });
  }

  function handle(req, res) {
    const url = new URL(req.url || '/', 'https://ui-aggregator-api');

    // The two paths anyone may read: neither carries a secret, and the kubelet and the apiserver's
    // service proxy present no client certificate.
    if (req.method === 'GET' && url.pathname === UI_AGG_READY_PATH) {
      const { ready, why } = readiness();

      return reply(res, ready ? 200 : 503, { ready, why });
    }
    if (req.method === 'GET' && url.pathname === UI_AGG_STATE_PATH) {
      return reply(res, 200, status());
    }
    const identity = identify(req);
    // The routes that act as the caller (this one, and C4b's writes below), entered only with an
    // identity the front proxy vouched for on this request; without one, their paths are a 401 below
    // like every other.
    const target = identity.user ? uiAggScaleTarget(url.pathname) : null;

    if (target) {
      scaleRoute(req, res, url, target, identity);

      return;
    }
    // The reads dev-api answers, entered the same way: only for someone the front proxy named.
    const read = identity.user ? uiAggReadTarget(url.pathname) : null;

    if (read) {
      readRoute(req, res, url, read, identity);

      return;
    }
    // The page's writes for dev-api, entered the same way, and since P1.3 its reads, passed through.
    const write = identity.user ? uiAggDevApiTarget(url.pathname) : null;

    if (write && req.method === 'GET') {
      uiAggStreamGet({
        req, res, target: write, search: url.search, identity, devApi, refusal: uiAggDevApiRefusal({ method: 'GET', target: write, devApi }),
      }).then((code) => {
        state.devApiReads[code] = (state.devApiReads[code] || 0) + 1;
      }, (e) => {
        log(`a read of ${ write.path } failed: ${ e?.message || e }`);
        res.destroy();
      });

      return;
    }
    if (write) {
      forwardRoute(req, res, url, write, identity);

      return;
    }
    // C4b's writes made as the caller, entered the same way.
    const change = identity.user ? uiAggKubeTarget(url.pathname) : null;

    if (change) {
      kubeWriteRoute(req, res, url, change, identity);

      return;
    }
    // C5's streams by a plain GET: an event stream, or the page asking whether a socket's road is here.
    const stream = identity.user ? uiAggStreamTarget(url.pathname) : null;

    if (stream) {
      const started = now();

      uiAggStreamGet({
        req, res, target: stream, search: url.search, identity, devApi,
      }).then((code) => noteStream(identity, stream, code, started), (e) => {
        log(`a ${ stream.kind } stream failed: ${ e?.message || e }`);
        res.destroy();
      });

      return;
    }
    const answer = uiAggAnswer({
      method: req.method, path: url.pathname, query: url.searchParams, accept: String(req.headers.accept || ''), identity,
    });

    reply(res, answer.status, answer.body);
  }

  /** Start listening, or put a changed certificate or front proxy CA on the listener that is there. */
  async function listen() {
    if (!state.frontProxy || !state.material) {
      return;
    }
    const applied = `${ state.material['tls.crt'] }${ state.frontProxy.ca }`;

    if (server) {
      if (applied !== state.applied) {
        server.setSecureContext(context());
        state.applied = applied;
      }

      return;
    }
    // Every client is asked for a certificate and none is turned away in the handshake: a request
    // without the front proxy's is answered with a 401 that says why, which a person can read.
    const created = uiAggHttps.createServer({ ...context(), requestCert: true, rejectUnauthorized: false }, handle);

    await new Promise((resolve, reject) => {
      created.once('error', reject);
      created.listen(port, host, () => {
        created.off('error', reject);
        resolve();
      });
    });
    created.on('error', (e) => log(`listener error: ${ e?.message || e }`));
    created.on('upgrade', upgrade);
    server = created;
    state.applied = applied;
    state.servingSince = now();
    log(`serving ${ UI_AGG_GROUP }/${ UI_AGG_VERSION } on :${ server.address().port }`);
  }

  async function run() {
    try {
      await readFrontProxy();
      const warning = await syncTls();

      await listen();
      state.lastError = warning;
      if (warning) {
        log(warning);
      }
    } catch (e) {
      state.lastError = String(e?.message || e);
      log(state.lastError);
    } finally {
      state.checkedAt = now();
    }
  }

  /** One look at everything, shared by concurrent callers. Never rejects. */
  function tick() {
    if (!running) {
      running = run().finally(() => {
        running = null;
      });
    }

    return running;
  }

  /** When the next look is due: soon while not serving, else on the slow clock. */
  function nextTickMs() {
    return server ? UI_AGG_TICK_MS : UI_AGG_RETRY_MS;
  }

  /** Stop being Ready, so the endpoint is taken out of the Service while this keeps answering. */
  function drain() {
    state.draining = true;
  }

  async function stop() {
    const was = server;

    server = null;
    state.applied = '';
    if (was) {
      await new Promise((resolve) => was.close(() => resolve()));
    }
  }

  /**
   * The state, at `/status` and in the tests. `caBundle` is the CA certificate (base64 of the PEM, as
   * an APIService carries it), which is public; no key is ever in it.
   */
  function status() {
    const material = state.material || {};

    return {
      group:        UI_AGG_GROUP,
      version:      UI_AGG_VERSION,
      release:      version,
      ...readiness(),
      serving:      !!server,
      servingSince: state.servingSince ? new Date(state.servingSince).toISOString() : '',
      apiService:   { name: UI_AGG_APISERVICE, ...state.apiService },
      service:      `${ namespace }/${ UI_AGG_NAME }:${ UI_AGG_SERVICE_PORT }`,
      port:         server ? server.address().port : port,
      caBundle:     server ? Buffer.from(state.bundle, 'utf8').toString('base64') : '',
      ca:           uiAggCertFacts(material['ca.crt']),
      previousCa:   uiAggCertFacts(material['ca-previous.crt']),
      certificate:  uiAggCertFacts(material['tls.crt']),
      renewed:      state.renewed,
      frontProxy:   state.frontProxy ? { allowedNames: state.frontProxy.allowedNames, readAt: new Date(state.frontAt).toISOString() } : null,
      answered:     state.answered,
      refused:      state.refused,
      impersonated: state.impersonated,
      devApi:       devApi ? { ...devApi.report(), reads: state.devApiReads } : null,
      forwarded:    state.forwarded,
      streams:      state.streams,
      lastRefusal:  state.lastRefusal,
      checkedAt:    state.checkedAt ? new Date(state.checkedAt).toISOString() : '',
      lastError:    state.lastError,
    };
  }

  return {
    tick, nextTickMs, drain, stop, status, handle,
  };
}
