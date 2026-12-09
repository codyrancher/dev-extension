// Multi-user P1.7, the render's half (builder C): no credential in an Installation's spec.values (spec S14).
//
//   - render-core.mjs reads the values Secret an Installation names, and only its own; rendering from it is exactly
//     rendering from spec.values; one that names a Secret not there yet is held back (a preview would otherwise fetch
//     with `Bearer none`);
//   - dev-api/render-bundles.mjs: the fingerprint follows the Secret by uid and resourceVersion, never its data, and
//     an Installation that names none keeps the fingerprint it had; P1.9a's gate is asked only for a render that
//     would restart a workspace's pod;
//   - dev-api/migrate-p1-values.mjs (`appinstance-values`): plan names keys and hashes, never a value; apply moves the
//     keys into the Secret in the aggregator's shape with a byte-identical render; restore puts them back;
//   - the page: ranchers.ts writes a new Rancher's credentials through writeInstanceValues and none into spec.values,
//     and the Apps Plus model renders from the Secret and holds back without it.
//
// The values here are words, not tokens: nothing in this file is a credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  renderValuesSecretName, renderSecretValues, renderValuesHold, renderValuesGiven, renderMissingValues, mergeAppValues, renderAppTemplates,
  RENDER_VALUES_ANNOTATION, RENDER_VALUES_KEYS,
} from '../render-core.mjs';
import {
  renderFingerprint, renderWanted, renderPodTemplate, renderRollTemplate, renderRollGate,
} from '../dev-api/render-bundles.mjs';
import { MIGRATE_P1_VALUES, migrateP1ValuesClassify } from '../dev-api/migrate-p1-values.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const B64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const clone = (o) => JSON.parse(JSON.stringify(o));

const previewApp = () => ({
  metadata: { name: 'preview', labels: {} },
  spec:     {
    values:    { sourceToken: 'none', sourceUrl: '' },
    templates: [{ name: 'job.yaml', content: 'kind: Job\nmetadata:\n  name: ${install}\nenv: "Bearer ${sourceToken}" from ${sourceUrl}\n' }],
  },
});
const rancherApp = () => ({
  metadata: { name: 'rancher-single', labels: {} },
  spec:     {
    values:    {
      adminPassword: '', agentToken: '', githubClientSecret: '', cloudCredentials: '# no cloud credentials selected', image: 'rancher:v1',
    },
    templates: [{ name: 'r.yaml', content: 'bootstrapPassword: "${adminPassword}"\nagent: ${agentToken}\nsecret: ${githubClientSecret}\n${cloudCredentials}\nimage: ${image}\n' }],
  },
});
const installation = (name, app, values, extra = {}) => ({
  apiVersion: 'appsplus.io/v1alpha1',
  kind:       'AppInstance',
  metadata:   {
    name, uid: `uid-${ name }`, resourceVersion: '1', ...(extra.metadata || {}), labels: { 'dev.rancher.io/owner': 'local---u-owner1', ...(extra.metadata?.labels || {}) },
  },
  spec: {
    app, namespace: 'ns-1', targets: [{ clusterName: 'local' }], values, ...(extra.spec || {}),
  },
});
const valuesSecret = (name, data, extra = {}) => ({
  apiVersion: 'v1',
  kind:       'Secret',
  type:       'Opaque',
  metadata:   {
    name: `dev-values-${ name }`, namespace: 'dev-system', uid: `secret-uid-${ name }`, resourceVersion: '7', labels: { 'dev.rancher.io/kind': 'values' }, ownerReferences: [{ kind: 'AppInstance', name, uid: `uid-${ name }` }], ...(extra.metadata || {}),
  },
  data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, B64(v)])),
});
const named = (instance) => ({ ...instance, metadata: { ...instance.metadata, annotations: { [RENDER_VALUES_ANNOTATION]: `dev-values-${ instance.metadata.name }` } } });

// ── render-core.mjs ───────────────────────────────────────────────────────────────────────────────

