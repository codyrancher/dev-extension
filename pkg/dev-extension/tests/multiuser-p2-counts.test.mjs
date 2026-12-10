// Multi-user phase 2's counts (P2.3, M8 and M9; designs/multi-user/phase2-plan.md 2.8): per person, each kind
// counted where its person reads it, so the counts before Finish and after it compare equal; `unowned` beside them;
// and the runner's `applied`, `label`, `count` and `kept`. GET /system/counts's own code, sliced out of server.mjs,
// runs over a Rancher in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  migrateP1For, migrateP1Counts, migrateP1Effective, migrateP1Applied, MIGRATE_P1_REGISTRY,
} from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P2_REGISTRY } from '../dev-api/migrate-p2.mjs';
import { migrateP2OwnersUnowned } from '../dev-api/migrate-p2-owners.mjs';
import { prefsWriteStored } from '../dev-api/prefs-writes.mjs';
import { personIdNamespace, PERSON_ID_STORE_SECRET } from '../person-id.mjs';
import { MIGRATE_P1_PREVIEWS } from '../dev-api/migrate-p1-previews.mjs';
import { MIGRATE_P1_TOKENS_RANCHER, MIGRATE_P1_TOKENS_GITHUB } from '../dev-api/migrate-p1-tokens.mjs';
import { MIGRATE_P1_VALUES } from '../dev-api/migrate-p1-values.mjs';
import { MIGRATE_P1_GRANTS } from '../dev-api/migrate-p1-grants.mjs';
import { TREE_LINKS_RELINK } from '../dev-api/tree-links.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const A = 'local---u-a';
const B = 'local---u-b';
const LEGACY_A = 'github---123';

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/**
 * Two people before Finish: A's store under a legacy name, A's preferences and two automation definitions, B's of
 * each. `finish(r)` copies A's three kinds as the copy migrations do, and marks them moved; the old ones stay (M5).
 */
