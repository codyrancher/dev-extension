// A workspace's dev server, webpack or Vite, whichever its checkout is on as the server starts.
//
// rancher/dashboard's master moved to Vite (rancher/dashboard#19667) and its release branches are still webpack. The
// supervisor in an all-in-one workspace pod and the dev-server tool both start the server with dev-server.sh
// (workspace-config.ts), which says which one it is, runs it with the wrapper config for it, and exits when a branch
// switch changes the answer. Run here as it runs in a pod, against checkouts whose yarn and Vite are stand-ins that
// write down how they were called. The Vite wrapper is imported the way Vite's native loader imports it, from the
// checkout's directory. The share build's unrewrite is run over a Vite index and a webpack one, and its boot script
// against a stand-in document.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  WORKSPACE_VUE_CONFIG, WORKSPACE_VITE_CONFIG, WORKSPACE_DEV_SERVER, DEV_SERVER_PROCESS,
} from '../workspace-config.ts';
import {
  appsFromSource, renderApp, renderTool, podOf, read, RELEASED,
} from './multiuser-p1-templates.mjs';
import { VARIABLE } from '../render-core.mjs';

const APPS = appsFromSource();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devserver-vite-'));
const config = path.join(root, 'dev-config');
const script = path.join(config, 'dev-server.sh');
const bin = path.join(root, 'bin');
const running = new Set();

fs.mkdirSync(config);
fs.writeFileSync(script, WORKSPACE_DEV_SERVER);
fs.writeFileSync(path.join(config, 'vite.config.mjs'), WORKSPACE_VITE_CONFIG);
fs.writeFileSync(path.join(config, 'vue.config.js'), WORKSPACE_VUE_CONFIG);
fs.writeFileSync(path.join(config, 'package.json'), '{"name": "dev-workspace-config", "private": true}');
fs.mkdirSync(bin);
after(() => {
  for (const child of running) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  }
  fs.rmSync(root, { recursive: true, force: true });
});

// A server stand-in: a node script, so its command line is a node process's as a real one is, that writes down its
// arguments, the environment it cares about and its directory, then stays up (with a child, for the stop) until it is
// told to go, or exits with STAND_IN_EXIT.
const STAND_IN = `#!/usr/bin/env node
const fs = require('fs');
const { spawn } = require('child_process');
const env = Object.fromEntries(['NODE_ENV', 'VUE_CLI_SERVICE_CONFIG_PATH', 'DASHBOARD_VERSION'].map((k) => [k, process.env[k] ?? null]));
fs.appendFileSync(process.env.STAND_IN_LOG, JSON.stringify({ argv: process.argv.slice(2), env, cwd: process.cwd(), pid: process.pid }) + '\\n');
if (process.env.STAND_IN_EXIT) process.exit(Number(process.env.STAND_IN_EXIT));
const child = spawn('sleep', ['300'], { stdio: 'ignore' });
fs.appendFileSync(process.env.STAND_IN_LOG, JSON.stringify({ child: child.pid }) + '\\n');
setInterval(() => {}, 1000);
`;

fs.writeFileSync(path.join(bin, 'yarn'), STAND_IN, { mode: 0o755 });

/** A checkout: `vite` for a Vite one (its config and its binary), `webpack` for one with vue-cli-service, or parts. */
function checkout(name, { viteConfig = '', viteBin = false, vueCli = false, version = true } = {}) {
  const dir = path.join(root, name);

  fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
  if (viteConfig) {
    fs.writeFileSync(path.join(dir, viteConfig), 'export default {};\n');
  }
  if (viteBin) {
    fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'vite'), STAND_IN, { mode: viteBin === 'not-executable' ? 0o644 : 0o755 });
  }
  if (vueCli) {
    fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'vue-cli-service'), '#!/bin/sh\n', { mode: 0o755 });
  }
  if (version) {
    fs.mkdirSync(path.join(dir, 'scripts'));
    // The checkout's own, as `yarn dev` sources it: it exports the version the about page shows, and prints.
    fs.writeFileSync(path.join(dir, 'scripts', 'version'), '#!/bin/bash\nshopt -s extglob\nexport DASHBOARD_VERSION="branch abc123"\necho "VERSION: abc123"\n');
  }

  return dir;
}

const env = (extra = {}) => ({
  PATH: `${ bin }:${ process.env.PATH }`, HOME: root, ...extra,
});

