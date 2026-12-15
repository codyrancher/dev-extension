// Phase 4 Wave 1 (Builder B): P4.5 (uiAggPropagate creatorId check, cloudCredentials creatorId filter,
// ranchers.ts owner stamping & filtering), P4.6 (workbench-defaults-editor ClusterRole), and P4.7
// (settings-source.ts GET /settings & PATCH /settings).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { uiAggKubeTarget, uiAggKubeWrite } from '../ui-aggregator-api/kube-writes.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { UI_AGG_GROUP, UI_AGG_VERSION, UI_AGG_ANSWERED_BY } from '../ui-aggregator-api/names.mjs';
import {
  uiAggregatorObjects, WORKBENCH_DEFAULTS_EDITOR, UI_AGG_AGGREGATE_LABEL,
} from '../ui-aggregator-install.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p4-w1-b-'));

after(() => fs.rmSync(dir, { recursive: true, force: true }));

function sliceOf(source, head, end = '\n}\n') {
  const start = source.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);
  const stop = source.indexOf(end, start);

  assert.ok(stop >= 0, `end of ${ head } not found`);

  return source.slice(start, stop + end.length);
}

// ── P4.5: uiAggPropagate creatorId ownership check ──────────────────────────────────────────────

const PROPAGATE_PATH = `/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/cattle-global-data/cloudcredentials/cc-abc12/propagate`;

function makeIdentity(username) {
  return { user: { username, groups: ['system:authenticated'], extra: {} }, frontProxy: true };
}

function makeRecorder(handler) {
  const calls = [];
  const asCaller = async(_id, req) => {
    calls.push(req);

    return handler(req, calls.length - 1);
  };

  return { calls, asCaller };
}

test('P4.5 uiAggPropagate: allows PATCH when Secret field.cattle.io/creatorId matches caller', async() => {
  const rec = makeRecorder((req) => (req.method === 'GET' ? {
    status: 200,
    body:   { metadata: { name: 'cc-abc12', annotations: { 'field.cattle.io/creatorId': 'u-alice' } } },
  } : { status: 200, body: {} }));

  const res = await uiAggKubeWrite({
    method:      'PATCH',
    target:      uiAggKubeTarget(PROPAGATE_PATH),
    contentType: 'application/merge-patch+json',
    text:        JSON.stringify({ spec: { propagate: true } }),
    identity:    makeIdentity('u-alice'),
    asCaller:    rec.asCaller,
  });

  assert.equal(res.status, 200);
  assert.deepEqual(rec.calls.map((c) => c.method), ['GET', 'PATCH']);
  assert.equal(rec.calls[0].path, '/api/v1/namespaces/cattle-global-data/secrets/cc-abc12');
  assert.deepEqual(rec.calls[1].body, { metadata: { annotations: { 'dev.rancher.io/propagate-to-instances': 'true' } } });
});

test('P4.5 uiAggPropagate: refuses with 403 and makes no PATCH when creatorId belongs to another user or is absent', async() => {
  for (const annotations of [{ 'field.cattle.io/creatorId': 'u-bob' }, {}]) {
    const rec = makeRecorder(() => ({ status: 200, body: { metadata: { name: 'cc-abc12', annotations } } }));
    const res = await uiAggKubeWrite({
      method:      'PATCH',
      target:      uiAggKubeTarget(PROPAGATE_PATH),
      contentType: 'application/merge-patch+json',
      text:        JSON.stringify({ spec: { propagate: true } }),
      identity:    makeIdentity('u-alice'),
      asCaller:    rec.asCaller,
    });

    assert.equal(res.status, 403);
    assert.deepEqual(rec.calls.map((c) => c.method), ['GET'], 'must not PATCH another user\'s credential');
  }
});

