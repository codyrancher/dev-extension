// Multi-user P1.13, the page's half: Setup and Settings read no one else's Secrets (spec S22;
// designs/multi-user/phase1-plan-rev1.md, "P1.13").
//
// - Setup's secret owner (secret-owner.ts, readSecretOwnerState) asks dev-api `GET /system/secret-owner` through
//   devFetch, as the person. A dev-api from before that route (404, or 405) leaves it the stores' metadata, which
//   carries no data, and never the Steve list, which carried every store's every key.
// - Settings' cloud credentials (api.ts, listCloudCredentials and cloudCredentialsManifest) come from Rancher's own
//   `/v3/cloudcredentials`, which answers only what the person may see and no secret field, instead of every Secret
//   in cattle-global-data. The manifest still reads each chosen credential by name.
// - No page module lists Secrets: a static scan for Steve's `/v1/secrets` or `/v1/secrets/<namespace>` with no name
//   after it (a labelSelector included), and the apiserver's `/api/v1/[namespaces/<namespace>/]secrets` the same, but
//   for four creates and the lists sent with the metadata-only Accept (the read above, and the removal review's
//   count of the stores in install-remove.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
const METADATA_ONLY = 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-no-secret-lists-'));

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** The page's own modules: what the browser runs, not the processes, seeds, scripts or tests. */
function pageFiles() {
  const skip = /(^|\/)(node_modules|\.shell|tests|dist|dist-pkg|e2e|dev-api|ext-api|ui-aggregator-api|seed|agent-seed|scripts|certs)(\/|$)|\.generated\.ts$/;

  return fs.readdirSync(PKG, { recursive: true })
    .map((f) => String(f))
    .filter((f) => !skip.test(f) && /\.(ts|mjs|js|vue)$/.test(f));
}

/** A function or declaration of a source, from its head to the brace or line that closes it. */
function sliceOf(text, head, end = '\n}\n') {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf(end, at) + end.length);
}

/** A fake devFetch: each call kept, each answered by `answer(url, init)`, which may throw. */
function fakeFetch() {
  const it = { calls: [], answer: () => ({}) };

  globalThis.p113 = {
    devFetch: async(url, init = {}) => {
      // A header set to nothing would be sent as the word "undefined": what was set is kept as it was.
      it.calls.push({ url: String(url), accept: init.headers ? String(init.headers.Accept) : '' });

      return it.answer(String(url), init);
    },
  };

  return it;
}

const failure = (status) => Object.assign(new Error(`HTTP ${ status }`), { status });

// ── The scan ────────────────────────────────────────────────────────────────────────────────────