test('the values Secret: only the one named after the Installation, only the five keys, decoded as UTF-8', () => {
  const plain = installation('pv-1', 'preview', {});

  assert.equal(renderValuesSecretName(plain), '');
  assert.equal(renderValuesSecretName(named(plain)), 'dev-values-pv-1');
  // Naming another Installation's Secret, or any Secret, names none.
  for (const other of ['dev-values-pv-2', 'dev-secrets-local', 'dev-values-']) {
    assert.equal(renderValuesSecretName({ ...plain, metadata: { ...plain.metadata, annotations: { [RENDER_VALUES_ANNOTATION]: other } } }), '', other);
  }
  const secret = valuesSecret('pv-1', { sourceToken: 'wörd-1', agentToken: 'word-2', image: 'not-read' });

  assert.deepEqual(renderSecretValues(secret), { agentToken: 'word-2', sourceToken: 'wörd-1' });
  assert.deepEqual(renderSecretValues(null), {});
  assert.deepEqual(RENDER_VALUES_KEYS, ['adminPassword', 'agentToken', 'cloudCredentials', 'githubClientSecret', 'sourceToken']);
});

test('a render from the Secret is exactly the render from spec.values; the Secret wins over a copy left in the spec', () => {
  const app = previewApp();
  const before = installation('pv-1', 'preview', { sourceToken: 'word-1', sourceUrl: 'https://example.test/x.tgz' });
  const after = named(installation('pv-1', 'preview', { sourceUrl: 'https://example.test/x.tgz' }));
  const secret = valuesSecret('pv-1', { sourceToken: 'word-1' });

  assert.deepEqual(renderAppTemplates(app, after, renderSecretValues(secret)), renderAppTemplates(app, before));
  assert.deepEqual(mergeAppValues(app, after, renderSecretValues(secret)), mergeAppValues(app, before));
  assert.deepEqual(renderWanted(app, after, null, secret), renderWanted(app, before, null));
  assert.equal(mergeAppValues(app, named(before), { sourceToken: 'word-9' }).sourceToken, 'word-9');
  // Without the Secret, the App's default would go out: the reason it is held back.
  assert.match(renderWanted(app, after, null, null)[0].spec.resources[0].content, /Bearer none/);
});

test('held back while the Secret it names is missing; nothing changes for one that names none', () => {
  const plain = installation('pv-1', 'preview', { sourceToken: 'word-1' });
  const after = named(installation('pv-1', 'preview', {}));

  assert.equal(renderValuesHold(plain, null), '');
  assert.equal(renderValuesHold(after, null), 'its values Secret dev-system/dev-values-pv-1 does not exist yet');
  assert.equal(renderValuesHold(after, valuesSecret('pv-1', { sourceToken: 'word-1' })), '');
  // What it still owes: a page's state counts the Secret's keys as given when it names one; a read Secret is exact.
  const app = { ...previewApp(), spec: { ...previewApp().spec, values: { sourceToken: '' } } };

  assert.deepEqual(renderMissingValues(app, installation('pv-1', 'preview', {})), ['sourceToken']);
  assert.deepEqual(renderMissingValues(app, after), []);
  assert.deepEqual(renderMissingValues(app, after, {}), ['sourceToken']);
  assert.deepEqual(renderMissingValues(app, after, { sourceToken: 'word-1' }), []);
  assert.deepEqual(renderValuesGiven(installation('pv-1', 'preview', {}), undefined), {});
});

// ── dev-api/render-bundles.mjs ────────────────────────────────────────────────────────────────────

test('the fingerprint: unchanged for an Installation that names no Secret, and follows the Secret it names by version, never by data', () => {
  const app = previewApp();
  const plain = installation('pv-1', 'preview', { sourceToken: 'word-1' });
  const after = named(installation('pv-1', 'preview', {}));
  const secret = valuesSecret('pv-1', { sourceToken: 'word-1' });

  assert.equal(renderFingerprint(app, plain, secret), renderFingerprint(app, plain), 'a Secret it does not name is not read');
  assert.match(renderFingerprint(app, plain), /^1\.[0-9a-f]{8}\.[0-9a-f]{8}$/, 'the shape it had before P1.7');
  const fp = renderFingerprint(app, after, secret);

  assert.match(fp, /^1\.[0-9a-f]{8}\.[0-9a-f]{8}\.[0-9a-f]{8}$/);
  assert.notEqual(renderFingerprint(app, after, { ...secret, metadata: { ...secret.metadata, resourceVersion: '8' } }), fp, 'a write of the Secret renders again');
  assert.equal(renderFingerprint(app, after, { ...secret, data: { sourceToken: B64('word-2') } }), fp, 'its data is not in the stamp');
  assert.ok(!fp.includes(hash('word-1').slice(0, 8)));
});

