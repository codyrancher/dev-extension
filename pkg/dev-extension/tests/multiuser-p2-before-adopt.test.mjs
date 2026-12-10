// Multi-user phase 2, R2 (P2.15): before person-adopt is applied nobody is anybody's. R1 held phase 1's standing owner
// as a legacy record in memory so its loops and reads worked as before; R2 deleted it, so before Finish (and after an
// Undo) no loop runs for anyone, the agent pod acts for nobody, and every caller is a person with no record. Only
// `legacyPlace` can still be counted: a kind a record has not moved yet. person-scope.mjs over fixed records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';

import * as personScope from '../dev-api/person-scope.mjs';
import { personRecordBody } from '../dev-api/person-record.mjs';
import { personIdCanonical } from '../person-id.mjs';

const { personScopeFor, personScopeRecords, personScopeMount, PERSON_SCOPE_BORROWED } = personScope;
const A = 'u-4xw7c';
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

/** The people over `records`; an R1 caller's `standingOwner` and `legacy` are handed in too, to show they are ignored. */
function peopleOver({ records = [], unreadable = false } = {}) {
  const logged = [];

  return {
    logged,
    people: personScopeFor({
      storage:       new AsyncLocalStorage(),
      records:       async() => (unreadable ? null : personScopeRecords(records.map((r) => r.configMap), records.map((r) => r.namespace))),
      standingOwner: async() => `dev-secrets-${ personIdCanonical(A) }`,
      legacy:        { paths: PLACES, parts: ['.assistant'] },
      log:           (line) => logged.push(line),
    }),
  };
}

test('R2 has no legacy record: person-scope.mjs makes none, and its API has no legacy()', () => {
  assert.equal('personScopeLegacy' in personScope, false);
  assert.equal('legacy' in peopleOver().people, false);
});

test('before Finish no loop runs for anyone and the agent pod is nobody\'s; adopted, each active record\'s loop runs once', async() => {
  const { people } = peopleOver();
  const ran = [];

  assert.deepEqual(await people.each(async() => ran.push('x')), []);
  assert.deepEqual(await people.people(), []);
  assert.equal(await people.agent(), null);
  assert.equal(await people.adopted(), false);

  const adopted = peopleOver({ records: [recorded(A)] }).people;

  assert.deepEqual(await adopted.each(async(p) => ran.push([p.owner, adopted.now()?.owner])), [{ owner: 'local---u-4xw7c', ok: true }]);
  assert.deepEqual(ran, [['local---u-4xw7c', 'local---u-4xw7c']]);
  assert.equal((await adopted.agent()).owner, 'local---u-4xw7c');
  // Records that cannot be read: nothing runs, on no guess, and whether it is adopted is unknown (null).
  const unread = peopleOver({ unreadable: true }).people;

  assert.equal(await unread.each(async() => ran.push('y')), null);
  assert.equal(await unread.adopted(), null);
  assert.equal(await unread.agent(), null);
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

test('Undo (the record restored) is before Finish again, and a record another migration wrote is no adoption', async() => {
  const undone = peopleOver({ records: [recorded(A, { state: 'restored' })] }).people;

  assert.equal(await undone.adopted(), false);
  assert.deepEqual(await undone.people(), []);
  assert.equal(await undone.agent(), null);
  const other = peopleOver({ records: [recorded(A, { adoptedBy: '' })] }).people;

  assert.equal(await other.adopted(), false);
  assert.deepEqual(await other.people(), []);
  assert.equal((await other.byOwner('local---u-4xw7c')).record, false, 'not read until person-adopt is applied');
});

test('the counters: the five names since the process started; a path borrows nothing, a kind not moved is legacyPlace', async() => {
  const { people } = peopleOver({ records: [recorded(A)] });
  const scope = people.scope(await people.agent());

  assert.equal(scope.path('notes'), personScopeMount(PLACES.notes));
  assert.equal(people.report().legacyPlace, 0, 'a record\'s own path is no borrowed place');
  assert.equal(scope.moved('secrets'), false);
  const report = people.report();

  assert.deepEqual(Object.keys(report), ['since', ...PERSON_SCOPE_BORROWED]);
  assert.equal(report.legacyPlace, 1, 'a kind read where it was');
  for (const name of PERSON_SCOPE_BORROWED.filter((n) => n !== 'legacyPlace')) {
    assert.equal(report[name], 0, name);
  }
  // A person with a record whose secrets have moved borrows nothing for them.
  const moved = peopleOver({ records: [recorded(A, { moved: ['secrets'] })] }).people;

  assert.equal(moved.scope(await moved.agent()).moved('secrets'), true);
  assert.equal(moved.report().legacyPlace, 0);
});

test('a caller is placed by their names: before Finish everyone is a person with no record, after it their record by any name', async() => {
  const before = peopleOver().people;
  const ana = { class: 'person', names: ['local---u-4xw7c', 'github-user---42'], username: A };

  assert.equal((await before.forCaller(ana)).record, false, 'the administrator who was the standing owner too');
  assert.equal(await before.forCaller({ class: 'agent' }), null);
  const after = peopleOver({ records: [recorded(A, { owner: 'github-user---42' })] }).people;

  assert.equal((await after.forCaller(ana)).userId, A, 'found under another of their names');
  assert.equal((await after.forCaller({ class: 'person', names: ['local---u-other'], username: 'u-other' })).record, false);
  assert.equal(await after.forCaller({ class: 'service' }), null, 'a service acts for nobody');
});
