// The shared git store keeps every attached checkout's branches on every run (2026-12-08: lte-live and lte-jira, born
// attached, lost objects they borrowed when upstream deleted a branch and the store was cleaned up).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../seed/agent/git-store.sh');
const ENV = {
  ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1',
};
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { env: { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const whole = (cwd) => {
  try {
    git(cwd, 'fsck', '--connectivity-only', '--no-progress');

    return true;
  } catch {
    return false;
  }
};

/** An upstream with `main` and `topic`, its mirror, and a checkout made the way apps.ts makes one: born attached, on `topic`. */
function site() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-store-'));
  const seedRepo = path.join(root, 'seed');
  const upstream = path.join(root, 'upstream.git');
  const store = path.join(root, 'store');
  const mirror = path.join(store, 'git/dashboard.git');
  const work = path.join(root, 'ws-a/dashboard');

  fs.mkdirSync(seedRepo);
  git(seedRepo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seedRepo, 'a.txt'), 'a\n');
  git(seedRepo, 'add', '.');
  git(seedRepo, 'commit', '-q', '-m', 'a');
  git(seedRepo, 'checkout', '-q', '-b', 'topic');
  fs.writeFileSync(path.join(seedRepo, 'b.txt'), 'only on topic\n');
  git(seedRepo, 'add', '.');
  git(seedRepo, 'commit', '-q', '-m', 'b');
  execFileSync('git', ['clone', '-q', '--bare', seedRepo, upstream], { env: ENV });
  fs.mkdirSync(path.dirname(mirror), { recursive: true });
  execFileSync('git', ['clone', '-q', '--mirror', upstream, mirror], { env: ENV });

  fs.mkdirSync(path.join(work, '.git/objects/info'), { recursive: true });
  git(work, 'init', '-q');
  fs.writeFileSync(path.join(work, '.git/objects/info/alternates'), `${ mirror }/objects\n`);
  git(work, 'fetch', '--no-tags', '-q', mirror, '+refs/heads/*:refs/remotes/origin/*');
  git(work, 'checkout', '-q', '-f', '-B', 'topic', 'refs/remotes/origin/topic');

  return { root, upstream, store, mirror, work };
}

const run = (s) => execFileSync('/bin/sh', [SCRIPT, s.work], { env: { ...ENV, STORE: s.store, UPSTREAM: s.upstream }, encoding: 'utf8' });

test('a checkout born attached keeps what it borrowed when upstream deletes its branch and the store is pruned', () => {
  const s = site();

  try {
    assert.equal(git(s.work, 'count-objects', '-v').match(/^count: (\d+)/m)[1], '0', 'it borrows: no object of its own');
    const said = run(s);

    assert.match(said, /ws-a: already attached, its branches kept/);
    assert.equal(git(s.mirror, 'rev-parse', 'refs/workspaces/ws-a/heads/topic'), git(s.work, 'rev-parse', 'HEAD'));

    // Upstream deletes `topic`; the next daily run prunes it from the mirror's heads, and somebody prunes by hand.
    git(s.upstream, 'branch', '-D', 'topic');
    run(s);
    assert.throws(() => git(s.mirror, 'rev-parse', '--verify', '-q', 'refs/heads/topic'));
    git(s.mirror, 'gc', '-q', '--prune=now');
    assert.ok(whole(s.work), 'the checkout is whole: its branch is a ref the mirror holds');
    assert.equal(fs.readFileSync(path.join(s.work, 'b.txt'), 'utf8'), 'only on topic\n');
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test('the store never cleans itself up: set on every run, before the fetch that could start it', () => {
  const s = site();

  try {
    git(s.mirror, 'config', 'gc.auto', '6700');
    run(s);
    assert.equal(git(s.mirror, 'config', 'gc.auto'), '0');
    assert.equal(git(s.mirror, 'config', 'gc.pruneExpire'), 'never');
    assert.equal(git(s.mirror, 'config', 'maintenance.auto'), 'false');
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
  const source = fs.readFileSync(SCRIPT, 'utf8');

  assert.ok(source.indexOf('keep_everything\n    # --prune') > 0 && source.indexOf('keep_everything\n    # --prune') < source.indexOf('fetch --quiet --prune origin'), 'pinned before the upstream fetch');
});

test('a checkout that cannot be copied keeps its alternate: taking it off would lose what it reads', () => {
  const s = site();

  try {
    fs.rmSync(path.join(s.work, '.git/refs/remotes'), { recursive: true, force: true });
    fs.writeFileSync(path.join(s.work, '.git/refs/heads/broken'), `${ 'f'.repeat(40) }\n`);
    const said = run(s);

    assert.match(said, /ws-a: already attached, but its branches could not be copied into the mirror/);
    assert.ok(fs.readFileSync(path.join(s.work, '.git/objects/info/alternates'), 'utf8').includes(s.mirror));
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});