function world() {
  const ns = personIdNamespace('u-a');
  const objects = new Map();
  const state = {
    stores: [
      { metadata: { name: 'dev-secrets-github---123', labels: { 'dev.rancher.io/owner': LEGACY_A } }, data: { 'github.token': 'dA==', 'jira.token': 'ag==' } },
      { metadata: { name: 'dev-secrets-local---u-a', labels: { 'dev.rancher.io/owner': A } }, data: { 'figma.key': 'Zg==' } },
      { metadata: { name: 'dev-secrets-local---u-b', labels: { 'dev.rancher.io/owner': B } }, data: { 'github.token': 'Yg==' } },
    ],
    prefs: {
      'dev-prefs-local---u-a': { labels: { 'dev.rancher.io/owner': A }, prefs: { theme: 'dark', seen: 1 } },
      'dev-prefs-local---u-b': { labels: {}, prefs: { theme: 'light' } },
    },
    definitions: [
      { metadata: { name: 'dev-agent-one', labels: { 'dev.rancher.io/owner': LEGACY_A } } },
      { metadata: { name: 'dev-agent-two', labels: { 'dev.rancher.io/owner': A } } },
      { metadata: { name: 'dev-agent-three', labels: {} } },
    ],
    persons: [
      { owner: A, userId: 'u-a', moved: [] },
      { owner: B, userId: 'u-b', moved: [] },
    ],
  };
  const k8s = async(at) => {
    if (at === `/api/v1/namespaces/dev-system/configmaps?labelSelector=dev.rancher.io%2Fkind%3Dagent`) {
      return { items: state.definitions };
    }
    if (at === '/api/v1/namespaces/dev-system/configmaps') {
      return { items: Object.entries(state.prefs).map(([name, p]) => ({ metadata: { name, labels: p.labels } })) };
    }
    if (at.startsWith('/instances')) {
      return { items: [{}, {}] };
    }
    if (objects.has(at)) {
      return structuredClone(objects.get(at));
    }
    if (at === `/api/v1/namespaces/${ ns }/configmaps`) {
      return { items: [...objects].filter(([p]) => p.startsWith(`${ at }/`)).map(([, o]) => o) };
    }
    throw Object.assign(new Error('404'), { status: 404 });
  };
  const strata = fs.mkdtempSync(path.join(os.tmpdir(), 'counts-'));

  fs.mkdirSync(path.join(strata, '.home', '.claude', 'projects'), { recursive: true });
  const { systemCounts } = built({
    fs,
    path,
    k8s,
    STRATA_DIR:         strata,
    STRATA_STORES:      { '': 'notes.db' },
    strataDbAt:         null,
    INSTANCES:          '/instances',
    LABEL_WORKSPACE:    'dev.rancher.io/workspace',
    NAMESPACE:          'dev-system',
    conversationDoc:    async() => ({ items: { one: {}, two: {} } }),
    secretStores:       { get: async() => ({ items: state.stores }) },
    prefsWrites:        { read: async(owner) => ({ prefs: state.prefs[`dev-prefs-${ owner }`].prefs }) },
    people:             { people: async() => state.persons },
    migrationCanonical: async() => (owner) => ({ [A]: A, [LEGACY_A]: A, [B]: B }[owner] || ''),
    personIdNamespace,
    PERSON_ID_STORE_SECRET,
    prefsWriteStored,
    migrateP1Effective,
    migrateP1Counts,
    AGENT_ROOT:         strata,
    autoRunNames:       () => [],
    autoRuns:           () => [],
    assistantDoc:       () => ({ messages: [] }),
    readStoreDoc:       () => ({}),
    assistantFile:      () => '',
    reviewStore:        () => strata,
    countsUnowned:      async() => ({ appinstances: 0 }),
    migrationHash:      sha,
  }, slice('systemCounts'), ['systemCounts']);
  const finish = () => {
    // What secret-store, person-docs and automation-defs leave: A's things in A's namespace, the old ones kept.
    objects.set(`/api/v1/namespaces/${ ns }/secrets/${ PERSON_ID_STORE_SECRET }`, { data: { ...state.stores[1].data, ...state.stores[0].data } });
    objects.set(`/api/v1/namespaces/${ ns }/configmaps/prefs`, { metadata: { name: 'prefs' }, data: { 'prefs.json': JSON.stringify(state.prefs['dev-prefs-local---u-a'].prefs) } });
    objects.set(`/api/v1/namespaces/${ ns }/configmaps/automation-one`, { metadata: { name: 'automation-one' } });
    objects.set(`/api/v1/namespaces/${ ns }/configmaps/automation-two`, { metadata: { name: 'automation-two' } });
    state.persons[0].moved = ['secrets', 'prefs', 'automations'];
  };

  return {
    state, objects, systemCounts, finish, ns,
  };
}

test('the counts before Finish and after it are equal, each moved kind counted where its person reads it', async() => {
  const w = world();
  const before = await w.systemCounts();

  assert.deepEqual(before.unread, []);
  assert.equal(before.counts.automations, 3);
  // By owner: A's two stores (a legacy name and the canonical one) are one, B's is B's.
  assert.deepEqual(Object.keys(before.counts.secretStores), [A, B]);
  assert.deepEqual(Object.keys(before.counts.secretStores[A]).sort(), ['figma.key', 'github.token', 'jira.token']);
  assert.deepEqual(before.counts.preferences, { [A]: ['seen', 'theme'], [B]: ['theme'] });
  w.finish();
  const after = await w.systemCounts();

  assert.deepEqual(after.counts, before.counts);
  assert.equal(after.hash, before.hash);
  // A copy that lost a key is a different count.
  delete w.objects.get(`/api/v1/namespaces/${ w.ns }/secrets/${ PERSON_ID_STORE_SECRET }`).data['jira.token'];
  assert.notEqual((await w.systemCounts()).hash, before.hash);
});

