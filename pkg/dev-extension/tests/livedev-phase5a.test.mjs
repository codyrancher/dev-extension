// Live dev Phase 5a: rollback prepared (docs/live-dev/plan.md §9, "Phase 5a, as built").
//
// What is checked here, in node:
//   - dev-api's GET / names its release: the route, its spec, the readiness probe that reads it, and the release
//     itself, worked out by release-copies.mjs from a mount the shipped loader has started a server from;
//   - the copy of each release's source: one generation of the mount, written aside and renamed into place, once per
//     release and service, swept to the newest RELEASE_COPY_KEEP by version with the running one kept, and listed by
//     GET /system/releases with each key's size and sha256;
//   - the pin: every installer that orders by version asks it before it writes (a static list, as C4's site table is
//     kept: the installers that order by version are the ones that read the pin), it is read once a page load, and
//     the installers themselves, run against a fake cluster, write byte for byte what 0.3.809's wrote with no pin, with
//     a pin naming this release and with a pin that cannot be read, and nothing with a pin naming another release;
//   - where it is said: Settings, the Dev menu's Live section, the product's log and `__devCalls.pin()`;
//   - the sizes: dev-api as sent and grown by Phase 5a's pieces alone; ui-aggregator-api untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { gzipBase64 } from '../../../scripts/server-bundle.mjs';
import { DEV_API_LOADER, devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED, LIVEDEV_P4_DEV_API } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { pageFiles, ENCLOSING, NOT_A_NAME, WRITE_SITE, SITES } from './page-write-sites.mjs';
import {
  RELEASE_COPY_DIR, RELEASE_COPY_KEEP, RELEASE_COPY_SERVICES, RELEASE_COPY_MANIFEST, RELEASE_COPY_LEFTOVER_MS, RELEASE_COPY_EVERY_MS,
  releaseCopyCompare, releaseCopyMount, releaseCopyRunning, releaseCopyOfConfigMap, releaseCopyHas, releaseCopyKeep, releaseCopySweep, releaseCopyList,
} from '../dev-api/release-copies.mjs';
import {
  RELEASE_PIN_NAMESPACE, RELEASE_PIN_NAME, RELEASE_PIN_KEY, releasePinOf, releasePinUnread, releasePinStops, releasePinLine, releasePinShort,
} from '../release-pin.mjs';
import { liveMenuView } from '../live-menu.mjs';
import { UI_AGG_APISERVICE } from '../ui-aggregator-api/names.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const OURS = JSON.parse(read('package.json')).version;
const io = {
  fs, path, crypto, zlib,
};
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p5a-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
let dirs = 0;
const freshDir = (name = 'd') => {
  const dir = path.join(scratch, `${ name }-${ ++dirs }`);

  fs.mkdirSync(dir, { recursive: true });

  return dir;
};

/** A ConfigMap mount as the kubelet lays one out: the keys in a timestamped directory, `..data` naming it, each key a link through it. */
function mount(keys, stamp = '..2026_11_16_01_02_03.000000001') {
  const dir = freshDir('seed');

  return swap(dir, keys, stamp);
}

/** The kubelet's swap: the next generation in a directory of its own, `..data` moved to it, the old one deleted. */
function swap(dir, keys, stamp) {
  const next = path.join(dir, stamp);
  const before = fs.existsSync(path.join(dir, '..data')) ? fs.realpathSync(path.join(dir, '..data')) : '';

  fs.mkdirSync(next);
  for (const [name, text] of Object.entries(keys)) {
    fs.writeFileSync(path.join(next, name), text);
    if (!fs.existsSync(path.join(dir, name))) {
      fs.symlinkSync(path.join('..data', name), path.join(dir, name));
    }
  }
  fs.symlinkSync(path.basename(next), path.join(dir, '..data.tmp'));
  fs.renameSync(path.join(dir, '..data.tmp'), path.join(dir, '..data'));
  if (before) {
    fs.rmSync(before, { recursive: true, force: true });
  }

  return dir;
}

/** dev-api's ConfigMap keys for a release, with a server of its own making as the payload. */
function devApiKeys(version, server = `console.log(${ JSON.stringify(version) });\n`) {
  return {
    'server.mjs': DEV_API_LOADER, 'server.mjs.gz.b64': gzipBase64(server), 'seed.json.gz.b64': gzipBase64('{}'), version,
  };
}
const unpackedSha = (keys) => sha(zlib.gunzipSync(Buffer.from(keys['server.mjs.gz.b64'], 'base64')));

// ── 1. GET / names the release ──────────────────────────────────────────────────────────────────

test('GET / answers { api: "ok", release } from the release read at start; its spec says so; the readiness probe still reads only its status', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /\['GET', \/\^\\\/\$\/, async\(\) => \(\{ api: 'ok', release: releaseCopyState\.release \}\)\],/);
  // The spec's entry says the field, and that it is '' rather than a guess.
  const spec = server.slice(server.indexOf('    \'/\': {'), server.indexOf('    \'/whoami\': {'));

  assert.match(spec, /operationId: 'health'/);
  assert.match(spec, /\{ api: "ok", release \}/);
  assert.match(spec, /is \\'\\' when the mount has moved on/);
  // Read once, at start, off the process's own mount as the loader names it, with the loader's word on what it ran.
  const state = server.slice(server.indexOf('const releaseCopyState = (() => {'), server.indexOf('})();', server.indexOf('const releaseCopyState = (() => {')));

  assert.match(state, /const dir = process\.env\.DEV_API_SOURCE_DIR \|\| '\/seed';/);
  assert.match(state, /releaseCopyRunning\(releaseCopyIo, state\.files, process\.env\.DEV_API_SOURCE_SHA256 \|\| ''\)/);
  assert.ok(server.indexOf('const releaseCopyState = (() => {') < server.indexOf('const routes = ['), 'known before the first request');
  // Who reads GET / today: the Deployment's readiness probe, which looks at the status alone, so the field changes
  // nothing for it. Nothing in the page, the services or the seed reads the body.
  assert.match(read('api.ts'), /readinessProbe: \{ httpGet: \{ path: '\/', port: API_PORT \}, periodSeconds: 10 \}/);
  for (const file of pageFiles()) {
    assert.doesNotMatch(read(file), /\.api === 'ok'|api: 'ok'/, `${ file } reads no GET / body`);
  }
});

