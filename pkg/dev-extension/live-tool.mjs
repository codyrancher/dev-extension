// The extension-live tool's own files (agents/docs/live-dev/plan.md, §6.1 and Phase 1): what its pod runs.
//
// lte.ts puts these into the tool's `live-config` ConfigMap, the way the dev-server tool carries `dev-config`,
// and dev-api renders that into `dev-<workspace>-extension-live` when the owner starts the slot. They are kept
// here as text, rather than as files beside the package, because they have to end up inside a container this
// code only ever reaches through the API; and they are kept in a plain module, rather than in lte.ts, so the
// tests can write each one to disk and run it as the pod will (tests/livedev-phase1.test.mjs).
//
// Each is String.raw, so a backslash in the code is the code's own. None may contain a backtick or a dollar
// sign followed by a brace: the first would end the template, and the second would be read as a placeholder,
// here and again by dev-api's renderer, which substitutes every string of a tool's templates.
//
// The one thing put into them is NODE_BUSY_SH, whole, by the build script. Pure, and it imports nothing else: the page
// bundles it, and node --test imports it.
import { NODE_BUSY_SH } from './node-busy.mjs';

/** The tool kind: the namespace is `dev-<workspace>-extension-live`, and TOOL_LIMITS gives it one slot. */
export const LIVE_TOOL_KIND = 'extension-live';

/**
 * The UMD global the build defines, which is also the id Rancher gives the live UIPlugin's script (Phase 3):
 * `${name}-${version}` of a plugin named `dev-extension-live` at version 1.0.0. Fixed, so a tab never has to
 * learn a new name as builds come and go.
 */
export const LIVE_LIBRARY = 'dev-extension-live-1.0.0';

/** Where the serve container listens, and what the tool's ClusterIP Service publishes it as. */
export const LIVE_SERVE_PORT = 8080;
export const LIVE_SERVICE_PORT = 80;

/** The ConfigMap the files are carried in, and where the pod mounts it. */
export const LIVE_CONFIG_MAP = 'live-config';
export const LIVE_CONFIG_PATH = '/live-config';

/**
 * The build's own directory, in the workspace's tree rather than in a place every slot shares: two tools can
 * overlap for the seconds a stopped one takes to go, and a workspace deleted with its tree takes its builds
 * with it. The checkout is `dashboard` whatever the repository (workspace-provision.mjs).
 */
export function liveDirOf(workspace) {
  return `/workspaces/${ workspace }/.live`;
}

/**
 * The vue.config.js the build runs with (VUE_CLI_SERVICE_CONFIG_PATH): the package's own config, untouched in
 * the checkout, with what a live build changes on top. As the dev-server tool's dev-config does
 * (workspace-config.ts), it wraps rather than replaces, so the checkout stays the repository's.
 */
export const LIVE_VUE_CONFIG = String.raw`// Written by the Dev extension (pkg/dev-extension/live-tool.mjs) for the extension-live tool.
//
// The package's own config, required from the checkout as it is, with what a live build changes on top.
// The build is run from pkg/dev-extension, so that is the working directory and the config found there.
'use strict';

const fs = require('fs');
const path = require('path');
const LiveDonePlugin = require('./live-done-plugin.js');

/** The module the shell makes of the package's models, lists, detail and edit pages, by its place under the package. */
const AUTO_IMPORT = 'node_modules/@rancher/auto-import';

/**
 * The shell makes that module once, as webpack starts. A watch lives for weeks, so a model deleted since then failed
 * every build after it, and a new one was in none, until the pod started again (0.3.1070). Here it is made again at
 * each build that finds other files in its folders, which are watched for that.
 */
function followAutoImport(modules, pkg) {
  const { contextFolders, generateTypeImport } = require(path.join(pkg, '.shell', 'pkg', 'auto-import.js'));
  let made = modules.getModuleList()[AUTO_IMPORT];

  return {
    apply(compiler) {
      // Before the virtual modules' own tap, which is where webpack is told which of them are newer than the last build.
      compiler.hooks.watchRun.tap({ name: 'LiveAutoImport', before: 'VirtualModulesPlugin' }, () => {
        const now = generateTypeImport('@pkg', pkg);

        if (now !== made) {
          modules.writeModule(AUTO_IMPORT, now);
          made = now;
        }
      });
      compiler.hooks.afterCompile.tap('LiveAutoImport', (compilation) => {
        for (const folder of contextFolders.map((name) => path.join(pkg, name))) {
          (fs.existsSync(folder) ? compilation.contextDependencies : compilation.missingDependencies).add(folder);
        }
      });
    },
  };
}

const loaded = require(path.join(process.cwd(), 'vue.config.js'));
const base = typeof loaded === 'function' ? loaded() : loaded;

// thread-loader would start a worker per core of the node, each with a heap of its own, inside a pod held to
// two cores: more memory for no more speed.
base.parallel = false;
// Source maps would more than double what each build writes and most of the time it takes. The live build is
// unminified, so what a tab shows is readable without them.
base.productionSourceMap = false;
// Extract CSS into a single content-hashed stylesheet in live builds so CSS-only edits leave
// entry.js and every JS chunk byte-for-byte identical, enabling zero-reload CSS HMR.
base.css = Object.assign({}, base.css, { extract: true });

const previousChain = base.chainWebpack;

base.chainWebpack = (config) => {
  if (typeof previousChain === 'function') {
    previousChain(config);
  }
  // The analyzer writes a report and reads the whole bundle again after every build; the type checker is a
  // second program over the package and the shell on every save, with a heap of its own. The release build
  // keeps both and blocks on type errors; a live build is for speed, and reports what webpack itself finds.
  for (const name of ['webpack-bundle-analyzer', 'fork-ts-checker']) {
    if (config.plugins.has(name)) {
      config.plugins.delete(name);
    }
  }
  if (config.plugins.has('extract-css')) {
    config.plugin('extract-css').tap((args) => {
      args[0] = Object.assign({}, args[0], { ignoreOrder: true });

      return args;
    });
  }
  // The build's channel, read by the entry gate from Phase 2 on: 'live' only here.
  if (config.plugins.has('define')) {
    config.plugin('define').tap((args) => {
      args[0]['process.env'] = Object.assign({}, args[0]['process.env'], { DEV_CHANNEL: JSON.stringify('live') });

      return args;
    });
  }
};

const previousConfigure = base.configureWebpack;

base.configureWebpack = (config) => {
  const answer = typeof previousConfigure === 'function' ? previousConfigure(config) : previousConfigure;

  // webpack keeps no cache between watch rebuilds in production mode unless asked, and then every save is a
  // cold build of the whole package.
  config.cache = { type: 'memory' };
  config.devtool = false;
  // Production mode, as the release is built, so a bug that only a production build has shows here first;
  // unminified, because minifying would be most of every rebuild. Consolidate all extracted CSS into one
  // stylesheet so async chunks never embed CSS hashes into entry.js.
  const prevSplit = (config.optimization && config.optimization.splitChunks && typeof config.optimization.splitChunks === 'object') ? config.optimization.splitChunks : {};
  const prevGroups = (prevSplit.cacheGroups && typeof prevSplit.cacheGroups === 'object') ? prevSplit.cacheGroups : {};

  config.optimization = Object.assign({}, config.optimization, {
    minimize:    false,
    splitChunks: Object.assign({}, prevSplit, {
      cacheGroups: Object.assign({}, prevGroups, {
        styles: {
          name: 'styles', type: 'css/mini-extract', chunks: 'all', enforce: true,
        },
      }),
    }),
  });
  config.performance = Object.assign({}, config.performance, { hints: false });
  // node_modules is the workspace's, written by its own install and never by an edit; watching it would be
  // tens of thousands of inotify watches for nothing.
  config.watchOptions = { ignored: /node_modules/, aggregateTimeout: 1500 };
  config.plugins.push(followAutoImport(config.plugins.find((p) => typeof p.getModuleList === 'function' && AUTO_IMPORT in p.getModuleList()), process.cwd()));
  config.plugins.push(new LiveDonePlugin({ dir: process.env.LIVE_DIR, root: process.env.LIVE_ROOT }));

  return answer;
};

module.exports = base;
`;

