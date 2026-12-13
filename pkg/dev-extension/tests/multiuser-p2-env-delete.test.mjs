// R2's installer takes DEV_SECRET_OWNER off the live dev-api Deployment (multi-user phase 2, P2.15, pm B4): R2 reads only
// each person's own store, so the standing owner R1 and earlier read goes, with a strategic merge that deletes the one
// env var. Ordered by version and the release pin as ensureRules is. Run as api.ts has it, over a fake cluster.
// Mutation: drop the pin check, and the pinned case writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-env-delete-'));
const K = '/k8s/clusters/local';
const OURS = '0.4.0';
const DEPLOYMENT = `${ K }/v1/apps.deployments/dev-system/dev-api`;
const SOURCE = `${ K }/v1/configmaps/dev-system/dev-api`;
const PATCHED = `${ K }/apis/apps/v1/namespaces/dev-system/deployments/dev-api`;

/** One top-level function of api.ts, by its head. */
function fnOf(text, head) {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf('\n}\n', at) + 3);
}

/** dev-api's Deployment, its `api` container's env as given, and its source stamped by `stamp`. */
function cluster({ env = [{ name: 'DEV_SECRET_OWNER', value: 'dev-secrets-local---u-alex' }, { name: 'PORT', value: '8080' }], stamp = OURS } = {}) {
  return {
    [DEPLOYMENT]: { metadata: { name: 'dev-api' }, spec: { template: { spec: { containers: [{ name: 'api', env }, { name: 'proxy', env: [{ name: 'DEV_SECRET_OWNER', value: 'x' }] }] } } } },
    [SOURCE]:     { metadata: { name: 'dev-api', labels: { 'dev.rancher.io/version': stamp } } },
  };
}

/**
 * dropSecretOwnerEnv as api.ts has it, with the release pin `pin` (a version, or none): a pin naming another release
 * stops every install here (release-pin.mjs), and one naming this release puts it back over a later one.
 */
async function load(objects, {
  pin = '', channel = 'release', refuse = false, base = K,
} = {}) {
  const T = { reads: [], writes: [], notes: [], pinned: [] };

  globalThis.envDelete = Object.assign(T, {
    fetch: async(url, init = {}) => {
      const method = String(init.method || 'GET').toUpperCase();

      if (method === 'GET') {
        T.reads.push(url);
        const found = objects[url.split('?')[0]];

        if (!found) {
          throw Object.assign(new Error('HTTP 404'), { status: 404 });
        }

        return structuredClone(found);
      }
      T.writes.push({ method, url, type: init.headers?.['Content-Type'], body: JSON.parse(init.body) });
      if (refuse) {
        throw Object.assign(new Error('HTTP 403 forbidden'), { status: 403 });
      }

      return {};
    },
    pin,
  });
  const file = path.join(dir, `env-${ Math.random() }.ts`);

  fs.writeFileSync(file, [
    'type Json = any;',
    'const T = () => (globalThis as any).envDelete;',
    `const BASE = ${ JSON.stringify(K) };`,
    'const activeBase = () => BASE;',
    `const CHANNEL: string = ${ JSON.stringify(channel) };`,
    `const OUR_VERSION = ${ JSON.stringify(OURS) };`,
    'const DEFAULT_CLUSTER = \'local\';',
    'const API_NAME = \'dev-api\';',
    'const VERSION_LABEL = \'dev.rancher.io/version\';',
    'const clusterBase = (cluster: string) => `/k8s/clusters/${ cluster }`;',
    'const devFetch = (...args: any[]) => T().fetch(...args);',
    'const installPinned = async(what: string) => { const stops = !!T().pin && T().pin !== OUR_VERSION; if (stops) T().pinned.push(what); return stops; };',
    'const pinnedHere = () => T().pin === OUR_VERSION;',
    'const noteInstall = (what: string, why: string | null) => T().notes.push([what, why]);',
    'const markInstallWriting = (name: string) => T().notes.push([\'writing\', name]);',
    'const verifyInstallNow = () => undefined;',
    fnOf(read('api-bootstrap.ts'), 'export function laterThan('),
    'const SECRET_OWNER_ENV = \'DEV_SECRET_OWNER\';',
    fnOf(read('api-bootstrap.ts'), 'async function dropSecretOwnerEnv('),
    'export { dropSecretOwnerEnv };',
  ].join('\n'));
  const { dropSecretOwnerEnv } = await import(pathToFileURL(file).href);

  await dropSecretOwnerEnv('dev-system', base);

  return T;
}

