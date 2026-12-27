// A refused roll deleted every pod in dev-system (multi-user phase 2, N=16, phase2-checks.md "the roll's fallback").
// When the Deployment PATCH failed, rollDeployment deleted what `/v1/pods/<ns>?labelSelector=app=<name>` answered, and
// Steve ignores labelSelector: it answers with the whole namespace, so a page sent a DELETE for every service's pod and
// for the shared browser's. Now a refused roll deletes nothing (the next page finishes it, rollOntoSource), and the one
// other pod replacement, the certificate controller's, lists through the Kubernetes API and deletes only pods its
// selector picks, or none. The fakes below answer every pod list with the whole namespace, whatever it asks for.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-roll-fallback-'));
const K = '/k8s/clusters/local';
const SOURCE = 'dev.rancher.io/source-version';

/** One top-level function of a file, by its head. */
function fnOf(text, head) {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf('\n}\n', at) + 3);
}

const pod = (namespace, name, labels) => ({ metadata: { namespace, name, ...(labels ? { labels } : {}) } });

/** Every pod the two namespaces hold: the services', the shared browser with its GitHub login, and one with no labels. */
const PODS = [
  pod('dev-system', 'dev-api-7d9f-abcde', { app: 'dev-api', 'pod-template-hash': '7d9f' }),
  pod('dev-system', 'external-services-api-5f6-fghij', { app: 'external-services-api' }),
  pod('dev-system', 'ui-aggregator-api-6c7-klmno', { app: 'ui-aggregator-api' }),
  pod('dev-system', 'github-browser-0', { app: 'github-browser' }),
  pod('dev-system', 'loose'),
  pod('dev-certs', 'dev-certs-8b9-pqrst', { app: 'dev-certs', 'pod-template-hash': '8b9' }),
  pod('dev-certs', 'cm-acme-http-solver-uvwxy', { app: 'acme-solver' }),
  pod('dev-certs', 'unlabeled'),
];

/**
 * A fake Steve and Kubernetes API. Every pod list answers with the whole namespace, whatever its selector says (Steve's
 * `/v1/pods` does; the Kubernetes API does not, which `honors` gives it). `patch` is the PATCH's answer: 'ok', a status,
 * or 'network' for no answer at all.
 */
function world({ patch = 'ok', honors = false, objects = {}, held = [] } = {}) {
  const T = {
    reads: [], writes: [], notes: [], held, state: structuredClone(objects),
  };
  const fail = (status) => Object.assign(new Error(`HTTP ${ status }`), status ? { status } : {});

  T.fetch = async(url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const [p, query = ''] = url.split('?');

    if (method === 'GET') {
      T.reads.push(url);
      const steve = /\/v1\/pods\/([^/]+)$/.exec(p);
      const kube = /\/api\/v1\/namespaces\/([^/]+)\/pods$/.exec(p);

      if (steve || kube) {
        const selector = new URLSearchParams(query).get('labelSelector') || '';
        const picks = (x) => !honors || selector.split(',').every((kv) => x.metadata.labels?.[kv.split('=')[0]] === kv.split('=')[1]);
        const pods = structuredClone(PODS.filter((x) => x.metadata.namespace === (steve || kube)[1] && picks(x)));

        return steve ? { data: pods } : { items: pods };
      }
      if (T.state[p]) {
        return structuredClone(T.state[p]);
      }
      throw fail(404);
    }
    T.writes.push(`${ method } ${ url }`);
    if (method === 'PATCH') {
      if (patch !== 'ok') {
        throw fail(patch === 'network' ? 0 : patch);
      }
      const annotations = JSON.parse(init.body).spec?.template?.metadata?.annotations;

      if (T.state[p] && annotations) {
        const template = T.state[p].spec.template;

        template.metadata = { ...template.metadata, annotations: { ...template.metadata?.annotations, ...annotations } };
      }
    }

    return {};
  };
  globalThis.rf = T;

  return T;
}

const deleted = (T) => T.writes.filter((w) => w.startsWith('DELETE ')).map((w) => w.split('/').pop());