/**
 * Next to the config, so is-file-esm (which vue-cli asks whether a config is a module) stops here rather than
 * walking up the mount's parents; the dev-server tool's dev-config carries one for the same reason.
 */
export const LIVE_CONFIG_PACKAGE = '{"name": "dev-extension-live-config", "private": true}\n';

/**
 * LiveDonePlugin: webpack's half of the last good build, and the status file both halves write.
 */
export const LIVE_DONE_PLUGIN = String.raw`// The extension-live tool's webpack plugin, and the status it keeps. Written by the Dev extension
// (pkg/dev-extension/live-tool.mjs) into the tool's live-config ConfigMap.
//
// webpack --watch rebuilds the checkout on every save. This keeps the last good build: a compile with no
// errors is written to builds/<n>/entry.js and its other files into the flat files/ every build shares
// (their names carry a content hash, so a tab still on an older build still finds its own), checked, and only
// then named current, by a rename, which is atomic. A compile with errors writes its first errors into
// status.json and leaves current alone, so the build before it goes on being served.
//
// Also a command, so build.sh says what it is waiting for in the same file the build reports in:
//   node live-done-plugin.js status <state> [why...]
//   node live-done-plugin.js stopped <exit code>
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const NAME = 'LiveDonePlugin';
const LIBRARY = 'dev-extension-live-1.0.0';
const ENTRY = LIBRARY + '.umd.js';
// Ten builds back is further than anyone reloads to; a held build is kept whatever its age.
const KEEP_BUILDS = 10;
const MAX_ERRORS = 5;
const MAX_MESSAGE = 2000;
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

// Written beside and renamed over, so a reader never sees half of one.
function writeJson(file, value) {
  const tmp = file + '.tmp';

  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (e) {
    return [];
  }
}

/** status.json, with these fields over what it said before: the build numbers carry through a wait. */
function writeStatus(dir, fields) {
  fs.mkdirSync(dir, { recursive: true });
  const before = readJson(path.join(dir, 'status.json')) || {};
  const status = Object.assign({}, before, fields, { at: new Date().toISOString() });

  writeJson(path.join(dir, 'status.json'), status);

  return status;
}

/** The next build's number: one past every number used so far, the failed ones too. */
function nextBuild(dir) {
  const status = readJson(path.join(dir, 'status.json')) || {};
  const current = readJson(path.join(dir, 'current.json')) || {};
  let top = Math.max(Number(status.build) || 0, Number(current.build) || 0);

  for (const name of listDir(path.join(dir, 'builds'))) {
    if (/^\d+$/.test(name)) {
      top = Math.max(top, Number(name));
    }
  }

  return top + 1;
}

/** What a build is of: the commit, and whether the tree has changes on top of it. Never takes git's index lock. */
function gitState(root) {
  const run = (args) => {
    const r = spawnSync('git', args, {
      cwd: root, encoding: 'utf8', timeout: 10000, env: Object.assign({}, process.env, { GIT_OPTIONAL_LOCKS: '0' }),
    });

    return r.status === 0 ? String(r.stdout || '').trim() : null;
  };
  const porcelain = root ? run(['status', '--porcelain']) : null;

  return { sha: (root && run(['rev-parse', 'HEAD'])) || '', dirty: porcelain === null ? null : porcelain.length > 0 };
}

/** The first errors, as a person reads them: the message without colour, and the file it is about. */
function firstErrors(errors, root) {
  return (errors || []).slice(0, MAX_ERRORS).map((e) => {
    const resource = (e && e.module && (e.module.resource || e.module.userRequest)) || (e && e.file) || '';
    const file = root && resource.indexOf(root + '/') === 0 ? resource.slice(root.length + 1) : resource;
    const message = String((e && e.message) || e).replace(ANSI, '').trim().slice(0, MAX_MESSAGE);

    return { message, file: String(file).split('!').pop() };
  });
}

/**
 * The package's .shell link, made again if something took it away while the watch runs: build-pkg.sh removes
 * it when it finishes, and every @shell import a rebuild resolves goes through it.
 */
function relinkShell(root) {
  const pkg = path.join(root || '', 'pkg', 'dev-extension');
  const link = path.join(pkg, '.shell');

  if (!root || !fs.existsSync(path.join(pkg, 'package.json')) || fs.existsSync(link)) {
    return;
  }
  try {
    fs.rmSync(link, { force: true });
    fs.symlinkSync(fs.realpathSync(path.join(root, 'node_modules', '@rancher', 'shell')), link);
  } catch (e) {}
}

/** Why a written entry may not be served, or '' when it may: it parses, and it defines the global Rancher waits for. */
function checkEntry(file, text) {
  if (!/\[["']dev-extension-live-1\.0\.0["']\]\s*=/.test(text)) {
    return 'it does not define window["' + LIBRARY + '"]';
  }
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', timeout: 120000 });

  if (r.status !== 0) {
    const said = String(r.stderr || r.error || '').replace(ANSI, '').split('\n').filter(Boolean);

    return 'it does not parse: ' + (said.find((l) => /Error/.test(l)) || said[0] || 'node --check failed').slice(0, MAX_MESSAGE);
  }

  return '';
}

/**
 * Keep build n: its entry in builds/<n>/, every other file of it in files/, the check, and then current.
 * Returns '' or why it was not kept.
 */
function keepBuild(dir, n, assets, meta) {
  const builds = path.join(dir, 'builds');
  const files = path.join(dir, 'files');
  const at = path.join(builds, String(n));
  const names = [];
  const cssParts = [];
  const jsAssets = [];
  const entry = assets.find((asset) => asset.name === ENTRY);

  if (!entry) {
    return 'the build has no ' + ENTRY;
  }
  fs.rmSync(at, { recursive: true, force: true });
  fs.mkdirSync(at, { recursive: true });
  for (const asset of assets) {
    if (asset === entry) {
      continue;
    }
    // vue-cli's demo page for a library, and source maps if a config turned them back on: never served.
    if (/\.(html|map)$/.test(asset.name)) {
      continue;
    }
    if (/\.css$/.test(asset.name) && asset.name.indexOf('chunks/') !== 0) {
      cssParts.push(asset);
      continue;
    }
    if (/\.js$/.test(asset.name)) {
      jsAssets.push(asset);
    }
    const target = path.join(files, asset.name);

    if (target.indexOf(files + path.sep) !== 0) {
      continue;
    }
    let same = false;

    try {
      same = fs.statSync(target).size === asset.buffer.length;
    } catch (e) {}
    // A name that carries a content hash is the same bytes whenever it is the same name, so one already
    // there is left alone: a tab on an older build may be reading it.
    if (!same) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target + '.tmp', asset.buffer);
      fs.renameSync(target + '.tmp', target);
    }
    names.push(asset.name);
  }
  let css = '';
  let cssHash = '';

  if (cssParts.length) {
    cssParts.sort((a, b) => a.name.localeCompare(b.name));
    const cssBuf = Buffer.concat(cssParts.map((a) => a.buffer));

    cssHash = crypto.createHash('sha256').update(cssBuf).digest('hex').slice(0, 16);
    css = 'styles.' + cssHash + '.css';
    const cssTarget = path.join(files, css);
    let sameCss = false;

    try {
      sameCss = fs.statSync(cssTarget).size === cssBuf.length;
    } catch (e) {}
    if (!sameCss) {
      fs.mkdirSync(files, { recursive: true });
      fs.writeFileSync(cssTarget + '.tmp', cssBuf);
      fs.renameSync(cssTarget + '.tmp', cssTarget);
    }
    names.push(css);
  }
  const jsHasher = crypto.createHash('sha256');

  jsHasher.update(entry.buffer);
  for (const asset of jsAssets.sort((a, b) => a.name.localeCompare(b.name))) {
    jsHasher.update('\0' + asset.name + '\0');
    jsHasher.update(asset.buffer);
  }
  const jsHash = jsHasher.digest('hex').slice(0, 16);
  const file = path.join(at, 'entry.js');

  fs.writeFileSync(file, entry.buffer);
  const problem = checkEntry(file, entry.buffer.toString('utf8'));

  if (problem) {
    fs.rmSync(at, { recursive: true, force: true });

    return problem;
  }
  const hashes = Object.assign({ jsHash }, cssHash ? { cssHash, css } : {});

  writeJson(path.join(at, 'build.json'), Object.assign({ build: n, files: names }, hashes, meta));
  writeJson(path.join(dir, 'current.json'), Object.assign({ build: n }, hashes, meta));

  return '';
}

/** The last KEEP_BUILDS builds, the current one and a held one stay, with the files they name; the rest go. */
function sweep(dir) {
  const builds = path.join(dir, 'builds');
  const files = path.join(dir, 'files');
  const numbers = listDir(builds).filter((x) => /^\d+$/.test(x)).map(Number).sort((a, b) => b - a);
  const current = Number((readJson(path.join(dir, 'current.json')) || {}).build) || 0;
  const held = Number((readJson(path.join(dir, 'hold.json')) || {}).build) || 0;
  const kept = new Set(numbers.slice(0, KEEP_BUILDS).concat([current, held]).filter(Boolean));
  const wanted = new Set();

  for (const n of numbers) {
    if (!kept.has(n)) {
      fs.rmSync(path.join(builds, String(n)), { recursive: true, force: true });
      continue;
    }
    for (const name of (readJson(path.join(builds, String(n), 'build.json')) || {}).files || []) {
      wanted.add(name);
    }
  }
  const walk = (rel) => {
    for (const name of listDir(path.join(files, rel))) {
      const sub = rel ? rel + '/' + name : name;
      let stat = null;

      try {
        stat = fs.statSync(path.join(files, sub));
      } catch (e) {}
      if (stat && stat.isDirectory()) {
        walk(sub);
      } else if (!wanted.has(sub)) {
        fs.rmSync(path.join(files, sub), { force: true });
      }
    }
  };

  walk('');
}

/**
 * Pack the backend services and agent seed into <dir>/backend/{dev-api,ext-api,seed}, keeping the
 * checkout's *.generated.ts fresh and writing <dir>/backend/backends.json so /status and loader.mjs
 * know whether each backend built or failed (and should escape to stable).
 */
function packBackends(root, dir) {
  if (!root || !dir || !fs.existsSync(path.join(root, 'scripts', 'gen-dev-api.mjs'))) {
    return null;
  }
  const backendDir = path.join(dir, 'backend');

  fs.mkdirSync(backendDir, { recursive: true });
  const specs = [
    ['devApi', 'scripts/gen-dev-api.mjs', 'dev-api'],
    ['extApi', 'scripts/gen-ext-api.mjs', 'ext-api'],
    ['seed', 'scripts/gen-seed.mjs', 'seed'],
  ];
  const summary = {};

  for (const pair of specs) {
    const key = pair[0];
    const script = path.join(root, pair[1]);
    const outDir = path.join(backendDir, pair[2]);

    if (!fs.existsSync(script)) {
      continue;
    }
    spawnSync(process.execPath, [script, '--live-out', outDir], {
      cwd: root, encoding: 'utf8', timeout: 30000,
    });
    summary[key] = readJson(path.join(outDir, 'status.json')) || { state: 'unknown' };
  }
  const mode = readJson(path.join(backendDir, 'mode.json')) || { channel: 'live' };
  const record = Object.assign({ channel: mode.channel || 'live', at: new Date().toISOString() }, summary);

  writeJson(path.join(backendDir, 'backends.json'), record);

  return record;
}

function setBackendMode(dir, channel, why) {
  const backendDir = path.join(dir, 'backend');

  fs.mkdirSync(backendDir, { recursive: true });
  const next = { channel: channel === 'stable' ? 'stable' : 'live', why: String(why || ''), at: new Date().toISOString() };

  writeJson(path.join(backendDir, 'mode.json'), next);
  const existing = readJson(path.join(backendDir, 'backends.json')) || {};

  writeJson(path.join(backendDir, 'backends.json'), Object.assign({}, existing, { channel: next.channel, why: next.why, at: next.at }));

  return next;
}

class LiveDonePlugin {
  constructor(options) {
    this.dir = (options && options.dir) || process.env.LIVE_DIR || '';
    this.root = (options && options.root) || process.env.LIVE_ROOT || '';
    this.build = 0;
    this.started = 0;
    this.assets = null;
    this.backendTimer = null;
  }

  apply(compiler) {
    if (this.root && this.dir && fs.existsSync(path.join(this.root, 'scripts', 'gen-dev-api.mjs'))) {
      try {
        packBackends(this.root, this.dir);
      } catch (e) {}
      const pkg = path.join(this.root, 'pkg', 'dev-extension');
      const dirs = ['dev-api', 'ext-api', 'seed'].map((d) => path.join(pkg, d)).filter((d) => fs.existsSync(d));
      const schedule = (filename) => {
        if (filename && /\.generated\.ts$/.test(String(filename))) {
          return;
        }
        clearTimeout(this.backendTimer);
        this.backendTimer = setTimeout(() => {
          try {
            packBackends(this.root, this.dir);
          } catch (e) {}
        }, 400);
        if (this.backendTimer && typeof this.backendTimer.unref === 'function') {
          this.backendTimer.unref();
        }
      };

      for (const watchDir of dirs) {
        try {
          const w = fs.watch(watchDir, { recursive: true }, (_ev, f) => schedule(f));

          if (w && typeof w.unref === 'function') {
            w.unref();
          }
        } catch (e) {}
      }
    }
    // vue-cli's library target sets output.chunkFilename after every user hook has run (resolveLibConfig.js),
    // so it is set here, where webpack has the final options and has not read them yet. Builds share one flat
    // directory of chunks, and today's chunks are named by id: two builds would write different code under
    // one name. A content hash in the name makes every build's chunks its own.
    compiler.options.output.chunkFilename = 'chunks/[name].[contenthash:8].js';

    const starting = () => {
      relinkShell(this.root);
      this.build = nextBuild(this.dir);
      this.started = Date.now();
      this.assets = null;
      writeStatus(this.dir, {
        state: 'building', build: this.build, startedAt: new Date(this.started).toISOString(), why: '', errors: [],
      });
    };

    compiler.hooks.watchRun.tap(NAME, starting);
    compiler.hooks.run.tap(NAME, starting);
    // The files as webpack finished them, after every step that renames or rewrites one (the content hashes are
    // made real at an earlier stage). Read here because webpack frees each file's text once it has written it.
    compiler.hooks.thisCompilation.tap(NAME, (compilation) => {
      const stage = compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_REPORT + 1;

      compilation.hooks.processAssets.tap({ name: NAME, stage }, () => {
        this.assets = compilation.getAssets().map((a) => ({ name: a.name, buffer: a.source.buffer() }));
      });
    });
    compiler.hooks.done.tap(NAME, (stats) => {
      try {
        this.finish(stats);
      } catch (e) {
        writeStatus(this.dir, { state: 'failed', errors: [{ message: 'the build could not be kept: ' + String((e && e.message) || e), file: '' }] });
      }
    });
    compiler.hooks.failed.tap(NAME, (e) => {
      writeStatus(this.dir, { state: 'failed', errors: [{ message: String((e && e.message) || e).replace(ANSI, '').slice(0, MAX_MESSAGE), file: '' }] });
    });
  }

  finish(stats) {
    const n = this.build || nextBuild(this.dir);
    const ms = Date.now() - (this.started || Date.now());
    const compilation = stats.compilation || {};
    const warnings = (compilation.warnings || []).length;
    const git = gitState(this.root);
    const meta = {
      sha: git.sha, dirty: git.dirty, ms, at: new Date().toISOString(),
    };
    const errors = stats.hasErrors() ? firstErrors(compilation.errors, this.root) : [];
    const problem = errors.length ? '' : keepBuild(this.dir, n, this.assets || [], meta);
    const failed = errors.length ? errors : (problem ? [{ message: 'build #' + n + ' was not kept: ' + problem, file: '' }] : []);

    this.assets = null;
    if (failed.length) {
      writeStatus(this.dir, Object.assign({ state: 'failed', build: n, errors: failed, warnings }, meta));
      console.log('[extension-live] #' + n + ' failed in ' + (ms / 1000).toFixed(1) + ' s; build #' + ((readJson(path.join(this.dir, 'current.json')) || {}).build || 'none') + ' is still served');
      for (const e of failed) {
        console.log((e.file ? e.file + ': ' : '') + e.message);
      }

      return;
    }
    writeStatus(this.dir, Object.assign({ state: 'ok', build: n, errors: [], warnings }, meta));
    sweep(this.dir);
    console.log('[extension-live] #' + n + ' ok in ' + (ms / 1000).toFixed(1) + ' s' + (git.sha ? ' at ' + git.sha.slice(0, 8) + (git.dirty ? ' with changes' : '') : ''));
  }
}

module.exports = LiveDonePlugin;
module.exports.LiveDonePlugin = LiveDonePlugin;
module.exports.writeStatus = writeStatus;
module.exports.nextBuild = nextBuild;
module.exports.sweep = sweep;
module.exports.packBackends = packBackends;
module.exports.setBackendMode = setBackendMode;

if (require.main === module) {
  const dir = process.env.LIVE_DIR || '';
  const root = process.env.LIVE_ROOT || '';
  const args = process.argv.slice(2);

  if (args[0] === 'status') {
    writeStatus(dir, { state: args[1] || 'waiting', why: args.slice(2).join(' ') });
  } else if (args[0] === 'backend-pack') {
    packBackends(args[1] || root, dir);
  } else if (args[0] === 'backend-mode') {
    setBackendMode(dir, args[1] || 'live', args.slice(2).join(' '));
  } else if (args[0] === 'stopped') {
    // vue-cli ends its watch when the first build of a run fails, which this plugin has already reported. Any
    // other way out - killed for memory, or a config that threw before webpack ran this plugin at all - would
    // leave a status that never moves again, so it is said here, with the end of the log for why.
    const status = readJson(path.join(dir, 'status.json')) || {};
    const code = Number(args[1]) || 0;

    if (status.state !== 'ok' && status.state !== 'failed') {
      const why = code === 137 ? 'the build was killed (exit 137): most likely it ran out of memory' : 'the build stopped (exit ' + code + ')';
      let tail = '';

      try {
        tail = fs.readFileSync(path.join(dir, 'build.log'), 'utf8').replace(ANSI, '').split('\n').filter((l) => l.trim()).slice(-8).join('\n');
      } catch (e) {}
      writeStatus(dir, { state: 'failed', why, errors: [{ message: (why + (tail ? '\n' + tail : '')).slice(0, MAX_MESSAGE), file: '' }] });
    }
  }
}
`;

