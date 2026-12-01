// The person's own work on their own pull request (2026-12-01): its fix workspace, or a developer workspace checked
// out on its branch - never a review of it (rancher/dashboard#19996's Fix checks made lte-pr-19996, an "Agent review").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { branchWorkspaceName, ownPrPlace, ownPrPlaceOf } from '../own-pr-workspace.mjs';
import { identityAsked } from '../workspace-identity.mjs';
import { setupRequest } from '../dev-api/workspace-setup.mjs';
import { checkoutScript, rootScript } from '../workspace-provision.mjs';

test('a branch of Dev\'s own fix goes to that issue\'s fix workspace, which Dev links by the branch', () => {
  assert.deepEqual(ownPrPlace({ headRef: 'issue-19972', headRepo: 'octo-me/dashboard' }), {
    name: 'issue-19972', context: { issue: 19972 }, branch: 'issue-19972', branchRepo: 'octo-me/dashboard',
  });
  assert.equal(ownPrPlace({ headRef: 'issue-19972-v2' }).name, 'issue-19972');
});

test('any other branch: a developer workspace named for it, and never read as a review, a fix or a bug', () => {
  const place = ownPrPlace({ headRef: 'remove-gitreporestrictions', headRepo: 'octo-me/dashboard' });

  assert.deepEqual(place, {
    name: 'remove-gitreporestrictions', context: {}, role: 'developer', branch: 'remove-gitreporestrictions', branchRepo: 'octo-me/dashboard',
  });
  assert.equal(identityAsked(place.name, place.context).kind, 'other', 'its role makes it a fix (isFixWorkspace)');
  assert.deepEqual(['fix/pr-12-thing', 'Feature/Issue-7_x', 'sure-1234', 'lte-old', `a${ '-b'.repeat(40) }`].map(branchWorkspaceName), [
    'fix-pr12-thing', 'feature-issue7-x', 'sure1234', 'old', `a${ '-b'.repeat(17) }`,
  ]);
  for (const name of ['fix-pr12-thing', 'feature-issue7-x', 'sure1234']) {
    assert.equal(identityAsked(name, {}).kind, 'other', name);
  }
  assert.equal(ownPrPlace({ headRef: '' }), null, 'no branch read: the caller keeps its review workspace');
  assert.equal(ownPrPlace(null), null);
});

test('read from the store\'s shape, and only for the person\'s own pull request', () => {
  // GET /github/items/rancher/dashboard/19996 as Dev's store answered it: the head and the author under detail.meta.
  const item = { detail: { meta: { author: 'Octo-Me', headRef: 'remove-gitreporestrictions', headRepo: 'octo-me/dashboard' }, reviews: [] } };

  assert.equal(ownPrPlaceOf(item, 'octo-me').name, 'remove-gitreporestrictions');
  assert.equal(ownPrPlaceOf(item, 'someone-else'), null, 'somebody else\'s is reviewed, in pr-<n>');
  assert.equal(ownPrPlaceOf({ detail: { author: 'octo-me', headRef: 'x' } }, 'octo-me'), null, 'not the shape: nothing guessed');
  assert.equal(ownPrPlaceOf(null, 'octo-me'), null);
  assert.equal(ownPrPlaceOf(item, ''), null, 'no login read: not known to be theirs');
});

test('dev-api takes a branch and its repository, and refuses what a checkout script should never name', () => {
  assert.deepEqual(setupRequest({ name: 'remove-x', branch: 'feature/remove-x', branchRepo: 'octo-me/dashboard' }).branch, 'feature/remove-x');
  assert.equal(setupRequest({ name: 'remove-x', branch: 'remove-x' }).branchRepo, '');
  assert.equal('branch' in setupRequest({ name: 'pr-1' }), false, 'nothing said, nothing kept');
  for (const bad of ['-x', 'a..b', 'a b', "it's", 'a$(b)', 'a/', 'a.lock', 'a//b', `${ 'x'.repeat(201) }`]) {
    assert.throws(() => setupRequest({ name: 'w', branch: bad }), /is not a branch name/, bad);
  }
  assert.throws(() => setupRequest({ name: 'w', branch: 'b', branchRepo: 'not a repo' }), /is not a repository/);
});

// ── The real checkout script, in a real shell, against local "GitHub" repositories ──