function kindOf(dir) {
  const run = spawnSync('/bin/bash', [script, '--kind'], { cwd: dir, encoding: 'utf8', env: env() });

  assert.equal(run.status, 0, run.stderr);

  return run.stdout.trim();
}

const installed = (dir) => spawnSync('/bin/bash', [script, '--installed'], { cwd: dir, env: env() }).status;

/** dev-server.sh PORT in a checkout, its output gathered; the stand-in's notes are in `log`. */
function serve(dir, port, extra = {}) {
  const log = path.join(dir, `.stand-in-${ port }.log`);
  const child = spawn('/bin/bash', [script, String(port)], {
    cwd: dir, env: env({ STAND_IN_LOG: log, ...extra }), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = [];

  running.add(child);
  child.stdout.on('data', (d) => out.push(String(d)));
  child.stderr.on('data', (d) => out.push(String(d)));
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => {
    running.delete(child);
    resolve({ code, signal });
  }));

  return {
    child,
    exited,
    output: () => out.join(''),
    notes:  () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
  };
}

async function until(what, ms = 15_000) {
  const end = Date.now() + ms;

  while (Date.now() < end) {
    const got = what();

    if (got) {
      return got;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${ what }`);
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

// ── Which one ────────────────────────────────────────────────────────────────────────────────

test('a checkout with a vite.config and an installed Vite runs Vite; every name Vite looks for counts', () => {
  for (const name of ['vite.config.js', 'vite.config.mjs', 'vite.config.ts', 'vite.config.cjs', 'vite.config.mts', 'vite.config.cts']) {
    assert.equal(kindOf(checkout(`kind-${ name }`, { viteConfig: name, viteBin: true })), 'vite', name);
  }
});

test('a checkout is webpack without the config, without the binary, or with a binary that cannot run', () => {
  assert.equal(kindOf(checkout('kind-webpack', { vueCli: true })), 'webpack');
  // A Vite branch whose dependencies are not installed yet: webpack, which waits for an install as it always did.
  assert.equal(kindOf(checkout('kind-config-only', { viteConfig: 'vite.config.mjs' })), 'webpack');
  // Vite installed, by a branch that had it, in a checkout that has moved to one without its config.
  assert.equal(kindOf(checkout('kind-bin-only', { viteBin: true, vueCli: true })), 'webpack');
  assert.equal(kindOf(checkout('kind-bin-not-executable', { viteConfig: 'vite.config.mjs', viteBin: 'not-executable' })), 'webpack');
  // A file only: a directory of that name is not a config.
  const dir = checkout('kind-config-dir', { viteBin: true });

  fs.mkdirSync(path.join(dir, 'vite.config.mjs'));
  assert.equal(kindOf(dir), 'webpack');
});

test('--installed: a Vite checkout is, a webpack one is once vue-cli-service is there', () => {
  assert.equal(installed(checkout('inst-vite', { viteConfig: 'vite.config.mjs', viteBin: true })), 0);
  assert.equal(installed(checkout('inst-webpack', { vueCli: true })), 0);
  assert.equal(installed(checkout('inst-none')), 1);
  // A Vite branch before its install is waited for, as the tool waited for webpack's.
  assert.equal(installed(checkout('inst-vite-config-only', { viteConfig: 'vite.config.mjs' })), 1);
});

// ── How each is run ──────────────────────────────────────────────────────────────────────────

test('Vite: the binary itself, with the wrapper by path, the native loader, the port, NODE_ENV=dev and the version sourced', { timeout: 30_000 }, async() => {
  const dir = checkout('run-vite', { viteConfig: 'vite.config.mjs', viteBin: true });
  const run = serve(dir, 8123);
  const [note] = await until(() => run.notes().length && run.notes());

  assert.deepEqual(note.argv, ['--config', path.join(config, 'vite.config.mjs'), '--configLoader', 'native', '--port', '8123']);
  assert.equal(note.env.NODE_ENV, 'dev');
  assert.equal(note.env.DASHBOARD_VERSION, 'branch abc123');
  assert.equal(note.env.VUE_CLI_SERVICE_CONFIG_PATH, null);
  assert.equal(fs.realpathSync(note.cwd), fs.realpathSync(dir));
  // One line says which, and the version script's own output is there as `yarn dev` shows it.
  await until(() => run.output().includes('VERSION: abc123'));
  assert.match(run.output(), /^\[dev-server\] vite on port 8123$/m);
  process.kill(run.child.pid, 'SIGTERM');
  await run.exited;
});

test('Vite without a scripts/version still starts', { timeout: 30_000 }, async() => {
  const dir = checkout('run-vite-noversion', { viteConfig: 'vite.config.mjs', viteBin: true, version: false });
  const run = serve(dir, 8124);
  const [note] = await until(() => run.notes().length && run.notes());

  assert.equal(note.env.NODE_ENV, 'dev');
  assert.equal(note.env.DASHBOARD_VERSION, null);
  assert.deepEqual(note.argv.slice(-2), ['--port', '8124']);
  // And says nothing about a missing file on the way.
  assert.doesNotMatch(run.output(), /scripts\/version|No such file/);
  process.kill(run.child.pid, 'SIGTERM');
  await run.exited;
});

test('webpack: yarn dev with the port and the wrapper by VUE_CLI_SERVICE_CONFIG_PATH, as before', { timeout: 30_000 }, async() => {
  const dir = checkout('run-webpack', { vueCli: true });
  const run = serve(dir, 8125);
  const [note] = await until(() => run.notes().length && run.notes());

  assert.deepEqual(note.argv, ['dev', '--port', '8125']);
  assert.equal(note.env.VUE_CLI_SERVICE_CONFIG_PATH, path.join(config, 'vue.config.js'));
  // yarn dev sets its own NODE_ENV and sources the version script itself; nothing is set for it here.
  assert.equal(note.env.NODE_ENV, null);
  assert.equal(note.env.DASHBOARD_VERSION, null);
  assert.match(run.output(), /^\[dev-server\] webpack on port 8125$/m);
  process.kill(run.child.pid, 'SIGTERM');
  await run.exited;
});

test('the server\'s exit is the script\'s: the supervisor and the kubelet see it as they saw the server\'s', { timeout: 30_000 }, async() => {
  const run = serve(checkout('run-exit', { viteConfig: 'vite.config.mjs', viteBin: true }), 8126, { STAND_IN_EXIT: '3' });

  assert.deepEqual(await run.exited, { code: 3, signal: null });
});

test('TERM stops the server and what it started, and the script with them', { timeout: 30_000 }, async() => {
  const run = serve(checkout('run-term', { vueCli: true }), 8127);
  const notes = await until(() => run.notes().length >= 2 && run.notes());
  const { pid } = notes[0];
  const { child } = notes[1];

  assert.ok(alive(pid) && alive(child));
  process.kill(run.child.pid, 'SIGTERM');
  assert.deepEqual(await run.exited, { code: 143, signal: null });
  await until(() => !alive(pid) && !alive(child), 5000);
});

test('a branch switch to the other kind stops the server and exits, once, and only on a change', { timeout: 30_000 }, async() => {
  const dir = checkout('run-flip', { viteConfig: 'vite.config.mjs', viteBin: true, vueCli: true });
  const run = serve(dir, 8128);
  const notes = await until(() => run.notes().length >= 2 && run.notes());
  const { pid } = notes[0];
  const { child } = notes[1];

  // Past a few checks with nothing changed: still the same server.
  await new Promise((resolve) => setTimeout(resolve, 3500));
  assert.ok(alive(pid), 'the server is left alone while the checkout is the same kind');
  assert.doesNotMatch(run.output(), /restarting/);

  // A release branch: no vite.config.
  fs.rmSync(path.join(dir, 'vite.config.mjs'));
  assert.deepEqual(await run.exited, { code: 0, signal: null });
  assert.equal(run.output().match(/^\[dev-server\] the checkout runs webpack now, not vite; restarting the dev server$/mg)?.length, 1);
  await until(() => !alive(pid) && !alive(child), 5000);
});

// ── The pattern that finds one running ───────────────────────────────────────────────────────

test('DEV_SERVER_PROCESS: a dev server of either kind, run by node; not a build, a preview, Vitest, Storybook or a shell', () => {
  const cases = {
    'node /w/dashboard/node_modules/.bin/vue-cli-service serve --port 8005':                                       true,
    '/usr/local/bin/node /w/dashboard/node_modules/.bin/vue-cli-service serve':                                      true,
    'node /w/dashboard/node_modules/.bin/vite --config /dev-config/vite.config.mjs --configLoader native --port 8005': true,
    'node ./node_modules/.bin/vite':                                                                                 true,
    'node /w/dashboard/node_modules/.bin/vite serve':                                                                true,
    'node /w/dashboard/node_modules/.bin/vite dev --port 8005':                                                      true,
    'node /w/dashboard/node_modules/vite/bin/vite.js --port 8005':                                                   true,
    'node /w/dashboard/node_modules/.bin/vue-cli-service build --mode production':                                   false,
    'node /w/dashboard/node_modules/.bin/vite build':                                                                false,
    'node /w/dashboard/node_modules/.bin/vite preview --port 8005':                                                  false,
    'node /w/dashboard/node_modules/.bin/vitest run':                                                                false,
    'node /w/dashboard/node_modules/.bin/storybook dev -p 6006':                                                     false,
    'node /w/dashboard/node_modules/.bin/viteserve':                                                                 false,
    'node /w/dashboard/node_modules/.bin/vite servers':                                                              false,
    'bash -c source ./scripts/version && NODE_ENV=dev ./node_modules/.bin/vite':                                     false,
    'grep node_modules/.bin/vite':                                                                                   false,
  };

  for (const [line, want] of Object.entries(cases)) {
    // pgrep -f matches the pattern against the command line as an extended regular expression, as grep -E does.
    const got = spawnSync('grep', ['-Eq', DEV_SERVER_PROCESS], { input: line }).status === 0;

    assert.equal(got, want, line);
  }
});

test('pgrep finds a running Vite with DEV_SERVER_PROCESS, and not a Vite build beside it', async() => {
  const dir = checkout('pgrep', { viteConfig: 'vite.config.mjs', viteBin: true });
  const vite = path.join(dir, 'node_modules', '.bin', 'vite');
  const start = (args) => {
    const child = spawn(process.execPath, [vite, ...args], { cwd: dir, env: env({ STAND_IN_LOG: path.join(dir, `.${ args[0] }.log`) }), detached: true, stdio: 'ignore' });

    running.add(child);

    return child;
  };
  const server = start(['--port', '8129']);
  const build = start(['build']);

  await until(() => fs.existsSync(path.join(dir, '.--port.log')) && fs.existsSync(path.join(dir, '.build.log')));
  const found = spawnSync('pgrep', ['-f', DEV_SERVER_PROCESS], { encoding: 'utf8' }).stdout.split('\n').map(Number);

  assert.ok(found.includes(server.pid), 'the server');
  assert.ok(!found.includes(build.pid), 'not the build');
  for (const child of [server, build]) {
    process.kill(-child.pid, 'SIGKILL');
  }
});

test('the supervisor, the page and the dev-server tool look for the same pattern, and no copy of the webpack-only one is left', () => {
  const sources = ['apps.ts', 'lte.ts', 'workspace-tools.ts', 'workspace-config.ts'];

  for (const file of sources) {
    assert.doesNotMatch(read(file), /pgrep -f "\^\[\^ \]\*node \.\*vue-cli-service serve"/, file);
  }
  assert.match(read('apps.ts'), /`servers\(\) \{ pgrep -f "\$\{ DEV_SERVER_PROCESS \}" 2>\/dev\/null; \}`,/);
  assert.match(read('workspace-tools.ts'), /`pgrep -f "\$\{ DEV_SERVER_PROCESS \}" >\/dev\/null 2>&1 && echo RUNNING`,/);
  assert.match(read('workspace-tools.ts'), /^import \{ DEV_SERVER_PROCESS \} from '\.\/workspace-config';$/m);
});

test('the supervisor\'s servers() and foreign(), as rendered, see a Vite server; ours by its group, another as foreign', async() => {
  const app = renderApp(APPS.rancherWorkspaceApp(RELEASED));
  const serveSh = app.find((o) => o.kind === 'ConfigMap' && o.metadata.name === 'dev-workspace-config').data['serve.sh'];
  const fns = serveSh.split('\n').filter((l) => /^(servers|foreign)\(\) \{/.test(l));

  assert.equal(fns.length, 2);
  const dir = checkout('supervisor', { viteConfig: 'vite.config.mjs', viteBin: true });
  const vite = path.join(dir, 'node_modules', '.bin', 'vite');
  const ours = spawn(process.execPath, [vite, '--port', '8130'], { cwd: dir, env: env({ STAND_IN_LOG: path.join(dir, '.ours.log') }), detached: true, stdio: 'ignore' });
  const theirs = spawn(process.execPath, [vite], { cwd: dir, env: env({ STAND_IN_LOG: path.join(dir, '.theirs.log') }), detached: true, stdio: 'ignore' });

  running.add(ours);
  running.add(theirs);
  await until(() => fs.existsSync(path.join(dir, '.ours.log')) && fs.existsSync(path.join(dir, '.theirs.log')));
  const ask = (fn) => spawnSync('/bin/bash', ['-c', `${ fns.join('\n') }\nSERVER=${ ours.pid }\n${ fn }`], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);

  assert.ok(ask('servers').includes(ours.pid) && ask('servers').includes(theirs.pid));
  assert.ok(ask('foreign').includes(theirs.pid));
  assert.ok(!ask('foreign').includes(ours.pid));
  for (const child of [ours, theirs]) {
    process.kill(-child.pid, 'SIGKILL');
  }
});

// ── Where it is shipped ──────────────────────────────────────────────────────────────────────

test('the workspace App ships both configs and the start script byte for byte, and its supervisor starts the server with it', () => {
  for (const released of ['', RELEASED]) {
    const objects = renderApp(APPS.rancherWorkspaceApp(released));
    const data = objects.find((o) => o.kind === 'ConfigMap' && o.metadata.name === 'dev-workspace-config').data;

    assert.equal(data['vue.config.js'], WORKSPACE_VUE_CONFIG);
    assert.equal(data['vite.config.mjs'], WORKSPACE_VITE_CONFIG);
    assert.equal(data['dev-server.sh'], WORKSPACE_DEV_SERVER);
    assert.equal(data['package.json'], '{"name": "dev-workspace-config", "private": true}\n');
    const serveSh = data['serve.sh'];
    const start = serveSh.split('\n').filter((l) => l.includes('setsid bash -c'));

    assert.equal(start.length, 1);
    assert.equal(start[0], '  setsid bash -c \'if [ -f "$RETARGET" ]; then set -a; . "$RETARGET"; set +a; fi; nice -n 15 $IONICE /bin/bash /dev-config/dev-server.sh "$PORT" 2>&1 | tee "$LOG"\' &');
    const servers = `servers() { pgrep -f "${ DEV_SERVER_PROCESS }" 2>/dev/null; }`;

    assert.ok(serveSh.includes(servers));
    // How a server is run is dev-server.sh's alone: the pattern above is the only mention of either kind.
    assert.doesNotMatch(serveSh.replace(servers, ''), /yarn dev|vue-cli-service|VUE_CLI_SERVICE_CONFIG_PATH|vite/);
    // Mounted whole, so the kubelet updates it in place: what dev-server.sh says reaches a pod at its next start.
    const pod = podOf(objects);
    const volume = pod.volumes.find((v) => v.configMap?.name === 'dev-workspace-config');
    const mount = pod.containers.find((c) => c.name === 'workspace').volumeMounts.find((m) => m.name === volume.name);

    assert.equal(mount.mountPath, '/dev-config');
    assert.equal(mount.subPath, undefined);
  }
});

test('the dev-server tool ships both configs and the start script, waits for an install of either kind, and runs the script as uid 1000', () => {
  const objects = renderTool(APPS.devServerToolApp(), 'lte-x', 'dev-server');
  const data = objects.find((o) => o.kind === 'ConfigMap').data;

  assert.deepEqual(Object.keys(data).sort(), ['dev-server.sh', 'package.json', 'vite.config.mjs', 'vue.config.js']);
  assert.equal(data['vue.config.js'], WORKSPACE_VUE_CONFIG);
  assert.equal(data['vite.config.mjs'], WORKSPACE_VITE_CONFIG);
  assert.equal(data['dev-server.sh'], WORKSPACE_DEV_SERVER);
  const container = podOf(objects).containers[0];
  const steps = container.command[2].split(' && ');

  assert.deepEqual(container.command.slice(0, 2), ['/bin/sh', '-c']);
  assert.deepEqual(steps.slice(-2), [
    '/bin/bash /dev-config/dev-server.sh --installed || { echo "[dev-server] waiting for the workspace to finish installing its dependencies"; sleep 20; exit 1; }',
    'exec setpriv --reuid=1000 --regid=1000 --init-groups nice -n 10 /bin/bash /dev-config/dev-server.sh 8005',
  ]);
  assert.doesNotMatch(container.command[2], /yarn dev|vue-cli-service/);
  assert.ok(container.volumeMounts.some((m) => m.name === 'dev-config' && m.mountPath === '/dev-config' && m.readOnly && !m.subPath));
});

test('nothing in the shipped files is a ${name} the renderers would fill in', () => {
  for (const [name, text] of Object.entries({ WORKSPACE_VITE_CONFIG, WORKSPACE_DEV_SERVER })) {
    assert.deepEqual(text.match(new RegExp(VARIABLE.source, 'g')), null, name);
    assert.deepEqual(text.match(/\$\{([A-Za-z0-9_]+)\}/g), null, name);
  }
});

// ── The Vite wrapper ─────────────────────────────────────────────────────────────────────────

const wrapper = path.join(config, 'vite.config.mjs');

/**
 * What Vite ends up with for a checkout whose own config is `source`, under `proxy` as DEV_PROXY_PATH: the wrapper
 * imported from the checkout's directory, its default called as Vite calls a config function.
 */
function resolved(name, source, { proxy = '', file = 'vite.config.mjs', extra = [] } = {}) {
  const dir = path.join(root, name);

  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, file), source);
  for (const [other, text] of extra) {
    fs.writeFileSync(path.join(dir, other), text);
  }
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const made = await import(${ JSON.stringify(`file://${ wrapper }`) }).then((m) => m.default({ command: 'serve', mode: 'development' }));
    const plugin = (made.plugins || []).find((p) => p && p.name === 'dev-workspace:proxy-path');
    console.log(JSON.stringify({ ...made, plugins: (made.plugins || []).map((p) => p.name), seen: globalThis.seen, plugin: !!plugin }));
  `], { cwd: dir, encoding: 'utf8', env: { ...process.env, DEV_PROXY_PATH: proxy } });

  return { status: run.status, stderr: run.stderr, config: run.status === 0 ? JSON.parse(run.stdout) : null };
}

// The shell's shape: a function of Vite's env that reads ROUTER_BASE as it runs, with TLS, a port, the API proxied and
// the hot-reload client port.
const SHELL_LIKE = `export default async (env) => {
  globalThis.seen = { routerBase: process.env.ROUTER_BASE, env };
  return {
    base: '/resources/',
    server: { host: '0.0.0.0', port: 8005, strictPort: true, https: { key: 'k', cert: 'c' }, proxy: { '/v1': { target: 'https://rancher' } }, hmr: { clientPort: 4443 } },
    plugins: [{ name: 'shell:index-html' }],
    build: { outDir: 'dist' },
  };
};
`;

test('at its own origin: the checkout\'s config with every Host allowed and no error overlay, TLS, port and proxy its own', () => {
  const { config: made, stderr } = resolved('wrap-own', SHELL_LIKE);

  assert.ok(made, stderr);
  assert.deepEqual(made.seen, { routerBase: '/', env: { command: 'serve', mode: 'development' } });
  assert.equal(made.base, '/resources/');
  assert.deepEqual(made.server, {
    host: '0.0.0.0', port: 8005, strictPort: true, https: { key: 'k', cert: 'c' }, proxy: { '/v1': { target: 'https://rancher' } }, hmr: { clientPort: 4443, overlay: false }, allowedHosts: true,
  });
  assert.deepEqual(made.plugins, ['shell:index-html']);
  assert.deepEqual(made.build, { outDir: 'dist' });
});

test('behind the proxy path: the prefix as base and router base, plain http, no API proxying, and the prefix plugin first', () => {
  for (const proxy of ['/k8s/clusters/local/api/v1/namespaces/ns/pods/http:p:8005/proxy', '/k8s/clusters/local/api/v1/namespaces/ns/pods/http:p:8005/proxy/']) {
    const { config: made, stderr } = resolved(`wrap-proxy-${ proxy.length }`, SHELL_LIKE, { proxy });
    const prefix = '/k8s/clusters/local/api/v1/namespaces/ns/pods/http:p:8005/proxy/';

    assert.ok(made, stderr);
    assert.equal(made.seen.routerBase, prefix);
    assert.equal(made.base, prefix);
    assert.equal(made.server.https, false);
    assert.deepEqual(made.server.proxy, {});
    assert.equal(made.server.allowedHosts, true);
    assert.deepEqual(made.server.hmr, { clientPort: 4443, overlay: false });
    assert.deepEqual(made.plugins, ['dev-workspace:proxy-path', 'shell:index-html']);
  }
});

test('a config that is an object, or turns hot reload off, or has no server, is wrapped as it is', () => {
  const object = resolved('wrap-object', 'export default { base: \'/\', server: { hmr: false } };\n').config;

  assert.equal(object.base, '/');
  assert.equal(object.server.hmr, false);
  assert.equal(object.server.allowedHosts, true);
  const bare = resolved('wrap-bare', 'export default () => ({});\n').config;

  assert.deepEqual(bare.server, { allowedHosts: true, hmr: { overlay: false } });
  assert.deepEqual(bare.plugins, []);
});

test('the checkout\'s config is found the way Vite finds one, first name first; with none it says so', () => {
  const both = resolved('wrap-order', 'export default { base: \'/from-js/\' };\n', { file: 'vite.config.js', extra: [['vite.config.mjs', 'export default { base: \'/from-mjs/\' };\n'], ['package.json', '{"type": "module"}']] });

  assert.equal(both.config.base, '/from-js/');
  const none = resolved('wrap-none', 'export default {};\n', { file: 'not-a-config.mjs' });

  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /There is no vite\.config in .*wrap-none, and this config only wraps the checkout's own\./);
});

test('the prefix plugin puts the prefix back on requests and on the socket, once, and moves module scripts out of attributes', async() => {
  const dir = path.join(root, 'wrap-plugin');

  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'vite.config.mjs'), 'export default {};\n');
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const made = await import(${ JSON.stringify(`file://${ wrapper }`) }).then((m) => m.default({ command: 'serve', mode: 'development' }));
    const plugin = made.plugins[0];
    const used = [];
    const upgrades = [];
    plugin.configureServer({ middlewares: { use: (fn) => used.push(fn) }, httpServer: { prependListener: (event, fn) => upgrades.push([event, fn]) } });
    const through = (url) => { const req = { url }; let nexted = false; used[0](req, {}, () => { nexted = true; }); return [req.url, nexted]; };
    const upgrade = (url) => { const req = { url }; upgrades[0][1](req); return req.url; };
    const html = '<script type="module" src="/p/x/@vite/client"></script>\\n<script type="module" crossorigin src="/p/x/shell/initialize/entry.js"></script>\\n<script src="/p/x/classic.js"></script>\\n<link rel="icon" href="/p/x/favicon.png">\\n<link rel="stylesheet" href="https://cdn.example/a.css">';
    console.log(JSON.stringify({
      order: plugin.enforce, hookOrder: plugin.transformIndexHtml.order, used: used.length, event: upgrades.map((u) => u[0]),
      root: through('/'), deep: through('/c/local/explorer/apps.deployment'), already: through('/p/x/@vite/client'), socket: upgrade('/'), socketAlready: upgrade('/p/x/'),
      html: plugin.transformIndexHtml.handler(html),
    }));
  `], { cwd: dir, encoding: 'utf8', env: { ...process.env, DEV_PROXY_PATH: '/p/x' } });

  assert.equal(run.status, 0, run.stderr);
  const got = JSON.parse(run.stdout);

  assert.equal(got.order, 'pre');
  assert.equal(got.hookOrder, 'post');
  assert.equal(got.used, 1);
  assert.deepEqual(got.event, ['upgrade']);
  assert.deepEqual(got.root, ['/p/x/', true]);
  assert.deepEqual(got.deep, ['/p/x/c/local/explorer/apps.deployment', true]);
  assert.deepEqual(got.already, ['/p/x/@vite/client', true]);
  assert.equal(got.socket, '/p/x/');
  assert.equal(got.socketAlready, '/p/x/');
  assert.equal(got.html, [
    '<script type="module">import "/p/x/@vite/client";</script>',
    '<script type="module">import "/p/x/shell/initialize/entry.js";</script>',
    '<script src="/classic.js"></script>',
    '<link rel="icon" href="/favicon.png">',
    '<link rel="stylesheet" href="https://cdn.example/a.css">',
  ].join('\n'));
});

// ── The share build's unrewrite ──────────────────────────────────────────────────────────────

const UNREWRITE = Buffer.from(/export const UNREWRITE_B64 = '([^']+)';/.exec(read('apps.ts'))[1], 'base64').toString('utf8');
const unrewriteJs = path.join(root, 'unrewrite.js');

fs.writeFileSync(unrewriteJs, UNREWRITE);

/** The unrewrite over an index, then its boot script against a stand-in document: what each tag became. */
function unrewritten(name, html) {
  const file = path.join(root, `${ name }.html`);

  fs.writeFileSync(file, html);
  const run = spawnSync(process.execPath, [unrewriteJs, file], { encoding: 'utf8' });

  assert.equal(run.status, 0, run.stderr);
  const out = fs.readFileSync(file, 'utf8');
  const boot = /<script>(\(function\(\)\{var tags=[\s\S]*?)<\/script><\/head>/.exec(out);

  assert.ok(boot, out);
  const appended = [];
  const document = {
    createElement: (tag) => ({ tag }),
    head:          { appendChild: (e) => appended.push(e) },
  };

  new Function('document', boot[1])(document);

  return { out, said: run.stdout.trim(), appended, tags: JSON.parse(/var tags=(\[.*?\]);/.exec(boot[1])[1]) };
}

test('a Vite index: its module entry goes back as a module, its preloads and styles with their crossorigin', () => {
  const got = unrewritten('vite', [
    '<html><head>',
    '<link rel="shortcut icon" type="image/x-icon" href="/favicon.png" >',
    '<script type="module" crossorigin src="/dashboard/js/index.B717.js"></script>',
    '<link rel="modulepreload" crossorigin href="/dashboard/js/vendors.Cek.js">',
    '<link rel="stylesheet" crossorigin="use-credentials" href="/dashboard/css/index.CQa.css">',
    '</head><body><div id="app"></div><script>window.theme = 1;</script></body></html>',
  ].join('\n'));

  assert.equal(got.said, 'index: 4 tags moved into a script');
  assert.doesNotMatch(got.out.replace(/<script>\(function[\s\S]*?<\/script>/, ''), /\s(src|href)="/);
  assert.match(got.out, /<script>window\.theme = 1;<\/script>/);
  // Scripts first, then links, as it always put them back.
  assert.deepEqual(got.appended, [
    { tag: 'script', src: '/dashboard/js/index.B717.js', type: 'module', crossOrigin: '' },
    { tag: 'link', href: '/favicon.png', rel: 'shortcut icon' },
    { tag: 'link', href: '/dashboard/js/vendors.Cek.js', rel: 'modulepreload', crossOrigin: '' },
    { tag: 'link', href: '/dashboard/css/index.CQa.css', rel: 'stylesheet', crossOrigin: 'use-credentials' },
  ]);
});

test('a webpack index comes out as it did: deferred classic scripts, stylesheets, no type and no crossorigin', () => {
  const got = unrewritten('webpack', [
    '<html><head>',
    '<link rel="shortcut icon" type="image/x-icon" href="/favicon.png">',
    '<script defer="defer" src="/dashboard/js/chunk-vendors.1.js"></script><script defer="defer" src="/dashboard/js/app.2.js"></script>',
    '<link href="/dashboard/css/app.3.css" rel="stylesheet">',
    '<link rel="preload" as="font" href="/dashboard/fonts/a.woff2">',
    '</head><body></body></html>',
  ].join('\n'));

  // The list the boot script carries is the one it carried before Vite, key for key.
  assert.deepEqual(got.tags, [
    { t: 'script', u: '/dashboard/js/chunk-vendors.1.js' },
    { t: 'script', u: '/dashboard/js/app.2.js' },
    { t: 'link', u: '/favicon.png', rel: 'shortcut icon', as: '' },
    { t: 'link', u: '/dashboard/css/app.3.css', rel: 'stylesheet', as: '' },
    { t: 'link', u: '/dashboard/fonts/a.woff2', rel: 'preload', as: 'font' },
  ]);
  assert.deepEqual(got.appended, [
    { tag: 'script', src: '/dashboard/js/chunk-vendors.1.js', defer: true },
    { tag: 'script', src: '/dashboard/js/app.2.js', defer: true },
    { tag: 'link', href: '/favicon.png', rel: 'shortcut icon' },
    { tag: 'link', href: '/dashboard/css/app.3.css', rel: 'stylesheet' },
    { tag: 'link', href: '/dashboard/fonts/a.woff2', rel: 'preload', as: 'font' },
  ]);
});
