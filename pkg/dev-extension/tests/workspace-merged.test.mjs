// My Work suggests deleting a workspace once its pull request is merged, before everything else (the person, 2026-12-24),
// and the delete says first what the workspace holds that GitHub does not (workspace-holds.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { workspaceItems, workOver, nextUp, nextUpRowActions } from '../next-up.mjs';
import { nextUpTone } from '../next-up-tone.mjs';
import { nextUpKindOf } from '../next-up-filter.mjs';
import { CLEANUP_RANK, workbenchOrder, workbenchRank, workbenchSections } from '../workbench-order.mjs';
import { ATTENTION_RANK, STAGE_LABELS } from '../stage-derive.mjs';
import { actionButton, OWN_PR_TASKS, REVIEW_PR_TASKS } from '../action-registry.mjs';
import { queueFacts } from '../stage-facts.mjs';
import { deleteQuestionWith, holdsOf, holdsScript, onlyHere } from '../workspace-holds.mjs';

const run = promisify(execFile);
const widget = fs.readFileSync(new URL('../components/home/widgets/NextUpWidget.vue', import.meta.url), 'utf8');

/** One of the widget's own methods, with what it reads from its module handed in. */
function method(head, globals) {
  const at = widget.indexOf(`    ${ head } {\n`);
  const body = widget.slice(widget.indexOf('{\n', at) + 2, widget.indexOf('\n    },\n', at));

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(globals), `return function(${ /\(([^)]*)\)/.exec(head)[1] }) {${ body }}`)(...Object.values(globals));
}
const status = (extra = {}) => ({
  kind: 'fix', stage: 'merged', stageLabel: STAGE_LABELS.merged, tone: 'green', label: '', pr: 12, title: 'Sort the nodes', agent: 'idle', othersAt: Date.parse('2026-12-20T10:00:00Z'), readAt: Date.now(), links: [], ...extra,
});
const itemsOf = (one, { conversations = [], row = {} } = {}) => workspaceItems({
  statuses: { 'lte-issue-7': one }, workspaces: [{ name: 'lte-issue-7', repo: 'octo-org/app', createdAt: '2026-12-01T10:00:00Z', ...row }], conversations,
});
const suggested = (...args) => itemsOf(...args).some((i) => i.task === 'workspace-merged');

// ── Which workspaces ──

test('a merged pull request\'s workspace is suggested, the person\'s own fix and a review alike', () => {
  assert.equal(suggested(status()), true);
  assert.equal(suggested(status({ kind: 'review' })), true);
});

test('not one approved, still open, closed without merging, with no pull request, or about nothing', () => {
  for (const [why, extra] of Object.entries({
    approved: { stage: 'approved' }, 'an approved review': { kind: 'review', stage: 'approved' }, open: { stage: 'review' }, closed: { stageLabel: 'Closed', tone: 'muted' }, 'no pull request': { pr: 0 }, 'not work': { kind: 'other' }, 'a bug': { kind: 'jira', stage: 'bug-done' },
  })) {
    assert.equal(suggested(status(extra)), false, why);
  }
  assert.equal(workOver(null), false);
});

test('not while an agent works or asks in it, nor once it is being removed', () => {
  assert.equal(suggested(status({ agent: 'working' })), false);
  assert.equal(suggested(status({ agent: 'input' })), false);
  for (const state of ['working', 'input']) {
    assert.equal(suggested(status(), { conversations: [{ id: 'c', workspace: 'lte-issue-7', state }] }), false, state);
  }
  assert.equal(suggested(status(), { conversations: [{ id: 'c', workspace: 'lte-issue-7', state: 'idle' }] }), true);
  assert.equal(suggested(status(), { row: { state: 'removing' } }), false);
});

// ── Where it is, and what puts it away ──

test('first of everything, an agent asking included, in a section of its own', () => {
  const [merged] = itemsOf(status());
  const asking = { key: 'c', subject: 'c', task: 'agent-question', cls: 'work', at: '', changedAt: '', data: {} };
  const rankOf = (i) => workbenchRank(nextUpTone(i).tone, i === merged ? ATTENTION_RANK.done : 0, i.task);

  assert.equal(nextUp([asking, merged]).items[0].task, 'workspace-merged');
  assert.deepEqual(workbenchOrder([asking, merged], rankOf).map((i) => i.task), ['workspace-merged', 'agent-question']);
  assert.deepEqual(workbenchSections([asking, merged], rankOf).map((s) => s.id), ['cleanup', 'asking']);
  assert.equal(rankOf(merged), CLEANUP_RANK);
  assert.equal(nextUpTone(merged).tone, 'done');
  assert.equal(nextUpKindOf(merged, { statuses: { 'lte-issue-7': status() } }), 'development', 'under its own tab as well as All');
});

