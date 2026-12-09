// Multi-user P1.9a's relink (S7), as the migration runner runs it: a tree whose node_modules is hard-linked into
// `.shared/template` and the standing person's trees gets its own copy, the standing person's trees are left alone,
// the report carries counts and hashes and no owner, a second apply does nothing, and restore swaps the kept
// directory back. On a real directory in the temp dir, with real cp and mv. Two mutations of tree-links.mjs show the
// tests fail when the relink links instead of copying, or when the scan stops seeing outside links.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { TREE_LINKS_RELINK } from '../dev-api/tree-links.mjs';
import { MIGRATE_P1_REGISTRY } from '../dev-api/migrate-p1.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.join(here, '..', 'dev-api', 'tree-links.mjs');
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const STANDING = 'local---u-admin';
const A = 'local---u-a';
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** A workspaces root: the standing person's template and two of their trees linked to it, and A's tree linked to both. */
function site() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-relink-'));
  const template = path.join(root, '.shared', 'template', 'abcdef012345', 'node_modules');
  const files = ['react/index.js', 'react/package.json', 'vue/dist/vue.js', '.bin/marker'];

  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(template, f)), { recursive: true });
    fs.writeFileSync(path.join(template, f), `content of ${ f }\n`);
  }
  for (const ws of ['lte-admin-1', 'lte-admin-2', 'lte-a']) {
    const to = path.join(root, ws, 'dashboard', 'node_modules');

    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true });
      fs.linkSync(path.join(template, f), path.join(to, f));
    }
  }
  // A's own file, linked nowhere, and one linked twice inside its own tree: neither is shared with anybody.
  fs.writeFileSync(path.join(root, 'lte-a', 'dashboard', 'node_modules', 'own.js'), 'mine\n');
  fs.linkSync(path.join(root, 'lte-a', 'dashboard', 'node_modules', 'own.js'), path.join(root, 'lte-a', 'dashboard', 'node_modules', 'own-again.js'));
  // A tree with no node_modules, and a directory that is no workspace's.
  fs.mkdirSync(path.join(root, 'lte-empty', 'dashboard'), { recursive: true });
  fs.mkdirSync(path.join(root, '.artifacts'), { recursive: true });

  return root;
}

/** Inodes of a tree's node_modules shared with anything outside it: the S7 check, done independently of the module. */
function sharedOutside(root, ws) {
  const counts = new Map();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);

      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile()) {
        const st = fs.lstatSync(full);

        counts.set(st.ino, [st.nlink, (counts.get(st.ino)?.[1] || 0) + 1]);
      }
    }
  };

  walk(path.join(root, ws, 'dashboard', 'node_modules'));

  return [...counts.values()].filter(([nlink, seen]) => seen < nlink).length;
}

function deps(root, extra = {}) {
  const ran = [];

  return {
    ran,
    fs,
    path,
    root,
    hash,
    owner:    async(ws) => ({ 'lte-admin-1': STANDING, 'lte-admin-2': STANDING, 'lte-a': A, 'lte-empty': A })[ws] || '',
    standing: async() => STANDING,
    run:      async(argv, opts) => {
      ran.push([argv[0], argv[1], opts?.uid]);
      const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' });

      return { code: r.status, stderr: r.stderr };
    },
    ...extra,
  };
}

/** Plan, apply each item, and what S7 finds after, with the migration `m`. */
async function relinked(m) {
  const root = site();
  const d = deps(root);
  const plan = await m.plan(d);
  const results = [];

  for (const item of plan.items) {
    results.push(await m.apply(item, d));
  }

  return {
    root, d, plan, results, shared: sharedOutside(root, 'lte-a'),
  };
}