const deployment = (image, extra = '') => [
  'apiVersion: v1', 'kind: ConfigMap', 'data:', `  note: ${ extra }`, '---',
  'apiVersion: apps/v1', 'kind: Deployment', 'metadata:', '  name: ws', 'spec:', '  replicas: 1', '  template:', '    metadata:', '      labels:', '        app: ws',
  '    spec:', '      containers:', '        - name: workspace', `          image: ${ image }`, '          env:', '            - name: A', '              value: "1"',
  '        - name: sidecar', '          image: side:1', '      volumes:', '        - name: tree', '',
].join('\n');
const wsApp = () => ({ metadata: { name: 'lte-workspace', labels: { 'dev.rancher.io/kind': 'workspace' } } });
const specOf = (content) => ({ resources: [{ name: 'r.yaml', content }], targets: [{ clusterName: 'local' }], defaultNamespace: 'ns-1' });

test('P1.9a: the pod template is read from the rendered Deployment, its containers by name and image, not its env', () => {
  const t = renderPodTemplate(specOf(deployment('img:1')).resources);

  assert.deepEqual(t.spec, { containers: [{ name: 'workspace', image: 'img:1' }, { name: 'sidecar', image: 'side:1' }] });
  assert.match(t.text, /^ {4}metadata:/);
  assert.doesNotMatch(t.text, /kind: ConfigMap/);
  assert.equal(renderPodTemplate([{ name: 'c.yaml', content: 'kind: ConfigMap\n' }]), null);
});

test('P1.9a: the gate is asked only when a workspace pod would restart, and its answer decides', async() => {
  const held = { spec: specOf(deployment('img:1')) };
  const asked = [];
  const gate = {
    check: async(workspace, template) => {
      asked.push([workspace, template.spec.containers[0].image]);

      return { roll: false, waiting: 'dev-shell', why: 'a command is running' };
    },
  };
  const ws = installation('lte-a', 'lte-workspace', {});

  assert.equal(renderRollTemplate(previewApp(), held, specOf(deployment('img:2'))), null, 'not a workspace App');
  assert.equal(renderRollTemplate(wsApp(), null, specOf(deployment('img:2'))), null, 'a first render starts a pod');
  assert.equal(renderRollTemplate(wsApp(), held, specOf(deployment('img:1', 'changed'))), null, 'outside the pod template');
  assert.deepEqual(await renderRollGate(gate, wsApp(), ws, held, specOf(deployment('img:1', 'changed'))), { roll: true });
  assert.deepEqual(asked, []);
  assert.deepEqual(await renderRollGate(gate, wsApp(), ws, held, specOf(deployment('img:2'))), { roll: false, waiting: 'dev-shell', why: 'a command is running' });
  assert.deepEqual(asked, [['lte-a', 'img:2']]);
  assert.deepEqual(await renderRollGate(null, wsApp(), ws, held, specOf(deployment('img:2'))), { roll: true }, 'no gate, nothing waits');
});

// ── dev-api/migrate-p1-values.mjs ─────────────────────────────────────────────────────────────────

