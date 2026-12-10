// Multi-user phase 2, P2.3's `automation-defs` (dev-api/migrate-p2-automations.mjs, builder D), run through phase 1's
// runner (migrate-p1.mjs) against an apiserver held in memory. What is held: the plan reads and writes nothing; each
// copy carries its owner's label; a person's reads move only once their copies are in place; a second apply writes
// nothing; a definition changed since the plan is refused; the old ConfigMaps are left byte for byte; Undo takes the
// reads back and leaves the copies, so a save made in the new place survives the next Finish (`kept-newer`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { automationWriteBody } from '../dev-api/automation-writes.mjs';
import { migrateP1For } from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P2_REGISTRY } from '../dev-api/migrate-p2.mjs';
import { MIGRATE_P2_AUTOMATIONS, MIGRATE_P2_AUTOMATIONS_WROTE, migrateP2AutomationsMoved } from '../dev-api/migrate-p2-automations.mjs';
import { personRecordBody, personRecordNewPlaces, personRecordLegacyPlaces, personRecordParse } from '../dev-api/person-record.mjs';
import { personIdCanonical } from '../person-id.mjs';

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const A = 'u-aaaaa';
const B = 'u-bbbbb';
const USERS = '/var/lib/rancher/dev-extension/users';

/** An apiserver in memory: namespaces and ConfigMaps, label selectors of `k=v`, PUT by resourceVersion. */
function apiserver() {
  const namespaces = new Map();
  const maps = new Map();
  const writes = [];
  let version = 1;
  let uid = 1;
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const select = (items, query) => {
    const [k, v] = decodeURIComponent(/labelSelector=([^&]+)/.exec(query || '')?.[1] || '').split('=');

    return k ? items.filter((i) => i.metadata?.labels?.[k] === v) : items;
  };
  const clone = (o) => JSON.parse(JSON.stringify(o));

  async function k8s(path, init = {}) {
    const method = init.method || 'GET';
    const [route, query] = path.split('?');
    let m;

    if (method !== 'GET') {
      writes.push(`${ method } ${ route }`);
    }
    if (route === '/api/v1/namespaces' && method === 'GET') {
      return { items: select([...namespaces.values()].map(clone), query) };
    }
    if ((m = /^\/api\/v1\/namespaces\/([^/]+)$/.exec(route))) {
      if (!namespaces.has(m[1])) {
        throw fail(404, 'no namespace');
      }

      return clone(namespaces.get(m[1]));
    }
    if (route === '/api/v1/configmaps') {
      return { items: select([...maps.values()].map(clone), query) };
    }
    if ((m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps$/.exec(route))) {
      if (method === 'POST') {
        const body = JSON.parse(init.body);
        const key = `${ m[1] }/${ body.metadata.name }`;

        if (!namespaces.has(m[1])) {
          throw fail(404, 'no namespace');
        }
        if (maps.has(key)) {
          throw fail(409, 'exists');
        }
        maps.set(key, { ...body, metadata: { ...body.metadata, namespace: m[1], uid: `uid-${ uid++ }`, resourceVersion: String(version++) } });

        return clone(maps.get(key));
      }

      return { items: select([...maps.values()].filter((c) => c.metadata.namespace === m[1]).map(clone), query) };
    }
    if ((m = /^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/]+)$/.exec(route))) {
      const key = `${ m[1] }/${ m[2] }`;

      if (method === 'GET') {
        if (!maps.has(key)) {
          throw fail(404, 'no configmap');
        }

        return clone(maps.get(key));
      }
      if (method === 'PUT') {
        const body = JSON.parse(init.body);

        if (!maps.has(key)) {
          throw fail(404, 'no configmap');
        }
        if (body.metadata.resourceVersion !== maps.get(key).metadata.resourceVersion) {
          throw fail(409, 'conflict');
        }
        maps.set(key, { ...body, metadata: { ...body.metadata, uid: maps.get(key).metadata.uid, resourceVersion: String(version++) } });

        return clone(maps.get(key));
      }
    }
    throw fail(400, `the fake has no ${ method } ${ path }`);
  }

  return {
    k8s,
    writes,
    maps,
    namespace(name, labels = {}, annotations = {}) {
      namespaces.set(name, { metadata: { name, labels, annotations } });
    },
    put(namespace, name, data, labels = {}, annotations = {}) {
      maps.set(`${ namespace }/${ name }`, {
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace, name, labels, annotations, uid: `uid-${ uid++ }`, resourceVersion: String(version++) }, data,
      });
    },
    get: (namespace, name) => (maps.has(`${ namespace }/${ name }`) ? clone(maps.get(`${ namespace }/${ name }`)) : null),
  };
}