const ENV = {
  ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b', GIT_CONFIG_NOSYSTEM: '1',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, stdio: 'pipe', encoding: 'utf8' }).trim();

/** rancher/dashboard with main, and the person's fork with their branch on it. */
function rig(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'own-pr-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const far = path.join(root, 'github');
  const work = path.join(root, 'src');

  fs.mkdirSync(work, { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'commit', '-q', '--allow-empty', '-m', 'main');
  git(work, 'checkout', '-q', '-b', 'remove-x');
  git(work, 'commit', '-q', '--allow-empty', '-m', 'the person\'s change');
  git(work, 'checkout', '-q', 'main');
  for (const repo of ['rancher/dashboard', 'octo-me/dashboard']) {
    fs.mkdirSync(path.join(far, path.dirname(repo)), { recursive: true });
    git(root, 'clone', '-q', '--bare', work, path.join(far, `${ repo }.git`));
  }
  git(path.join(far, 'rancher/dashboard.git'), 'branch', '-D', 'remove-x');
  // The pod's clone: rancher/dashboard's main, on main.
  const ws = path.join(root, 'ws');
  const checkout = path.join(ws, 'dashboard');

  fs.mkdirSync(path.join(ws, 'node_modules', 'playwright-core'), { recursive: true });
  fs.mkdirSync(checkout, { recursive: true });
  git(checkout, 'init', '-q', '-b', 'main');
  git(checkout, 'config', `url.file://${ far }/.insteadOf`, 'https://github.com/');
  git(checkout, 'remote', 'add', 'origin', 'https://github.com/rancher/dashboard');
  git(checkout, 'fetch', '-q', 'origin', 'main');
  git(checkout, 'checkout', '-q', '-f', '-B', 'main', 'FETCH_HEAD');

  return { ws, checkout };
}

const provision = (ws, options) => execFileSync('bash', ['-c', rootScript(ws, checkoutScript(options))], {
  env: { ...ENV, HOME: path.dirname(ws) }, encoding: 'utf8', stdio: 'pipe',
});

test('a workspace made for a branch is checked out on it, tracking the fork that holds it, so a push updates the pull request', (t) => {
  const { ws, checkout } = rig(t);
  const options = {
    fork: 'octo-me', repo: 'rancher/dashboard', branch: 'remove-x', branchRepo: 'octo-me/dashboard',
  };
  const out = provision(ws, options);

  assert.match(out, /CHECKOUT-OK/);
  assert.doesNotMatch(out, /CHECKOUT-PENDING/);
  assert.equal(git(checkout, 'rev-parse', '--abbrev-ref', 'HEAD'), 'remove-x');
  assert.equal(git(checkout, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/remove-x');
  assert.equal(git(checkout, 'config', '--get', 'remote.origin.url'), 'https://github.com/octo-me/dashboard.git', 'the fork is origin');
  assert.equal(git(checkout, 'log', '-1', '--format=%s'), 'the person\'s change');
  assert.equal(fs.readFileSync(path.join(ws, '.branch-checkout'), 'utf8').trim(), 'remove-x');
  // Once: work started in it is the person's; the checkout leaves it alone after.
  git(checkout, 'checkout', '-q', 'main');
  assert.match(provision(ws, options), /CHECKOUT-OK/);
  assert.equal(git(checkout, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
});

test('a branch in the repository itself (no fork) is fetched from there; a pull request\'s checkout wins over a branch', (t) => {
  const { ws, checkout } = rig(t);

  git(path.join(path.dirname(ws), 'github', 'rancher/dashboard.git'), 'fetch', '-q', path.join(path.dirname(ws), 'src'), 'remove-x:remove-x');
  const out = provision(ws, { repo: 'rancher/dashboard', branch: 'remove-x', branchRepo: 'rancher/dashboard' });

  assert.match(out, /CHECKOUT-OK/);
  assert.equal(git(checkout, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/remove-x');
  assert.doesNotMatch(checkoutScript({ pr: 5, branch: 'remove-x' }), /branch-checkout/, 'a review\'s pull/<n>/head is what it reads');
  assert.doesNotMatch(checkoutScript({ branch: "x'; rm -rf /" }), /rm -rf/, 'a name the request would refuse is not written either');
});