/**
 * The serve container: the last good build, its files, and the status, for a tab (Phase 3) and for dev-api,
 * which follows /events. Read-only on the build except for the hold, which it keeps in hold.json so the
 * build's sweep keeps a held build's files too.
 */
export const LIVE_SERVE = String.raw`// The extension-live tool's server. Written by the Dev extension (pkg/dev-extension/live-tool.mjs) into the
// tool's live-config ConfigMap.
//
//   GET  /entry.js       the build being served, wrapped (below); no-cache, with an ETag, so an unchanged build is a 304
//   GET  /chunks/... and every other file a build names: immutable, since each name carries a content hash
//   GET  /status         where the build is: {state, build, current, serving, errors, ...}
//   GET  /events         the same, pushed (server-sent events) whenever it moves
//   GET  /log/<lines>    the end of the build's log
//   POST /hold/<minutes> keep serving the build served now, while somebody measures it (0 lets go; 30 at most)
//   GET  /healthz
//
// Every parameter is in the path, never the query: Rancher's proxy drops a query on the way through for some
// requests (the dev-api lesson of 0.3.776).
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const DIR = process.env.LIVE_DIR || '';
// 0 is a port too (the tests ask for any free one), so only an unset LIVE_PORT means the pod's.
const PORT = process.env.LIVE_PORT ? Number(process.env.LIVE_PORT) : 8080;
const POLL_MS = Number(process.env.LIVE_POLL_MS) || 1000;
const PING_MS = Number(process.env.LIVE_PING_MS) || 15000;
const LIBRARY = 'dev-extension-live-1.0.0';
const HOLD_MAX_MINUTES = 30;
const LOG_MAX_LINES = 2000;
const LOG_MAX_BYTES = 512 * 1024;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.txt': 'text/plain; charset=utf-8',
};

// The wrapper around the build (plan §6.3, rule 2). Every tab loads the live plugin's entry while the slot is
// up, so the decision whether this tab runs the branch's code is made here, in code that is this server's and
// not the branch's: a tab that will not start the live product gets an empty plugin and evaluates none of the
// build. The rule is the page gate's (channel.ts), read without writing anything:
//   - a ?dev-channel= in the address asks for that channel, and asking for live again is the retry: the gate
//     forgets the fallback note for it. Unless the gate reloaded this tab a moment ago (dev.channel.reload, a
//     minute at most): then the parameter is a leftover of the load that reloaded, and is not obeyed;
//   - otherwise this tab's sessionStorage: live, and not fallen back (dev.channel.fallback). A tab that fell back
//     runs stable until the person asks for live again, so the branch that failed it is not even evaluated.
// The last dev-channel in the address counts, as the gate reads it. Storage that refuses means stable.
const HEAD = [
  '(function () {',
  '  var want = \'stable\';',
  '  try {',
  '    var asked = \'\', m, re = /(?:^|[?&])dev-channel=([^&]*)/g;',
  '    while ((m = re.exec(location.search))) { asked = m[1]; }',
  '    var at = Number(sessionStorage.getItem(\'dev.channel.reload\')) || 0;',
  '    var leftover = at > 0 && Date.now() - at < 60000;',
  '    if ((asked === \'live\' || asked === \'stable\') && !leftover) {',
  '      want = asked;',
  '    } else {',
  '      want = sessionStorage.getItem(\'dev.channel\') === \'live\' && !sessionStorage.getItem(\'dev.channel.fallback\') ? \'live\' : \'stable\';',
  '    }',
  '  } catch (e) { want = \'stable\'; }',
  '  if (want !== \'live\') {',
  '    window[' + JSON.stringify(LIBRARY) + '] = { default: function (p) { if (p) { p.metadata = { name: \'dev-extension-live\', version: \'1.0.0\' }; } } };',
  '    return;',
  '  }',
  '  try {',
  '    var cfg = window.__devLiveConfig || (window.__devLiveConfig = {});',
  '    var cs = document.currentScript && document.currentScript.src;',
  '    if (cs) { cfg.base = cs.replace(/\\/entry\\.js(?:[?#].*)?$/, \'\'); }',
  '    cfg.swapCss = function (css, onDone, onFail) {',
  '      try {',
  '        if (!css || !cfg.base || !document.head) { if (onFail) { onFail(); } return; }',
  '        var old = document.getElementById(\'dev-live-css\');',
  '        var href = cfg.base + \'/\' + css;',
  '        if (old && old.getAttribute(\'href\') === href) { if (onDone) { onDone(); } return; }',
  '        var next = document.createElement(\'link\');',
  '        next.rel = \'stylesheet\';',
  '        next.href = href;',
  '        next.onload = function () { if (old && old.parentNode) { old.parentNode.removeChild(old); } next.id = \'dev-live-css\'; if (onDone) { onDone(); } };',
  '        next.onerror = function () { if (next.parentNode) { next.parentNode.removeChild(next); } if (onFail) { onFail(); } };',
  '        if (old && old.parentNode) { old.parentNode.insertBefore(next, old.nextSibling); } else { document.head.appendChild(next); }',
  '      } catch (e) { if (onFail) { onFail(); } }',
  '    };',
  '    if (cfg.css && cfg.base && document.head) { cfg.swapCss(cfg.css); }',
  '  } catch (e) {}',
  '',
].join('\n');
// On a line of its own: a build that ends in a line comment would otherwise comment the close out.
const TAIL = '\n})();\n';

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeJson(file, value) {
  const tmp = file + '.tmp';

  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function builds() {
  try {
    return fs.readdirSync(path.join(DIR, 'builds')).filter((x) => /^\d+$/.test(x)).map(Number).sort((a, b) => a - b);
  } catch (e) {
    return [];
  }
}

/** The hold, while it lasts and its build is still on the disk. */
function hold() {
  const h = readJson(path.join(DIR, 'hold.json'));
  const build = Number(h && h.build) || 0;

  return build && Date.parse(h.until) > Date.now() && fs.existsSync(path.join(DIR, 'builds', String(build), 'entry.js')) ? { build, until: h.until } : null;
}

/** Where the build is, as the build last wrote it, with what this server serves. */
function backendsNow() {
  const b = readJson(path.join(DIR, 'backend', 'backends.json'));

  if (!b || typeof b !== 'object') {
    return null;
  }
  const runtime = readJson(path.join(DIR, 'backend', 'dev-api', 'runtime.json'));

  return runtime ? Object.assign({}, b, { runtime }) : b;
}

function state() {
  const status = readJson(path.join(DIR, 'status.json')) || { state: 'starting', why: 'the build has not started yet' };
  const current = Number((readJson(path.join(DIR, 'current.json')) || {}).build) || 0;
  const held = hold();
  const serving = held ? held.build : current;
  const servingMeta = serving ? (readJson(path.join(DIR, 'builds', String(serving), 'build.json')) || {}) : {};
  const backends = backendsNow();

  return Object.assign({}, status, {
    current, serving, hold: held, builds: builds(),
  }, servingMeta.jsHash ? { jsHash: String(servingMeta.jsHash) } : {}, servingMeta.cssHash ? { cssHash: String(servingMeta.cssHash) } : {}, servingMeta.css ? { css: String(servingMeta.css) } : {}, backends ? { backends } : {});
}

/** The served entry, made once per build: the config line, the wrapper, the build. */
let made = { key: '', body: null, etag: '', gzip: null };

function entryNow() {
  const n = state().serving;

  if (!n) {
    return null;
  }
  const meta = readJson(path.join(DIR, 'builds', String(n), 'build.json')) || {};
  const backends = backendsNow() || {};
  // Per request rather than per build, so a later phase can change what the config says (the backends) with
  // no rebuild; first in the file, so the build number can be read off its first line.
  const config = JSON.stringify(Object.assign(
    { build: n, sha: String(meta.sha || ''), backends },
    meta.jsHash ? { jsHash: String(meta.jsHash) } : {},
    meta.cssHash ? { cssHash: String(meta.cssHash) } : {},
    meta.css ? { css: String(meta.css) } : {},
  ));
  const key = n + ' ' + config;

  if (made.key !== key) {
    let code;

    try {
      code = fs.readFileSync(path.join(DIR, 'builds', String(n), 'entry.js'));
    } catch (e) {
      return null;
    }
    const body = Buffer.concat([Buffer.from('window.__devLiveConfig = ' + config + ';\n' + HEAD), code, Buffer.from(TAIL)]);

    made = {
      key, body, etag: '"' + crypto.createHash('sha256').update(body).digest('hex').slice(0, 32) + '"', gzip: null,
    };
  }

  return made;
}

function gzipOf(entry) {
  if (!entry.gzip) {
    entry.gzip = new Promise((resolve) => zlib.gzip(entry.body, { level: 6 }, (e, out) => resolve(e ? null : out)));
  }

  return entry.gzip;
}

/** An If-None-Match naming this ETag, weakened or not (a proxy that compresses may weaken it). */
function matches(header, etag) {
  return String(header || '').split(',').map((t) => t.trim().replace(/^W\//, '')).some((t) => t === etag || t === '*');
}

function json(res, status, value) {
  const body = JSON.stringify(value);

  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

const listeners = new Set();
let said = '';

/** Tell every follower, when what /status says has moved. */
function tick() {
  const text = JSON.stringify(state());

  if (text !== said) {
    said = text;
    for (const res of listeners) {
      res.write('data: ' + text + '\n\n');
    }
  }
}

async function serveEntry(req, res) {
  const entry = entryNow();

  if (!entry) {
    return json(res, 503, { error: 'No build has finished yet; GET /status says where the build is.', status: state() });
  }
  const headers = { 'content-type': TYPES['.js'], 'cache-control': 'no-cache', etag: entry.etag, vary: 'Accept-Encoding' };

  if (matches(req.headers['if-none-match'], entry.etag)) {
    res.writeHead(304, headers);

    return res.end();
  }
  const gzip = /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) ? await gzipOf(entry) : null;
  const body = gzip || entry.body;

  res.writeHead(200, Object.assign(headers, { 'content-length': body.length }, gzip ? { 'content-encoding': 'gzip' } : {}));
  res.end(req.method === 'HEAD' ? undefined : body);
}

function serveFile(req, res, rel) {
  const files = path.join(DIR, 'files');
  const file = path.join(files, rel);
  let stat = null;

  try {
    stat = file.indexOf(files + path.sep) === 0 && !/\.tmp$/.test(file) ? fs.statSync(file) : null;
  } catch (e) {}
  if (!stat || !stat.isFile()) {
    return json(res, 404, { error: 'No such file in any kept build: ' + rel });
  }
  res.writeHead(200, {
    'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': IMMUTABLE, 'content-length': stat.size,
  });
  if (req.method === 'HEAD') {
    return res.end();
  }
  fs.createReadStream(file).pipe(res);
}

function serveLog(res, lines) {
  let text = '';

  try {
    const file = path.join(DIR, 'build.log');
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    const length = Math.min(size, LOG_MAX_BYTES);
    const buffer = Buffer.alloc(length);

    fs.readSync(fd, buffer, 0, length, size - length);
    fs.closeSync(fd);
    text = buffer.toString('utf8');
  } catch (e) {
    text = '';
  }
  const all = text.replace(/\n$/, '').split('\n');
  const tail = text ? all.slice(-Math.min(Math.max(lines, 1), LOG_MAX_LINES)).join('\n') + '\n' : '';

  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' });
  res.end(tail);
}

function serveHold(res, minutes) {
  if (!(minutes >= 0 && minutes <= HOLD_MAX_MINUTES)) {
    return json(res, 400, { error: 'A hold is 0 to ' + HOLD_MAX_MINUTES + ' minutes; 0 lets go.' });
  }
  if (minutes === 0) {
    fs.rmSync(path.join(DIR, 'hold.json'), { force: true });
  } else {
    const now = state();
    // A hold made again keeps the build it held, and only moves its end.
    const build = now.hold ? now.hold.build : now.current;

    if (!build) {
      return json(res, 409, { error: 'There is no build to hold yet.', status: now });
    }
    writeJson(path.join(DIR, 'hold.json'), { build, until: new Date(Date.now() + minutes * 60000).toISOString(), at: new Date().toISOString() });
  }
  tick();
  json(res, 200, state());
}

const server = http.createServer((req, res) => {
  const read = req.method === 'GET' || req.method === 'HEAD';
  let m;

  try {
    // Inside the try: a path that is no URL (//) throws, and that ended the server.
    const p = new URL(req.url || '/', 'http://live').pathname;

    if (read && p === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' });

      return res.end('ok');
    }
    if (read && p === '/entry.js') {
      return serveEntry(req, res).catch((e) => json(res, 500, { error: String((e && e.message) || e) }));
    }
    if (read && p === '/status') {
      return json(res, 200, state());
    }
    if (req.method === 'GET' && p === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no',
      });
      res.write('retry: 3000\n\n');
      res.write('data: ' + JSON.stringify(state()) + '\n\n');
      listeners.add(res);
      req.on('close', () => listeners.delete(res));

      return;
    }
    if (read && (m = /^\/log\/(\d{1,4})$/.exec(p))) {
      return serveLog(res, Number(m[1]));
    }
    if (req.method === 'POST' && (m = /^\/hold\/(\d{1,3})$/.exec(p))) {
      req.resume();

      return serveHold(res, Number(m[1]));
    }
    if ((read || req.method === 'POST') && (m = /^\/escape\/(stable|live)$/.exec(p))) {
      req.resume();
      const bdir = path.join(DIR, 'backend');

      fs.mkdirSync(bdir, { recursive: true });
      const mode = { channel: m[1], why: m[1] === 'stable' ? 'escaped to stable' : 'resumed live', at: new Date().toISOString() };

      writeJson(path.join(bdir, 'mode.json'), mode);
      const prev = readJson(path.join(bdir, 'backends.json')) || {};

      writeJson(path.join(bdir, 'backends.json'), Object.assign({}, prev, mode));
      tick();

      return json(res, 200, state());
    }
    if (read && (m = /^\/((?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.@+-]+)$/.exec(p))) {
      return serveFile(req, res, m[1]);
    }

    return json(res, 404, { error: req.method + ' ' + p + ' is not served here.' });
  } catch (e) {
    return json(res, 500, { error: String((e && e.message) || e) });
  }
});

setInterval(tick, POLL_MS);
// A comment line every so often, so a follower whose connection went quiet can tell a dead one from an idle build.
setInterval(() => {
  for (const res of listeners) {
    res.write(': ping\n\n');
  }
}, PING_MS);
said = JSON.stringify(state());
server.listen(PORT, '0.0.0.0', () => console.log('[extension-live] serving ' + DIR + ' on :' + server.address().port));
process.on('SIGTERM', () => process.exit(0));
`;

