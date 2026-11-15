// ui-aggregator-api's source goes into its ConfigMap the way dev-api's and external-services-api's do:
// the page PUTs it through Rancher's proxy, which refuses a request body over 1 MiB with a 500, and a
// write that fails is a release that never runs (api.ts, ensureSourceConfigMap). It is held far under
// that on purpose: this process should stay small and boring, since every change to it rolls it and a
// process that does not come up stalls namespace deletion on the cluster (docs/data-model/
// refactor-plan.md, "Step C"). A step that needs more than this budget should say why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const generated = fs.readFileSync(path.join(here, '..', 'ui-aggregator-api.generated.ts'), 'utf8');
const source = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

/** What ui-aggregator-api may ship as, as the PUT carries it. */
const UI_AGG_BUDGET = 60_000;

test('the shipped ui-aggregator-api, as the PUT carries it, is under its budget', () => {
  const asSent = JSON.stringify({ 'server.mjs': source, version: '0.0.0' }).length;

  assert.ok(asSent < UI_AGG_BUDGET, `${ asSent } bytes as JSON; the budget is ${ UI_AGG_BUDGET } and the proxy refuses 1048576`);
});

test('the shipped ui-aggregator-api carries no comments, no import of its own modules, and still runs as a module', () => {
  assert.doesNotMatch(source, /^\s*\/\/ /m, 'a line comment survived');
  assert.doesNotMatch(source, /^\s*\/\*\*/m, 'a doc comment survived');
  assert.doesNotMatch(source, /from '\.\//, 'every module of its own is inlined');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shipped-agg-')), 'server.mjs');

  fs.writeFileSync(file, source);
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });

  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  assert.equal(check.status, 0, check.stderr);
});

test('the committed bundle is what the generator writes from the source', () => {
  const check = spawnSync(process.execPath, [path.join(here, '..', '..', '..', 'scripts', 'gen-ui-aggregator-api.mjs'), '--check'], { encoding: 'utf8' });

  assert.equal(check.status, 0, 'ui-aggregator-api.generated.ts is stale: run node scripts/gen-ui-aggregator-api.mjs');
});
