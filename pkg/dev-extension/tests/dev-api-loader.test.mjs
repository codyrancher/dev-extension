// dev-api's loader (dev-api/loader.mjs), run as the pod runs it: `node <mount>/server.mjs`, with the
// gzipped server beside it as `server.mjs.gz.b64`, in a directory laid out the way the kubelet lays out
// a ConfigMap mount. Each test spawns the shipped loader on a small server of its own making, so what
// is tested is the text the ConfigMap will carry, and nothing in it needs a cluster.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { gzipBase64, shippedSource } from '../../../scripts/server-bundle.mjs';
import { DEV_API_LOADER, DEV_API_PAYLOAD, devApiSource } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const uid = process.getuid();

/**
 * A ConfigMap mount as the kubelet makes one: the keys in a timestamped directory, `..data` pointing
 * at it, and each key a link through `..data`. `payload` is the text of `server.mjs.gz.b64`, or
 * undefined for a mount without that key. The temporary directory is the test's own too, so the
 * loader's copies land where the test can look at them and nowhere else.
 */
function rig(t, payload) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-api-loader-'));
  const mount = path.join(base, 'seed');
  const stamped = path.join(mount, '..2026_11_15_01_02_03.000000001');
  const tmp = path.join(base, 'tmp');

  fs.mkdirSync(stamped, { recursive: true });
  fs.mkdirSync(tmp);
  fs.symlinkSync(path.basename(stamped), path.join(mount, '..data'));
  const key = (name, text) => {
    fs.writeFileSync(path.join(stamped, name), text);
    fs.symlinkSync(path.join('..data', name), path.join(mount, name));
  };

  key('server.mjs', DEV_API_LOADER);
  if (payload !== undefined) {
    key('server.mjs.gz.b64', payload);
  }
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  return {
    mount, tmp, cache: path.join(tmp, `dev-api-${ uid }`), entry: path.join(mount, 'server.mjs'),
  };
}

/** The loader started as the Deployment starts it, to completion. */
function runLoader(at) {
  return spawnSync(process.execPath, [at.entry], { encoding: 'utf8', env: { ...process.env, TMPDIR: at.tmp }, timeout: 20_000 });
}

/** A server that says where it is running from and what it was told, and then exits. */
const marker = (tag) => `import os from 'node:os';
console.log(JSON.stringify({ tag: ${ JSON.stringify(tag) }, url: import.meta.url, dir: process.env.DEV_API_SOURCE_DIR, argv: process.argv[1], cpus: os.cpus().length > 0 }));
`;

const said = (out) => JSON.parse(out.trim().split('\n').pop());

test('the loader starts the server beside it: it listens, answers, and is told the mount as the command named it', async(t) => {
  const at = rig(t, gzipBase64(`import http from 'node:http';
const server = http.createServer((req, res) => res.end(JSON.stringify({ dir: process.env.DEV_API_SOURCE_DIR, url: import.meta.url, argv: process.argv[1] })));
// A top-level await, as a real server's start may have, holds the loader's import until it settles.
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
console.log('LISTENING ' + server.address().port);
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`));
  const child = spawn(process.execPath, [at.entry], { env: { ...process.env, TMPDIR: at.tmp }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';

  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  t.after(() => child.kill('SIGKILL'));
  const port = await new Promise((resolve, reject) => {
    let out = '';

    child.stdout.on('data', (chunk) => {
      out += chunk;
      const listening = out.match(/LISTENING (\d+)/);

      if (listening) {
        resolve(Number(listening[1]));
      }
    });
    child.on('exit', (code) => reject(new Error(`the loader exited ${ code } before its server listened: ${ stderr }`)));
  });
  const answer = await (await fetch(`http://127.0.0.1:${ port }/`)).json();

  // The mount, not the timestamped directory behind it, which the kubelet deletes on its next swap.
  assert.equal(answer.dir, at.mount);
  assert.equal(answer.argv, at.entry);
  // The server runs from a copy named by its content in a directory only this user may use.
  assert.match(answer.url, new RegExp(`^file://${ at.cache }/server-[0-9a-f]{16}\\.mjs$`));
  const copy = fileURLToPath(answer.url);

  assert.equal(fs.statSync(at.cache).mode & 0o777, 0o700);
  assert.equal(fs.statSync(copy).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(at.cache), [path.basename(copy)], 'nothing half-written left beside it');

  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));

  child.kill('SIGTERM');
  assert.equal(await exited, 0, 'the server\'s own SIGTERM handling still applies under the loader');
});

