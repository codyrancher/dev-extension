// ui-aggregator-api, step C1: a Kubernetes aggregated API that knows who is calling, served from
// dev-api's process on a listener of its own.
//
// The owner's partition (docs/data-model/refactor-plan.md): ui-aggregator-api becomes the only thing
// the extension talks to for extension-specific actions, registered as an APIService so the apiserver
// authenticates the person and forwards who they are. It runs in dev-api's process as a separate
// module with a hard boundary: it is handed what it may use and nothing else. In C1 that is `kube`
// (dev-api's apiserver client, so its calls are counted with dev-api's own in GET /system/calls) and
// `log`; it reads none of dev-api's stores and dev-api reads none of its state but through `status`.
// When later steps move the page's calls here, what it needs from dev-api is added as an interface
// handed in the same way, never as a reach into dev-api's variables.
//
// What it does:
//   - waits until it is installed on this cluster: the page creates the `ui-aggregator-api` Service
//     (only on `local`, where the page's calls go), and until that exists nothing is made or served;
//   - reads the front proxy's CA and header names (front-proxy.mjs) and keeps its CA and serving
//     certificate (serving-cert.mjs), and the APIService's caBundle in step with them;
//   - listens with HTTPS on UI_AGG_PORT, asking every client for a certificate and trusting only the
//     front proxy's CA for it, and answers documents.mjs's documents to the callers it vouches for;
//   - says all of that to dev-api's GET /system/ui-aggregator-api, which is what the page reads before
//     it creates the APIService, so the APIService never exists before something serves it.
//
// node:https is taken with process.getBuiltinModule for the reason x509.mjs gives.

import {
  UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_APISERVICE, UI_AGG_NAME, UI_AGG_NAMESPACE, UI_AGG_PORT, UI_AGG_SERVICE_PORT, UI_AGG_TLS_SECRET,
} from './names.mjs';
import {
  UI_AGG_AUTH_NAMESPACE, UI_AGG_AUTH_CONFIGMAP, uiAggFrontProxyConfig, uiAggIdentity,
} from './front-proxy.mjs';
import { uiAggAnswer } from './documents.mjs';
import {
  uiAggDnsNames, uiAggFromSecret, uiAggSecretData, uiAggTlsPlan, uiAggIssue, uiAggCaBundle, uiAggSameBundle, uiAggBundleTrusts, uiAggCertFacts,
} from './serving-cert.mjs';

const uiAggHttps = process.getBuiltinModule('node:https');

/**
 * How often it looks again: the Service (installed or removed), the front proxy's settings, the
 * Secret (renewed, or replaced by the other pod of a roll) and the APIService's caBundle. Three or four
 * GETs every ten minutes; a certificate is renewed 60 days before it ends, so this is not what makes
 * renewal timely, it is what notices a change made by someone else.
 */
export const UI_AGG_TICK_MS = 10 * 60_000;
/** A refusal for an untrusted certificate re-reads the front proxy's CA (it may have rotated), at most this often. */
const UI_AGG_REREAD_MS = 60_000;
/** A page asking for the state of a module that is not serving runs a tick first, at most this often. */
const UI_AGG_ASK_TICK_MS = 10_000;

/**
 * The module. `kube(path, init)` is the apiserver client: it answers the parsed body, or throws an
 * Error carrying the HTTP `status`. Nothing listens until `tick` finds the module installed.
 */
