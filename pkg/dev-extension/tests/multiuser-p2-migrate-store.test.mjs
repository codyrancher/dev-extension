// Multi-user phase 2, P2.3's `secret-store` (dev-api/migrate-p2-store.mjs, builder C), through phase 1's runner
// against an apiserver held in memory (multiuser-p2-migrate-rig.mjs). What is held: one item per person with key names
// and value hashes, and no owner or value in the clear; a copy whose hashes equal the old store's, with the owner
// label, made for people who have no record yet; reads moved only on an active record; the old store left byte for
// byte (M5); a store changed since the plan refused (M2); Undo moving the reads back and leaving the copy; a key saved
// in the new place surviving Undo and the next Finish as `kept-newer` (pm round 3 B1); an old store changed after
// its copy raising the health line and planned again as a new item (pm S8); a second apply writing nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { migrateP1Counts, migrateP1Effective } from '../dev-api/migrate-p1.mjs';
import { migrateP2Copied, MIGRATE_P2_COPIED } from '../dev-api/migrate-p2.mjs';
import { MIGRATE_P2_STORE, MIGRATE_P2_STORE_BY, MIGRATE_P2_STORE_DRIFT } from '../dev-api/migrate-p2-store.mjs';
import { personRecordParse } from '../dev-api/person-record.mjs';
import { personIdCanonical } from '../person-id.mjs';
import {
  apiserver, b64, READER, runner, seedRecord, seedStore, sha, short, user,
} from './multiuser-p2-migrate-rig.mjs';

const A = 'u-4xw7c';
const C = 'u-hfxl7';
const OWNER_A = personIdCanonical(A);
const OWNER_C = personIdCanonical(C);
const OLD_A = `/api/v1/namespaces/dev-system/secrets/dev-secrets-${ OWNER_A }`;
const NEW_A = `/api/v1/namespaces/dev-u-${ A }/secrets/secrets`;
const NEW_C = `/api/v1/namespaces/dev-u-${ C }/secrets/secrets`;
const USERS = [user(A, 'mu-a', 'Test A'), user(C, 'mu-c', 'Test C', { principalIds: [`local://${ C }`, 'github_user://4242'] })];
const STORE_A = { GH_TOKEN: 'FAKE-gh-a', JIRA_TOKEN: 'FAKE-jira-a', VPN_USER: 'FAKE-vpn-a' };

/**
 * A with a store and an adopted record; C with a store and no record (a person who has not visited since), unless
 * `alone`. `secretOwner` is handed in as R1's dev-api did, to show R2's plan does not read it.
 */
function site({ secretOwner = '', alone = false } = {}) {
  const api = apiserver();

  seedStore(api, OWNER_A, STORE_A);
  if (!alone) {
    seedStore(api, OWNER_C, { GH_TOKEN: 'FAKE-gh-c' });
  }
  seedRecord(api, {
    userId: A, adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent', moved: [],
  });
  const deps = () => ({
    k8s: api.k8s, hash: sha, users: async() => ({ items: USERS }), namespace: 'dev-system', secretOwner, reader: READER,
  });
  const run = runner([{ ...MIGRATE_P2_STORE, deps }]);

  return { api, deps, ...run };
}

const recordOf = (api, id) => personRecordParse(api.get(`/api/v1/namespaces/dev-u-${ id }/configmaps/person`));
const itemOf = (report, owner) => report.items.find((i) => i.person === short(owner));
const decoded = (secret) => Object.fromEntries(Object.entries(secret?.data || {}).map(([k, v]) => [k, Buffer.from(v, 'base64').toString()]));
/** M8's stores, by owner: the old store, or the new one for a person whose record names `secrets`. */
function counted(api, ids) {
  const old = ids.map((id) => ({ owner: personIdCanonical(id), data: api.get(`/api/v1/namespaces/dev-system/secrets/dev-secrets-${ personIdCanonical(id) }`)?.data || {} }));
  const moved = ids.filter((id) => recordOf(api, id)?.moved.includes('secrets')).map((id) => ({ owner: personIdCanonical(id), data: api.get(`/api/v1/namespaces/dev-u-${ id }/secrets/secrets`)?.data || {} }));

  return migrateP1Counts({ stores: migrateP1Effective(old, moved).map((s) => ({ name: s.owner, data: s.data })) }, sha).counts.secretStores;
}

