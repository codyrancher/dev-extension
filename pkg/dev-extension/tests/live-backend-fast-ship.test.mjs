// Live backend hot-reload, escape to stable on build/runtime failures, and fast release build options.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { gzipBase64, writeLiveServer } from '../../../scripts/server-bundle.mjs';
import { LIVE_DONE_PLUGIN, LIVE_SERVE } from '../live-tool.mjs';
import { liveReloadStep } from '../live-reload.mjs';
import { DEV_API_LOADER } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const REPO = path.join(PKG, '..', '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, ms = 10_000) {
  const start = Date.now();

  for (;;) {
    const val = await check();

    if (val) {
      return val;
    }
    if (Date.now() - start > ms) {
      assert.fail(`timed out waiting for ${ what }`);
    }
    await wait(40);
  }
}

test('writeLiveServer: keeps last good current.json when a backend build fails syntax check', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-srv-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = writeLiveServer({
    dir, label: 'dev-api', source: 'export const ok = 1;\n', file: 'pkg/dev-extension/dev-api/server.mjs',
  });

  assert.equal(first.state, 'ok');
  assert.equal(first.build, 1);
  assert.equal(first.serving, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).build, 1);

  // A broken build with a syntax error records state: 'failed' in status.json and leaves current.json on #1.
  const broken = writeLiveServer({
    dir, label: 'dev-api', source: 'const x = ;\n', file: 'pkg/dev-extension/dev-api/server.mjs',
  });

  assert.equal(broken.state, 'failed');
  assert.equal(broken.build, 2);
  assert.equal(broken.serving, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).build, 1);
  assert.ok(!fs.existsSync(path.join(dir, 'builds', '2')));

  // A subsequent good build advances to #3.
  const fixed = writeLiveServer({
    dir, label: 'dev-api', source: 'export const ok = 3;\n', file: 'pkg/dev-extension/dev-api/server.mjs',
  });

  assert.equal(fixed.state, 'ok');
  assert.equal(fixed.build, 3);
  assert.equal(fixed.serving, 3);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8')).build, 3);
});

test('dev-api loader supervisor: hot-swaps to live backend build and escapes to stable on build failure, crash, or mode=stable', async(t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'live-loader-'));
  const mount = path.join(base, 'seed');
  const tmp = path.join(base, 'tmp');
  const liveDir = path.join(base, 'live-backend');
  const markerFile = path.join(base, 'running.json');

  fs.mkdirSync(mount, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });
  fs.mkdirSync(liveDir, { recursive: true });
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const serverCode = (tag) => [
    'import fs from "node:fs";',
    `fs.writeFileSync(${ JSON.stringify(markerFile) }, JSON.stringify({ tag: ${ JSON.stringify(tag) }, channel: process.env.DEV_API_LIVE_CHANNEL, build: Number(process.env.DEV_API_LIVE_BUILD) || 0 }));`,
    'const timer = setInterval(() => {}, 1000);',
    'process.on("SIGTERM", () => { clearInterval(timer); process.exit(0); });',
  ].join('\n');

  fs.writeFileSync(path.join(mount, 'server.mjs'), DEV_API_LOADER);
  fs.writeFileSync(path.join(mount, 'server.mjs.gz.b64'), gzipBase64(serverCode('stable-v1')));

  const proc = spawn(process.execPath, [path.join(mount, 'server.mjs')], {
    env:   {
      ...process.env, TMPDIR: tmp, DEV_API_LIVE_DIR: liveDir, DEV_API_POLL_MS: '80',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(() => proc.kill('SIGKILL'));
  const readMarker = () => {
    try {
      return JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    } catch {
      return null;
    }
  };

  // 1. Starts on stable when no live build exists.
  await until('stable boot', () => readMarker()?.tag === 'stable-v1');
  assert.deepEqual(readMarker(), { tag: 'stable-v1', channel: 'stable', build: 0 });

  // 2. Hot-swaps to live build #1 when writeLiveServer publishes one.
  writeLiveServer({ dir: path.join(liveDir, 'dev-api'), label: 'dev-api', source: serverCode('live-b1') });
  await until('live #1 hot-swap', () => readMarker()?.tag === 'live-b1');
  assert.deepEqual(readMarker(), { tag: 'live-b1', channel: 'live', build: 1 });

  // 3. Automatic escape to stable when build #2 fails syntax check.
  writeLiveServer({ dir: path.join(liveDir, 'dev-api'), label: 'dev-api', source: 'syntax error (((\n' });
  await until('escape to stable on build #2 failure', () => readMarker()?.tag === 'stable-v1');
  assert.equal(readMarker().channel, 'stable');

  // 4. Recovers onto live build #3 when syntax error is fixed.
  writeLiveServer({ dir: path.join(liveDir, 'dev-api'), label: 'dev-api', source: serverCode('live-b3') });
  await until('live #3 recovery', () => readMarker()?.tag === 'live-b3');
  assert.deepEqual(readMarker(), { tag: 'live-b3', channel: 'live', build: 3 });

  // 5. Automatic escape to stable when live build #4 crashes at startup.
  writeLiveServer({ dir: path.join(liveDir, 'dev-api'), label: 'dev-api', source: 'throw new Error("boom at startup");\n' });
  await until('escape to stable on build #4 crash', () => readMarker()?.tag === 'stable-v1');
  const runtime = JSON.parse(fs.readFileSync(path.join(liveDir, 'dev-api', 'runtime.json'), 'utf8'));

  assert.equal(runtime.active, 'stable');
  assert.ok(runtime.failedBuilds.includes(4));

  // 6. Manual escape to stable via mode.json (and /escape/stable).
  writeLiveServer({ dir: path.join(liveDir, 'dev-api'), label: 'dev-api', source: serverCode('live-b5') });
  await until('live #5 active', () => readMarker()?.tag === 'live-b5');
  fs.writeFileSync(path.join(liveDir, 'mode.json'), JSON.stringify({ channel: 'stable', why: 'manual escape' }));
  await until('manual escape to stable', () => readMarker()?.tag === 'stable-v1');
  const exited = new Promise((resolve) => proc.once('exit', resolve));

  proc.kill('SIGTERM');
  await exited;
});

test('frontend liveReloadStep and serve.js escape route: escapes to stable when build fails with no build served', (t) => {
  const step = liveReloadStep({
    active:  'live',
    wanted:  'live',
    running: 0,
    tried:   0,
    record:  {
      bound: { workspace: 'lte-live', removing: false },
      build: { state: 'failed', build: 1, serving: 0 },
    },
  });

  assert.deepEqual(step, { act: 'escape', build: 1, building: false });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-escape-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'live-done-plugin.js'), LIVE_DONE_PLUGIN);
  const plugin = createRequire(path.join(dir, 'x.js'))('./live-done-plugin.js');
  const mode = plugin.setBackendMode(dir, 'stable', 'build failed');

  assert.equal(mode.channel, 'stable');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'backend', 'mode.json'), 'utf8')).channel, 'stable');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'backend', 'backends.json'), 'utf8')).channel, 'stable');
  assert.match(LIVE_SERVE, /escape.*\(stable\|live\)/);
});