/** A cluster of Installations, Apps and Secrets, with the JSON patch and the conflicts the apiserver has. */
function fakeCluster({ instances = [], apps = [], secrets = [] }) {
  const store = {
    appinstances: new Map(instances.map((o) => [o.metadata.name, clone(o)])),
    apps:         new Map(apps.map((o) => [o.metadata.name, clone(o)])),
    secrets:      new Map(secrets.map((o) => [o.metadata.name, clone(o)])),
  };
  const writes = [];
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const pointer = (p) => p.split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  const jsonPatch = (doc, ops) => {
    const out = clone(doc);

    for (const op of ops) {
      const keys = pointer(op.path);
      const last = keys.pop();
      const parent = keys.reduce((o, k) => o?.[k], out);

      if (parent === undefined) {
        throw fail(422, `no ${ op.path }`);
      }
      if (op.op === 'test' && JSON.stringify(parent[last]) !== JSON.stringify(op.value)) {
        throw fail(422, `test failed at ${ op.path }`);
      }
      if (op.op === 'add') {
        parent[last] = op.value;
      }
      if (op.op === 'remove') {
        if (!(last in parent)) {
          throw fail(422, `no ${ op.path }`);
        }
        delete parent[last];
      }
    }

    return out;
  };
  const k8s = async(url, init = {}) => {
    const method = init.method || 'GET';
    const m = url.match(/\/(appinstances|apps|secrets)(?:\/([^/?]+))?$/);
    const kind = store[m[1]];
    const name = m[2] && decodeURIComponent(m[2]);

    if (method !== 'GET') {
      writes.push([method, m[1], name || JSON.parse(init.body).metadata.name, init.headers?.['content-type'] || '']);
    }
    if (method === 'GET') {
      if (!name) {
        return { items: [...kind.values()].map(clone) };
      }
      if (!kind.has(name)) {
        throw fail(404, 'not found');
      }

      return clone(kind.get(name));
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body);

      if (kind.has(body.metadata.name)) {
        throw fail(409, 'exists');
      }
      kind.set(body.metadata.name, { ...body, metadata: { ...body.metadata, uid: `secret-uid-${ body.metadata.name }`, resourceVersion: '1' } });

      return clone(kind.get(body.metadata.name));
    }
    if (!kind.has(name)) {
      throw fail(404, 'not found');
    }
    if (method === 'PUT') {
      const body = JSON.parse(init.body);

      if (body.metadata.resourceVersion !== kind.get(name).metadata.resourceVersion) {
        throw fail(409, 'conflict');
      }
      kind.set(name, { ...body, metadata: { ...body.metadata, uid: kind.get(name).metadata.uid, resourceVersion: String(Number(body.metadata.resourceVersion) + 1) } });

      return clone(kind.get(name));
    }
    if (method === 'PATCH') {
      assert.equal(init.headers?.['content-type'], 'application/json-patch+json');
      const next = jsonPatch(kind.get(name), JSON.parse(init.body));

      next.metadata.resourceVersion = String(Number(next.metadata.resourceVersion) + 1);
      kind.set(name, next);

      return clone(next);
    }
    if (method === 'DELETE') {
      kind.delete(name);

      return {};
    }
    throw fail(405, method);
  };

  return { store, writes, deps: { k8s, hash } };
}

const ADMIN = 'admin-word-0';
const AGENT = 'agent-word-1';
const CLIENT = 'client-word-2';
const CLOUD = 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: cc-1\n';
const SOURCE = 'source-word-3';
const cluster = () => fakeCluster({
  apps:      [previewApp(), rancherApp(), { metadata: { name: 'plain' }, spec: { values: {}, templates: [] } }],
  instances: [
    installation('pv-1', 'preview', { sourceToken: SOURCE, sourceUrl: 'https://example.test/x.tgz' }),
    installation('r-1', 'rancher-single', {
      adminPassword: ADMIN, agentToken: AGENT, githubClientSecret: CLIENT, cloudCredentials: CLOUD, image: 'rancher:v2',
    }, { spec: { provisionCluster: { enabled: true } }, metadata: { labels: { 'dev.rancher.io/kind': 'rancher' } } }),
    installation('nothing-1', 'plain', { image: 'x' }),
    installation('odd-1', 'preview', { sourceToken: SOURCE }, { metadata: { annotations: { [RENDER_VALUES_ANNOTATION]: 'dev-values-pv-1' } } }),
  ],
});

test('plan: every Installation with a credential key, by uid and key; a short hash of each value and never the value; it writes nothing', async() => {
  const c = cluster();
  const report = await MIGRATE_P1_VALUES.plan(c.deps);

  assert.equal(MIGRATE_P1_VALUES.name, 'appinstance-values');
  assert.deepEqual(report.items.map((i) => [i.id, i.name, i.keys, i.renders, i.named]), [
    ['uid-pv-1', 'pv-1', ['sourceToken'], 'dev-api', false],
    ['uid-r-1', 'r-1', ['adminPassword', 'agentToken', 'cloudCredentials', 'githubClientSecret'], 'browser', false],
  ]);
  assert.deepEqual(report.counts, { installations: 2, keys: 5, left: 1 });
  assert.deepEqual(report.notes.left, [{ name: 'odd-1', why: 'it names dev-values-pv-1 as its values Secret, which is not its own' }]);
  assert.equal(report.items[1].hashes.agentToken, hash(AGENT).slice(0, 16));
  const text = JSON.stringify(report);

  for (const value of [ADMIN, AGENT, CLIENT, SOURCE, 'cc-1']) {
    assert.ok(!text.includes(value), 'no value in the report');
  }
  assert.deepEqual(c.writes, []);
  // Pure, from the list.
  assert.deepEqual(migrateP1ValuesClassify([], c.deps).items, []);
});

