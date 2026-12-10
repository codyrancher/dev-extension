// Multi-user phase 2, P2.11's layout-store.mjs (B): a person's own layout over the cluster's over the default, as
// `{ layout, source }`; whose place a write goes to (their own once `docs` is moved, the cluster's for the legacy
// record before adoption, nobody else's); what a write must be. Over a fake of the ConfigMaps it is handed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  layoutStoreFor, layoutStoreOwn, layoutStoreCheck, LAYOUT_STORE_CLUSTER, LAYOUT_STORE_KEY, LAYOUT_STORE_MAP, LAYOUT_STORE_MAX,
} from '../dev-api/layout-store.mjs';
import { MY_WORK_LAYOUT, layoutOf, defaultLayout } from '../home-layout.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const yaml = createRequire(path.join(PKG, 'package.json'))('js-yaml');

const A = {
  owner: 'local---u-alex1', userId: 'u-alex1', moved: ['secrets', 'prefs', 'docs', 'automations'],
};
const LEGACY = {
  owner: 'local---u-alex1', userId: 'u-alex1', moved: [], legacy: true,
};
const D = {
  owner: 'local---u-dana1', userId: 'u-dana1', moved: [],
};
const OWN = 'v: 1\nwidgets:\n  - type: next-up\n';
const CLUSTER = 'v: 1\nwidgets:\n  - type: workspaces\n';

/** ConfigMaps by `<namespace>/<name>`, and what was asked of them. */
function maps(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, data]) => [k, { data: { ...data }, labels: {} }]));
  const log = [];

  return {
    store,
    log,
    deps: {
      read: async(ns, name) => {
        log.push(`read ${ ns }/${ name }`);
        if (store.get('fail') && ns !== 'dev-system') {
          throw Object.assign(new Error('the apiserver answered 500'), { status: 500 });
        }

        return store.get(`${ ns }/${ name }`)?.data ?? null;
      },
      write: async(ns, name, data, { owner }) => {
        log.push(`write ${ ns }/${ name }`);
        const was = store.get(`${ ns }/${ name }`);

        store.set(`${ ns }/${ name }`, { data: { ...(was?.data || {}), ...data }, labels: was ? was.labels : (owner ? { 'dev.rancher.io/owner': owner } : {}) });
      },
      remove: async(ns, name) => {
        log.push(`remove ${ ns }/${ name }`);
        store.delete(`${ ns }/${ name }`);
      },
    },
  };
}

test('the names are home-layout.mjs\'s, and person-docs\' copy is where the store reads it', () => {
  assert.deepEqual(LAYOUT_STORE_CLUSTER, { namespace: MY_WORK_LAYOUT.namespace, name: MY_WORK_LAYOUT.name });
  assert.equal(LAYOUT_STORE_KEY, MY_WORK_LAYOUT.key);
  assert.match(fs.readFileSync(path.join(PKG, 'dev-api/migrate-p2-docs.mjs'), 'utf8'), /`dev-my-work`, when there is one, to\n\/\/\s+`dev-u-<id>\/my-work`/);
  assert.equal(LAYOUT_STORE_MAP, 'my-work');
});

test('own over the cluster\'s over the default, each said by its source', async() => {
  const m = maps({ 'dev-u-u-alex1/my-work': { [LAYOUT_STORE_KEY]: OWN }, 'dev-system/dev-my-work': { [LAYOUT_STORE_KEY]: CLUSTER, README: 'kept' } });
  const store = layoutStoreFor(m.deps);

  assert.deepEqual(await store.read(A), { layout: OWN, source: 'own' });
  assert.deepEqual(await store.read(D), { layout: CLUSTER, source: 'cluster' }, 'D has nothing of their own moved yet');
  assert.deepEqual(await store.read(LEGACY), { layout: CLUSTER, source: 'cluster' }, 'before adoption, the legacy person\'s is the cluster\'s');
  m.store.delete('dev-u-u-alex1/my-work');
  assert.deepEqual(await store.read(A), { layout: CLUSTER, source: 'cluster' });
  m.store.set('dev-u-u-alex1/my-work', { data: { [LAYOUT_STORE_KEY]: '   \n' } });
  assert.deepEqual(await store.read(A), { layout: CLUSTER, source: 'cluster' }, 'an empty one is none');
  m.store.delete('dev-system/dev-my-work');
  assert.deepEqual(await store.read(A), { layout: '', source: 'default' });
  // What the page draws for each: the default for ''.
  assert.deepEqual(layoutOf(undefined).widgets.map((w) => w.type), layoutOf(defaultLayout()).widgets.map((w) => w.type));
  assert.deepEqual(layoutOf(yaml.load(OWN, { schema: yaml.CORE_SCHEMA })).problems, [], 'the fixture is a layout the page takes');
  // Mutation: read the cluster's first, and A's own is not what A gets.
  m.store.set('dev-u-u-alex1/my-work', { data: { [LAYOUT_STORE_KEY]: OWN } });
  m.store.set('dev-system/dev-my-work', { data: { [LAYOUT_STORE_KEY]: CLUSTER } });
  assert.equal((await store.read(A)).source, 'own');
});