test('the plan has one item per person, by store uid, with key names and value hashes, and writes nothing', async() => {
  const s = site();
  const report = await MIGRATE_P2_STORE.plan({ ...s.deps(), reports: [] });

  assert.deepEqual(s.api.writes, []);
  assert.equal(report.items.length, 2);
  const a = itemOf(report, OWNER_A);

  assert.equal(a.id, `secrets:${ short(OWNER_A) }`);
  assert.deepEqual(a.sources, [s.api.get(OLD_A).metadata.uid]);
  assert.deepEqual(Object.keys(a.keys), ['GH_TOKEN', 'JIRA_TOKEN', 'VPN_USER']);
  assert.equal(a.keys.GH_TOKEN.from, short(b64('FAKE-gh-a')), 'hashed as the Secret holds it, as /system/counts hashes it');
  assert.deepEqual(Object.keys(a.keys.GH_TOKEN), ['from'], 'what was last copied is on the copy, not in the plan (N=26)');
  assert.doesNotMatch(JSON.stringify(report), /local---|FAKE-|dev-secrets-/, 'no owner, value or store name in the clear');
  assert.deepEqual(report.counts, { stores: 2, keys: 4 });
});

test('a store kept under an older name of the same person is merged after the canonical one, key by key', async() => {
  const s = site();

  seedStore(s.api, 'github-user---4242', { GH_TOKEN: 'FAKE-older', CONFLUENCE_TOKEN: 'FAKE-conf-c' }, { 'dev.rancher.io/owner': 'github-user---4242' });
  const report = await MIGRATE_P2_STORE.plan({ ...s.deps(), reports: [] });
  const c = itemOf(report, OWNER_C);

  assert.equal(c.sources.length, 2);
  assert.equal(c.keys.GH_TOKEN.from, short(b64('FAKE-gh-c')), 'the canonical store wins');
  assert.equal(c.keys.CONFLUENCE_TOKEN.from, short(b64('FAKE-conf-c')));
});

test('a store whose owner names nobody is left where it is, and the plan says so', async() => {
  const s = site();

  seedStore(s.api, 'github---9999', { GH_TOKEN: 'FAKE-x' }, { 'dev.rancher.io/owner': 'github---9999' });
  const report = await MIGRATE_P2_STORE.plan({ ...s.deps(), reports: [] });

  assert.equal(report.items.length, 2);
  assert.match(report.notes.join(' '), /1 store names nobody/);
});

test('apply copies each store with equal hashes and its owner label, moves the reads of a recorded person, keeps the old store byte for byte', async() => {
  const s = site();
  const oldA = s.api.get(OLD_A);
  const before = counted(s.api, [A, C]);
  const { entry } = await s.finish('secret-store');
  const a = s.api.get(NEW_A);

  assert.deepEqual(a.data, oldA.data, 'the same bytes');
  assert.equal(a.type, 'Opaque');
  assert.equal(a.metadata.labels['dev.rancher.io/kind'], 'secrets');
  assert.equal(a.metadata.labels['dev.rancher.io/owner'], OWNER_A);
  assert.equal(a.metadata.annotations['dev.rancher.io/written-by'], MIGRATE_P2_STORE_BY);
  assert.deepEqual(recordOf(s.api, A).moved, ['secrets']);
  assert.deepEqual(s.api.get(OLD_A), oldA, 'the old store is untouched');
  assert.ok(!s.api.writes.some((w) => w.includes('/namespaces/dev-system/')), 'nothing in dev-system is written');

  // C has no record yet: the copy is made, with their private namespace, so their first visit reads it.
  assert.deepEqual(decoded(s.api.get(NEW_C)), { GH_TOKEN: 'FAKE-gh-c' });
  assert.equal(s.api.get(`/api/v1/namespaces/dev-u-${ C }`).metadata.labels['dev.rancher.io/user'], C);
  assert.equal(recordOf(s.api, C), null, 'no record is made here');

  assert.equal(entry.applied, true);
  const result = entry.report.results[`secrets:${ short(OWNER_A) }`];

  assert.equal(result.state, 'applied');
  assert.equal(result.moved, true);
  assert.deepEqual(result.wrote, Object.fromEntries(Object.entries(STORE_A).map(([k, v]) => [k, short(b64(v))])));
  assert.deepEqual(migrateP2Copied(a.metadata), result.wrote, 'the copy keeps what each key\'s copy read');
  assert.deepEqual(entry.kept.map((k) => k.what).sort(), [`Secret uid ${ oldA.metadata.uid }`, `Secret uid ${ s.api.get(`/api/v1/namespaces/dev-system/secrets/dev-secrets-${ OWNER_C }`).metadata.uid }`].sort());
  assert.deepEqual(counted(s.api, [A, C]), before, 'M8: the counts compare equal');
  assert.equal((await s.runs.get('secret-store', { verify: true })).body.verify.ok, true);

  const writes = s.api.writes.length;
  const again = await s.finish('secret-store');

  assert.equal(s.api.writes.length, writes, 'a second plan and apply write nothing');
  assert.equal(again.planned.unchanged, true, 'the second plan is the first');
});

