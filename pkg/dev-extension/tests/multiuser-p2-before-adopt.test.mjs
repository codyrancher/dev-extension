// Multi-user phase 2, step P2.4: before person-adopt is applied (pm B1). The person today's code acts for, phase 1's
// standing owner, has a legacy record held in memory and never written, with today's places, so their loops and their
// reads work as they did; every borrowed place is counted. Undo (the record set to `restored`) brings it back.
// person-scope.mjs over fixed records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';

import {
  personScopeFor, personScopeLegacy, personScopeRecords, personScopeMount, PERSON_SCOPE_BORROWED,
} from '../dev-api/person-scope.mjs';
import { personRecordBody } from '../dev-api/person-record.mjs';
import { callerClassNames } from '../dev-api/caller-class.mjs';
import { personIdCanonical } from '../person-id.mjs';

const A = 'u-4xw7c';
const STANDING = `dev-secrets-${ personIdCanonical(A) }`;
const PLACES = {
  notes:       '/var/lib/rancher/dev-workspaces/.strata',
  automations: '/var/lib/rancher/dev-workspaces/.automations',
  artifacts:   '/var/lib/rancher/dev-workspaces/.artifacts',
  githubStore: '/var/lib/rancher/dev-workspaces/.github-store',
};

/** A record as person-record.mjs writes it, in its trusted private namespace. */
function recorded(userId, extra = {}) {
  const record = {
    v: 1, userId, owner: personIdCanonical(userId), displayName: userId, projectId: '', home: '/var/lib/rancher/extension-studio/agent', paths: PLACES, parts: [],
    agentPod: 'dev-agents/agent', moved: [], state: 'active', adoptedBy: 'person-adopt', finishedBy: '', ...extra,
  };

  return {
    configMap: personRecordBody(record),
    namespace: { metadata: { name: `dev-u-${ userId }`, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': userId } } },
  };
}

function peopleOver({ records = [], standing = STANDING, unreadable = false } = {}) {
  const logged = [];

  return {
    logged,
    people: personScopeFor({
      storage:       new AsyncLocalStorage(),
      records:       async() => (unreadable ? null : personScopeRecords(records.map((r) => r.configMap), records.map((r) => r.namespace))),
      standingOwner: async() => standing,
      legacy:        { paths: PLACES, parts: ['.assistant'] },
      log:           (line) => logged.push(line),
    }),
  };
}

test('the legacy record: the standing owner without its prefix, today\'s places, nothing moved, the agent pod\'s', () => {
  const legacy = personScopeLegacy(STANDING, { paths: PLACES, parts: ['.assistant'] });

  assert.equal(legacy.owner, 'local---u-4xw7c');
  assert.equal(legacy.userId, A);
  assert.deepEqual(legacy.moved, []);
  assert.equal(legacy.agentPod, 'dev-agents/agent');
  assert.deepEqual(legacy.paths, PLACES);
  assert.equal(legacy.legacy, true);
  // The name a page's caller is answered as (I2) is the legacy owner, so the drawer's person is the legacy person.
  assert.equal(callerClassNames({ username: A, extra: { principalid: [`local://${ A }`] } })[0], legacy.owner);
  assert.equal(personScopeLegacy(''), null, 'no standing owner, no legacy record');
});

test('before Finish every loop runs once, as the legacy person; with no standing owner it runs for nobody', async() => {
  const { people } = peopleOver();
  const ran = [];

  assert.deepEqual(await people.each(async(p) => ran.push([p.owner, people.now()?.owner])), [{ owner: 'local---u-4xw7c', ok: true }]);
  assert.deepEqual(ran, [['local---u-4xw7c', 'local---u-4xw7c']]);
  assert.equal((await people.agent()).owner, 'local---u-4xw7c');

  const fresh = peopleOver({ standing: '' }).people;

  assert.deepEqual(await fresh.each(async() => ran.push('x')), []);
  assert.equal(await fresh.agent(), null);
  // Records that cannot be read: nothing runs, on no guess.
  assert.equal(await peopleOver({ unreadable: true }).people.each(async() => ran.push('y')), null);
  assert.equal(ran.length, 1);
});

test('one person\'s failure is logged and kept from the others', async() => {
  const { people, logged } = peopleOver({ records: [recorded(A), recorded('u-cst4c', { adoptedBy: '', agentPod: '' })] });
  const out = await people.each(async(p) => {
    if (p.userId === A) {
      throw new Error('boom');
    }
  });

  assert.deepEqual(out.map((r) => r.ok), [false, true]);
  assert.match(logged[0], /a loop for local---u-4xw7c failed: boom/);
});

test('person-adopt applied: the legacy record is gone; Undo (restored) brings it back', async() => {
  const adopted = peopleOver({ records: [recorded(A)] }).people;

  assert.equal(await adopted.legacy(), null);
  assert.equal((await adopted.agent()).legacy, undefined, 'the record itself');
  const undone = peopleOver({ records: [recorded(A, { state: 'restored' })] }).people;

  assert.equal((await undone.legacy()).owner, 'local---u-4xw7c');
  assert.deepEqual((await undone.people()).map((p) => p.legacy), [true]);
  // A record another migration wrote does not count as adoption.
  const other = peopleOver({ records: [recorded(A, { adoptedBy: '' })] }).people;

  assert.equal((await other.legacy()).owner, 'local---u-4xw7c');
});

test('every borrowed place is counted, and reported since the process started', async() => {
  const { people } = peopleOver();
  const legacy = await people.legacy();
  const scope = people.scope(legacy);

  assert.equal(scope.path('notes'), personScopeMount(PLACES.notes));
  assert.equal(scope.moved('secrets'), false);
  const report = people.report();

  assert.deepEqual(Object.keys(report), ['since', ...PERSON_SCOPE_BORROWED]);
  assert.equal(report.legacyPlace, 2, 'a path and a kind read where they were');
  people.count('standingOwner');
  assert.equal(people.report().standingOwner, 1);
  // A person with a record whose secrets have moved borrows nothing for them.
  const moved = peopleOver({ records: [recorded(A, { moved: ['secrets'] })] }).people;

  assert.equal(moved.scope(await moved.agent()).moved('secrets'), true);
  assert.equal(moved.report().legacyPlace, 0);
});

test('a caller is placed by their names: the legacy person by any name of theirs, anyone else as a person with no record', async() => {
  const { people } = peopleOver();

  assert.equal((await people.forCaller({ class: 'person', names: ['local---u-4xw7c'], username: A })).legacy, true);
  assert.equal((await people.forCaller({ class: 'person', names: ['local---u-other', 'github-user---42'], username: 'u-other' })).record, false);
  assert.equal(await people.forCaller({ class: 'service' }), null, 'a service acts for nobody');
});

// What the later steps bring, each named where it lands.
test.todo('GET /me before Finish: finish `needed` or `setup`, agentFor the legacy person (P2.2/P2.3, wave 2, A)');
test.todo('PATCH /me/secrets writes the legacy person\'s store in place before Finish (P2.11)');
test.todo('the My Work layout PUT as the legacy person (P2.11, B and A)');
test.todo('person-adopt apply and restore over the owners migration (P2.3, wave 2)');
test.todo('POST /conversations and the panel mint refused for a person who is not the agent pod\'s (P2.7)');
test.todo('the drawer\'s 57 rows, 12 of them conversation rows, as before Finish on the test Rancher (D\'s install)');
