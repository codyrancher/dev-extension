// N=27: GET /system/counts while a Finish is undone. Finish compares a snapshot taken before it with one taken after
// it, so while person-adopt is not applied a person whose record stayed active with a kind moved is counted as the
// next Finish leaves them: the old place's keys and their own place's together, each key once. The person's reads are
// the old place's meanwhile (spec M7, plan 2.2); that rule is for reads, and this is the snapshot Finish compares.
// systemCounts and person-docs' own reads and writes (docsMigrationDeps), sliced out of server.mjs, run against one
// apiserver in memory, so the re-copy is the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateP1For, migrateP1Counts, migrateP1Effective } from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P2_COPIED, migrateP2Copied, migrateP2Merge } from '../dev-api/migrate-p2.mjs';
import {
  MIGRATE_P2_DOCS, MIGRATE_P2_DOCS_BY, MIGRATE_P2_DOCS_DEFAULTS, MIGRATE_P2_DOCS_SKILL_KEYS,
} from '../dev-api/migrate-p2-docs.mjs';
import { migrateP2AutomationsTarget, migrateP2AutomationsPlace } from '../dev-api/migrate-p2-automations.mjs';
import { migrateP2StoreGroup } from '../dev-api/migrate-p2-store.mjs';
import { migrateP2PersonMerged } from '../dev-api/migrate-p2-person.mjs';
import { prefsWriteStored } from '../dev-api/prefs-writes.mjs';
import { personScopeActive, personScopeAdopted } from '../dev-api/person-scope.mjs';
import {
  personRecordParse, personRecordBody, personRecordActive, personRecordNamespaceTrusted, PERSON_RECORD_KINDS,
} from '../dev-api/person-record.mjs';
import { finishUpdateCountsDiffer } from '../finish-update.mjs';
import {
  personIdOf, personIdNamespace, personIdCanonical, PERSON_ID_RECORD, PERSON_ID_STORE_SECRET,
} from '../person-id.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const short = (text) => sha(text).slice(0, 16);
const A = 'local---u-a';
const C = 'local---u-c';
const NOWHERE = '/nonexistent-n27';

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** An apiserver in memory: objects by path, a folder's objects listed, merge patches, versions checked. */
function apiserver(objects) {
  let version = 1;
  const gone = () => Object.assign(new Error('404'), { status: 404 });

  return async function k8s(at, init = {}) {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === 'GET') {
      if (at === '/api/v1/namespaces/dev-system/configmaps?labelSelector=dev.rancher.io%2Fkind%3Dagent') {
        return { items: [...objects].filter(([p, o]) => p.startsWith('/api/v1/namespaces/dev-system/configmaps/') && o.metadata?.labels?.['dev.rancher.io/kind'] === 'agent').map(([, o]) => structuredClone(o)) };
      }
      if (objects.has(at)) {
        return structuredClone(objects.get(at));
      }
      // A list is a namespace's; the store Secret is called `secrets`, and an absent one is a 404 as anywhere.
      if (/\/namespaces\/[^/]+\/(configmaps|secrets)$/.test(at)) {
        return { items: [...objects].filter(([p]) => p.startsWith(`${ at }/`)).map(([, o]) => structuredClone(o)) };
      }
      throw gone();
    }
    if (method === 'POST') {
      const where = `${ at }/${ body.metadata.name }`;

      objects.set(where, { ...body, metadata: { ...body.metadata, resourceVersion: String(++version), uid: `uid-${ version }` } });

      return objects.get(where);
    }
    const now = objects.get(at);

    if (!now) {
      throw gone();
    }
    if (body.metadata?.resourceVersion && body.metadata.resourceVersion !== now.metadata.resourceVersion) {
      throw Object.assign(new Error('409'), { status: 409 });
    }
    const next = method === 'PUT' ? body : {
      ...now,
      metadata: {
        ...now.metadata, labels: { ...now.metadata.labels, ...body.metadata?.labels }, annotations: { ...now.metadata.annotations, ...body.metadata?.annotations },
      },
      data: { ...now.data, ...body.data },
    };

    objects.set(at, { ...next, metadata: { ...next.metadata, resourceVersion: String(++version) } });

    return objects.get(at);
  };
}

/** A person's record as person-adopt or a first visit writes it. */
function recordOf(userId, fields) {
  const home = `/dev-users/${ userId }`;
  const body = personRecordBody({
    v:           1,
    userId,
    owner:       personIdCanonical(userId),
    displayName: '',
    projectId:   '',
    home,
    paths:       {
      notes: `${ home }/strata`, automations: `${ home }/automations`, artifacts: `${ home }/artifacts`, githubStore: `${ home }/github-store`,
    },
    parts:      [],
    agentPod:   '',
    moved:      [],
    state:      'active',
    adoptedBy:  '',
    finishedBy: '',
    ...fields,
  });

  return { ...body, metadata: { ...body.metadata, resourceVersion: '1' } };
}

/**
 * After an Undo: A, whom the Finish adopted, has a restored record; C, whose record their first page after that Finish
 * made, keeps an active one with `moved` as given. Each side's preferences (`old`, `own`: field to value), store keys
 * and automation names are as the test says; C's own preferences carry the record of what was copied into them.
 */
