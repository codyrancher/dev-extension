// Multi-user phase 2's `person-docs` migration (P2.3; designs/multi-user/phase2-plan.md 2.8): preferences field by
// field for every owner, the cluster's defaults, skills and My Work for the adopted person, read when it is applied.
// Through phase 1's runner, with the documents in memory; then once with dev-api's own reads and writes
// (docsMigrationDeps, sliced out of server.mjs) against an apiserver in memory, for the labels and the record's `moved`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateP1For, migrateP1Counts, migrateP1Effective } from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P2_REGISTRY, migrateP2Newest } from '../dev-api/migrate-p2.mjs';
import {
  MIGRATE_P2_DOCS, MIGRATE_P2_DOCS_BY, MIGRATE_P2_DOCS_DEFAULTS, MIGRATE_P2_DOCS_SKILL_KEYS,
} from '../dev-api/migrate-p2-docs.mjs';
import { prefsWriteStored } from '../dev-api/prefs-writes.mjs';
import {
  personRecordParse, personRecordBody, personRecordActive, personRecordNamespaceTrusted, PERSON_RECORD_KINDS,
} from '../dev-api/person-record.mjs';
import {
  personIdOf, personIdNamespace, personIdCanonical, PERSON_ID_RECORD,
} from '../person-id.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const short = (text) => sha(text).slice(0, 16);
const A = 'local---u-a';
const B = 'local---u-b';

/**
 * Two people's preferences, the cluster's defaults, skills and My Work, in memory. `targets[owner][to]` are the
 * people's own documents (a namespace is there when the owner has a key), `moved[owner]` their record's.
 */
function rig({ myWork = true, adopted = B } = {}) {
  const world = {
    prefs:     { [A]: { theme: '"dark"', seen: '{"lte-a":1}' }, [B]: { theme: '"light"' } },
    defaults:  { 'comment-style.json': '{"tone":"plain"}', 'agent-defaults.json': '{"cli":"claude"}', 'actions.json': '[]' },
    skills:    { 'prompt__fix': 'Fix it', 'skill__review': '# Review' },
    myWork:    myWork ? { 'layout.yaml': 'v: 1\n' } : null,
    targets:   { [A]: {}, [B]: {} },
    moved:     { [A]: [], [B]: [] },
    writes:    0,
    adopted,
  };
  const deps = () => ({
    hash:      sha,
    adopted:   async() => world.adopted,
    owners:    async() => [A, B],
    documents: async() => [
      ...Object.entries(world.prefs).map(([owner, units]) => ({
        id: `prefs:uid-${ owner.slice(-1) }`, kind: 'prefs', owner, sources: [`uid-${ owner.slice(-1) }`], targets: [{ to: 'prefs', units: { ...units } }],
      })),
      {
        id:      'docs',
        kind:    'docs',
        owner:   '',
        sources: ['uid-style', 'uid-skills', ...(world.myWork ? ['uid-my-work'] : [])],
        targets: [
          { to: 'defaults', units: { ...world.defaults } },
          { to: 'skills', units: { ...world.skills } },
          ...(world.myWork ? [{ to: 'my-work', units: { ...world.myWork } }] : []),
        ],
      },
    ],
    target: async(owner, to) => (world.targets[owner] ? { ...world.targets[owner][to] || {} } : null),
    write:  async(owner, to, units) => {
      world.targets[owner][to] = { ...world.targets[owner][to] || {}, ...units };
      world.writes += Object.keys(units).length;
    },
    moved: async(owner, kind, on) => {
      const had = world.moved[owner].includes(kind);

      world.moved[owner] = on ? [...new Set([...world.moved[owner], kind])] : world.moved[owner].filter((k) => k !== kind);

      return had !== on;
    },
  });
  const kept = {};
  const runner = migrateP1For({
    migrations: [{ ...MIGRATE_P2_DOCS, deps }],
    extra:      MIGRATE_P2_REGISTRY,
    read:       async() => ({ ...kept }),
    write:      async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
  });

  return { world, runner, deps };
}

async function finish(r) {
  const planned = await r.runner.plan('person-docs');

  await r.runner.apply('person-docs', { hash: planned.body.hash });
  await r.runner.idle();

  return planned.body;
}

