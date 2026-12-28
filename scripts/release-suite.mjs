#!/usr/bin/env node
// The suite as a release runs it: with the environment the release Job gives its `build` step and nothing of this
// shell's, from the root of the checkout, as many files at a time. A test that takes one of those variables for its own,
// or that needs something only a workspace has, fails here before it fails a release (0.3.1070 took four tries).
//
//   node scripts/release-suite.mjs [test file…]     every test when none is named
//
// Not the same as the Job: its image has only what node:24 has, and /yarn-cache is a folder there (here, an empty one).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_RUNNER_GATE_SECONDS, RELEASE_RUNNER_PKG, releaseRunnerJob } from '../pkg/dev-extension/dev-api/release-runner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TESTS = `pkg/${ RELEASE_RUNNER_PKG }/tests`;
const REPO = 'example/dev-extension';
const build = releaseRunnerJob({
  version: '0.0.0', sha: '0'.repeat(40), workspace: 'release-suite', helper: '', remote: `https://github.com/${ REPO }.git`, image: `ghcr.io/example/dev-workspace@sha256:${ '0'.repeat(64) }`,
}).spec.template.spec.initContainers.find((step) => step.name === 'build');
const script = build.command.at(-1);
const flags = /node (--test .*--test-concurrency=\d+) /.exec(script)?.[1];
const home = /^export HOME=(\S+)$/m.exec(script)?.[1];

if (!flags || !home) {
  throw new Error('The build step in dev-api/release-runner.mjs no longer runs its tests the way this script reads it.');
}
const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'release-suite-'));
const env = {
  // REPO is a setting of the cluster, which this shell has not read.
  PATH: process.env.PATH, ...Object.fromEntries(build.env.map((e) => [e.name, e.value])), REPO, HOME: home, YARN_CACHE_FOLDER: cache,
};

// The step shortens its wait for a busy node when the shared cache is there, as it is in every release.
if (env.GATE_SECONDS === String(RELEASE_RUNNER_GATE_SECONDS)) {
  env.GATE_SECONDS = /&& GATE_SECONDS=(\d+)$/m.exec(script)?.[1] || env.GATE_SECONDS;
}
const named = process.argv.slice(2).map((file) => path.resolve(file));
const files = named.length ? named : fs.readdirSync(path.join(ROOT, TESTS)).filter((f) => f.endsWith('.test.mjs')).map((f) => `${ TESTS }/${ f }`);
const { status } = spawnSync('nice', ['-n', '10', 'node', ...flags.split(' '), ...files], { cwd: ROOT, env, stdio: 'inherit' });

fs.rmSync(cache, { recursive: true, force: true });
process.exitCode = status ?? 1;
