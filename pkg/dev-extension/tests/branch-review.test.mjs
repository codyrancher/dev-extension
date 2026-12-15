// The review of a workspace's branch ("The change"): reading the change, naming its discussions,
// and the pieces of the pull request tab it shares (the file tree, the hidden lines between hunks,
// search in highlighted code).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  changeScript, parseChange, fileScript, parseFile, shellQuote, rangeOptions, rangeLabel, discussionTitle,
  parseDiscussionTitle, discussionOnPath, pickedLines, branchContext, linesLabel, stepTarget, CHANGE_TITLE,
  BRANCH_START, WORKING_TREE, readReviewView,
} from '../branch-review.mjs';
import { deepenScript, parseDeepen } from '../review-deepen.mjs';
import { isDiscussion } from '../conversation-pick.mjs';
import { fileTreeRows, filterFiles, treeKey } from '../components/code/file-tree.mjs';
import { findInRows, markHtml } from '../components/code/code-search.mjs';

const sh = (script, cwd) => execFileSync('sh', ['-c', script], { cwd, encoding: 'utf8' });

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-review-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });

  git('init', '-q', '-b', 'master');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  // Where the branch left: what upstream/master or origin/master is in a workspace's clone.
  git('update-ref', 'refs/remotes/origin/master', 'HEAD');
  git('checkout', '-qb', 'issue-1');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n2\nthree\n');
  git('commit', '-qam', 'change two');

  return { dir, git };
}

