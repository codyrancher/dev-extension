// What the page writes into the dev-api ConfigMap has to pass Rancher's proxy, which refuses a
// request body over 1 MiB with a 500 ("http: request body too large"). 0.3.766's commented source
// made the PUT 1,062,123 bytes, the write failed, and the page rolled dev-api onto the source it
// already had (api.ts, ensureWorkspaceApi). scripts/gen-dev-api.mjs then shipped the server without
// its comments, and since the server kept growing it now ships it gzipped behind a loader: the
// ConfigMap's `server.mjs` is dev-api/loader.mjs, and the server is `server.mjs.gz.b64` beside it.
//
// So the budget is on what the PUT carries now, the loader, the payload and the seed together, under
// a figure that leaves room for the ConfigMap's metadata and JSON's escaping. The plain server has a
// cap of its own, far above that, because the loader holds it in memory and writes it to a file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DEV_API_LOADER, DEV_API_PAYLOAD, devApiSource, devApiAsSent } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const source = devApiSource();

/** The proxy's limit, less what the rest of the PUT costs, less room to grow into before it bites. */
const BUDGET = 900_000;

/** The plain server's cap: not the proxy's business any more, but a sane size to unpack and copy out. */
const SOURCE_CAP = 3_000_000;

/**
 * The agent seed as the page sends it: gzipped in the browser (api.ts, gzipBase64), then base64.
 * node's default level stands in for the browser's CompressionStream, which lands within a few bytes.
 */
function seedAsSent() {
  const text = read('agent-seed.generated.ts');
  const seed = JSON.parse(text.slice(text.indexOf('= {') + 2, text.lastIndexOf('};') + 1).replace(/,\s*\}$/, '}'));

  return zlib.gzipSync(JSON.stringify(seed)).toString('base64');
}

test('what the PUT carries - the loader, the payload and the seed - is under the budget the proxy leaves', () => {
  const asSent = devApiAsSent({ 'seed.json.gz.b64': seedAsSent(), version: '0.0.000' });

  assert.ok(asSent < BUDGET, `${ asSent } bytes as JSON; the budget is ${ BUDGET } and the proxy refuses 1048576`);
});

test('the plain server stays under its own cap, and the payload is really compressed', () => {
  const bytes = Buffer.byteLength(source);

  assert.ok(bytes < SOURCE_CAP, `the server is ${ bytes } bytes unpacked; the cap is ${ SOURCE_CAP }`);
  assert.ok(DEV_API_PAYLOAD.length < bytes / 2, `the payload is ${ DEV_API_PAYLOAD.length } characters for ${ bytes } bytes of server`);
});

test('the loader is small, and is the only thing the ConfigMap carries uncompressed', () => {
  assert.ok(DEV_API_LOADER.length < 4_000, `the loader is ${ DEV_API_LOADER.length } bytes`);
  assert.match(DEV_API_LOADER, /'server\.mjs\.gz\.b64'/);
  assert.doesNotMatch(DEV_API_LOADER, /function sweepHousekeeping/);
});

test('the shipped dev-api carries no comments, and it and its loader still run as modules', () => {
  assert.doesNotMatch(source, /^\s*\/\/ /m, 'a line comment survived');
  assert.doesNotMatch(source, /^\s*\/\*\*/m, 'a doc comment survived');
  assert.doesNotMatch(DEV_API_LOADER, /^\s*\/\//m, 'a comment survived in the loader');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipped-'));

  try {
    for (const [name, text] of [['server.mjs', source], ['loader.mjs', DEV_API_LOADER]]) {
      fs.writeFileSync(path.join(dir, name), text);
      const check = spawnSync(process.execPath, ['--check', path.join(dir, name)], { encoding: 'utf8' });

      assert.equal(check.status, 0, `${ name }: ${ check.stderr }`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the server does not look for itself, which would find the loader\'s copy and not the mount', () => {
  // It runs from a copy under the temporary directory, so a path worked out from its own URL points
  // there. The loader gives the mount as DEV_API_SOURCE_DIR instead (dev-api/loader.mjs).
  assert.doesNotMatch(source, /import\.meta|__dirname|__filename/);
  // Every import left after inlining is one of node's own, which resolve from anywhere.
  for (const [, from] of source.matchAll(/^import[^'"]*['"]([^'"]+)['"];?$/gm)) {
    assert.match(from, /^node:/, from);
  }
});

test('the page writes the loader and the payload together, under the names the loader reads', () => {
  const api = read('api-bootstrap.ts');
  const files = read('workspace-api.ts');

  assert.match(api, /const data = \{ \.\.\.WORKSPACE_API_FILES, 'seed\.json\.gz\.b64': await gzipBase64\(JSON\.stringify\(AGENT_SEED\)\), version: OUR_VERSION \};/);
  assert.match(files, /'server\.mjs':\s+DEV_API_LOADER,\s+'server\.mjs\.gz\.b64':\s+DEV_API_PAYLOAD,\s+\};/);
  // The Deployment still runs `server.mjs`, which is the loader now.
  assert.match(api, /command: \['node', '\/seed\/server\.mjs'\]/);
});

test('a page whose write of the source fails does not roll dev-api onto the old one', () => {
  const api = read('api-bootstrap.ts');
  // Since step B1 the write is one helper for every service the page installs (dev-api's and
  // external-services-api's), which answers whether the PUT landed; each caller rolls only on that.
  const helper = api.slice(api.indexOf('async function ensureSourceConfigMap('), api.indexOf('\n}\n', api.indexOf('async function ensureSourceConfigMap(')));
  const at = helper.indexOf('const written = await put(existing)');

  assert.ok(at > 0, 'the PUT is checked');
  assert.match(helper, /const put = \(over: any\) => \{[\s\S]*?return devFetch\(url, \{ method: 'PUT', body: JSON\.stringify\(\{ \.\.\.over, metadata, data \}\) \}\)\.then\(\(\) => noteInstall\([^)]*\)\);\n\s+\};/);
  // Since live dev's Phase 5c a write that only put the release label back (under a pin naming this release) rolls nothing either.
  // Since chats P1 a conflict is read again and written once more (tests/installer-source-conflict.test.mjs); any
  // other failure is said, and answers false.
  assert.match(helper.slice(at, at + 1400), /\.then\(\(\) => true\)\.catch\(async\(e: any\) => \{\n\s+if \(e\?\.status === 409\) \{\n\s+return afterConflict\(\);\n\s+\}\n\n\s+return notWritten\(e\);\n\s+\}\);\s+(?:\/\/[^\n]*\n\s+)?return written && changed;/);
  assert.match(helper, /function notWritten\(e: any\): boolean \{[\s\S]*?console\.error\([\s\S]*?return false;\n {2}\}/);
  assert.equal((helper.match(/return true/g) || []).length, 0, 'nothing but the PUT answers true');
  assert.match(api, /if \(await ensureSourceConfigMap\(base, namespace, API_NAME, labels, data\)\) \{\s+await rollWorkspaceApi\(namespace, base\);/);
  // external-services-api's since multi-user P1's verification: rolled when the write landed, unless its template's rewrite
  // already rolled it (tests/multiuser-p1-ext-api-template.test.mjs).
  assert.match(api, /const sourced = await ensureSourceConfigMap\(base, namespace, EXT_API_NAME, [^)]*\);\s+if \(!await ensureTemplate\(namespace, EXT_API_NAME, objects\.deployment, base\) && sourced\) \{\s+await rollDeployment\(namespace, EXT_API_NAME, base\);/);
});
