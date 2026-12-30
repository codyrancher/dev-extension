// Multi-user phase 1, step P1.9a: node_modules linked by dev-api from the owner's template (tree-links.mjs), in a
// temporary workspaces disk with the real `cp`; the shared directories made at start; and the gate a workspace pod
// rolls through (idle, dev-shell's update, the image on its node).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  treeLinksFor, treeLinksGateFor, treeLinksShared, treeLinksRoot, treeLinksDevShellReady, TREE_LINKS_CACHES, TREE_LINKS_IDLE_MAX_MS,
  TREE_LINKS_ROLL_MS,
} from '../dev-api/tree-links.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const HASH = 'abcdef012345';
const uid = process.getuid();

/** A workspaces disk: trees `mine` (the standing person's), `theirs` (somebody else's) and `odd` (an unnamed owner). */
function disk() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-links-'));
  const owners = {
    mine: 'local---u-a', also: 'local---u-a', theirs: 'local---u-b', odd: '../x', nobody: '',
  };

  for (const ws of Object.keys(owners)) {
    fs.mkdirSync(path.join(root, ws, 'dashboard'), { recursive: true });
  }
  const links = treeLinksFor({
    fs,
    path,
    root,
    uid,
    run: async(argv) => {
      const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' });

      return { code: r.status ?? 1, stderr: r.stderr };
    },
    owner:    async(ws) => owners[ws] ?? '',
    standing: async() => 'local---u-a',
  });

  return { root, links };
}

const inode = (file) => fs.statSync(file).ino;

test('the shared directories are made at start, each the trees\' user\'s, and making them again changes nothing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-shared-'));
  const first = treeLinksShared({
    fs, path, root, uid,
  });

  assert.deepEqual(first.failed, []);
  for (const c of TREE_LINKS_CACHES) {
    assert.ok(fs.statSync(path.join(root, '.shared', c)).isDirectory(), c);
  }
  assert.deepEqual(treeLinksShared({
    fs, path, root, uid,
  }), { made: [], failed: [] });
  fs.rmSync(path.join(root, '.shared', 'npm'), { recursive: true });
  fs.writeFileSync(path.join(root, '.shared', 'npm'), 'not a directory');
  assert.deepEqual(treeLinksShared({
    fs, path, root, uid,
  }).failed.map((f) => path.basename(f.dir)), ['npm']);
  assert.ok(server.includes('const shared = treeLinksShared({ fs, path, root: WORKSPACES_ROOT });'), 'dev-api makes them when it starts');
});

test('a template is the owner\'s: the standing person\'s where it always was, anybody else\'s apart', () => {
  assert.equal(treeLinksRoot(path, '/w', 'local---u-a', 'local---u-a'), '/w/.shared');
  assert.equal(treeLinksRoot(path, '/w', '', 'local---u-a'), '/w/.shared', 'nobody\'s is the standing person\'s (M3)');
  assert.equal(treeLinksRoot(path, '/w', 'local---u-b', 'local---u-a'), '/w/.shared/people/local---u-b');
  assert.equal(treeLinksRoot(path, '/w', '..', 'local---u-a'), '');
  assert.equal(treeLinksRoot(path, '/w', 'a/b', 'local---u-a'), '');
});

