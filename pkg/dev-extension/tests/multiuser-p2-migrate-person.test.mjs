// Multi-user phase 2, P2.3's `person-adopt` (dev-api/migrate-p2-person.mjs, builder C), through phase 1's runner
// against an apiserver held in memory (multiuser-p2-migrate-rig.mjs). What is held: who the plan names and offers
// (0.3 item 2, decision 15, design review R3-B2, R3-S1 and R4-S1); that apply refuses to guess between two people;
// that the record keeps the data where it is and names the agent pod; `finishedBy`; Undo and a second Finish bringing
// back the same record; `applied(deps)` by the records alone (2.8); `setup` with nothing to adopt; a second apply
// writing nothing; and no owner name in a report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MIGRATE_P2_PERSON, MIGRATE_P2_PERSON_HINT_ADMINS, MIGRATE_P2_PERSON_WORKSPACE_APPS, migrateP2PersonLiveNotes, migrateP2PersonWorkspaceRow,
} from '../dev-api/migrate-p2-person.mjs';
import { isWorkspaceRow } from '../workspace-inventory.mjs';
import { strataCreateNote, strataDeleteNote, strataInit } from '../dev-api/strata-store.mjs';
import { migrateP2OwnersWant } from '../dev-api/migrate-p2-owners.mjs';
import { personRecordLegacyPlaces, personRecordParse, PERSON_RECORD_PARTS } from '../dev-api/person-record.mjs';
import { personIdCanonical } from '../person-id.mjs';
import { finishUpdateChoice } from '../finish-update.mjs';
import {
  apiserver, MOUNTS, node, READER, reviews, runner, seedRecord, seedStore, sha, user,
} from './multiuser-p2-migrate-rig.mjs';

const A = 'u-4xw7c';
const B = 'u-g2f2f';
const C = 'u-hfxl7';
const D = 'u-mg272';
const USERS = [
  user(A, 'mu-a', 'Test A'), user(B, 'mu-b', 'Test B'), user(C, 'mu-c', 'Test C'), user(D, 'mu-d', 'Test D'),
  user('u-b4qkhsnliz', '', 'System account for Cluster local', { principalIds: ['system://local', 'local://u-b4qkhsnliz'] }),
];
const recordOf = (api, id) => personRecordParse(api.get(`/api/v1/namespaces/dev-u-${ id }/configmaps/person`));

/**
 * The person's Rancher in miniature: A, C and D administrators, B a standard user, a system account that is an
 * administrator too (and is never offered). `stores` are dev-system stores by user id.
 */
function site({
  stores = [], admins = [A, C, D, 'u-b4qkhsnliz'], secretOwner = '', nothing = false, by = '', legacyNotes = null, owners = null, instances = [], counts = null,
  apps = [],
} = {}) {
  const api = apiserver();
  const sar = reviews(admins);
  const fs = node();

  for (const id of stores) {
    seedStore(api, personIdCanonical(id), { GH_TOKEN: `FAKE-${ id }` });
  }
  const deps = () => ({
    k8s:       api.k8s,
    hash:      sha,
    users:     async() => ({ items: USERS }),
    review:    sar.review,
    instances:   async() => ({ items: instances }),
    apps:        async() => ({ items: apps }),
    namespace:   'dev-system',
    secretOwner,
    nothing:     async() => nothing,
    owners:      async() => owners,
    legacyNotes: async() => legacyNotes,
    // The site-wide /system/counts the plan once read: handed in to show it is not.
    counts:      async() => counts,
    mounts:    async() => MOUNTS,
    fs,
    reader:    READER,
    by,
  });
  const run = runner([{ ...MIGRATE_P2_PERSON, deps }]);

  return {
    api, sar, fs, deps, ...run,
  };
}

const adoptOf = (report) => report.items.find((i) => i.kind === 'adopt');

test('one store: its owner is the one adopted, with nobody to choose between, and the report names no owner in the clear', async() => {
  const s = site({ stores: [A] });
  const report = await MIGRATE_P2_PERSON.plan(s.deps());

  assert.deepEqual(s.api.writes, [], 'a plan writes nothing');
  assert.equal(adoptOf(report).userId, A);
  assert.equal(adoptOf(report).name, 'Test A');
  assert.equal(adoptOf(report).username, 'mu-a');
  assert.equal(adoptOf(report).namespace, `dev-u-${ A }`);
  assert.equal(adoptOf(report).record, false);
  assert.deepEqual(report.candidates, []);
  assert.equal(report.setup, false);
  assert.doesNotMatch(JSON.stringify(report), /local---/);
});

