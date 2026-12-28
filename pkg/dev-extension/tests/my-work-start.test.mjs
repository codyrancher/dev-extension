// My Work's "Start a workspace without an agent": each one hands over its row, whose repository is the
// one the workspace clones, and says what the work is. The tracker's passed the row as the name, and
// none passed a repository, so a rancher/security-ui-exts row got a rancher/dashboard checkout. Since step
// 17 an action names no workspace at all: the page finds the row's own by its identity, and dev-api
// answers the name of one it makes.
//
// Since the editable home (2026-11-26) it is no longer a button of its own on every row but an item
// behind each pull request's and issue's caret, run by home/run-action.ts for every widget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rowActions, needsOf } from '../row-actions.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const run = read('home/run-action.ts');
const data = read('home/home-data.ts');

test('every pull request and issue row offers "Start a workspace without an agent" behind its caret, never as a second button', () => {
  for (const kind of ['review', 'mine', 'issue']) {
    const actions = rowActions(kind, { number: 1, runs: [] });

    assert.notEqual(actions.primary.id, 'start-workspace', `${ kind }: not the row's button`);
    assert.equal(actions.menu.find((one) => one.id === 'start-workspace')?.label, 'Start a workspace without an agent', kind);
    assert.ok(!rowActions(kind, { number: 1, runs: [] }, { workspace: 'ws' }).menu.some((one) => one.id === 'start-workspace'), `${ kind }: not once there is one`);
  }
  assert.deepEqual(needsOf('start-workspace'), ['github'], 'it clones with the person\'s token, so the gate asks for it');
  for (const widget of ['PrListWidget', 'IssueListWidget']) {
    const text = read(`components/home/widgets/${ widget }.vue`);

    assert.match(text, /:row="row"/, `${ widget } hands over its row`);
    assert.doesNotMatch(text, /Start workspace/, `${ widget } draws no Start workspace button of its own`);
  }
});

test('it creates through ensureWorkspace with the row\'s repository and what the work is, and says the name dev-api answered', () => {
  const method = run.slice(run.indexOf("case 'start-workspace': {"), run.indexOf("case 'rerun':"));

  assert.match(run, /const repo = row\?\.repo \|\| homeRepo\(\);/);
  assert.match(method, /kind === 'issue' \? \{ base: `issue-\$\{ row\.number \}`, context: \{ issue: row\.number \} \} : prWork\(row\)/);
  assert.match(method, /const name = ctx\.workspace \|\| await ensureWorkspace\(store, base, row\.title \|\| '', repo, true, context, \{\}, \(answer\) => \{\n\s+asked\.line = answer\.line;\n\s+\}\);/);
  // One that waits for room says so, and is not announced as ready.
  assert.match(method, /if \(asked\.line\) \{\n\s+return startedAs\(\{ workspace: name, line: asked\.line \}, ''\);/);
  assert.match(method, /noteWorkspace\(\{/);
  assert.match(method, /announce\(`Workspace \$\{ name \} is ready, with no agent started\.`, name\)/);
  assert.doesNotMatch(method, /createWorkspace\(/);
  // A pull request's work is the fix of the issue it closes, else its own review.
  assert.match(data, /return pr\.issue \? \{ base: `issue-\$\{ pr\.issue\.number \}`, context: \{ issue: pr\.issue\.number \} \} : \{ base: `pr-\$\{ pr\.number \}`, context: \{ pr: pr\.number \} \};/);
});

test('every action that starts work asks the setup gate first, with why', () => {
  assert.match(run, /if \(\(ACTIONS as Record<string, \{ starts\?: boolean \}>\)\[id\]\?\.starts && !\(await requireSetup\(needsOf\(id\) as never, whyOf\(id, row\)\)\)\) \{\n\s+return \{ ok: false, cancelled: true \};/);
  assert.ok(run.indexOf('requireSetup(') < run.indexOf('switch (id)'), 'before anything runs');
});