const results = async(r) => (await r.runner.get('person-docs')).body.report.results;

test('each owner\'s preferences, and the adopted person\'s defaults, skills and My Work, land in their own documents', async() => {
  const r = rig();
  const planned = await finish(r);

  assert.deepEqual(r.world.targets[A].prefs, r.world.prefs[A]);
  assert.deepEqual(r.world.targets[B].prefs, r.world.prefs[B]);
  assert.deepEqual(r.world.targets[B].defaults, r.world.defaults);
  assert.deepEqual(r.world.targets[B].skills, r.world.skills);
  assert.deepEqual(r.world.targets[B]['my-work'], { 'layout.yaml': 'v: 1\n' });
  assert.equal(r.world.targets[A].defaults, undefined, 'the defaults are the adopted person\'s alone');
  assert.deepEqual(r.world.moved, { [A]: ['prefs'], [B]: ['prefs', 'docs'] });
  assert.deepEqual(MIGRATE_P2_DOCS.count(planned.report), { prefs: 2, docs: 1 });
  // The old documents are kept (M5), and the entry is applied.
  assert.deepEqual((await results(r)).docs.kept, ['ConfigMap uid uid-style', 'ConfigMap uid uid-skills', 'ConfigMap uid uid-my-work']);
  const entry = (await r.runner.list()).find((m) => m.name === 'person-docs');

  assert.equal(entry.applied, true);
  assert.equal(entry.kept.length, 5);
});

test('no My Work, no my-work document; and the report names no owner and no value', async() => {
  const r = rig({ myWork: false });
  const planned = await finish(r);

  assert.equal(r.world.targets[B]['my-work'], undefined);
  const text = JSON.stringify(planned.report) + JSON.stringify(await results(r));

  for (const plain of [A, B, 'dark', 'Fix it', 'plain', 'claude']) {
    assert.ok(!text.includes(plain), plain);
  }
  assert.equal(planned.report.items.find((i) => i.id === 'docs').person, '', 'Finish plans before person-adopt: nobody named');
  assert.equal((await results(r)).docs.person, short(B), 'who it went to, by hash, for restore');
});

test('applying twice writes nothing the second time; planning again finds the same items, already done', async() => {
  const r = rig();
  const planned = await finish(r);
  const writes = r.world.writes;

  const again = await r.runner.apply('person-docs', { hash: planned.hash });

  await r.runner.idle();
  assert.equal(again.body.started, 0);
  const fresh = await r.runner.plan('person-docs');

  await r.runner.apply('person-docs', { hash: fresh.body.hash });
  await r.runner.idle();
  assert.equal(r.world.writes, writes);
  assert.deepEqual(Object.values(await results(r)).map((x) => x.state), ['already', 'already', 'already']);
});

test('a save in the new place survives Undo and a second Finish, reported kept-newer, and the counts compare equal', async() => {
  const r = rig();
  const planned = await finish(r);
  const counts = (prefs) => migrateP1Counts({ prefs: prefs.map((p) => ({ owner: p.owner, fields: p.data })) }, sha).counts.preferences;
  const before = counts(Object.entries(r.world.prefs).map(([owner, data]) => ({ owner, data })));

  // As A, a new theme saved where A's preferences are now read.
  r.world.targets[A].prefs.theme = '"solarized"';
  await r.runner.restore('person-docs', { ids: planned.report.items.map((i) => i.id) });
  await r.runner.idle();
  assert.deepEqual(r.world.moved, { [A]: [], [B]: [] });
  // Finish again: a fresh plan reads what it last wrote from the earlier report, which the restore kept.
  const fresh = await r.runner.plan('person-docs');

  assert.equal(fresh.body.report.items.find((i) => i.kind === 'prefs' && i.person === short(A)).targets[0].units.theme.last, short('"dark"'));
  await r.runner.apply('person-docs', { hash: fresh.body.hash });
  await r.runner.idle();
  assert.equal(r.world.targets[A].prefs.theme, '"solarized"', 'the save is still there');
  assert.deepEqual((await results(r))['prefs:uid-a'].keptNewer, { 'prefs/theme': { target: short('"solarized"'), source: short('"dark"') } });
  assert.deepEqual(r.world.moved[A], ['prefs']);
  // The fields are the same either way: the per-person count (field names) compares equal.
  const after = counts(migrateP1Effective([], [{ owner: A, data: prefsWriteStored({ data: { 'prefs.json': JSON.stringify(Object.fromEntries(Object.entries(r.world.targets[A].prefs).map(([k, v]) => [k, JSON.parse(v)]))) } }) }, { owner: B, data: prefsWriteStored({ data: { 'prefs.json': JSON.stringify({ theme: 'light' }) } }) }]));

  assert.deepEqual(after, before);
});