test('apply refuses a store changed since the plan, and writes nothing for it', async() => {
  const s = site();
  const planned = await s.runs.plan('secret-store');

  seedStore(s.api, OWNER_A, { ...STORE_A, GH_TOKEN: 'FAKE-gh-a-2' });
  await s.runs.apply('secret-store', { hash: planned.body.hash });
  await s.runs.idle();
  const entry = (await s.runs.get('secret-store')).body;

  assert.equal(entry.report.results[`secrets:${ short(OWNER_A) }`].state, 'failed');
  assert.match(entry.report.results[`secrets:${ short(OWNER_A) }`].why, /changed since the plan/);
  assert.equal(s.api.get(NEW_A), undefined);
  assert.deepEqual(recordOf(s.api, A).moved, []);
  assert.equal(entry.applied, false);

  // Planning again makes the change part of a new item, which applies.
  const next = await s.finish('secret-store');

  assert.equal(decoded(s.api.get(NEW_A)).GH_TOKEN, 'FAKE-gh-a-2');
  assert.equal(next.entry.applied, true);
});

test('restore moves the reads back and leaves the copy; verify then still finds it', async() => {
  const s = site();

  await s.finish('secret-store');
  const { entry } = await s.undo('secret-store');

  assert.deepEqual(recordOf(s.api, A).moved, []);
  assert.deepEqual(decoded(s.api.get(NEW_A)), STORE_A, 'the copy stays');
  assert.equal(entry.applied, false);
  assert.equal(entry.state, 'restored');
  assert.equal(migrateP2Copied(s.api.get(NEW_A).metadata).GH_TOKEN, short(b64('FAKE-gh-a')), 'the record of the copy stays on it');
});

test('a key saved in the new place survives Undo and the next Finish, reported kept-newer; the other keys still compare equal', async() => {
  const s = site();

  await s.finish('secret-store');
  // As the person, through dev-api's writer: a new GitHub token in the new store.
  const held = s.api.get(NEW_A);

  await s.api.k8s(NEW_A, { method: 'PUT', body: JSON.stringify({ ...held, data: { ...held.data, GH_TOKEN: b64('FAKE-gh-a-saved') } }) });
  await s.undo('secret-store');
  const again = await s.finish('secret-store');
  const result = again.entry.report.results[`secrets:${ short(OWNER_A) }`];

  assert.equal(decoded(s.api.get(NEW_A)).GH_TOKEN, 'FAKE-gh-a-saved', 'the save is kept');
  assert.deepEqual(result.keptNewer, { GH_TOKEN: { target: short(b64('FAKE-gh-a-saved')), source: short(b64('FAKE-gh-a')) } });
  assert.equal(result.state, 'applied', 'the reads move again');
  assert.deepEqual(recordOf(s.api, A).moved, ['secrets']);
  const after = counted(s.api, [A, C]);

  assert.equal(after[OWNER_A].GH_TOKEN, result.keptNewer.GH_TOKEN.target, 'M8 takes the kept-newer hash as the expected one');
  assert.deepEqual({ ...after[OWNER_A], GH_TOKEN: '' }, { ...Object.fromEntries(Object.entries(STORE_A).map(([k, v]) => [k, short(b64(v))])), GH_TOKEN: '' });
});