test('a restart reuses its copy, another server gets a copy of its own, and a damaged copy is replaced', (t) => {
  const first = rig(t, gzipBase64(marker('one')));
  const ran = runLoader(first);

  assert.equal(ran.status, 0, ran.stderr);
  const copy = fileURLToPath(said(ran.stdout).url);
  const before = fs.statSync(copy);

  const again = runLoader(first);

  assert.equal(again.status, 0, again.stderr);
  assert.equal(said(again.stdout).url, said(ran.stdout).url);
  assert.equal(fs.statSync(copy).mtimeMs, before.mtimeMs, 'the copy was not written again');

  // Another release's server, with the same temporary directory: its own file, and the first untouched.
  fs.writeFileSync(path.join(first.mount, 'server.mjs.gz.b64'), gzipBase64(marker('two')));
  const other = runLoader(first);

  assert.equal(other.status, 0, other.stderr);
  assert.equal(said(other.stdout).tag, 'two');
  assert.notEqual(said(other.stdout).url, said(ran.stdout).url);
  assert.equal(fs.readdirSync(first.cache).length, 2);

  // A copy under the right name with the wrong content is written over, not run.
  fs.writeFileSync(path.join(first.mount, 'server.mjs.gz.b64'), gzipBase64(marker('one')));
  fs.writeFileSync(copy, 'console.log(JSON.stringify({ tag: "tampered" }));\n');
  const repaired = runLoader(first);

  assert.equal(repaired.status, 0, repaired.stderr);
  assert.equal(said(repaired.stdout).tag, 'one');
});

test('a payload that is missing, cut short, changed, empty or not gzip stops the pod with a line that says why', (t) => {
  const good = gzipBase64(marker('never'));
  const middle = Math.floor(good.length / 2);
  const flipped = good.slice(0, middle) + (good[middle] === 'A' ? 'B' : 'A') + good.slice(middle + 1);
  const cases = {
    missing:     undefined,
    'cut short': good.slice(0, middle),
    changed:     flipped,
    empty:       '',
    'not gzip':  marker('plain'),
  };

  for (const [name, payload] of Object.entries(cases)) {
    const ran = runLoader(rig(t, payload));

    assert.equal(ran.status, 1, `${ name }: exits 1`);
    assert.doesNotMatch(ran.stdout, /never|plain/, `${ name }: nothing ran`);
    assert.match(ran.stderr, /^dev-api: not starting: .*server\.mjs\.gz\.b64 is missing or is not gzip in base64: /m, name);
  }
});

test('a payload that unpacks to nothing, or to a server that does not load, also stops the pod', (t) => {
  const nothing = runLoader(rig(t, gzipBase64('')));

  assert.equal(nothing.status, 1);
  assert.match(nothing.stderr, /^dev-api: not starting: .*server\.mjs\.gz\.b64 unpacks to nothing$/m);

  const broken = runLoader(rig(t, gzipBase64('const a = 1;\nconst a = 2;\n')));

  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /^dev-api: not starting: the server in .*server\.mjs\.gz\.b64 did not load: SyntaxError/m);

  const throwing = runLoader(rig(t, gzipBase64('throw new Error(\'no cluster here\');\n')));

  assert.equal(throwing.status, 1);
  assert.match(throwing.stderr, /did not load: Error: no cluster here/);
});

test('a copy directory that others could write into is refused rather than run from', (t) => {
  const at = rig(t, gzipBase64(marker('never')));

  fs.mkdirSync(at.cache);
  fs.chmodSync(at.cache, 0o755);
  const ran = runLoader(at);

  assert.equal(ran.status, 1);
  assert.doesNotMatch(ran.stdout, /never/);
  assert.match(ran.stderr, /^dev-api: not starting: .*dev-api-\d+ is not a directory only this user can use$/m);
});

test('the payload is the same bytes for the same source, whatever the clock says', (t) => {
  const text = devApiSource().slice(0, 50_000);
  const now = Date.now;

  t.after(() => {
    Date.now = now;
  });
  Date.now = () => 0;
  const early = gzipBase64(text);

  Date.now = () => 4_102_444_800_000;
  assert.equal(gzipBase64(text), early);

  // The committed payload: a header with no time in it, and what unpacking and packing again gives back.
  const bytes = Buffer.from(DEV_API_PAYLOAD, 'base64');

  assert.deepEqual([...bytes.subarray(0, 10)], [0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 2, 3], 'gzip, deflate, no name, no time, level 9, unix');
  assert.equal(gzipBase64(zlib.gunzipSync(bytes).toString('utf8')), DEV_API_PAYLOAD);
});

test('the committed loader is dev-api/loader.mjs as the build ships it', async() => {
  assert.equal(DEV_API_LOADER, await shippedSource(path.join(here, '..', 'dev-api', 'loader.mjs')));
});
