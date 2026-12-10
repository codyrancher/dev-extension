// Multi-user phase 2, N=22 (designs/multi-user/phase2-checks.md): R1 after going back from R2 and undoing Finish. R2's
// installer deleted DEV_SECRET_OWNER, so with two stores phase 1's standing owner answers nobody, and R1 had no legacy
// person: the person Finish had adopted got the gate's card instead of their own Workbench. R1's legacy person is now
// the standing owner, else the person of the one `restored` record person-adopt wrote, and dev-api tells ext-api the
// same person in `x-dev-secret-owner`. person-scope.mjs over fixed records, the client's header, server.mjs's own
// expression, and ext-api's legacy person.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { personScopeFor, personScopeRecords, personScopeUndone } from '../dev-api/person-scope.mjs';
import { personRecordBody } from '../dev-api/person-record.mjs';
import { callerClassNames } from '../dev-api/caller-class.mjs';
import { extServicesClient } from '../dev-api/external-services.mjs';
import { extPersonStoresFor } from '../ext-api/person-store.mjs';
import { personIdCanonical } from '../person-id.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'u-4xw7c';
const C = 'u-9kq2m';
const PLACES = {
  notes:       '/var/lib/rancher/dev-workspaces/.strata',
  automations: '/var/lib/rancher/dev-workspaces/.automations',
  artifacts:   '/var/lib/rancher/dev-workspaces/.artifacts',
  githubStore: '/var/lib/rancher/dev-workspaces/.github-store',
};

/** A record as person-record.mjs writes it, in its trusted private namespace: person-adopt's, active, unless `extra` says. */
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

/** The people over `records`, with `standing` as phase 1's standing owner: '' is two stores and no DEV_SECRET_OWNER. */
function peopleOver({ records = [], standing = '' } = {}) {
  return personScopeFor({
    storage:       new AsyncLocalStorage(),
    records:       async() => personScopeRecords(records.map((r) => r.configMap), records.map((r) => r.namespace)),
    standingOwner: async() => standing,
    legacy:        { paths: PLACES, parts: ['.assistant'] },
  });
}

const undoneA = () => recorded(A, { state: 'restored' });

test('N=22: no standing owner, and Finish undone: the restored record\'s person is the legacy person, in today\'s places', async() => {
  const people = peopleOver({ records: [undoneA()] });
  const legacy = await people.legacy();

  assert.equal(await people.adopted(), false, 'restored reads as no record: Undo is undone');
  assert.equal(legacy.owner, personIdCanonical(A));
  assert.equal(legacy.userId, A);
  assert.equal(legacy.legacy, true);
  assert.deepEqual(legacy.paths, PLACES, 'today\'s places, which person-adopt had adopted in place');
  assert.deepEqual(legacy.moved, []);
  // Their page finds them as the legacy person (GET /me's `legacy`), and the agent pod acts for them.
  const page = await people.forCaller({ class: 'person', names: callerClassNames({ username: A, extra: { principalid: [`local://${ A }`] } }), username: A });

  assert.equal(page.owner, personIdCanonical(A));
  assert.equal(page.legacy, true);
  assert.equal((await people.agent()).owner, personIdCanonical(A));
  // Somebody else with a record of their own (made on a first visit, not person-adopt's) changes nothing.
  const withC = peopleOver({ records: [undoneA(), recorded(C, { adoptedBy: '' })] });

  assert.equal((await withC.legacy()).owner, personIdCanonical(A));
});

test('the standing owner still comes first, so an Undo answers what R1 answered before Finish whenever it can', async() => {
  const people = peopleOver({ records: [undoneA()], standing: `dev-secrets-${ personIdCanonical(C) }` });

  assert.equal((await people.legacy()).owner, personIdCanonical(C));
});