test('M13: Finish, saves in the new place, Undo, changes in the old place, Finish: each key\'s newest save wins, judged whole', async() => {
  const r = rig();

  // Key 1 (`theme`), key 2 (`inbox`) and key 3 (`focus`) of A's preferences; B's defaults for a document key.
  r.world.prefs[A] = { theme: '"dark"', inbox: '{"seen":[]}', focus: '{"snooze":0}' };
  const planned = await finish(r);

  // As A, after Finish: new values for keys 1 and 2 where A's preferences are read now; B saves new actions there.
  r.world.targets[A].prefs.theme = '"solarized"';
  r.world.targets[A].prefs.inbox = '{"seen":["n1"]}';
  r.world.targets[B].defaults['actions.json'] = '[{"id":"new"}]';
  await r.runner.restore('person-docs', { ids: planned.report.items.map((i) => i.id) });
  await r.runner.idle();
  // After Undo, in the old place, read again: keys 2 and 3 changed; B's actions changed there too.
  r.world.prefs[A].inbox = '{"seen":["n2"]}';
  r.world.prefs[A].focus = '{"snooze":1765395838000}';
  r.world.defaults['actions.json'] = '[{"id":"old-after-undo"}]';
  const left = structuredClone({ prefs: r.world.prefs, defaults: r.world.defaults });

  await finish(r);
  const got = await results(r);

  // Key 1 changed only in the new place: kept, as before (kept-newer, both hashes).
  assert.equal(r.world.targets[A].prefs.theme, '"solarized"');
  assert.deepEqual(got['prefs:uid-a'].keptNewer, { 'prefs/theme': { target: short('"solarized"'), source: short('"dark"') } });
  // Key 2 changed in both, the old place after Undo: its value wins whole (replaced, both hashes). Not merged: n1 is gone.
  assert.equal(r.world.targets[A].prefs.inbox, '{"seen":["n2"]}');
  assert.deepEqual(got['prefs:uid-a'].replaced, { 'prefs/inbox': { target: short('{"seen":["n1"]}'), source: short('{"seen":["n2"]}') } });
  // Key 3 changed only in the old place: copied, and written.
  assert.equal(r.world.targets[A].prefs.focus, '{"snooze":1765395838000}');
  assert.equal(got['prefs:uid-a'].wrote['prefs/focus'], short('{"snooze":1765395838000}'));
  assert.equal(got['prefs:uid-a'].wrote['prefs/inbox'], short('{"seen":["n2"]}'));
  assert.equal('prefs/theme' in got['prefs:uid-a'].wrote, false, 'a kept key is not what this copy wrote');
  // A default document's key is judged the same way.
  assert.equal(r.world.targets[B].defaults['actions.json'], '[{"id":"old-after-undo"}]');
  assert.deepEqual(Object.keys(got.docs.replaced), ['defaults/actions.json']);
  // Nothing wrote the old place: it is byte for byte what the person left in it.
  assert.deepEqual({ prefs: r.world.prefs, defaults: r.world.defaults }, left);
  // Mutation: the rule before N=24 (a key the target holds and the last copy did not write is kept-newer, whatever the
  // old place did), and key 2 and B's actions keep the new place's older values.
});