test('the plan lists only another person\'s tree linked from outside, by counts and hashes', async() => {
  const root = site();
  const plan = await TREE_LINKS_RELINK.plan(deps(root));

  assert.equal(sharedOutside(root, 'lte-a'), 4, 'the four template files');
  assert.deepEqual(plan.items.map((i) => i.workspace), ['lte-a'], 'not the standing person\'s trees, not a tree without node_modules');
  const [item] = plan.items;

  assert.equal(item.shared, 4);
  assert.equal(item.owner, hash(A).slice(0, 16));
  assert.match(item.fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(item.kept, path.join('.shared', 'relink', 'lte-a', item.fingerprint));
  assert.ok(!JSON.stringify(plan).includes(A) && !JSON.stringify(plan).includes(STANDING), 'no owner by name');
  assert.deepEqual(plan.counts, { trees: 1, shared: 4 });
  assert.deepEqual(await TREE_LINKS_RELINK.plan(deps(root)), plan, 'planning again is the same report');
  await assert.rejects(TREE_LINKS_RELINK.plan(deps(root, { standing: async() => '' })), /the standing person is not known/);
});

test('apply gives the tree its own files, keeps the old directory outside it, and touches nobody else\'s', async() => {
  const { root, plan, results, shared, d } = await relinked(TREE_LINKS_RELINK);
  const [item] = plan.items;
  const mine = path.join(root, 'lte-a', 'dashboard', 'node_modules');

  assert.deepEqual(results, [{ id: 'lte-a', state: 'applied' }]);
  assert.equal(shared, 0, 'S7: nothing in A\'s node_modules is linked from outside it');
  assert.equal(fs.readFileSync(path.join(mine, 'vue/dist/vue.js'), 'utf8'), 'content of vue/dist/vue.js\n');
  assert.equal(fs.lstatSync(path.join(mine, 'own.js')).ino, fs.lstatSync(path.join(mine, 'own-again.js')).ino, 'a link inside the tree stays one');
  assert.equal(sharedOutside(root, 'lte-admin-1'), 4, 'the standing person\'s trees still link their own template');
  assert.ok(fs.existsSync(path.join(root, item.kept, 'react/index.js')), 'the old directory is kept for restore, outside the tree');
  assert.ok(!fs.existsSync(path.join(root, 'lte-a', 'dashboard', '.node_modules.relink')));
  assert.ok(d.ran.every(([, , uid]) => uid === 1000), 'every command as the trees\' user');

  // A second apply finds it done; a later plan lists nothing.
  assert.deepEqual(await TREE_LINKS_RELINK.apply(item, d), { id: 'lte-a', state: 'already' });
  assert.deepEqual((await TREE_LINKS_RELINK.plan(d)).items, []);
});

test('restore swaps the kept directory back, and says so when there is none', async() => {
  const { root, plan, d } = await relinked(TREE_LINKS_RELINK);
  const [item] = plan.items;

  assert.deepEqual(await TREE_LINKS_RELINK.restore(item, d), { id: 'lte-a', state: 'restored' });
  assert.equal(sharedOutside(root, 'lte-a'), 4, 'linked as it was');
  assert.ok(!fs.existsSync(path.join(root, item.kept)));
  assert.ok(!fs.existsSync(path.join(root, 'lte-a', 'dashboard', '.node_modules.restored')));
  assert.deepEqual(await TREE_LINKS_RELINK.restore(item, d), { id: 'lte-a', state: 'nothing', why: 'its old node_modules was not kept' });
});

test('apply refuses what changed since the plan, and a tree something is working in', async() => {
  const root = site();
  const d = deps(root);
  const [item] = (await TREE_LINKS_RELINK.plan(d)).items;

  assert.deepEqual(await TREE_LINKS_RELINK.apply(item, { ...d, owner: async() => 'local---u-b' }), { id: 'lte-a', state: 'skipped', why: 'its owner changed since the plan' });
  assert.deepEqual(await TREE_LINKS_RELINK.apply(item, { ...d, idle: async() => ({ idle: false, why: '1 conversation open on it' }) }), { id: 'lte-a', state: 'skipped', why: 'it is not idle: 1 conversation open on it' });
  // node_modules made a link to somewhere else: not followed.
  const mine = path.join(root, 'lte-a', 'dashboard', 'node_modules');

  fs.renameSync(mine, `${ mine }.real`);
  fs.symlinkSync(`${ mine }.real`, mine);
  assert.deepEqual(await TREE_LINKS_RELINK.apply(item, d), { id: 'lte-a', state: 'skipped', why: 'its node_modules is not the tree\'s own directory' });
  assert.equal(sharedOutside(root, 'lte-admin-1'), 4);
});

test('the relink is registered with the runner, after the grants, with the trees\' commands and the gate\'s idle check', () => {
  assert.deepEqual(MIGRATE_P1_REGISTRY.at(-1), { name: 'tree-relink', step: 'P1.9a' });
  assert.match(server, /\.\.\.TREE_LINKS_RELINK,\n\s+deps: \(\) => \(\{\n\s+fs, path, root: WORKSPACES_ROOT, run: treeLinksRun, owner: treeLinksOwner, standing: treeLinksStanding, idle: treeLinksIdle, hash: \(text\) => crypto\.createHash\('sha256'\)\.update\(text\)\.digest\('hex'\),/);
  assert.match(server, /const treeLinksGate = treeLinksGateFor\(\{\n\s+idle: +treeLinksIdle,/);
});

/** tree-links.mjs with one change, imported from the temp dir. */
async function mutated(from, to) {
  const source = fs.readFileSync(MODULE, 'utf8');

  assert.equal(source.split(from).length, 2, `the mutation's target is in tree-links.mjs once: ${ from }`);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-relink-mutant-')), 'tree-links.mjs');

  fs.writeFileSync(file, source.replace(from, to));

  return (await import(pathToFileURL(file).href)).TREE_LINKS_RELINK;
}

test('mutation: a relink that links in place of copying is caught, and so is a scan blind to outside links', async() => {
  const linking = await relinked(await mutated("run(['cp', '-a', modules, copy]", "run(['cp', '-al', modules, copy]"));

  assert.notDeepEqual(linking.results, [{ id: 'lte-a', state: 'applied' }], 'the copy check refuses a linked copy');
  assert.equal(linking.shared, 4, 'and nothing was swapped');

  const blind = await relinked(await mutated('.filter(([, [nlink, seen]]) => seen < nlink)', '.filter(([, [nlink, seen]]) => seen < 0)'));

  assert.deepEqual(blind.plan.items, [], 'a blind scan plans nothing');
  assert.equal(blind.shared, 4, 'which leaves S7 unmet: what the plan test above would catch');
});