test('apply makes the record where the data already is, naming the agent pod; a second apply writes nothing', async() => {
  const s = site({ stores: [A] });
  const { planned, entry } = await s.finish('person-adopt', { by: personIdCanonical(A) });

  assert.equal(entry.report.results.adopt.state, 'applied');
  const record = recordOf(s.api, A);
  const places = personRecordLegacyPlaces(MOUNTS);

  assert.equal(record.home, '/var/lib/rancher/extension-studio/agent');
  assert.deepEqual(record.paths, places.paths);
  assert.equal(record.paths.notes, '/var/lib/rancher/dev-workspaces/.strata');
  assert.deepEqual(record.parts, PERSON_RECORD_PARTS);
  assert.equal(record.agentPod, 'dev-agents/agent');
  assert.equal(record.adoptedBy, 'person-adopt');
  assert.deepEqual(record.moved, [], 'nothing is read from the new place until its copy is made');
  assert.equal(record.finishedBy, '', 'A finished it for themselves');
  assert.equal(record.displayName, 'Test A');
  assert.equal(s.fs.dirs.size, 0, 'no new home is made for the adopted person');
  assert.equal(entry.applied, true);
  assert.equal(entry.state, 'applied');

  const before = s.api.writes.length;
  const same = await s.runs.apply('person-adopt', { hash: planned.hash, by: personIdCanonical(A) });

  assert.equal(same.status, 200, 'the same plan again has nothing left to apply');
  assert.equal(same.body.started, 0);
  const again = await s.finish('person-adopt', { by: personIdCanonical(A) });

  assert.equal(s.api.writes.length, before, 'a new plan and its apply write nothing');
  assert.equal(again.entry.report.results.adopt.state, 'already');
});

test('finishedBy names the administrator who applied it only when that is someone else', async() => {
  const s = site({ stores: [A] });

  await s.finish('person-adopt', { by: personIdCanonical(D) });
  assert.equal(recordOf(s.api, A).finishedBy, personIdCanonical(D));
  // The runner hands the applying administrator over the one deps() named, as `by` is the request's.
  const mine = site({ stores: [A], by: personIdCanonical(D) });

  await mine.finish('person-adopt', { by: personIdCanonical(A) });
  assert.equal(recordOf(mine.api, A).finishedBy, '');
});

test('two stores: nobody is named, both are offered, and apply refuses without a pick', async() => {
  const s = site({ stores: [A, C] });
  const { planned, entry } = await s.finish('person-adopt');

  assert.equal(adoptOf(planned.report).userId, '');
  assert.deepEqual(planned.report.candidates, [
    {
      userId: A, name: 'Test A', username: 'mu-a', preselected: false,
    },
    {
      userId: C, name: 'Test C', username: 'mu-c', preselected: false,
    },
  ]);
  assert.equal(entry.report.results.adopt.state, 'failed');
  assert.match(entry.report.results.adopt.why, /apply needs the one chosen/);
  assert.equal(recordOf(s.api, A), null);
  assert.equal(recordOf(s.api, C), null);
  assert.equal(entry.applied, false);

  await s.runs.apply('person-adopt', { hash: planned.hash, person: C });
  await s.runs.idle();
  assert.equal(recordOf(s.api, C).adoptedBy, 'person-adopt');
  assert.equal(recordOf(s.api, A), null);
});

test('a pick the plan does not offer is refused', async() => {
  const s = site({ stores: [A, C] });
  const { entry } = await s.finish('person-adopt', { person: B });

  assert.equal(entry.report.results.adopt.state, 'failed');
  assert.match(entry.report.results.adopt.why, /not someone this plan offers/);
  assert.equal(recordOf(s.api, B), null);
});

test('R2 (P2.15): DEV_SECRET_OWNER names nobody, so with two stores nobody is preselected however it is handed in', async() => {
  // R1 preselected the store DEV_SECRET_OWNER named; R2 deletes the env, and the plan no longer reads it.
  for (const secretOwner of [`dev-secrets-${ personIdCanonical(C) }`, personIdCanonical(C), C]) {
    const s = site({ stores: [A, C], secretOwner });
    const report = await MIGRATE_P2_PERSON.plan(s.deps());

    assert.equal(adoptOf(report).userId, '', secretOwner);
    assert.deepEqual(report.candidates.map((c) => [c.userId, c.preselected]), [[A, false], [C, false]], secretOwner);
    assert.deepEqual(report.items.filter((i) => i.kind === 'new').map((i) => i.userId), [A, C], 'both counted until one is picked');
  }
});