test('a failed read of a person\'s own is a failure, never the cluster\'s layout in its place', async() => {
  const m = maps({ 'dev-system/dev-my-work': { [LAYOUT_STORE_KEY]: CLUSTER } });

  m.store.set('fail', { data: {} });
  await assert.rejects(layoutStoreFor(m.deps).read(A), /500/);
  assert.deepEqual(await layoutStoreFor(m.deps).read(D), { layout: CLUSTER, source: 'cluster' }, 'nobody\'s own is read for D');
});

test('writes: A\'s own, labeled A\'s; the legacy record\'s person the cluster\'s, keeping its README; anyone else refused', async() => {
  const m = maps({ 'dev-system/dev-my-work': { [LAYOUT_STORE_KEY]: CLUSTER, README: 'kept' } });
  const store = layoutStoreFor(m.deps);

  assert.deepEqual(await store.write(A, OWN), { layout: OWN, source: 'own' });
  assert.deepEqual(m.store.get('dev-u-u-alex1/my-work'), { data: { [LAYOUT_STORE_KEY]: OWN }, labels: { 'dev.rancher.io/owner': A.owner } });
  assert.deepEqual(m.store.get('dev-system/dev-my-work').data, { [LAYOUT_STORE_KEY]: CLUSTER, README: 'kept' }, 'the cluster\'s untouched');
  // Back to the default: A's own goes, and the cluster's is A's again.
  assert.deepEqual(await store.remove(A), { layout: CLUSTER, source: 'cluster' });
  assert.equal(m.store.has('dev-u-u-alex1/my-work'), false);
  // Before adoption (2.2): the legacy person's write is the cluster's, as today.
  assert.deepEqual(await store.write(LEGACY, OWN), { layout: OWN, source: 'cluster' });
  assert.deepEqual(m.store.get('dev-system/dev-my-work').data, { [LAYOUT_STORE_KEY]: OWN, README: 'kept' });
  assert.deepEqual(m.store.get('dev-system/dev-my-work').labels, {}, 'no owner on the cluster\'s');
  await store.remove(LEGACY);
  assert.equal(m.store.has('dev-system/dev-my-work'), false);
  // D before Finish, and a person scope with nothing moved: 409, and nothing is written.
  const before = m.log.length;

  await assert.rejects(store.write(D, OWN), (e) => e.status === 409);
  await assert.rejects(store.remove(D), (e) => e.status === 409);
  assert.deepEqual(m.log.slice(before), []);
  // A person scope (person-scope.mjs) says moved by a function.
  assert.equal(layoutStoreOwn({ userId: 'u-alex1', moved: (k) => k === 'docs' }), 'dev-u-u-alex1');
  assert.equal(layoutStoreOwn({ userId: 'u-alex1', moved: () => false }), '');
  assert.equal(layoutStoreOwn({ ...A, legacy: true }), '', 'never the legacy record');
  assert.equal(layoutStoreOwn({ ...A, userId: '../x' }), '');
  assert.deepEqual(store.place(A), { namespace: 'dev-u-u-alex1', name: 'my-work', source: 'own' });
  assert.equal(store.place(D), null);
});

test('what a write must be: text, not empty, at most 64 KB, a mapping; a bad one is 400 and writes nothing', async() => {
  for (const ok of [OWN, '# My Work\n---\nv: 1\n', '{ v: 1, widgets: [] }', '"v": 1\n', 'widgets: []\r\n']) {
    assert.equal(layoutStoreCheck(ok), '', JSON.stringify(ok));
  }
  for (const [bad, why] of [
    [undefined, /YAML text/], ['', /empty; DELETE/], ['  \n# only\n', /not a YAML mapping/], ['- type: next-up\n', /not a YAML mapping/],
    ['just words', /not a YAML mapping/], ['[1, 2]', /not a YAML mapping/], [`v: 1\n${ 'x'.repeat(LAYOUT_STORE_MAX) }`, /larger than 65536/], ['v: 1\u0000', /not text/],
  ]) {
    assert.match(layoutStoreCheck(bad), why, JSON.stringify(bad)?.slice(0, 40));
  }
  const m = maps();

  await assert.rejects(layoutStoreFor(m.deps).write(A, '- a list'), (e) => e.status === 400 && /mapping/.test(e.message));
  assert.deepEqual(m.log, []);
});

test('the module follows the inlining rules: one prefix, and only person-id.mjs imported', () => {
  const source = fs.readFileSync(path.join(PKG, 'dev-api/layout-store.mjs'), 'utf8');

  assert.deepEqual([...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]), ['../person-id.mjs']);
  for (const m of source.matchAll(/^(?:export )?(?:async )?(?:function|const|let) (\w+)/gm)) {
    assert.match(m[1], /^(layoutStore|LAYOUT_STORE_)/, m[1]);
  }
  assert.doesNotMatch(source, /import\.meta/);
});
