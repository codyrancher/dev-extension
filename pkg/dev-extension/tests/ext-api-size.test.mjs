// external-services-api's source goes into its ConfigMap the way dev-api's does: the page PUTs it
// through Rancher's proxy, which refuses a request body over 1 MiB with a 500 ("http: request body
// too large"), and a write that fails is a release that never runs (api.ts, ensureSourceConfigMap).
// scripts/gen-ext-api.mjs ships it without its comments; this holds it under a budget, so a service
// that outgrows the proxy is a failing test rather than a cluster that stops updating. The budget is
// smaller than dev-api's; it left room for Jira and Confluence, which moved here in step B2, and
// still leaves room for the agents' credential helper in B3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const generated = fs.readFileSync(path.join(here, '..', 'ext-api.generated.ts'), 'utf8');
const source = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

/** What external-services-api may ship as, as the PUT carries it: a third of what the proxy allows. */
const EXT_API_BUDGET = 350_000;

test('the shipped external-services-api, as the PUT carries it, is under its budget', () => {
  const asSent = JSON.stringify({ 'server.mjs': source, version: '0.0.0' }).length;

  assert.ok(asSent < EXT_API_BUDGET, `${ asSent } bytes as JSON; the budget is ${ EXT_API_BUDGET } and the proxy refuses 1048576`);
});

test('the shipped external-services-api carries no comments and still runs as a module', () => {
  assert.doesNotMatch(source, /^\s*\/\/ /m, 'a line comment survived');
  assert.doesNotMatch(source, /^\s*\/\*\*/m, 'a doc comment survived');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shipped-ext-')), 'server.mjs');

  fs.writeFileSync(file, source);
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });

  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  assert.equal(check.status, 0, check.stderr);
});

test('the committed bundle is what the generator writes from the source', () => {
  const check = spawnSync(process.execPath, [path.join(here, '..', '..', '..', 'scripts', 'gen-ext-api.mjs'), '--check'], { encoding: 'utf8' });

  assert.equal(check.status, 0, 'ext-api.generated.ts is stale: run node scripts/gen-ext-api.mjs');
});