test('an old store changed after its copy raises the health line, and the next plan copies the change over what it wrote', async() => {
  const s = site();

  await s.finish('secret-store');
  const newest = async() => (await s.runs.get('secret-store')).body.report;

  assert.deepEqual(await MIGRATE_P2_STORE.drift(await newest(), s.deps()), []);
  // A tab from before R1 writes the old store through the aggregator's writer.
  seedStore(s.api, OWNER_A, { ...STORE_A, JIRA_TOKEN: 'FAKE-jira-a-2' });
  assert.deepEqual(await MIGRATE_P2_STORE.drift(await newest(), s.deps()), [MIGRATE_P2_STORE_DRIFT]);

  assert.equal(migrateP2Copied(s.api.get(NEW_A).metadata).JIRA_TOKEN, short(b64('FAKE-jira-a')), 'the copy says what it last copied');
  await s.finish('secret-store');
  assert.equal(decoded(s.api.get(NEW_A)).JIRA_TOKEN, 'FAKE-jira-a-2', 'the new store still held what was written, so the change is copied');
  assert.deepEqual(await MIGRATE_P2_STORE.drift(await newest(), s.deps()), []);
});

test('M13: Finish again after an Undo keeps each key\'s newest save: the old store\'s change after the Undo wins, a save only in the new store is kept', async() => {
  const s = site();

  await s.finish('secret-store');
  // As the person, after Finish: new values for keys 1 and 2 in the new store.
  const held = s.api.get(NEW_A);

  await s.api.k8s(NEW_A, { method: 'PUT', body: JSON.stringify({ ...held, data: { ...held.data, GH_TOKEN: b64('FAKE-gh-a-new'), JIRA_TOKEN: b64('FAKE-jira-a-new') } }) });
  await s.undo('secret-store');
  // After the Undo the old store is the person's place again: keys 2 and 3 change there.
  seedStore(s.api, OWNER_A, { ...STORE_A, JIRA_TOKEN: 'FAKE-jira-a-old-2', VPN_USER: 'FAKE-vpn-a-old-2' });
  const left = s.api.get(OLD_A);
  const again = await s.finish('secret-store');
  const result = again.entry.report.results[`secrets:${ short(OWNER_A) }`];

  assert.deepEqual(decoded(s.api.get(NEW_A)), { GH_TOKEN: 'FAKE-gh-a-new', JIRA_TOKEN: 'FAKE-jira-a-old-2', VPN_USER: 'FAKE-vpn-a-old-2' });
  assert.deepEqual(result.keptNewer, { GH_TOKEN: { target: short(b64('FAKE-gh-a-new')), source: short(b64('FAKE-gh-a')) } }, 'key 1, changed only in the new store, is kept');
  assert.deepEqual(result.replaced, { JIRA_TOKEN: { target: short(b64('FAKE-jira-a-new')), source: short(b64('FAKE-jira-a-old-2')) } }, 'key 2, changed in both, has the old store\'s');
  assert.equal(result.wrote.VPN_USER, short(b64('FAKE-vpn-a-old-2')), 'key 3, changed only in the old store, is copied');
  assert.equal(result.state, 'applied');
  assert.deepEqual(s.api.get(OLD_A), left, 'the old store is byte for byte what the person left in it');
  assert.deepEqual(recordOf(s.api, A).moved, ['secrets']);

  // A third Finish after another Undo, with nothing changed since: the copied keys stay, and the kept one is kept.
  await s.undo('secret-store');
  const third = (await s.finish('secret-store')).entry.report.results[`secrets:${ short(OWNER_A) }`];

  assert.deepEqual(decoded(s.api.get(NEW_A)), { GH_TOKEN: 'FAKE-gh-a-new', JIRA_TOKEN: 'FAKE-jira-a-old-2', VPN_USER: 'FAKE-vpn-a-old-2' });
  assert.deepEqual(Object.keys(third.keptNewer || {}), ['GH_TOKEN']);
  assert.equal(third.replaced, undefined);
});