test('a store owner who is not an administrator is never offered, and keeps what is theirs as a new item', async() => {
  const s = site({ stores: [A, B] });
  const report = await MIGRATE_P2_PERSON.plan(s.deps());

  assert.equal(adoptOf(report).userId, A, 'one candidate is simply the one adopted');
  assert.deepEqual(report.candidates, []);
  assert.deepEqual(report.items.filter((i) => i.kind === 'new').map((i) => [i.userId, i.name, i.username]), [[B, 'Test B', 'mu-b']]);
  assert.ok(report.items.find((i) => i.kind === 'new').id.startsWith('new:'));
  assert.ok(s.sar.asked.includes(B), 'B was checked, not assumed');

  const { entry } = await site({ stores: [A, B] }).finish('person-adopt');

  assert.equal(entry.report.results[report.items[1].id].state, 'already', 'a new item changes nothing');
});

test('every store owner a standard user: the administrators are offered, nobody preselected, with the administrators hint', async() => {
  const s = site({ stores: [B], by: personIdCanonical(A) });
  const report = await MIGRATE_P2_PERSON.plan(s.deps());

  assert.deepEqual(report.candidates.map((c) => [c.userId, c.preselected]), [[A, false], [C, false], [D, false]]);
  assert.equal(report.hint, MIGRATE_P2_PERSON_HINT_ADMINS);
  assert.equal(adoptOf(report).userId, '');
  assert.ok(!report.candidates.some((c) => c.userId === 'u-b4qkhsnliz'), 'a system account is never offered');
  assert.deepEqual(report.items.filter((i) => i.kind === 'new').map((i) => i.userId), [B]);
});

test('a store whose owner cannot be offered, and one administrator: that administrator is a pick, never adopted unasked', async() => {
  const s = site({ stores: [B], admins: [A], by: personIdCanonical(A) });
  const report = await MIGRATE_P2_PERSON.plan(s.deps());

  assert.equal(adoptOf(report).userId, '', 'nobody is named');
  assert.deepEqual(report.candidates.map((c) => [c.userId, c.preselected]), [[A, false]]);
  assert.equal(report.hint, MIGRATE_P2_PERSON_HINT_ADMINS);
  assert.deepEqual(finishUpdateChoice(report).candidates.map((c) => c.userId), [A], 'the sheet asks, with its hint');
  assert.equal(finishUpdateChoice(report).picked, '');

  const { planned, entry } = await s.finish('person-adopt', { by: personIdCanonical(A) });

  assert.equal(entry.report.results.adopt.state, 'failed', 'apply refuses without a pick');
  assert.equal(recordOf(s.api, A), null);
  await s.runs.apply('person-adopt', { hash: planned.hash, person: A, by: personIdCanonical(A) });
  await s.runs.idle();
  assert.equal(recordOf(s.api, A).adoptedBy, 'person-adopt', 'adopted once picked');
  // A store whose owner names nobody here is still someone's data: the presser is not preselected over it either.
  const unplaced = site({ admins: [A, C], by: personIdCanonical(A) });

  seedStore(unplaced.api, 'github-user---1000009', { GH_TOKEN: 'FAKE-gone' });
  const gone = await MIGRATE_P2_PERSON.plan(unplaced.deps());

  assert.equal(adoptOf(gone).userId, '');
  assert.deepEqual(gone.candidates.map((c) => [c.userId, c.preselected]), [[A, false], [C, false]]);
  assert.equal(gone.hint, MIGRATE_P2_PERSON_HINT_ADMINS);
});