test('a tree\'s install becomes its owner\'s template by links, and the owner\'s next tree links it in', async() => {
  const { root, links } = disk();
  const nm = path.join(root, 'mine', 'dashboard', 'node_modules');

  assert.deepEqual(await links.template('mine', HASH), { state: 'none' }, 'nothing installed yet');
  fs.mkdirSync(path.join(nm, 'left-pad'), { recursive: true });
  fs.writeFileSync(path.join(nm, 'left-pad', 'index.js'), 'module.exports = 1;');
  assert.deepEqual(await links.template('mine', HASH), { state: 'made' });
  const kept = path.join(root, '.shared', 'template', HASH, 'node_modules', 'left-pad', 'index.js');

  assert.equal(inode(kept), inode(path.join(nm, 'left-pad', 'index.js')), 'a link, not a copy');
  assert.deepEqual(await links.template('mine', HASH), { state: 'exists' });
  assert.deepEqual(await links.install('also', HASH), { state: 'linked' });
  assert.equal(inode(path.join(root, 'also', 'dashboard', 'node_modules', 'left-pad', 'index.js')), inode(kept));
  assert.equal(fs.statSync(path.join(root, 'also', 'dashboard', 'node_modules')).uid, uid, 'made as the trees\' user');
  assert.deepEqual(await links.install('also', HASH), { state: 'exists' }, 'never over what is there');
  // Somebody else's tree is not linked to it (S7): their own template, which does not exist yet.
  assert.deepEqual(await links.install('theirs', HASH), { state: 'none' });
  assert.equal(fs.existsSync(path.join(root, 'theirs', 'dashboard', 'node_modules')), false);
  fs.mkdirSync(path.join(root, 'theirs', 'dashboard', 'node_modules', 'b'), { recursive: true });
  assert.deepEqual(await links.template('theirs', HASH), { state: 'made' });
  assert.ok(fs.existsSync(path.join(root, '.shared', 'people', 'local---u-b', 'template', HASH, 'node_modules', 'b')));
  assert.deepEqual(links.report(), {
    linked: 1, copied: 0, templates: 2, refused: 0, failed: 0,
  });
});

test('a tree that is a link somewhere else, a hash that is not one and an owner that names no directory are refused', async() => {
  const { root, links } = disk();

  assert.equal((await links.install('mine', '../../etc')).state, 'refused');
  assert.equal((await links.template('mine', 'ABCDEF012345')).state, 'refused');
  assert.equal((await links.install('odd', HASH)).state, 'refused');
  // `dashboard` swapped for a link into another tree: never followed.
  fs.rmSync(path.join(root, 'mine', 'dashboard'), { recursive: true });
  fs.symlinkSync(path.join(root, 'theirs', 'dashboard'), path.join(root, 'mine', 'dashboard'));
  fs.mkdirSync(path.join(root, '.shared', 'template', HASH, 'node_modules'), { recursive: true });
  assert.equal((await links.install('mine', HASH)).state, 'refused');
  assert.equal(fs.existsSync(path.join(root, 'theirs', 'dashboard', 'node_modules')), false);
  // node_modules a link to somebody else's template: not made into a template of this owner's.
  fs.mkdirSync(path.join(root, 'also', 'dashboard'), { recursive: true });
  fs.symlinkSync(path.join(root, '.shared', 'people'), path.join(root, 'also', 'dashboard', 'node_modules'));
  assert.equal((await links.template('also', '0123456789ab')).state, 'refused');
  assert.equal((await links.install('../mine', HASH)).state, 'refused');
});

test('dev-shell is ready once every setpriv in it is the one that runs only as root', () => {
  // The line dev-shell has today (ai-skills-priv layout.mjs:382-385) and the one rev1's handoff gives it.
  const before = 'exec kubectl $KARGS exec -i -n "$NS" "deploy/$NS" -c workspace -- setpriv --reuid=1000 --regid=1000 --init-groups \\';
  const after = '  /bin/sh -c \'if [ "$(id -u)" = 0 ]; then exec setpriv --reuid=1000 --regid=1000 --init-groups "$@"; fi; exec "$@"\' sh \\';

  assert.equal(treeLinksDevShellReady(`#!/bin/sh\n${ before }\n`), false);
  assert.equal(treeLinksDevShellReady(`#!/bin/sh\nexec kubectl exec -i -- \\\n${ after }\n`), true);
  assert.equal(treeLinksDevShellReady(null), true, 'a tree with no dev-shell has nothing to break');
  assert.equal(treeLinksDevShellReady(''), true);
});

