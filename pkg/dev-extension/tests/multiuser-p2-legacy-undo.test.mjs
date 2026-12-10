// Multi-user phase 2, N=22 (designs/multi-user/phase2-checks.md), R2's side. R1, after going back from R2 and undoing
// Finish, takes its legacy person from the one `restored` person-adopt record when DEV_SECRET_OWNER (deleted by R2)
// and the only store do not answer, and tells ext-api that person in `x-dev-secret-owner`. That fallback is R1's alone:
// R2 has no legacy person at all, so the same state in R2 is simply before Finish, and the gate answers. This file has
// R1's name so that a merge of R1's copy into R2 is a conflict to decide, never a fallback come back unasked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import * as personScope from '../dev-api/person-scope.mjs';
import { personRecordBody } from '../dev-api/person-record.mjs';
import { callerClassNames } from '../dev-api/caller-class.mjs';
import { personIdCanonical } from '../person-id.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const A = 'u-4xw7c';
const PLACES = {
  notes:       '/var/lib/rancher/dev-workspaces/.strata',
  automations: '/var/lib/rancher/dev-workspaces/.automations',
  artifacts:   '/var/lib/rancher/dev-workspaces/.artifacts',
  githubStore: '/var/lib/rancher/dev-workspaces/.github-store',
};

/** person-adopt's record for `userId`, as person-record.mjs writes it, in its trusted private namespace. */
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

test('R2 has none of R1\'s N=22 fallback: no undone-Finish person, no standing owner, and nothing said to ext-api', () => {
  assert.equal('personScopeUndone' in personScope, false);
  assert.equal('personScopeLegacy' in personScope, false);
  // Its people take no standing owner (the name stays only as a count in `borrowed`, reading 0).
  assert.doesNotMatch(read('dev-api/person-scope.mjs'), /standingOwner(?: =|\)|,\n)/);
  // dev-api's client is handed no secretOwner (R1's said its legacy person), so x-dev-secret-owner is never sent.
  const client = /\nconst extServices = extServicesClient\(\{\n[\s\S]*?\n\}\);\n/.exec(read('dev-api/server.mjs'));

  assert.ok(client, 'server.mjs makes extServices');
  assert.doesNotMatch(client[0], /secretOwner/);
  assert.doesNotMatch(read('dev-api/external-services.mjs'), /secretOwner/);
});

test('N=22\'s state in R2 (Finish undone, two stores, no DEV_SECRET_OWNER) is before Finish: A is nobody\'s, so the gate answers', async() => {
  const people = personScope.personScopeFor({
    storage: new AsyncLocalStorage(),
    records: async() => personScope.personScopeRecords([recorded(A, { state: 'restored' }).configMap], [recorded(A).namespace]),
  });
  const page = await people.forCaller({ class: 'person', names: callerClassNames({ username: A, extra: { principalid: [`local://${ A }`] } }), username: A });

  assert.equal(await people.adopted(), false);
  assert.deepEqual(await people.people(), [], 'no loop runs for the person Finish had adopted');
  assert.equal(await people.agent(), null, 'the agent pod is nobody\'s');
  assert.equal(page.record, false, 'their page has no record, and no legacy one: personFinish says needed, and the guard 409s');
  assert.equal('legacy' in page, false);
  // Mutations: personScopeUndone exported again, or `secretOwner:` handed to extServicesClient, and the first test
  // fails; a restored person-adopt record read as adopted, and this one does.
});