/** rollDeployment and rollOntoSource as api.ts has them, over `globalThis.rf`. */
async function rolls() {
  const api = read('api-bootstrap.ts');
  const file = path.join(dir, `roll-${ Math.random() }.ts`);

  fs.writeFileSync(file, [
    `import { SERVICE_LOOK_MS, SERVICE_READINESS, SERVICE_REQUESTS, SERVICE_REQUESTS_ANNOTATION, podWaitsForRoom, serviceAsksInFull, serviceRequestNext, serviceRequestsOf, serviceRequestsRecord, serviceRoom } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'service-requests.mjs')).href) };`,
    'type Json = any;',
    'let nodeRoomRead: any = null;',
    'const noteInstall = () => undefined;',
    'const T = () => (globalThis as any).rf;',
    `const BASE = ${ JSON.stringify(K) };`,
    'const activeBase = () => BASE;',
    'const CHANNEL: string = \'release\';',
    'const OUR_VERSION = \'0.3.900\';',
    'const DEFAULT_CLUSTER = \'local\';',
    'const RESTART_ANNOTATION = \'dev.rancher.io/restarted-at\';',
    `const SOURCE_ANNOTATION = ${ JSON.stringify(SOURCE) };`,
    'const clusterBase = (cluster: string) => `/k8s/clusters/${ cluster }`;',
    'const devFetch = (...args: any[]) => T().fetch(...args);',
    'const note = (...args: any[]) => T().notes.push(args);',
    'const markInstallWriting = (name: string) => T().notes.push([\'writing\', name]);',
    'const verifyInstallNow = () => undefined;',
    'const installPinned = async(_what: string) => false;',
    'const pinnedHere = () => false;',
    'const sourcesHeld = new Set<string>(T().held);',
    fnOf(api, 'function sourceKey('),
    fnOf(api, 'export function laterThan('),
    ...['export function nodeRoom(', 'function serviceContainer(', 'async function requestNext(', 'async function waitsForRoom(', 'async function patchContainer(', 'function lookForRoom(', 'async function fitDeployment('].map((head) => fnOf(api, head)),
    fnOf(api, 'async function rollDeployment('),
    fnOf(api, 'async function rollOntoSource('),
    'export { rollDeployment, rollOntoSource };',
  ].join('\n'));

  return import(pathToFileURL(file).href);
}

/** certs.ts as it is, its imports answered by `globalThis.rf`. */
async function certs() {
  const source = read('certs.ts').replace(/^import [^\n]+ from '\.\/(?:api|channel|certs\.generated|dev-log\.mjs)';\n/gm, '');
  const file = path.join(dir, `certs-${ Math.random() }.ts`);

  assert.doesNotMatch(source, /^import /m, 'every import answered here');
  fs.writeFileSync(file, [
    'const R = () => (globalThis as any).rf;',
    'const clusterBase = (cluster: string) => `/k8s/clusters/${ cluster }`;',
    'const devFetch = (...args: any[]) => R().fetch(...args);',
    'const readSecretStore = async() => ({ LETSENCRYPT_EMAIL: \'certs@example.com\' });',
    'const CHANNEL: string = \'release\';',
    'const CERT_CONTROL = \'the new control.mjs\';',
    'const note = (...args: any[]) => R().notes.push(args);',
    source,
  ].join('\n'));

  return import(pathToFileURL(file).href);
}

/** The certificate controller's objects as an older release left them: its scripts differ, so its pod is replaced. */
const CERT_OBJECTS = Object.fromEntries([
  'namespaces/dev-certs', 'serviceaccounts/dev-certs/dev-certs', 'rbac.authorization.k8s.io.clusterroles/dev-certs',
  'rbac.authorization.k8s.io.clusterrolebindings/dev-certs', 'secrets/dev-certs/dev-certs', 'configmaps/dev-certs/dev-certs',
  'services/dev-certs/dev-certs', 'apps.deployments/dev-certs/dev-certs',
].map((at) => [`${ K }/v1/${ at }`, { metadata: { name: at.split('/').pop() }, data: { 'control.mjs': 'the old control.mjs' } }]));

test('a refused or unanswered roll deletes no pod: not the service\'s own, and never the shared browser\'s', async() => {
  for (const patch of [403, 404, 500, 'network']) {
    const T = world({ patch });

    await (await rolls()).rollDeployment('dev-system', 'dev-api', K);

    assert.deepEqual(T.writes, [`PATCH ${ K }/v1/apps.deployments/dev-system/dev-api`], `${ patch }: the PATCH, and nothing after it`);
    assert.deepEqual(deleted(T), [], `${ patch }: no pod deleted`);
    assert.ok(!T.reads.some((r) => /pods/.test(r)), `${ patch }: no pod list read`);
    // Said for the trace, unless there is no Deployment yet: `ensure` makes that one on the source as it is.
    assert.deepEqual(T.notes.map((n) => n[0]), patch === 404 ? [] : ['install'], `${ patch }: said, for the trace`);
  }
});