test('a lost copy counts short, and with the people unreadable the moved kinds are unread, not counted where they were', async() => {
  const w = world();

  w.finish();
  w.objects.delete(`/api/v1/namespaces/${ w.ns }/configmaps/automation-one`);
  assert.equal((await w.systemCounts()).counts.automations, 2, 'one copy gone: one fewer');
  w.state.persons = null;
  const none = await w.systemCounts();

  assert.deepEqual(none.unread, ['automations', 'secretStores', 'preferences']);
  assert.equal(none.counts.workspaces, 2);
});

test('`unowned` sits beside the counts, not in their hash; phase 1\'s snapshot is as it was', () => {
  const sources = { workspaces: 2, stores: [{ owner: A, data: { x: '1' } }], prefs: [{ owner: A, fields: { theme: 1 } }] };
  const plain = migrateP1Counts(sources, sha);
  const withUnowned = migrateP1Counts({ ...sources, unowned: { conversations: 3, appinstances: [1], stores: null } }, sha);

  assert.equal(withUnowned.hash, plain.hash);
  assert.deepEqual(withUnowned.unowned, { appinstances: 1, conversations: 3, stores: null });
  assert.deepEqual(withUnowned.counts, plain.counts);
  assert.equal('unowned' in plain, false);
  // Keyed by owner when one is named, whatever the store is called; phase 1's sources name none: keyed by name.
  assert.deepEqual(Object.keys(migrateP1Counts({ stores: [{ name: 'dev-secrets-github---123', owner: A, data: {} }] }, sha).counts.secretStores), [A]);
  assert.deepEqual(Object.keys(migrateP1Counts({ stores: [{ name: 'dev-secrets-x', data: {} }] }, sha).counts.secretStores), ['dev-secrets-x']);
});

test('migrateP1Effective: a moved copy replaces the old, one owner\'s old things count once', () => {
  assert.deepEqual(migrateP1Effective([{ owner: A, data: { a: 1 } }, { owner: A, data: { b: 2 } }, { owner: B, data: { c: 3 } }], [{ owner: B, data: { c: 4 } }]), [
    { owner: A, data: { a: 1, b: 2 } }, { owner: B, data: { c: 4 } },
  ]);
  assert.deepEqual(migrateP1Effective([{ owner: A, data: 2 }, { owner: A, data: 1 }], []), [{ owner: A, data: 3 }]);
  assert.deepEqual(migrateP1Effective([], [{ owner: A, data: 2 }]), [{ owner: A, data: 2 }]);
});

test('the unowned count: the owners kinds, stores and preferences unlabeled, asks, and objects in a person\'s namespace', async() => {
  const ns = personIdNamespace('u-a');
  const partial = {
    [`/api/v1/namespaces/${ ns }/configmaps`]: [
      { metadata: { name: 'kube-root-ca.crt' } }, { metadata: { name: 'person', labels: { 'dev.rancher.io/owner': A } } }, { metadata: { name: 'stray' } },
    ],
    [`/api/v1/namespaces/${ ns }/secrets`]: [{ metadata: { name: 'secrets', labels: { 'dev.rancher.io/owner': A } } }],
  };
  const { countsUnowned } = built({
    ownersMigrationDeps:     async() => ({ kinds: [{ kind: 'appinstances', list: async() => [{ name: 'lte-a', owner: '' }, { name: 'lte-live', owner: '' }, { name: 'lte-b', owner: B }] }] }),
    migrateP2OwnersUnowned,
    peopleRecordsNow:        async() => [{ userId: 'u-a' }],
    personIdNamespace,
    k8s:                     async(at) => ({ items: partial[at] }),
    credentialAsks:          [{ owner: '' }, { owner: A }],
  }, slice('countsUnowned'), ['countsUnowned']);
  const stores = [{ metadata: { labels: {} } }, { metadata: { labels: { 'dev.rancher.io/owner': A } } }];
  const prefs = [{ labels: {} }];

  assert.deepEqual(await countsUnowned(stores, prefs), {
    appinstances: 1, stores: 1, prefs: 1, asks: 1, personObjects: 1,
  });
  assert.deepEqual(await countsUnowned(null, null).then((u) => [u.stores, u.prefs]), [null, null]);
});