function world({
  old = {}, own = null, copied = {}, moved = ['prefs'], stores = null, definitions = null,
} = {}) {
  const nsA = personIdNamespace('u-a');
  const nsC = personIdNamespace('u-c');
  const prefsDoc = (owner, prefs) => ({ metadata: { name: `dev-prefs-${ owner }`, uid: `p-${ owner.slice(-1) }`, labels: { 'dev.rancher.io/owner': owner } }, data: { 'prefs.json': JSON.stringify(prefs) } });
  const objects = new Map([
    [`/api/v1/namespaces/${ nsA }`, { metadata: { name: nsA, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': 'u-a' } } }],
    [`/api/v1/namespaces/${ nsC }`, { metadata: { name: nsC, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': 'u-c' } } }],
    [`/api/v1/namespaces/${ nsA }/configmaps/person`, recordOf('u-a', { state: 'restored', adoptedBy: 'person-adopt' })],
    [`/api/v1/namespaces/${ nsC }/configmaps/person`, recordOf('u-c', { moved })],
    ['/api/v1/namespaces/dev-system/configmaps/dev-prefs-local---u-a', prefsDoc(A, { theme: 'dark', seen: 1 })],
    // A's copy from the first Finish, which Undo leaves.
    [`/api/v1/namespaces/${ nsA }/configmaps/prefs`, { metadata: { name: 'prefs', annotations: { [MIGRATE_P2_COPIED]: JSON.stringify({ seen: short('1'), theme: short('"dark"') }) } }, data: { 'prefs.json': JSON.stringify({ theme: 'dark', seen: 1 }) } }],
    ['/api/v1/namespaces/dev-system/configmaps/dev-prefs-local---u-c', prefsDoc(C, old)],
  ]);

  if (own) {
    objects.set(`/api/v1/namespaces/${ nsC }/configmaps/prefs`, { metadata: { name: 'prefs', annotations: { [MIGRATE_P2_COPIED]: JSON.stringify(copied) } }, data: { 'prefs.json': JSON.stringify(own) } });
  }
  if (stores) {
    objects.set('/api/v1/namespaces/dev-system/secrets/dev-secrets-local---u-c', { metadata: { name: 'dev-secrets-local---u-c', labels: { 'dev.rancher.io/owner': C } }, data: stores.old });
    objects.set(`/api/v1/namespaces/${ nsC }/secrets/${ PERSON_ID_STORE_SECRET }`, { metadata: { name: PERSON_ID_STORE_SECRET }, data: stores.own });
  }
  for (const name of definitions?.old || []) {
    objects.set(`/api/v1/namespaces/dev-system/configmaps/dev-agent-${ name }`, { metadata: { name: `dev-agent-${ name }`, labels: { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/owner': C } } });
  }
  for (const name of definitions?.own || []) {
    objects.set(`/api/v1/namespaces/${ nsC }/configmaps/automation-${ name }`, { metadata: { name: `automation-${ name }` } });
  }
  const k8s = apiserver(objects);
  const records = async() => [...objects].filter(([p]) => p.endsWith(`/configmaps/${ PERSON_ID_RECORD }`)).map(([, o]) => personRecordParse(o));
  const stubs = {
    k8s,
    fs,
    path,
    meUsers:                      { get: async() => ({ items: [] }) },
    people:                       { adopted: async() => personScopeAdopted(await records()), agent: async() => ({ owner: A }), scope: () => ({ path: () => '' }) },
    peopleRecordsNow:             records,
    failure:                      (status, message) => Object.assign(new Error(message), { status }),
    NAMESPACE:                    'dev-system',
    ACTIONS_MAP:                  'dev-actions',
    SKILLS_MAP:                   'dev-skills',
    INSTANCES:                    '/instances',
    LABEL_WORKSPACE:              'dev.rancher.io/workspace',
    STRATA_DIR:                   NOWHERE,
    STRATA_STORES:                { '': 'strata.db' },
    AGENT_ROOT:                   NOWHERE,
    AUTO_DIR:                     NOWHERE,
    reviewStore:                  () => NOWHERE,
    conversationDoc:              async() => ({ items: {} }),
    assistantDoc:                 () => ({ messages: [] }),
    readStoreDoc:                 () => null,
    assistantFile:                (root) => root,
    secretStores:                 { get: async() => ({ items: (await k8s('/api/v1/namespaces/dev-system/secrets')).items }) },
    prefsWrites:                  { read: async(owner) => ({ prefs: prefsWriteStored(objects.get(`/api/v1/namespaces/dev-system/configmaps/dev-prefs-${ owner }`)) }) },
    countsUnowned:                async() => ({}),
    migrationHash:                sha,
    prefsWriteStored,
    personScopeActive,
    personScopeAdopted,
    migrateP1Effective,
    migrateP1Counts,
    migrateP2AutomationsTarget,
    migrateP2AutomationsPlace,
    migrateP2StoreGroup,
    migrateP2Merge,
    migrateP2PersonMerged,
    personIdOf,
    personIdNamespace,
    personIdCanonical,
    PERSON_ID_RECORD,
    PERSON_ID_STORE_SECRET,
    PERSON_RECORD_KINDS,
    personRecordParse,
    personRecordBody,
    personRecordActive,
    personRecordNamespaceTrusted,
    MIGRATE_P2_DOCS_BY,
    MIGRATE_P2_DOCS_DEFAULTS,
    MIGRATE_P2_DOCS_SKILL_KEYS,
    MIGRATE_P2_COPIED,
    migrateP2Copied,
  };
  const code = [
    slice('migrationAdopted'), slice('migrationCanonical'), slice('personMovedSet'), slice('docsMigrationPrefsOwner'), slice('docsMigrationDocuments'), slice('docsMigrationDeps'),
    slice('autoReadJson'), slice('systemCounts'),
    'return { docsMigrationDeps, systemCounts };',
  ].join('\n');
  const keys = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const { docsMigrationDeps, systemCounts } = new Function(...keys, code)(...keys.map((k) => stubs[k]));

  const kept = {};
  const runner = migrateP1For({
    migrations: [{ ...MIGRATE_P2_DOCS, deps: docsMigrationDeps }],
    read:       async() => ({ ...kept }),
    write:      async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
  });
  const recordA = `/api/v1/namespaces/${ nsA }/configmaps/person`;

  /**
   * Finish again, as far as preferences go: person-adopt makes A's record active and adopted (or `adopt` does what it
   * does to the records), then person-docs.
   */
  async function finish(adopt = () => objects.set(recordA, recordOf('u-a', { state: 'active', adoptedBy: 'person-adopt' }))) {
    adopt();
    const planned = await runner.plan('person-docs');

    await runner.apply('person-docs', { hash: planned.body.hash });
    await runner.idle();

    return (await runner.get('person-docs')).body.report.results;
  }

  /**
   * Undo, as far as preferences go: person-docs' restore of every item it applied, which takes `prefs` out of each
   * record it is in (C's too) and leaves the copies; then person-adopt's, which leaves A's record restored.
   */
  async function undo() {
    const results = (await runner.get('person-docs')).body.report.results;

    await runner.restore('person-docs', { ids: Object.keys(results).filter((id) => results[id].state === 'applied') });
    await runner.idle();
    objects.set(recordA, recordOf('u-a', { state: 'restored', adoptedBy: 'person-adopt' }));
  }

  /** C's record's `moved`, as the copies and restores left it. */
  const movedC = () => personRecordParse(objects.get(`/api/v1/namespaces/${ nsC }/configmaps/person`)).moved;

  /**
   * The rest of Finish for C, as secret-store and automation-defs copy (migrate-p2-store.mjs writes the units over the
   * Secret's data; migrate-p2-automations.mjs writes `automation-<name>` and keeps a copy already there): each old
   * key and definition C's own place does not hold yet is copied, and theirs are kept.
   */
  function copyRest() {
    const secret = w0.objects.get(`/api/v1/namespaces/${ nsC }/secrets/${ PERSON_ID_STORE_SECRET }`);
    const oldStore = w0.objects.get('/api/v1/namespaces/dev-system/secrets/dev-secrets-local---u-c');

    if (secret && oldStore) {
      secret.data = { ...oldStore.data, ...secret.data };
    }
    for (const name of definitions?.old || []) {
      const at = `/api/v1/namespaces/${ nsC }/configmaps/automation-${ name }`;

      if (!w0.objects.has(at)) {
        w0.objects.set(at, { metadata: { name: `automation-${ name }` } });
      }
    }
  }
  const w0 = {
    objects, systemCounts, finish, undo, copyRest, movedC, nsC, nsA, recordA,
  };

  return w0;
}

/** C's preferences after the copy, as C reads them once Finish is done. */
const ownPrefs = (w) => prefsWriteStored(w.objects.get(`/api/v1/namespaces/${ w.nsC }/configmaps/prefs`));

test('N=27: C\'s own place holds more fields than the old place (saved there before the Undo): counted once each, and Finish\'s check passes', async() => {
  const w = world({ old: { theme: 'dark' }, own: { theme: 'dark', interruptDuty: 'on' }, copied: { theme: short('"dark"') } });
  const before = await w.systemCounts();

  assert.deepEqual(before.counts.preferences, { [A]: ['seen', 'theme'], [C]: ['interruptDuty', 'theme'] });
  const results = await w.finish();

  // A's record is a new one, so A's are moved again; C's were all there already.
  assert.deepEqual([results['prefs:p-a'].state, results['prefs:p-c'].state], ['applied', 'already'], JSON.stringify(results));
  // The copy kept the field only C's own place had: the next Finish leaves it, so the count before it had it too.
  assert.deepEqual(ownPrefs(w), { theme: 'dark', interruptDuty: 'on' });
  const after = await w.systemCounts();

  assert.deepEqual(after.counts.preferences, before.counts.preferences);
  assert.equal(finishUpdateCountsDiffer(before, after), null);
});

test('N=27: C\'s own place lost fields the old place still has (D\'s reset): the count is the old place\'s, and Finish\'s check passes ("5 saved preferences before, 10 now")', async() => {
  const w = world({
    old: { focus: { snoozed: {} }, inbox: { seen: 1 }, seenSince: 7 }, own: { seenSince: 7 }, copied: { seenSince: short('7') },
  });
  const before = await w.systemCounts();

  assert.deepEqual(before.counts.preferences[C], ['focus', 'inbox', 'seenSince']);
  await w.finish();
  assert.deepEqual(Object.keys(ownPrefs(w)).sort(), ['focus', 'inbox', 'seenSince'], 'the copy put them back');
  const after = await w.systemCounts();

  assert.equal(finishUpdateCountsDiffer(before, after), null);
  // C's own place gone altogether is the same: every field is the old place's.
  const bare = world({ old: { focus: { snoozed: {} }, inbox: { seen: 1 }, seenSince: 7 } });
  const was = await bare.systemCounts();

  assert.deepEqual(was.counts.preferences[C], ['focus', 'inbox', 'seenSince']);
  await bare.finish();
  assert.equal(finishUpdateCountsDiffer(was, await bare.systemCounts()), null);
});

test('N=27: a field in both places is counted once, as the copy leaves one; a store key and an automation the same', async() => {
  const w = world({
    old:         { theme: 'dark', seen: 1 },
    own:         { theme: 'light', focus: { snoozed: {} } },
    copied:      { theme: short('"dark"') },
    moved:       ['secrets', 'prefs', 'automations'],
    stores:      { old: { 'github.token': 'Zw==', 'jira.token': 'ag==' }, own: { 'jira.token': 'Sg==', 'figma.key': 'Zg==' } },
    definitions: { old: ['triage', 'nightly'], own: ['triage', 'weekly'] },
  });
  const before = await w.systemCounts();

  assert.deepEqual(before.counts.preferences[C], ['focus', 'seen', 'theme']);
  assert.deepEqual(Object.keys(before.counts.secretStores[C]), ['figma.key', 'github.token', 'jira.token']);
  // The value counted for a key in both is C's own: Finish compares how many, not which.
  assert.equal(before.counts.secretStores[C]['jira.token'], short('Sg=='));
  // triage in both places, nightly only in the old one, weekly only in C's own.
  assert.equal(before.counts.automations, 3);
  await w.finish();
  w.copyRest();
  assert.deepEqual(Object.keys(ownPrefs(w)).sort(), ['focus', 'seen', 'theme']);
  const after = await w.systemCounts();

  assert.deepEqual([Object.keys(after.counts.secretStores[C]).length, after.counts.automations], [3, 3]);
  assert.equal(finishUpdateCountsDiffer(before, after), null);
});

test('N=27: once person-adopt is applied, each moved person is counted in their own place alone, as they read it', async() => {
  const w = world({
    old:         { theme: 'dark' },
    own:         { theme: 'dark' },
    copied:      { theme: short('"dark"') },
    moved:       ['secrets', 'prefs', 'automations'],
    stores:      { old: { 'github.token': 'Zw==' }, own: { 'github.token': 'Zw==' } },
    definitions: { old: ['nightly'], own: ['nightly'] },
  });

  await w.finish();
  // A tab from before the update writes to the old places after Finish: nobody reads them there now, so none of it is
  // counted.
  w.objects.set('/api/v1/namespaces/dev-system/configmaps/dev-prefs-local---u-c', {
    ...w.objects.get('/api/v1/namespaces/dev-system/configmaps/dev-prefs-local---u-c'), data: { 'prefs.json': JSON.stringify({ theme: 'dark', drift: 1 }) },
  });
  w.objects.get('/api/v1/namespaces/dev-system/secrets/dev-secrets-local---u-c').data['drift.token'] = 'ZA==';
  w.objects.set('/api/v1/namespaces/dev-system/configmaps/dev-agent-late', { metadata: { name: 'dev-agent-late', labels: { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/owner': C } } });
  const now = await w.systemCounts();

  assert.deepEqual(now.counts.preferences[C], ['theme']);
  assert.deepEqual(Object.keys(now.counts.secretStores[C]), ['github.token']);
  assert.equal(now.counts.automations, 1);
});

/** C's preference document in the old place, written as a tab from before the update writes it. */
function oldPrefsC(w, prefs) {
  const at = '/api/v1/namespaces/dev-system/configmaps/dev-prefs-local---u-c';

  w.objects.set(at, { ...w.objects.get(at), data: { 'prefs.json': JSON.stringify(prefs) } });
}

test('N=28: Finish, a field saved only in C\'s own place, an Undo that takes `prefs` out of C\'s `moved`, a field saved only in the old place, Finish: the check passes ("11 saved preferences before, 12 now")', async() => {
  const w = world({ old: { theme: 'dark' }, moved: ['secrets', 'docs', 'automations'] });

  await w.finish();
  assert.ok(w.movedC().includes('prefs'), 'the first Finish moved C\'s preferences');
  // C saves interruptDuty where C reads it now, then an administrator undoes the update.
  const ownAt = `/api/v1/namespaces/${ w.nsC }/configmaps/prefs`;

  w.objects.set(ownAt, { ...w.objects.get(ownAt), data: { 'prefs.json': JSON.stringify({ ...ownPrefs(w), interruptDuty: 'on' }) } });
  await w.undo();
  assert.deepEqual(w.movedC(), ['secrets', 'docs', 'automations'], 'the restore took prefs out and left the copy');
  // Undone, C reads the old place again and saves focus there.
  oldPrefsC(w, { theme: 'dark', focus: { snoozed: {} } });
  const before = await w.systemCounts();

  assert.deepEqual(before.counts.preferences[C], ['focus', 'interruptDuty', 'theme']);
  await w.finish();
  assert.deepEqual(Object.keys(ownPrefs(w)).sort(), ['focus', 'interruptDuty', 'theme'], 'the merge kept C\'s own field and copied the old one');
  const after = await w.systemCounts();

  assert.deepEqual(after.counts.preferences[C], before.counts.preferences[C]);
  assert.equal(finishUpdateCountsDiffer(before, after), null);
});

test('N=28: store keys and automations in C\'s own place count while undone after a restore took the kind out of `moved`', async() => {
  const w = world({
    old:         { theme: 'dark' },
    moved:       ['docs'],
    stores:      { old: { 'github.token': 'Zw==', 'jira.token': 'ag==' }, own: { 'jira.token': 'Sg==', 'figma.key': 'Zg==' } },
    definitions: { old: ['triage', 'nightly'], own: ['triage', 'weekly'] },
  });
  const before = await w.systemCounts();

  assert.deepEqual(Object.keys(before.counts.secretStores[C]), ['figma.key', 'github.token', 'jira.token']);
  assert.equal(before.counts.automations, 3);
  // Finish again: secret-store and automation-defs merge into C's own places, and move the kinds back.
  await w.finish();
  w.copyRest();
  const at = `/api/v1/namespaces/${ w.nsC }/configmaps/person`;
  const record = personRecordParse(w.objects.get(at));

  w.objects.set(at, recordOf('u-c', { moved: [...record.moved, 'secrets', 'automations'] }));
  const after = await w.systemCounts();

  assert.deepEqual([Object.keys(after.counts.secretStores[C]).length, after.counts.automations], [3, 3]);
  assert.equal(finishUpdateCountsDiffer(before, after), null);
});

test('N=28: while undone, someone with no copy of their own is counted in the old place alone', async() => {
  const w = world({ old: { theme: 'dark', seen: 1 }, moved: [] });
  const before = await w.systemCounts();

  assert.deepEqual(before.counts.preferences[C], ['seen', 'theme']);
  assert.equal(before.counts.secretStores?.[C], undefined, 'no store anywhere: not counted as an empty one');
  assert.equal(before.counts.automations, 0);
});

test('N=30: Finish, A writes a field in A\'s own place, an Undo that restores A\'s record, Finish: the check passes ("14 saved preferences before, 15 now")', async() => {
  const w = world({ old: { theme: 'dark' } });

  await w.finish();
  // A's page saves notesBackup where A reads it while Finish is applied: A's own place.
  const ownA = `/api/v1/namespaces/${ w.nsA }/configmaps/prefs`;

  w.objects.set(ownA, { ...w.objects.get(ownA), data: { 'prefs.json': JSON.stringify({ ...prefsWriteStored(w.objects.get(ownA)), notesBackup: 'daily' }) } });
  await w.undo();
  assert.equal(personRecordParse(w.objects.get(w.recordA)).state, 'restored');
  const before = await w.systemCounts();

  assert.deepEqual(before.counts.preferences[A], ['notesBackup', 'seen', 'theme'], 'the field in A\'s own place, which the next Finish keeps');
  await w.finish();
  assert.equal(prefsWriteStored(w.objects.get(ownA)).notesBackup, 'daily', 'the merge kept it');
  const after = await w.systemCounts();

  assert.deepEqual(after.counts.preferences, before.counts.preferences);
  assert.equal(finishUpdateCountsDiffer(before, after), null);
  // Mutations: count `personScopeActive` records again, or leave the restored adopted record out of
  // migrateP2PersonMerged - the count before misses notesBackup.
});

test('N=30: the count reads exactly the own places the next Finish\'s merge reads, whatever state A\'s record is in', async() => {
  // What person-adopt does to A's record at the next Finish (migrate-p2-person.mjs): an active one stays; one it wrote
  // and an Undo restored is made active; a removed one is never offered and stays removed; with none, A is adopted
  // into a new record, whose own place holds nothing yet.
  const states = {
    active:   { record: { state: 'active', adoptedBy: 'person-adopt', moved: ['prefs'] }, adopt: (r) => r },
    restored: { record: { state: 'restored', adoptedBy: 'person-adopt' }, adopt: (r) => ({ ...r, state: 'active' }) },
    removed:  { record: { state: 'removed', adoptedBy: 'person-adopt' }, adopt: (r) => r },
    none:     { record: null, adopt: () => ({ state: 'active', adoptedBy: 'person-adopt' }) },
  };

  for (const [state, { record, adopt }] of Object.entries(states)) {
    const w = world({ old: { theme: 'dark' }, own: { theme: 'dark', focus: 'on' }, copied: { theme: short('"dark"') } });
    const ownA = `/api/v1/namespaces/${ w.nsA }/configmaps/prefs`;

    if (record) {
      w.objects.set(w.recordA, recordOf('u-a', record));
    } else {
      w.objects.delete(w.recordA);
      w.objects.delete(ownA);
    }
    // Whose own preferences were read and held something, as each first read found them (a merge reads back what it
    // wrote).
    const read = new Set();
    const seen = new Set();
    const has = w.objects.has.bind(w.objects);

    w.objects.has = (at) => {
      const found = has(at);
      const own = /^\/api\/v1\/namespaces\/(dev-u-[^/]+)\/configmaps\/prefs$/.exec(at);

      if (own && !seen.has(own[1])) {
        seen.add(own[1]);
        if (found) {
          read.add(own[1]);
        }
      }

      return found;
    };
    await w.systemCounts();
    const counted = [...read].sort();

    read.clear();
    seen.clear();
    await w.finish(() => {
      const now = w.objects.has(w.recordA) ? personRecordParse(w.objects.get(w.recordA)) : null;

      w.objects.set(w.recordA, recordOf('u-a', adopt(now || {})));
    });
    const merged = [...read].sort();

    assert.deepEqual(counted, merged, `A's record ${ state }`);
    assert.ok(merged.includes(w.nsC), `C's own place is read either way (${ state })`);
    assert.equal(merged.includes(w.nsA), state === 'active' || state === 'restored', `A's own place (${ state })`);
  }
  // Mutation: count `personScopeActive` records again - `restored` fails. Mutation: merge a removed record too
  // (`|| r.state === 'removed'`) - `removed` fails.
});

/**
 * N=31: one site for the snapshot's three copied kinds, built for one person, A, whose things are in the old place,
 * their own place or both, under the names each migration copies by (`dev-agent-<name>` to `automation-<name>`). C has
 * a record and one automation of their own. `state` is A's record while Finish is undone: `restored` (A was adopted,
 * and Undo took the owners migration's labels off A's old definitions, as D found), `active` (A's own record, C the
 * one adopted), `none` (A has no record, C the one adopted) or `new` (nobody has a record person-adopt wrote, so the
 * next Finish adopts A into a new one; A's definitions have no owner yet). With no record A has no own place, which a
 * record is made with (N=30), so there `own` holds nothing of A's and `both` is the old place's. `finish()` is what the
 * next Finish leaves, by each migration's rule: person-adopt's record made active, the owners migration's label on what
 * has no owner, and each reached person's copies merged over their own place, key by key, their own kept.
 */
function site31({ kind, state, place }) {
  const nsA = personIdNamespace('u-a');
  const nsC = personIdNamespace('u-c');
  const adoptedC = state === 'active' || state === 'none';
  const objects = new Map([
    [`/api/v1/namespaces/${ nsA }`, { metadata: { name: nsA, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': 'u-a' } } }],
    [`/api/v1/namespaces/${ nsC }`, { metadata: { name: nsC, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': 'u-c' } } }],
    [`/api/v1/namespaces/${ nsC }/configmaps/person`, recordOf('u-c', adoptedC ? { state: 'restored', adoptedBy: 'person-adopt' } : {})],
    [`/api/v1/namespaces/${ nsC }/configmaps/automation-c-own`, { metadata: { name: 'automation-c-own' } }],
  ]);

  if (state === 'restored' || state === 'active') {
    objects.set(`/api/v1/namespaces/${ nsA }/configmaps/person`, recordOf('u-a', state === 'restored' ? { state: 'restored', adoptedBy: 'person-adopt' } : {}));
  }
  const old = place !== 'own';
  const own = place !== 'old' && (state === 'restored' || state === 'active');

  if (kind === 'prefs') {
    if (old) {
      objects.set(`/api/v1/namespaces/dev-system/configmaps/dev-prefs-${ A }`, { metadata: { name: `dev-prefs-${ A }`, labels: { 'dev.rancher.io/owner': A } }, data: { 'prefs.json': JSON.stringify({ theme: 'dark', seen: 1 }) } });
    }
    if (own) {
      objects.set(`/api/v1/namespaces/${ nsA }/configmaps/prefs`, { metadata: { name: 'prefs' }, data: { 'prefs.json': JSON.stringify({ theme: 'dark', focus: 'on' }) } });
    }
  }
  if (kind === 'stores') {
    if (old) {
      // Under A's canonical name and under A's GitHub principal, which secret-store reads as A's too, by the users.
      objects.set(`/api/v1/namespaces/dev-system/secrets/dev-secrets-${ A }`, { metadata: { name: `dev-secrets-${ A }`, labels: { 'dev.rancher.io/kind': 'secrets', 'dev.rancher.io/owner': A } }, data: { GH_TOKEN: 'RkFLRS0x', JIRA: 'RkFLRS0y' } });
      objects.set('/api/v1/namespaces/dev-system/secrets/dev-secrets-github-user---4242', { metadata: { name: 'dev-secrets-github-user---4242', labels: { 'dev.rancher.io/kind': 'secrets' } }, data: { JIRA: 'RkFLRS0y', SLACK: 'RkFLRS0z' } });
    }
    if (own) {
      objects.set(`/api/v1/namespaces/${ nsA }/secrets/${ PERSON_ID_STORE_SECRET }`, { metadata: { name: PERSON_ID_STORE_SECRET }, data: { GH_TOKEN: 'RkFLRS0x', FIGMA: 'RkFLRS00' } });
    }
  }
  if (kind === 'automations') {
    if (old) {
      for (const name of ['one', 'two']) {
        // A's while A was not the one adopted; nobody's once Undo took the owners migration's label off, or before any.
        const labels = { 'dev.rancher.io/kind': 'agent', ...(state === 'restored' || state === 'new' ? {} : { 'dev.rancher.io/owner': A }) };

        objects.set(`/api/v1/namespaces/dev-system/configmaps/dev-agent-${ name }`, { metadata: { name: `dev-agent-${ name }`, labels } });
      }
    }
    if (own) {
      for (const name of place === 'both' ? ['one', 'two'] : ['one', 'three']) {
        objects.set(`/api/v1/namespaces/${ nsA }/configmaps/automation-${ name }`, { metadata: { name: `automation-${ name }` } });
      }
    }
  }
  const k8s = apiserver(objects);
  const records = async() => [...objects].filter(([p]) => p.endsWith(`/configmaps/${ PERSON_ID_RECORD }`)).map(([, o]) => personRecordParse(o));
  const users = { items: [{ metadata: { name: 'u-a' }, principalIds: ['local://u-a', 'github_user://4242'] }, { metadata: { name: 'u-c' }, principalIds: ['local://u-c'] }] };
  const stubs = {
    k8s,
    fs,
    path,
    meUsers:                    { get: async() => users },
    people:                     { scope: () => ({ path: () => '' }) },
    peopleRecordsNow:           records,
    NAMESPACE:                  'dev-system',
    INSTANCES:                  '/instances',
    LABEL_WORKSPACE:            'dev.rancher.io/workspace',
    STRATA_DIR:                 NOWHERE,
    STRATA_STORES:              { '': 'strata.db' },
    AGENT_ROOT:                 NOWHERE,
    AUTO_DIR:                   NOWHERE,
    reviewStore:                () => NOWHERE,
    conversationDoc:            async() => ({ items: {} }),
    assistantDoc:               () => ({ messages: [] }),
    readStoreDoc:               () => null,
    assistantFile:              (root) => root,
    secretStores:               { get: async() => ({ items: (await k8s('/api/v1/namespaces/dev-system/secrets')).items }) },
    prefsWrites:                { read: async(owner) => ({ prefs: prefsWriteStored(objects.get(`/api/v1/namespaces/dev-system/configmaps/dev-prefs-${ owner }`)) }) },
    countsUnowned:              async() => ({}),
    migrationHash:              sha,
    prefsWriteStored,
    personScopeAdopted,
    migrateP1Effective,
    migrateP1Counts,
    migrateP2AutomationsPlace,
    migrateP2StoreGroup,
    migrateP2Merge,
    migrateP2PersonMerged,
    personIdOf,
    personIdNamespace,
    personIdCanonical,
    PERSON_ID_STORE_SECRET,
  };
  const keys = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const { systemCounts } = new Function(...keys, [slice('migrationCanonical'), slice('docsMigrationPrefsOwner'), slice('autoReadJson'), slice('systemCounts'), 'return { systemCounts };'].join('\n'))(...keys.map((k) => stubs[k]));

  async function finish() {
    // person-adopt: the adopted record made active again.
    const adopted = adoptedC ? 'u-c' : 'u-a';
    const recordAt = (userId) => `/api/v1/namespaces/${ personIdNamespace(userId) }/configmaps/person`;

    objects.set(recordAt(adopted), recordOf(adopted, { state: 'active', adoptedBy: 'person-adopt' }));
    const reached = (await records()).filter((r) => r.state === 'active').map((r) => r.userId);
    // owners: whatever has no owner is the adopted person's.
    for (const [at, o] of objects) {
      if (at.startsWith('/api/v1/namespaces/dev-system/configmaps/dev-agent-') && !o.metadata.labels['dev.rancher.io/owner']) {
        o.metadata.labels['dev.rancher.io/owner'] = personIdCanonical(adopted);
      }
    }
    for (const userId of reached) {
      const owner = personIdCanonical(userId);
      const ns = personIdNamespace(userId);
      const stores = [...objects].filter(([at, o]) => at.startsWith('/api/v1/namespaces/dev-system/secrets/') && personIdOf(o.metadata.labels?.['dev.rancher.io/owner'] || o.metadata.name.replace(/^dev-secrets-/, ''), users) === userId)
        .sort(([, a], [, b]) => Number(b.metadata.name === `dev-secrets-${ owner }`) - Number(a.metadata.name === `dev-secrets-${ owner }`));

      if (stores.length) {
        const at = `/api/v1/namespaces/${ ns }/secrets/${ PERSON_ID_STORE_SECRET }`;
        const merged = stores.reduce((data, [, st]) => ({ ...st.data, ...data }), {});

        objects.set(at, { metadata: { name: PERSON_ID_STORE_SECRET }, data: { ...merged, ...objects.get(at)?.data } });
      }
      const prefs = objects.get(`/api/v1/namespaces/dev-system/configmaps/dev-prefs-${ owner }`);

      if (prefs) {
        const at = `/api/v1/namespaces/${ ns }/configmaps/prefs`;

        objects.set(at, { metadata: { name: 'prefs' }, data: { 'prefs.json': JSON.stringify({ ...prefsWriteStored(prefs), ...prefsWriteStored(objects.get(at)) }) } });
      }
      for (const [at, o] of [...objects]) {
        if (at.startsWith('/api/v1/namespaces/dev-system/configmaps/dev-agent-') && o.metadata.labels['dev.rancher.io/owner'] === owner) {
          const copy = `/api/v1/namespaces/${ ns }/configmaps/automation-${ o.metadata.name.replace(/^dev-agent-/, '') }`;

          if (!objects.has(copy)) {
            objects.set(copy, { metadata: { name: copy.split('/').pop() } });
          }
        }
      }
      objects.set(recordAt(userId), recordOf(userId, { ...personRecordParse(objects.get(recordAt(userId))), moved: ['secrets', 'prefs', 'automations'] }));
    }
  }

  return { systemCounts, finish };
}

/** How much of one kind a snapshot holds: preference fields, store keys, or automations. */
function amount31(counts, kind) {
  const by = kind === 'prefs' ? counts.preferences : kind === 'stores' ? counts.secretStores : null;

  return by ? Object.values(by).reduce((n, v) => n + (Array.isArray(v) ? v.length : Object.keys(v).length), 0) : counts.automations;
}

test('N=31: while undone each copied kind counts what the next Finish leaves, by the migration\'s own names, whatever A\'s record and wherever A\'s things are', async() => {
  // The numbers after Finish: A's things once each by the merge's identity, and C's one automation.
  const expected = {
    prefs:       { old: 2, own: 2, both: 3 },
    stores:      { old: 3, own: 2, both: 4 },
    automations: { old: 3, own: 3, both: 3 },
  };

  for (const kind of ['prefs', 'stores', 'automations']) {
    for (const state of ['restored', 'active', 'none', 'new']) {
      for (const place of ['old', 'own', 'both']) {
        const s = site31({ kind, state, place });
        const before = await s.systemCounts();

        await s.finish();
        const after = await s.systemCounts();
        const label = `${ kind }, A's record ${ state }, A's things in ${ place }`;

        assert.equal(amount31(before.counts, kind), amount31(after.counts, kind), label);
        assert.equal(finishUpdateCountsDiffer(before, after), null, label);
        // With no record, A's things are the old place's alone.
        const there = state === 'restored' || state === 'active' ? place : 'old';

        if (there === place || place === 'both') {
          assert.equal(amount31(after.counts, kind), expected[kind][there], label);
        }
      }
    }
  }
  // D's numbers (phase2-checks.md N=31): A restored, two old definitions with no owner and A's two copies of them, C's
  // one: 3 before, 3 after, not "5 automations before, 3 now".
  const d = site31({ kind: 'automations', state: 'restored', place: 'both' });

  assert.equal((await d.systemCounts()).counts.automations, 3);
  // Mutations (migrate-p2.mjs migrateP2Merge and systemCounts' mergedDefinitions): union by raw key (the definition's
  // own name for the copy's) - `both` fails; drop the old place - `old` fails; drop the new place - `own` fails.
});

/**
 * N=34: a Finish stopped and carried on. A was adopted by an earlier Finish and wrote, while it was applied, a
 * preference, a store key and an automation into A's own place alone; an Undo then restored A's record and took every
 * kind out of `moved`, leaving the copies. The old place has A's five definitions, with no owner (Undo took the owners
 * migration's labels off). C has an active record and one automation of their own. `step(n)` applies Finish's n-th step
 * as its migration leaves things (migrate-p2.mjs MIGRATE_P2_REGISTRY's order): person-adopt, owners, secret-store,
 * person-docs, automation-defs, each copy merged over the person's own place, theirs kept.
 */
function site34() {
  const nsA = personIdNamespace('u-a');
  const nsC = personIdNamespace('u-c');
  const recordAt = (userId) => `/api/v1/namespaces/${ personIdNamespace(userId) }/configmaps/person`;
  const objects = new Map([
    [`/api/v1/namespaces/${ nsA }`, { metadata: { name: nsA, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': 'u-a' } } }],
    [`/api/v1/namespaces/${ nsC }`, { metadata: { name: nsC, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': 'u-c' } } }],
    [recordAt('u-a'), recordOf('u-a', { state: 'restored', adoptedBy: 'person-adopt' })],
    [recordAt('u-c'), recordOf('u-c', {})],
    [`/api/v1/namespaces/dev-system/configmaps/dev-prefs-${ A }`, { metadata: { name: `dev-prefs-${ A }`, labels: { 'dev.rancher.io/owner': A } }, data: { 'prefs.json': JSON.stringify({ theme: 'dark', seen: 1 }) } }],
    [`/api/v1/namespaces/dev-system/secrets/dev-secrets-${ A }`, { metadata: { name: `dev-secrets-${ A }`, labels: { 'dev.rancher.io/kind': 'secrets', 'dev.rancher.io/owner': A } }, data: { GH_TOKEN: 'RkFLRS0x', JIRA: 'RkFLRS0y' } }],
    // The earlier Finish's copies, and what A wrote into them alone while it was applied.
    [`/api/v1/namespaces/${ nsA }/configmaps/prefs`, { metadata: { name: 'prefs' }, data: { 'prefs.json': JSON.stringify({ theme: 'dark', seen: 1, focus: 'on' }) } }],
    [`/api/v1/namespaces/${ nsA }/secrets/${ PERSON_ID_STORE_SECRET }`, { metadata: { name: PERSON_ID_STORE_SECRET }, data: { GH_TOKEN: 'RkFLRS0x', JIRA: 'RkFLRS0y', FIGMA: 'RkFLRS00' } }],
    [`/api/v1/namespaces/${ nsA }/configmaps/automation-fake-n32-a-own`, { metadata: { name: 'automation-fake-n32-a-own' } }],
    [`/api/v1/namespaces/${ nsC }/configmaps/automation-c-own`, { metadata: { name: 'automation-c-own' } }],
  ]);
  const definitions = ['one', 'two', 'three', 'four', 'five'];

  for (const name of definitions) {
    objects.set(`/api/v1/namespaces/dev-system/configmaps/dev-agent-${ name }`, { metadata: { name: `dev-agent-${ name }`, labels: { 'dev.rancher.io/kind': 'agent' } } });
    objects.set(`/api/v1/namespaces/${ nsA }/configmaps/automation-${ name }`, { metadata: { name: `automation-${ name }` } });
  }
  const k8s = apiserver(objects);
  const records = async() => [...objects].filter(([p]) => p.endsWith(`/configmaps/${ PERSON_ID_RECORD }`)).map(([, o]) => personRecordParse(o));
  const users = { items: [{ metadata: { name: 'u-a' }, principalIds: ['local://u-a'] }, { metadata: { name: 'u-c' }, principalIds: ['local://u-c'] }] };
  const stubs = {
    k8s,
    fs,
    path,
    meUsers:                    { get: async() => users },
    people:                     { scope: () => ({ path: () => '' }) },
    peopleRecordsNow:           records,
    NAMESPACE:                  'dev-system',
    INSTANCES:                  '/instances',
    LABEL_WORKSPACE:            'dev.rancher.io/workspace',
    STRATA_DIR:                 NOWHERE,
    STRATA_STORES:              { '': 'strata.db' },
    AGENT_ROOT:                 NOWHERE,
    AUTO_DIR:                   NOWHERE,
    reviewStore:                () => NOWHERE,
    conversationDoc:            async() => ({ items: {} }),
    assistantDoc:               () => ({ messages: [] }),
    readStoreDoc:               () => null,
    assistantFile:              (root) => root,
    secretStores:               { get: async() => ({ items: (await k8s('/api/v1/namespaces/dev-system/secrets')).items }) },
    prefsWrites:                { read: async(owner) => ({ prefs: prefsWriteStored(objects.get(`/api/v1/namespaces/dev-system/configmaps/dev-prefs-${ owner }`)) }) },
    countsUnowned:              async() => ({}),
    migrationHash:              sha,
    prefsWriteStored,
    personScopeAdopted,
    migrateP1Effective,
    migrateP1Counts,
    migrateP2AutomationsPlace,
    migrateP2StoreGroup,
    migrateP2Merge,
    migrateP2PersonMerged,
    personIdOf,
    personIdNamespace,
    personIdCanonical,
    PERSON_ID_STORE_SECRET,
  };
  const keys = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const { systemCounts } = new Function(...keys, [slice('migrationCanonical'), slice('docsMigrationPrefsOwner'), slice('autoReadJson'), slice('systemCounts'), 'return { systemCounts };'].join('\n'))(...keys.map((k) => stubs[k]));
  const active = async() => (await records()).filter((r) => r.state === 'active');
  const moved = async(kind) => {
    for (const r of await active()) {
      objects.set(recordAt(r.userId), recordOf(r.userId, { ...r, moved: [...new Set([...r.moved, kind])] }));
    }
  };
  const steps = [
    // person-adopt: A's record active again, nothing moved yet.
    async() => objects.set(recordAt('u-a'), recordOf('u-a', { state: 'active', adoptedBy: 'person-adopt' })),
    // owners: what has no owner is the adopted person's.
    async() => {
      for (const name of definitions) {
        objects.get(`/api/v1/namespaces/dev-system/configmaps/dev-agent-${ name }`).metadata.labels['dev.rancher.io/owner'] = A;
      }
    },
    // secret-store: A's old keys over A's own Secret, A's own value kept.
    async() => {
      const at = `/api/v1/namespaces/${ nsA }/secrets/${ PERSON_ID_STORE_SECRET }`;

      objects.set(at, { ...objects.get(at), data: { ...objects.get(`/api/v1/namespaces/dev-system/secrets/dev-secrets-${ A }`).data, ...objects.get(at).data } });
      await moved('secrets');
    },
    // person-docs: A's old fields over A's own document, A's own kept.
    async() => {
      const at = `/api/v1/namespaces/${ nsA }/configmaps/prefs`;
      const prefs = { ...prefsWriteStored(objects.get(`/api/v1/namespaces/dev-system/configmaps/dev-prefs-${ A }`)), ...prefsWriteStored(objects.get(at)) };

      objects.set(at, { ...objects.get(at), data: { 'prefs.json': JSON.stringify(prefs) } });
      await moved('prefs');
    },
    // automation-defs: each of A's definitions as `automation-<name>`, a copy already there kept.
    async() => {
      for (const name of definitions) {
        const at = `/api/v1/namespaces/${ nsA }/configmaps/automation-${ name }`;

        if (!objects.has(at)) {
          objects.set(at, { metadata: { name: `automation-${ name }` } });
        }
      }
      await moved('automations');
    },
  ];

  return {
    systemCounts, step: (n) => steps[n - 1](), records, objects, nsA,
  };
}

test('N=34: every part of Finish applied counts the same, with a preference, a key and an automation in A\'s own place alone', async() => {
  // Nothing applied (undone), then each step in turn, up to all five.
  const s = site34();
  const at = [await s.systemCounts()];

  for (let n = 1; n <= 5; n++) {
    await s.step(n);
    at.push(await s.systemCounts());
  }
  for (const [n, snapshot] of at.entries()) {
    // This site has no workspaces or conversation folders to read; the three copied kinds are all read.
    assert.deepEqual(snapshot.unread.filter((kind) => ['automations', 'secretStores', 'preferences'].includes(kind)), [], `${ n } applied`);
    assert.equal(snapshot.counts.automations, 7, `${ n } applied: A's five, A's own one, C's one`);
    assert.deepEqual(snapshot.counts.preferences[A], ['focus', 'seen', 'theme'], `${ n } applied`);
    assert.deepEqual(Object.keys(snapshot.counts.secretStores[A]).sort(), ['FIGMA', 'GH_TOKEN', 'JIRA'], `${ n } applied`);
  }
  // Every "before" a carried-on run can take against every later "after", and the Undo of all five. (The hashes are not
  // compared: once C has moved a kind, C's empty own place is an entry of its own, which holds nothing.)
  for (const [n, before] of at.entries()) {
    for (const after of at.slice(n)) {
      assert.equal(finishUpdateCountsDiffer(before, after), null, `before at ${ n } applied`);
    }
  }
  assert.equal(finishUpdateCountsDiffer(at[5], at[0]), null, 'Undo of all five');
  // D's state exactly (phase2-checks.md N=34): stopped at step 4, carried on, "before" read with person-adopt, owners and
  // secret-store applied. It said "5 automations before, 6 now".
  const d = site34();

  for (let n = 1; n <= 3; n++) {
    await d.step(n);
  }
  assert.deepEqual((await d.records()).find((r) => r.userId === 'u-a').moved, ['secrets']);
  const before = await d.systemCounts();

  await d.step(4);
  await d.step(5);
  assert.equal(finishUpdateCountsDiffer(before, await d.systemCounts()), null);
  assert.equal(before.counts.automations, 7);
  // Mutation: HEAD's systemCounts, which counted a person's own place once Finish was applied only when `moved` named the
  // kind - at 1 to 4 applied the automations are 5, the preferences and keys A's old place's alone.
});

test('N=34: once A has moved a kind, a copy missing from A\'s own place is one fewer, though the old place keeps it', async() => {
  const allFive = async() => {
    const s = site34();

    for (let n = 1; n <= 5; n++) {
      await s.step(n);
    }

    return s;
  };
  // An automation: its copy gone from A's own place after automation-defs, `dev-agent-three` still in the old place.
  const a = await allFive();
  const before = await a.systemCounts();

  a.objects.delete(`/api/v1/namespaces/${ a.nsA }/configmaps/automation-three`);
  const lost = await a.systemCounts();

  assert.equal(lost.counts.automations, 6);
  assert.notEqual(finishUpdateCountsDiffer(before, lost), null, 'Finish\'s check says so');
  // A preference: `seen` gone from A's own document after person-docs, still in A's old one.
  const p = await allFive();
  const was = await p.systemCounts();
  const at = `/api/v1/namespaces/${ p.nsA }/configmaps/prefs`;

  p.objects.set(at, { ...p.objects.get(at), data: { 'prefs.json': JSON.stringify({ theme: 'dark', focus: 'on' }) } });
  const short = await p.systemCounts();

  assert.deepEqual(short.counts.preferences[A], ['focus', 'theme']);
  assert.notEqual(finishUpdateCountsDiffer(was, short), null, 'Finish\'s check says so');
  // Before automation-defs, A reads automations from the old place, so the same copy gone is not one fewer.
  const early = site34();

  for (let n = 1; n <= 4; n++) {
    await early.step(n);
  }
  const then = await early.systemCounts();

  early.objects.delete(`/api/v1/namespaces/${ early.nsA }/configmaps/automation-three`);
  assert.equal(finishUpdateCountsDiffer(then, await early.systemCounts()), null);
  // Mutation: count merged (the old place and A's own together) whatever `moved` says - both copies' loss is hidden.
  // Mutation: own place alone whenever `moved` names the kind, undone or not - N=27's tests, where C's record keeps a
  // moved kind while everyone reads the old places, fail.
});