test('migrateP2Newest, the rule each copy migration asks (secret-store, person-docs, automation-defs)', () => {
  const at = (source, copied, target, wrote) => migrateP2Newest({ source, copied, target, ...(wrote === undefined ? {} : { wrote }) });

  assert.equal(at('s1', '', ''), 'copy', 'nothing there: copied');
  assert.equal(at('s1', 's0', ''), 'copy', 'gone from the new place: copied again');
  assert.equal(at('s1', '', 's1'), 'already', 'the source is there');
  assert.equal(at('s1', '', 't1'), 'kept-newer', 'no earlier copy and a value there (pm round 4 S2)');
  assert.equal(at('s1', 's1', 't1'), 'kept-newer', 'only the new place changed');
  assert.equal(at('s2', 's1', 's1'), 'copy', 'only the old place changed: the last copy is overwritten');
  assert.equal(at('s2', 's1', 't1'), 'replaced', 'both changed: the old place, written after Undo, wins whole');
  assert.equal(at('s1', 's1', 'w1', 'w1'), 'already', 'neither changed, for a copy that writes another hash than it reads');
  assert.equal(at('s2', 's1', 'w1', 'w1'), 'copy');
  assert.equal(at('s2', 's1', 's1', 'w1'), 'replaced', 'the target is judged against what was written, not what was read');
});

test('a unit with no record of what was written there, holding a value, is kept-newer too (pm round 4 S2)', async() => {
  const r = rig();

  r.world.targets[A].prefs = { theme: '"mine"' };
  await finish(r);
  assert.equal(r.world.targets[A].prefs.theme, '"mine"');
  assert.equal(r.world.targets[A].prefs.seen, '{"lte-a":1}', 'a field it does not hold is still copied');
  assert.deepEqual(Object.keys((await results(r))['prefs:uid-a'].keptNewer), ['prefs/theme']);
});

test('a source changed since the plan is skipped (M2); before person-adopt the defaults fail and say why', async() => {
  const r = rig({ adopted: '' });
  const planned = await r.runner.plan('person-docs');

  r.world.prefs[A].theme = '"blue"';
  await r.runner.apply('person-docs', { hash: planned.body.hash });
  await r.runner.idle();
  const got = await results(r);

  assert.equal(got['prefs:uid-a'].state, 'skipped');
  assert.equal(r.world.targets[A].prefs, undefined);
  assert.equal(got['prefs:uid-b'].state, 'applied');
  assert.equal(got.docs.state, 'failed');
  assert.match(got.docs.why, /person-adopt/);
});

test('verify says each planned unit is in the person\'s document; drift names a document changed after its copy', async() => {
  const r = rig();

  await finish(r);
  assert.equal((await r.runner.get('person-docs', { verify: true })).body.verify.ok, true);
  delete r.world.targets[B].skills.skill__review;
  const checked = (await r.runner.get('person-docs', { verify: true })).body.verify;

  assert.equal(checked.items.find((i) => i.id === 'docs').ok, false);
  const newest = (await r.runner.get('person-docs')).body.report;

  assert.deepEqual(await MIGRATE_P2_DOCS.drift(newest, r.deps()), []);
  r.world.prefs[A].theme = '"from an old tab"';
  assert.deepEqual(await MIGRATE_P2_DOCS.drift(newest, r.deps()), ['person-docs: a preference or default document changed after it was copied']);
});