test('the change is read whole: committed, uncommitted and untracked, a path with a space and a quote included', () => {
  const { dir } = repo();

  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n2\nthree\nfour\n');
    fs.writeFileSync(path.join(dir, "it's new.txt"), 'hello\n');
    const got = parseChange(sh(changeScript({ dir }), dir));

    assert.equal(got.noRepo, false);
    assert.equal(got.branch, 'issue-1');
    assert.match(got.headSha, /^[0-9a-f]{40}$/);
    assert.equal(got.base, got.defaultBase, 'no base chosen: the merge base');
    assert.deepEqual(got.commits.map((c) => c.subject), ['change two']);
    assert.deepEqual(got.files.map((f) => f.path), ['a.txt', "it's new.txt"]);
    assert.equal(got.files[0].additions, 2, '2 and four: the commit and the uncommitted line together');
    assert.equal(got.files[1].status, 'added');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Last commit" as the start is only what is not committed, and a commit as the end leaves it out', () => {
  const { dir } = repo();

  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n2\nthree\nfour\n');
    const head = sh('git rev-parse HEAD', dir).trim();
    const uncommitted = parseChange(sh(changeScript({ dir, base: head }), dir));
    const committed = parseChange(sh(changeScript({ dir, head }), dir));

    assert.equal(uncommitted.files[0].additions, 1);
    assert.match(uncommitted.files[0].patch, /^\+four$/m);
    assert.equal(committed.files[0].additions, 1);
    assert.match(committed.files[0].patch, /^\+2$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only a commit id reaches the shell: anything else picked is the default', () => {
  const script = changeScript({ dir: '/w/x', base: '$(rm -rf /)', head: 'main; reboot' });

  assert.doesNotMatch(script, /rm -rf|reboot/);
  assert.match(script, /base=\$default_base/);
  assert.match(changeScript({ dir: "/w/it's" }), /cd '\/w\/it'\\''s'/);
});

test('a diff that contains the markers\' own text is still read to its end', () => {
  const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-@@RV:END\n+@@RV:DIFF\n';
  const out = `@@RV:BRANCH b\n@@RV:HEAD ${ 'a'.repeat(40) }\n@@RV:DEFAULTBASE ${ 'b'.repeat(40) }\n@@RV:BASE ${ 'b'.repeat(40) }\n@@RV:COMMITS\n@@RV:DIFF\n${ diff }@@RV:END\n`;
  const got = parseChange(out);

  assert.equal(got.files.length, 1);
  assert.equal(got.files[0].additions, 1);
  assert.equal(got.files[0].deletions, 1);
  assert.equal(parseChange('@@RV:NOREPO\n').noRepo, true);
});

test('a file is read from the working tree, or at a commit, and a missing one is null', () => {
  const { dir } = repo();

  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'now\n');
    const head = sh('git rev-parse HEAD', dir).trim();

    assert.equal(parseFile(sh(fileScript({ dir, path: 'a.txt' }), dir)), 'now\n');
    assert.equal(parseFile(sh(fileScript({ dir, path: 'a.txt', head }), dir)), 'one\n2\nthree\n');
    assert.equal(parseFile(sh(fileScript({ dir, path: 'gone.txt' }), dir)), null);
    assert.equal(shellQuote("a'b"), "'a'\\''b'");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the pickers offer the defaults first, "Last commit" by name, then each earlier commit', () => {
  const commits = [{ sha: 'c'.repeat(40), subject: 'third' }, { sha: 'b'.repeat(40), subject: 'second' }];
  const { from, to } = rangeOptions({ commits, defaultBase: 'a'.repeat(40), headSha: 'c'.repeat(40) });

  assert.deepEqual(from.map((o) => o.label), ['Branch start', 'Last commit', 'After second']);
  assert.deepEqual(to.map((o) => o.label), ['Working tree', 'Last commit', 'second']);
  assert.ok([...from, ...to].every((o) => o.id), 'a menu row with an empty id is dropped by the menu');
  assert.equal(rangeLabel(from, BRANCH_START, '?'), 'Branch start');
  assert.equal(rangeLabel(to, WORKING_TREE, '?'), 'Working tree');
  assert.deepEqual(rangeOptions({ commits: [], defaultBase: 'a'.repeat(40), headSha: 'a'.repeat(40) }).from.map((o) => o.label), ['Branch start']);
});

test('a discussion\'s title carries its place and side, reads back, and keeps it off the conversation strip', () => {
  const lines = {
    path: 'shell/components/nav/Group.vue', line: 18, startLine: 12, side: 'RIGHT',
  };
  const removed = { ...lines, side: 'LEFT' };

  assert.equal(discussionTitle(lines), 'Discuss shell/components/nav/Group.vue:12-18');
  assert.equal(discussionTitle(removed), 'Discuss shell/components/nav/Group.vue:12-18 (removed)');
  assert.equal(discussionTitle({ path: 'a/b.ts', line: 3, startLine: null }), 'Discuss a/b.ts:3');
  assert.equal(discussionTitle({ path: 'a/b.ts' }), 'Discuss a/b.ts');
  assert.equal(discussionTitle(null), CHANGE_TITLE);
  assert.equal(discussionTitle(null, 'Why  the new\nvalidator?'), 'Discuss the change: Why the new validator?');
  assert.ok(discussionTitle(null, 'x'.repeat(200)).length < 90, 'a long question is cut');
  for (const at of [lines, removed, { path: 'a/b.ts' }, null]) {
    assert.ok(isDiscussion(discussionTitle(at)));
  }
  assert.deepEqual(parseDiscussionTitle(discussionTitle(lines)), { kind: 'lines', ...lines });
  assert.deepEqual(parseDiscussionTitle(discussionTitle(removed)), { kind: 'lines', ...removed });
  assert.deepEqual(parseDiscussionTitle('Discuss a/b c.ts:3'), {
    kind: 'lines', path: 'a/b c.ts', line: 3, startLine: null, side: 'RIGHT',
  });
  assert.deepEqual(parseDiscussionTitle('Discuss a/b.ts'), { kind: 'file', path: 'a/b.ts' });
  assert.deepEqual(parseDiscussionTitle(CHANGE_TITLE), { kind: 'change', topic: '' });
  assert.deepEqual(parseDiscussionTitle('Discuss the change: why?'), { kind: 'change', topic: 'why?' });
  for (const other of ['Discuss comment #12', 'Discuss reply #3', 'Discuss SURE-1234', 'Review #19729', 'Conversation 2', '']) {
    assert.equal(parseDiscussionTitle(other), null, other);
  }
  // A title with the file's name alone (the pull request tab's) counts only where that name is not ambiguous.
  const paths = ['shell/components/nav/Group.vue', 'shell/index.ts', 'pkg/index.ts'];

  assert.ok(discussionOnPath(parseDiscussionTitle('Discuss Group.vue:4'), 'shell/components/nav/Group.vue', paths));
  assert.ok(!discussionOnPath(parseDiscussionTitle('Discuss index.ts:4'), 'shell/index.ts', paths), 'two files have that name');
  assert.ok(!discussionOnPath(parseDiscussionTitle('Discuss a/Group.vue:4'), 'shell/components/nav/Group.vue', paths));
  assert.equal(linesLabel(lines), 'L12–18');
  assert.equal(linesLabel(removed), 'L12–18 (removed)');
  assert.equal(linesLabel({ line: 3 }), 'L3');
});

test('picked rows become lines: the new side unless every one was removed, with the diff\'s signs', () => {
  const rows = [
    {
      kind: 'hunk', old: null, new: null, text: '@@',
    },
    {
      kind: 'ctx', old: 10, new: 10, text: 'a',
    },
    {
      kind: 'del', old: 11, new: null, text: 'b',
    },
    {
      kind: 'add', old: null, new: 11, text: 'B',
    },
    {
      kind: 'del', old: 12, new: null, text: 'c',
    },
  ];

  assert.deepEqual(pickedLines('x.ts', rows, [0, 3]), {
    path: 'x.ts', line: 11, startLine: 10, side: 'RIGHT', code: ' a\n-b\n+B',
  });
  assert.deepEqual(pickedLines('x.ts', rows, [2, 2]), {
    path: 'x.ts', line: 11, startLine: null, side: 'LEFT', code: '-b',
  });
  assert.deepEqual(pickedLines('x.ts', rows, [4, 4]).line, 12);
});

test('a discussion is told where the checkout is, how to read the diff, and to change nothing unasked', () => {
  const change = {
    repo: 'rancher/dashboard', branch: 'issue-1', dir: '/workspaces/w/dashboard', base: 'a'.repeat(40), head: '', fromLabel: 'Branch start',
  };
  const said = branchContext(change, {
    path: 'a.ts', line: 4, startLine: 2, side: 'RIGHT', code: '+x',
  });

  assert.match(said, /branch issue-1 of rancher\/dashboard in the checkout at \/workspaces\/w\/dashboard/);
  assert.match(said, /git diff a{40}, plus git status/);
  assert.match(said, /a\.ts lines 2-4\. The lines, as the diff shows them:\n\n\+x/);
  assert.match(said, /Do not change any file unless they ask/);
  assert.match(branchContext({ ...change, head: 'b'.repeat(40), toLabel: 'Last commit' }), /git diff a{40} b{40}\./);
  assert.match(branchContext(change), /a question about the change as a whole/);
});

test('moving to the next or previous hunk skips the one already at the top', () => {
  const tops = [0, 100, 300];

  assert.equal(stepTarget(tops, 0, 1), 1);
  assert.equal(stepTarget(tops, 90, 1), 1);
  assert.equal(stepTarget(tops, 98, 1), 2, 'two pixels short of a hunk is already at it');
  assert.equal(stepTarget(tops, 100, 1), 2);
  assert.equal(stepTarget(tops, 300, 1), -1);
  assert.equal(stepTarget(tops, 300, -1), 1);
  assert.equal(stepTarget(tops, 50, -1), 0);
  assert.equal(stepTarget(tops, 0, -1), -1);
});

test('the file tree folds a directory of one directory into one row, and a folded directory hides what is in it', () => {
  const files = ['cypress/e2e/tests/nav/a.spec.ts', 'shell/components/nav/Group.vue', 'shell/components/nav/__tests__/Group.test.ts', 'README.md'].map((p) => ({ path: p }));
  const rows = fileTreeRows(files);

  assert.deepEqual(rows.map((r) => `${ '  '.repeat(r.depth) }${ r.name }`), [
    'cypress/e2e/tests/nav',
    '  a.spec.ts',
    'shell/components/nav',
    '  __tests__',
    '    Group.test.ts',
    '  Group.vue',
    'README.md',
  ]);
  const folded = fileTreeRows(files, new Set(['shell/components/nav']));

  assert.deepEqual(folded.map((r) => r.name), ['cypress/e2e/tests/nav', 'a.spec.ts', 'shell/components/nav', 'README.md']);
  assert.equal(folded[2].expanded, false);
  assert.deepEqual(filterFiles(files, 'NAV group').map((f) => f.path), ['shell/components/nav/Group.vue', 'shell/components/nav/__tests__/Group.test.ts']);
  assert.equal(filterFiles(files, '  ').length, 4);
});

test('the tree takes the keys a tree takes', () => {
  const rows = fileTreeRows(['d/a.ts', 'd/b.ts', 'c.ts'].map((p) => ({ path: p })));

  assert.deepEqual(treeKey(rows, 0, 'ArrowDown'), { focus: 1 });
  assert.deepEqual(treeKey(rows, 0, 'ArrowLeft'), { toggle: 'd' });
  assert.deepEqual(treeKey(rows, 0, 'ArrowRight'), { focus: 1 });
  assert.deepEqual(treeKey(rows, 2, 'ArrowLeft'), { focus: 0 }, 'a file goes to its directory');
  assert.deepEqual(treeKey(rows, 1, 'Enter'), { open: 1 });
  assert.deepEqual(treeKey(rows, 3, 'End'), { focus: 3 });
  assert.equal(treeKey(rows, 1, 'x'), null);
  const folded = fileTreeRows(['d/a.ts'].map((p) => ({ path: p })), new Set(['d']));

  assert.deepEqual(treeKey(folded, 0, 'ArrowRight'), { toggle: 'd' });
});

test('search is smart-case and marks highlighted html without crossing its spans', () => {
  const rows = [{ text: 'const a = <b>;' }, { text: 'Const A' }];

  assert.deepEqual(findInRows(rows, 'const'), [{ row: 0, start: 0, end: 5 }, { row: 1, start: 0, end: 5 }]);
  assert.deepEqual(findInRows(rows, 'Const'), [{ row: 1, start: 0, end: 5 }]);
  assert.deepEqual(findInRows([{ text: 'aaaa' }], 'aa').length, 2, 'matches do not overlap');
  assert.deepEqual(findInRows(rows, '  '), []);

  const html = '<span class="k">const</span> a = &lt;b&gt;;';

  assert.equal(markHtml(html, [{ start: 3, end: 7 }]), '<span class="k">con<mark>st</mark></span><mark> a</mark> = &lt;b&gt;;');
  assert.equal(markHtml(html, [{ start: 10, end: 13 }], 0), '<span class="k">const</span> a = <mark class="is-current">&lt;b&gt;</mark>;');
  assert.equal(markHtml(html, []), html);
  assert.equal(markHtml('a&b', [{ start: 1, end: 2 }]), 'a<mark>&</mark>b');
});

test('the view a reload brings back is read defensively: what does not parse, or is not what it should be, is dropped', () => {
  const kept = {
    discussion: 'p-w_the-change-4', from: 'a'.repeat(40), to: WORKING_TREE, filter: 'nav', search: 'Group', hit: 2, file: 'a/b.ts', offset: 120,
    pick: { path: 'a/b.ts', from: 'add::4', to: 'add::6' },
  };

  assert.deepEqual(readReviewView(JSON.stringify(kept)), kept);
  assert.deepEqual(readReviewView(''), {});
  assert.deepEqual(readReviewView('not json'), {});
  assert.deepEqual(readReviewView('[1]'), {});
  const odd = readReviewView(JSON.stringify({
    from: '$(reboot)', to: 7, hit: -1, offset: 'x', pick: { path: 'a' }, discussion: 3,
  }));

  assert.deepEqual(odd, {
    discussion: '', from: BRANCH_START, to: WORKING_TREE, filter: '', search: '', hit: 0, file: '', offset: 0, pick: null,
  });
});

/** A repository to clone from: `master` (or `main`) with history, and the branches a test asks for. */
function source({
  main = 'master', commits = 8, branches = {}, file = 'f.txt',
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-review-src-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' });
  const shas = [];

  git('init', '-q', '-b', main);
  for (let i = 1; i <= commits; i++) {
    fs.writeFileSync(path.join(dir, file), `${ i }\n`);
    git('add', '.');
    git('commit', '-qm', `c${ i }`);
    shas.push(git('rev-parse', 'HEAD').trim());
  }
  for (const [name, { from, files = 2 }] of Object.entries(branches)) {
    git('checkout', '-qb', name, shas[from - 1]);
    for (let i = 1; i <= files; i++) {
      fs.writeFileSync(path.join(dir, `${ name }-${ i }.txt`), 'x\n');
      git('add', '.');
      git('commit', '-qm', `${ name } ${ i }`);
    }
    git('checkout', '-q', main);
  }

  return { dir, git, shas };
}

function cloneOf(src, args, branch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-review-clone-'));

  execFileSync('git', ['clone', '-q', ...args, `file://${ src }`, dir]);
  if (branch) {
    execFileSync('git', ['checkout', '-q', branch], { cwd: dir });
  }

  return dir;
}

test('a repository whose default branch is main: the change is the branch\'s, not nothing', () => {
  const src = source({ main: 'main', branches: { 'pr-1': { from: 5, files: 3 } } });
  const dir = cloneOf(src.dir, [], 'pr-1');

  try {
    const got = parseChange(sh(changeScript({ dir }), dir));

    assert.equal(got.baseRef, 'origin/main');
    assert.equal(got.noBase, null);
    assert.equal(got.defaultBase, src.shas[4]);
    assert.equal(got.commits.length, 3);
    assert.equal(got.files.length, 3);
  } finally {
    fs.rmSync(src.dir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a pull request into a release branch is diffed against that branch, the nearest one it came from', () => {
  const src = source({ branches: { 'release-1': { from: 3, files: 4 } } });

  src.git('checkout', '-qb', 'fix', 'release-1');
  fs.writeFileSync(path.join(src.dir, 'fix.txt'), 'fix\n');
  src.git('add', '.');
  src.git('commit', '-qm', 'the fix');
  src.git('checkout', '-q', 'master');
  // Far enough from master that the release branches are asked as well.
  for (let i = 0; i < 35; i++) {
    src.git('commit', '-q', '--allow-empty', '-m', `later ${ i }`);
  }
  const dir = cloneOf(src.dir, [], 'fix');

  try {
    const got = parseChange(sh(changeScript({ dir }), dir));

    assert.equal(got.baseRef, 'origin/release-1');
    assert.deepEqual(got.files.map((f) => f.path), ['fix.txt']);
  } finally {
    fs.rmSync(src.dir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a shallow clone is read without its default branch, then deepened on request without moving a remote-tracking branch', () => {
  const src = source({ commits: 6, branches: { 'pr-2': { from: 3, files: 2 }, 'release-1': { from: 2, files: 1 } } });

  // As a pull request's workspace is made: the branch with its history, upstream's master one commit deep.
  const dir = cloneOf(src.dir, ['--single-branch', '--branch', 'pr-2'], '');
  const ref = () => execFileSync('git', ['rev-parse', 'upstream/master'], { cwd: dir, encoding: 'utf8' }).trim();

  try {
    execFileSync('git', ['remote', 'add', 'upstream', `file://${ src.dir }`], { cwd: dir });
    execFileSync('git', ['fetch', '-q', '--depth=1', 'upstream', 'master:refs/remotes/upstream/master'], { cwd: dir });
    // A release branch fetched with its history, which meets the branch further back than master would.
    execFileSync('git', ['fetch', '-q', 'upstream', 'release-1:refs/remotes/upstream/release-1'], { cwd: dir });
    // The remote moves on after the workspace was made: deepening must not bring the ref along.
    src.git('commit', '-q', '--allow-empty', '-m', 'upstream moved on');
    const before = ref();
    const read = parseChange(sh(changeScript({ dir }), dir));

    assert.equal(read.baseRef, 'upstream/release-1', 'for now, the only branch that meets it');
    assert.equal(read.shallow, 'untried', 'but the default branch has not been reached, so there is more to fetch');
    assert.equal(parseDeepen(sh(deepenScript({ dir }), dir)), 'found');
    assert.equal(ref(), before, 'upstream/master did not move');
    const got = parseChange(sh(changeScript({ dir }), dir));

    assert.equal(got.baseRef, 'upstream/master');
    assert.equal(got.defaultBase, src.shas[2]);
    assert.equal(got.shallow, '', 'nothing more to fetch once a base is found');
    assert.deepEqual(got.files.map((f) => f.path), ['pr-2-1.txt', 'pr-2-2.txt']);
  } finally {
    fs.rmSync(src.dir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a deepening that finds nothing is kept, so the view does not try again by itself', () => {
  const src = source({ commits: 3 });
  // Its own files, so its commits are not the same commits as the branch's (same content, message
  // and second would make them identical, and so shared history).
  const other = source({ commits: 2, file: 'g.txt' });
  const dir = cloneOf(src.dir, ['--single-branch'], '');

  try {
    // An upstream with no history in common with the branch at all.
    execFileSync('git', ['remote', 'add', 'upstream', `file://${ other.dir }`], { cwd: dir });
    execFileSync('git', ['fetch', '-q', '--depth=1', 'upstream', 'master:refs/remotes/upstream/master'], { cwd: dir });
    execFileSync('git', ['update-ref', '-d', 'refs/remotes/origin/master'], { cwd: dir });
    execFileSync('git', ['remote', 'set-head', 'origin', '-d'], { cwd: dir, stdio: 'pipe' });
    assert.equal(parseChange(sh(changeScript({ dir }), dir)).shallow, 'untried');
    assert.equal(parseDeepen(sh(deepenScript({ dir }), dir)), 'failed');
    assert.equal(fs.readFileSync(path.join(dir, '.git', 'dev-review-deepen'), 'utf8').trim(), 'failed', 'the outcome is kept');
    // Read again: either the clone is whole now, or it says the last try failed - not "untried".
    assert.ok(['', 'failed'].includes(parseChange(sh(changeScript({ dir }), dir)).shallow));
    assert.deepEqual(parseChange(sh(changeScript({ dir }), dir)).noBase, ['upstream/master'], 'and still says it found no base');
  } finally {
    for (const d of [src.dir, other.dir, dir]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

test('with no branch to have come from, it says so and shows what is not committed, rather than nothing', () => {
  const { dir } = repo();

  try {
    execFileSync('git', ['update-ref', '-d', 'refs/remotes/origin/master'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n2\nthree\nfour\n');
    const got = parseChange(sh(changeScript({ dir }), dir));

    assert.deepEqual(got.noBase, []);
    assert.equal(got.baseRef, '');
    assert.equal(got.files[0].additions, 1, 'only the uncommitted line');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the untracked files past the cap are counted, so the view can say what it left out', () => {
  const { dir } = repo();

  try {
    for (let i = 0; i < 45; i++) {
      fs.writeFileSync(path.join(dir, `new-${ String(i).padStart(2, '0') }.txt`), 'x\n');
    }

    fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'index.js'), 'x\n');
    const got = parseChange(sh(changeScript({ dir }), dir));

    assert.equal(got.untracked, 45, 'what an install leaves in node_modules is not counted');
    assert.equal(got.files.filter((f) => f.status === 'added').length, 40);
    assert.ok(got.files.filter((f) => f.status === 'added').every((f) => f.untracked), 'and each is marked untracked');
    assert.ok(!got.files.some((f) => f.path.includes('node_modules')));
    assert.ok(!got.files.find((f) => f.path === 'a.txt').untracked);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
