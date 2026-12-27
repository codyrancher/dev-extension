// The installers of a tree, run over a fake Steve: what live dev's Phase 5a built to show that the release pin changes
// nothing but what it is meant to (tests/livedev-phase5a.test.mjs), shared since Phase 5c, whose pinned tab writes over a
// later release's stamps (tests/livedev-phase5c.test.mjs). api.ts's ensureSourceConfigMap, ensureVersioned and
// ensureUiAggregatorApi with what they call, ensure.ts whole, pod.ts's createIfAbsent and apps.ts's ensureDefaultApp,
// cut out of the sources they are given and run as one module. Not a test file itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { UI_AGG_APISERVICE } from '../ui-aggregator-api/names.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** This tree's release, which the installers run as. */
export const OURS = JSON.parse(read('package.json')).version;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-installers-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));

/** A function of a TypeScript source, cut out whole and its types taken out. */
export function fnFrom(src, name) {
  const at = src.search(new RegExp(`^(?:export )?(?:async )?function ${ name }\\(`, 'm'));

  assert.ok(at >= 0, name);

  return stripTypeScriptTypes(src.slice(at, src.indexOf('\n}\n', at) + 3));
}
const url = (file) => pathToFileURL(path.join(PKG, file)).href;

/**
 * The installers of one tree as a module: api.ts's ensureSourceConfigMap, ensureVersioned and ensureUiAggregatorApi
 * with what they call, ensure.ts whole, pod.ts's createIfAbsent and apps.ts's ensureDefaultApp, over a devFetch that
 * is the fake cluster and stubs for what is not about versions (the App bodies, the CRDs). The pin's reader is this
 * tree's own where it has one.
 */
