// Live dev Phase 4: the Live tab in the drawer (agents/docs/live-dev/plan.md §11, "Phase 4, as built").
//
// The Live tab went when the live build became always on (the owner's word, 2026-11-16): the drawer's pinned tab
// (LivePanel.vue), its Changes view (LiveChanges.vue), its roads and rules (live-tab.ts, live-panel.mjs) and the phone
// list's Live row are gone, and with them Ask, the build's log and Ship. The global conversations are told where the
// live checkout is instead (seed/agent/session-claude.md), and tests/live-always.test.mjs holds that the tab is gone.
//
// What is left of this phase, and checked here: workspace-diff.mjs, which the Live tab's Changes shared with the Review
// tab, split from git's own output against a real checkout, the Review tab's one copy of it, and the browser's trap in
// it, no host function kept as a property.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { parseWorkspaceDiff } from '../workspace-diff.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('workspace-diff.mjs, on git\'s own output from a real checkout: added, modified and removed files, a name with a space, sorted', (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    t.skip('no git here');

    return;
  }
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p4-diff-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...args], { cwd: repo, stdio: 'pipe' }).toString();
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };

  try {
    git('init', '-q');
    put('pkg/dev-extension/index.ts', 'one\ntwo\n');
    put('pkg/dev-extension/dev-api/server.mjs', 'a\n');
    put('pkg/dev-extension/old.ts', 'gone\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    put('pkg/dev-extension/index.ts', 'one\ntwo\nthree\n');
    put('pkg/dev-extension/dev-api/server.mjs', 'b\n');
    put('pkg/dev-extension/components/New Thing.vue', '<template />\n');
    fs.rmSync(path.join(repo, 'pkg/dev-extension/old.ts'));
    git('add', '-A');
    const files = parseWorkspaceDiff(git('diff', '--cached'));

    assert.deepEqual(files.map((f) => [f.path, f.status, f.additions, f.deletions, f.binary]), [
      ['pkg/dev-extension/components/New Thing.vue', 'added', 1, 0, false],
      ['pkg/dev-extension/dev-api/server.mjs', 'modified', 1, 1, false],
      ['pkg/dev-extension/index.ts', 'modified', 1, 0, false],
      ['pkg/dev-extension/old.ts', 'removed', 0, 1, false],
    ]);
    assert.match(files.find((f) => f.path.endsWith('index.ts')).patch, /^@@ -1,2 \+1,3 @@\n one\n two\n\+three$/);
    assert.deepEqual(parseWorkspaceDiff(''), []);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
  // The Review tab's one copy: it reads a checkout's changes through branch-review.mjs, which splits them here.
  const review = read('components/WorkspaceReview.vue');
  const reading = read('branch-review.mjs');

  assert.match(reading, /import \{ parseWorkspaceDiff \} from '\.\/workspace-diff\.mjs';/);
  assert.match(reading, /files: {7}parseWorkspaceDiff\(diffText\)/);
  assert.match(review, /const change = parseChange\(out\);/);
  assert.match(review, /files\.value = change\.files as ChangedFile\[\];/);
  for (const source of [review, reading]) {
    assert.doesNotMatch(source, /function parseDiff\(/, 'one copy');
  }
});

test('no browser host function is kept as a property or called off its object in workspace-diff.mjs', () => {
  const HOST = 'setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|fetch|queueMicrotask|addEventListener|removeEventListener|dispatchEvent|reload|replaceState|getItem|setItem|removeItem|getElementById|createElement|open';
  const code = read('workspace-diff.mjs').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '\'\'');

  assert.doesNotMatch(code, new RegExp(`(?:[:=,(]|return)\\s*(?:window\\.|globalThis\\.|self\\.)?(?:${ HOST })\\s*[,;)}\\]]`), 'keeps a host function as a value');
  assert.doesNotMatch(code, /\.(setTimeout|clearTimeout|setInterval|clearInterval)\(/, 'calls a timer as a method');
  assert.doesNotMatch(code, /window\s*\[/, 'reads no window[name]');
});