/**
 * The build container's script, run as the tree's owner (uid 1000). It installs nothing: like the dev-server
 * tool, it waits for the workspace's own install, so node_modules has one writer.
 */
export const LIVE_BUILD_SCRIPT = String.raw`#!/bin/sh
# The extension-live tool's build. Written by the Dev extension (pkg/dev-extension/live-tool.mjs) into the
# tool's live-config ConfigMap; run by the build container as the tree's owner.
WS=/workspaces/$LIVE_WORKSPACE
ROOT=$WS/dashboard
PKG=$ROOT/pkg/dev-extension
LIVE=$WS/.live
export HOME=$WS/.home YARN_CACHE_FOLDER=/workspaces/.shared/yarn npm_config_cache=/workspaces/.shared/npm
export LIVE_DIR=$LIVE LIVE_ROOT=$ROOT
mkdir -p "$LIVE" || exit 1
# Each state is written where the serve container and dev-api read it: status.json, beside the builds.
report() { node /live-config/live-done-plugin.js status "$@"; }
CHILD=""
# The pod's stop reaches this shell first; the watch is a process group of its own, and goes with it. dash's
# kill takes a negative pid for a group, and no "--" before it.
trap '[ -n "$CHILD" ] && kill -TERM -"$CHILD" 2>/dev/null; exit 0' TERM INT

# The workspace installs the dependencies and this waits, rather than installing a second copy: .install-done
# is written after the hard-linked copy or the install has finished, so a half-copied node_modules is never read.
said=""
until [ -f "$ROOT/.install-done" ] && [ -x "$ROOT/node_modules/.bin/vue-cli-service" ]; do
  if [ -z "$said" ]; then
    echo "[extension-live] waiting for the workspace to finish installing its dependencies"
    report waiting "the workspace is installing its dependencies"
    said=1
  fi
  sleep 15 & wait $!
done
if [ ! -f "$PKG/package.json" ]; then
  echo "[extension-live] $ROOT has no pkg/dev-extension to build"
  report failed "this checkout has no pkg/dev-extension to build"
  sleep 3600 & wait $!
  exit 1
fi

# The shell link the package's own vue.config.js reads, made once as build-pkg.sh makes it, and kept out of
# git status so an agent's git add -A never commits it.
if [ ! -e "$PKG/.shell" ]; then
  ln -sfn "$(cd -P "$ROOT/node_modules/@rancher/shell" && pwd)" "$PKG/.shell" || { report failed "could not link .shell"; exit 1; }
fi
mkdir -p "$ROOT/.git/info" 2>/dev/null && { grep -qx '/pkg/dev-extension/.shell' "$ROOT/.git/info/exclude" 2>/dev/null || echo '/pkg/dev-extension/.shell' >> "$ROOT/.git/info/exclude"; }

# Not while the node is busy (node-busy.mjs). Many webpacks compiling at once is what has starved k3s's lease renewals
# before; so the cold build waits, up to five minutes, and runs below everything else when it goes.
${ NODE_BUSY_SH }
waited=0
while [ "$waited" -lt 300 ] && cpu_busy; do
  if [ "$waited" -eq 0 ]; then
    echo "[extension-live] the node is busy; waiting to build"
    report waiting "the node is busy ($used% of its processors' time is in use); the build waits up to 5 minutes for it"
  fi
  sleep 8 & wait $!
  waited=$((waited + 10))
done
IONICE=""
command -v ionice >/dev/null 2>&1 && IONICE="ionice -c 3"

# Back to something that builds when nothing else will (the owner's word, 2026-11-16: the live build is always on, so
# it must not stay stuck). A run whose first build fails, with nothing changed in the checkout for RECOVER_AFTER
# seconds, is stuck. Then, a step at a time, each tried by the next run: the checkout's uncommitted changes go into a
# named stash, so nothing is lost, and its last commit is built; if that does not build either, the checkout goes to
# origin/main, with the commit it was on kept as a branch live/failed-<time>. If main does not build, it waits for a
# change. A change, or a run that built, starts the count again: somebody is working on it, or it works.
RECOVER_AFTER=$LIVE_RECOVER_AFTER
[ -n "$RECOVER_AFTER" ] || RECOVER_AFTER=600
STAGE=0
# A stash is a commit, and git will not make one without a name; this home may not have one.
WHO="-c user.name=extension-live -c user.email=extension-live@localhost"
good() { node -e 'try { process.stdout.write(String(require(process.argv[1]).build || 0)); } catch (e) { process.stdout.write("0"); }' "$LIVE/current.json"; }
recover() {
  stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
  if [ "$STAGE" -eq 0 ] && [ -n "$(git -C "$ROOT" status --porcelain 2>/dev/null)" ] \
    && git -C "$ROOT" $WHO stash push -u -q -m "live: the build stayed broken for $RECOVER_AFTER seconds ($stamp)"; then
    STAGE=1
    echo "[extension-live] the build stayed broken for $RECOVER_AFTER seconds: the checkout's changes are stashed (git stash list), and its last commit is being built"
    report waiting "the build stayed broken for $RECOVER_AFTER seconds, so the checkout's changes are stashed ('git stash list' in it) and its last commit is being built"
    return 0
  fi
  if [ "$STAGE" -le 1 ]; then
    git -C "$ROOT" fetch -q origin main 2>/dev/null
    if git -C "$ROOT" rev-parse -q --verify origin/main >/dev/null 2>&1; then
      [ -n "$(git -C "$ROOT" status --porcelain 2>/dev/null)" ] && git -C "$ROOT" $WHO stash push -u -q -m "live: put aside before going to main ($stamp)"
      git -C "$ROOT" branch -f "live/failed-$stamp" HEAD 2>/dev/null
      if git -C "$ROOT" checkout -q -B main origin/main; then
        STAGE=2
        echo "[extension-live] the last commit does not build either: the checkout is on origin/main now, and the commit it was on is the branch live/failed-$stamp"
        report waiting "the last commit did not build either, so the checkout is on origin/main now; the commit it was on is the branch live/failed-$stamp"
        return 0
      fi
    fi
  fi
  STAGE=3
  echo "[extension-live] neither the last commit nor main builds; it starts again after the next change in $PKG"
  report failed "neither the checkout's last commit nor main builds; waiting for a change"
  return 1
}

cd "$PKG" || exit 1
export VUE_CLI_SERVICE_CONFIG_PATH=/live-config/vue.config.js IONICE
while :; do
  : > "$LIVE/build.log"
  touch "$LIVE/.started"
  rm -f "$LIVE/.exit"
  GOOD=$(good)
  report starting "webpack is starting"
  echo "[extension-live] building $PKG, watching it for changes"
  # setsid, so the watch and everything it starts are one group the trap can stop; tee, so the log is in the
  # tree for GET /log as well as in the pod's own. --mode production: vue-cli builds a --watch in development
  # mode unless told. The entry straight after --target, as build-pkg.sh has it: vue-cli's minimist knows
  # --silent as no boolean, and would take a name after it as its value. --silent: vue-cli's report of each
  # build reads and gzips every file again, and the plugin says what it built in a line.
  setsid sh -c '{ nice -n 15 $IONICE "$0/node_modules/.bin/vue-cli-service" build --mode production --target lib index.ts --name dev-extension-live-1.0.0 --formats umd --dest "$LIVE_DIR/staging" --no-clean --watch --silent; echo $? > "$LIVE_DIR/.exit"; } 2>&1 | tee -a "$LIVE_DIR/build.log"' "$ROOT" &
  CHILD=$!
  wait "$CHILD"
  CHILD=""
  code=$(cat "$LIVE/.exit" 2>/dev/null || echo 1)
  node /live-config/live-done-plugin.js stopped "$code"
  [ "$(good)" != "$GOOD" ] && STAGE=0
  # vue-cli ends its watch when the first build of a run fails. Building again at once would be another cold
  # build of the same broken tree, so this waits for a change: one made since that build started counts, since
  # the watch that would have seen it is gone. Or, past RECOVER_AFTER with none, for the next step back.
  echo "[extension-live] the build stopped (exit $code); it starts again after the next change in $PKG"
  waited=0
  recovered=""
  until [ -n "$(find "$PKG" -name node_modules -prune -o -type f -newer "$LIVE/.started" -print 2>/dev/null | head -n 1)" ]; do
    if [ "$STAGE" -lt 3 ] && [ "$waited" -ge "$RECOVER_AFTER" ]; then
      recover && { recovered=1; break; }
    fi
    sleep 3 & wait $!
    waited=$((waited + 3))
  done
  [ -z "$recovered" ] && STAGE=0
done
`;

/** Every file of the ConfigMap, by its key. */
export function liveConfigFiles() {
  return {
    'vue.config.js':       LIVE_VUE_CONFIG,
    'package.json':        LIVE_CONFIG_PACKAGE,
    'live-done-plugin.js': LIVE_DONE_PLUGIN,
    'serve.js':            LIVE_SERVE,
    'build.sh':            LIVE_BUILD_SCRIPT,
  };
}
