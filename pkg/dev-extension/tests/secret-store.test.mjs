// Which person's credentials this service acts with.
//
// dev-api has no caller identity and cannot have one on the path it is reached by: the browser
// arrives through Kubernetes' service proxy, which authenticates at the apiserver and then opens
// its own connection, so the caller's bearer token never reaches the backend - the only header
// this server has ever read is `range`. An agent arrives from inside the cluster with no user at
// all.
//
// With one secret store that looked unambiguous, and with two it was a coin toss between two
// people's credentials, which is the wrong kind of quiet: it would act as the wrong person and look
// like it worked. Phase 1 refused the second case unless told whose to use; multi-user R2 (P2.15,
// I5) answers both with nothing, so a read is its person's or nobody's.
//
// The rule lives in secret-stores.mjs since step B1, so this tests the rule itself rather than a
// restatement of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secretFromList } from '../secret-stores.mjs';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const store = (name, data) => ({ metadata: { name }, data });
const two = [
  store('dev-secrets-alice', { GH_TOKEN: b64('alice-token') }),
  store('dev-secrets-bob', { GH_TOKEN: b64('bob-token'), JIRA_TOKEN: b64('bob-jira') }),
];

test('a read that names nobody gets nothing, with one store or two (R2: no only store, no standing owner)', () => {
  assert.equal(secretFromList([two[0]], 'GH_TOKEN'), '', 'the only store is not anybody\'s');
  assert.equal(secretFromList([two[0]], 'GH_TOKEN', ''), '');
  assert.doesNotThrow(() => secretFromList(two, 'GH_TOKEN', ''), 'two stores are not a refusal: nobody is asking');
  assert.equal(secretFromList(two, 'GH_TOKEN', ''), '');
  assert.equal(secretFromList(two, 'JIRA_TOKEN', ''), '', 'nor when only one holds the key');
  // Phase 1's fourth argument, DEV_SECRET_OWNER, is not read.
  assert.equal(secretFromList(two, 'GH_TOKEN', '', 'bob'), '');
  assert.equal(secretFromList(two, 'GH_TOKEN', '', 'dev-secrets-bob'), '');
});

test('no store holding the key is empty, not an error', () => {
  // A token nobody has set is a thing the caller handles ("add one in Settings"), not a failure
  // of this service.
  assert.equal(secretFromList([store('dev-secrets-alice', { JIRA_TOKEN: b64('j') })], 'GH_TOKEN', 'alice'), '');
  assert.equal(secretFromList([], 'GH_TOKEN', 'alice'), '');
  assert.equal(secretFromList(undefined, 'GH_TOKEN', 'alice'), '');
});

test('a caller is answered from their own store, trimmed, and never from another person\'s', () => {
  assert.equal(secretFromList(two, 'GH_TOKEN', 'bob'), 'bob-token');
  assert.equal(secretFromList([store('dev-secrets-alice', { GH_TOKEN: b64(' alice-token\n') })], 'GH_TOKEN', 'alice'), 'alice-token');
  // Onboarding P3 (P-6): a caller with no store of their own, or no such key in it, is answered with nothing, so the
  // action asks them for theirs; it never borrows anybody else's.
  assert.equal(secretFromList(two, 'GH_TOKEN', 'carol'), '', 'a caller with no store is not given one');
  assert.equal(secretFromList(two, 'JIRA_TOKEN', 'alice'), '', 'nor another person\'s key');
  assert.equal(secretFromList(two, 'GH_TOKEN', 'dev-secrets-bob'), '', 'the caller is an owner name, not a Secret\'s');
});