test('the roll gate: busy waits up to a day, dev-shell\'s update and the image always wait, and then it rolls', async() => {
  const clock = { t: Date.UTC(2026, 11, 8) };
  const state = { idle: false, shell: 'exec kubectl exec -- setpriv --reuid=1000 sh', image: false };
  const relaid = [];
  const pulled = [];
  const gate = treeLinksGateFor({
    idle:       async() => (state.idle ? { idle: true } : { idle: false, why: '1 conversation open on it' }),
    devShell:   async() => state.shell,
    relayout:   async(ws) => relaid.push(ws),
    imageReady: async(ws, image) => {
      pulled.push(image);

      return state.image;
    },
    now: () => clock.t,
  });
  const template = { spec: { containers: [{ name: 'workspace', image: 'dev-extension.local/workspace:abc' }] } };

  assert.deepEqual(await gate.check('lte-a', template), { roll: false, waiting: 'idle', why: '1 conversation open on it' });
  assert.deepEqual(Object.keys(gate.report()), ['lte-a']);
  assert.equal(gate.report()['lte-a'].since, '2026-12-08T00:00:00.000Z');
  clock.t += TREE_LINKS_IDLE_MAX_MS;
  // A day on, busy or not: but not past an unconditional setpriv, which it lays out again, once.
  assert.equal((await gate.check('lte-a', template)).waiting, 'dev-shell');
  assert.equal((await gate.check('lte-a', template)).waiting, 'dev-shell');
  assert.deepEqual(relaid, ['lte-a']);
  assert.match(gate.report()['lte-a'].why, /waiting for dev-shell's update/);
  state.shell = '/bin/sh -c \'if [ "$(id -u)" = 0 ]; then exec setpriv --reuid=1000 "$@"; fi; exec "$@"\' sh';
  assert.deepEqual(await gate.check('lte-a', template), { roll: false, waiting: 'image', why: 'waiting for dev-extension.local/workspace:abc to be on its node' });
  assert.deepEqual(pulled, ['dev-extension.local/workspace:abc']);
  state.image = true;
  assert.deepEqual(await gate.check('lte-a', template), { roll: true });
  assert.deepEqual(gate.report(), {}, 'no longer waiting');
  // A quiet workspace with everything in place rolls at once.
  state.idle = true;
  assert.deepEqual(await gate.check('lte-b', template), { roll: true });
  // A check that cannot tell whether it is busy waits, as busy.
  const blind = treeLinksGateFor({
    idle: async() => { throw new Error('agents-api is down'); }, devShell: async() => null, relayout: async() => {}, imageReady: async() => true,
  });

  assert.equal((await blind.check('lte-c', template)).waiting, 'idle');
});

test('dev-api serves the links to the workspace\'s own pod only, and lists the waiting rolls on its health check', () => {
  for (const route of ['\\/node-modules$/', '\\/node-modules\\/template$/']) {
    const line = server.split('\n').find((l) => l.startsWith("  ['POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})") && l.includes(route));

    assert.ok(line?.trimEnd().endsWith(", 'w:ws1'],"), route);
  }
  assert.ok(server.includes('    rolls:   treeLinksGate.report(),'));
  assert.ok(server.includes("relayout:   (at) => workspacePrepare(treeLinksAt(at).workspace, true),"));
});

/** A gate over Deployments: `up(ws)` is one whose pod came up from its new template; `at.level`, `at.t` and `at.busy` are the machine's, the clock's and the workspaces'. */
function paced(names) {
  const at = { level: 'ok', t: Date.UTC(2026, 11, 29), busy: false, asked: [] };
  const deployments = new Map(names.map((name) => [name, { metadata: { generation: 1 }, spec: { replicas: 1 }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, availableReplicas: 1 } }]));
  const gate = treeLinksGateFor({
    idle: async(ws) => {
      at.asked.push(ws);

      return { idle: !at.busy };
    },
    devShell: () => null, relayout: async() => {}, imageReady: async() => true, deployment: async(ws) => deployments.get(ws) || null, level: () => at.level, now: () => at.t,
  });
  const check = async(ws) => (await gate.check(ws, { spec: { containers: [] } })).waiting || 'rolled';
  const rolls = (ws, status) => deployments.set(ws, { metadata: { generation: 2 }, spec: { replicas: 1 }, status: { observedGeneration: 2, replicas: 1, updatedReplicas: 1, availableReplicas: 1, ...status } });

  return { at, gate, check, deployments, rolls };
}