test('M13: a key both stores came to hold alike is taken as copied, so a later save in the new store alone is kept', async() => {
  const s = site();
  const save = async(value) => {
    const held = s.api.get(NEW_A);

    await s.api.k8s(NEW_A, { method: 'PUT', body: JSON.stringify({ ...held, data: { ...held.data, GH_TOKEN: b64(value) } }) });
  };

  await s.finish('secret-store');
  await save('FAKE-gh-a-same');
  await s.undo('secret-store');
  seedStore(s.api, OWNER_A, { ...STORE_A, GH_TOKEN: 'FAKE-gh-a-same' });
  const second = (await s.finish('secret-store')).entry.report.results[`secrets:${ short(OWNER_A) }`];

  assert.equal(second.wrote.GH_TOKEN, short(b64('FAKE-gh-a-same')), 'the value both hold is the one copied');
  await save('FAKE-gh-a-later');
  await s.undo('secret-store');
  const third = (await s.finish('secret-store')).entry.report.results[`secrets:${ short(OWNER_A) }`];

  assert.equal(decoded(s.api.get(NEW_A)).GH_TOKEN, 'FAKE-gh-a-later', 'the later save, made only in the new store, is kept');
  assert.deepEqual(Object.keys(third.keptNewer || {}), ['GH_TOKEN']);
});

test('N=26: a key kept-newer through more Finishes than the runner keeps reports still loses to a later save in the old store', async() => {
  const s = site();
  const held = s.api.get.bind(s.api);

  await s.finish('secret-store');
  const first = held(NEW_A);

  await s.api.k8s(NEW_A, { method: 'PUT', body: JSON.stringify({ ...first, data: { ...first.data, GH_TOKEN: b64('FAKE-gh-a-new') } }) });
  // Five Undo and Finish rounds, each a new plan (another key changes in the old store), each keeping GH_TOKEN.
  for (let round = 1; round <= 5; round++) {
    await s.undo('secret-store');
    seedStore(s.api, OWNER_A, { ...STORE_A, VPN_USER: `FAKE-vpn-a-${ round }` });
    const result = (await s.finish('secret-store')).entry.report.results[`secrets:${ short(OWNER_A) }`];

    assert.deepEqual(Object.keys(result.keptNewer || {}), ['GH_TOKEN'], `round ${ round }`);
    assert.equal(migrateP2Copied(held(NEW_A).metadata).GH_TOKEN, short(b64('FAKE-gh-a')), 'the record keeps the last copy\'s hash while the key is kept-newer');
  }
  // Then GH_TOKEN is saved in the old store after an Undo: the person's newest save, so it wins.
  await s.undo('secret-store');
  seedStore(s.api, OWNER_A, { ...STORE_A, VPN_USER: 'FAKE-vpn-a-5', GH_TOKEN: 'FAKE-gh-a-old-later' });
  const last = (await s.finish('secret-store')).entry.report.results[`secrets:${ short(OWNER_A) }`];

  assert.deepEqual(last.replaced, { GH_TOKEN: { target: short(b64('FAKE-gh-a-new')), source: short(b64('FAKE-gh-a-old-later')) } });
  assert.equal(decoded(held(NEW_A)).GH_TOKEN, 'FAKE-gh-a-old-later');
  assert.equal(migrateP2Copied(held(NEW_A).metadata).GH_TOKEN, short(b64('FAKE-gh-a-old-later')));
});

test('N=26: a key both stores hold alike has its record written alone, without calling the store the migration\'s write', async() => {
  const s = site();

  await s.finish('secret-store');
  const held = s.api.get(NEW_A);

  // The person saves one value in the new store, Undoes, and saves the same value in the old one.
  await s.api.k8s(NEW_A, { method: 'PUT', body: JSON.stringify({ ...held, metadata: { ...held.metadata, annotations: { ...held.metadata.annotations, 'dev.rancher.io/written-by': OWNER_A } }, data: { ...held.data, GH_TOKEN: b64('FAKE-gh-a-same') } }) });
  await s.undo('secret-store');
  seedStore(s.api, OWNER_A, { ...STORE_A, GH_TOKEN: 'FAKE-gh-a-same' });
  const result = (await s.finish('secret-store')).entry.report.results[`secrets:${ short(OWNER_A) }`];
  const after = s.api.get(NEW_A);

  assert.equal(result.keptNewer, undefined);
  assert.equal(migrateP2Copied(after.metadata).GH_TOKEN, short(b64('FAKE-gh-a-same')));
  assert.equal(after.metadata.annotations['dev.rancher.io/written-by'], OWNER_A, 'the values are still the person\'s write');
});