test('its card never takes the place of one about the pull request itself', () => {
  const [merged] = itemsOf(status());
  const discussion = { ...merged, key: 'd', subject: 'octo-org/app#12', task: 'discussion-done', data: { discussion: { results: [] } } };

  assert.deepEqual(nextUp([merged, discussion]).items.map((i) => i.task).sort(), ['discussion-done', 'workspace-merged']);
});

test('Snooze, Done, its rule turned off, and the delete itself each take it away', () => {
  const [merged] = itemsOf(status());
  const left = (options) => nextUp([merged], options).items.length;

  assert.equal(left({}), 1);
  assert.equal(left({ hideRules: ['workspace-merged'] }), 0);
  assert.equal(left({ snoozed: { [merged.key]: new Date(Date.now() + 60_000).toISOString() } }), 0);
  assert.equal(left({ done: { [merged.key]: new Date().toISOString() } }), 0);
  assert.equal(left({ finished: [{ detail: { task: 'workspace-deleted', workspace: 'lte-issue-7' }, at: Date.now() }] }), 0);
  assert.equal(left({ finished: [{ detail: { task: 'workspace-deleted', workspace: 'lte-issue-8' }, at: Date.now() }] }), 1, 'another workspace\'s');
  // With nobody else ever heard on it, a Done still holds: it is dated by the workspace, not by the last read.
  const [quiet] = itemsOf(status({ othersAt: 0 }));

  assert.equal(quiet.changedAt, '2026-12-01T10:00:00Z');
});

test('its button deletes, its workspace one row away in the menu', () => {
  const [merged] = itemsOf(status());
  const { primary, menu } = nextUpRowActions(merged);
  const button = actionButton('next-workspace-merged', { offered: [{ id: 'delete-workspace', host: '__primary', label: primary.label }], face: 'delete-workspace' });

  assert.deepEqual([primary.id, primary.rule, primary.label, primary.starts], ['delete-workspace', 'delete', 'Delete workspace…', undefined]);
  assert.deepEqual([button.face.label, button.face.own, button.items.length], ['Delete workspace…', true, 1]);
  // With everything a start needs filled in: a merged pull request is not reviewed again.
  const vars = Object.fromEntries(['workspace', 'title', 'repo', 'pr', 'prNumber', 'prUrl', 'subject', 'context', 'contextClause', 'step'].map((name) => [name, 'x']));
  const facts = method('factsFor(item)', { queueFacts, OWN_PR_TASKS, REVIEW_PR_TASKS, OWN_TASKS: new Set(), REVIEW_TASKS: new Set() }).call({ prOf: () => null }, merged);

  assert.deepEqual(actionButton('next-workspace-merged', { vars, facts, offered: ['delete-workspace'], face: 'delete-workspace' }).items.map((i) => i.id), ['delete-workspace']);
  assert.equal(menu[0].id, 'open-workspace');
  assert.ok(menu.some((m) => m.id === 'done'));
});

// ── What it would lose, read by the script itself in a real checkout ──

const ME = 'dev@example.test';
let dir;
let ws;
let env;
const git = (cwd, ...args) => run('git', args, { cwd, env });
const commit = async(cwd, name, email = ME) => {
  fs.writeFileSync(path.join(cwd, name), name);
  await git(cwd, 'add', name);
  await git(cwd, '-c', `user.email=${ email }`, '-c', 'user.name=x', 'commit', '-qm', name);
};
const holds = async(about = { repo: 'octo-org/app', pr: 12 }) => holdsOf((await run('bash', ['-c', `WS=${ ws }\n${ holdsScript(about) }`], { env })).stdout);

before(async() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holds-'));
  ws = path.join(dir, 'ws');
  // github.com is a directory here, so the script's own URL is read and nothing leaves the machine.
  env = {
    ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${ dir }/github/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/',
  };
  const upstream = path.join(dir, 'github/octo-org/app.git');
  const fork = path.join(dir, 'github/dev/app.git');
  const co = path.join(ws, 'dashboard');

  await run('git', ['init', '-q', '--bare', '-b', 'main', upstream], { env });
  await run('git', ['init', '-q', '--bare', '-b', 'main', fork], { env });
  await run('git', ['init', '-q', '-b', 'main', co], { env });
  await git(co, 'config', 'user.email', ME);
  await git(co, 'config', 'user.name', 'x');
  await git(co, 'remote', 'add', 'upstream', 'https://github.com/octo-org/app.git');
  await git(co, 'remote', 'add', 'origin', 'https://github.com/dev/app.git');
  await commit(co, 'base');
  await git(co, 'push', '-q', 'upstream', 'main');
  // The merged pull request: its branch deleted from the fork after the merge, its head kept by GitHub.
  await git(co, 'checkout', '-qb', 'fix-nodes');
  await commit(co, 'fix');
  await git(co, 'push', '-q', 'upstream', 'fix-nodes:refs/pull/12/head');
  // Somebody else's branch, fetched to look at and on no remote of this checkout.
  await git(co, 'checkout', '-qb', 'theirs', 'main');
  await commit(co, 'their-work', 'other@example.test');
  await git(co, 'checkout', '-q', 'fix-nodes');
});

