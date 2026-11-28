// Which person's credentials this service acts with.
//
// dev-api has no caller identity and cannot have one on the path it is reached by: the browser
// arrives through Kubernetes' service proxy, which authenticates at the apiserver and then opens
// its own connection, so the caller's bearer token never reaches the backend - the only header
// this server has ever read is `range`. An agent arrives from inside the cluster with no user at
// all.
//
// With one secret store that is unambiguous. With two it was a coin toss between two people's
// credentials, which is the wrong kind of quiet: it would act as the wrong person and look like
// it worked. The rule below is that it now refuses instead, unless told whose to use.
//
// The rule lives in secret-stores.mjs since step B1, which dev-api and external-services-api both
// inline, so this tests the rule itself rather than a restatement of it; `pick` is it, with the
// standing owner where DEV_SECRET_OWNER used to be read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secretFromList } from '../secret-stores.mjs';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const store = (name, data) => ({ metadata: { name }, data });

/** The rule, as both services call it: no caller placed, `owner` standing in for DEV_SECRET_OWNER. */
function pick(items, key, owner = '') {
  return secretFromList(items, key, '', owner);
}

test('one store is unambiguous', () => {
  assert.equal(pick([store('dev-secrets-alice', { GH_TOKEN: b64('alice-token') })], 'GH_TOKEN'), 'alice-token');
});

test('no store holding the key is empty, not an error', () => {
  // A token nobody has set is a thing the caller handles ("add one in Settings"), not a failure
  // of this service.
  assert.equal(pick([store('dev-secrets-alice', { JIRA_TOKEN: b64('j') })], 'GH_TOKEN'), '');
  assert.equal(pick([], 'GH_TOKEN'), '');
});

test('two stores refuse rather than guess', () => {
  const two = [
    store('dev-secrets-alice', { GH_TOKEN: b64('alice-token') }),
    store('dev-secrets-bob', { GH_TOKEN: b64('bob-token') }),
  ];

  assert.throws(() => pick(two, 'GH_TOKEN'), /2 secret stores hold GH_TOKEN/);
});

test('a named owner settles it, by either spelling', () => {
  const two = [
    store('dev-secrets-alice', { GH_TOKEN: b64('alice-token') }),
    store('dev-secrets-bob', { GH_TOKEN: b64('bob-token') }),
  ];

  assert.equal(pick(two, 'GH_TOKEN', 'bob'), 'bob-token', 'the bare owner name');
  assert.equal(pick(two, 'GH_TOKEN', 'dev-secrets-bob'), 'bob-token', 'the full secret name');
});

test('a named owner that holds nothing is empty, not somebody else', () => {
  // The failure this whole rule exists to prevent: never fall back to another person's token.
  const two = [
    store('dev-secrets-alice', { GH_TOKEN: b64('alice-token') }),
    store('dev-secrets-bob', { GH_TOKEN: b64('bob-token') }),
  ];

  assert.equal(pick(two, 'GH_TOKEN', 'carol'), '');
});

test('two stores where only one holds the key is still unambiguous', () => {
  const two = [
    store('dev-secrets-alice', { GH_TOKEN: b64('alice-token') }),
    store('dev-secrets-bob', { JIRA_TOKEN: b64('bob-jira') }),
  ];

  assert.equal(pick(two, 'GH_TOKEN'), 'alice-token');
  assert.equal(pick(two, 'JIRA_TOKEN'), 'bob-jira');
});

test('a caller that can be placed is answered from their own store first, and never from another person\'s', () => {
  const two = [
    store('dev-secrets-alice', { GH_TOKEN: b64('alice-token') }),
    store('dev-secrets-bob', { GH_TOKEN: b64('bob-token') }),
  ];

  assert.equal(secretFromList(two, 'GH_TOKEN', 'bob'), 'bob-token', 'the caller\'s own, with two stores and no standing owner');
  assert.equal(secretFromList(two, 'GH_TOKEN', 'bob', 'alice'), 'bob-token', 'the caller outranks the standing owner');
  // Onboarding P3 (P-6): a caller who can be placed and has no store of their own is answered with nothing, so the
  // action asks them for theirs; it never borrows the standing owner's or anybody else's.
  assert.equal(secretFromList(two, 'GH_TOKEN', 'carol', 'alice'), '', 'a caller with no store is not given the standing owner\'s');
  assert.equal(secretFromList(two, 'GH_TOKEN', 'carol'), '', 'nor anybody\'s');
  assert.throws(() => secretFromList(two, 'GH_TOKEN', ''), (e) => e.status === 409, 'a call nobody can place, with two stores and no owner, is still refused');
});
