// Multi-user P1.7, the page's and the aggregator's half (spec S14; designs/multi-user/phase1-plan.md, "P1.7"): no
// credential in an Installation's spec.values, which anyone who may read Installations reads.
//
// - ui-aggregator-api's `installationvalues/<name>` (update) writes an Installation's credential values, as the
//   caller, whole into `dev-system/dev-values-<name>`: only S14's keys, only for an Installation this product made
//   that names that Secret (`dev.rancher.io/values-secret`), owned by it, with its owner label. Its refusals are
//   never a 404, which the page would take for an absent aggregator.
// - api.ts' writeInstanceValues sends it there, or through Steve only while the aggregator is not there to ask.
// - previews.ts' deployPreview makes the Installation without `sourceToken` and naming the Secret, then writes the
//   token there; a write that fails takes the Installation away again. With no token, nothing changes.
//
// The render's half (render-core.mjs reading the Secret, holding back until it exists) is builder C's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { uiAggKubeTarget, uiAggKubeWrite } from '../ui-aggregator-api/kube-writes.mjs';
import { uiAggKubePath } from '../ui-aggregator-write.mjs';
import {
  UI_AGG_INSTALLATION_VALUES, UI_AGG_VALUES_ANNOTATION, UI_AGG_VALUES_PREFIX, UI_AGG_VALUES_KEYS, UI_AGG_ANSWERED_BY,
} from '../ui-aggregator-api/names.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-values-page-'));
const NS = 'dev-system';
const ME = { user: { username: 'u-a', extra: {} } };
const B64 = (text) => Buffer.from(text, 'utf8').toString('base64');

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/** A function or declaration of a source, from its head to the brace or line that closes it. */
function sliceOf(text, head, end = '\n}\n') {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf(end, at) + end.length);
}

// ── The aggregator's write ──────────────────────────────────────────────────────────────────────

/** An Installation as the apiserver keeps it: this product's, owned by u-a, naming its values Secret. */
function installation(name = 'preview-ws1', { labels = { 'dev.rancher.io/workspace': name, 'dev.rancher.io/owner': 'u-a' }, annotations } = {}) {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'AppInstance',
    metadata:   {
      name, uid: 'uid-1', labels, annotations: annotations ?? { [UI_AGG_VALUES_ANNOTATION]: `${ UI_AGG_VALUES_PREFIX }${ name }` },
    },
  };
}

/** A recording asCaller: each call, and the apiserver's answer from `answer(request, n)`. */
function recorder(answer) {
  const calls = [];

  return {
    calls,
    asCaller: async(identity, request) => {
      calls.push({ identity, ...request });

      return answer(request, calls.length);
    },
  };
}

function put(name, body, rec, { method = 'PUT', namespace = NS, contentType = 'application/json' } = {}) {
  return uiAggKubeWrite({
    method, target: uiAggKubeTarget(uiAggKubePath(UI_AGG_INSTALLATION_VALUES, { namespace, name })), query: new URLSearchParams(), contentType, text: JSON.stringify(body), identity: ME, asCaller: rec.asCaller,
  });
}

test('installationvalues is a kube write in dev-system, under its own name, and S14\'s four keys and a Rancher\'s admin password are the ones it takes', () => {
  assert.deepEqual(uiAggKubeTarget(uiAggKubePath(UI_AGG_INSTALLATION_VALUES, { namespace: NS, name: 'preview-ws1' })), { namespace: NS, resource: 'installationvalues', name: 'preview-ws1' });
  assert.deepEqual(UI_AGG_VALUES_KEYS, ['adminPassword', 'agentToken', 'cloudCredentials', 'githubClientSecret', 'sourceToken']);
  assert.equal(UI_AGG_VALUES_ANNOTATION, 'dev.rancher.io/values-secret');
  assert.equal(UI_AGG_VALUES_PREFIX, 'dev-values-');
});

