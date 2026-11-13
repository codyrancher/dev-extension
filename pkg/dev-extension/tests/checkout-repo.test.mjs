// Which repository a workspace's checkout fetches its pull request from, and which repository a
// tree with no Installation is listed as.
//
// lte-pr-18 was made by the review automation for rancher/longhorn-ui-extension#18. The checkout
// script gave every checkout rancher/dashboard as `upstream` and fetched `pull/<n>/head` from it,
// and once the workspace was deleted its leftover tree was listed as rancher/dashboard - so the
// sidebar showed rancher/dashboard#18, "More no dapper", Merged in 2019. lte-pr-857
// (rancher/security-ui-exts) fetched rancher/dashboard's pull/857, which is an issue, and sat on
// main. These run the real script in a real shell against real repositories, with GitHub's URLs
// pointed at local ones by git's own `insteadOf`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  githubRepo, checkoutRepo, repoFromGitConfig, checkoutScript, rootScript,
} from '../workspace-provision.mjs';

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME:     'a',
  GIT_AUTHOR_EMAIL:    'a@b',
  GIT_COMMITTER_NAME:  'a',
  GIT_COMMITTER_EMAIL: 'a@b',
  GIT_CONFIG_NOSYSTEM: '1',
};

test('a GitHub remote is read as owner/name, whatever its spelling, and nothing else is', () => {
  assert.equal(githubRepo('https://github.com/rancher/longhorn-ui-extension'), 'rancher/longhorn-ui-extension');
  assert.equal(githubRepo('https://github.com/rancher/dashboard.git'), 'rancher/dashboard');
  assert.equal(githubRepo('https://github.com/rancher/dashboard/'), 'rancher/dashboard');
  assert.equal(githubRepo('https://someone:tok@github.com/rancher/security-ui-exts.git'), 'rancher/security-ui-exts');
  assert.equal(githubRepo('git@github.com:codyrancher/dashboard.git'), 'codyrancher/dashboard');
  assert.equal(githubRepo('ssh://git@github.com/owner/some.name.git'), 'owner/some.name');
  assert.equal(githubRepo('/workspaces/.store/git/dashboard.git'), '');
  assert.equal(githubRepo('https://gitlab.com/rancher/dashboard'), '');
  assert.equal(githubRepo('https://github.com/rancher'), '');
  assert.equal(githubRepo(''), '');
});

test('the repository is origin, unless upstream is the same name under another owner', () => {
  // rancher/dashboard's layout: the fork as origin.
  assert.equal(checkoutRepo('codyrancher/dashboard', 'rancher/dashboard'), 'rancher/dashboard');
  // A fresh clone of anything, and one this script has set up since.
  assert.equal(checkoutRepo('rancher/security-ui-exts', ''), 'rancher/security-ui-exts');
  assert.equal(checkoutRepo('rancher/security-ui-exts', 'rancher/security-ui-exts'), 'rancher/security-ui-exts');
  // What the old script left: another repository's checkout with rancher/dashboard as upstream.
  assert.equal(checkoutRepo('rancher/security-ui-exts', 'rancher/dashboard'), 'rancher/security-ui-exts');
  assert.equal(checkoutRepo('rancher/longhorn-ui-extension', 'rancher/dashboard'), 'rancher/longhorn-ui-extension');
  // No origin to read is no answer: not upstream, which may be the old script's guess.
  assert.equal(checkoutRepo('', 'rancher/dashboard'), '');
});

test('a tree is listed as the repository its own .git/config was cloned from', () => {
  // lte-pr-18's, as the deleted workspace left it on the disk.
  assert.equal(repoFromGitConfig([
    '[core]',
    '\trepositoryformatversion = 0',
    '\tbare = false',
    '[remote "origin"]',
    '\turl = https://github.com/rancher/longhorn-ui-extension',
    '\tfetch = +refs/heads/*:refs/remotes/origin/*',
  ].join('\n')), 'rancher/longhorn-ui-extension');

  // lte-pr-857's, set up by the old script.
  assert.equal(repoFromGitConfig([
    '[remote "origin"]', '\turl = https://github.com/rancher/security-ui-exts',
    '[remote "upstream"]', '\turl = https://github.com/rancher/dashboard.git',
    '[branch "main"]', '\tremote = origin',
  ].join('\n')), 'rancher/security-ui-exts');

  // A rancher/dashboard workspace.
  assert.equal(repoFromGitConfig([
    '[remote "upstream"]', '\turl = https://github.com/rancher/dashboard',
    '[remote "origin"]', '\turl = https://github.com/codyrancher/dashboard.git',
  ].join('\n')), 'rancher/dashboard');

  // Nothing to say: the caller's default stands.
  assert.equal(repoFromGitConfig('[core]\n\tbare = false\n'), '');
  assert.equal(repoFromGitConfig(''), '');
  assert.equal(repoFromGitConfig('[remote "origin"]\n\turl = /workspaces/.store/git/dashboard.git\n'), '');
});

