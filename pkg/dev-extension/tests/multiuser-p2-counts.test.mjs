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
import { MIGRATE_P2_REGISTRY, migrateP2Merge } from '../dev-api/migrate-p2.mjs';
import { migrateP2OwnersUnowned } from '../dev-api/migrate-p2-owners.mjs';
import { prefsWriteStored } from '../dev-api/prefs-writes.mjs';
import { personScopeActive, personScopeAdopted } from '../dev-api/person-scope.mjs';
import { migrateP2AutomationsTarget, migrateP2AutomationsPlace } from '../dev-api/migrate-p2-automations.mjs';
import { migrateP2StoreGroup } from '../dev-api/migrate-p2-store.mjs';
import { migrateP2PersonMerged } from '../dev-api/migrate-p2-person.mjs';
import { assistantDoc } from '../dev-api/assistant-messages.mjs';
import { finishUpdateCountsDiffer } from '../finish-update.mjs';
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
const C = 'local---u-c';
const D = 'local---u-d';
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
 * each; in the old folders, which are A's (adopted in place), a run, four Assistant messages, a review document and
 * seven notes. `finish()` copies A's three kinds as the copy migrations do, marks them moved and makes A's record the
 * adopted one; the old ones stay (M5). `asking` is the caller's folders, which phase 2's first cut read runs and
 * Assistant messages from (autoRunNames, autoRuns and assistantFile below); `home(id)` is a new person's.
 */