test('the write reads the Installation as the caller, then replaces its values Secret whole: owned by it, its owner label, the data as sent, and answers no value', async() => {
  const rec = recorder((request) => (request.method === 'GET' ? { status: 200, body: installation() } : { status: 200, body: { kind: 'Secret' } }));
  const answer = await put('preview-ws1', { data: { sourceToken: B64('token-x:secret') } }, rec);

  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body, { kind: 'InstallationValues', apiVersion: answer.body.apiVersion, metadata: { name: 'preview-ws1', namespace: NS } });
  assert.doesNotMatch(JSON.stringify(answer.body), /token-x|dG9rZW4t/, 'the value is never answered');
  assert.deepEqual(rec.calls.map((c) => [c.method, c.path.split('?')[0]]), [
    ['GET', '/apis/appsplus.io/v1alpha1/appinstances/preview-ws1'],
    ['PUT', `/api/v1/namespaces/${ NS }/secrets/dev-values-preview-ws1`],
  ]);
  assert.ok(rec.calls.every((c) => c.identity === ME), 'every call as the caller');
  assert.deepEqual(rec.calls[1].body, {
    apiVersion: 'v1',
    kind:       'Secret',
    type:       'Opaque',
    metadata:   {
      namespace: NS, name: 'dev-values-preview-ws1', labels: { 'dev.rancher.io/kind': 'values', 'dev.rancher.io/owner': 'u-a' }, ownerReferences: [{ apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name: 'preview-ws1', uid: 'uid-1' }],
    },
    data: { sourceToken: B64('token-x:secret') },
  });
  assert.doesNotMatch(String(rec.calls[1].note), /token-x|dG9rZW4t/, 'nor logged');
});

test('a Secret not there yet is made; one another tab made between the two is replaced after all; no owner label leaves the label out', async() => {
  const made = recorder((request) => (request.method === 'GET' ? { status: 200, body: installation('ws2', { labels: { 'dev.rancher.io/workspace': 'ws2' } }) } : request.method === 'PUT' ? { status: 404, body: {} } : { status: 201, body: {} }));

  assert.equal((await put('ws2', { data: { agentToken: B64('a') } }, made)).status, 201);
  assert.deepEqual(made.calls.map((c) => c.method), ['GET', 'PUT', 'POST']);
  assert.equal(made.calls[2].path.split('?')[0], `/api/v1/namespaces/${ NS }/secrets`);
  assert.deepEqual(made.calls[2].body.metadata.labels, { 'dev.rancher.io/kind': 'values' });
  const raced = recorder((request, n) => (request.method === 'GET' ? { status: 200, body: installation('ws2') } : request.method === 'POST' ? { status: 409, body: {} } : n === 2 ? { status: 404, body: {} } : { status: 200, body: {} }));

  assert.equal((await put('ws2', { data: { agentToken: B64('a') } }, raced)).status, 200);
  assert.deepEqual(raced.calls.map((c) => c.method), ['GET', 'PUT', 'POST', 'PUT']);
});

test('refused before anything is written: a key S14 does not name, a value that is not base64, no data, a name that is none, the wrong namespace or verb', async() => {
  const never = () => assert.fail('nothing is asked of the apiserver');
  const cases = [
    [{ data: { token: B64('x') } }, 422],
    [{ data: { sourceToken: 'not base64!' } }, 422],
    [{ data: { adminPassword: 'not base64!' } }, 422],
    [{ data: { AdminPassword: B64('x') } }, 422],
    [{ data: {} }, 422],
    [{ data: { sourceToken: 7 } }, 422],
    [{}, 422],
  ];

  for (const [body, status] of cases) {
    assert.equal((await put('preview-ws1', body, recorder(never))).status, status, JSON.stringify(body));
  }
  assert.equal((await put('Not_A_Name', { data: { sourceToken: B64('x') } }, recorder(never))).status, 422);
  assert.equal((await put('preview-ws1', { data: { sourceToken: B64('x') } }, recorder(never), { namespace: 'dev-agents' })).status, 400);
  assert.equal((await put('preview-ws1', { data: { sourceToken: B64('x') } }, recorder(never), { method: 'PATCH', contentType: 'application/merge-patch+json' })).status, 405);
});