test('apply: the Secret in the aggregator\'s shape, then the name on and the keys out in one tested patch; the render is byte-identical', async() => {
  const c = cluster();
  const { items } = await MIGRATE_P1_VALUES.plan(c.deps);
  const before = new Map(['pv-1', 'r-1'].map((n) => {
    const i = c.store.appinstances.get(n);

    return [n, renderWanted(c.store.apps.get(i.spec.app), i, null)];
  }));

  for (const item of items) {
    assert.deepEqual(await MIGRATE_P1_VALUES.apply(item, c.deps), { id: item.id, state: 'applied' });
  }
  const r = c.store.appinstances.get('r-1');
  const secret = c.store.secrets.get('dev-values-r-1');

  assert.equal(r.metadata.annotations[RENDER_VALUES_ANNOTATION], 'dev-values-r-1');
  assert.deepEqual(Object.keys(r.spec.values).sort(), ['image']);
  assert.deepEqual({
    type: secret.type, namespace: secret.metadata.namespace, labels: secret.metadata.labels, owners: secret.metadata.ownerReferences,
  }, {
    type:      'Opaque',
    namespace: 'dev-system',
    labels:    { 'dev.rancher.io/kind': 'values', 'dev.rancher.io/owner': 'local---u-owner1' },
    owners:    [{
      apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name: 'r-1', uid: 'uid-r-1',
    }],
  });
  assert.deepEqual(renderSecretValues(secret), {
    adminPassword: ADMIN, agentToken: AGENT, cloudCredentials: CLOUD, githubClientSecret: CLIENT,
  });
  for (const n of ['pv-1', 'r-1']) {
    const i = c.store.appinstances.get(n);
    const app = c.store.apps.get(i.spec.app);
    const s = c.store.secrets.get(`dev-values-${ n }`);

    assert.equal(JSON.stringify(renderWanted(app, i, null, s)), JSON.stringify(before.get(n)), `${ n } renders the same, byte for byte`);
    assert.equal(renderValuesHold(i, s), '');
    for (const key of RENDER_VALUES_KEYS) {
      assert.ok(!(key in i.spec.values), `${ n } holds no ${ key } in spec.values`);
    }
  }
  // The Secret before the Installation, and the Installation by a JSON patch.
  assert.deepEqual(c.writes.filter((w) => w[2] === 'r-1' || w[2] === 'dev-values-r-1').map((w) => [w[0], w[1], w[3]]), [
    ['POST', 'secrets', ''], ['PATCH', 'appinstances', 'application/json-patch+json'],
  ]);
  // Again: already done, nothing written.
  const n = c.writes.length;

  for (const item of items) {
    assert.equal((await MIGRATE_P1_VALUES.apply(item, c.deps)).state, 'already');
  }
  assert.equal(c.writes.length, n);
});