test('a roll that lands: one PATCH marked with the release, Settings told, and no pod listed or deleted', async() => {
  const T = world();

  await (await rolls()).rollDeployment('dev-system', 'external-services-api', K);

  assert.equal(T.writes.length, 1);
  assert.deepEqual(deleted(T), []);
  assert.ok(!T.reads.some((r) => /pods/.test(r)));
  assert.deepEqual(T.notes, [['writing', 'external-services-api']]);
});

test('the next page finishes a roll a refused PATCH left: the template has no marker, so rollOntoSource rolls it once', async() => {
  const at = `${ K }/v1/apps.deployments/dev-system/dev-api`;
  const objects = { [at]: { metadata: { name: 'dev-api' }, spec: { template: { metadata: { annotations: { [SOURCE]: '0.3.899' } } } } } };
  const held = [`${ K } dev-system/dev-api`];
  const first = world({ patch: 403, objects, held });

  await (await rolls()).rollDeployment('dev-system', 'dev-api', K);
  assert.deepEqual(deleted(first), []);
  const next = world({ objects: first.state, held });

  await (await rolls()).rollOntoSource('dev-system', 'dev-api', K);
  assert.deepEqual(next.writes, [`PATCH ${ at }`], 'rolled by the next page');
  assert.equal(next.state[at].spec.template.metadata.annotations[SOURCE], '0.3.900');
  const after = world({ objects: next.state, held });

  await (await rolls()).rollOntoSource('dev-system', 'dev-api', K);
  assert.deepEqual(after.writes, [], 'and not again');
});

test('the certificate controller\'s pod: a list that did not select deletes nothing; one that did, only its own pod', async() => {
  const { ensureCertController } = await certs();
  const ignored = world({ objects: CERT_OBJECTS });

  await ensureCertController('local');
  assert.ok(ignored.writes.includes(`PUT ${ K }/v1/configmaps/dev-certs/dev-certs`), 'the new scripts written, so the pod is replaced');
  assert.deepEqual(deleted(ignored), [], 'the whole namespace answered: nothing deleted');
  assert.equal(ignored.notes.length, 1);
  assert.match(ignored.notes[0][1], /2 pod\(s\) without app=dev-certs, so none was deleted/);

  const honored = world({ objects: CERT_OBJECTS, honors: true });

  await ensureCertController('local');
  assert.deepEqual(deleted(honored), ['dev-certs-8b9-pqrst'], 'only the controller\'s own pod');
  assert.ok(honored.reads.includes(`${ K }/api/v1/namespaces/dev-certs/pods?labelSelector=app%3Ddev-certs`), 'listed through the Kubernetes API');
  assert.ok(!honored.reads.some((r) => r.startsWith(`${ K }/v1/pods/`)), 'not through Steve');
  assert.deepEqual(honored.notes, []);
});

test('no page code deletes from a Steve pod list: the one left, install-readiness\'s, keeps only the app\'s pods itself', () => {
  const skip = /^(?:node_modules|tests|dev-api|ext-api|ui-aggregator-api|scripts|e2e|certs|agents)$/;
  const found = [];
  const walk = (at) => {
    for (const entry of fs.readdirSync(path.join(PKG, at), { withFileTypes: true })) {
      const rel = at ? `${ at }/${ entry.name }` : entry.name;

      if (entry.isDirectory()) {
        if (!skip.test(entry.name)) {
          walk(rel);
        }
      } else if (/\.(?:ts|vue|mjs|js)$/.test(entry.name) && !/\.generated\./.test(entry.name)) {
        for (const line of fs.readFileSync(path.join(PKG, rel), 'utf8').split('\n')) {
          if (/(?<!\/api)\/v1\/pods\/[^\n]*labelSelector=/.test(line)) {
            found.push(rel);
          }
        }
      }
    }
  };

  walk('');
  assert.deepEqual(found, ['install-readiness.ts']);
  assert.match(fnOf(read('install-readiness.ts'), 'async function readPods('), /return \(list\?\.data \|\| \[\]\)\.filter\(\(p: Json\) => p\?\.metadata\?\.labels\?\.app === app\);/);
  // install-remove's namespaces come from the Kubernetes API, and carry the workspace label besides.
  assert.match(read('install-remove.ts'), /for \(const ns of await list\('\/api\/v1\/namespaces\?labelSelector=dev\.rancher\.io%2Fworkspace'\)\) \{\n\s+if \(ns\.metadata\?\.labels\?\.\['dev\.rancher\.io\/workspace'\] !== undefined\) \{\n\s+await del\(/);
});