test('P4.5 uiAggPropagate: passes through apiserver 404 marked with answeredBy when Secret is missing', async() => {
  const rec = makeRecorder(() => ({ status: 404, body: { kind: 'Status', code: 404, message: 'not found' } }));
  const res = await uiAggKubeWrite({
    method:      'PATCH',
    target:      uiAggKubeTarget(PROPAGATE_PATH),
    contentType: 'application/merge-patch+json',
    text:        JSON.stringify({ spec: { propagate: false } }),
    identity:    makeIdentity('u-alice'),
    asCaller:    rec.asCaller,
  });

  assert.equal(res.status, 404);
  assert.equal(res.body[UI_AGG_ANSWERED_BY], 'apiserver');
  assert.deepEqual(rec.calls.map((c) => c.method), ['GET']);
});

// ── P4.5: api.ts cloudCredentials creatorId filtering ───────────────────────────────────────────

test('P4.5 api.ts: listCloudCredentials and cloudCredentialsManifest filter by current user creatorId', async() => {
  const api = read('api.ts');

  fs.writeFileSync(path.join(dir, 'cloud.ts'), [
    'type Json = any;',
    'const clusterBase = (c: string) => `/k8s/clusters/${ c }`;',
    'const devFetch = (...args: any[]) => (globalThis as any).p4b.devFetch(...args);',
    'const currentUserId = () => (globalThis as any).p4b.currentUserId();',
    sliceOf(api, 'const CLOUD_CRED_NS =', ';\n'),
    sliceOf(api, 'const PROPAGATE_ANNOTATION =', ';\n'),
    sliceOf(api, 'export interface CloudCredential {'),
    sliceOf(api, 'function credentialDriver('),
    sliceOf(api, 'async function cloudCredentials('),
    sliceOf(api, 'export async function listCloudCredentials('),
    sliceOf(api, 'export async function cloudCredentialsManifest('),
  ].join('\n'));
  const { listCloudCredentials, cloudCredentialsManifest } = await import(`${ pathToFileURL(path.join(dir, 'cloud.ts')).href }?${ Math.random() }`);

  const calls = [];
  const v3 = {
    data: [
      {
        id: 'cattle-global-data:cc-mine', name: 'my aws', amazonec2credentialConfig: {}, annotations: { 'field.cattle.io/creatorId': 'u-alice', 'dev.rancher.io/propagate-to-instances': 'true' },
      },
      {
        id: 'cattle-global-data:cc-other', name: 'bob aws', amazonec2credentialConfig: {}, annotations: { 'field.cattle.io/creatorId': 'u-bob', 'dev.rancher.io/propagate-to-instances': 'true' },
      },
      {
        id: 'cattle-global-data:cc-none', name: 'unowned', amazonec2credentialConfig: {}, annotations: { 'dev.rancher.io/propagate-to-instances': 'true' },
      },
    ],
  };

  globalThis.p4b = {
    currentUserId: async() => 'u-alice',
    devFetch:      async(url) => {
      calls.push(url);
      if (url.startsWith('/v3/')) {
        return v3;
      }

      return { metadata: { name: 'cc-mine', annotations: { 'field.cattle.io/name': 'my aws' } }, data: { key: 'dmFs' } };
    },
  };

  const listed = await listCloudCredentials();

  assert.deepEqual(listed, [{ id: 'cc-mine', name: 'my aws', driver: 'aws', propagate: true }]);

  calls.length = 0;
  const manifest = await cloudCredentialsManifest();

  assert.deepEqual(calls, ['/v3/cloudcredentials?limit=-1', '/k8s/clusters/local/v1/secrets/cattle-global-data/cc-mine']);
  assert.match(manifest, /name: cc-mine/);
  assert.doesNotMatch(manifest, /cc-other|cc-none/);

  // Empty user id fails closed.
  globalThis.p4b.currentUserId = async() => '';
  assert.deepEqual(await listCloudCredentials(), []);
});

// ── P4.5: ranchers.ts owner stamping & filtering ────────────────────────────────────────────────

