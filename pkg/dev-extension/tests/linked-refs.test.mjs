// The issues a pull request closes, as the workspace page's "For review" row links them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closingRefs, issueFilers, refKey } from '../linked-refs.mjs';

test('the closing words, in each form GitHub reads, with the repository they name', () => {
  const body = [
    'Fixes #19752',
    'closes: rancher/rancher#5100',
    'Resolved https://github.com/rancher/dashboard/issues/14111',
    'fix #19752 again',
  ].join('\n');

  assert.deepEqual(closingRefs(body, 'rancher/dashboard'), [
    { repo: 'rancher/dashboard', number: 19752 },
    { repo: 'rancher/rancher', number: 5100 },
    { repo: 'rancher/dashboard', number: 14111 },
  ], 'each once');
});

test('a number merely mentioned is not one the pull request closes', () => {
  assert.deepEqual(closingRefs('See #12, and the discussion in #13. Prefixes #14 does not count either.', 'a/b'), []);
  assert.deepEqual(closingRefs('', 'a/b'), []);
  assert.deepEqual(closingRefs(null, 'a/b'), []);
});

test('who filed them: each person once, with their issues, and nobody for one not read (2026-12-24)', () => {
  const refs = closingRefs('Fixes #1, fixes #2, closes acme/shop#3, resolves #4', 'acme/lab');
  const ada = { login: 'ada', url: 'https://github.com/ada' };
  const bob = { login: 'bob', url: 'https://github.com/bob' };

  assert.deepEqual(refs.map(refKey), ['acme/lab#1', 'acme/lab#2', 'acme/shop#3', 'acme/lab#4']);
  assert.deepEqual(issueFilers(refs, {}), []);
  assert.deepEqual(issueFilers(refs, { 'acme/lab#1': ada, 'acme/lab#2': bob, 'acme/shop#3': ada, 'acme/lab#4': null, 'acme/lab#9': { login: 'eve', url: '' } }), [
    { ...ada, title: 'Filed #1, #3' }, { ...bob, title: 'Filed #2' },
  ]);
});