test('an upgraded Rancher whose data is a GitHub user\'s: that person is adopted, never the local administrator who presses Finish', async() => {
  const G = 'u-gh7k2';
  const L = 'user-l9x4q';
  const users = [
    user(G, 'author-a', 'Author A', { principalIds: ['github_user://1000001', `local://${ G }`] }),
    user(L, 'admin', 'Default Admin'),
  ];
  // Both are administrators; the store, as a release before multi-user left it, is named by the GitHub principal.
  const upgraded = () => {
    const api = apiserver();
    const sar = reviews([G, L]);
    const fs = node();

    seedStore(api, 'github-user---1000001', { GH_TOKEN: 'FAKE-g' });
    const deps = () => ({
      k8s: api.k8s, hash: sha, users: async() => ({ items: users }), review: sar.review, instances: async() => ({ items: [] }), apps: async() => ({ items: [] }), namespace: 'dev-system', nothing: async() => false, mounts: async() => MOUNTS, fs, reader: READER, by: personIdCanonical(L),
    });

    return { api, ...runner([{ ...MIGRATE_P2_PERSON, deps }]) };
  };
  const s = upgraded();
  const { planned, entry } = await s.finish('person-adopt', { by: personIdCanonical(L) });

  assert.equal(adoptOf(planned.report).userId, G, 'the store\'s owner, by their GitHub principal');
  assert.deepEqual(adoptOf(planned.report).choices, [G]);
  assert.deepEqual(planned.report.candidates, [], 'nobody to choose between');
  assert.equal(planned.report.setup, false);
  assert.equal(entry.applied, true);
  const record = recordOf(s.api, G);

  assert.equal(record.adoptedBy, 'person-adopt');
  assert.equal(record.agentPod, 'dev-agents/agent');
  assert.equal(record.finishedBy, personIdCanonical(L), 'the administrator who pressed it is named, not adopted');
  assert.equal(recordOf(s.api, L), null);
  // The presser asked for by name in its place is refused.
  const asked = upgraded();
  const other = await asked.finish('person-adopt', { person: L, by: personIdCanonical(L) });

  assert.equal(other.entry.report.results.adopt.state, 'failed');
  assert.match(other.entry.report.results.adopt.why, /not someone this plan offers/);
  assert.equal(recordOf(asked.api, L), null);
  assert.equal(recordOf(asked.api, G), null);
});

test('no store: the administrator planning it is preselected; a fresh install with one administrator asks nothing and says setup', async() => {
  const s = site({ by: personIdCanonical(D), nothing: true });
  const report = await MIGRATE_P2_PERSON.plan(s.deps());

  assert.equal(adoptOf(report).userId, D);
  assert.deepEqual(report.candidates.map((c) => [c.userId, c.preselected]), [[A, false], [C, false], [D, true]]);
  assert.equal(report.hint, '');
  assert.equal(report.setup, true);

  const one = site({ by: personIdCanonical(A), nothing: true, admins: [A] });
  const { planned, entry } = await one.finish('person-adopt');

  assert.equal(adoptOf(planned.report).userId, A);
  assert.deepEqual(planned.report.candidates, []);
  assert.equal(entry.setup, true);
  assert.equal(entry.applied, true);
  assert.equal(recordOf(one.api, A).agentPod, 'dev-agents/agent');
});

/** The owners migration's deps, as server.mjs builds them: conversation rows and automation definitions. */
function ownersOf({ rows = [], definitions = [], workspaces = {} }) {
  return {
    canonical:      (o) => o,
    workspaceOwner: (name) => workspaces[name] || '',
    kinds:          [
      // A Rancher's AppInstance the adopted person gets, which is no workspace: not a tile.
      { kind: 'appinstances', list: async() => [{ ref: 'uid-rancher1', name: 'rancher1', owner: '', was: '', workspace: '' }] },
      { kind: 'automations', list: async() => definitions },
      { kind: 'conversations', batch: true, list: async() => rows },
    ],
  };
}
const row = (id, owner = '', workspace = '') => ({
  ref: id, owner, was: '', workspace, drawer: !workspace,
});
const definition = (name, owner = '') => ({
  ref: `uid-${ name }`, name: `dev-agent-${ name }`, owner, was: '', workspace: '',
});
const workspace = (name, owner = '') => ({ metadata: { name, labels: { 'dev.rancher.io/workspace': name, ...(owner ? { 'dev.rancher.io/owner': owner } : {}) } } });
// A workspace's companion AppInstance (its Rancher): not a workspace of its own.
const companion = (name, ws) => ({ metadata: { name, labels: { 'dev.rancher.io/workspace': ws } } });

