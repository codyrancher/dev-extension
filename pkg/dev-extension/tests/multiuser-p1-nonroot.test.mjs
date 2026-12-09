// Multi-user P1.12b (S20): once a release names a workspace image, a workspace pod runs as uid 1000.
//
// The workspace templates (lte-workspace and the all-in-one) render a root init container, tree-owner, that gives the
// tree to uid 1000 and makes the first checkout, and a main container as uid 1000 with no capabilities, in the image
// the release names by digest. With no image named they render exactly as before, so a release that publishes no
// image restarts no workspace pod.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import {
  appsFromSource, renderApp, podOf, read, RELEASED,
} from './multiuser-p1-templates.mjs';
import { WORKSPACE_IMAGE_RELEASED } from '../workspace-image.mjs';

const APPS = appsFromSource();
const WORKSPACES = ['lteWorkspaceApp', 'rancherWorkspaceApp'];
const MAIN_SECURITY = {
  runAsUser: 1000, runAsGroup: 1000, runAsNonRoot: true, allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] }, seccompProfile: { type: 'RuntimeDefault' },
};

const scriptOf = (container) => {
  assert.deepEqual(container.command.slice(0, 2), ['/bin/sh', '-c'], container.name);

  return container.command[2];
};

test('the workspace container runs as uid 1000 with no capabilities, in the released image', () => {
  for (const name of WORKSPACES) {
    const pod = podOf(renderApp(APPS[name](RELEASED)));
    const main = pod.containers.find((c) => c.name === 'workspace');

    assert.deepEqual(main.securityContext, MAIN_SECURITY, name);
    assert.equal(main.image, RELEASED, name);
    assert.equal(pod.initContainers[0].image, RELEASED, name);
    // Nothing in the pod runs privileged or on the node's namespaces.
    assert.equal(pod.hostNetwork, undefined, name);
    assert.equal(pod.hostPID, undefined, name);
    for (const c of [...pod.initContainers, ...pod.containers]) {
      assert.notEqual(c.securityContext?.privileged, true, `${ name }: ${ c.name }`);
    }
  }
});

test('its boot needs no root: no setpriv, apt-get, recursive chown or write under /etc, and it parses', () => {
  for (const name of WORKSPACES) {
    const s = scriptOf(podOf(renderApp(APPS[name](RELEASED))).containers.find((c) => c.name === 'workspace'));

    assert.doesNotMatch(s, /setpriv/, name);
    assert.doesNotMatch(s, /apt-get|apt /, name);
    assert.doesNotMatch(s, /chown -R/, name);
    assert.doesNotMatch(s, />\s*\/etc\/|tee \/etc\/|\/etc\/apt/, name);
    assert.doesNotMatch(s, /terminal-tools\.sh/, name);
    // A private repository is not fetched with no credential: the boot says it waits for setup and tries again.
    assert.match(s, /waits for setup and tries again in a minute/, name);
    assert.equal(spawnSync('sh', ['-n', '-c', s]).status, 0, `${ name }: sh -n`);
  }
});

test('tree-owner: root with the four capabilities it uses, once per tree, and the only container that sees the store\'s refs', () => {
  for (const name of WORKSPACES) {
    const pod = podOf(renderApp(APPS[name](RELEASED)));

    assert.deepEqual(pod.initContainers.map((c) => c.name), ['tree-owner'], name);
    const [owner] = pod.initContainers;

    assert.deepEqual(owner.securityContext, {
      runAsUser: 0, runAsNonRoot: false, allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'], add: ['CHOWN', 'DAC_OVERRIDE', 'SETUID', 'SETGID'] }, seccompProfile: { type: 'RuntimeDefault' },
    }, name);
    const s = scriptOf(owner);

    assert.match(s, /\[ -f \$WS\/\.owned-1000 \] \|\| \{ find \$WS -xdev ! -uid 1000 -exec chown -h 1000:1000 \{\} \+/, name);
    assert.match(s, /touch \$WS\/\.toolbelt-done/, name);
    // The checkout out of the store runs as uid 1000 and copies the store's branches, not its workspaces' refs.
    assert.match(s, /setpriv --reuid=1000 --regid=1000 --clear-groups/, name);
    assert.match(s, /git fetch --no-tags -q \$STORE "\+refs\/heads\/\*:refs\/remotes\/origin\/\*"/, name);
    assert.doesNotMatch(s, /refs\/workspaces/, name);
    assert.equal(spawnSync('sh', ['-n', '-c', s]).status, 0, `${ name }: sh -n`);
    // The store whole is tree-owner's alone; the workspace sees its objects only, read-only.
    const store = pod.volumes.find((v) => v.name === 'store');

    assert.ok(store, name);
    for (const c of pod.containers) {
      assert.ok(!(c.volumeMounts || []).some((m) => m.name === 'store'), `${ name }: ${ c.name } mounts the store`);
    }
  }
  // The all-in-one's browser mounts subPaths of the tree, which tree-owner makes as uid 1000's first.
  assert.match(scriptOf(podOf(renderApp(APPS.rancherWorkspaceApp(RELEASED))).initContainers[0]), /mkdir -p \$WS\/\.home \$WS\/artifacts \$WS\/\.a11y\/opt \$WS\/\.a11y\/init/);
});

test('with no image named the templates are the root ones, so a release without an image restarts no workspace pod', () => {
  assert.equal(WORKSPACE_IMAGE_RELEASED, '', 'only the release Job writes an image into the shipped source');
  for (const name of WORKSPACES) {
    assert.deepEqual(APPS[name](''), APPS[name](), name);
    const pod = podOf(renderApp(APPS[name]('')));
    const main = pod.containers.find((c) => c.name === 'workspace');

    assert.equal(main.image, 'node:24', name);
    assert.equal(main.securityContext, undefined, name);
    assert.match(scriptOf(main), /setpriv --reuid=1000/, name);
  }
  // And naming one moves the workspace App's fingerprint, which is what restarts each pod, once, onto it.
  assert.notDeepEqual(APPS.lteWorkspaceApp(RELEASED).spec, APPS.lteWorkspaceApp('').spec);
});

test('workspace-image.mjs has the one line the release Job rewrites, in the form its sed matches', () => {
  const source = read('workspace-image.mjs');
  const runner = read('dev-api/release-runner.mjs');

  assert.match(source, /^export const WORKSPACE_IMAGE_RELEASED = '';$/m);
  assert.equal(source.match(/^export const WORKSPACE_IMAGE_RELEASED = /gm).length, 1);
  assert.match(runner, /RELEASE_RUNNER_IMAGE_CONSTANT = 'WORKSPACE_IMAGE_RELEASED'/);
  // Both templates take it from there.
  assert.match(read('lte.ts'), /import \{ WORKSPACE_IMAGE_RELEASED \} from '\.\/workspace-image\.mjs';/);
  assert.match(read('apps.ts'), /import \{ WORKSPACE_IMAGE_RELEASED \} from '\.\/workspace-image\.mjs';/);
});
