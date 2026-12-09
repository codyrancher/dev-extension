// dedupe-trees.mjs links identical files only within one owner's trees (multi-user phase 1, S7): a link between A's
// tree and the administrator's would undo tree-relink. Run against a real temporary disk; inodes read with fs.statSync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed', 'agent', 'dedupe-trees.mjs');
const BODY = Buffer.alloc(8192, 'x');

function disk(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dedupe-owner-'));

  for (const rel of files) {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), BODY);
  }

  return root;
}

function run(root, owners, env = {}) {
  const file = path.join(root, '..', `${ path.basename(root) }.owners.json`);

  fs.writeFileSync(file, JSON.stringify(owners));
  execFileSync(process.execPath, [SCRIPT, root], {
    env: { PATH: process.env.PATH, DEDUPE_OWNERS_FILE: file, ...env }, encoding: 'utf8',
  });
  fs.rmSync(file);
}

const ino = (root, rel) => fs.statSync(path.join(root, rel)).ino;

const FILES = [
  'a/dashboard/node_modules/pkg/x.bin',
  'b/dashboard/node_modules/pkg/x.bin',
  'c/dashboard/node_modules/pkg/x.bin',
  'd/dashboard/node_modules/pkg/x.bin',
  '.shared/template/aaaaaaaaaaaa/node_modules/pkg/x.bin',
  '.shared/people/p2/template/bbbbbbbbbbbb/node_modules/pkg/x.bin',
];

test('one owner\'s trees share an inode; another owner\'s and an unknown tree\'s do not', () => {
  const root = disk(FILES);

  run(root, { a: 'p1', b: 'p1', c: 'p2' });
  assert.equal(ino(root, FILES[0]), ino(root, FILES[1]), 'a and b are p1\'s: one inode');
  assert.notEqual(ino(root, FILES[2]), ino(root, FILES[0]), 'c is p2\'s: never linked to p1\'s');
  assert.equal(ino(root, FILES[2]), ino(root, FILES[5]), 'c and p2\'s own template: one inode');
  assert.notEqual(ino(root, FILES[3]), ino(root, FILES[0]), 'd has no known owner: linked to nothing');
  assert.notEqual(ino(root, FILES[3]), ino(root, FILES[2]));
  assert.notEqual(ino(root, FILES[4]), ino(root, FILES[0]), 'the standing template, with no standing owner named, joins nobody');
  assert.notEqual(ino(root, FILES[4]), ino(root, FILES[2]));
  fs.rmSync(root, { recursive: true });
});

test('the standing template joins the standing person\'s trees when they are named', () => {
  const root = disk(FILES);

  run(root, { a: 'p1', b: 'p1', c: 'p2' }, { DEDUPE_STANDING_OWNER: 'p1' });
  assert.equal(ino(root, FILES[4]), ino(root, FILES[0]));
  assert.notEqual(ino(root, FILES[4]), ino(root, FILES[2]));
  fs.rmSync(root, { recursive: true });
});

test('with no owners known, nothing crosses a tree', () => {
  const root = disk(FILES);

  run(root, {});
  const inodes = FILES.slice(0, 4).map((f) => ino(root, f));

  assert.equal(new Set(inodes).size, 4);
  fs.rmSync(root, { recursive: true });
});