/** A person's record and private namespace, as person-record.mjs makes them. */
function person(api, userId, { adopted = false, inProject = false, moved } = {}) {
  const places = adopted
    ? personRecordLegacyPlaces({ '/var/lib/rancher/dev-workspaces': '/dev-workspaces', '/var/lib/rancher/dev-extension/agent': '/agent-workspace' })
    : personRecordNewPlaces({ userId, usersRoot: USERS });
  const record = {
    v:           1,
    userId,
    owner:       personIdCanonical(userId),
    displayName: userId,
    projectId:   '',
    ...places,
    agentPod:    adopted ? 'dev-agents/agent' : '',
    moved:       moved || (adopted ? [] : ['secrets', 'prefs', 'docs', 'automations']),
    state:       'active',
    adoptedBy:   adopted ? 'person-adopt' : '',
    finishedBy:  '',
  };
  const body = personRecordBody(record);

  api.namespace(`dev-u-${ userId }`, { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': userId }, inProject ? { 'field.cattle.io/projectId': 'local:p-x' } : {});
  api.put(body.metadata.namespace, body.metadata.name, body.data, body.metadata.labels);
}

const recordOf = (api, userId) => JSON.parse(api.get(`dev-u-${ userId }`, 'person').data['person.json']);

/** Two of A's automations (as phase 1 wrote them: no owner label yet) and the CLI defaults beside them. */
function site() {
  const api = apiserver();

  api.namespace('dev-system');
  api.put('dev-system', 'dev-agent-review-prs', { 'agent.json': JSON.stringify({ name: 'review-prs', action: 'agent', prompt: 'FAKE review' }) },
    { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': 'review-prs' }, { 'dev.rancher.io/written-by': A });
  api.put('dev-system', 'dev-agent-whoami', { 'agent.json': JSON.stringify({ name: 'whoami', action: 'script', script: 'exec kubectl auth whoami' }) },
    { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': 'whoami' });
  api.put('dev-system', 'dev-agent-defaults', { 'defaults.json': '{"claude":{"model":"sonnet"}}' }, { 'dev.rancher.io/kind': 'review' });

  return api;
}

/** What `owners` does before this migration applies: every unowned definition becomes the adopted person's. */
function ownersApplied(api, userId) {
  for (const c of api.maps.values()) {
    if (c.metadata.namespace === 'dev-system' && c.metadata.labels?.['dev.rancher.io/kind'] === 'agent' && !c.metadata.labels['dev.rancher.io/owner']) {
      c.metadata.labels['dev.rancher.io/owner'] = personIdCanonical(userId);
      c.metadata.annotations = { ...c.metadata.annotations, 'dev.rancher.io/written-by': 'migration:owners' };
    }
  }
}

function runner(api) {
  const kept = {};
  const runs = migrateP1For({
    migrations: [{ ...MIGRATE_P2_AUTOMATIONS, deps: () => ({ k8s: api.k8s, hash: sha, users: async() => ({ items: [] }), namespace: 'dev-system' }) }],
    extra:      MIGRATE_P2_REGISTRY,
    read:       async() => ({ ...kept }),
    write:      async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
  });
  const finish = async() => {
    const planned = await runs.plan('automation-defs');

    assert.equal(planned.status, 200);
    await runs.apply('automation-defs', { hash: planned.body.hash });
    await runs.idle();

    return (await runs.get('automation-defs')).body;
  };

  return { runs, finish };
}

const resultsOf = (entry) => entry.report.results;

test('the plan lists each definition by uid, not the CLI defaults, names owners by hash only, and writes nothing', async() => {
  const api = site();

  api.put('dev-system', 'dev-agent-labeled', { 'agent.json': '{"name":"labeled"}' },
    { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': 'labeled', 'dev.rancher.io/owner': personIdCanonical(B) });
  const report = await MIGRATE_P2_AUTOMATIONS.plan({ k8s: api.k8s, hash: sha, users: async() => ({ items: [] }) });

  assert.deepEqual(api.writes, []);
  assert.deepEqual(report.items.filter((i) => i.kind === 'automations').map((i) => i.source),
    ['dev-system/dev-agent-labeled', 'dev-system/dev-agent-review-prs', 'dev-system/dev-agent-whoami']);
  assert.ok(report.items.every((i) => !i.id.startsWith('automation:') || /^automation:uid-\d+$/.test(i.id)), 'by uid');
  assert.match(report.notes[0], /dev-agent-defaults holds the CLI defaults/);
  assert.deepEqual(report.items.filter((i) => i.kind === 'moved').map((i) => i.id), ['moved:adopted', `moved:${ sha(personIdCanonical(B)).slice(0, 16) }`]);
  assert.doesNotMatch(JSON.stringify(report), /local---u-/, 'no owner name in the clear');
  assert.deepEqual(MIGRATE_P2_AUTOMATIONS.count(report), { automations: 3 });
});

test('Finish copies each definition to its owner with the owner label, then moves the reads; a second apply writes nothing', async() => {
  const api = site();
  const { runs } = runner(api);
  const planned = await runs.plan('automation-defs');

  // person-adopt and owners apply in between, as Finish runs them in registry order.
  person(api, A, { adopted: true });
  ownersApplied(api, A);
  const old = () => JSON.stringify(['dev-agent-review-prs', 'dev-agent-whoami', 'dev-agent-defaults'].map((name) => api.get('dev-system', name)));
  const oldAfterOwners = old();

  await runs.apply('automation-defs', { hash: planned.body.hash });
  await runs.idle();
  const entry = (await runs.get('automation-defs')).body;
  const copy = api.get(`dev-u-${ A }`, 'automation-whoami');

  assert.deepEqual(Object.values(resultsOf(entry)).map((r) => r.state), ['applied', 'applied', 'applied']);
  assert.equal(entry.applied, true);
  assert.equal(entry.state, 'applied');
  assert.equal(copy.metadata.labels['dev.rancher.io/owner'], personIdCanonical(A), 'the copy carries its owner');
  assert.equal(copy.metadata.labels['dev.rancher.io/kind'], 'agent');
  assert.equal(copy.metadata.annotations['dev.rancher.io/written-by'], 'migration:automation-defs');
  assert.equal(copy.data['agent.json'], api.get('dev-system', 'dev-agent-whoami').data['agent.json']);
  assert.ok(copy.metadata.annotations[MIGRATE_P2_AUTOMATIONS_WROTE]);
  assert.deepEqual(recordOf(api, A).moved, ['automations']);
  assert.deepEqual(entry.kept.map((k) => k.what).sort(), ['dev-system/dev-agent-review-prs', 'dev-system/dev-agent-whoami']);
  assert.deepEqual(entry.count, { automations: 2 });
  assert.equal(old(), oldAfterOwners, 'the old ConfigMaps are left as they were, resourceVersion included');
  // M12.
  assert.equal((await runs.get('automation-defs', { verify: true })).body.verify.ok, true);

  // The second apply, of the same plan and of a new one (the owner labels are in it now): nothing written.
  const writes = api.writes.length;

  assert.equal((await runs.apply('automation-defs', { hash: planned.body.hash })).body.started, 0);
  const again = await runs.plan('automation-defs');

  await runs.apply('automation-defs', { hash: again.body.hash });
  await runs.idle();
  assert.deepEqual(Object.values(resultsOf((await runs.get('automation-defs')).body)).map((r) => r.state), ['already', 'already', 'already', 'already']);
  assert.equal(api.writes.length, writes, 'a second apply writes nothing');
});

test('a definition changed since the plan is refused, and nothing is written for it', async() => {
  const api = site();
  const { runs } = runner(api);
  const planned = await runs.plan('automation-defs');

  person(api, A, { adopted: true });
  ownersApplied(api, A);
  api.maps.get('dev-system/dev-agent-whoami').data['agent.json'] = JSON.stringify({ name: 'whoami', script: 'FAKE changed' });
  await runs.apply('automation-defs', { hash: planned.body.hash });
  await runs.idle();
  const results = resultsOf((await runs.get('automation-defs')).body);
  const whoami = Object.values(results).find((r) => /whoami/.test(r.why || ''));

  assert.equal(whoami.state, 'failed');
  assert.match(whoami.why, /changed or went since the plan: plan again/);
  assert.equal(api.get(`dev-u-${ A }`, 'automation-whoami'), null);
  assert.equal(results['moved:adopted'].state, 'failed', 'the reads do not move while one copy is missing');
  assert.deepEqual(recordOf(api, A).moved, []);
});

test('with no owner yet, or no record, or a record planted in a project, nothing is copied', async() => {
  for (const setup of [
    (api) => person(api, A, { adopted: true }), // owners has not run: no label
    (api) => ownersApplied(api, A), // labeled, but person-adopt has made no record
    (api) => {
      person(api, A, { adopted: true, inProject: true });
      ownersApplied(api, A);
    },
  ]) {
    const api = site();
    const { runs } = runner(api);
    const planned = await runs.plan('automation-defs');

    setup(api);
    await runs.apply('automation-defs', { hash: planned.body.hash });
    await runs.idle();
    const entry = (await runs.get('automation-defs')).body;
    const copies = Object.entries(resultsOf(entry)).filter(([id]) => id.startsWith('automation:')).map(([, r]) => r);

    assert.ok(copies.every((r) => r.state === 'failed' && /no owner yet|no record yet/.test(r.why)), JSON.stringify(copies));
    assert.equal(entry.applied, false);
    assert.equal(api.get(`dev-u-${ A }`, 'automation-whoami'), null);
  }
});

test('moved is changed only in a record person-record.mjs would trust, by its resourceVersion', async() => {
  const api = apiserver();

  person(api, A, { adopted: true, inProject: true });
  assert.deepEqual(await migrateP2AutomationsMoved(api.k8s, A, true), { changed: false, active: false }, 'a record in a project names nobody');
  assert.deepEqual(api.writes, []);
  person(api, B, { moved: ['secrets'] });
  assert.deepEqual(await migrateP2AutomationsMoved(api.k8s, B, true), { changed: true, active: true });
  assert.deepEqual(recordOf(api, B).moved, ['secrets', 'automations'], 'in PERSON_RECORD_KINDS order');
  assert.deepEqual(await migrateP2AutomationsMoved(api.k8s, B, true), { changed: false, active: true });
  assert.ok(personRecordParse(api.get(`dev-u-${ B }`, 'person')), 'still a record');
});

test('Undo moves the reads back and keeps the copies; a save made there survives the next Finish as kept-newer', async() => {
  const api = site();
  const { runs } = runner(api);
  const planned = await runs.plan('automation-defs');

  person(api, A, { adopted: true });
  ownersApplied(api, A);
  await runs.apply('automation-defs', { hash: planned.body.hash });
  await runs.idle();
  const moved = (await runs.get('automation-defs')).body.report.report.items.find((i) => i.kind === 'moved');

  // As the person, a save in the new place (A's P2.9 writes keep the metadata and replace agent.json).
  api.maps.get(`dev-u-${ A }/automation-whoami`).data['agent.json'] = JSON.stringify({ name: 'whoami', script: 'FAKE saved by A after Finish' });
  assert.equal((await runs.restore('automation-defs', { ids: [moved.id, ...planned.body.report.items.filter((i) => i.kind === 'automations').map((i) => i.id)] })).status, 202);
  await runs.idle();
  assert.deepEqual(recordOf(api, A).moved, [], 'reads are back in the old place');
  assert.ok(api.get(`dev-u-${ A }`, 'automation-whoami'), 'the copy stays');
  assert.equal((await runs.get('automation-defs')).body.applied, false, 'a restore takes it back');

  // Finish again.
  const second = await runs.plan('automation-defs');

  await runs.apply('automation-defs', { hash: second.body.hash });
  await runs.idle();
  const results = resultsOf((await runs.get('automation-defs')).body);
  const whoami = Object.values(results).find((r) => r.why === 'kept-newer');

  assert.match(api.get(`dev-u-${ A }`, 'automation-whoami').data['agent.json'], /FAKE saved by A after Finish/, 'the save is kept');
  assert.equal(whoami.state, 'already');
  assert.notEqual(whoami.hashes.source, whoami.hashes.target);
  assert.deepEqual(recordOf(api, A).moved, ['automations']);
  assert.equal((await runs.get('automation-defs')).body.applied, true);
  assert.equal((await runs.get('automation-defs')).body.count.automations, 2, 'counts compare equal');
});

test('M13: Finish again after an Undo keeps each definition\'s newest save: the old place\'s change after the Undo wins, a save only in the new place is kept', async() => {
  const api = site();

  api.put('dev-system', 'dev-agent-nightly', { 'agent.json': JSON.stringify({ name: 'nightly', action: 'script', script: 'FAKE nightly' }) },
    { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': 'nightly' });
  const { runs, finish } = runner(api);
  const save = (namespace, name, script) => {
    const c = api.maps.get(`${ namespace }/${ name }`);

    c.data['agent.json'] = JSON.stringify({ ...JSON.parse(c.data['agent.json']), script });
  };

  person(api, A, { adopted: true });
  ownersApplied(api, A);
  await finish();
  // As the person, after Finish: definitions 1 and 2 saved in the new place (A's P2.9 writes keep the metadata).
  save(`dev-u-${ A }`, 'automation-whoami', 'FAKE whoami saved in the new place');
  save(`dev-u-${ A }`, 'automation-review-prs', 'FAKE review saved in the new place');
  const ids = (await runs.get('automation-defs')).body.report.report.items.map((i) => i.id);

  assert.equal((await runs.restore('automation-defs', { ids })).status, 202);
  await runs.idle();
  // After the Undo the old place is read again: definitions 2 and 3 change there.
  save('dev-system', 'dev-agent-review-prs', 'FAKE review saved in the old place after Undo');
  save('dev-system', 'dev-agent-nightly', 'FAKE nightly saved in the old place after Undo');
  const left = ['dev-agent-review-prs', 'dev-agent-nightly', 'dev-agent-whoami'].map((name) => api.get('dev-system', name));
  const entry = await finish();
  const result = (name) => Object.values(resultsOf(entry)).find((r) => r.target === `dev-u-${ A }/automation-${ name }`);
  const script = (name) => JSON.parse(api.get(`dev-u-${ A }`, `automation-${ name }`).data['agent.json']).script;

  assert.equal(script('whoami'), 'FAKE whoami saved in the new place', 'definition 1, changed only in the new place, is kept');
  assert.equal(result('whoami').why, 'kept-newer');
  assert.equal(script('review-prs'), 'FAKE review saved in the old place after Undo', 'definition 2, changed in both, has the old place\'s');
  assert.equal(result('review-prs').state, 'applied');
  assert.equal(result('review-prs').why, 'replaced');
  assert.notEqual(result('review-prs').hashes.source, result('review-prs').hashes.target);
  assert.equal(script('nightly'), 'FAKE nightly saved in the old place after Undo', 'definition 3, changed only in the old place, is copied');
  assert.deepEqual({ state: result('nightly').state, why: result('nightly').why }, { state: 'applied', why: undefined });
  assert.deepEqual(['dev-agent-review-prs', 'dev-agent-nightly', 'dev-agent-whoami'].map((name) => api.get('dev-system', name)), left, 'the old place is what the person left in it');
  assert.deepEqual(recordOf(api, A).moved, ['automations']);
  assert.equal(entry.applied, true);
});

test('M13: a definition both places came to hold alike is taken as copied, so a later save in the new place alone is kept', async() => {
  const api = site();
  const { runs, finish } = runner(api);
  const save = (namespace, name, script) => {
    const c = api.maps.get(`${ namespace }/${ name }`);

    c.data['agent.json'] = JSON.stringify({ ...JSON.parse(c.data['agent.json']), script });
  };
  const undo = async() => {
    assert.equal((await runs.restore('automation-defs', { ids: (await runs.get('automation-defs')).body.report.report.items.map((i) => i.id) })).status, 202);
    await runs.idle();
  };

  person(api, A, { adopted: true });
  ownersApplied(api, A);
  await finish();
  save(`dev-u-${ A }`, 'automation-whoami', 'FAKE whoami the same in both');
  await undo();
  save('dev-system', 'dev-agent-whoami', 'FAKE whoami the same in both');
  const second = await finish();
  const whoami = (entry) => Object.values(resultsOf(entry)).find((r) => r.target === `dev-u-${ A }/automation-whoami`);

  assert.deepEqual({ state: whoami(second).state, why: whoami(second).why }, { state: 'already', why: undefined });
  save(`dev-u-${ A }`, 'automation-whoami', 'FAKE whoami saved later in the new place');
  await undo();
  // Another definition changed in the old place makes a new plan, so whoami is judged again (an unchanged plan is the
  // same report, whose `already` items are not applied again).
  save('dev-system', 'dev-agent-review-prs', 'FAKE review changed in the old place');
  const third = await finish();

  assert.equal(JSON.parse(api.get(`dev-u-${ A }`, 'automation-whoami').data['agent.json']).script, 'FAKE whoami saved later in the new place', 'the later save is kept');
  assert.equal(whoami(third).why, 'kept-newer');
});

test('N=26: a definition kept-newer through more Finishes than the runner keeps reports still loses to a later save in the old place', async() => {
  const api = site();
  const { runs, finish } = runner(api);
  const save = (namespace, name, script) => {
    const c = api.maps.get(`${ namespace }/${ name }`);

    c.data['agent.json'] = JSON.stringify({ ...JSON.parse(c.data['agent.json']), script });
  };
  const undo = async() => {
    assert.equal((await runs.restore('automation-defs', { ids: (await runs.get('automation-defs')).body.report.report.items.map((i) => i.id) })).status, 202);
    await runs.idle();
  };
  const whoami = (entry) => Object.values(resultsOf(entry)).find((r) => r.target === `dev-u-${ A }/automation-whoami`);
  const copied = () => api.get(`dev-u-${ A }`, 'automation-whoami').metadata.annotations[MIGRATE_P2_AUTOMATIONS_WROTE];

  person(api, A, { adopted: true });
  ownersApplied(api, A);
  await finish();
  const first = copied();
  // As the person, through the new place's own writer (automation-writes.mjs), which keeps the copy's record.
  const held = api.get(`dev-u-${ A }`, 'automation-whoami');
  const { body } = automationWriteBody(held, { ...JSON.parse(held.data['agent.json']), script: 'FAKE whoami saved in the new place' }, {
    namespace: `dev-u-${ A }`, name: 'whoami', who: personIdCanonical(A), now: '2026-12-10T00:00:00Z', configMap: 'automation-whoami', owner: personIdCanonical(A),
  });

  api.maps.set(`dev-u-${ A }/automation-whoami`, body);
  assert.equal(copied(), first, 'a save in the new place keeps the record');
  // Five Undo and Finish rounds, each a new plan (another definition changes in the old place), each keeping whoami.
  for (let round = 1; round <= 5; round++) {
    await undo();
    save('dev-system', 'dev-agent-review-prs', `FAKE review round ${ round }`);
    assert.equal(whoami(await finish()).why, 'kept-newer', `round ${ round }`);
    assert.equal(copied(), first, 'the copy keeps the hash of the last copy while it is kept-newer');
  }
  // Then whoami is saved in the old place after an Undo: the person's newest save, so it wins.
  await undo();
  save('dev-system', 'dev-agent-whoami', 'FAKE whoami saved in the old place after the rounds');
  const last = whoami(await finish());

  assert.equal(last.why, 'replaced');
  assert.equal(JSON.parse(api.get(`dev-u-${ A }`, 'automation-whoami').data['agent.json']).script, 'FAKE whoami saved in the old place after the rounds');
});

test('another person\'s definitions go to their own namespace, and the adopted person\'s reads move with nothing to copy', async() => {
  const api = apiserver();

  api.namespace('dev-system');
  api.put('dev-system', 'dev-agent-b-only', { 'agent.json': '{"name":"b-only"}' },
    { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': 'b-only', 'dev.rancher.io/owner': personIdCanonical(B) });
  person(api, A, { adopted: true });
  person(api, B, { moved: ['secrets', 'prefs', 'docs'] });
  const { finish } = runner(api);
  const entry = await finish();

  assert.equal(entry.applied, true);
  assert.equal(api.get(`dev-u-${ B }`, 'automation-b-only').metadata.labels['dev.rancher.io/owner'], personIdCanonical(B));
  assert.equal(api.get(`dev-u-${ A }`, 'automation-b-only'), null);
  assert.ok(recordOf(api, A).moved.includes('automations'), 'the adopted person, nothing to copy');
  assert.ok(recordOf(api, B).moved.includes('automations'));
  // M12 notices a copy taken away.
  const copied = entry.report.report.items.find((i) => i.kind === 'automations');
  const deps = { k8s: api.k8s, hash: sha, users: async() => ({ items: [] }) };

  assert.equal((await MIGRATE_P2_AUTOMATIONS.verify(copied, deps)).ok, true);
  api.maps.delete(`dev-u-${ B }/automation-b-only`);
  assert.equal((await MIGRATE_P2_AUTOMATIONS.verify(copied, deps)).ok, false);
});

test('mutation: a copy written without its owner label is reported failed, not applied', async() => {
  const api = site();
  const k8s = api.k8s;

  // The mutant: apply's write loses dev.rancher.io/owner on the way to the apiserver.
  api.k8s = async(path, init = {}) => {
    if (init.method === 'POST' && path.startsWith(`/api/v1/namespaces/dev-u-${ A }/`)) {
      const body = JSON.parse(init.body);

      delete body.metadata.labels['dev.rancher.io/owner'];

      return k8s(path, { ...init, body: JSON.stringify(body) });
    }

    return k8s(path, init);
  };
  person(api, A, { adopted: true });
  ownersApplied(api, A);
  const entry = await runner(api).finish();
  const copies = Object.entries(resultsOf(entry)).filter(([id]) => id.startsWith('automation:')).map(([, r]) => r);

  assert.ok(copies.every((r) => r.state === 'failed' && /does not hold what was copied/.test(r.why)), JSON.stringify(copies));
  assert.equal(entry.applied, false);
  // Without the mutant, the next Finish labels the copies it left rather than calling them already done.
  api.k8s = k8s;
  const again = await runner(api).finish();

  assert.equal(again.applied, true);
  assert.equal(api.get(`dev-u-${ A }`, 'automation-whoami').metadata.labels['dev.rancher.io/owner'], personIdCanonical(A));
});

test('a setup Finish, with nobody adopted and no definitions, is applied with nothing written', async() => {
  const api = apiserver();

  api.namespace('dev-system');
  const entry = await runner(api).finish();

  assert.equal(entry.applied, true);
  assert.equal(resultsOf(entry)['moved:adopted'].why, 'nobody was adopted');
  assert.deepEqual(api.writes, []);
});