/** A migration in memory whose items each end as `states` says. */
function runnerOf(states, { restore = false } = {}) {
  const kept = {};
  const m = {
    name:  'owners',
    label: 'Give every workspace, conversation and record its owner',
    deps:  () => ({}),
    count: (report) => ({ things: report.items.length }),
    plan:  async() => ({ items: states.map((s, i) => ({ id: `i${ i }` })) }),
    apply: async(item) => ({ state: states[Number(item.id.slice(1))], kept: states[Number(item.id.slice(1))] === 'applied' ? [`ConfigMap uid ${ item.id }`] : undefined }),
    ...restore ? { restore: async() => ({ state: 'restored' }) } : {},
  };
  const runner = migrateP1For({
    migrations: [m],
    extra:      MIGRATE_P2_REGISTRY,
    read:       async() => ({ ...kept }),
    write:      async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
  });

  return runner;
}

async function entryAfter(states, opts) {
  const runner = runnerOf(states, opts);
  const planned = await runner.plan('owners');

  await runner.apply('owners', { hash: planned.body.hash });
  await runner.idle();
  if (opts?.restore) {
    await runner.restore('owners', { ids: ['i0'] });
    await runner.idle();
  }

  return (await runner.list()).find((e) => e.name === 'owners');
}

test('the runner\'s applied: every item applied or already; a failure, a skip or a restore is not', async() => {
  assert.equal((await entryAfter(['applied', 'already'])).applied, true);
  assert.equal((await entryAfter(['applied', 'already'])).state, 'applied');
  assert.equal((await entryAfter(['applied', 'failed'])).state, 'failed');
  assert.equal((await entryAfter(['applied', 'failed'])).applied, false);
  assert.equal((await entryAfter(['applied', 'skipped'])).state, 'partial');
  assert.equal((await entryAfter(['applied'], { restore: true })).state, 'restored');
  assert.equal((await entryAfter(['applied'], { restore: true })).applied, false);
  // An empty report is applied; no report is not.
  assert.equal((await entryAfter([])).applied, true);
  const fresh = (await runnerOf([]).list()).find((e) => e.name === 'owners');

  assert.equal(fresh.applied, false);
  assert.equal(fresh.state, 'none');
  assert.equal(migrateP1Applied(null), false);
});

test('the runner\'s entry: label, count and kept; the registry is phase 1\'s six, then phase 2\'s five with slots', async() => {
  const entry = await entryAfter(['applied', 'already']);

  assert.equal(entry.label, 'Give every workspace, conversation and record its owner');
  assert.deepEqual(entry.count, { things: 2 });
  assert.deepEqual(entry.kept, [{ id: 'i0', what: 'ConfigMap uid i0' }]);
  const all = await runnerOf([]).list();

  assert.deepEqual(all.map((e) => e.name), [...MIGRATE_P1_REGISTRY.map((r) => r.name), 'person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs']);
  // C's two modules are not here yet: their slots say so, with their labels.
  for (const name of ['person-adopt', 'secret-store']) {
    const slot = all.find((e) => e.name === name);

    assert.equal(slot.ready, false, name);
    assert.ok(slot.label, name);
  }
  // Phase 1's modules have labels and counts too, still with no imports of their own.
  for (const m of [MIGRATE_P1_PREVIEWS, MIGRATE_P1_TOKENS_RANCHER, MIGRATE_P1_TOKENS_GITHUB, MIGRATE_P1_VALUES, MIGRATE_P1_GRANTS, TREE_LINKS_RELINK]) {
    assert.ok(m.label, m.name);
    assert.deepEqual(Object.values(m.count({ items: [{}, {}] })), [2], m.name);
  }
});