test('a bin or .home file linked to another owner\'s gets its own inode; node_modules is left to tree-relink', () => {
  const root = disk(['a/bin/helper', 'b/bin/helper', 'a/dashboard/node_modules/pkg/y.bin', 'd/bin/helper']);
  const link = (from, to) => {
    fs.mkdirSync(path.join(root, path.dirname(to)), { recursive: true });
    fs.linkSync(path.join(root, from), path.join(root, to));
  };

  // Other bytes than the helper's, so nothing in p2's own trees is the same file as it.
  fs.writeFileSync(path.join(root, 'a/dashboard/node_modules/pkg/y.bin'), Buffer.alloc(8192, 'y'));
  // What the script did before it grouped by owner: one inode across three owners' trees.
  link('a/bin/helper', 'c/bin/helper');
  link('a/dashboard/node_modules/pkg/y.bin', 'c/dashboard/node_modules/pkg/y.bin');
  fs.chmodSync(path.join(root, 'c/bin/helper'), 0o755);
  fs.rmSync(path.join(root, 'd/bin/helper'));
  link('a/bin/helper', 'd/bin/helper');

  const unknown = ino(root, 'd/bin/helper');

  run(root, { a: 'p1', b: 'p1', c: 'p2' });
  assert.notEqual(ino(root, 'c/bin/helper'), ino(root, 'a/bin/helper'), 'p2\'s helper is its own again');
  assert.equal(fs.readFileSync(path.join(root, 'c/bin/helper')).equals(BODY), true, 'with the same bytes');
  assert.equal(fs.statSync(path.join(root, 'c/bin/helper')).mode & 0o777, 0o755, 'and the same mode');
  assert.equal(ino(root, 'b/bin/helper'), ino(root, 'a/bin/helper'), 'p1\'s own trees still share');
  assert.equal(ino(root, 'd/bin/helper'), unknown, 'a tree of an unknown owner is left as it is');
  assert.notEqual(ino(root, 'a/bin/helper'), unknown, 'and p1\'s helper is moved onto p1\'s own copy, off the inode it held');
  assert.equal(ino(root, 'c/dashboard/node_modules/pkg/y.bin'), ino(root, 'a/dashboard/node_modules/pkg/y.bin'),
    'node_modules is tree-relink\'s');
  assert.deepEqual(fs.readdirSync(path.join(root, 'c/bin')), ['helper'], 'no temporary file left');
  fs.rmSync(root, { recursive: true });
});

test('nothing is linked onto an inode two owners hold; a copy of the owner\'s own is kept instead', () => {
  // As on the test site: p2's template was made by linking a tree that still held the standing template's files, so
  // the standing template, p1's tree and p2's template are one inode; tree-relink gave p2's trees copies of their own.
  const T = '.shared/template/aaaaaaaaaaaa/node_modules/pkg/x.bin';
  const P = '.shared/people/p2/template/aaaaaaaaaaaa/node_modules/pkg/x.bin';
  const root = disk([T, 'x/dashboard/node_modules/pkg/x.bin', 'y/dashboard/node_modules/pkg/x.bin']);
  const link = (from, to) => {
    fs.mkdirSync(path.join(root, path.dirname(to)), { recursive: true });
    fs.linkSync(path.join(root, from), path.join(root, to));
  };

  link(T, 'a/dashboard/node_modules/pkg/x.bin');
  link(T, P);
  run(root, { a: 'p1', x: 'p2', y: 'p2' });
  const p1 = ino(root, 'a/dashboard/node_modules/pkg/x.bin');

  assert.equal(ino(root, T), p1, 'p1\'s tree keeps the standing template');
  assert.notEqual(ino(root, 'x/dashboard/node_modules/pkg/x.bin'), p1, 'p2\'s trees are not linked onto it');
  assert.equal(ino(root, 'x/dashboard/node_modules/pkg/x.bin'), ino(root, 'y/dashboard/node_modules/pkg/x.bin'),
    'p2\'s trees share their own');
  assert.equal(ino(root, P), ino(root, 'x/dashboard/node_modules/pkg/x.bin'), 'and p2\'s template is moved onto it');
  fs.rmSync(root, { recursive: true });
});

test('the standing template joins the one owner that shares inodes with it, so their trees are still deduplicated', () => {
  const T = '.shared/template/aaaaaaaaaaaa/node_modules/pkg/x.bin';
  const root = disk([T, 'b/dashboard/node_modules/pkg/x.bin']);

  fs.mkdirSync(path.join(root, 'a/dashboard/node_modules/pkg'), { recursive: true });
  fs.linkSync(path.join(root, T), path.join(root, 'a/dashboard/node_modules/pkg/x.bin'));
  run(root, { a: 'p1', b: 'p1' });
  assert.equal(ino(root, 'b/dashboard/node_modules/pkg/x.bin'), ino(root, T));
  fs.rmSync(root, { recursive: true });
});

test('tree-relink\'s kept copies are never walked, so a relinked tree is not put back on them', () => {
  // A relinked tree's own copy, and the copy the relink kept of its old node_modules: the same bytes, two inodes.
  const KEPT = '.shared/relink/a/0123456789abcdef-20261209165151/pkg/x.bin';
  const TREE = 'a/dashboard/node_modules/pkg/x.bin';
  const root = disk([KEPT, TREE]);
  const before = { kept: ino(root, KEPT), tree: ino(root, TREE) };

  run(root, { a: 'p1' });
  assert.equal(ino(root, KEPT), before.kept, 'the kept copy is untouched');
  assert.equal(ino(root, TREE), before.tree, 'the tree keeps its own copy');
  fs.rmSync(root, { recursive: true });
});