test('no store but notes and conversation rows: not setup, and they are adopted in place for the person chosen', async() => {
  const s = site({
    by: personIdCanonical(A), nothing: false, admins: [A], legacyNotes: 214, owners: ownersOf({ rows: Array.from({ length: 59 }, (_, k) => row(`agent-${ k }`)) }),
  });
  const { planned, entry } = await s.finish('person-adopt');

  assert.equal(planned.report.setup, false);
  assert.deepEqual(MIGRATE_P2_PERSON.count(planned.report), { notes: 214, conversations: 59 });
  assert.deepEqual(entry.count, { notes: 214, conversations: 59 });
  assert.equal(recordOf(s.api, A).paths.notes, '/var/lib/rancher/dev-workspaces/.strata', 'the notes database where it is');
});

test('N=24: the tiles count only what the person takes over, never another person\'s owned notes, automation or workspace', async() => {
  // A is adopted. The old place holds 18 notes; D's 26 are in D's own home, which only the site-wide counts include.
  // C's script and D's workspace, with its conversation, are owned; the rest has no owner and goes to the adopted. An
  // owner label naming nobody here keeps its label, so it is nobody's to take over either.
  const owners = ownersOf({
    rows:        [row('agent-1'), row('agent-2'), row('r-a', '', 'lte-a'), row('r-d', '', 'lte-d'), row('r-c', personIdCanonical(C), 'lte-c'), row('r-own', personIdCanonical(A), 'lte-a')],
    definitions: [definition('nightly'), definition('weekly', personIdCanonical(A)), definition('c-script', personIdCanonical(C)), definition('gone', 'u-gone1')],
    workspaces:  { 'lte-a': personIdCanonical(A), 'lte-d': personIdCanonical(D) },
  });
  const s = site({
    stores:      [A],
    legacyNotes: 18,
    owners,
    instances:   [workspace('lte-a', personIdCanonical(A)), workspace('lte-d', personIdCanonical(D)), workspace('lte-old'), workspace('lte-live'), companion('lte-a-rancher', 'lte-a')],
    counts:      { counts: { notes: 44, conversationRows: 6, automations: 3, workspaces: 4 } },
  });
  const { planned, entry } = await s.finish('person-adopt');

  assert.equal(adoptOf(planned.report).userId, A);
  assert.deepEqual(entry.count, {
    notes: 18, workspaces: 1, conversations: 4, automations: 2,
  }, 'the old notes; lte-a, and not the unowned lte-old, which every person sees (R2-F1); two drawer rows, lte-a\'s and A\'s own; the unowned and A\'s automation');
  // Adopting A wrote only A's record and home: nothing of C's or D's.
  assert.ok(s.api.writes.every((w) => !w.includes(`dev-u-${ D }`) && !w.includes(`dev-u-${ C }`) && !w.includes('dev-agent-')), JSON.stringify(s.api.writes));
  // And the owners migration keeps C's script and D's row theirs.
  assert.equal(migrateP2OwnersWant(definition('c-script', personIdCanonical(C)), owners), null);
  assert.deepEqual(migrateP2OwnersWant(row('r-d', '', 'lte-d'), owners), { owner: personIdCanonical(D), rule: 'workspace' });

  // Before the chooser's pick only what goes to whoever is adopted is counted.
  const two = site({
    stores: [A, C], legacyNotes: 18, owners, instances: [workspace('lte-a', personIdCanonical(A)), workspace('lte-old'), companion('lte-old-rancher', 'lte-old')],
  });
  const report = await MIGRATE_P2_PERSON.plan(two.deps());

  assert.equal(adoptOf(report).userId, '');
  assert.deepEqual(MIGRATE_P2_PERSON.count(report), {
    notes: 18, conversations: 2, automations: 1,
  }, 'no workspace: lte-a is A\'s, who is not picked yet, and lte-old is nobody\'s');
});

test('N=25: the notes tile counts the old place\'s live notes, as its person lists them, not the deleted rows', () => {
  const db = new DatabaseSync(':memory:');

  strataInit(db);
  const ids = ['one', 'two', 'three', 'four', 'five'].map((t) => strataCreateNote(db, { title: `FAKE note ${ t }` }).id);

  strataDeleteNote(db, ids[1]);
  strataDeleteNote(db, ids[3]);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n), 5, 'the deleted rows are still there, for /system/counts');
  assert.equal(migrateP2PersonLiveNotes(db), 3);
  db.close();
});