export function installersOf({ api, ensure, apps }) {
  const pod = read('pod.ts');
  const pinned = api.includes('export async function installPinned(');
  const pinBlock = pinned ? stripTypeScriptTypes(api.slice(api.indexOf('let releasePinRead'), api.indexOf('}));\n', api.indexOf('setReleasePinProbe(() => ({')) + 4)) : '';
  const ensureTs = stripTypeScriptTypes(ensure).replace(/^import [^;]*? from '\.\/[^']+';\n/gms, '');

  return [
    `import { uiAggregatorObjects, uiAggMerge, UI_AGG_OWNED, UI_AGG_AUTH_READER, UI_AGG_AGGREGATE_LABEL } from '${ url('ui-aggregator-install.mjs') }';`,
    `import { UI_AGG_NAME, UI_AGG_APISERVICE, UI_AGG_CALLERS, UI_AGG_GROUP, UI_AGG_SERVICE_PORT, UI_AGG_STATE_PATH, UI_AGG_SCALERS, UI_AGG_READERS, UI_AGG_WRITERS, UI_AGG_KUBE_WRITERS, UI_AGG_STREAMERS } from '${ url('ui-aggregator-api/names.mjs') }';`,
    `import { RELEASE_PIN_NAMESPACE, RELEASE_PIN_NAME, releasePinOf, releasePinUnread, releasePinStops, releasePinLine, releasePinHere, releaseRecordRecentlyAbsent, noteReleaseRecordAbsent } from '${ url('release-pin.mjs') }';`,
    // Since the overload release: what our pods ask of the node.
    `import { SERVICE_LOOK_MS, SERVICE_READINESS, SERVICE_REQUESTS, SERVICE_REQUESTS_ANNOTATION, podWaitsForRoom, serviceAsksInFull, serviceRequestNext, serviceRequestsOf, serviceRequestsRecord, serviceRoom } from '${ url('service-requests.mjs') }';`,
    'let nodeRoomRead = null;',
    'const T = globalThis.__p5a;',
    // Retries far off are counted, not run; the CRDs' short waits are run at once.
    'const setTimeout = (fn, ms) => { T.timers.push(ms); if (ms <= 2000) { Promise.resolve().then(fn); } return 0; };',
    'const CHANNEL = \'stable\';',
    'const DEFAULT_CLUSTER = \'local\';',
    'let BASE = \'/k8s/clusters/local\';',
    'function activeBase() { return BASE; }',
    'const AGENT_BASE = \'/k8s/clusters/local\';',
    `const OUR_VERSION = '${ OURS }';`,
    'const VERSION_LABEL = \'dev.rancher.io/version\';',
    'const DEV_SYSTEM_NAMESPACE = \'dev-system\';',
    'const RESTART_ANNOTATION = \'dev.rancher.io/restarted-at\';',
    // Since multi-user phase 2's N=15: the release a pod template was rolled onto, and the sources this load holds.
    'const SOURCE_ANNOTATION = \'dev.rancher.io/source-version\';',
    'const sourcesHeld = new Set();',
    // What a roll that landed tells Settings (install-state.ts): not about versions.
    'function markInstallWriting(name) { T.said.push([\'writing\', name]); }',
    'function verifyInstallNow() {}',
    'const UI_AGG_SERVER = \'the aggregator, as shipped\';',
    'const UI_AGG_RETRY_S = [20, 40, 80, 160];',
    'let uiAggRetries = 0;',
    'let uiAggPending = null; let uiAggTimer = null; let uiAggAsking = false;',
    'const installFailures = new Map();',
    'async function devFetch(path, init = {}) { return T.fetch(path, init); }',
    'function note(scope, what) { T.said.push([\'note\', scope, what]); }',
    'const log = { record(entry) { T.said.push([\'record\', entry.source, entry.detail]); } };',
    'function setReleasePinProbe(probe) { T.probe = probe; }',
    // apps.ts's world, but for the Apps' own bodies and the CRDs, which are not about versions.
    'const APP = \'appsplus.io.app\';',
    'function appsPlusAvailable(store) { return store.available; }',
    'async function ensureAppsPlusCrds() { T.writes.push(\'crds\'); return true; }',
    'const appBody = (name) => () => ({ apiVersion: \'appsplus.io/v1alpha1\', kind: \'App\', metadata: { name, annotations: {} }, spec: { description: name, templates: [{ name: \'a.yaml\', content: name }] } });',
    'const rancherWorkspaceApp = appBody(\'rancher-dev\'); const dashboardPreviewApp = appBody(\'dashboard-preview\'); const devBrowserApp = appBody(\'dev-browser\');',
    'const rancherSingleApp = appBody(\'rancher-single\'); const rancherShareApp = appBody(\'rancher-share\'); const rancherMasterApp = appBody(\'rancher-master\'); const labVpnApp = appBody(\'lab-vpn\');',
    'const lteApps = () => [appBody(\'lte-workspace\')(), appBody(\'lte-tool\')()];',
    'const DEFINITION_ANNOTATION = \'dev.rancher.io/definition\'; const DEFINITION_ANNOTATION_V2 = \'dev.rancher.io/definition-v2\'; const DEFINITION_ANNOTATION_V3 = \'dev.rancher.io/definition-v3\'; const DEFINITION_ANNOTATION_V4 = \'dev.rancher.io/definition-v4\';',
    'const LEGACY_FINGERPRINTS = {}; const LEGACY_FINGERPRINTS_V2 = {}; const LEGACY_FINGERPRINTS_V3 = {}; const LEGACY_FINGERPRINTS_V4 = {};',
    'const DEFINITION_STAMP = \'dev.rancher.io/definition-stamp\';',
    `function extensionVersion() { return '${ OURS }'; }`,
    ...['clusterBase', 'laterThan', 'noteInstall', 'installProblems', 'ensure', 'ensureDevNamespace', 'rollDeployment', 'ensureSourceConfigMap', 'ensureVersioned', 'ensureUiAggregatorApi', 'ensureUiAggregatorApiService'].map((name) => fnFrom(api, name)),
    // A tree from before N=15's fix, or from before the overload release, has none of these.
    ...['sourceKey', 'rollOntoSource', 'sourceAnnotations', 'nodeRoom', 'serviceContainer', 'requestNext', 'waitsForRoom', 'requestInBody', 'patchContainer', 'lookForRoom', 'fitDeployment'].filter((name) => api.includes(`function ${ name }(`)).map((name) => fnFrom(api, name)),
    pinBlock,
    ...['objectPath', 'objectExists', 'createIfAbsent'].map((name) => fnFrom(pod, name)),
    ensureTs,
    ...['ensureDefaultApp', 'ownRancherDefaults', 'ownServerUrl', 'shouldRewrite', 'olderThan', 'definitionVersion'].map((name) => fnFrom(apps, name)),
    'T.fns = { ensureSourceConfigMap, ensureUiAggregatorApi, ensureCurrent, ensureDefaultApp, installProblems, releasePin: typeof releasePin === \'function\' ? releasePin : null, pinnedInstalls: typeof pinnedInstalls === \'function\' ? pinnedInstalls : null, rollOntoSource: typeof rollOntoSource === \'function\' ? rollOntoSource : null };',
  ].join('\n');
}

