// Every generated file is what its generator writes today. The page installs the generated file, and most tests read the
// source, so a generator that was not run again after an edit leaves a fix out of the release with the suite green (the
// certificate controller's, 2026-12-28). Each one takes `--check`, which writes nothing and fails on a stale file. One
// that does not know it would write the file and answer 0, so that is a failure too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const generators = fs.readdirSync(SCRIPTS).filter((name) => /^gen-.*\.mjs$/.test(name));
/** Where a script takes its `--check`: its own text, or the one the services' generators share. */
const takesCheck = (name) => {
  const text = fs.readFileSync(path.join(SCRIPTS, name), 'utf8');

  return text.includes("process.argv.includes('--check')") || /from '\.\/server-bundle\.mjs'/.test(text);
};

test('every generator is known here', () => {
  assert.ok(generators.length >= 8, generators.join(', '));
  assert.ok(fs.readFileSync(path.join(SCRIPTS, 'server-bundle.mjs'), 'utf8').includes("process.argv.includes('--check')"));
});

for (const name of generators) {
  test(`${ name }: what it writes is committed as it would write it now`, () => {
    // Asked first, and not run without it: it would write the file, and the check would pass by having done so.
    assert.ok(takesCheck(name), `${ name } takes --check`);
    const { status, stderr } = spawnSync(process.execPath, [path.join(SCRIPTS, name), '--check'], { cwd: ROOT, encoding: 'utf8' });

    assert.equal(status, 0, `stale: run node scripts/${ name }. ${ stderr }`);
  });
}