test('nobody from the records unless exactly one restored record is person-adopt\'s, and nobody once Finish adopts again', async() => {
  // Two Undos that adopted different people: a record says nothing of when it was restored.
  assert.equal(await peopleOver({ records: [undoneA(), recorded(C, { state: 'restored' })] }).legacy(), null);
  // A restored record another way, or a removed one, is not an undone Finish.
  assert.equal(await peopleOver({ records: [recorded(A, { state: 'restored', adoptedBy: '' })] }).legacy(), null);
  assert.equal(await peopleOver({ records: [recorded(A, { state: 'removed' })] }).legacy(), null);
  assert.equal(await peopleOver().legacy(), null, 'no records and no standing owner: nobody, as before');
  // Finish again: an active person-adopt record, and no legacy record at all.
  const again = peopleOver({ records: [recorded(C, { state: 'restored' }), recorded(A)] });

  assert.equal(await again.adopted(), true);
  assert.equal(await again.legacy(), null);
  // The rule alone.
  const parsed = (list) => personScopeRecords(list.map((r) => r.configMap), list.map((r) => r.namespace));

  assert.equal(personScopeUndone(parsed([undoneA()])), personIdCanonical(A));
  assert.equal(personScopeUndone(parsed([undoneA(), recorded(C, { state: 'restored' })])), '');
  assert.equal(personScopeUndone(null), '');
});

test('dev-api tells ext-api the same person: DEV_SECRET_OWNER while it is set, else its own legacy record\'s, asked per call', async() => {
  // server.mjs's own expression, run.
  const said = /\n {2}secretOwner: (async\(\) => process\.env\.DEV_SECRET_OWNER \|\| String\(\(await people\.legacy\(\)\.catch\(\(\) => null\)\)\?\.owner \|\| ''\)),\n/.exec(server);

  assert.ok(said, 'extServices is handed a function for secretOwner');
  const secretOwner = (env, legacy) => new Function('process', 'people', `return ${ said[1] };`)({ env }, { legacy: async() => (legacy instanceof Error ? Promise.reject(legacy) : legacy) });

  assert.equal(await secretOwner({ DEV_SECRET_OWNER: 'dev-secrets-x' }, { owner: personIdCanonical(A) })(), 'dev-secrets-x', 'unchanged while it is set');
  assert.equal(await secretOwner({}, { owner: personIdCanonical(A) })(), personIdCanonical(A));
  assert.equal(await secretOwner({}, null)(), '', 'no legacy person: nobody, as before');
  assert.equal(await secretOwner({}, new Error('records unreadable'))(), '');

  // The client reads it on each call, so an Undo or a Finish is said from the next call on.
  const sent = [];
  let now = personIdCanonical(A);
  const client = extServicesClient({
    url:         'http://ext',
    mint:        async() => ({ token: 'minted', expiresAt: Date.now() + 3_600_000 }),
    fetch:       async(url, init) => sent.push(init.headers) && new Response('{}', { status: 200, headers: { 'content-type': 'application/json', 'x-external-services-api': '8' } }),
    secretOwner: async() => now,
  });

  await client.call('/github/rest', { owner: personIdCanonical(A) });
  now = '';
  await client.call('/github/rest', { owner: personIdCanonical(A) });
  await client.call('/system/calls?minutes=5', { service: true });
  assert.deepEqual(sent.map((h) => h['x-dev-secret-owner']), [personIdCanonical(A), '', undefined]);
});

test('ext-api\'s legacy person follows what dev-api says, with two stores and no DEV_SECRET_OWNER of its own', async() => {
  const stores = { items: [{ metadata: { name: `dev-secrets-${ personIdCanonical(A) }` } }, { metadata: { name: `dev-secrets-${ personIdCanonical(C) }` } }] };
  const ext = extPersonStoresFor({
    k8s: async() => null, personOf: async() => '', list: async() => stores, hash: (t) => t, dir: '/github-store/items',
  });

  assert.equal(await ext.legacyOwner(), '', 'two stores, nobody named: nobody, which is N=22\'s gap on this side');
  ext.heard(personIdCanonical(A));
  assert.equal(await ext.legacyOwner(), personIdCanonical(A));
});