test('the presser is preselected only when they can be chosen: an administrator with a home of their own is not offered', async() => {
  const s = site({ by: personIdCanonical(D) });

  seedRecord(s.api, { userId: D });
  const report = await MIGRATE_P2_PERSON.plan(s.deps());

  assert.ok(!report.candidates.some((c) => c.userId === D), 'D has an active record of their own');
  assert.deepEqual(report.candidates.map((c) => [c.userId, c.preselected]), [[A, false], [C, false]]);
  assert.equal(adoptOf(report).userId, '');
});

test('Undo sets the record restored, which is not applied; the next Finish brings the same record back', async() => {
  const s = site({ stores: [A] });

  await s.finish('person-adopt', { by: personIdCanonical(D) });
  const first = recordOf(s.api, A);

  assert.equal(await MIGRATE_P2_PERSON.applied(s.deps()), true);
  const { entry } = await s.undo('person-adopt');

  assert.equal(recordOf(s.api, A).state, 'restored');
  assert.equal(entry.applied, false);
  assert.equal(await MIGRATE_P2_PERSON.applied(s.deps()), false);
  assert.equal((await s.runs.get('person-adopt', { verify: true })).body.verify.ok, false);

  // A restored record this migration wrote is offered again; it is the only store, so it is the one.
  const again = await s.finish('person-adopt', { by: personIdCanonical(D) });

  assert.equal(adoptOf(again.planned.report).userId, A);
  assert.equal(adoptOf(again.planned.report).record, true);
  assert.equal(again.entry.applied, true);
  assert.deepEqual({ ...recordOf(s.api, A), state: 'active' }, { ...first, state: 'active' }, 'the same paths, parts and agent pod');
  assert.equal(recordOf(s.api, A).state, 'active');
  assert.equal((await s.runs.get('person-adopt', { verify: true })).body.verify.ok, true);
});

test('applied(deps) reads the records: none, someone else\'s, or a restored one is not applied', async() => {
  const s = site({ stores: [A] });

  assert.equal(await MIGRATE_P2_PERSON.applied(s.deps()), false, 'no record');
  seedRecord(s.api, { userId: C });
  assert.equal(await MIGRATE_P2_PERSON.applied(s.deps()), false, 'an active record person-adopt did not write');
  seedRecord(s.api, { userId: A, adoptedBy: 'person-adopt', state: 'restored' });
  assert.equal(await MIGRATE_P2_PERSON.applied(s.deps()), false, 'restored');
  seedRecord(s.api, { userId: A, adoptedBy: 'person-adopt', state: 'active' });
  assert.equal(await MIGRATE_P2_PERSON.applied(s.deps()), true);
});

test('once someone is adopted, a plan names them and nobody else can be adopted', async() => {
  const s = site({ stores: [A, C] });

  seedRecord(s.api, { userId: A, adoptedBy: 'person-adopt', state: 'active' });
  const { planned, entry } = await s.finish('person-adopt', { person: C });

  assert.equal(adoptOf(planned.report).userId, A);
  assert.equal(entry.report.results.adopt.state, 'failed', 'C is not offered by this plan');
  assert.equal(recordOf(s.api, C), null);

  // Planned with both offered, then another tab's Finish adopted A before this one applied C.
  const late = site({ stores: [A, C] });
  const planned2 = await late.runs.plan('person-adopt');

  seedRecord(late.api, { userId: A, adoptedBy: 'person-adopt', state: 'active' });
  const result = await MIGRATE_P2_PERSON.apply(adoptOf(planned2.body.report), { ...late.deps(), person: C });

  assert.equal(result.state, 'failed');
  assert.match(result.why, /Someone else is adopted already/);
  assert.equal(recordOf(late.api, C), null);
});

test('an administrator no longer one when it is applied is not adopted', async() => {
  const s = site({ stores: [A] });
  const planned = await s.runs.plan('person-adopt');

  s.sar.asked.length = 0;
  const demoted = { ...s.deps(), review: reviews([C]).review };

  await assert.doesNotReject(async() => {
    const result = await MIGRATE_P2_PERSON.apply(adoptOf(planned.body.report), demoted);

    assert.equal(result.state, 'failed');
    assert.match(result.why, /not an administrator now/);
  });
  assert.equal(recordOf(s.api, A), null);
});

test('the label is the registry\'s, and the module has every call the runner and the sheet use', () => {
  assert.equal(MIGRATE_P2_PERSON.name, 'person-adopt');
  for (const call of ['plan', 'apply', 'restore', 'verify', 'applied', 'count']) {
    assert.equal(typeof MIGRATE_P2_PERSON[call], 'function', call);
  }
  assert.doesNotMatch(MIGRATE_P2_PERSON.label, /migration|phase|ConfigMap|namespace|secret store|hash/i);
});

