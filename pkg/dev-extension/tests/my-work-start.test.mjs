// My Work's Start workspace buttons: each one hands over its row, whose repository is the one the
// workspace clones, and says what the work is. The tracker's passed the row as the name, and none
// passed a repository, so a rancher/security-ui-exts row got a rancher/dashboard checkout. Since step
// 17 a button names no workspace at all: the page finds the row's own by its identity, and dev-api
// answers the name of one it makes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('../pages/MyWork.vue', import.meta.url), 'utf8');

test('every Start workspace on My Work hands over its row: a pull request\'s, an issue\'s', () => {
  const calls = page.split('\n')
    .map((line) => /@click="\(done\) => (start(?:Pr|Issue)?Workspace)\((\w+), done\)"/.exec(line) || (/start\w*Workspace\(/.test(line) && /@click/.test(line) ? [line] : null))
    .filter(Boolean);

  assert.equal(calls.length, 4, 'Reviewing, My PRs, Issues and Tracker');
  for (const [line, method, row] of calls) {
    assert.ok(method, `not (row, done): ${ line.trim() }`);
    assert.equal(row, 'row', line.trim());
  }
  assert.equal(calls.filter(([, method]) => method === 'startPrWorkspace').length, 2, 'the two pull request tables');
  assert.equal(calls.filter(([, method]) => method === 'startIssueWorkspace').length, 2, 'Issues and the tracker');
});

test('Start workspace creates through ensureWorkspace with the row\'s repository and what the work is, and says the name dev-api answered', () => {
  const method = page.slice(page.indexOf('async startWorkspace('), page.indexOf('async startWorkspace(') + 600);

  assert.match(method, /const repo = row\.repo \|\| this\.repo;/);
  assert.match(method, /const name = this\.workspaceOf\(context, repo\) \|\| await ensureWorkspace\(this\.\$store, base, row\.title \|\| '', repo, true, context\);/);
  assert.match(method, /this\.started\(name, /);
  assert.doesNotMatch(method, /createWorkspace\(/);
});
