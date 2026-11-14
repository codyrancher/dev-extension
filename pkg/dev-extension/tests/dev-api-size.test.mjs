// What the page writes into the dev-api ConfigMap has to pass Rancher's proxy, which refuses a
// request body over 1 MiB with a 500 ("http: request body too large"). 0.3.766's commented source
// made the PUT 1,062,123 bytes, the write failed, and the page rolled dev-api onto the source it
// already had (api.ts, ensureWorkspaceApi). scripts/gen-dev-api.mjs now ships the server without
// its comments; this holds it under a budget that leaves room for the agent seed (about 15 KB of
// base64), the ConfigMap's metadata and JSON's escaping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const generated = fs.readFileSync(path.join(here, '..', 'dev-api.generated.ts'), 'utf8');
const source = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

/** The proxy's limit, less what the rest of the PUT costs, less room to grow into before it bites. */
const BUDGET = 900_000;

test('the shipped dev-api, as the PUT carries it, is under the budget the proxy leaves', () => {
  const asSent = JSON.stringify({ 'server.mjs': source }).length;

  assert.ok(asSent < BUDGET, `${ asSent } bytes as JSON; the budget is ${ BUDGET } and the proxy refuses 1048576`);
});

test('the shipped dev-api carries no comments and still runs as a module', () => {
  assert.doesNotMatch(source, /^\s*\/\/ /m, 'a line comment survived');
  assert.doesNotMatch(source, /^\s*\/\*\*/m, 'a doc comment survived');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shipped-')), 'server.mjs');

  fs.writeFileSync(file, source);
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });

  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  assert.equal(check.status, 0, check.stderr);
});

test('a page whose write of the source fails does not roll dev-api onto the old one', () => {
  const api = fs.readFileSync(path.join(here, '..', 'api.ts'), 'utf8');
  const at = api.indexOf("const written = await devFetch(url, { method: 'PUT'");

  assert.ok(at > 0, 'the PUT is checked');
  assert.match(api.slice(at, at + 1600), /if \(written\) \{\s+await rollWorkspaceApi\(namespace, base\);/);
});