function world() {
  const ns = personIdNamespace('u-a');
  const objects = new Map();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'counts-'));
  const old = { notes: path.join(root, 'ws', '.strata'), automations: path.join(root, 'ws', '.automations'), artifacts: path.join(root, 'ws', '.artifacts') };
  const home = (id) => ({ notes: path.join(root, 'users', id, 'strata'), automations: path.join(root, 'users', id, 'automations'), artifacts: path.join(root, 'users', id, 'artifacts') });
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  // Each notes folder's notes, labels and line labels, as its database would count them.
  const notes = new Map([[old.notes, [7, 2, 1]]]);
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
      { owner: A, userId: 'u-a', moved: [], paths: old },
      { owner: B, userId: 'u-b', moved: [], paths: {} },
    ],
    asking: old,
  };

  write(path.join(old.notes, 'strata.db'), '');
  write(path.join(old.automations, 'runs', 'fake-a.json'), [{ id: 'r1' }]);
  write(path.join(old.artifacts, '.assistant', 'messages.json'), { messages: [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }] });
  fs.mkdirSync(path.join(old.artifacts, 'pr-7', 'review'), { recursive: true });
  fs.mkdirSync(path.join(root, '.home', '.claude', 'projects'), { recursive: true });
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
    if (/^\/api\/v1\/namespaces\/dev-u-[^/]+\/configmaps$/.test(at)) {
      return { items: [...objects].filter(([p]) => p.startsWith(`${ at }/`)).map(([, o]) => o) };
    }
    throw Object.assign(new Error('404'), { status: 404 });
  };
  const readJson = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  };
  const { systemCounts } = built({
    fs,
    path,
    k8s,
    STRATA_DIR:         old.notes,
    STRATA_STORES:      { '': 'strata.db' },
    strataDbAt:         async(dir) => ({ prepare: (sql) => ({ get: () => ({ n: notes.get(dir)[['notes', 'labels', 'line_labels'].indexOf(/FROM (\w+)/.exec(sql)[1])] }) }) }),
    INSTANCES:          '/instances',
    LABEL_WORKSPACE:    'dev.rancher.io/workspace',
    NAMESPACE:          'dev-system',
    conversationDoc:    async() => ({ items: { one: {}, two: {} } }),
    secretStores:       { get: async() => ({ items: state.stores }) },
    prefsWrites:        { read: async(owner) => ({ prefs: state.prefs[`dev-prefs-${ owner }`].prefs }) },
    // What phase 2's first cut counted: every active record once Finish is applied, and none while it is not.
    people:             {
      people: async() => state.persons && (personScopeAdopted(state.persons) ? state.persons.filter(personScopeActive) : []),
      scope:  (p) => ({ path: (key) => p.paths?.[key] || '' }),
    },
    peopleRecordsNow:   async() => state.persons,
    personScopeActive,
    personScopeAdopted,
    migrateP2PersonMerged,
    migrateP2AutomationsTarget,
    migrateP2AutomationsPlace,
    migrateP2StoreGroup,
    migrateP2Merge,
    // A's GitHub principal is the legacy store's owner, as migrationCanonical below says, so secret-store copies it to A.
    meUsers:            { get: async() => ({ items: [{ metadata: { name: 'u-a' }, principalIds: ['local://u-a', 'github://123'] }] }) },
    migrationCanonical: async() => (owner) => ({ [A]: A, [LEGACY_A]: A, [B]: B, [C]: C }[owner] || ''),
    personIdNamespace,
    PERSON_ID_STORE_SECRET,
    prefsWriteStored,
    migrateP1Effective,
    migrateP1Counts,
    AGENT_ROOT:         root,
    AUTO_DIR:           old.automations,
    autoRunNames:       () => (fs.existsSync(path.join(state.asking.automations, 'runs')) ? fs.readdirSync(path.join(state.asking.automations, 'runs')).map((f) => f.replace(/\.json$/, '')) : []),
    autoRuns:           (name) => readJson(path.join(state.asking.automations, 'runs', `${ name }.json`)) || [],
    assistantDoc,
    readStoreDoc:       readJson,
    assistantFile:      (at = state.asking.artifacts) => path.join(at, '.assistant', 'messages.json'),
    reviewStore:        () => old.artifacts,
    countsUnowned:      async() => ({ appinstances: 0 }),
    migrationHash:      sha,
    // Phase 3's two kinds (P3.12), read through the registry: no agent sign-ins or tokens in this world.
    personFinishRegistry: { get: async() => [] },
    migrateP3AgentCounts: async() => ({ agentLogin: [], agentCredential: [] }),
  }, [slice('autoReadJson'), slice('docsMigrationPrefsOwner'), slice('systemCounts')].join('\n'), ['systemCounts']);
  const finish = () => {
    // What secret-store, person-docs and automation-defs leave: A's things in A's namespace, the old ones kept.
    objects.set(`/api/v1/namespaces/${ ns }/secrets/${ PERSON_ID_STORE_SECRET }`, { data: { ...state.stores[1].data, ...state.stores[0].data } });
    objects.set(`/api/v1/namespaces/${ ns }/configmaps/prefs`, { metadata: { name: 'prefs' }, data: { 'prefs.json': JSON.stringify(state.prefs['dev-prefs-local---u-a'].prefs) } });
    objects.set(`/api/v1/namespaces/${ ns }/configmaps/automation-one`, { metadata: { name: 'automation-one' } });
    objects.set(`/api/v1/namespaces/${ ns }/configmaps/automation-two`, { metadata: { name: 'automation-two' } });
    // `three` has no owner: automation-defs copies it to the person adopted (migrateP2AutomationsPlace).
    objects.set(`/api/v1/namespaces/${ ns }/configmaps/automation-three`, { metadata: { name: 'automation-three' } });
    Object.assign(state.persons[0], { moved: ['secrets', 'prefs', 'automations'], adoptedBy: 'person-adopt', state: 'active' });
  };

  return {
    state, objects, systemCounts, finish, ns, old, home, write, notes,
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

test('a lost copy counts short, and with the people unreadable every kind a person keeps in their own place is unread, not counted where it was', async() => {
  const w = world();

  w.finish();
  w.objects.delete(`/api/v1/namespaces/${ w.ns }/configmaps/automation-one`);
  assert.equal((await w.systemCounts()).counts.automations, 2, 'one copy gone: one fewer');
  w.state.persons = null;
  const none = await w.systemCounts();

  assert.deepEqual(none.unread, ['notes', 'labels', 'lineLabels', 'automations', 'automationRuns', 'assistantMessages', 'reviewDocuments', 'secretStores', 'preferences', 'agentLogin', 'agentCredential']);
  assert.equal(none.counts.workspaces, 2);
});

test('the counts are the same whoever asks: runs, Assistant messages, review documents and notes are counted in every place, never the caller\'s (N=15: "1 automation run before, 0 now")', async() => {
  const w = world();

  // Before Finish D has no record, and reads the old places.
  w.state.asking = w.old;
  const before = await w.systemCounts();

  w.finish();
  // D after Finish: a record of their own, everything moved, their own folders still empty.
  w.state.persons.push({
    owner: D, userId: 'u-d', moved: ['secrets', 'prefs', 'docs', 'automations'], paths: w.home('u-d'), state: 'active',
  });
  const asA = await w.systemCounts();

  w.state.asking = w.home('u-d');
  const asD = await w.systemCounts();

  assert.equal(asD.hash, asA.hash, 'asked as A and as D');
  // As the Finish sheet compares them (D's new record adds D's empty store and preferences, which hold nothing).
  assert.equal(finishUpdateCountsDiffer(before, asD), null, 'D before Finish and after it');
  // Each place once: A's folders are the old ones.
  assert.deepEqual([asD.counts.automationRuns, asD.counts.assistantMessages, asD.counts.reviewDocuments, asD.counts.notes, asD.counts.labels], [1, 4, 1, 7, 2]);
});

test('what a person keeps in their own places between an Undo and the next Finish is counted on both sides (N=15: "2 automations before, 3 now")', async() => {
  const w = world();
  const ns = personIdNamespace('u-c');
  const recordC = {
    owner: C, userId: 'u-c', moved: ['secrets', 'prefs', 'docs', 'automations'], paths: w.home('u-c'), state: 'active',
  };

  w.finish();
  // C's first page after Finish made C's record, and C wrote to C's own places: an automation, a key, preferences, a
  // run, an Assistant message, a review document and a note.
  w.state.persons.push(recordC);
  w.objects.set(`/api/v1/namespaces/${ ns }/configmaps/automation-c`, { metadata: { name: 'automation-c' } });
  w.objects.set(`/api/v1/namespaces/${ ns }/secrets/${ PERSON_ID_STORE_SECRET }`, { data: { 'jira.token': 'Yw==' } });
  w.objects.set(`/api/v1/namespaces/${ ns }/configmaps/prefs`, { metadata: { name: 'prefs' }, data: { 'prefs.json': JSON.stringify({ theme: 'dark' }) } });
  w.write(path.join(recordC.paths.automations, 'runs', 'c-script.json'), [{ id: 'rc' }]);
  w.write(path.join(recordC.paths.artifacts, '.assistant', 'messages.json'), { messages: [{ key: 'e' }] });
  fs.mkdirSync(path.join(recordC.paths.artifacts, 'pr-9', 'review'), { recursive: true });
  w.write(path.join(recordC.paths.notes, 'strata.db'), '');
  w.notes.set(recordC.paths.notes, [1, 0, 0]);
  // Undo: A's record is restored with nothing moved; C's stays, as C's own visit made it. Then Finish again.
  const a = w.state.persons[0];

  Object.assign(a, { state: 'restored', moved: [] });
  const undone = await w.systemCounts();

  Object.assign(a, { state: 'active', moved: ['secrets', 'prefs', 'automations'] });
  const again = await w.systemCounts();

  assert.equal(again.hash, undone.hash);
  assert.equal(finishUpdateCountsDiffer(undone, again), null);
  assert.deepEqual([again.counts.automations, again.counts.automationRuns, again.counts.assistantMessages, again.counts.reviewDocuments, again.counts.notes], [4, 2, 5, 2, 8]);
  assert.deepEqual(Object.keys(undone.counts.secretStores), [A, B, C]);
  assert.deepEqual(undone.counts.preferences[C], ['theme']);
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