test('vue.config.js fast release mode: persistent webpack cache and no analyzer/ts-checker when RELEASE_FAST_BUILD=1', (t) => {
  const shell = path.join(REPO, 'node_modules', '@rancher', 'shell');
  const chainPath = path.join(REPO, 'node_modules', 'webpack-chain');

  if (!fs.existsSync(path.join(shell, 'pkg', 'vue.config.js')) || !fs.existsSync(chainPath)) {
    t.skip('no node_modules here');

    return;
  }
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-vue-cfg-'));
  const pkg = path.join(top, 'pkg', 'dev-extension');

  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  fs.mkdirSync(pkg, { recursive: true });
  fs.copyFileSync(path.join(PKG, 'vue.config.js'), path.join(pkg, 'vue.config.js'));
  fs.symlinkSync(fs.realpathSync(shell), path.join(pkg, '.shell'));

  const prevFast = process.env.RELEASE_FAST_BUILD;
  const prevCache = process.env.RELEASE_WEBPACK_CACHE;

  process.env.RELEASE_FAST_BUILD = '1';
  process.env.RELEASE_WEBPACK_CACHE = '/yarn-cache/.release-cache/webpack';
  try {
    const cfg = createRequire(path.join(pkg, 'x.js'))('./vue.config.js');
    const Chain = createRequire(path.join(REPO, 'package.json'))('webpack-chain');
    const chain = new Chain();

    chain.plugin('define').use(class Define {}, [{ 'process.env': { NODE_ENV: '"production"' } }]);
    chain.plugin('fork-ts-checker').use(class Checker {});
    assert.equal(cfg.parallel, false);
    assert.equal(cfg.productionSourceMap, false);
    cfg.chainWebpack(chain);
    assert.equal(chain.plugins.has('webpack-bundle-analyzer'), false);
    assert.equal(chain.plugins.has('fork-ts-checker'), false);
    const webpackConfig = {
      resolve: { alias: {} }, plugins: [], module: { rules: [] }, optimization: {},
    };

    cfg.configureWebpack(webpackConfig);
    assert.deepEqual(webpackConfig.cache, { type: 'filesystem', cacheDirectory: '/yarn-cache/.release-cache/webpack' });
  } finally {
    if (prevFast === undefined) {
      delete process.env.RELEASE_FAST_BUILD;
    } else {
      process.env.RELEASE_FAST_BUILD = prevFast;
    }
    if (prevCache === undefined) {
      delete process.env.RELEASE_WEBPACK_CACHE;
    } else {
      process.env.RELEASE_WEBPACK_CACHE = prevCache;
    }
  }
});
