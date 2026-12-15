// The release Job's node_modules cache is used only when a whole copy was made (dev-api/release-runner.mjs). 0.3.890's
// cold build cached node_modules with `cp -al` from the Job's emptyDir to the hostPath cache: two filesystems, so every
// hard link failed, the error was dropped, and 1182 empty folders stayed. 0.3.891's build linked to them and 18 tests
// could not load a package. These run the runner's own lines in bash, with `cp -al` failing the way it did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { RELEASE_RUNNER_BUILD, RELEASE_CACHE_DONE } from '../dev-api/release-runner.mjs';

const lines = RELEASE_RUNNER_BUILD.split('\n');
const from = lines.findIndex((l) => l.startsWith('CACHE_NM='));
const to = lines.findIndex((l, i) => i > from && l === 'fi');
const install = lines.slice(from, to + 1).join('\n');

/** The install step in `dir`, with the cache under `cache`; answers what it printed and whether yarn ran. */
function run(dir, cache) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'yarn.lock'), 'lock\n');
  const script = [
    'set -u',
    `cd ${ JSON.stringify(dir) }`,
    'FAST_JOB=1; RUN=""; L="$PWD/log"; mkdir -p "$L"',
    'fail() { echo "FAIL $*"; exit 1; }',
    'yarn() { echo yarn-ran >> "$L/ran"; mkdir -p node_modules/pkg-a; echo "module.exports = 1;" > node_modules/pkg-a/index.js; }',
    // Across filesystems: the folders are made, then every hard link fails.
    'cp() { if [ "$1" = "-al" ]; then (cd "$2" && find . -type d) | while read -r d; do mkdir -p "$3/$d"; done; return 1; fi; command cp "$@"; }',
    install.replaceAll('/yarn-cache/', `${ cache }/`),
  ].join('\n');
  const out = execFileSync('bash', ['-c', script], { encoding: 'utf8' });

  return { out, yarn: fs.existsSync(path.join(dir, 'log', 'ran')) };
}

test('a cold build caches a whole copy when hard links fail, and the next build uses it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-cache-'));
  const cache = path.join(tmp, 'cache');
  const first = run(path.join(tmp, 'one'), cache);
  const nm = fs.readdirSync(path.join(cache, '.release-cache')).map((d) => path.join(cache, '.release-cache', d, 'node_modules'))[0];

  assert.equal(first.yarn, true);
  assert.ok(fs.existsSync(path.join(nm, 'pkg-a', 'index.js')), 'the files are in the cache, not only the folders');
  assert.ok(fs.existsSync(path.join(nm, RELEASE_CACHE_DONE)), 'marked whole');
  assert.deepEqual(fs.readdirSync(path.dirname(nm)), ['node_modules'], 'no half copy left beside it');

  const second = run(path.join(tmp, 'two'), cache);

  assert.equal(second.yarn, false, 'the whole copy is used');
  assert.match(fs.readFileSync(path.join(tmp, 'two', 'log', 'install.log'), 'utf8'), /cached node_modules/);
  assert.equal(fs.readFileSync(path.join(tmp, 'two', 'node_modules', 'pkg-a', 'index.js'), 'utf8'), 'module.exports = 1;\n');
  assert.ok(!fs.existsSync(path.join(tmp, 'two', 'node_modules', RELEASE_CACHE_DONE)), 'the marker is not linked in');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a skeleton without the marker is never read: the build installs and replaces it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-cache-'));
  const cache = path.join(tmp, 'cache');
  const sha = execFileSync('bash', ['-c', 'printf "lock\\n" | sha1sum | cut -c1-12'], { encoding: 'utf8' }).trim();
  const nm = path.join(cache, '.release-cache', sha, 'node_modules');

  fs.mkdirSync(path.join(nm, 'pkg-a'), { recursive: true });
  const built = run(path.join(tmp, 'one'), cache);

  assert.equal(built.yarn, true, '0.3.891\'s first build linked to this and failed its tests');
  assert.ok(fs.existsSync(path.join(nm, 'pkg-a', 'index.js')));
  assert.ok(fs.existsSync(path.join(nm, RELEASE_CACHE_DONE)));
  fs.rmSync(tmp, { recursive: true, force: true });
});