test('P4.5 ranchers.ts: stamps dev.rancher.io/owner on create, filters by owner on list, reads /me/ranchers/ec2', () => {
  const src = read('ranchers.ts');
  const createFn = sliceOf(src, 'export async function createRancherInstance(');
  const listFn = sliceOf(src, 'export async function listRanchers(');
  const ec2Fn = sliceOf(src, 'async function ec2Ranchers(');

  assert.match(createFn, /dev\.rancher\.io\/owner/, 'createRancherInstance stamps dev.rancher.io/owner');
  assert.match(listFn, /metadata\?\.labels\?\.\['dev\.rancher\.io\/owner'\] === owner/, 'listRanchers filters AppInstances by owner');
  assert.match(ec2Fn, /devFetch\(`\$\{ DEV_API \}\/me\/ranchers\/ec2`\)/, 'ec2Ranchers reads per-person dev-api route');
  assert.doesNotMatch(ec2Fn, /dev-rancher-ec2/, 'ec2Ranchers no longer reads shared dev-system/dev-rancher-ec2');
});

test('P4.5 ranchers.ts: listRanchers filters out other owners and unowned instances at runtime', async() => {
  const src = read('ranchers.ts');

  fs.writeFileSync(path.join(dir, 'ranchers-list.ts'), [
    'type Json = any; type Store = any;',
    'const RANCHER_HA_APP = "rancher-ha"; const RANCHER_SINGLE_APP = "rancher-single"; const APP_INSTANCE = "appsplus.io.appinstance";',
    'const DEV_API = "/dev-api";',
    'const devFetch = (...args: any[]) => (globalThis as any).p4r.devFetch(...args);',
    'const currentOwner = () => (globalThis as any).p4r.currentOwner();',
    'const ownRancherUrl = async() => "https://host.example";',
    'const readClusters = async() => ({ data: [] });',
    'const instanceTargetKept = async(name: string) => ({ id: `instance:${ name }`, name, url: `https://${ name }.example`, kind: "instance", phase: "ready", step: 3, detail: "", since: "" });',
    sliceOf(src, 'async function ec2Ranchers('),
    sliceOf(src, 'export async function listRanchers('),
  ].join('\n'));
  const { listRanchers } = await import(`${ pathToFileURL(path.join(dir, 'ranchers-list.ts')).href }?${ Math.random() }`);

  const fetchCalls = [];

  globalThis.p4r = {
    currentOwner: async() => 'local---u-alice',
    devFetch:     async(url) => {
      fetchCalls.push(url);
      if (url === '/dev-api/me/ranchers/ec2') {
        return { at: '2026-12-12T00:00:00Z', instances: [{ name: 'alice-ec2', state: 'running', url: 'https://alice-ec2.example', ip: '192.0.2.4' }] };
      }

      return { data: [] };
    },
  };
  const store = {
    dispatch: async(action) => (action === 'management/findAll' ? [
      { metadata: { name: 'alice-r1', labels: { 'dev.rancher.io/owner': 'local---u-alice' } }, spec: { app: 'rancher-single' } },
      { metadata: { name: 'bob-r1', labels: { 'dev.rancher.io/owner': 'local---u-bob' } }, spec: { app: 'rancher-single' } },
      { metadata: { name: 'legacy-r1', labels: { 'dev.rancher.io/kind': 'rancher' } }, spec: { app: 'rancher-single' } },
    ] : []),
  };

  const result = await listRanchers(store);

  assert.deepEqual(result.map((r) => r.name), ['This Rancher', 'alice-r1', 'alice-ec2']);
  assert.ok(fetchCalls.includes('/dev-api/me/ranchers/ec2'));
});

// ── P4.6: workbench-defaults-editor ClusterRole ─────────────────────────────────────────────────

test('P4.6 ui-aggregator-install.mjs & api.ts: workbench-defaults-editor ClusterRole is defined, unbound, and installed', () => {
  assert.equal(WORKBENCH_DEFAULTS_EDITOR, 'workbench-defaults-editor');
  const objects = uiAggregatorObjects({ namespace: 'dev-system' });
  const role = objects.defaultsEditorRole;

  assert.ok(role, 'defaultsEditorRole is defined in uiAggregatorObjects');
  assert.equal(role.kind, 'ClusterRole');
  assert.equal(role.metadata.name, 'workbench-defaults-editor');
  assert.deepEqual(role.rules, [{ apiGroups: ['dev.rancher.io'], resources: ['defaults'], verbs: ['update'] }]);
  assert.deepEqual(Object.keys(role.metadata.labels || {}).filter((k) => UI_AGG_AGGREGATE_LABEL.test(k)), []);
  const all = Object.values(objects).filter((o) => o && o.kind);

  assert.ok(!all.some((o) => o.roleRef?.name === WORKBENCH_DEFAULTS_EDITOR), 'bound to no one by default');
  assert.match(read('api-bootstrap.ts'), /ensureVersioned\('rbac\.authorization\.k8s\.io\.clusterroles', null, objects\.defaultsEditorRole\.metadata\.name, objects\.defaultsEditorRole, 'rules', base\)/);
});