test('refused after reading the Installation, never as a 404: not this product\'s (403), not naming this Secret (409); a missing one is the apiserver\'s own 404, marked as its', async() => {
  for (const [instance, status] of [
    [installation('x', { labels: { 'dev.rancher.io/owner': 'u-a' } }), 403],
    [installation('x', { annotations: {} }), 409],
    [installation('x', { annotations: { [UI_AGG_VALUES_ANNOTATION]: 'dev-values-other' } }), 409],
  ]) {
    const rec = recorder((request) => (request.method === 'GET' ? { status: 200, body: instance } : assert.fail('nothing is written')));
    const answer = await put('x', { data: { sourceToken: B64('x') } }, rec);

    assert.equal(answer.status, status);
    assert.equal(rec.calls.length, 1);
  }
  const gone = await put('x', { data: { sourceToken: B64('x') } }, recorder(() => ({ status: 404, body: { kind: 'Status', code: 404 } })));

  assert.equal(gone.status, 404);
  assert.equal(gone.body[UI_AGG_ANSWERED_BY], 'apiserver', 'the page shows it rather than writing through Steve');
  // A Rancher instance is this product's by its kind label, and its credentials, its admin password among them,
  // are written whole into its Secret.
  const rancher = recorder((request) => (request.method === 'GET' ? { status: 200, body: installation('r1', { labels: { 'dev.rancher.io/kind': 'rancher' } }) } : { status: 200, body: {} }));
  const credentials = {
    adminPassword: B64('p'), agentToken: B64('a'), githubClientSecret: B64('b'), cloudCredentials: B64('c'),
  };

  assert.equal((await put('r1', { data: credentials }, rancher)).status, 200);
  assert.deepEqual(rancher.calls.at(-1).body.data, credentials);
  assert.equal(rancher.calls.at(-1).body.metadata.name, 'dev-values-r1');
});

// ── The page's write ────────────────────────────────────────────────────────────────────────────

async function pageModule() {
  const api = read('api.ts');

  fs.writeFileSync(path.join(dir, 'values.ts'), [
    'type Json = any;',
    `import { uiAggKubeWriteOr, uiAggKubePath } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'ui-aggregator-write.mjs')).href) };`,
    `import { UI_AGG_INSTALLATION_VALUES, UI_AGG_VALUES_ANNOTATION, UI_AGG_VALUES_PREFIX } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'ui-aggregator-api/names.mjs')).href) };`,
    'const clusterBase = (c: string) => `/k8s/clusters/${ c }`;',
    'const DEV_SYSTEM_NAMESPACE = \'dev-system\';',
    'const APP_INSTANCE = \'appsplus.io.appinstance\';',
    'const notePageWrite = (w: any) => (globalThis as any).p17.notes.push(w);',
    'const devFetch = (...args: any[]) => (globalThis as any).p17.devFetch(...args);',
    sliceOf(api, 'const SECRET_KIND_LABEL =', ';\n'),
    sliceOf(api, 'const SECRET_OWNER_LABEL =', ';\n'),
    sliceOf(api, 'function encodeSecret('),
    sliceOf(api, 'export function instanceValuesAnnotation('),
    sliceOf(api, 'export async function writeInstanceValues('),
    sliceOf(api, 'async function writeInstanceValuesViaSteve('),
  ].join('\n'));

  return import(`${ pathToFileURL(path.join(dir, 'values.ts')).href }?${ Math.random() }`);
}

function fakeFetch(answer) {
  const it = { calls: [], notes: [] };

  globalThis.p17 = {
    notes:    it.notes,
    devFetch: async(url, init = {}) => {
      it.calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined });

      return answer(String(url), init);
    },
  };

  return it;
}