test('R2-F1: the Workspaces tile counts the rows the Workspaces page lists, A\'s own, and never a preview, a share or an unowned row', async() => {
  const app = (name, kind = '') => ({ metadata: { name, labels: kind ? { 'dev.rancher.io/kind': kind } : {} } });
  const on = (instance, appName) => ({ ...instance, spec: { app: appName } });
  const apps = [app('lte-workspace', 'workspace'), app('dashboard-preview'), app('storybook-share'), app('rancher-share')];
  const mine = personIdCanonical(A);
  const s = site({
    stores:    [A],
    owners:    ownersOf({}),
    apps,
    instances: [
      on(workspace('lte-mu-a-ws1', mine), 'lte-workspace'),
      // Beside it, carrying its own name as its workspace label as both do: a dashboard preview and a Storybook share.
      on(workspace('preview-lte-mu-a-ws1', mine), 'dashboard-preview'),
      on(workspace('storybook-lte-mu-a-ws1', mine), 'storybook-share'),
      // A tree left on disk with no owner and no App: every person sees it, so it is not A's to take over.
      workspace('lte-mu-nobody'),
    ],
  });
  const { planned, entry } = await s.finish('person-adopt');

  assert.equal(adoptOf(planned.report).userId, A);
  assert.equal(entry.count.workspaces, 1, JSON.stringify(entry.count));
  assert.equal(planned.report.adopts.workspaces, 1, 'the done line repeats the same number');
  // An App gone, or the name the workspace App went by, is still a workspace, as on the page.
  const legacy = site({ stores: [A], owners: ownersOf({}), apps, instances: [on(workspace('lte-old-app', mine), 'rancher-workspace'), on(workspace('lte-gone-app', mine), 'removed-app')] });

  assert.equal((await legacy.finish('person-adopt')).entry.count.workspaces, 2);
  // Mutation: drop the App check (migrateP2PersonWorkspaceRow) - 3 here.
});

test('R2-F1: the Workspaces tile\'s rule is the page\'s: the same answer as isWorkspaceRow, and the same App label and old names', () => {
  const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const constants = fs.readFileSync(path.join(PKG, 'config', 'constants.ts'), 'utf8');
  const quoted = (name) => {
    const m = new RegExp(`^export const ${ name } = (.+);$`, 'm').exec(constants);

    assert.ok(m, `config/constants.ts has no ${ name }`);

    return JSON.parse(m[1].replace(/'/g, '"'));
  };

  assert.deepEqual(MIGRATE_P2_PERSON_WORKSPACE_APPS, {
    label: quoted('APP_KIND_LABEL'), value: quoted('APP_KIND_WORKSPACE'), legacy: quoted('LEGACY_WORKSPACE_APPS'),
  });
  // apps.ts appFrom's `workspace`, and isWorkspaceRow over it, against this file's rule, App by App.
  const models = [
    { metadata: { name: 'lte-workspace', labels: { 'dev.rancher.io/kind': 'workspace' } } },
    { metadata: { name: 'dashboard-preview', labels: {} } },
    { metadata: { name: 'rancher-workspace', labels: {} } },
    { metadata: { name: 'other-kind', labels: { 'dev.rancher.io/kind': 'tool' } } },
  ];
  const page = new Map(models.map((m) => [m.metadata.name, {
    id: m.metadata.name, workspace: m.metadata.labels['dev.rancher.io/kind'] === quoted('APP_KIND_WORKSPACE') || quoted('LEGACY_WORKSPACE_APPS').includes(m.metadata.name),
  }]));

  for (const appName of ['lte-workspace', 'dashboard-preview', 'rancher-workspace', 'other-kind', 'gone', '']) {
    assert.equal(migrateP2PersonWorkspaceRow({ spec: { app: appName } }, { items: models }), isWorkspaceRow({ app: appName }, page, quoted('LEGACY_WORKSPACE_APPS')), appName);
  }
  assert.match(fs.readFileSync(path.join(PKG, 'apps.ts'), 'utf8'), /workspace: {3}model\.metadata\?\.labels\?\.\[APP_KIND_LABEL\] === APP_KIND_WORKSPACE \|\| LEGACY_WORKSPACE_APPS\.includes\(model\.metadata\?\.name\),/);
});