// ── P4.7: settings-source.ts uses GET /settings and PATCH /settings ─────────────────────────────

test('P4.7 settings-source.ts & ui-aggregator-api: reads GET /settings, writes PATCH /settings, no direct Steve read', async() => {
  for (const [method, route] of [
    ['POST', '/me/browser/start'],
    ['PUT', '/defaults/layout'],
    ['DELETE', '/defaults/layout'],
    ['PATCH', '/settings'],
    ['PUT', '/me/agent-defaults'],
    ['PUT', '/comment-style'],
    ['PUT', '/actions'],
    ['PUT', '/skills/my-skill'],
    ['PUT', '/tours/intro'],
    ['PUT', '/me/ranchers/ec2'],
    ['POST', '/github/signin/login'],
    ['DELETE', '/browser/tabs/tab1'],
  ]) {
    assert.ok(uiAggDevApiAllowed(method, route), `ui-aggregator-api forwards ${ method } ${ route }`);
  }

  const src = read('settings-source.ts');

  assert.doesNotMatch(src, /v1\/configmaps/, 'no direct Steve ConfigMap read in settings-source.ts');
  assert.match(src, /\$\{ DEV_API \}\/settings/);

  const devSettingsUrl = pathToFileURL(path.join(PKG, 'dev-settings.mjs')).href;
  const setupHoldUrl = pathToFileURL(path.join(PKG, 'setup-hold.mjs')).href;
  const rewritten = src
    .replace("import { reactive } from 'vue';", 'const reactive = <T>(o: T): T => o;')
    .replace("import { devFetch, DEV_API } from './api';", 'const DEV_API = "/dev-api"; const devFetch = (...args: any[]) => (globalThis as any).p4s.devFetch(...args);')
    .replace("import { whenLoggedIn } from './dashboard-app';", 'const whenLoggedIn = (fn: () => void) => fn();')
    .replace("from './dev-settings.mjs'", `from '${ devSettingsUrl }'`)
    .replace("from './setup-hold.mjs'", `from '${ setupHoldUrl }'`);

  fs.writeFileSync(path.join(dir, 'settings-source.ts'), rewritten);
  const {
    readDevSettings, patchDevSettings, settingsSource,
  } = await import(`${ pathToFileURL(path.join(dir, 'settings-source.ts')).href }?${ Math.random() }`);

  const calls = [];

  globalThis.p4s = {
    devFetch: async(url, init) => {
      calls.push({ url, method: init?.method || 'GET', body: init?.body });
      if (init?.method === 'PATCH') {
        return { ok: true };
      }

      return {
        extensionRepo:     'org/ext',
        instanceAdminOrgs: ['12345', '67890'],
        suseLab:           'on',
        jiraTriageOwner:   { login: 'alice', label: 'Alice' },
      };
    },
  };

  await readDevSettings();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/dev-api/settings');
  assert.equal(calls[0].method, 'GET');
  assert.equal(settingsSource.read, true);
  assert.equal(settingsSource.settings.extensionRepo, 'org/ext');
  assert.deepEqual(settingsSource.settings.instanceAdminOrgs, ['12345', '67890']);
  assert.equal(settingsSource.settings.suseLab, 'on');
  assert.deepEqual(settingsSource.settings.jiraTriageOwner, { login: 'alice', label: 'Alice' });

  calls.length = 0;
  await patchDevSettings({ suseLab: 'off' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/dev-api/settings');
  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].body, JSON.stringify({ suseLab: 'off' }));
  assert.equal(calls[1].method, 'GET');
});