test('a live Deployment with the env and no pin: the installer deletes it from the `api` container, and only it', async() => {
  const T = await load(cluster());

  assert.equal(T.writes.length, 1);
  const [write] = T.writes;

  assert.equal(write.method, 'PATCH');
  assert.equal(write.url, PATCHED, 'through the Kubernetes API: Steve takes no strategic merge');
  assert.equal(write.type, 'application/strategic-merge-patch+json');
  assert.deepEqual(write.body, { spec: { template: { spec: { containers: [{ name: 'api', env: [{ name: 'DEV_SECRET_OWNER', $patch: 'delete' }] }] } } } });
  assert.deepEqual(T.notes, [['apps.deployments/dev-api env', null], ['writing', 'dev-api']]);
});

test('a pin naming an older release writes nothing, and reads nothing', async() => {
  const T = await load(cluster(), { pin: '0.3.900' });

  assert.deepEqual(T.writes, []);
  assert.deepEqual(T.reads, []);
  assert.deepEqual(T.pinned, ['apps.deployments/dev-api env']);
});

test('the version order: a later release\'s dev-api is left to it, unless the pin names this release', async() => {
  assert.deepEqual((await load(cluster({ stamp: '0.4.1' }))).writes, []);
  assert.equal((await load(cluster({ stamp: '0.4.1' }), { pin: OURS })).writes.length, 1, 'the pin names this release');
  assert.equal((await load(cluster({ stamp: '0.3.900' }))).writes.length, 1, 'an older source: R2 is the one that runs');
});

test('nothing to delete, a live build, or a downstream cluster: no write', async() => {
  assert.deepEqual((await load(cluster({ env: [{ name: 'PORT', value: '8080' }] }))).writes, [], 'the env is already gone');
  assert.deepEqual((await load(cluster({ env: null }))).writes, [], 'no env at all');
  assert.deepEqual((await load({})).writes, [], 'no Deployment yet');
  assert.deepEqual((await load(cluster(), { channel: 'live' })).writes, [], 'a live build');
  // Only the local dev-api ever had it (Setup's chooser named the local cluster): a downstream one is not even read.
  const downstream = await load(cluster(), { base: '/k8s/clusters/c-m-abc12' });

  assert.deepEqual([downstream.reads, downstream.writes], [[], []], 'a downstream cluster');
});

test('a refused write is noted for Settings, and the next load tries again', async() => {
  const T = await load(cluster(), { refuse: true });

  assert.equal(T.writes.length, 1);
  assert.deepEqual(T.notes, [['apps.deployments/dev-api env', 'HTTP 403 forbidden']]);
});

test('it runs on every load, after the mounts, on the cluster being installed; it is an installer that orders by version', () => {
  const api = read('api-bootstrap.ts');

  assert.match(api, /await reconcileApiMounts\(namespace, base\);\n\s+await dropSecretOwnerEnv\(namespace, base\);/);
  assert.match(read('tests/livedev-phase5a.test.mjs'), /'api-bootstrap\.ts:dropSecretOwnerEnv'/);
  // R2 ships no other way to set it: the page's chooser (secret-owner.ts) is gone.
  assert.ok(!fs.existsSync(path.join(here, '..', 'secret-owner.ts')));
});