const failure = (status, marked = false) => Object.assign(new Error(`HTTP ${ status }`), { status, ...(marked ? { [UI_AGG_ANSWERED_BY]: 'apiserver' } : {}) });

test('writeInstanceValues: through the aggregator as the person, the values base64 (UTF-8), and the annotation it pairs with', async() => {
  const { writeInstanceValues, instanceValuesAnnotation } = await pageModule();
  const it = fakeFetch(() => ({ kind: 'InstallationValues' }));

  await writeInstanceValues('preview-ws1', { sourceToken: 'token-é' });
  assert.equal(it.calls.length, 1);
  assert.equal(it.calls[0].method, 'PUT');
  assert.match(it.calls[0].url, /^\/k8s\/clusters\/local\/apis\/[^/]+\/v1alpha1\/namespaces\/dev-system\/installationvalues\/preview-ws1$/);
  assert.deepEqual(it.calls[0].body, { data: { sourceToken: B64('token-é') } });
  assert.deepEqual(it.notes.map((n) => [n.action, n.path]), [['update installationvalues', 'ui-aggregator-api']]);
  assert.deepEqual(instanceValuesAnnotation('preview-ws1'), { 'dev.rancher.io/values-secret': 'dev-values-preview-ws1' });
});

test('writeInstanceValues with no aggregator to ask: the same Secret through Steve, owned by the Installation, made or replaced', async() => {
  const { writeInstanceValues } = await pageModule();
  const instance = { metadata: { name: 'preview-ws1', uid: 'uid-9', labels: { 'dev.rancher.io/owner': 'u-a' } } };

  for (const existing of [null, { metadata: { name: 'dev-values-preview-ws1', resourceVersion: '7' }, data: { sourceToken: B64('old') } }]) {
    const it = fakeFetch((url, init) => {
      if (url.includes('/installationvalues/')) {
        throw failure(404);
      }
      if (url.endsWith('/v1/appsplus.io.appinstances/preview-ws1')) {
        return instance;
      }
      if (url.endsWith('/v1/secrets/dev-system/dev-values-preview-ws1') && (init.method || 'GET') === 'GET') {
        if (!existing) {
          throw failure(404);
        }

        return existing;
      }

      return {};
    });

    await writeInstanceValues('preview-ws1', { sourceToken: 'new' });
    const wrote = it.calls.at(-1);

    assert.deepEqual([wrote.method, wrote.url], existing ? ['PUT', '/k8s/clusters/local/v1/secrets/dev-system/dev-values-preview-ws1'] : ['POST', '/k8s/clusters/local/v1/secrets']);
    assert.deepEqual(wrote.body.metadata.ownerReferences, [{ apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name: 'preview-ws1', uid: 'uid-9' }]);
    assert.deepEqual(wrote.body.metadata.labels, { 'dev.rancher.io/kind': 'values', 'dev.rancher.io/owner': 'u-a' });
    assert.equal(wrote.body.metadata.resourceVersion, existing ? '7' : undefined);
    assert.deepEqual(wrote.body.data, { sourceToken: B64('new') }, 'whole: the old value is gone');
    assert.equal(it.notes.at(-1).path, 'steve');
  }
});

test('writeInstanceValues: the aggregator\'s own refusal (a 409, or the apiserver\'s marked 404) is thrown, and Steve is never asked', async() => {
  const { writeInstanceValues } = await pageModule();

  for (const error of [failure(409), failure(403), failure(404, true)]) {
    const it = fakeFetch(() => {
      throw error;
    });

    await assert.rejects(writeInstanceValues('preview-ws1', { sourceToken: 'x' }), (e) => e.status === error.status);
    assert.equal(it.calls.length, 1);
  }
});

// ── The preview ─────────────────────────────────────────────────────────────────────────────────