/* ── The real checkout script ──────────────────────────────────────────────────────────────── */

const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, stdio: 'pipe', encoding: 'utf8' }).trim();

/**
 * A node with "GitHub" on it: bare repositories at <far>/<owner>/<name>.git, each with a commit
 * on main and a pull request's head at refs/pull/<n>/head whose message says whose it is.
 */
function github(root, pulls) {
  const far = path.join(root, 'github');

  for (const [repo, numbers] of Object.entries(pulls)) {
    const work = path.join(root, 'src', repo);
    const bare = path.join(far, `${ repo }.git`);

    fs.mkdirSync(work, { recursive: true });
    git(work, 'init', '-q', '-b', 'main');
    git(work, 'commit', '-q', '--allow-empty', '-m', `${ repo } main`);
    for (const n of numbers) {
      git(work, 'checkout', '-q', '-b', `pr${ n }`, 'main');
      git(work, 'commit', '-q', '--allow-empty', '-m', `${ repo }#${ n }`);
      git(work, 'checkout', '-q', 'main');
    }
    fs.mkdirSync(path.dirname(bare), { recursive: true });
    git(root, 'clone', '-q', '--bare', work, bare);
    for (const n of numbers) {
      git(bare, 'update-ref', `refs/pull/${ n }/head`, `refs/heads/pr${ n }`);
    }
  }

  return far;
}

/** A workspace tree whose checkout the pod cloned from `origin`, with `shape` applied after. */
function tree(root, far, origin, shape = () => {}) {
  const ws = path.join(root, 'ws');
  const checkout = path.join(ws, 'dashboard');

  fs.mkdirSync(path.join(ws, 'node_modules', 'playwright-core'), { recursive: true });
  fs.mkdirSync(checkout, { recursive: true });
  git(checkout, 'init', '-q', '-b', 'main');
  // "GitHub" is the local one, for this checkout only; the remotes keep their GitHub URLs.
  git(checkout, 'config', `url.file://${ far }/.insteadOf`, 'https://github.com/');
  if (origin) {
    git(checkout, 'remote', 'add', 'origin', origin);
    git(checkout, 'fetch', '-q', 'origin', 'main');
    git(checkout, 'checkout', '-q', '-f', '-B', 'main', 'FETCH_HEAD');
  }
  shape((...args) => git(checkout, ...args));

  return { ws, checkout };
}

function provision(ws, options) {
  return execFileSync('bash', ['-c', rootScript(ws, checkoutScript(options))], {
    env: { ...ENV, HOME: path.dirname(ws) }, encoding: 'utf8', stdio: 'pipe',
  });
}

function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'checkout-repo-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  return root;
}

const PULLS = {
  'rancher/dashboard':             [18, 857],
  'rancher/longhorn-ui-extension': [18],
  'rancher/security-ui-exts':      [857],
};

test('another repository\'s review fetches its pull request from that repository, not rancher/dashboard', (t) => {
  const root = scratch(t);
  const far = github(root, PULLS);
  const { ws, checkout } = tree(root, far, 'https://github.com/rancher/longhorn-ui-extension');

  const out = provision(ws, { pr: 18 });

  assert.match(out, /CHECKOUT-OK/);
  assert.doesNotMatch(out, /CHECKOUT-PENDING/);
  assert.equal(git(checkout, 'config', '--get', 'remote.upstream.url'), 'https://github.com/rancher/longhorn-ui-extension.git');
  assert.equal(git(checkout, 'config', '--get', 'remote.origin.url'), 'https://github.com/rancher/longhorn-ui-extension', 'no fork made up for it');
  assert.equal(git(checkout, 'rev-parse', '--abbrev-ref', 'HEAD'), 'pr-18');
  assert.equal(git(checkout, 'log', '-1', '--format=%s'), 'rancher/longhorn-ui-extension#18', 'not rancher/dashboard#18');
  assert.equal(fs.readFileSync(path.join(ws, '.pr-checkout'), 'utf8').trim(), '18');
});

test('a checkout the old script set up is mended: its rancher/dashboard upstream is pointed at its own repository', (t) => {
  const root = scratch(t);
  const far = github(root, PULLS);
  const { ws, checkout } = tree(root, far, 'https://github.com/rancher/security-ui-exts', (g) => {
    g('remote', 'add', 'upstream', 'https://github.com/rancher/dashboard.git');
  });

  // Read off the clone, as the dashboard's own preparation runs it ...
  assert.match(provision(ws, { pr: 857 }), /CHECKOUT-OK/);
  assert.equal(git(checkout, 'config', '--get', 'remote.upstream.url'), 'https://github.com/rancher/security-ui-exts.git');
  assert.equal(git(checkout, 'log', '-1', '--format=%s'), 'rancher/security-ui-exts#857');
});

