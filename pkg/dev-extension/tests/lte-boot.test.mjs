/**
 * The Leased workspace's boot (lte.ts LTE_SCRIPT), run for real with sh: the half that runs as uid 1000, in a scratch
 * folder standing in for /workspaces, with a stand-in `yarn`. A failed install must stop the boot rather than end in
 * "[workspace] ready" (a `|| true` in the one `&&` list used to forgive it), and a good one must write .install-done,
 * save the template and say ready. And the root half makes the shared caches before it drops to uid 1000, which a
 * fresh node needs (issue #138).
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { WORKSPACE_REAPER } from '../workspace-reaper.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'lte.ts'), 'utf8');

/** LTE_SCRIPT as the App carries it: its array, evaluated with the toolbelt it names. */
function lteScript() {
  const start = source.indexOf('const LTE_SCRIPT = [');
  const end = source.indexOf("].join(' && ');\n", start);

  assert.ok(start > 0 && end > start, 'LTE_SCRIPT is where this test reads it');
  const body = source.slice(start + 'const LTE_SCRIPT = '.length, end + "].join(' && ')".length);

  // eslint-disable-next-line no-new-func
  return new Function('TOOLBELT', 'WORKSPACE_REAPER', `return ${ body };`)('jq', WORKSPACE_REAPER);
}

/** The half that runs as uid 1000: what setpriv is handed, between its quotes. */
function ownerHalf(script) {
  const open = "--init-groups /bin/sh -c '";
  const at = script.indexOf(open);

  assert.ok(at > 0);

  return script.slice(at + open.length, script.lastIndexOf("'"));
}

/** Run the owner's half in a scratch tree, with `yarn` exiting `yarnExit` (and making node_modules when it succeeds). */
function boot(root, yarnExit) {
  const bin = path.join(root, 'bin');

  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'yarn'), `#!/bin/sh\necho yarn-ran >> "${ root }/yarn-calls"\n[ ${ yarnExit } = 0 ] && mkdir -p node_modules/pkg && echo installed\nexit ${ yarnExit }\n`, { mode: 0o755 });
  const half = ownerHalf(lteScript());

  // The reaper would hold the boot open as PID 1 does; tests/workspace-reaper.test.mjs runs it.
  assert.ok(half.endsWith(` && ${ WORKSPACE_REAPER }`), 'the boot ends in the reaper');
  const script = half
    .replaceAll('/workspaces/', `${ root }/`)
    .replaceAll('${install}', 'ws')
    .replaceAll('${repo}', 'example/other')
    .replace(WORKSPACE_REAPER, 'true');
  const run = spawnSync('sh', ['-c', script], { env: { ...process.env, PATH: `${ bin }:${ process.env.PATH }` }, encoding: 'utf8' });

  return { code: run.status, out: run.stdout || '', err: run.stderr || '' };
}

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lte-boot-'));

  // A checkout already there, so the boot neither clones nor fetches.
  fs.mkdirSync(path.join(root, 'ws', 'dashboard', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'ws', 'dashboard', 'yarn.lock'), '# lockfile\n');

  return root;
}

const haveSh = spawnSync('sh', ['-c', 'true']).status === 0;

test('a failed install stops the boot: it says so, exits non-zero, and never says the tree is ready', { skip: !haveSh && 'no sh here' }, () => {
  const root = scratch();

  try {
    const run = boot(root, 1);

    assert.notEqual(run.code, 0, 'the container exits, so Kubernetes starts it again');
    assert.doesNotMatch(run.out, /\[workspace\] ready/);
    assert.match(run.err, /\[workspace\] yarn install failed/);
    assert.ok(!fs.existsSync(path.join(root, 'ws', 'dashboard', '.install-done')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a good install writes .install-done, saves the template, says ready; the next boot does not install again', { skip: !haveSh && 'no sh here' }, () => {
  const root = scratch();

  try {
    const first = boot(root, 0);

    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /\[workspace\] ready: the tree is at /);
    assert.ok(fs.existsSync(path.join(root, 'ws', 'dashboard', '.install-done')));
    assert.equal(fs.readdirSync(path.join(root, '.shared', 'template')).length, 1, 'the template of this lockfile saved');

    const second = boot(root, 1);

    assert.equal(second.code, 0, 'installed already: a broken yarn is never run');
    assert.equal(fs.readFileSync(path.join(root, 'yarn-calls'), 'utf8').trim().split('\n').length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the root half makes the shared caches and gives them to node before it drops to uid 1000 (issue #138)', () => {
  const script = lteScript();
  const drop = script.indexOf('exec setpriv --reuid=1000');
  const make = script.indexOf('mkdir -p $SHARED/yarn $SHARED/npm $SHARED/template $SHARED/cypress $SHARED/playwright');
  const give = script.indexOf('chown node:node $SHARED $SHARED/yarn $SHARED/npm $SHARED/template $SHARED/cypress $SHARED/playwright');

  assert.ok(make > 0 && give > make && drop > give);
  // No bare `|| true` left in either half's `&&` list: each forgiving line keeps it inside its own parentheses.
  for (const half of [script.slice(0, drop), ownerHalf(script)]) {
    for (const line of topLevel(half)) {
      if (/\|\| true/.test(line)) {
        assert.match(line.trim(), /^\(.*\)$/s, line.slice(0, 80));
      }
    }
  }
});

/** A `&&` list split where it is not inside parentheses or braces (a `case` is taken out first: its `)` are not pairs). */
function topLevel(list) {
  const text = list.replace(/case .*? esac/g, 'case');
  const parts = [];
  let depth = 0;
  let from = 0;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];

    if (c === '(' || c === '{') {
      depth++;
    } else if (c === ')' || c === '}') {
      depth--;
    } else if (depth === 0 && text.startsWith(' && ', i)) {
      parts.push(text.slice(from, i));
      from = i + 4;
    }
  }
  parts.push(text.slice(from));

  return parts;
}