test('the release: the mount\'s version while it still holds the server the loader started; never one the process does not run', () => {
  const keys = devApiKeys('0.3.810');
  const files = releaseCopyMount(io, mount(keys));

  assert.deepEqual(Object.keys(files), ['seed.json.gz.b64', 'server.mjs', 'server.mjs.gz.b64', 'version']);
  assert.deepEqual(releaseCopyRunning(io, files, unpackedSha(keys)), { release: '0.3.810', verified: true, why: '' });
  // The mount moved on after the loader read it: another server, so no release is named.
  const later = releaseCopyRunning(io, files, unpackedSha(devApiKeys('0.3.811')));

  assert.equal(later.release, '');
  assert.equal(later.verified, false);
  assert.match(later.why, /moved on after this process started: it holds 0\.3\.810's server/);
  // A loader from before Phase 5a says nothing: named, not vouched for.
  assert.deepEqual(releaseCopyRunning(io, files, ''), { release: '0.3.810', verified: false, why: 'the loader that started this process did not say which server it ran' });
  // A mount with no release in it, or a payload that does not unpack.
  assert.equal(releaseCopyRunning(io, { ...files, version: Buffer.from('main') }, unpackedSha(keys)).release, '');
  assert.match(releaseCopyRunning(io, { ...files, 'server.mjs.gz.b64': Buffer.from('nope') }, unpackedSha(keys)).why, /does not unpack/);
});

test('the shipped loader says which server it started, and the server finds its release on the mount from that', () => {
  // A server made of release-copies.mjs as the bundle inlines it: what dev-api does at start, printed instead of served.
  const module = read('dev-api/release-copies.mjs').replace(/^export /gm, '');
  const server = [
    'import fs from \'node:fs\'; import path from \'node:path\'; import zlib from \'node:zlib\'; import crypto from \'node:crypto\';',
    module,
    'const dir = process.env.DEV_API_SOURCE_DIR;',
    'console.log(JSON.stringify({ dir, ...releaseCopyRunning({ fs, path, zlib, crypto }, releaseCopyMount({ fs, path }, dir), process.env.DEV_API_SOURCE_SHA256 || \'\') }));',
  ].join('\n');
  const keys = devApiKeys('0.3.810', server);
  const at = mount(keys);
  const tmp = freshDir('tmp');
  const ran = spawnSync(process.execPath, [path.join(at, 'server.mjs')], { encoding: 'utf8', env: { ...process.env, TMPDIR: tmp }, timeout: 20_000 });

  assert.equal(ran.status, 0, ran.stderr);
  const said = JSON.parse(ran.stdout.trim().split('\n').pop());

  assert.deepEqual(said, {
    dir: at, release: '0.3.810', verified: true, why: '',
  });
  assert.match(DEV_API_LOADER, /process\.env\.DEV_API_SOURCE_SHA256 = sha;/);
});

// ── 2. The copies ───────────────────────────────────────────────────────────────────────────────

test('the mount is read as one generation: through ..data once, again when a swap lands mid-read, never two releases\' keys', () => {
  const dir = mount(devApiKeys('0.3.810'));
  // A swap between the readdir and a read: the old generation's directory is gone, and the read starts over on the new.
  let swapped = false;
  const racing = {
    ...io,
    fs: {
      ...fs,
      readFileSync(file, ...rest) {
        if (!swapped && file.endsWith('server.mjs.gz.b64')) {
          swapped = true;
          swap(dir, devApiKeys('0.3.811'), '..2026_11_16_01_09_09.000000002');
        }

        return fs.readFileSync(file, ...rest);
      },
    },
  };
  const files = releaseCopyMount(racing, dir);

  assert.ok(swapped);
  assert.equal(String(files.version), '0.3.811');
  assert.equal(String(zlib.gunzipSync(Buffer.from(String(files['server.mjs.gz.b64']), 'base64'))), 'console.log("0.3.811");\n', 'the payload of the same generation');
  // A plain directory (no kubelet) is read as it is; dotted names are never keys.
  const plain = freshDir('plain');

  fs.writeFileSync(path.join(plain, 'version'), '0.3.1');
  fs.writeFileSync(path.join(plain, '.hidden'), 'x');
  assert.deepEqual(Object.keys(releaseCopyMount(io, plain)), ['version']);
});

/**
 * An fs that records every write, rename and removal (paths from the workspaces mount, the copies' directory's parent),
 * and fails the test if a file is ever written under a copy's final name.
 */
function watchedIo(root) {
  const log = [];
  const base = path.dirname(root);
  const finals = () => fs.readdirSync(root).filter((n) => /^\d+\.\d+\.\d+$/.test(n)).flatMap((v) => fs.readdirSync(path.join(root, v)).map((s) => path.join(root, v, s)));
  const wrapped = {
    ...fs,
    writeFileSync(file, ...rest) {
      for (const final of finals()) {
        assert.ok(!file.startsWith(`${ final }/`), `written under a final name: ${ file }`);
      }
      log.push(['write', path.relative(base, file)]);

      return fs.writeFileSync(file, ...rest);
    },
    renameSync(from, to) {
      log.push(['rename', path.relative(base, from), path.relative(base, to)]);

      return fs.renameSync(from, to);
    },
    rmSync(target, ...rest) {
      log.push(['rm', path.relative(base, target)]);

      return fs.rmSync(target, ...rest);
    },
  };

  return { io: { ...io, fs: wrapped }, log };
}

test('a copy is written aside and renamed into place, once per release and service, and a second process\'s finds it whole', () => {
  const root = path.join(freshDir('dw'), RELEASE_COPY_DIR);
  const keys = devApiKeys('0.3.810');
  const files = releaseCopyMount(io, mount(keys));
  fs.mkdirSync(root);
  const watched = watchedIo(root);
  const first = releaseCopyKeep(watched.io, {
    root, version: '0.3.810', service: 'dev-api', files, at: '2026-11-16T00:00:00.000Z', tag: 'a',
  });

  assert.deepEqual(first, { kept: 'copied', dir: path.join(root, '0.3.810', 'dev-api') });
  // Every key and the manifest into `.part-`, then one rename: the copy appears whole or not at all.
  const writes = watched.log.filter(([what]) => what === 'write').map(([, file]) => file);

  assert.deepEqual(writes, ['seed.json.gz.b64', 'server.mjs', 'server.mjs.gz.b64', 'version', RELEASE_COPY_MANIFEST].map((n) => `.release/.part-0.3.810-dev-api-a/${ n }`));
  assert.deepEqual(watched.log.filter(([what]) => what === 'rename'), [['rename', '.release/.part-0.3.810-dev-api-a', '.release/0.3.810/dev-api']]);
  for (const [name, text] of Object.entries(keys)) {
    assert.equal(fs.readFileSync(path.join(first.dir, name), 'utf8'), text, name);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(first.dir, RELEASE_COPY_MANIFEST), 'utf8'));

  assert.deepEqual(manifest.files.version, { bytes: 7, sha256: sha('0.3.810') });
  assert.equal(manifest.at, '2026-11-16T00:00:00.000Z');
  // Once: the next start of the same release writes nothing.
  const mtime = fs.statSync(path.join(first.dir, 'server.mjs.gz.b64')).mtimeMs;

  watched.log.length = 0;
  assert.equal(releaseCopyKeep(watched.io, {
    root, version: '0.3.810', service: 'dev-api', files: { ...files, version: Buffer.from('changed') }, tag: 'b',
  }).kept, 'present');
  assert.deepEqual(watched.log, [], 'nothing written for a release already kept');
  assert.equal(fs.statSync(path.join(first.dir, 'server.mjs.gz.b64')).mtimeMs, mtime);
  // Two processes of one release at once: both look and find nothing, and the one that renames second keeps nothing of
  // its own.
  let looked = false;
  const racing = {
    ...io,
    fs: {
      ...fs,
      existsSync(p) {
        if (!looked && p === path.join(root, '0.3.811', 'dev-api')) {
          looked = true;

          return false;
        }

        return fs.existsSync(p);
      },
      renameSync(from, to) {
        if (!fs.existsSync(to)) {
          fs.mkdirSync(to, { recursive: true });
          fs.writeFileSync(path.join(to, 'version'), 'the other process');
        }

        return fs.renameSync(from, to);
      },
    },
  };

  assert.equal(releaseCopyKeep(racing, {
    root, version: '0.3.811', service: 'dev-api', files: devApiKeys('0.3.811'), tag: 'c',
  }).kept, 'present');
  assert.equal(fs.readFileSync(path.join(root, '0.3.811', 'dev-api', 'version'), 'utf8'), 'the other process', 'theirs stands');
  assert.deepEqual(fs.readdirSync(root).filter((n) => n.startsWith('.part-')), [], 'nothing half-written left');
  // What is not a release, a service or a key is refused before anything is written.
  assert.throws(() => releaseCopyKeep(io, {
    root, version: 'main', service: 'dev-api', files,
  }), /is not a release/);
  assert.throws(() => releaseCopyKeep(io, {
    root, version: '0.3.810', service: 'agents-api', files,
  }), /not a service whose source is kept/);
  assert.throws(() => releaseCopyKeep(io, {
    root, version: '0.3.812', service: 'dev-api', files: { '../x': 'y' },
  }), /cannot be a file/);
  assert.ok(releaseCopyHas(io, root, '0.3.810', 'dev-api'));
  assert.ok(!releaseCopyHas(io, root, '0.3.810', 'ui-aggregator-api'));
});