const variants = {};

export function variantFile(name, sources) {
  if (!variants[name]) {
    variants[name] = path.join(scratch, `installers-${ name }.mjs`);
    fs.writeFileSync(variants[name], installersOf(sources));
  }

  return variants[name];
}

export const clone = (o) => JSON.parse(JSON.stringify(o));
export const VL = 'dev.rancher.io/version';
export const K = '/k8s/clusters/local';
export const STATUS = /^\/k8s\/clusters\/local\/api\/v1\/namespaces\/dev-system\/services\/https:[^/]+\/proxy/;
export const PIN_PATH = `${ K }/v1/configmaps/dev-system/dev-release`;
// The time a roll stamps on the pod template: the one thing two runs cannot agree on, and nothing to do with versions.
export const normal = (text) => String(text).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<now>');

/** A fake cluster through Steve: GET (and its slim read), POST into a collection, PUT and PATCH; every request kept. */
export function cluster(objects, pin) {
  const state = new Map(Object.entries(clone(objects)));
  let rv = 100;
  const fail = (status) => Object.assign(new Error(`HTTP ${ status }`), { status });

  return {
    state,
    fetch(T, full, init) {
      const method = String(init.method || 'GET').toUpperCase();
      const [p, query = ''] = full.split('?');

      if (method === 'GET') {
        T.reads.push(normal(full));
        if (p === PIN_PATH) {
          if (pin === undefined || pin === null) {
            throw fail(404);
          }
          if (pin === 'unreadable') {
            throw fail(403);
          }

          return { data: { pin } };
        }
        if (STATUS.test(p)) {
          return {
            ready: true, caBundle: 'Q0E=', release: OURS, why: '',
          };
        }
        if (!state.has(p)) {
          throw fail(404);
        }
        const got = clone(state.get(p));

        if (/exclude=data/.test(query)) {
          delete got.data;
          delete got.metadata.annotations;
        }

        return got;
      }
      const body = init.body ? JSON.parse(init.body) : null;

      T.writes.push(normal(`${ method } ${ full } ${ init.body || '' }`));
      if (method === 'POST') {
        const meta = body?.metadata || {};
        const at = meta.namespace ? `${ p }/${ meta.namespace }/${ meta.name }` : `${ p }/${ meta.name }`;

        if (state.has(at)) {
          throw fail(409);
        }
        state.set(at, { ...body, metadata: { ...meta, resourceVersion: String(++rv) } });

        return state.get(at);
      }
      if (!state.has(p)) {
        throw fail(404);
      }
      if (method === 'PUT') {
        state.set(p, { ...body, metadata: { ...body.metadata, resourceVersion: String(++rv) } });
      }

      return state.get(p);
    },
  };
}

/** The agent's install steps as agent.ts shapes them: a source and a Deployment ordered by version, a Service by fingerprint only, a namespace created once. */
export function agentSteps(version, fingerprint) {
  const step = (id, type, name, metadata, extra = {}) => ({
    id, label: `${ type } ${ name }`, description: id, type, uiType: type, namespace: type === 'namespaces' ? undefined : 'dev-agents', name, body: () => ({ apiVersion: 'v1', kind: id, metadata: { ...(type === 'namespaces' ? {} : { namespace: 'dev-agents' }), name, ...clone(metadata) }, ...extra }),
  });
  const note = { 'barn.rancher.io/source-version': fingerprint };

  return [
    step('namespace', 'namespaces', 'dev-agents', {}),
    step('agent-source', 'configmaps', 'dev-agent', { labels: { app: 'dev-agent', [VL]: version }, annotations: note }, { data: { 'boot.sh': fingerprint } }),
    step('agent-deployment', 'apps.deployments', 'dev-agent', { labels: { app: 'dev-agent', [VL]: version }, annotations: note }, { spec: { replicas: 1 } }),
    step('agents-api-service', 'services', 'agents-api', { labels: { app: 'dev-agent' }, annotations: note }, { spec: { ports: [] } }),
  ];
}