test('the Installation\'s repository, when dev-api passes it, is the one upstream names', (t) => {
  const root = scratch(t);
  const far = github(root, PULLS);
  const { ws, checkout } = tree(root, far, 'https://github.com/rancher/security-ui-exts', (g) => {
    g('remote', 'add', 'upstream', 'https://github.com/rancher/dashboard.git');
  });

  assert.match(provision(ws, { pr: 857, repo: 'rancher/security-ui-exts' }), /CHECKOUT-OK/);
  assert.equal(git(checkout, 'config', '--get', 'remote.upstream.url'), 'https://github.com/rancher/security-ui-exts.git');
  assert.equal(git(checkout, 'log', '-1', '--format=%s'), 'rancher/security-ui-exts#857');

  // Something that is not owner/name never reaches the shell.
  assert.doesNotMatch(checkoutScript({ pr: 1, repo: "x'; rm -rf / #" }), /rm -rf/);
});

test('rancher/dashboard keeps its layout: the fork as origin, rancher/dashboard as upstream, the PR from upstream', (t) => {
  const root = scratch(t);
  const far = github(root, PULLS);
  const { ws, checkout } = tree(root, far, 'https://github.com/rancher/dashboard');

  assert.match(provision(ws, { pr: 18, fork: 'someone' }), /CHECKOUT-OK/);
  assert.equal(git(checkout, 'config', '--get', 'remote.origin.url'), 'https://github.com/someone/dashboard.git');
  assert.equal(git(checkout, 'config', '--get', 'remote.upstream.url'), 'https://github.com/rancher/dashboard');
  assert.equal(git(checkout, 'log', '-1', '--format=%s'), 'rancher/dashboard#18');

  // And run again on it, nothing moves.
  provision(ws, { pr: 18, fork: 'someone' });
  assert.equal(git(checkout, 'config', '--get', 'remote.origin.url'), 'https://github.com/someone/dashboard.git');
  assert.equal(git(checkout, 'config', '--get', 'remote.upstream.url'), 'https://github.com/rancher/dashboard');
});

test('a checkout with nothing on GitHub to read is not given rancher/dashboard', (t) => {
  const root = scratch(t);
  const far = github(root, PULLS);
  const { ws, checkout } = tree(root, far, '');

  const out = provision(ws, { pr: 18 });

  assert.match(out, /CHECKOUT-PENDING/, 'tried again on the next run');
  assert.equal(git(checkout, 'remote'), '', 'no upstream guessed at');
  assert.equal(fs.existsSync(path.join(ws, '.pr-checkout')), false);
});

/* ── dev-api's side ─────────────────────────────────────────────────────────────────────────── */

const server = fs.readFileSync(new URL('../dev-api/server.mjs', import.meta.url), 'utf8');

function slice(signature) {
  const start = server.indexOf(signature);
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ signature }`);

  return server.slice(start, end + 2);
}

test('dev-api lists a tree with no Installation as the repository it is a checkout of', (t) => {
  const root = scratch(t);
  const treeRepo = new Function('fs', 'path', 'WORKSPACES_ROOT', 'REPO_NAME', 'repoFromGitConfig', `${ slice('function treeRepo(') }\nreturn treeRepo;`)(
    fs, path, root, /^[\w.-]+\/[\w.-]+$/, repoFromGitConfig,
  );
  const config = (name, text) => {
    fs.mkdirSync(path.join(root, name, 'dashboard', '.git'), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'dashboard', '.git', 'config'), text);
  };

  config('lte-pr-18', '[remote "origin"]\n\turl = https://github.com/rancher/longhorn-ui-extension\n');
  assert.equal(treeRepo('lte-pr-18'), 'rancher/longhorn-ui-extension');

  fs.mkdirSync(path.join(root, 'lte-issue-1'));
  assert.equal(treeRepo('lte-issue-1'), '', 'no checkout: the caller\'s default');

  fs.mkdirSync(path.join(root, 'linked', 'dashboard', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'elsewhere'), '[remote "origin"]\n\turl = https://github.com/a/b\n');
  fs.symlinkSync(path.join(root, 'elsewhere'), path.join(root, 'linked', 'dashboard', '.git', 'config'));
  assert.equal(treeRepo('linked'), '', 'a link in place of the config is not followed');

  // Both places that list a tree with nothing else behind it ask it, rather than say rancher/dashboard.
  assert.match(slice('async function workspacesForStatus('), /repo: treeRepo\(name\) \|\| DEFAULT_REPO/);
  assert.match(slice('async function reconcileRegistrar('), /\|\| \(inst \? '' : treeRepo\(name\)\)/);
});

test('dev-api\'s own preparation passes the Installation\'s repository to the checkout', () => {
  const prepare = slice('async function prepareReviewWorkspace(');

  assert.match(prepare, /spec\?\.values\?\.repo/);
  assert.match(prepare, /checkoutScript\(\{[^}]*\brepo,/);
});