async function previewModule() {
  const previews = read('previews.ts');

  fs.writeFileSync(path.join(dir, 'deploy.ts'), [
    'type Store = any; type ShareKind = \'dashboard\' | \'storybook\';',
    'const P = () => (globalThis as any).p17p;',
    'const PREVIEW_APP = \'dashboard-preview\';',
    'const workspaceNamespace = (n: string) => `dev-${ n }`;',
    'const namespaceGone = async(..._: any[]) => {};',
    'const refuseSelf = (..._: any[]) => {};',
    'const proxyBase = (ns: string, c: string, port: number) => `/k8s/clusters/${ c }/api/v1/namespaces/${ ns }/services/http:${ ns }:${ port }/proxy/`;',
    'const createWorkspaceInstance = (...args: any[]) => P().create(...args);',
    'const deleteWorkspaceInstance = (...args: any[]) => P().remove(...args);',
    'const writeInstanceValues = (...args: any[]) => P().write(...args);',
    'const instanceValuesAnnotation = (name: string) => ({ \'dev.rancher.io/values-secret\': `dev-values-${ name }` });',
    sliceOf(previews, 'export function previewName('),
    sliceOf(previews, 'export async function deployPreview('),
  ].join('\n'));

  return import(`${ pathToFileURL(path.join(dir, 'deploy.ts')).href }?${ Math.random() }`);
}

function previewRig({ writeFails = false } = {}) {
  const it = { created: [], written: [], removed: [] };

  globalThis.p17p = {
    create: async(...args) => {
      it.created.push(args);
    },
    write: async(...args) => {
      it.written.push(args);
      if (writeFails) {
        throw Object.assign(new Error('HTTP 403'), { status: 403 });
      }
    },
    remove: async(...args) => {
      it.removed.push(args);
    },
  };

  return it;
}

test('deployPreview: the Installation is made with no sourceToken in its values and naming its Secret, then the token is written there', async() => {
  const { deployPreview } = await previewModule();
  const it = previewRig();

  await deployPreview('store', 'ws1', {
    repo: 'rancher/dashboard', ref: 'main', rancherUrl: 'https://r.example', kind: 'dashboard', host: 'preview-ws1.dev-extension.1-2-3-4.sslip.io', sourceUrl: 'https://r/x.tar.gz', sourceToken: 'token-x:secret',
  }, 'c-abc', 'fleet-abc');
  const [[, name, app, cluster, values, target, annotations]] = it.created;

  assert.deepEqual([name, app, cluster, target], ['preview-ws1', 'dashboard-preview', 'c-abc', 'fleet-abc']);
  assert.ok(!('sourceToken' in values), 'no token in spec.values');
  assert.doesNotMatch(JSON.stringify(values), /token-x/);
  assert.deepEqual(annotations, { 'dev.rancher.io/values-secret': 'dev-values-preview-ws1' });
  assert.deepEqual(it.written, [['preview-ws1', { sourceToken: 'token-x:secret' }]]);
  assert.deepEqual(it.removed, []);
});

test('deployPreview with no token (a share on this cluster): no annotation, nothing written, the App\'s own `none` stands', async() => {
  const { deployPreview } = await previewModule();
  const it = previewRig();

  await deployPreview('store', 'ws1', {
    repo: 'rancher/dashboard', ref: 'main', rancherUrl: 'https://r.example', kind: 'storybook', sourceDir: 'ws1/share/storybook',
  });
  const [[, , , , values, , annotations]] = it.created;

  assert.ok(!('sourceToken' in values));
  assert.deepEqual(annotations, {});
  assert.deepEqual(it.written, []);
});

test('deployPreview whose token cannot be written: the Installation is taken away again, and the write\'s error is what the person sees', async() => {
  const { deployPreview } = await previewModule();
  const it = previewRig({ writeFails: true });

  await assert.rejects(deployPreview('store', 'ws1', {
    repo: 'rancher/dashboard', ref: 'main', rancherUrl: 'https://r.example', host: 'h.example', sourceToken: 't',
  }), /HTTP 403/);
  assert.deepEqual(it.removed, [['store', 'preview-ws1', true]]);
});