export function uiAggregator({
  kube, log = () => {}, port = UI_AGG_PORT, host = '0.0.0.0', namespace = UI_AGG_NAMESPACE, now = () => Date.now(),
}) {
  const dnsNames = uiAggDnsNames(namespace);
  const secretPath = `/api/v1/namespaces/${ namespace }/secrets/${ UI_AGG_TLS_SECRET }`;
  const apiServicePath = `/apis/apiregistration.k8s.io/v1/apiservices/${ UI_AGG_APISERVICE }`;
  const state = {
    installed:  null,
    frontProxy: null,
    frontAt:    0,
    material:   null,
    bundle:     '',
    applied:    '',
    apiService: { exists: null, trusted: null, patchedAt: 0 },
    answered:   0,
    refused:    {},
    lastRefusal: null,
    renewed:    null,
    servingSince: 0,
    checkedAt:  0,
    lastError:  '',
    errorAt:    0,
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
   *
   * Two processes run this at once during a rolling update. The Secret is written with its
   * resourceVersion (or created), so one write wins and the other gets a 409, reads the winner's and
   * uses that. The caBundle is set to what the Secret says after it is written and before the new
   * certificate goes on the listener, so the apiserver is told about a new CA before it meets a
   * certificate from it. When the caBundle cannot be set, a listener already serving a certificate the
   * APIService trusts keeps it; one with nothing trusted to serve takes the new one, as nothing better
   * is possible.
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
        state.renewed = { action: plan.action, why: plan.why, at: now() };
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
          // Said, and the listener still starts: a module that cannot set the caBundle (its role not
          // yet written, say) can still serve a bundle the page set from this module's answer.
          state.apiService.trusted = uiAggBundleTrusts(trusted, material);
          // Keep serving what the apiserver trusts, when that is what this process already serves;
          // the new certificate waits for a tick that can tell the APIService about it.
          if (!state.apiService.trusted && server && state.material && uiAggBundleTrusts(trusted, state.material)) {
            return `could not set the APIService's caBundle, so the new certificate waits: ${ e?.message || e }`;
          }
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

  function handle(req, res) {
    const peer = req.socket.getPeerCertificate?.() || {};
    const tls = {
      hasCertificate: Object.keys(peer).length > 0,
      authorized:     req.socket.authorized === true,
      commonName:     [].concat(peer?.subject?.CN || '')[0],
    };
    const identity = uiAggIdentity(tls, req.headersDistinct || {}, state.frontProxy);

    if (identity.refused) {
      state.refused[identity.refused] = (state.refused[identity.refused] || 0) + 1;
      state.lastRefusal = { why: identity.refused, at: new Date(now()).toISOString(), path: String(req.url || '').split('?')[0] };
      // The front proxy's CA may have been rotated since it was read: read it again, not too often.
      if (identity.refused === 'untrusted' && now() - rereadAt > UI_AGG_REREAD_MS) {
        rereadAt = now();
        readFrontProxy().then(listen).catch(() => {});
      }
    } else {
      state.answered += 1;
    }
    const url = new URL(req.url || '/', 'https://ui-aggregator-api');
    const answer = uiAggAnswer({
      method: req.method, path: url.pathname, query: url.searchParams, accept: String(req.headers.accept || ''), identity,
    });

    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer.body));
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
    server = created;
    state.applied = applied;
    state.servingSince = now();
    log(`serving ${ UI_AGG_GROUP }/${ UI_AGG_VERSION } on :${ server.address().port }`);
  }

  async function stop() {
    const was = server;

    server = null;
    state.applied = '';
    if (was) {
      await new Promise((resolve) => was.close(() => resolve()));
      log('stopped: the Service is gone');
    }
  }

  async function run() {
    try {
      const service = await orNull(`/api/v1/namespaces/${ namespace }/services/${ UI_AGG_NAME }`);

      state.installed = !!service;
      if (!service) {
        await stop();

        return;
      }
      await readFrontProxy();
      const warning = await syncTls();

      await listen();
      state.lastError = warning;
      if (warning) {
        state.errorAt = now();
        log(warning);
      }
    } catch (e) {
      state.lastError = String(e?.message || e);
      state.errorAt = now();
      log(state.lastError);
    } finally {
      state.checkedAt = now();
    }
  }

  /** One look at everything, shared by concurrent callers. */
  function tick() {
    if (!running) {
      running = run().finally(() => {
        running = null;
      });
    }

    return running;
  }

  /**
   * The module's state, for dev-api's GET /system/ui-aggregator-api. `caBundle` is the CA certificate
   * (base64 of the PEM, as an APIService carries it), which is public; no key is ever in this answer.
   * With `ensure`, a module that is not serving looks again first, so the page that has just created
   * the Service is answered by a module that has noticed it.
   */
  async function status({ ensure = false } = {}) {
    if (ensure && !server && now() - state.checkedAt > UI_AGG_ASK_TICK_MS) {
      let timer;

      // At most eight seconds, so the page's install is answered within its own timeout either way.
      await Promise.race([tick(), new Promise((resolve) => {
        timer = setTimeout(resolve, 8000);
      })]);
      clearTimeout(timer);
    }
    const material = state.material || {};

    return {
      group:        UI_AGG_GROUP,
      version:      UI_AGG_VERSION,
      apiService:   { name: UI_AGG_APISERVICE, ...state.apiService },
      service:      `${ namespace }/${ UI_AGG_NAME }:${ UI_AGG_SERVICE_PORT }`,
      port:         server ? server.address().port : port,
      installed:    state.installed,
      serving:      !!server,
      servingSince: state.servingSince ? new Date(state.servingSince).toISOString() : '',
      caBundle:     server ? Buffer.from(state.bundle, 'utf8').toString('base64') : '',
      ca:           uiAggCertFacts(material['ca.crt']),
      previousCa:   uiAggCertFacts(material['ca-previous.crt']),
      certificate:  uiAggCertFacts(material['tls.crt']),
      renewed:      state.renewed,
      frontProxy:   state.frontProxy ? { allowedNames: state.frontProxy.allowedNames, readAt: new Date(state.frontAt).toISOString() } : null,
      answered:     state.answered,
      refused:      state.refused,
      lastRefusal:  state.lastRefusal,
      checkedAt:    state.checkedAt ? new Date(state.checkedAt).toISOString() : '',
      lastError:    state.lastError,
    };
  }

  return {
    tick, status, stop, handle,
  };
}