test('a release restarts two workspaces at a time: the next waits until one is up, or has had its time', async() => {
  const { at, gate, check, rolls } = paced(['lte-a', 'lte-b', 'lte-c', 'lte-d', 'lte-e']);

  // Asked about at once, as a setup's render and the check's may be.
  assert.deepEqual((await Promise.all(['lte-a', 'lte-b', 'lte-c'].map(check))).sort(), ['rolled', 'rolled', 'room']);
  assert.equal(await check('lte-c'), 'room', 'Fleet has not written either yet');
  assert.equal(gate.report()['lte-c'].why, 'lte-a and lte-b restart first');
  for (const [status, why] of [
    [{ observedGeneration: 1 }, 'Kubernetes has not looked at the new template yet'], [{ updatedReplicas: 0 }, 'the pod before it still runs'], [{ availableReplicas: 0 }, 'the new one is not up yet'],
  ]) {
    rolls('lte-a', status);
    assert.equal(await check('lte-c'), 'room', why);
  }
  rolls('lte-a');
  assert.equal(await check('lte-c'), 'rolled');
  assert.equal(await check('lte-d'), 'room');
  at.t += TREE_LINKS_ROLL_MS;
  assert.deepEqual([await check('lte-d'), await check('lte-e'), await check('lte-a')], ['rolled', 'rolled', 'room'], 'two that never came up hold nobody up for good');
});

test('no workspace restarts while the machine is short of room, and that wait is no part of a busy one\'s day', async() => {
  const { at, check, deployments } = paced(['lte-a', 'lte-paused']);

  deployments.get('lte-paused').spec.replicas = 0;
  for (at.level of ['busy', 'full', 'not read yet']) {
    assert.equal(await check('lte-a'), 'room', at.level);
  }
  assert.deepEqual(at.asked, [], 'nor is anything run in its pod to ask');
  assert.deepEqual([await check('lte-paused'), await check('lte-elsewhere')], ['rolled', 'rolled'], 'neither starts a pod here');
  at.t += TREE_LINKS_IDLE_MAX_MS;
  Object.assign(at, { level: 'ok', busy: true });
  assert.equal(await check('lte-a'), 'idle');
  at.t += TREE_LINKS_IDLE_MAX_MS;
  assert.equal(await check('lte-a'), 'rolled', 'a day of its own work later');
});

test('the gate asks the guard about the workspace\'s own node, and looks for commands in the very pod it would restart', async() => {
  const ran = [];
  const names = {
    conversationDoc: async() => ({ items: {} }),
    wsPodReady:      async(ws) => ({ namespace: `dev-${ ws }`, pod: 'own-1' }),
    podExec:         async(namespace, pod) => ran.push(`${ namespace }/${ pod }`) && '1\n',
    k8s:             async(url) => (url.startsWith('/api/v1/namespaces/dev-lte-a/pods?labelSelector=app%3Dlte-a-u-1') ? { items: [{ metadata: { name: 'theirs-1' }, status: { phase: 'Running' } }] } : url),
    capacity:        { judge: (namespace) => ({ node: { name: 'n' }, effective: `level of ${ namespace }` }) },
    treeLinksGateFor: (given) => given,
    fs, path, workspacePrepare: null, treeLinksImageReady: null, WORKSPACES_ROOT: '/w',
  };
  const from = server.indexOf('function treeLinksAt(at)');
  // eslint-disable-next-line no-new-func
  const gate = new Function(...Object.keys(names), `${ server.slice(from, server.indexOf('\n});\n', server.indexOf('const treeLinksGate = ', from)) + 5) }return treeLinksGate;`)(...Object.values(names));

  assert.deepEqual([(await gate.idle('lte-a')).idle, (await gate.idle('lte-a/lte-a-u-1')).idle], [false, false]);
  assert.deepEqual(ran, ['dev-lte-a/own-1', 'dev-lte-a/theirs-1']);
  assert.equal(gate.level('lte-a/lte-a-u-1'), 'level of dev-lte-a');
  assert.deepEqual([await gate.deployment('lte-a'), await gate.deployment('lte-a/lte-a-u-1')], ['dev-lte-a', 'lte-a-u-1'].map((name) => `/apis/apps/v1/namespaces/dev-lte-a/deployments/${ name }`));
});