/** A page load's installers, in the order the page runs them, against `world`; what went on the wire. */
export async function load(file, world, { pin, available = true, run } = {}) {
  const T = {
    reads: [], writes: [], timers: [], said: [], probe: null,
  };
  const fake = cluster(world, pin);

  T.fetch = (p, init) => fake.fetch(T, p, init);
  globalThis.__p5a = T;
  await import(`${ pathToFileURL(file).href }?run=${ run }`);
  const fns = T.fns;
  const store = {
    available,
    async dispatch(action, arg) {
      if (action === 'management/findAll') {
        return [...fake.state.entries()].filter(([k]) => k.startsWith('app:')).map(([k, v]) => ({
          ...clone(v),
          async save() {
            T.writes.push(normal(`save ${ k } ${ JSON.stringify({ ...this, save: undefined }) }`));
          },
        }));
      }
      if (action === 'management/create') {
        return {
          ...clone(arg),
          async save() {
            T.writes.push(normal(`create ${ arg.metadata.name } ${ JSON.stringify({ ...this, save: undefined }) }`));
          },
        };
      }

      return null;
    },
  };

  await fns.ensureSourceConfigMap(K, 'dev-system', 'external-services-api', { app: 'external-services-api' }, { 'server.mjs': 'ext source', version: OURS });
  await fns.ensureSourceConfigMap(K, 'dev-system', 'dev-api', { app: 'dev-api' }, { 'server.mjs': 'loader', 'server.mjs.gz.b64': 'payload', version: OURS });
  await fns.ensureUiAggregatorApi();
  await fns.ensureCurrent(agentSteps(OURS, 'fp-ours'));
  await fns.ensureDefaultApp(store);

  return {
    T, fns, state: fake.state,
  };
}

/** A cluster every source, role, Service, APIService, agent object and App of which a release `version` stamped. */
export function stampedBy(version) {
  const meta = (namespace, name, extra = {}) => ({
    ...(namespace ? { namespace } : {}), name, resourceVersion: '7', labels: { [VL]: version }, ...extra,
  });
  const world = {};
  const source = (name) => {
    world[`${ K }/v1/configmaps/dev-system/${ name }`] = {
      metadata: meta('dev-system', name, { annotations: { 'kubectl.kubernetes.io/last-applied-configuration': '{}' } }), data: { 'server.mjs': `${ name } of ${ version }`, version },
    };
  };

  ['dev-api', 'external-services-api', 'ui-aggregator-api'].forEach(source);
  world[`${ K }/v1/rbac.authorization.k8s.io.roles/dev-system/ui-aggregator-api`] = { metadata: meta('dev-system', 'ui-aggregator-api'), rules: [{ verbs: ['get'], resources: [version] }] };
  world[`${ K }/v1/services/dev-system/ui-aggregator-api`] = { metadata: meta('dev-system', 'ui-aggregator-api'), spec: { type: 'ClusterIP', ports: [] } };
  world[`${ K }/v1/apiregistration.k8s.io.apiservices/${ UI_AGG_APISERVICE }`] = { metadata: meta(null, UI_AGG_APISERVICE), spec: { caBundle: 'Q0E=' } };
  for (const step of agentSteps(version, `fp-${ version }`)) {
    const body = step.body();

    world[step.namespace ? `${ K }/v1/${ step.type }/${ step.namespace }/${ step.name }` : `${ K }/v1/${ step.type }/${ step.name }`] = { ...body, metadata: { ...body.metadata, resourceVersion: '7' } };
  }
  for (const name of ['rancher-dev', 'lte-workspace']) {
    world[`app:${ name }`] = {
      type: 'appsplus.io.app', metadata: { name, annotations: { 'dev.rancher.io/definition-stamp': `${ version }|older` } }, spec: { description: 'as it was' },
    };
  }

  return world;
}