test('no page module lists Secrets: Steve\'s or the apiserver\'s list of Secrets appears only as a metadata-only list or a create', () => {
  const lists = [];
  const steve = /(?<!\/api)\/v1\/secrets(?:\/(?:\$\{[^}]+\}|[\w.-]+))?(?=[`'"?])/;
  const kube = /\/api\/v1\/(?:namespaces\/(?:\$\{[^}]+\}|[\w.-]+)\/)?secrets(?=[`'"?])/;

  for (const file of pageFiles()) {
    read(file).split('\n').forEach((line) => {
      if (!/^\s*(\/\/|\*|\/\*)/.test(line) && (steve.test(line) || kube.test(line))) {
        lists.push(`${ file }: ${ line.trim() }`);
      }
    });
  }
  assert.deepEqual(lists.sort(), [
    // A store's create (POST), not a list; and since P1.7 an Installation's values Secret's, through Steve as the fallback.
    'api.ts: await devFetch(`${ base }/v1/secrets`, { method: \'POST\', body: JSON.stringify(body) });',
    'api.ts: await devFetch(`${ base }/v1/secrets`, { method: \'POST\', body: JSON.stringify(body) });',
    // The certificate's Secret, created (POST).
    'certs.ts: await devFetch(`${ base }/v1/secrets`, { method: \'POST\', body: JSON.stringify(secretBody) }).catch(() => null);',
    // An administrator's removal review, which counts the dev-secrets-* stores by name before Workbench is taken off.
    'install-remove.ts: list(`/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/secrets`, K8S_METADATA_ONLY),',
    // The agent credential's create, through Steve as the fallback (storeAgentBearerViaSteve, POST).
    'ranchers.ts: const url = `${ AGENT_BASE }/v1/secrets`;',
    'secret-owner.ts: devFetch(`${ base }/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/secrets?labelSelector=dev.rancher.io%2Fkind%3Dsecrets`, { headers: { Accept: K8S_METADATA_ONLY } }),',
  ]);
  assert.match(read('ranchers.ts'), /const url = `\$\{ AGENT_BASE \}\/v1\/secrets`;[\s\S]{0,600}?devFetch\(url, \{ method: 'POST'/, 'ranchers.ts\' Steve URL is a create');
  assert.match(read('api.ts'), /^export const K8S_METADATA_ONLY = 'application\/json;as=PartialObjectMetadataList;g=meta\.k8s\.io;v=v1';$/m);
  // Settings' cloud credentials: Rancher's list, and a Secret only by its name.
  const api = read('api.ts');

  assert.match(sliceOf(api, 'async function cloudCredentials('), /devFetch\('\/v3\/cloudcredentials\?limit=-1'\)/);
  assert.doesNotMatch(api, /\/v1\/secrets\/\$\{ CLOUD_CRED_NS \}`/);
  assert.equal(api.match(/\/v1\/secrets\/\$\{ CLOUD_CRED_NS \}\/\$\{ (?:name|id) \}/g).length, 2, 'the manifest\'s read and the propagate fallback\'s, each by name');
});

// ── Setup's secret owner ────────────────────────────────────────────────────────────────────────

async function secretOwnerModule() {
  fs.writeFileSync(path.join(dir, 'api.mjs'), [
    'export const clusterBase = (c) => `/k8s/clusters/${ c }`;',
    'export const DEV_SYSTEM_NAMESPACE = \'dev-system\';',
    `export const DEV_API = '${ DEV_API }';`,
    `export const K8S_METADATA_ONLY = '${ METADATA_ONLY }';`,
    'export const devFetch = (...args) => globalThis.p113.devFetch(...args);',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'secret-owner.ts'), read('secret-owner.ts').replace("} from './api';", "} from './api.mjs';"));

  return import(`${ pathToFileURL(path.join(dir, 'secret-owner.ts')).href }?${ Math.random() }`);
}

const DEPLOYMENT = { spec: { template: { spec: { containers: [{ name: 'api', env: [{ name: 'DEV_SECRET_OWNER', value: 'dev-secrets-u-b' }] }] } } } };

test('readSecretOwnerState asks dev-api\'s route alone, as the person, and answers what it says', async() => {
  const it = fakeFetch();
  const { readSecretOwnerState } = await secretOwnerModule();

  it.answer = () => ({ holders: ['dev-secrets-u-b', 'dev-secrets-u-a'], owner: 'dev-secrets-u-b' });
  assert.deepEqual(await readSecretOwnerState(), { holders: ['dev-secrets-u-a', 'dev-secrets-u-b'], owner: 'dev-secrets-u-b' });
  assert.deepEqual(it.calls.map((c) => c.url), [`${ DEV_API }/system/secret-owner`]);
});

test('readSecretOwnerState on a dev-api from before the route (404, 405): the stores\' metadata, every store a possible holder, and never the Steve list', async() => {
  for (const status of [404, 405]) {
    const it = fakeFetch();
    const { readSecretOwnerState } = await secretOwnerModule();

    it.answer = (url) => {
      if (url.endsWith('/system/secret-owner')) {
        throw failure(status);
      }
      if (url.includes('/secrets?')) {
        // What the apiserver answers for the metadata-only Accept: names and labels, no data.
        return { kind: 'PartialObjectMetadataList', items: [{ metadata: { name: 'dev-secrets-u-b' } }, { metadata: { name: 'dev-secrets-u-a' } }] };
      }

      return DEPLOYMENT;
    };
    assert.deepEqual(await readSecretOwnerState(), { holders: ['dev-secrets-u-a', 'dev-secrets-u-b'], owner: 'dev-secrets-u-b' }, String(status));
    assert.deepEqual(it.calls.map((c) => [c.url, c.accept]), [
      [`${ DEV_API }/system/secret-owner`, ''],
      ['/k8s/clusters/local/api/v1/namespaces/dev-system/secrets?labelSelector=dev.rancher.io%2Fkind%3Dsecrets', METADATA_ONLY],
      ['/k8s/clusters/local/v1/apps.deployments/dev-system/dev-api', ''],
    ], String(status));
    assert.ok(!it.calls.some((c) => /\/v1\/secrets\//.test(c.url)), 'no Steve list');
  }
});

test('readSecretOwnerState: any other failure (the person refused, dev-api down) is thrown, and nothing else is read', async() => {
  for (const status of [403, 500, 503]) {
    const it = fakeFetch();
    const { readSecretOwnerState } = await secretOwnerModule();

    it.answer = () => {
      throw failure(status);
    };
    await assert.rejects(readSecretOwnerState(), (e) => e.status === status);
    assert.equal(it.calls.length, 1, String(status));
  }
});

// ── The removal review's count of the stores ────────────────────────────────────────────────────

test('install-remove.ts: list() sends the Accept it is handed, and the review counts the stores from names alone', async() => {
  const source = read('install-remove.ts');

  fs.writeFileSync(path.join(dir, 'remove.ts'), [
    'type Json = any;',
    'const LOCAL = \'/k8s/clusters/local\';',
    'const devFetch = (...args: any[]) => (globalThis as any).p113.devFetch(...args);',
    sliceOf(source, 'async function get('),
    sliceOf(source, 'const list = async(', ';\n'),
    'export { list };',
  ].join('\n'));
  const { list } = await import(`${ pathToFileURL(path.join(dir, 'remove.ts')).href }?${ Math.random() }`);
  const it = fakeFetch();

  it.answer = () => ({ kind: 'PartialObjectMetadataList', items: [{ metadata: { name: 'dev-secrets-u-a' } }, { metadata: { name: 'dev-settings-ca' } }] });
  const stores = await list('/api/v1/namespaces/dev-system/secrets', METADATA_ONLY);

  assert.deepEqual(it.calls, [{ url: '/k8s/clusters/local/api/v1/namespaces/dev-system/secrets', accept: METADATA_ONLY }]);
  // The review's own count (readRemovalFacts' `people`), on what the metadata-only list answers.
  const people = new Function('secrets', `return ${ /people: +(secrets\.filter\(.+\)\.length),/.exec(source)[1].replace(/: Json/g, '') };`);

  assert.equal(people(stores), 1);
  // Every other list keeps devFetch's own Accept.
  await list('/api/v1/namespaces/dev-system/configmaps');
  assert.equal(it.calls[1].accept, '');
  assert.match(source, /list\(`\/api\/v1\/namespaces\/\$\{ DEV_SYSTEM_NAMESPACE \}\/secrets`, K8S_METADATA_ONLY\)/);
});

// ── Settings' cloud credentials ─────────────────────────────────────────────────────────────────

async function cloudModule() {
  const api = read('api.ts');

  fs.writeFileSync(path.join(dir, 'cloud.ts'), [
    'type Json = any;',
    'const clusterBase = (c: string) => `/k8s/clusters/${ c }`;',
    'const devFetch = (...args: any[]) => (globalThis as any).p113.devFetch(...args);',
    sliceOf(api, 'const CLOUD_CRED_NS =', ';\n'),
    sliceOf(api, 'const PROPAGATE_ANNOTATION =', ';\n'),
    sliceOf(api, 'export interface CloudCredential {'),
    sliceOf(api, 'function credentialDriver('),
    sliceOf(api, 'async function cloudCredentials('),
    sliceOf(api, 'export async function listCloudCredentials('),
    sliceOf(api, 'export async function cloudCredentialsManifest('),
  ].join('\n'));

  return import(`${ pathToFileURL(path.join(dir, 'cloud.ts')).href }?${ Math.random() }`);
}

/**
 * Credentials as Rancher's /v3 lists them, no secret field in any: two in cattle-global-data, and two that are not
 * there (another namespace, an id with none) and one with no name, which nothing here could address by name.
 */
const V3 = {
  type: 'collection',
  data: [
    {
      id: 'cattle-global-data:cc-aws01', name: 'team aws', type: 'cloudCredential', amazonec2credentialConfig: { region: 'us-east-1' }, annotations: { 'dev.rancher.io/propagate-to-instances': 'true' },
    },
    {
      id: 'cattle-global-data:cc-do001', name: 'digitalocean', type: 'cloudCredential', digitaloceancredentialConfig: {}, annotations: {},
    },
    {
      id: 'p-abcde:cc-other', name: 'elsewhere', type: 'cloudCredential', amazonec2credentialConfig: {}, annotations: { 'dev.rancher.io/propagate-to-instances': 'true' },
    },
    {
      id: 'cc-bare', name: 'bare', type: 'cloudCredential', amazonec2credentialConfig: {}, annotations: { 'dev.rancher.io/propagate-to-instances': 'true' },
    },
    {
      id: 'cattle-global-data', name: 'no name', type: 'cloudCredential', amazonec2credentialConfig: {}, annotations: { 'dev.rancher.io/propagate-to-instances': 'true' },
    },
  ],
};

test('listCloudCredentials: Rancher\'s own list, cattle-global-data\'s only, each credential\'s Secret name, display name, driver and mark; no Secret is read', async() => {
  const it = fakeFetch();
  const { listCloudCredentials } = await cloudModule();

  it.answer = () => V3;
  assert.deepEqual(await listCloudCredentials(), [
    {
      id: 'cc-do001', name: 'digitalocean', driver: 'digitalocean', propagate: false,
    },
    {
      id: 'cc-aws01', name: 'team aws', driver: 'aws', propagate: true,
    },
  ]);
  assert.deepEqual(it.calls.map((c) => c.url), ['/v3/cloudcredentials?limit=-1']);
  // Rancher refusing the list leaves an empty list, as a failed Steve list did.
  it.answer = () => {
    throw failure(403);
  };
  assert.deepEqual(await listCloudCredentials(), []);
});

test('cloudCredentialsManifest: the chosen ones from Rancher\'s list, each Secret read by its name for its data', async() => {
  const it = fakeFetch();
  const { cloudCredentialsManifest } = await cloudModule();

  it.answer = (url) => (url.startsWith('/v3/') ? V3 : {
    metadata: { name: 'cc-aws01', annotations: { 'field.cattle.io/name': 'team aws', 'dev.rancher.io/propagate-to-instances': 'true' } }, data: { 'amazonec2credentialConfig-accessKey': 'QUtJQQ==' },
  });
  const manifest = await cloudCredentialsManifest();

  assert.deepEqual(it.calls.map((c) => c.url), ['/v3/cloudcredentials?limit=-1', '/k8s/clusters/local/v1/secrets/cattle-global-data/cc-aws01']);
  assert.match(manifest, /name: cc-aws01\n {2}namespace: cattle-global-data/);
  assert.match(manifest, /amazonec2credentialConfig-accessKey: QUtJQQ==/);
  assert.doesNotMatch(manifest, /propagate-to-instances/);
});