/** server.mjs's own functions, by name. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** An apiserver in memory: objects by path, a namespace's ConfigMaps listed, merge patches, versions checked. */
function apiserver(objects) {
  let version = 1;
  const gone = () => Object.assign(new Error('404'), { status: 404 });

  return async function k8s(at, init = {}) {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === 'GET') {
      if (objects.has(at)) {
        return structuredClone(objects.get(at));
      }
      if (/\/configmaps$/.test(at)) {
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

test('dev-api\'s own writes: each document labeled with its owner and written-by, and the record\'s `moved` (P2.3 mutation)', async() => {
  const ns = personIdNamespace('u-b');
  const record = personRecordBody({
    v:           1,
    userId:      'u-b',
    owner:       personIdCanonical('u-b'),
    displayName: 'Bea',
    projectId:   '',
    home:        '/dev-users/u-b',
    paths:       {
      notes: '/dev-users/u-b/strata', automations: '/dev-users/u-b/automations', artifacts: '/dev-users/u-b/artifacts', githubStore: '/dev-users/u-b/github-store',
    },
    parts:      [],
    agentPod:   'dev-agents/agent',
    moved:      [],
    state:      'active',
    adoptedBy:  'person-adopt',
    finishedBy: '',
  });
  const objects = new Map([
    [`/api/v1/namespaces/${ ns }`, { metadata: { name: ns, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': 'u-b' } } }],
    [`/api/v1/namespaces/${ ns }/configmaps/person`, { ...record, metadata: { ...record.metadata, resourceVersion: '1' } }],
    ['/api/v1/namespaces/dev-system/configmaps/dev-prefs-local---u-b', { metadata: { name: 'dev-prefs-local---u-b', uid: 'p1', labels: { 'dev.rancher.io/owner': B } }, data: { 'prefs.json': '{"theme":"light"}' } }],
    ['/api/v1/namespaces/dev-system/configmaps/dev-comment-style', { metadata: { name: 'dev-comment-style', uid: 's1' }, data: { 'style.json': '{"tone":"plain"}' } }],
    ['/api/v1/namespaces/dev-system/configmaps/dev-skills', { metadata: { name: 'dev-skills', uid: 'k1' }, data: { prompt__fix: 'Fix it', 'other-key': 'not theirs' } }],
  ]);
  const k8s = apiserver(objects);
  const stubs = {
    k8s,
    meUsers:                      { get: async() => ({ items: [] }) },
    people:                       { adopted: async() => true, agent: async() => ({ owner: B }) },
    peopleRecordsNow:             async() => [{ owner: B }],
    failure:                      (status, message) => Object.assign(new Error(message), { status }),
    NAMESPACE:                    'dev-system',
    ACTIONS_MAP:                  'dev-actions',
    SKILLS_MAP:                   'dev-skills',
    migrationHash:                sha,
    prefsWriteStored,
    personIdOf,
    personIdNamespace,
    personIdCanonical,
    PERSON_ID_RECORD,
    PERSON_RECORD_KINDS,
    personRecordParse,
    personRecordBody,
    personRecordActive,
    personRecordNamespaceTrusted,
    MIGRATE_P2_DOCS_BY,
    MIGRATE_P2_DOCS_DEFAULTS,
    MIGRATE_P2_DOCS_SKILL_KEYS,
  };
  const code = [
    slice('migrationAdopted'), slice('migrationCanonical'), slice('personMovedSet'), slice('docsMigrationDocuments'), slice('docsMigrationDeps'),
    'return { docsMigrationDeps };',
  ].join('\n');
  const keys = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const { docsMigrationDeps } = new Function(...keys, code)(...keys.map((k) => stubs[k]));
  const kept = {};
  const runner = migrateP1For({
    migrations: [{ ...MIGRATE_P2_DOCS, deps: docsMigrationDeps }],
    read:       async() => ({ ...kept }),
    write:      async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
  });
  const planned = await runner.plan('person-docs');

  await runner.apply('person-docs', { hash: planned.body.hash });
  await runner.idle();
  const results = (await runner.get('person-docs')).body.report.results;

  assert.deepEqual(Object.values(results).map((x) => x.state), ['applied', 'applied'], JSON.stringify(results));
  for (const to of ['prefs', 'defaults', 'skills']) {
    const written = objects.get(`/api/v1/namespaces/${ ns }/configmaps/${ to }`);

    assert.equal(written.metadata.labels['dev.rancher.io/owner'], B, to);
    assert.equal(written.metadata.labels['dev.rancher.io/kind'], to);
    assert.equal(written.metadata.annotations['dev.rancher.io/written-by'], 'migration:person-docs');
  }
  assert.deepEqual(prefsWriteStored(objects.get(`/api/v1/namespaces/${ ns }/configmaps/prefs`)), { theme: 'light' });
  assert.deepEqual(objects.get(`/api/v1/namespaces/${ ns }/configmaps/defaults`).data, { 'comment-style.json': '{"tone":"plain"}' });
  assert.deepEqual(objects.get(`/api/v1/namespaces/${ ns }/configmaps/skills`).data, { prompt__fix: 'Fix it' });
  assert.deepEqual(personRecordParse(objects.get(`/api/v1/namespaces/${ ns }/configmaps/person`)).moved, ['prefs', 'docs']);
  // The old documents are where they were.
  assert.equal(objects.get('/api/v1/namespaces/dev-system/configmaps/dev-skills').data['other-key'], 'not theirs');
});