test('another service\'s ConfigMap is copied only as one release: its label and its version key agree', () => {
  const cm = (label, version, data = {}) => ({ metadata: { labels: { 'dev.rancher.io/version': label } }, data: { 'server.mjs': 'x', version, ...data } });

  assert.deepEqual(Object.keys(releaseCopyOfConfigMap(cm('0.3.810', '0.3.810'), 'external-services-api').files), ['server.mjs', 'version']);
  assert.equal(releaseCopyOfConfigMap(cm('0.3.810', '0.3.810'), 'x').version, '0.3.810');
  assert.match(releaseCopyOfConfigMap(cm('0.3.810', '0.3.809'), 'ui-aggregator-api').why, /label says 0\.3\.810 and its version key 0\.3\.809/);
  assert.equal(releaseCopyOfConfigMap(cm('', '0.3.810'), 'ui-aggregator-api').files, null);
  assert.equal(releaseCopyOfConfigMap({ metadata: {} }, 'ui-aggregator-api').files, null);
});

test('the sweep keeps the newest ten by version and the one running, renames before it removes, and touches nothing else', () => {
  const root = path.join(freshDir('dw'), RELEASE_COPY_DIR);
  const versions = ['0.3.9', '0.3.10', '0.3.99', '0.3.100', '0.3.799', '0.3.800', '0.3.801', '0.3.802', '0.3.803', '0.3.804', '0.3.805', '0.3.806', '0.3.810'];

  fs.mkdirSync(root);
  for (const v of versions) {
    releaseCopyKeep(io, {
      root, version: v, service: 'dev-api', files: { version: v },
    });
  }
  // Phase 5b's lock, an interrupted copy (fresh and old) and a half-removed release (old).
  fs.writeFileSync(path.join(root, 'lock.json'), '{}');
  fs.mkdirSync(path.join(root, '.part-0.3.811-dev-api-fresh'));
  fs.mkdirSync(path.join(root, '.part-0.3.700-dev-api-old'));
  fs.mkdirSync(path.join(root, '.gone-0.3.600-old'));
  const old = new Date(Date.now() - RELEASE_COPY_LEFTOVER_MS - 60_000);

  fs.utimesSync(path.join(root, '.part-0.3.700-dev-api-old'), old, old);
  fs.utimesSync(path.join(root, '.gone-0.3.600-old'), old, old);
  const watched = watchedIo(root);
  const swept = releaseCopySweep(watched.io, { root, protect: ['0.3.10'], tag: 't' });

  assert.deepEqual(swept.kept, ['0.3.810', '0.3.806', '0.3.805', '0.3.804', '0.3.803', '0.3.802', '0.3.801', '0.3.800', '0.3.799', '0.3.100', '0.3.10'], 'ten by version (0.3.100 after 0.3.99), and 0.3.10 because it runs');
  assert.deepEqual(swept.removed, ['0.3.99', '0.3.9']);
  assert.deepEqual(swept.leftovers.sort(), ['.gone-0.3.600-old', '.part-0.3.700-dev-api-old']);
  // Each release renamed aside first, then removed: a listing never meets half of one.
  for (const v of swept.removed) {
    const at = watched.log.findIndex(([what, from]) => what === 'rename' && from === `.release/${ v }`);

    assert.ok(at >= 0, `${ v } renamed`);
    assert.deepEqual(watched.log[at + 1], ['rm', `.release/.gone-${ v }-t`]);
  }
  assert.ok(!watched.log.some(([what, target]) => what === 'rm' && /^\.release\/\d/.test(target)), 'no release removed in place');
  assert.deepEqual(fs.readdirSync(root).sort(), [...swept.kept, '.part-0.3.811-dev-api-fresh', 'lock.json'].sort());
  assert.equal(RELEASE_COPY_KEEP, 10);
  assert.deepEqual(releaseCopySweep(io, { root: path.join(root, 'absent') }), { kept: [], removed: [], leftovers: [] });
  assert.ok(releaseCopyCompare('0.3.100', '0.3.99') > 0 && releaseCopyCompare('0.4.0', '0.3.999') > 0 && releaseCopyCompare('0.3.8', '0.3.8') === 0);
});

