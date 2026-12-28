// scripts/release-suite.mjs gives a test what the release Job's build step gives it, and nothing of the shell it was
// started from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseRunnerJob } from '../dev-api/release-runner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('a test runs with the Job\'s variables, from the root of the checkout, and its failure is the script\'s', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-suite-test-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = path.join(dir, 'seen.json');
  const file = path.join(dir, 'one.test.mjs');
  const run = (more) => {
    fs.writeFileSync(file, `import { test } from 'node:test'; import fs from 'node:fs';
test('one', () => { fs.writeFileSync(${ JSON.stringify(seen) }, JSON.stringify({ env: process.env, cwd: process.cwd(), cache: fs.statSync(process.env.YARN_CACHE_FOLDER).isDirectory() })); ${ more } });`);

    return spawnSync('node', [path.join(ROOT, 'scripts/release-suite.mjs'), file], { env: { ...process.env, TMUX: '/tmp/x,1,0', DEV_PROOF: 'spent' }, encoding: 'utf8' });
  };
  const passed = run('');

  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  const { env, cwd, cache } = JSON.parse(fs.readFileSync(seen, 'utf8'));
  const job = releaseRunnerJob({ version: '1.2.3', sha: 'a'.repeat(40), workspace: 'w', helper: '', image: `ghcr.io/example/dev-workspace@sha256:${ 'a'.repeat(64) }` });
  const given = job.spec.template.spec.initContainers.find((s) => s.name === 'build').env.map((e) => e.name);

  assert.deepEqual(given.filter((name) => !env[name]), [], 'every variable of the build step');
  // Node's test runner adds its own to each file it starts, and Linux shells PWD, OLDPWD, SHLVL and _.
  assert.deepEqual(Object.keys(env).filter((name) => !['PATH', 'HOME', 'PWD', 'OLDPWD', 'SHLVL', '_', ...given].includes(name) && !name.startsWith('NODE_')), []);
  assert.deepEqual([env.GATE_SECONDS, env.HOME, cwd, cache], ['15', '/tmp', ROOT, true]);
  assert.equal(run('throw new Error("no")').status, 1);
});