test('N=26: a new store that does not keep the record is a failed apply, not an applied one', async() => {
  const s = site();
  const k8s = s.api.k8s;

  // An apiserver that drops the record from the new store's write.
  s.api.k8s = (path, init = {}) => {
    if (init.method && path.startsWith(`/api/v1/namespaces/dev-u-${ A }/secrets`)) {
      const body = JSON.parse(init.body);

      delete body.metadata.annotations[MIGRATE_P2_COPIED];

      return k8s(path, { ...init, body: JSON.stringify(body) });
    }

    return k8s(path, init);
  };
  const { entry } = await s.finish('secret-store');

  assert.equal(entry.report.results[`secrets:${ short(OWNER_A) }`].state, 'failed');
});

test('a target holding a value this migration never wrote is kept-newer, not overwritten', async() => {
  const s = site();

  s.api.seed(`/api/v1/namespaces/dev-u-${ A }/secrets/secrets`, { apiVersion: 'v1', kind: 'Secret', metadata: { namespace: `dev-u-${ A }`, name: 'secrets', labels: {} }, data: { GH_TOKEN: b64('FAKE-own') } });
  const { entry } = await s.finish('secret-store');
  const result = entry.report.results[`secrets:${ short(OWNER_A) }`];

  assert.equal(decoded(s.api.get(NEW_A)).GH_TOKEN, 'FAKE-own');
  assert.equal(decoded(s.api.get(NEW_A)).JIRA_TOKEN, 'FAKE-jira-a', 'the keys it does not hold are filled');
  assert.deepEqual(Object.keys(result.keptNewer), ['GH_TOKEN']);
});

test('verify says when a planned key is gone; count is the only store\'s keys, for the sheet\'s connections tile', async() => {
  const s = site();
  const { planned } = await s.finish('secret-store');
  const held = s.api.get(NEW_A);

  delete held.data.VPN_USER;
  await s.api.k8s(NEW_A, { method: 'PUT', body: JSON.stringify(held) });
  const verify = (await s.runs.get('secret-store', { verify: true })).body.verify;

  assert.equal(verify.ok, false);
  assert.equal(verify.items.find((i) => i.id === `secrets:${ short(OWNER_A) }`).why, '1 key not there');
  assert.deepEqual(MIGRATE_P2_STORE.count(planned.report), { connections: 0 }, 'two stores: nobody is standing');

  // The only store is the adopted person's (0.3 item 2), so its keys are what becomes theirs.
  const alone = await MIGRATE_P2_STORE.plan({ ...site({ alone: true }).deps(), reports: [] });

  assert.deepEqual(MIGRATE_P2_STORE.count(alone), { connections: 3 });
  assert.equal(alone.items[0].standing, true);
  // R2 (P2.15): DEV_SECRET_OWNER is gone, so naming a store's owner in it, as R1's dev-api did, makes nobody standing.
  const named = await MIGRATE_P2_STORE.plan({ ...site({ secretOwner: OWNER_A }).deps(), reports: [] });

  assert.deepEqual(MIGRATE_P2_STORE.count(named), { connections: 0 });
  assert.ok(named.items.every((item) => !item.standing));
  assert.doesNotMatch(MIGRATE_P2_STORE.label, /migration|phase|ConfigMap|namespace|secret store|hash/i);
});

test('a restored record is left as it is: only an active record has its reads moved', async() => {
  const s = site();

  seedRecord(s.api, { userId: C, adoptedBy: 'person-adopt', state: 'restored' });
  const { entry } = await s.finish('secret-store');

  assert.deepEqual(recordOf(s.api, C).moved, []);
  assert.equal(recordOf(s.api, C).state, 'restored');
  assert.equal(entry.report.results[`secrets:${ short(OWNER_C) }`].moved, false);
  assert.deepEqual(decoded(s.api.get(NEW_C)), { GH_TOKEN: 'FAKE-gh-c' }, 'the copy is still made');
});
