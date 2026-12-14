// Multi-user P1.9b (S5, S8): a workspace's pods, its tools and a preview mount their own tree, never the trees root.
//
// Before P1.9b every workspace and tool pod mounted /var/lib/rancher/dev-workspaces whole, so a shell in one person's
// workspace could read every other person's tree. Now each mounts its own `<tree>`, the package caches and the node
// store's objects read-only, and a preview mounts only the build it serves. The uid 1000 workspace template renders
// only once a release names a workspace image (P1.12b ships with it), so the root template is checked to be as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  appsFromSource, renderApp, renderTool, podOf, containersOf, RELEASED, TREES_ROOT,
} from './multiuser-p1-templates.mjs';
import { treeVolumesObjects } from '../dev-api/tree-volumes.mjs';

const APPS = appsFromSource();
const CACHES = ['yarn', 'npm', 'cypress', 'playwright'];
const OBJECTS = `${ TREES_ROOT }/.store/git/dashboard.git/objects`;
const STORE = `${ TREES_ROOT }/.store/git/dashboard.git`;

/** Every hostPath a pod mounts, with each container that mounts it and whether that mount is read-only. */
function hostMounts(pod) {
  const paths = Object.fromEntries(pod.volumes.filter((v) => v.hostPath).map((v) => [v.name, v.hostPath.path]));

  return containersOf(pod).flatMap((c) => (c.volumeMounts || []).filter((m) => m.name in paths).map((m) => ({
    container: c.name, path: paths[m.name], subPath: m.subPath || '', mountPath: m.mountPath, readOnly: !!m.readOnly,
  })));
}

/** What a pod of `tree` may mount under the trees root: its tree, the caches, and the store's objects read-only. */
function assertTreeOnly(pod, tree, what, { storeIn = [] } = {}) {
  const allowed = new Set([`${ TREES_ROOT }/${ tree }`, ...CACHES.map((c) => `${ TREES_ROOT }/.shared/${ c }`), OBJECTS]);

  for (const m of hostMounts(pod)) {
    assert.notEqual(m.path.replace(/\/+$/, ''), TREES_ROOT, `${ what }: ${ m.container } mounts the whole trees root`);
    if (!m.path.startsWith(`${ TREES_ROOT }/`)) {
      continue;
    }
    if (m.path === STORE) {
      // The store whole lists every workspace's refs: only tree-owner, which nothing can exec into, mounts it.
      assert.ok(storeIn.includes(m.container), `${ what }: ${ m.container } mounts the whole store`);
      assert.ok(m.readOnly, `${ what }: ${ m.container } mounts the store writable`);
      continue;
    }
    assert.ok(allowed.has(m.path), `${ what }: ${ m.container } mounts ${ m.path }`);
    if (m.path === OBJECTS) {
      assert.ok(m.readOnly, `${ what }: ${ m.container } mounts the store's objects writable`);
    }
  }
}

test('the uid 1000 workspace (lte-workspace and the all-in-one) mounts its own tree, the caches and the read-only objects', () => {
  // P5.12 (R2, S15): lte-workspace mounts its tree, caches, and store exclusively via PVCs (zero hostPath).
  const ltePod = podOf(renderApp(APPS.lteWorkspaceApp(RELEASED)));

  assert.deepEqual(hostMounts(ltePod), [], 'lteWorkspaceApp emits zero hostPath volumes in P5.12 R2');
  const ltePvcs = Object.fromEntries(ltePod.volumes.filter((v) => v.persistentVolumeClaim).map((v) => [v.name, v.persistentVolumeClaim]));

  assert.equal(ltePvcs.tree?.claimName, 'ws-tree-lte-x');
  for (const c of CACHES) {
    assert.equal(ltePvcs[`cache-${ c }`]?.claimName, `ws-cache-${ c }`);
  }
  assert.equal(ltePvcs['store-objects']?.claimName, 'ws-store-objects-lte-x');
  assert.equal(ltePvcs['store-objects']?.readOnly, true);
  assert.equal(ltePvcs.store?.claimName, 'ws-store-ro-lte-x');
  assert.equal(ltePvcs.store?.readOnly, true);
  // Every PVC claim the workspace template references must be one dev-api/tree-volumes.mjs actually creates.
  const ensuredClaims = new Set(treeVolumesObjects({ workspace: 'lte-x', namespace: 'dev-lte-x' }).pvcs.map((p) => p.metadata.name));

  for (const [vol, pvc] of Object.entries(ltePvcs)) {
    assert.ok(ensuredClaims.has(pvc.claimName), `lteWorkspaceApp volume ${ vol } references PVC ${ pvc.claimName }, which treeVolumesObjects does not create`);
  }
  assert.ok(containersOf(ltePod).some((c) => c.name === 'workspace' && (c.volumeMounts || []).some((m) => m.name === 'tree' && m.mountPath === '/workspaces/lte-x' && !m.readOnly)));

  // Legacy all-in-one workspace still mounts its tree, caches, and read-only objects (never the trees root).
  const aioPod = podOf(renderApp(APPS.rancherWorkspaceApp(RELEASED)));

  assertTreeOnly(aioPod, 'lte-x', 'rancherWorkspaceApp', { storeIn: ['tree-owner'] });
  assert.ok(hostMounts(aioPod).some((m) => m.container === 'workspace' && m.path === `${ TREES_ROOT }/lte-x` && m.mountPath === '/workspaces/lte-x' && !m.readOnly), 'rancherWorkspaceApp');
  // The all-in-one's browser takes its artifacts and the a11y tier out of the same tree, by subPath.
  const browser = hostMounts(aioPod).filter((m) => m.container === 'browser');

  assert.deepEqual(browser.map((m) => [m.path, m.subPath, m.mountPath]), [
    [`${ TREES_ROOT }/lte-x`, 'artifacts', '/artifacts'],
    [`${ TREES_ROOT }/lte-x`, '.a11y/opt', '/opt/a11y'],
    [`${ TREES_ROOT }/lte-x`, '.a11y/init', '/custom-cont-init.d'],
  ]);
});