test('GET /system/releases lists the copies newest first, each key\'s size and sha256 as on the disk, and whether that is what was copied', () => {
  const root = path.join(freshDir('dw'), RELEASE_COPY_DIR);
  const keys = devApiKeys('0.3.810');

  fs.mkdirSync(root);
  releaseCopyKeep(io, {
    root, version: '0.3.809', service: 'dev-api', files: devApiKeys('0.3.809'), at: 'earlier',
  });
  releaseCopyKeep(io, {
    root, version: '0.3.810', service: 'dev-api', files: keys, at: 'now',
  });
  releaseCopyKeep(io, {
    root, version: '0.3.810', service: 'external-services-api', files: { 'server.mjs': 'ext', version: '0.3.810' }, at: 'now',
  });
  const listed = releaseCopyList(io, root);

  assert.deepEqual(listed.map((r) => r.version), ['0.3.810', '0.3.809']);
  assert.deepEqual(Object.keys(listed[0].services), ['dev-api', 'external-services-api']);
  const dev = listed[0].services['dev-api'];

  assert.equal(dev.at, 'now');
  assert.equal(dev.intact, true);
  assert.deepEqual(dev.files.map((f) => f.name), ['seed.json.gz.b64', 'server.mjs', 'server.mjs.gz.b64', 'version']);
  assert.deepEqual(dev.files.find((f) => f.name === 'server.mjs.gz.b64'), { name: 'server.mjs.gz.b64', bytes: keys['server.mjs.gz.b64'].length, sha256: sha(keys['server.mjs.gz.b64']) });
  assert.equal(dev.bytes, Object.values(keys).reduce((n, text) => n + Buffer.byteLength(text), 0));
  // A key changed on the disk since: no longer intact.
  fs.appendFileSync(path.join(root, '0.3.810', 'dev-api', 'version'), '\n');
  assert.equal(releaseCopyList(io, root)[0].services['dev-api'].intact, false);
  assert.deepEqual(releaseCopyList(io, path.join(root, 'absent')), []);
  // The route, its spec, and what the answer carries (never the keys themselves).
  const server = read('dev-api/server.mjs');

  assert.match(server, /\['GET', \/\^\\\/system\\\/releases\$\/, async\(\) => releaseCopyAnswer\(\)\],/);
  assert.match(server, /    '\/system\/releases': \{\n      get: \{\n        operationId: 'readReleases',/);
  const answer = server.slice(server.indexOf('function releaseCopyAnswer()'), server.indexOf('\n}\n', server.indexOf('function releaseCopyAnswer()')));

  for (const field of ['release:', 'verified:', 'why:', 'mount:', 'root:', 'keep:', 'pending:', 'checkedAt:', 'last:', 'sweep:', 'copies:']) {
    assert.ok(answer.includes(field), field);
  }
  assert.doesNotMatch(answer, /^\s+files:|\.\.\.state\b/m, 'the mount\'s keys are not served');
  assert.match(answer, /copies: +releaseCopyList\(releaseCopyIo, RELEASE_ROOT\)/);
});

test('who copies what, and when: its own release by every process, the other two by the holder, on a slow clock, under /dev-workspaces/.release', () => {
  const server = read('dev-api/server.mjs');
  const tick = server.slice(server.indexOf('async function releaseCopyTick()'), server.indexOf('\n}\n', server.indexOf('async function releaseCopyTick()')));
  const sibling = server.slice(server.indexOf('async function releaseCopySibling('), server.indexOf('\n}\n', server.indexOf('async function releaseCopySibling(')));

  assert.match(server, /const RELEASE_ROOT = path\.join\(WORKSPACES_ROOT, RELEASE_COPY_DIR\);/);
  assert.equal(RELEASE_COPY_DIR, '.release');
  assert.deepEqual(RELEASE_COPY_SERVICES, ['dev-api', 'external-services-api', 'ui-aggregator-api']);
  // Its own keys by every process; the files let go once copied, kept for the next tick when the copy failed.
  assert.ok(tick.indexOf('if (state.files)') < tick.indexOf('if (auto.holder)'));
  assert.match(tick, /service: 'dev-api', files, at,/);
  assert.match(tick, /state\.files = null;/);
  // The other two by the holder, from their ConfigMaps: labels first, the source only for a release with no copy.
  assert.match(tick, /if \(auto\.holder\) \{\n\s+for \(const service of RELEASE_COPY_SERVICES\.filter\(\(name\) => name !== 'dev-api'\)\)/);
  assert.match(sibling, /accept: 'application\/json;as=PartialObjectMetadata;g=meta\.k8s\.io;v=v1'/);
  assert.ok(sibling.indexOf('releaseCopyHas(') < sibling.indexOf('await k8s(url)'), 'the copy looked for before the source is read');
  assert.match(sibling, /if \(e\?\.status === 404\) \{\n\s+return \{\n\s+version: '', kept: 'absent'/, 'a cluster without the service is no failure');
  // The sweep keeps the running release whatever its age.
  assert.match(tick, /releaseCopySweep\(releaseCopyIo, \{ root: RELEASE_ROOT, protect: state\.release \? \[state\.release\] : \[\] \}\)/);
  // The clock: a few seconds in, again once the Lease has settled, then every ten minutes.
  assert.match(server, /setTimeout\(\(\) => releaseCopyTick\(\)\.catch\([^\n]*\), 5_000\);\n\s+setTimeout\(\(\) => releaseCopyTick\(\)\.catch\([^\n]*\), 90_000\);\n\s+setInterval\(\(\) => releaseCopyTick\(\)\.catch\([^\n]*\), RELEASE_COPY_EVERY_MS\);/);
  assert.equal(RELEASE_COPY_EVERY_MS, 600_000);
  // dev-api already reads every ConfigMap (its ClusterRole's configmaps rule), so nothing new is granted for this.
  assert.match(read('api.ts'), /apiGroups: \[''\], resources: \['configmaps'\], verbs: \['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'\]/);
  // The workspaces mount is writable already (reconcileApiMounts), and housekeeping never takes a dotted directory.
  assert.match(read('dev-api/housekeeping.mjs'), /!e\.name\.startsWith\('\.'\)/);
});

// ── 3. The pin: which installers read it ────────────────────────────────────────────────────────

/** Each page function a line matching `pattern` is in, by `file:function`, as C4's table names sites. */
function functionsWith(pattern, skip = () => false) {
  const found = new Set();

  for (const file of pageFiles()) {
    const lines = read(file).split('\n');

    lines.forEach((line, i) => {
      if (!pattern.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line) || /^import |^\s+\w+,.*\bfrom\b|^} from /.test(line) || skip(line)) {
        return;
      }
      let name = '';

      for (let j = i; j >= 0 && !name; j--) {
        for (const enclosing of ENCLOSING) {
          const m = enclosing.exec(lines[j]);

          if (m && !NOT_A_NAME.has(m[1])) {
            name = m[1];
            break;
          }
        }
      }
      found.add(`${ file }:${ name || '?' }`);
    });
  }

  return [...found].sort();
}

/** A function's body as the source has it, from its head to the brace that closes it. */
function bodyOf(file, name) {
  const text = read(file);
  const at = text.search(new RegExp(`^(?:export )?(?:async )?function ${ name }\\(`, 'm'));

  assert.ok(at >= 0, `${ file }: ${ name }`);

  return text.slice(at, text.indexOf('\n}\n', at));
}

/*
 * The installers that order by version: every function in the page that compares releases to decide whether to
 * write. The definitions of the comparisons are not installers.
 */
const ORDERING = /\b(?:laterThan|olderThan|shouldRewrite)\(/;
const COMPARISONS = /^(?:export )?(?:async )?function (?:laterThan|olderThan|shouldRewrite)\(/;
/*
 * And the drivers that write the same objects as one of them without the order: ensureCurrent creates what
 * replaceIfStale keeps current (the agent seed, its Deployment and what they need), so under a pin it must not make
 * a missing one of another release either. Each is named with its reason, and must call an installer that orders.
 */
const DRIVERS = {
  'ensure.ts:ensureCurrent': 'creates the agent objects replaceIfStale orders by version',
};
const ORDERED = [
  'api.ts:ensureSourceConfigMap', 'api.ts:ensureUiAggregatorApi', 'api.ts:ensureUiAggregatorApiService', 'api.ts:ensureVersioned',
  'apps.ts:ensureDefaultApp', 'ensure.ts:replaceIfStale',
];

test('every installer that orders by version reads the pin, and only those: the two lists are one', () => {
  // The comparisons' own bodies (shouldRewrite asks olderThan) decide nothing about writing.
  const ordered = functionsWith(ORDERING, (line) => COMPARISONS.test(line)).filter((key) => !/:(?:laterThan|olderThan|shouldRewrite)$/.test(key));

  assert.deepEqual(ordered, ORDERED, 'the installers that order by version (a new one is added here, and reads the pin)');
  const pinned = functionsWith(/\binstallPinned\(/, (line) => /^export async function installPinned\(/.test(line));

  assert.deepEqual(pinned, [...ORDERED, ...Object.keys(DRIVERS)].sort(), 'the installers that read the pin');
  for (const driver of Object.keys(DRIVERS)) {
    const [file, name] = driver.split(':');

    assert.ok(ORDERED.some((key) => key.startsWith(`${ file }:`) && bodyOf(file, name).includes(`${ key.split(':')[1] }(`)), `${ driver } drives an installer that orders`);
  }
  // Each asks first, before any write and before any read of what it would write, and returns when the pin says so.
  // An install site of C4's table keeps the live build's guard in front of it (tests/livedev-phase2.test.mjs).
  for (const key of pinned) {
    const [file, name] = key.split(':');
    const body = bodyOf(file, name);
    const asked = body.indexOf('installPinned(');
    const first = body.split('\n').findIndex((line) => WRITE_SITE.test(line) || /devFetch\(|createIfAbsent\(|store\.dispatch\(/.test(line));
    const askedLine = body.slice(0, asked).split('\n').length - 1;

    assert.ok(asked > 0, key);
    assert.ok(first < 0 || askedLine < first, `${ key } asks the pin before it reads or writes anything`);
    assert.match(body.slice(asked - 'if (await '.length), /^if \(await installPinned\([^\n]*\)\) \{\n\s+return(?: false)?;\n\s+\}/, `${ key } returns when pinned`);
    if (SITES[key]?.includes('install')) {
      assert.ok(body.indexOf('if (CHANNEL === \'live\')') < asked, `${ key }: the live guard first`);
    }
  }
  // The neutral answers: no source written means nothing to roll.
  assert.match(bodyOf('api.ts', 'ensureSourceConfigMap'), /if \(await installPinned\(`configmaps\/\$\{ name \}`\)\) \{\n\s+return false;/);
});

test('the pin is read in one place, once a page load, on local, as the person through Steve; nothing in the page writes it', () => {
  const api = read('api.ts');
  const reader = api.slice(api.indexOf('export function releasePin()'), api.indexOf('\n}\n', api.indexOf('export function releasePin()')));

  assert.match(reader, /if \(!releasePinRead\) \{/);
  assert.match(reader, /devFetch\(`\$\{ clusterBase\(DEFAULT_CLUSTER\) \}\/v1\/configmaps\/\$\{ RELEASE_PIN_NAMESPACE \}\/\$\{ RELEASE_PIN_NAME \}`\)/);
  assert.match(bodyOf('api.ts', 'installPinned'), /const pin = await releasePin\(\);/);
  for (const file of pageFiles()) {
    const text = read(file);

    if (file !== 'api.ts' && file !== 'release-pin.mjs') {
      assert.doesNotMatch(text, /RELEASE_PIN_NAME|'dev-release'|releasePinOf\(/, `${ file } reads the pin through releasePin() alone`);
    }
  }
  assert.deepEqual(functionsWith(/\breleasePin\(\)/, (line) => /^export function releasePin\(\)/.test(line)), ['api.ts:installPinned', 'components/LiveMenu.vue:handler', 'pages/Settings.vue:readPin']);
  assert.equal(RELEASE_PIN_NAMESPACE, 'dev-system');
  assert.equal(RELEASE_PIN_NAME, 'dev-release');
  assert.equal(RELEASE_PIN_KEY, 'pin');
  // No write of it anywhere in the page: Phase 5c's runner and Ship tab write it; the owner can, as themselves.
  assert.ok(!Object.keys(SITES).some((key) => /releasePin|[Pp]inned|ReleasePin/.test(key)), 'no write site of the pin in C4\'s table');
  assert.doesNotMatch(reader, /method:/, 'the one request is a GET');
});

// ── 4. The pin's rules ──────────────────────────────────────────────────────────────────────────

test('what a read of dev-release means: a pin, none, or unreadable (taken as none, and said)', () => {
  assert.deepEqual(releasePinOf({ data: { pin: ' 0.3.802 ', reason: 'checks failed', at: '2026-11-16T01:00:00Z' } }), {
    state: 'pin', pin: '0.3.802', reason: 'checks failed', at: '2026-11-16T01:00:00Z', why: '',
  });
  assert.equal(releasePinOf({ data: { pin: '' } }).state, 'none');
  assert.equal(releasePinOf({ data: {} }).state, 'none');
  assert.equal(releasePinOf(null).state, 'none');
  assert.equal(releasePinUnread(Object.assign(new Error('HTTP 404'), { status: 404 })).state, 'none');
  assert.deepEqual(releasePinUnread(Object.assign(new Error('configmaps "dev-release" is forbidden'), { status: 403 })), {
    state: 'unreadable', pin: '', reason: '', at: '', why: 'configmaps "dev-release" is forbidden',
  });
  // Only a pin naming another release stops a tab.
  const pin = releasePinOf({ data: { pin: '0.3.802' } });

  assert.equal(releasePinStops(pin, '0.3.810'), true);
  assert.equal(releasePinStops(pin, '0.3.802'), false);
  assert.equal(releasePinStops(releasePinOf(null), '0.3.810'), false);
  assert.equal(releasePinStops(releasePinUnread({ status: 500 }), '0.3.810'), false);
  assert.equal(releasePinStops(null, '0.3.810'), false);
  // What Settings and the log say.
  assert.equal(releasePinLine(pin, '0.3.810'), 'Pinned to 0.3.802: this tab runs 0.3.810, so it installs nothing.');
  assert.equal(releasePinLine({ ...pin, reason: 'checks failed', at: 'x' }, '0.3.802'), 'Pinned to 0.3.802, this release (checks failed, set x): installs follow the version order.');
  assert.equal(releasePinLine(releasePinOf(null), '0.3.810'), 'No release pin: installs follow the version order.');
  assert.match(releasePinLine(releasePinUnread({ status: 403, message: 'forbidden' }), '0.3.810'), /^The release pin could not be read \(forbidden\), so installs follow the version order\.$/);
  assert.equal(releasePinLine(null, '0.3.810'), 'Reading the release pin...');
  assert.equal(releasePinShort(pin, '0.3.810'), 'pinned to 0.3.802 · this tab installs nothing');
  assert.equal(releasePinShort(pin, '0.3.802'), 'pinned to 0.3.802, this release');
  assert.equal(releasePinShort(pin, '0.3.810', true), 'release pinned to 0.3.802');
  assert.equal(releasePinShort(releasePinOf(null), '0.3.810'), '');
});

test('the Dev menu\'s Live section says the pin for an admin, whatever the slot is doing; nobody else sees it', () => {
  const pin = releasePinOf({ data: { pin: '0.3.802' } });
  const stable = { active: 'stable', build: 0 };

  for (const record of [undefined, { state: 'off' }, { bound: { workspace: 'lte-x' }, build: { serving: 2, build: 2, state: 'ok' }, plugin: 'present' }]) {
    const view = liveMenuView({
      admin: true, tab: stable, record, pin, release: '0.3.810',
    });

    assert.equal(view.pin, 'pinned to 0.3.802 · this tab installs nothing');
    assert.equal(view.pinStops, true);
  }
  assert.equal(liveMenuView({
    admin: true, tab: stable, record: { state: 'off' }, pin, release: '0.3.802',
  }).pinStops, false);
  assert.equal(liveMenuView({
    admin: true, tab: { active: 'live', build: 3 }, record: { state: 'off' }, pin, release: '0.3.810',
  }).pin, 'release pinned to 0.3.802');
  assert.equal(liveMenuView({
    admin: false, tab: stable, record: { state: 'off' }, pin, release: '0.3.810',
  }).pin, '');
  assert.equal(liveMenuView({ admin: true, tab: stable, record: { state: 'off' } }).pin, '', 'no pin, nothing said');
  // Drawn by LiveMenu.vue under the slot's line, from the one read a load, asked for an admin only.
  const vue = read('components/LiveMenu.vue');

  assert.match(vue, /data-testid="dev-menu-live-pin"/);
  assert.match(vue, /pin: this\.pin, release: OUR_VERSION,/);
  assert.match(vue, /handler\(admin\) \{\n\s+if \(!admin \|\| this\.stopLive\) \{\n\s+return;\n\s+\}[^]*?releasePin\(\)\.then\(\(pin\) => \{\n\s+this\.pin = pin;/);
});

test('Settings says the pin in About, and above everything while it keeps this tab from installing, naming what it held back', () => {
  const vue = read('pages/Settings.vue');

  assert.match(vue, /data-testid="settings-pin"\n\s+:data-state="pin \? pin\.state : 'loading'"\n\s+:data-pin="pin \? pin\.pin : ''"/);
  assert.match(vue, /<Banner\n\s+v-if="pinStops"\n\s+color="warning"\n\s+class="dev-settings__install"\n\s+data-testid="settings-pin-banner"/);
  assert.match(vue, /v-for="what in pinSkipped"/);
  assert.match(vue, /async readPin\(\) \{\n\s+this\.pin = await releasePin\(\);\n\s+this\.pinSkipped = pinnedInstalls\(\);/);
  assert.match(vue, /return releasePinLine\(this\.pin, OUR_VERSION\);/);
  // And `__devCalls.pin()`, beside the page's other probes.
  assert.match(read('page-calls.ts'), /w\.__devCalls\.pin = \(\) => releasePinProbe\?\.\(\) \?\? null;/);
  assert.match(read('api.ts'), /setReleasePinProbe\(\(\) => \(\{\n\s+release: OUR_VERSION, read: releasePinKnown, stops: releasePinStops\(releasePinKnown, OUR_VERSION\), skipped: pinnedInstalls\(\),\n\}\)\);/);
});

// ── 5. The installers, run: 0.3.809's writes with no pin, nothing under another release's pin ─────────

const BASELINE = 'd88ec35f';

/** A file as 0.3.809 had it, or null where this checkout has no history to read it from. */
function baseline(file) {
  try {
    return execFileSync('git', ['-c', 'safe.directory=*', '-C', ROOT, 'show', `${ BASELINE }:pkg/dev-extension/${ file }`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}
const BASE = { api: baseline('api.ts'), ensure: baseline('ensure.ts'), apps: baseline('apps.ts') };
const HAS_BASELINE = !!(BASE.api && BASE.ensure && BASE.apps);

/** A function of a TypeScript source, cut out whole and its types taken out. */
function fnFrom(src, name) {
  const at = src.search(new RegExp(`^(?:export )?(?:async )?function ${ name }\\(`, 'm'));

  assert.ok(at >= 0, name);

  return stripTypeScriptTypes(src.slice(at, src.indexOf('\n}\n', at) + 3));
}
const url = (file) => pathToFileURL(path.join(PKG, file)).href;

/**
 * The installers of one tree as a module: api.ts's ensureSourceConfigMap, ensureVersioned and ensureUiAggregatorApi
 * with what they call, ensure.ts whole, pod.ts's createIfAbsent and apps.ts's ensureDefaultApp, over a devFetch that
 * is the fake cluster and stubs for what is not about versions (the App bodies, the CRDs). The pin's reader is this
 * tree's own where it has one.
 */
function installersOf({ api, ensure, apps }) {
  const pod = read('pod.ts');
  const pinned = api.includes('export async function installPinned(');
  const pinBlock = pinned ? stripTypeScriptTypes(api.slice(api.indexOf('let releasePinRead'), api.indexOf('}));\n', api.indexOf('setReleasePinProbe(() => ({')) + 4)) : '';
  const ensureTs = stripTypeScriptTypes(ensure).replace(/^import [^;]*? from '\.\/[^']+';\n/gms, '');

  return [
    `import { uiAggregatorObjects, uiAggMerge, UI_AGG_OWNED, UI_AGG_AUTH_READER } from '${ url('ui-aggregator-install.mjs') }';`,
    `import { UI_AGG_NAME, UI_AGG_APISERVICE, UI_AGG_CALLERS, UI_AGG_GROUP, UI_AGG_SERVICE_PORT, UI_AGG_STATE_PATH, UI_AGG_SCALERS, UI_AGG_READERS, UI_AGG_WRITERS, UI_AGG_KUBE_WRITERS, UI_AGG_STREAMERS } from '${ url('ui-aggregator-api/names.mjs') }';`,
    `import { RELEASE_PIN_NAMESPACE, RELEASE_PIN_NAME, releasePinOf, releasePinUnread, releasePinStops, releasePinLine } from '${ url('release-pin.mjs') }';`,
    'const T = globalThis.__p5a;',
    // Retries far off are counted, not run; the CRDs' short waits are run at once.
    'const setTimeout = (fn, ms) => { T.timers.push(ms); if (ms <= 2000) { Promise.resolve().then(fn); } return 0; };',
    'const CHANNEL = \'stable\';',
    'const DEFAULT_CLUSTER = \'local\';',
    'let BASE = \'/k8s/clusters/local\';',
    'const AGENT_BASE = \'/k8s/clusters/local\';',
    `const OUR_VERSION = '${ OURS }';`,
    'const VERSION_LABEL = \'dev.rancher.io/version\';',
    'const DEV_SYSTEM_NAMESPACE = \'dev-system\';',
    'const RESTART_ANNOTATION = \'dev.rancher.io/restarted-at\';',
    'const UI_AGG_SERVER = \'the aggregator, as shipped\';',
    'const UI_AGG_RETRY_S = [20, 40, 80, 160];',
    'let uiAggRetries = 0;',
    'const installFailures = new Map();',
    'async function devFetch(path, init = {}) { return T.fetch(path, init); }',
    'function note(scope, what) { T.said.push([\'note\', scope, what]); }',
    'const log = { record(entry) { T.said.push([\'record\', entry.source, entry.detail]); } };',
    'function setReleasePinProbe(probe) { T.probe = probe; }',
    // apps.ts's world, but for the Apps' own bodies and the CRDs, which are not about versions.
    'const APP = \'appsplus.io.app\';',
    'function appsPlusAvailable(store) { return store.available; }',
    'async function ensureAppsPlusCrds() { T.writes.push(\'crds\'); return true; }',
    'const appBody = (name) => () => ({ apiVersion: \'appsplus.io/v1alpha1\', kind: \'App\', metadata: { name, annotations: {} }, spec: { description: name, templates: [{ name: \'a.yaml\', content: name }] } });',
    'const rancherWorkspaceApp = appBody(\'rancher-dev\'); const dashboardPreviewApp = appBody(\'dashboard-preview\'); const devBrowserApp = appBody(\'dev-browser\');',
    'const rancherSingleApp = appBody(\'rancher-single\'); const rancherShareApp = appBody(\'rancher-share\'); const rancherMasterApp = appBody(\'rancher-master\'); const labVpnApp = appBody(\'lab-vpn\');',
    'const lteApps = () => [appBody(\'lte-workspace\')(), appBody(\'lte-tool\')()];',
    'const DEFINITION_ANNOTATION = \'dev.rancher.io/definition\'; const DEFINITION_ANNOTATION_V2 = \'dev.rancher.io/definition-v2\'; const DEFINITION_ANNOTATION_V3 = \'dev.rancher.io/definition-v3\'; const DEFINITION_ANNOTATION_V4 = \'dev.rancher.io/definition-v4\';',
    'const LEGACY_FINGERPRINTS = {}; const LEGACY_FINGERPRINTS_V2 = {}; const LEGACY_FINGERPRINTS_V3 = {}; const LEGACY_FINGERPRINTS_V4 = {};',
    'const DEFINITION_STAMP = \'dev.rancher.io/definition-stamp\';',
    `function extensionVersion() { return '${ OURS }'; }`,
    ...['clusterBase', 'laterThan', 'noteInstall', 'installProblems', 'ensure', 'ensureDevNamespace', 'rollDeployment', 'ensureSourceConfigMap', 'ensureVersioned', 'ensureUiAggregatorApi', 'ensureUiAggregatorApiService'].map((name) => fnFrom(api, name)),
    pinBlock,
    ...['objectPath', 'objectExists', 'createIfAbsent'].map((name) => fnFrom(pod, name)),
    ensureTs,
    ...['ensureDefaultApp', 'shouldRewrite', 'olderThan', 'definitionVersion'].map((name) => fnFrom(apps, name)),
    'T.fns = { ensureSourceConfigMap, ensureUiAggregatorApi, ensureCurrent, ensureDefaultApp, installProblems, releasePin: typeof releasePin === \'function\' ? releasePin : null, pinnedInstalls: typeof pinnedInstalls === \'function\' ? pinnedInstalls : null };',
  ].join('\n');
}

const variants = {};

function variantFile(name, sources) {
  if (!variants[name]) {
    variants[name] = path.join(scratch, `installers-${ name }.mjs`);
    fs.writeFileSync(variants[name], installersOf(sources));
  }

  return variants[name];
}

const clone = (o) => JSON.parse(JSON.stringify(o));
const VL = 'dev.rancher.io/version';
const K = '/k8s/clusters/local';
const STATUS = /^\/k8s\/clusters\/local\/api\/v1\/namespaces\/dev-system\/services\/https:[^/]+\/proxy/;
const PIN_PATH = `${ K }/v1/configmaps/dev-system/dev-release`;
// The time a roll stamps on the pod template: the one thing two runs cannot agree on, and nothing to do with versions.
const normal = (text) => String(text).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<now>');

/** A fake cluster through Steve: GET (and its slim read), POST into a collection, PUT and PATCH; every request kept. */
function cluster(objects, pin) {
  const state = new Map(Object.entries(clone(objects)));
  let rv = 100;
  const fail = (status) => Object.assign(new Error(`HTTP ${ status }`), { status });

  return {
    state,
    fetch(T, full, init) {
      const method = String(init.method || 'GET').toUpperCase();
      const [p, query = ''] = full.split('?');

      if (method === 'GET') {
        T.reads.push(normal(full));
        if (p === PIN_PATH) {
          if (pin === undefined || pin === null) {
            throw fail(404);
          }
          if (pin === 'unreadable') {
            throw fail(403);
          }

          return { data: { pin } };
        }
        if (STATUS.test(p)) {
          return {
            ready: true, caBundle: 'Q0E=', release: OURS, why: '',
          };
        }
        if (!state.has(p)) {
          throw fail(404);
        }
        const got = clone(state.get(p));

        if (/exclude=data/.test(query)) {
          delete got.data;
          delete got.metadata.annotations;
        }

        return got;
      }
      const body = init.body ? JSON.parse(init.body) : null;

      T.writes.push(normal(`${ method } ${ full } ${ init.body || '' }`));
      if (method === 'POST') {
        const meta = body?.metadata || {};
        const at = meta.namespace ? `${ p }/${ meta.namespace }/${ meta.name }` : `${ p }/${ meta.name }`;

        if (state.has(at)) {
          throw fail(409);
        }
        state.set(at, { ...body, metadata: { ...meta, resourceVersion: String(++rv) } });

        return state.get(at);
      }
      if (!state.has(p)) {
        throw fail(404);
      }
      if (method === 'PUT') {
        state.set(p, { ...body, metadata: { ...body.metadata, resourceVersion: String(++rv) } });
      }

      return state.get(p);
    },
  };
}

/** The agent's install steps as agent.ts shapes them: a source and a Deployment ordered by version, a Service by fingerprint only, a namespace created once. */
function agentSteps(version, fingerprint) {
  const step = (id, type, name, metadata, extra = {}) => ({
    id, label: `${ type } ${ name }`, description: id, type, uiType: type, namespace: type === 'namespaces' ? undefined : 'dev-agents', name, body: () => ({ apiVersion: 'v1', kind: id, metadata: { ...(type === 'namespaces' ? {} : { namespace: 'dev-agents' }), name, ...clone(metadata) }, ...extra }),
  });
  const note = { 'barn.rancher.io/source-version': fingerprint };

  return [
    step('namespace', 'namespaces', 'dev-agents', {}),
    step('agent-source', 'configmaps', 'dev-agent', { labels: { app: 'dev-agent', [VL]: version }, annotations: note }, { data: { 'boot.sh': fingerprint } }),
    step('agent-deployment', 'apps.deployments', 'dev-agent', { labels: { app: 'dev-agent', [VL]: version }, annotations: note }, { spec: { replicas: 1 } }),
    step('agents-api-service', 'services', 'agents-api', { labels: { app: 'dev-agent' }, annotations: note }, { spec: { ports: [] } }),
  ];
}

/** A page load's installers, in the order the page runs them, against `world`; what went on the wire. */
async function load(file, world, { pin, available = true, run } = {}) {
  const T = {
    reads: [], writes: [], timers: [], said: [], probe: null,
  };
  const fake = cluster(world, pin);

  T.fetch = (p, init) => fake.fetch(T, p, init);
  globalThis.__p5a = T;
  await import(`${ pathToFileURL(file).href }?run=${ run }`);
  const fns = T.fns;
  const store = {
    available,
    async dispatch(action, arg) {
      if (action === 'management/findAll') {
        return [...fake.state.entries()].filter(([k]) => k.startsWith('app:')).map(([k, v]) => ({
          ...clone(v),
          async save() {
            T.writes.push(normal(`save ${ k } ${ JSON.stringify({ ...this, save: undefined }) }`));
          },
        }));
      }
      if (action === 'management/create') {
        return {
          ...clone(arg),
          async save() {
            T.writes.push(normal(`create ${ arg.metadata.name } ${ JSON.stringify({ ...this, save: undefined }) }`));
          },
        };
      }

      return null;
    },
  };

  await fns.ensureSourceConfigMap(K, 'dev-system', 'external-services-api', { app: 'external-services-api' }, { 'server.mjs': 'ext source', version: OURS });
  await fns.ensureSourceConfigMap(K, 'dev-system', 'dev-api', { app: 'dev-api' }, { 'server.mjs': 'loader', 'server.mjs.gz.b64': 'payload', version: OURS });
  await fns.ensureUiAggregatorApi();
  await fns.ensureCurrent(agentSteps(OURS, 'fp-ours'));
  await fns.ensureDefaultApp(store);

  return {
    T, fns, state: fake.state,
  };
}

/** A cluster every source, role, Service, APIService, agent object and App of which a release `version` stamped. */
function stampedBy(version) {
  const meta = (namespace, name, extra = {}) => ({
    ...(namespace ? { namespace } : {}), name, resourceVersion: '7', labels: { [VL]: version }, ...extra,
  });
  const world = {};
  const source = (name) => {
    world[`${ K }/v1/configmaps/dev-system/${ name }`] = {
      metadata: meta('dev-system', name, { annotations: { 'kubectl.kubernetes.io/last-applied-configuration': '{}' } }), data: { 'server.mjs': `${ name } of ${ version }`, version },
    };
  };

  ['dev-api', 'external-services-api', 'ui-aggregator-api'].forEach(source);
  world[`${ K }/v1/rbac.authorization.k8s.io.roles/dev-system/ui-aggregator-api`] = { metadata: meta('dev-system', 'ui-aggregator-api'), rules: [{ verbs: ['get'], resources: [version] }] };
  world[`${ K }/v1/services/dev-system/ui-aggregator-api`] = { metadata: meta('dev-system', 'ui-aggregator-api'), spec: { type: 'ClusterIP', ports: [] } };
  world[`${ K }/v1/apiregistration.k8s.io.apiservices/${ UI_AGG_APISERVICE }`] = { metadata: meta(null, UI_AGG_APISERVICE), spec: { caBundle: 'Q0E=' } };
  for (const step of agentSteps(version, `fp-${ version }`)) {
    const body = step.body();

    world[step.namespace ? `${ K }/v1/${ step.type }/${ step.namespace }/${ step.name }` : `${ K }/v1/${ step.type }/${ step.name }`] = { ...body, metadata: { ...body.metadata, resourceVersion: '7' } };
  }
  for (const name of ['rancher-dev', 'lte-workspace']) {
    world[`app:${ name }`] = {
      type: 'appsplus.io.app', metadata: { name, annotations: { 'dev.rancher.io/definition-stamp': `${ version }|older` } }, spec: { description: 'as it was' },
    };
  }

  return world;
}

test('the scenarios are the ones meant: an empty cluster is installed, an older release\'s is brought up, a later one\'s is left alone', { skip: !HAS_BASELINE && 'no history: 0.3.809 cannot be read from this checkout' }, async() => {
  const file = variantFile('baseline', BASE);
  const empty = await load(file, {}, { run: 'sanity-empty' });

  assert.ok(empty.T.writes.some((w) => w.startsWith(`POST ${ K }/v1/configmaps `) && w.includes('"name":"dev-api"')), 'the dev-api source created');
  assert.ok(empty.T.writes.some((w) => w.startsWith('POST') && w.includes('apiservices')), 'the APIService created once a pod of this release serves');
  assert.ok(empty.T.writes.some((w) => w.startsWith('create rancher-dev')), 'the Apps created');
  const older = await load(file, stampedBy('0.3.808'), { run: 'sanity-older' });

  assert.ok(older.T.writes.some((w) => w.startsWith(`PUT ${ K }/v1/configmaps/dev-system/dev-api `)), 'an older source replaced');
  assert.ok(older.T.writes.some((w) => w.startsWith(`PATCH ${ K }/v1/apps.deployments/dev-system/ui-aggregator-api `)), 'and ui-aggregator-api rolled onto it');
  assert.ok(older.T.writes.some((w) => w.startsWith(`PUT ${ K }/v1/configmaps/dev-agents/dev-agent `)), 'an older agent seed replaced');
  assert.ok(older.T.writes.some((w) => w.startsWith('save app:rancher-dev')), 'an older App rewritten');
  const later = await load(file, stampedBy('9.9.9'), { run: 'sanity-later' });

  assert.ok(!later.T.writes.some((w) => /PUT .*configmaps|save app:/.test(w)), `a later release's left alone (${ later.T.writes.filter((w) => /PUT|save/.test(w)) })`);
});

const WORLDS = {
  empty:   () => ({}),
  older:   () => stampedBy('0.3.808'),
  later:   () => stampedBy('9.9.9'),
  current: null,
};
let runs = 0;

test('no pin, a pin naming this release, or a pin that cannot be read: byte for byte what 0.3.809\'s installers wrote, in every cluster', { skip: !HAS_BASELINE && 'no history: 0.3.809 cannot be read from this checkout' }, async() => {
  const old = variantFile('baseline', BASE);
  const now = variantFile('this', { api: read('api.ts'), ensure: read('ensure.ts'), apps: read('apps.ts') });

  // A cluster this release has installed already: an empty one after one load.
  const installed = await load(old, {}, { run: `current-${ ++runs }` });

  WORLDS.current = () => Object.fromEntries(installed.state);
  for (const [world, make] of Object.entries(WORLDS)) {
    const before = await load(old, make(), { run: `${ world }-old-${ ++runs }` });

    for (const pin of [undefined, OURS, 'unreadable']) {
      const after = await load(now, make(), { pin, run: `${ world }-${ pin }-${ ++runs }` });

      assert.deepEqual(after.T.writes, before.T.writes, `${ world } cluster, pin ${ pin ?? 'none' }: the same writes`);
      assert.deepEqual(after.T.timers, before.T.timers, `${ world } cluster, pin ${ pin ?? 'none' }: the same retries`);
      // The reads too, but for the one read of the pin, first.
      assert.equal(after.T.reads[0], PIN_PATH);
      assert.deepEqual(after.T.reads.slice(1), before.T.reads, `${ world } cluster, pin ${ pin ?? 'none' }: the same reads after the pin's`);
      assert.deepEqual(after.fns.pinnedInstalls(), []);
    }
  }
});

test('a pin naming another release: no installer writes, or reads anything of its own; each is said once, and the pin was read once', async() => {
  const now = variantFile('this', { api: read('api.ts'), ensure: read('ensure.ts'), apps: read('apps.ts') });

  for (const make of [() => ({}), () => stampedBy('0.3.808'), () => stampedBy('9.9.9')]) {
    // An older pin (a rollback) and a later one (a release this tab is behind): neither is this tab's to change.
    for (const pin of ['0.3.802', '9.9.9']) {
      const run = await load(now, make(), { pin, available: false, run: `pinned-${ pin }-${ ++runs }` });

      assert.deepEqual(run.T.writes, [], `pinned to ${ pin }: nothing written, the CRDs included`);
      assert.deepEqual(run.T.reads, [PIN_PATH], `pinned to ${ pin }: one read, the pin's`);
      assert.deepEqual(run.T.timers, [], 'no retry scheduled');
      assert.deepEqual(run.fns.pinnedInstalls(), [
        'configmaps/external-services-api', 'configmaps/dev-api', 'ui-aggregator-api', 'namespaces dev-agents, configmaps dev-agent, apps.deployments dev-agent, services agents-api',
        'appsplus.io Apps (the workspace and tool templates)',
      ]);
      // The product's log: the pin once when read, then each installer it held back once.
      const notes = run.T.said.filter(([kind]) => kind === 'note');

      assert.equal(notes.length, 6);
      assert.equal(notes[0][2], `Pinned to ${ pin }: this tab runs ${ OURS }, so it installs nothing.`);
      assert.equal(notes[1][2], `configmaps/external-services-api: pinned to ${ pin }, so this tab (${ OURS }) wrote nothing`);
      // Once a load: the menu's and Settings' reads are the same answer, not another request.
      assert.equal((await run.fns.releasePin()).pin, pin);
      await run.fns.releasePin();
      assert.deepEqual(run.T.reads, [PIN_PATH]);
      assert.deepEqual(run.T.probe(), {
        release: OURS, read: { state: 'pin', pin, reason: '', at: '', why: '' }, stops: true, skipped: run.fns.pinnedInstalls(),
      });
    }
  }
});

test('the pin read once a load, said in the log: a missing one quietly, one that cannot be read as a note', async() => {
  const now = variantFile('this', { api: read('api.ts'), ensure: read('ensure.ts'), apps: read('apps.ts') });
  const none = await load(now, stampedBy('9.9.9'), { run: `log-none-${ ++runs }` });

  assert.equal(none.T.reads.filter((r) => r === PIN_PATH).length, 1, 'one read for five installers');
  assert.deepEqual(none.T.said.filter(([kind]) => kind === 'note'), []);
  assert.deepEqual(none.T.said.filter(([kind, source]) => kind === 'record' && source === 'release pin'), [['record', 'release pin', 'No release pin: installs follow the version order.']]);
  const unread = await load(now, stampedBy('9.9.9'), { pin: 'unreadable', run: `log-unread-${ ++runs }` });

  assert.deepEqual(unread.T.said.filter(([kind]) => kind === 'note'), [['note', 'release pin', 'The release pin could not be read (HTTP 403), so installs follow the version order.']]);
  const ours = await load(now, stampedBy('9.9.9'), { pin: OURS, run: `log-ours-${ ++runs }` });

  assert.deepEqual(ours.T.said.filter(([kind]) => kind === 'note'), []);
  assert.equal(ours.T.probe().stops, false);
});

// ── 6. Sizes ────────────────────────────────────────────────────────────────────────────────────

test('the sizes: dev-api as sent under its budget and grown by Phase 5a\'s pieces alone; the aggregator untouched', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

  assert.equal(JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length, 91_420, 'ui-aggregator-api as the PUT carries it: 580 bytes left of 92,000, untouched');
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  assert.ok(devApiAsSent() < 355_000, `about 332,600, and about 348,400 since Phase 5b (${ devApiAsSent() })`);
  const devSource = devApiSource();
  const share = livedevP5aShare(devSource);

  assert.ok(share > 10_000 && share < 16_000, `Phase 5a's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED <= LIVEDEV_P4_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it Phase 5a's`);
  assert.ok(DEV_API_LOADER.length < 4_000, `the loader is ${ DEV_API_LOADER.length } bytes`);
  for (const name of ['function releaseCopyMount(', 'function releaseCopyKeep(', 'function releaseCopySweep(', 'function releaseCopyList(', 'async function releaseCopyTick(', 'function releaseCopyAnswer(']) {
    assert.ok(devSource.includes(name), name);
  }
});