test('apply refuses what the plan did not see: a changed value, another Installation of the name, a Secret not its own, an App gone', async() => {
  const changed = cluster();
  const { items } = await MIGRATE_P1_VALUES.plan(changed.deps);

  changed.store.appinstances.get('pv-1').spec.values.sourceToken = 'source-word-4';
  assert.deepEqual(await MIGRATE_P1_VALUES.apply(items[0], changed.deps), { id: 'uid-pv-1', state: 'skipped', why: 'its values changed since the plan' });
  const other = cluster();

  other.store.appinstances.get('pv-1').metadata.uid = 'uid-new';
  assert.equal((await MIGRATE_P1_VALUES.apply(items[0], other.deps)).state, 'skipped');
  const foreign = cluster();

  foreign.store.secrets.set('dev-values-pv-1', valuesSecret('pv-1', { sourceToken: SOURCE }, { metadata: { labels: {}, ownerReferences: [] } }));
  assert.match((await MIGRATE_P1_VALUES.apply(items[0], foreign.deps)).why, /is not this Installation's values Secret/);
  const noApp = cluster();

  noApp.store.apps.delete('preview');
  assert.equal((await MIGRATE_P1_VALUES.apply(items[0], noApp.deps)).why, 'there is no App preview to check its render against');
  for (const c of [changed, other, foreign, noApp]) {
    assert.deepEqual(c.writes, [], 'nothing written');
  }
});

test('restore: the values back in spec.values from the Secret, the name off, the Secret it made deleted; one named before keeps its Secret', async() => {
  const c = cluster();
  const { items } = await MIGRATE_P1_VALUES.plan(c.deps);
  const original = clone(c.store.appinstances.get('r-1').spec.values);

  for (const item of items) {
    await MIGRATE_P1_VALUES.apply(item, c.deps);
  }
  for (const item of items) {
    assert.deepEqual(await MIGRATE_P1_VALUES.restore(item, c.deps), { id: item.id, state: 'restored' });
  }
  const r = c.store.appinstances.get('r-1');

  assert.deepEqual(r.spec.values, original);
  assert.equal(r.metadata.annotations?.[RENDER_VALUES_ANNOTATION], undefined);
  assert.equal(c.store.secrets.size, 0);
  assert.equal((await MIGRATE_P1_VALUES.restore(items[0], c.deps)).state, 'nothing');

  // A preview made since P1.7 that still had an old key: its Secret and its name are its own, and stay.
  const d = fakeCluster({
    apps:      [previewApp()],
    instances: [named(installation('pv-2', 'preview', { sourceToken: SOURCE, sourceUrl: 'u' }))],
    secrets:   [valuesSecret('pv-2', { sourceToken: SOURCE })],
  });
  const plan = await MIGRATE_P1_VALUES.plan(d.deps);

  assert.equal(plan.items[0].named, true);
  assert.equal((await MIGRATE_P1_VALUES.apply(plan.items[0], d.deps)).state, 'applied');
  assert.equal((await MIGRATE_P1_VALUES.restore(plan.items[0], d.deps)).state, 'restored');
  assert.equal(d.store.appinstances.get('pv-2').metadata.annotations[RENDER_VALUES_ANNOTATION], 'dev-values-pv-2');
  assert.ok(d.store.secrets.has('dev-values-pv-2'));
});

// ── the page ──────────────────────────────────────────────────────────────────────────────────────

const fnOf = (source, start) => {
  const at = source.indexOf(start);

  assert.ok(at >= 0, start);
  const end = source.indexOf('\n}\n', at);

  return source.slice(at, end + 2);
};

test('no write path puts a credential key in spec.values: a new Rancher\'s go through writeInstanceValues, and the model renders from the Secret', () => {
  const create = fnOf(read('ranchers.ts'), 'export async function createRancherInstance(');

  assert.match(read('ranchers.ts'), /const RANCHER_SECRET_VALUES = \['adminPassword', 'agentToken', 'githubClientSecret', 'cloudCredentials'\];/);
  // The keys leave `values` before the Installation is made with it, and go to the Secret it names after.
  assert.match(create, /for \(const key of RANCHER_SECRET_VALUES\) \{[\s\S]*?delete values\[key\];[\s\S]*?management\/create[\s\S]*?annotations: instanceValuesAnnotation\(clean\)[\s\S]*?spec:[\s\S]*?values,[\s\S]*?await instance\.save\(\);[\s\S]*?await writeInstanceValues\(clean, credentials\);[\s\S]*?await instance\.reconcile\(\);/);
  assert.doesNotMatch(create.slice(create.indexOf('management/create')), /values\.(adminPassword|agentToken|githubClientSecret|cloudCredentials|sourceToken)\s*=/);
  // A key S14 lists is set in no Installation's values anywhere else on the page.
  assert.match(read('previews.ts'), /const \{ sourceToken = '', \.\.\.plain \} = values;/);

  const model = read('models/appsplus.io.appinstance.js');

  assert.match(model, /async secretValues\(\) \{[\s\S]*?\$dispatch\('request', \{ url: `\/v1\/secrets\/\$\{ RENDER_VALUES_NAMESPACE \}\/\$\{ name \}` \}\)/);
  assert.match(model, /async reconcile\(\) \{[\s\S]*?const secretValues = await this\.secretValues\(\);\s+if \(secretValues === null \|\| missingValues\(await this\.resolveApp\(\), this, secretValues\)\.length\) \{\s+return false;/);
  assert.match(fnOf(model.replace(/^ {2}/gm, ''), 'async syncBundle() {'), /renderTemplates\(app, this, secretValues\)/);
  assert.match(fnOf(model.replace(/^ {2}/gm, ''), 'async syncCluster() {'), /mergeValues\(app, this, secretValues\)/);
  assert.match(read('render.ts'), /export function renderTemplates\(app: any, instance: any, secretValues: Record<string, string> = \{\}\): Template\[\] \{\s+return renderAppTemplates\(app, instance, secretValues\)/);
});