test('every tool mounts its workspace\'s tree only; Firefox the tree alone, the Rancher tool none', () => {
  for (const name of ['devServerToolApp', 'storybookToolApp', 'rancherToolApp', 'firefoxToolApp', 'e2eToolApp', 'extensionLiveToolApp']) {
    const pod = podOf(renderTool(APPS[name](), 'lte-mu-a-ws1'));

    assertTreeOnly(pod, 'lte-mu-a-ws1', name);
  }
  assert.deepEqual([...new Set(hostMounts(podOf(renderTool(APPS.firefoxToolApp()))).map((m) => m.path))], [`${ TREES_ROOT }/lte-mu-a-ws1`]);
  assert.deepEqual(hostMounts(podOf(renderTool(APPS.rancherToolApp()))).filter((m) => m.path.startsWith(TREES_ROOT)), []);
});

test('a preview mounts only the build it serves, read-only, at the path its build script reads', () => {
  const pod = podOf(renderApp(APPS.dashboardPreviewApp(), { sourceDir: 'lte-x/share/storybook' }));
  const under = hostMounts(pod).filter((m) => m.path.startsWith(TREES_ROOT));

  assert.ok(under.length >= 2, 'the build and nginx both see it');
  for (const m of under) {
    assert.equal(m.path, `${ TREES_ROOT }/lte-x/share/storybook`, m.container);
    assert.equal(m.mountPath, '/workspaces/lte-x/share/storybook', m.container);
    assert.ok(m.readOnly, m.container);
  }
});

test('with no image named, the root workspace templates are as they were: the gate is the release, not this test', () => {
  // lte-workspace's fingerprint is pinned in livedev-phase1 and its render stamp in livedev-phase0b; here, that a
  // release without an image leaves both workspace templates on the trees root, as before P1.9b.
  for (const name of ['lteWorkspaceApp', 'rancherWorkspaceApp']) {
    const pod = podOf(renderApp(APPS[name]('')));

    assert.ok(hostMounts(pod).some((m) => m.path === TREES_ROOT && m.mountPath === '/workspaces'), name);
    assert.equal(pod.initContainers, undefined, name);
  }
});

// ── The node's store, when a workspace pod got there first ─────────────────────────────────────

const here = path.dirname(fileURLToPath(import.meta.url));
const GIT_STORE = path.join(here, '..', 'seed', 'agent', 'git-store.sh');
const git = (args, cwd) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });

  assert.equal(r.status, 0, `git ${ args.join(' ') }: ${ r.stderr }`);

  return r.stdout.trim();
};

test('git-store.sh builds the mirror into the objects directory a workspace pod made, rather than replacing it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p1-store-'));

  try {
    const upstream = path.join(root, 'upstream.git');
    const seed = path.join(root, 'seed');

    git(['init', '-q', '-b', 'master', seed]);
    fs.writeFileSync(path.join(seed, 'README'), 'one\n');
    git(['add', 'README'], seed);
    git(['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '-m', 'one'], seed);
    git(['clone', '-q', '--bare', seed, upstream]);

    const store = path.join(root, 'store');
    const mirror = path.join(store, 'git', 'dashboard.git');
    // What the kubelet makes for a pod's DirectoryOrCreate mount of the objects: the directory, and nothing else.
    const objects = path.join(mirror, 'objects');

    fs.mkdirSync(objects, { recursive: true });
    const inode = fs.statSync(objects).ino;
    const run = () => spawnSync('sh', [GIT_STORE, path.join(root, 'no-such-checkout')], {
      encoding: 'utf8', env: { ...process.env, STORE: store, UPSTREAM: upstream, GIT_CONFIG_NOSYSTEM: '1' },
    });

    const first = run();

    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /mirror built in place/);
    assert.equal(fs.statSync(objects).ino, inode, 'the same objects directory the pod holds');
    assert.equal(git(['--git-dir', mirror, 'rev-parse', 'HEAD']), git(['rev-parse', 'HEAD'], seed));

    // A second run updates it, as every mirror is updated.
    const second = run();

    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /mirror up to date/);

    // An in-place build that stopped before its fetch (a HEAD naming nothing) is built again, not taken for a mirror.
    fs.rmSync(mirror, { recursive: true, force: true });
    fs.mkdirSync(objects, { recursive: true });
    git(['init', '-q', '--bare', mirror]);
    const again = run();

    assert.match(again.stdout, /mirror built in place/);
    assert.equal(git(['--git-dir', mirror, 'rev-parse', 'HEAD']), git(['rev-parse', 'HEAD'], seed));

    // And with nothing there at all, the clone into .partial and the move, as before.
    fs.rmSync(mirror, { recursive: true, force: true });
    const fresh = run();

    assert.match(fresh.stdout, /mirror built \(/);
    assert.equal(fs.existsSync(`${ mirror }.partial`), false);
    assert.equal(git(['--git-dir', mirror, 'rev-parse', 'HEAD']), git(['rev-parse', 'HEAD'], seed));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