after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('all of it on GitHub: the merged branch, though its own was deleted, and somebody else\'s fetched to look at', async() => {
  assert.deepEqual(await holds(), { known: true, changed: 0, stashed: 0, ahead: [] });
  assert.deepEqual((await holds({})).ahead, [{ branch: 'fix-nodes', commits: 1 }], 'the pull request\'s head is what says so');
});

test('a second branch never pushed is found, then a pushed one is not, even when this checkout did not fetch since', async() => {
  const co = path.join(ws, 'dashboard');

  await git(co, 'checkout', '-qb', 'color-tool', 'main');
  await commit(co, 'tool-1');
  await commit(co, 'tool-2');
  assert.deepEqual((await holds()).ahead, [{ branch: 'color-tool', commits: 2 }]);
  // Pushed by address, which updates no remote branch here: only asking GitHub knows.
  await git(co, 'push', '-q', 'https://github.com/dev/app.git', 'color-tool~1:refs/heads/color-tool');
  assert.deepEqual((await holds()).ahead, [{ branch: 'color-tool', commits: 1 }], 'what the last push left out');
  // A remote branch whose commit is missing here stops `--not --remotes` (seen on a real one): still read.
  fs.mkdirSync(path.join(co, '.git/refs/remotes/upstream'), { recursive: true });
  fs.writeFileSync(path.join(co, '.git/refs/remotes/upstream/broken'), `${ 'ab'.repeat(20) }\n`);
  const broken = await holds();

  assert.deepEqual([broken.known, broken.ahead], [true, [{ branch: 'color-tool', commits: 1 }]]);
});

test('files never committed and stashes count, and the checkout is left as it was', async() => {
  const co = path.join(ws, 'dashboard');

  fs.writeFileSync(path.join(co, 'base'), 'stashed');
  await git(co, 'stash', '-q');
  fs.writeFileSync(path.join(co, 'base'), 'changed');
  fs.writeFileSync(path.join(co, 'new'), 'new');
  const was = (await git(co, 'status', '--porcelain')).stdout;
  const found = await holds();

  assert.deepEqual([found.known, found.changed, found.stashed], [true, 2, 1]);
  assert.equal((await git(co, 'status', '--porcelain')).stdout, was);
});

test('no checkout, or an answer cut short, is not known, never clean', async() => {
  const out = (await run('bash', ['-c', `WS=${ dir }/none\n${ holdsScript({ repo: 'octo-org/app', pr: 12 }) }`], { env })).stdout;

  assert.equal(holdsOf(out).known, false);
  assert.equal(holdsOf('').known, false);
  assert.equal(holdsOf('@@CHANGED 0\n@@STASHED 0\n').known, false);
});

test('only a repository and a number reach the script', () => {
  for (const about of [{ repo: 'a/b; rm -rf /', pr: 1 }, { repo: 'a/b', pr: '1; id' }, { repo: '$(id)/x', pr: 1 }, { repo: 'a/b', pr: 0 }]) {
    assert.doesNotMatch(holdsScript(about), /refs\/pull|rm -rf \/;|\$\(id\)/, JSON.stringify(about));
  }
});

// ── What the question says ──

test('the question says what would be lost, by branch, and says when it could not be checked', () => {
  const clean = { known: true, changed: 0, stashed: 0, ahead: [] };
  const both = { known: true, changed: 1, stashed: 2, ahead: [{ branch: 'color-tool', commits: 7 }, { branch: 'primitives', commits: 1 }] };

  assert.equal(onlyHere(both), '7 commits on color-tool, 1 commit on primitives, 1 uncommitted file and 2 stashes');
  assert.deepEqual(deleteQuestionWith('Fix #7', clean), {
    title: 'Delete the workspace “Fix #7”?', message: 'All its work is on GitHub. The PR and the conversations\' transcripts stay.', confirmLabel: 'Delete', danger: true,
  });
  const lost = deleteQuestionWith('Fix #7', both);

  assert.match(lost.message, /^Deleting it loses work that is not on GitHub: 7 commits on color-tool, /);
  assert.equal(lost.confirmLabel, 'Delete anyway');
  // Something found before the read stopped is said all the same.
  assert.match(deleteQuestionWith('Fix #7', { ...both, known: false }).message, /^Deleting it loses work/);
  assert.match(deleteQuestionWith('Fix #7', { ...clean, known: false }).message, /^It could not be checked/);
  assert.match(deleteQuestionWith('Fix #7', null).message, /^It could not be checked/);
});
