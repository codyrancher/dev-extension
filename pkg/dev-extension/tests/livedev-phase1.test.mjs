// Live dev, Phase 1 (agents/docs/live-dev/plan.md, "Phase 1" and its "as built" notes): the `extension-live` build slot,
// which reaches no tab yet.
//
// What is pinned here:
//   - the App's objects: the namespace, the live-config ConfigMap, the Deployment's `build` and `serve`, and a
//     ClusterIP Service; both containers run as the tree's owner, the build niced, idle for I/O and behind the
//     wait for a busy node, waiting for the workspace's own install and installing nothing; no containerPort anywhere;
//   - every existing App unchanged: its definition fingerprint, computed from the source, is the one the
//     cluster's App carries (read 2026-11-15), so no tool App is rewritten and no Installation rendered again;
//   - TOOL_LIMITS: one slot of its own, beside the dev servers' three;
//   - a start of the slot from a workspace refused, and from anything that is not a page through the aggregator;
//   - GET /live's shape, and its feed: the tool's /events followed, each status pushed;
//   - LiveDonePlugin's last good build, run over a fake build directory: current moves only for a build that is
//     written, parses and defines its global, and a held build keeps its files through the sweep;
//   - the serve script's headers: the wrapped entry with no-cache and an ETag, a 304 on the same ETag, gzip,
//     immutable chunks, the hold;
//   - the build script, run with a fake vue-cli-service: the link, the exclude, the arguments, the niceness, the
//     restart on a change, the stop;
//   - the wrapper vue.config.js over the package's real config;
//   - dev-api's size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as liveTool from '../live-tool.mjs';
import { NODE_BUSY_SH } from '../node-busy.mjs';
import { WORKSPACE_REAPER } from '../workspace-reaper.mjs';
import { WORKSPACE_VUE_CONFIG, WORKSPACE_VITE_CONFIG, WORKSPACE_DEV_SERVER } from '../workspace-config.ts';
import {
  LIVE_LIBRARY, LIVE_SERVE_PORT, LIVE_SERVICE_PORT, LIVE_CONFIG_MAP, LIVE_VUE_CONFIG, LIVE_DONE_PLUGIN, LIVE_SERVE,
  LIVE_BUILD_SCRIPT, liveConfigFiles, liveDirOf,
} from '../live-tool.mjs';
import {
  LIVE_SLOT_KIND, LIVE_SLOT_HOLD_MAX_MINUTES, liveSlotBinding, liveSlotUrl, liveSlotBuild, liveSlotRecord,
  liveSlotHoldRefusal, liveSlotRetry, liveSlotFollow,
} from '../dev-api/live-slot.mjs';
import { eventStreamFrames } from '../dev-api/event-stream.mjs';
import {
  TOOL_LIMITS, toolLimit, toolLimitsFrom, toolSlotCheck, toolSlotRefusal,
} from '../tool-limits.mjs';
import { writeForwardWanted } from '../dev-api/write-forward.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { renderFingerprint } from '../dev-api/render-bundles.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const REPO = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const scratch = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `p1-${ tag }-`));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function built(stubs, code, name) {
  const names = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `${ code }\nreturn ${ name };`)(...names.map((n) => stubs[n]));
}

/** One top-level declaration of server.mjs, from its first line to the line that closes it. */
function slice(head, close = '\n}\n') {
  const start = server.indexOf(head);

  assert.ok(start >= 0, `server.mjs has ${ head }`);

  return server.slice(start, server.indexOf(close, start) + close.length);
}

/** Wait for `test` to hold, up to `ms`. */
async function until(what, test, ms = 10_000) {
  const from = Date.now();

  for (;;) {
    const value = await test();

    if (value) {
      return value;
    }
    if (Date.now() - from > ms) {
      assert.fail(`timed out waiting for ${ what }`);
    }
    await wait(50);
  }
}

// ── The Apps, from their source ────────────────────────────────────────────────────────────────

/**
 * lte.ts's Apps as the page writes them: its body run with its types stripped, the constants it imports read
 * from their sources (constants.ts and api.ts run browser code at their tops, so their lines are read rather
 * than the modules run), and live-tool.mjs's names as they are.
 */
function appsFromSource() {
  const constants = read('config/constants.ts');
  const one = (name, text = constants) => {
    const m = new RegExp(`^export const ${ name } = '([^']*)';$`, 'm').exec(text);

    assert.ok(m, name);

    return m[1];
  };
  const toolApps = /export const TOOL_APPS: Record<string, string> = (\{[\s\S]*?\n\});/.exec(constants);

  assert.ok(toolApps, 'constants.ts has TOOL_APPS');
  const names = {
    ...Object.fromEntries(['LABEL_WORKSPACE', 'LABEL_APP', 'LABEL_CLUSTER', 'LABEL_TOOL', 'LABEL_TOOL_OF', 'APP_KIND_LABEL', 'APP_KIND_WORKSPACE', 'LTE_APP', 'WORKSPACE_PORT_ANNOTATION', 'WORKSPACE_SCHEME_ANNOTATION', 'DEV_API_IN_CLUSTER'].map((n) => [n, one(n)])),
    TOOL_APPS:            built({}, `const apps = ${ toolApps[1] };`, 'apps'),
    GITHUB_BROWSER_CDP:   one('GITHUB_BROWSER_CDP', read('api.ts')),
    WORKSPACE_VUE_CONFIG,
    WORKSPACE_VITE_CONFIG,
    WORKSPACE_DEV_SERVER,
    // No workspace image named, as in a release the image Job has not published one for.
    WORKSPACE_IMAGE_RELEASED: '',
    WORKSPACE_REAPER,
    ...liveTool,
  };
  const lte = read('lte.ts');
  const body = lte.slice(lte.indexOf("from './api';") + "from './api';".length);

  return built(names, stripTypeScriptTypes(body).replace(/^export /gm, ''), '{ lteWorkspaceApp, devServerToolApp, storybookToolApp, rancherToolApp, firefoxToolApp, extensionLiveToolApp, lteApps }');
}

/** apps.ts's definitionVersion: the fingerprint ensureDefaultApp stamps on an App and compares to rewrite it. */
function definitionVersion(spec) {
  const apps = read('apps.ts');
  const start = apps.indexOf('function definitionVersion(');

  return built({}, stripTypeScriptTypes(apps.slice(start, apps.indexOf('\n}\n', start) + 2)), 'definitionVersion')(spec);
}

/** dev-api's renderer, as renderTool runs it over a tool's templates. */
function rendered(app, values) {
  const substitute = built({}, slice('function substitute('), 'substitute');

  return app.spec.templates.map((t) => substitute(JSON.parse(t.content), { ...app.spec.values, ...values }));
}

const APPS = appsFromSource();

test('the App: a namespace, the live-config ConfigMap, a Deployment of build and serve, and a ClusterIP Service', () => {
  const app = APPS.extensionLiveToolApp();

  assert.equal(app.metadata.name, 'lte-extension-live');
  assert.equal(app.metadata.annotations['dev.rancher.io/multitenant'], 'true');
  assert.match(app.metadata.annotations['dev.rancher.io/openapi'], /\/entry\.js:[\s\S]*\/status:[\s\S]*\/events:[\s\S]*\/hold\/\{minutes\}:/);
  assert.deepEqual(app.spec.templates.map((t) => t.name), ['namespace.json', 'config.json', 'deployment.json', 'service.json']);
  // Every template parses as dev-api renders it: JSON, the reason tool templates are written that way.
  const ns = 'dev-lte-dx-p1-extension-live';
  const [namespace, config, deployment, service] = rendered(app, {
    workspace: 'lte-dx-p1', namespace: ns, install: 'lte-dx-p1-extension-live', app: app.metadata.name, instance: 'lte-dx-p1-extension-live',
  });

  assert.deepEqual(namespace.metadata.labels, { 'dev.rancher.io/tool': 'extension-live', 'dev.rancher.io/tool-of': 'lte-dx-p1' });
  assert.deepEqual(namespace.metadata.annotations, { 'dev.rancher.io/port': '80', 'dev.rancher.io/scheme': 'http' });
  assert.equal(config.metadata.name, LIVE_CONFIG_MAP);
  assert.deepEqual(config.data, liveConfigFiles(), 'the files as written, with nothing of them substituted');
  assert.deepEqual(Object.keys(config.data).sort(), ['build.sh', 'live-done-plugin.js', 'package.json', 'serve.js', 'vue.config.js']);

  // ClusterIP (decision F): only the apiserver's proxy and dev-api reach it; port 80 to the server's 8080 by number.
  assert.equal(service.spec.type, 'ClusterIP');
  assert.deepEqual(service.spec.ports, [{ name: 'http', port: LIVE_SERVICE_PORT, targetPort: LIVE_SERVE_PORT }]);
  assert.deepEqual(service.spec.selector, { app: ns });
  assert.equal(service.metadata.name, ns);

  const pod = deployment.spec.template.spec;
  const [build, serve] = pod.containers;

  assert.equal(deployment.spec.strategy.type, 'Recreate');
  assert.deepEqual(pod.containers.map((c) => c.name), ['build', 'serve']);
  // The files' fingerprint on the pod (lte.ts's FNV over each key and its text), so a start after a release that
  // changed them replaces the pod.
  const files = liveConfigFiles();
  const text = Object.keys(files).sort().map((k) => `${ k }\n${ files[k] }`).join('\n');
  let h = 2166136261;

  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  assert.equal(deployment.spec.template.metadata.annotations['dev.rancher.io/config'], (h >>> 0).toString(16));
  // No containerPort anywhere: a Service reaches a port by number, and so does the probe.
  assert.doesNotMatch(JSON.stringify(app), /containerPort/);
  assert.equal(build.ports, undefined);
  assert.equal(serve.ports, undefined);
  assert.deepEqual(serve.readinessProbe.httpGet, { path: '/healthz', port: LIVE_SERVE_PORT });
  // Both as the tree's owner, from the ConfigMap.
  assert.deepEqual(build.command, ['/bin/sh', '-c', 'exec setpriv --reuid=1000 --regid=1000 --init-groups /bin/sh /live-config/build.sh']);
  assert.deepEqual(serve.command, ['/bin/sh', '-c', 'exec setpriv --reuid=1000 --regid=1000 --init-groups node /live-config/serve.js']);
  assert.deepEqual(build.env, [{ name: 'LIVE_WORKSPACE', value: 'lte-dx-p1' }, { name: 'NODE_OPTIONS', value: '--max_old_space_size=3072' }]);
  assert.deepEqual(serve.env, [{ name: 'LIVE_DIR', value: liveDirOf('lte-dx-p1') }, { name: 'LIVE_PORT', value: '8080' }]);
  assert.deepEqual(build.resources, { requests: { cpu: '500m', memory: '1536Mi' }, limits: { cpu: '2', memory: '4Gi' } });
  // The workspace's own tree, the caches and the store's objects, since multi-user P1.9b (2026-12-09): the whole
  // trees root before.
  assert.deepEqual(pod.volumes[0], { name: 'tree', hostPath: { path: '/var/lib/rancher/dev-workspaces/lte-dx-p1', type: 'DirectoryOrCreate' } });
  assert.deepEqual(pod.volumes.map((v) => v.name), ['tree', 'cache-yarn', 'cache-npm', 'cache-cypress', 'cache-playwright', 'store-objects', 'live-config']);
  assert.ok(!pod.volumes.some((v) => v.hostPath?.path === '/var/lib/rancher/dev-workspaces'), 'not the whole trees root');
  assert.deepEqual(pod.volumes.at(-1), { name: 'live-config', configMap: { name: LIVE_CONFIG_MAP } });
  // Nothing of `${...}` is left for anything to substitute again.
  assert.doesNotMatch(JSON.stringify([namespace, config, deployment, service]), /\$\{/);
  assert.equal(deployment.metadata.labels.app, ns);
});

test('the build script: niced, idle for I/O, not while the node is busy, waiting for the workspace\'s install, installing nothing', () => {
  const s = LIVE_BUILD_SCRIPT;

  assert.match(s, /until \[ -f "\$ROOT\/\.install-done" \] && \[ -x "\$ROOT\/node_modules\/\.bin\/vue-cli-service" \]; do/);
  assert.doesNotMatch(s, /yarn install|npm (install|ci)|yarn add/);
  assert.ok(s.includes(`\n${ NODE_BUSY_SH }\n`), 'what busy means is node-busy.mjs\'s');
  assert.match(s, /IONICE="ionice -c 3"/);
  // Production mode, which vue-cli drops for a --watch unless told; the entry before any flag minimist cannot type.
  assert.match(s, /nice -n 15 \$IONICE "\$0\/node_modules\/\.bin\/vue-cli-service" build --mode production --target lib index\.ts --name dev-extension-live-1\.0\.0 --formats umd --dest "\$LIVE_DIR\/staging" --no-clean --watch --silent;/);
  assert.match(s, /export VUE_CLI_SERVICE_CONFIG_PATH=\/live-config\/vue\.config\.js/);
  assert.equal(spawnSync('sh', ['-n', '-c', s]).status, 0, 'sh -n');
  for (const [name, text] of Object.entries({ 'vue.config.js': LIVE_VUE_CONFIG, 'live-done-plugin.js': LIVE_DONE_PLUGIN, 'serve.js': LIVE_SERVE })) {
    const dir = scratch('check');

    fs.writeFileSync(path.join(dir, name), text);
    assert.equal(spawnSync(process.execPath, ['--check', path.join(dir, name)]).status, 0, `node --check ${ name }`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // None of them can be read as a placeholder by dev-api's renderer or end the template that holds it.
  for (const [name, text] of Object.entries(liveConfigFiles())) {
    assert.doesNotMatch(text, /\$\{|`/, name);
  }
});

test('lteApps adds the App last, and the page\'s tool tables name it without offering it on every workspace', () => {
  assert.deepEqual(APPS.lteApps().map((a) => a.metadata.name), ['lte-workspace', 'lte-dev-server', 'lte-storybook', 'lte-rancher', 'lte-firefox', 'lte-e2e', 'lte-extension-live']);
  // Not a kind the Tools page and the workspace's tools list draw (TOOL_KINDS, TOOL_ORDER, TOOLS_SHOWN).
  assert.doesNotMatch(read('config/constants.ts').match(/export const TOOL_KINDS = \[[^\]]*\]/)[0], /extension-live/);
  assert.doesNotMatch(read('tools.ts').match(/export const TOOL_ORDER[^\n]*/)[0], /extension-live/);
  // The import sits above './api', where the Phase 0b test's run of this file's body begins.
  const lte = read('lte.ts');

  assert.ok(lte.indexOf("from './live-tool.mjs';") < lte.indexOf("from './api';"));
});

// ── Every existing App, unchanged ──────────────────────────────────────────────────────────────

test('every existing App is unchanged: its fingerprint from the source is the one its App on the cluster carries', () => {
  // `dev.rancher.io/definition-by` (version|fingerprint) on each App, read on 2026-11-15 with GETs on
  // apis/appsplus.io/v1alpha1/apps/<name>. ensureDefaultApp rewrites an App only when this fingerprint moves,
  // and a rewritten App renders every one of its Installations again (step 11): for lte-workspace, every
  // workspace pod restarted.
  const live = {
    // Multi-user Phase 6 (S20 group-writable tree/fsGroup 1000 + S31 drop ClusterRole/edit & automountServiceAccountToken: false
    // + projected external-services-api token volume): lte-workspace App moved on purpose from d832f5b4 to 9bef83d5 to c3154ee9.
    // And on purpose to 551e98b2 when the boot's last process became the reaper (workspace-reaper.mjs, 2026-12-21), so
    // that each workspace pod restarts once, when the roll gate lets it. Only the fingerprint is compared; the version
    // is the release expected to ship it. To aff5b584 when `replicas` left it (V101), which restarts nothing: a Bundle
    // that differs by that line alone is not written (render-bundles.mjs, renderLeft).
    'lte-workspace':  '0.3.1075|aff5b584',
    // Multi-user P1.9b and P1.10 (2026-12-09): the dev server, Storybook, Rancher and Firefox tools mount their
    // workspace's tree rather than the whole trees root, and their Services are ClusterIP; Firefox's port env values
    // reach the apiserver as strings. Each moved on purpose; a tool is rendered when it starts, so nothing running
    // restarts for it. lte-workspace stays: its uid 1000 template renders only once a release names an image.
    // And the dev server on 2026-12-23: Vite's config and the start script that picks webpack or Vite, in its ConfigMap
    // and its command (workspace-config.ts, WORKSPACE_DEV_SERVER). Moved on purpose; rendered when a tool starts, so a
    // running one keeps the server it has until its next `tools start dev-server`.
    'lte-dev-server': '0.3.1054|55f31c1',
    'lte-storybook':  '0.3.478|3b3fa468',
    // The Rancher tool's admin password, made for each tool since 2026-11-28 rather than one literal default
    // (tool-password.mjs): its App moved on purpose. No lte-rancher Installation existed on the cluster then,
    // so nothing renders again.
    'lte-rancher':    '0.3.867|8f8e1ee3',
    // The Firefox tool's two port env values reach the apiserver as strings since 2026-12-09 (DEV_EMPTY, lte.ts):
    // before, dev-api rendered them as numbers and every Firefox tool was refused with a 400. Its App moved on
    // purpose; no lte-firefox Installation was on the cluster then (none had ever started), so nothing renders again.
    // On this branch the tools also become ClusterIP and mount only their tree (P1.9b, P1.10), so both tool Apps move
    // again when it is released.
    'lte-firefox':    '0.3.453|9a3a8d3d',
  };

  for (const app of [APPS.lteWorkspaceApp(), APPS.devServerToolApp(), APPS.storybookToolApp(), APPS.rancherToolApp(), APPS.firefoxToolApp()]) {
    assert.equal(definitionVersion(app.spec), live[app.metadata.name].split('|')[1], app.metadata.name);
  }
  // And the workspace App's render fingerprint for an Installation on the cluster, as Phase 0b pinned it.
  assert.equal(renderFingerprint(APPS.lteWorkspaceApp(), {
    metadata: { name: 'lte-e2e-experiment', labels: {} },
    spec:     {
      app: 'lte-workspace', namespace: 'dev-lte-e2e-experiment', provisionCluster: { enabled: false }, targets: [{ clusterName: 'local' }], values: { hostCluster: 'local', rancherUrl: 'https://rancher.example.com' },
    },
  }), '1.dd17168b.d097087b');
  // The new App's own, so a later change to it is a change someone meant.
  assert.match(definitionVersion(APPS.extensionLiveToolApp().spec), /^[0-9a-f]{1,8}$/);
});

// ── The slot's ceiling ─────────────────────────────────────────────────────────────────────────

test('TOOL_LIMITS: one live slot of its own beside the three dev servers; the second start names who holds it', () => {
  const NOW = Date.parse('2026-11-15T12:00:00Z');
  const holder = [{ workspace: 'lte-dx-first', expires: new Date(NOW + 42 * 60000).toISOString() }];

  // And two e2e runners since (2026-11-18), each Cypress and a browser.
  assert.deepEqual(TOOL_LIMITS, { 'dev-server': 3, 'extension-live': 1, e2e: 2 });
  assert.equal(toolLimit('extension-live'), 1);
  assert.equal(toolLimit('dev-server'), 3);
  assert.equal(toolSlotRefusal('extension-live', 'lte-dx-second', [], NOW), '');
  assert.equal(toolSlotRefusal('extension-live', 'lte-dx-first', holder, NOW), '', 'asking again renews it');
  const refusal = toolSlotRefusal('extension-live', 'lte-dx-second', holder, NOW);

  assert.match(refusal, /^The extension-live slot is in use: lte-dx-first \(lease ends in 42 min\)\. Only one runs at a time, cluster-wide/);
  // The dev servers' own sentence is as it was, and their three places do not count the live build.
  assert.match(toolSlotRefusal('dev-server', 'x', [{ workspace: 'a' }, { workspace: 'b' }, { workspace: 'c' }], NOW), /^All 3 dev servers are in use: /);
  assert.equal(toolSlotRefusal('dev-server', 'x', [{ workspace: 'a' }, { workspace: 'b' }], NOW), '');
});

// ── The start: the keeper's alone (always on, 2026-11-16) ──────────────────────────────────────
//
// It was the owner's, from a page through the aggregator, and refused from a workspace (liveSlotStartRefusal). Since the
// build became always on, no route starts or stops it (tests/live-always.test.mjs) and dev-api's keeper is the only
// caller of startTool for the slot.

/** startTool from server.mjs, with what it calls recorded. */
function starting({ caller = '', instance = {}, holders = [] } = {}) {
  const calls = [];
  const startTool = built({
    TOOL_KINDS:   ['dev-server', 'storybook', 'rancher', 'firefox', 'extension-live', 'browser', 'rancher-master'],
    TOOL_APPS:    { 'extension-live': 'lte-extension-live', 'dev-server': 'lte-dev-server' },
    INSTANCES:    '/apis/appsplus.io/v1alpha1/appinstances',
    APPS:         '/apis/appsplus.io/v1alpha1/apps',
    LIVE_SLOT_KIND,
    toolLimit,
    toolLimitsFrom,
    toolSlotCheck,
    devSettings:  () => ({}),
    failure:      (status, message) => Object.assign(new Error(message), { status }),
    k8s:          async(p) => {
      calls.push(`GET ${ p }`);

      return p.includes('/appinstances/') ? { metadata: { uid: 'u-1', name: 'lte-dx-p1' }, spec: { values: {} }, ...instance } : { metadata: { name: 'lte-extension-live' }, spec: {} };
    },
    callerOf:          async() => ({ workspace: caller }),
    browserTool:       async() => ({}),
    rancherMasterTool: async() => ({}),
    inToolTurn:        (kind, fn) => fn(),
    toolHolders:       async() => {
      calls.push('holders');

      return holders;
    },
    renderTool: async(ws, kind) => {
      calls.push(`render ${ ws } ${ kind }`);

      return { kind, workspace: ws, running: true };
    },
    toolsMoved: () => calls.push('moved'),
    // Phase 3: a start of the slot moves a live UIPlugin left from another binding (tests/livedev-phase3.test.mjs).
    toolNs:             (ws, kind) => `dev-${ ws }-${ kind }`,
    userToolIsKind:     () => false,
    liveSlotPluginKeep: async({ binding }) => calls.push(`plugin ${ binding.namespace }`),
    personOf:           async() => null,
  }, `${ slice('async function toolNamespaceHere(') }\n${ slice('async function startTool(') }`, 'startTool');

  return { startTool, calls };
}

test('the keeper\'s start of the slot goes to the ceiling and renders; every other kind starts as before; the routes refuse the slot', async() => {
  const priv = { spec: { values: { repo: 'octo-org/dev-extension' } } };
  const keeper = starting({ instance: priv });

  assert.deepEqual(await keeper.startTool('lte-live', 'extension-live', {}, null), { kind: 'extension-live', workspace: 'lte-live', running: true });
  assert.deepEqual(keeper.calls.slice(-4), ['holders', 'render lte-live extension-live', 'moved', 'plugin dev-lte-live-extension-live']);

  const taken = starting({ instance: priv, holders: [{ workspace: 'lte-dx-first', expires: new Date(Date.now() + 600_000).toISOString() }] });

  await assert.rejects(taken.startTool('lte-live', 'extension-live', {}, null), (e) => e.status === 409 && /slot is in use: lte-dx-first/.test(e.message));
  const devServer = starting({ caller: 'lte-dx-p1' });

  assert.equal((await devServer.startTool('lte-dx-p1', 'dev-server', {}, { socket: {} })).kind, 'dev-server');
  // The route still hands the request in, and refuses the slot before startTool is reached.
  assert.match(server, /\['POST', \/\^\\\/tools\\\/\(\[a-z0-9-\]\+\)\\\/\(\[a-z0-9-\]\+\)\$\/, async\(m, url, body, req\) => \{\n\s+if \(m\[2\] === LIVE_SLOT_KIND\) \{\n\s+throw failure\(409, LIVE_SLOT_ALWAYS_ON\);\n\s+\}\n[\s\S]{0,300}?\|\| startTool\(m\[1\], m\[2\], body, req\);/);
});

// ── /live, and its feed ────────────────────────────────────────────────────────────────────────

test('the live build\'s stream is read as server-sent events: data lines as JSON, comments and partial events left alone', () => {
  const { frames, rest } = eventStreamFrames('retry: 3000\n\ndata: {"state":"building","build":1}\n\n: ping\n\ndata: {"sta');

  assert.deepEqual(frames, [{ state: 'building', build: 1 }]);
  assert.equal(rest, 'data: {"sta');
  assert.deepEqual(eventStreamFrames('data: {"a":\r\ndata: 1}\r\n\r\ndata: not json\n\n').frames, [{ a: 1 }]);
});

test('liveSlotBinding: the one extension-live namespace, the starting one over one going', () => {
  const ns = (name, ws, extra = {}) => ({
    metadata: {
      name, creationTimestamp: '2026-11-15T10:00:00Z', labels: { 'dev.rancher.io/tool': 'extension-live', 'dev.rancher.io/tool-of': ws }, annotations: { 'dev.rancher.io/lease-expires': '2026-11-15T11:30:00Z' }, ...extra,
    },
  });
  const devServer = { metadata: { name: 'dev-x-dev-server', labels: { 'dev.rancher.io/tool': 'dev-server', 'dev.rancher.io/tool-of': 'x' } } };

  assert.equal(liveSlotBinding([devServer]), null);
  assert.equal(liveSlotBinding(null), null);
  assert.deepEqual(liveSlotBinding([devServer, ns('dev-a-extension-live', 'a')]), {
    workspace: 'a', namespace: 'dev-a-extension-live', since: '2026-11-15T10:00:00Z', expires: '2026-11-15T11:30:00Z', removing: false,
  });
  assert.equal(liveSlotBinding([ns('dev-a-extension-live', 'a', { deletionTimestamp: 'x' }), ns('dev-b-extension-live', 'b')]).workspace, 'b');
  assert.equal(liveSlotBinding([ns('dev-a-extension-live', 'a', { deletionTimestamp: 'x' })]).removing, true);
  assert.equal(liveSlotUrl('dev-a-extension-live'), 'http://dev-a-extension-live.dev-a-extension-live.svc:80');
});

test('GET /live\'s shape: off, starting, building, ok #1, stopping; what the tool says read field by field', () => {
  const binding = {
    workspace: 'lte-dx-p1', namespace: 'dev-lte-dx-p1-extension-live', since: '2026-11-15T10:00:00.000Z', expires: '2026-11-15T11:30:00.000Z', removing: false,
  };
  const tool = {
    running: true, ready: true, detail: '', namespace: binding.namespace, url: liveSlotUrl(binding.namespace), proxy: `/k8s/clusters/local/api/v1/namespaces/${ binding.namespace }/services/http:${ binding.namespace }:80/proxy/`,
  };

  assert.deepEqual(liveSlotRecord(), {
    kind: 'extension-live', state: 'off', limit: 1, bound: null, tool: null, build: null, following: null,
  });
  assert.equal(liveSlotRecord({ binding, tool: { ...tool, ready: false } }).state, 'starting');
  const building = liveSlotRecord({
    binding, tool, status: { state: 'building', build: 1, startedAt: '2026-11-15T10:01:00Z' }, following: { open: true, since: '2026-11-15T10:00:30.000Z', frames: 2, wake: () => {} },
  });

  assert.equal(building.state, 'building');
  assert.equal(building.build.build, 1);
  assert.deepEqual(building.following, {
    open: true, since: '2026-11-15T10:00:30.000Z', frames: 2, ended: '',
  });
  assert.equal(building.tool.entry, `${ tool.proxy }entry.js`);
  const ok = liveSlotRecord({
    binding,
    tool,
    status: {
      state: 'ok', build: 1, current: 1, serving: 1, ms: 154321, sha: 'a'.repeat(40), dirty: false, warnings: 3, errors: [], builds: [1], hold: null, at: '2026-11-15T10:03:34Z', startedAt: '2026-11-15T10:01:00Z', secret: 'x', html: '<b>',
    },
  });

  assert.equal(ok.state, 'ok');
  assert.deepEqual(ok.build, {
    state: 'ok', build: 1, current: 1, serving: 1, startedAt: '2026-11-15T10:01:00.000Z', at: '2026-11-15T10:03:34.000Z', ms: 154321, warnings: 3, errors: [], why: '', sha: 'a'.repeat(40), dirty: false, hold: null, builds: [1],
  });
  assert.equal(liveSlotRecord({ binding: { ...binding, removing: true }, tool }).state, 'stopping');
  // Untrusted: a state it does not know, an error list too long, a sha that is not one, a message too long.
  const odd = liveSlotBuild({
    state: '<script>', build: -4, errors: Array.from({ length: 9 }, () => ({ message: 'x'.repeat(5000), file: 1 })), sha: 'main; rm -rf', hold: { build: 2, until: 'soon' },
  });

  assert.equal(odd.state, 'starting');
  assert.equal(odd.build, 0);
  assert.equal(odd.errors.length, 5);
  assert.equal(odd.errors[0].message.length, 2000);
  assert.equal(odd.sha, '');
  assert.deepEqual(odd.hold, { build: 2, until: '' });
});

test('holds: whole minutes from 0 to 30; the follower\'s retry doubles to ten seconds, and is quick after a connection that lasted', () => {
  assert.equal(liveSlotHoldRefusal(0), '');
  assert.equal(liveSlotHoldRefusal(10), '');
  assert.equal(liveSlotHoldRefusal(LIVE_SLOT_HOLD_MAX_MINUTES), '');
  assert.match(liveSlotHoldRefusal(31), /0 to 30 whole minutes/);
  assert.match(liveSlotHoldRefusal(2.5), /whole minutes/);
  assert.equal(liveSlotRetry(0, 100), 1000);
  assert.equal(liveSlotRetry(4000, 100), 8000);
  assert.equal(liveSlotRetry(8000, 100), 10_000);
  assert.equal(liveSlotRetry(10_000, 61_000), 1000);
});

test('server.mjs: /live is a watched topic, its hold a write made by the holder; the follower starts at listen and hears the tool namespaces move', () => {
  assert.match(server, /\[\/\^\\\/live\$\/, 30_000\],/);
  // An administrator's since multi-user R2 (P2.15): the page's probe reads it before Finish, when person routes answer 409.
  assert.match(server, /\['GET', \/\^\\\/live\$\/, async\(\) => liveSlotAnswer\(\), 'a'\],/);
  assert.match(server, /\['POST', \/\^\\\/live\\\/hold\\\/\(\\d\{1,3\}\)\$\/, async\(m, url, body, req\) => liveSlotHold\(Number\(m\[1\]\), req\), 'a'\],/);
  assert.equal(writeForwardWanted('POST', '/live/hold/10'), true);
  assert.equal(writeForwardWanted('GET', '/live'), false);
  assert.match(slice('function toolsMoved('), /\n {2}liveSlotMoved\(\);\n/);
  assert.match(server, /setTimeout\(\(\) => followLiveSlot\(\)\.catch\(/);
  // The kind in the three tables, and the build's container named when its pod's log is read.
  assert.match(server, /firefox: 'lte-firefox', e2e: 'lte-e2e', \[LIVE_SLOT_KIND\]: 'lte-extension-live',/);
  assert.match(server, /firefox: 3000, \[LIVE_SLOT_KIND\]: 80,/);
  assert.match(server, /firefox: 'http', \[LIVE_SLOT_KIND\]: 'http',/);
  assert.match(slice('async function toolLogs('), /kind === LIVE_SLOT_KIND \? '&container=build' : ''/);
});

test('a workspace\'s /tools lists the live slot only while it holds it, so `tools` elsewhere offers nothing an agent cannot start', async() => {
  const toolsOf = built({
    TOOL_KINDS: ['dev-server', 'storybook', 'extension-live', 'browser'],
    LIVE_SLOT_KIND,
    toolState:  async(workspace, kind) => ({ kind, workspace, running: kind === 'browser' || (workspace === 'lte-dx-p1' && kind === 'extension-live') }),
  }, slice('async function toolsOf('), 'toolsOf');

  assert.deepEqual((await toolsOf('lte-pr-1')).map((t) => t.kind), ['dev-server', 'storybook', 'browser']);
  assert.deepEqual((await toolsOf('lte-dx-p1')).map((t) => t.kind), ['dev-server', 'storybook', 'extension-live', 'browser']);
});

test('the aggregator already forwards the owner\'s Start, Stop and renew, and needs nothing for Phase 1', () => {
  for (const [method, p] of [['POST', '/tools/lte-dx-p1/extension-live'], ['DELETE', '/tools/lte-dx-p1/extension-live'], ['POST', '/tools/lte-dx-p1/extension-live/renew']]) {
    assert.equal(uiAggDevApiAllowed(method, p), true, `${ method } ${ p }`);
  }
  assert.equal(uiAggDevApiAllowed('POST', '/live/hold/10'), false, 'a hold is an agent\'s, from its pod');
});

// ── The serve script ───────────────────────────────────────────────────────────────────────────

/** The serve script, run as the pod runs it, over `dir`; `{ url, stop }`. */
async function serving(dir) {
  const code = scratch('serve-code');

  fs.writeFileSync(path.join(code, 'serve.js'), LIVE_SERVE);
  const child = spawn(process.execPath, [path.join(code, 'serve.js')], {
    env: {
      ...process.env, LIVE_DIR: dir, LIVE_PORT: '0', LIVE_POLL_MS: '50', LIVE_PING_MS: '400',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';

  child.stdout.on('data', (c) => {
    out += c;
  });
  child.stderr.on('data', (c) => {
    out += c;
  });
  const port = await until('the server to listen', () => /on :(\d+)/.exec(out)?.[1]);

  return {
    url:  `http://127.0.0.1:${ port }`,
    port: Number(port),
    out:  () => out,
    stop: () => {
      child.kill('SIGKILL');
      fs.rmSync(code, { recursive: true, force: true });
    },
  };
}

/** One request with nothing decoded for us: `{ status, headers, body }`. */
function raw(url, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];

      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });

    req.on('error', reject);
    req.end();
  });
}

/** A build as LiveDonePlugin leaves it: builds/<n>/{entry.js,build.json}, its files, and current.json. */
function laidBuild(dir, n, { entry, files = {}, sha = 'b'.repeat(40), current = true } = {}) {
  fs.mkdirSync(path.join(dir, 'builds', String(n)), { recursive: true });
  fs.writeFileSync(path.join(dir, 'builds', String(n), 'entry.js'), entry ?? `window.__p1ran = (window.__p1ran || 0) + 1;\n(function (root, factory) { root[${ JSON.stringify(LIVE_LIBRARY) }] = factory(); })(self, function () { return { default: function () { return ${ n }; } }; });\n// a line comment at the very end`);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'files', name)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'files', name), text);
  }
  fs.writeFileSync(path.join(dir, 'builds', String(n), 'build.json'), JSON.stringify({ build: n, files: Object.keys(files), sha }));
  if (current) {
    fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify({ build: n, sha }));
  }
}

test('the serve script answers a path that is no URL, and goes on serving', async() => {
  const s = await serving(scratch('serve-bad-path'));

  try {
    const bad = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: s.port, path: '//' }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });

    assert.equal(bad, 500);
    assert.equal((await raw(`${ s.url }/healthz`)).status, 200);
  } finally {
    s.stop();
  }
});

test('the serve script: the wrapped entry, no-cache with an ETag, a 304 on that ETag, gzip, immutable chunks, the log', async() => {
  const dir = scratch('serve');
  const s = await serving(dir);

  try {
    assert.equal((await raw(`${ s.url }/healthz`)).status, 200);
    const none = await raw(`${ s.url }/entry.js`);

    assert.equal(none.status, 503, 'no build yet');
    assert.equal(JSON.parse(none.body).status.state, 'starting');

    laidBuild(dir, 1, { files: { 'chunks/12.aaaa1111.js': 'chunk one', 'img/logo.12345678.svg': '<svg/>' } });
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'ok', build: 1, ms: 1000 }));
    const first = await raw(`${ s.url }/entry.js`);
    const text = first.body.toString('utf8');

    assert.equal(first.status, 200);
    assert.ok(text.startsWith(`window.__devLiveConfig = {"build":1,"sha":"${ 'b'.repeat(40) }","backends":{}};\n(function () {`), text.slice(0, 120));
    assert.ok(text.includes(LIVE_LIBRARY));
    assert.ok(text.endsWith('// a line comment at the very end\n})();\n'), 'the close is on a line of its own');
    assert.equal(first.headers['content-type'], 'application/javascript; charset=utf-8');
    assert.equal(first.headers['cache-control'], 'no-cache');
    assert.match(first.headers.etag, /^"[0-9a-f]{32}"$/);
    const etag = first.headers.etag;

    // The same build again: a 304, and nothing sent, whether the ETag comes back as it went or weakened.
    for (const sent of [etag, `W/${ etag }`, `"other", ${ etag }`]) {
      const again = await raw(`${ s.url }/entry.js`, { headers: { 'if-none-match': sent } });

      assert.equal(again.status, 304, sent);
      assert.equal(again.body.length, 0);
      assert.equal(again.headers.etag, etag);
      assert.equal(again.headers['cache-control'], 'no-cache');
    }
    const gz = await raw(`${ s.url }/entry.js`, { headers: { 'accept-encoding': 'gzip, br' } });

    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.equal(gz.headers.etag, etag);
    assert.equal(gz.headers.vary, 'Accept-Encoding');
    assert.equal(zlib.gunzipSync(gz.body).toString('utf8'), text);
    // The files: immutable, typed, and nothing outside files/ or half-written.
    const chunk = await raw(`${ s.url }/chunks/12.aaaa1111.js`);

    assert.equal(chunk.status, 200);
    assert.equal(chunk.body.toString(), 'chunk one');
    assert.equal(chunk.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(chunk.headers['content-type'], 'application/javascript; charset=utf-8');
    assert.equal((await raw(`${ s.url }/img/logo.12345678.svg`)).headers['content-type'], 'image/svg+xml');
    assert.equal((await raw(`${ s.url }/chunks/13.bbbb2222.js`)).status, 404);
    fs.writeFileSync(path.join(dir, 'files', 'chunks', '14.cccc3333.js.tmp'), 'half');
    assert.equal((await raw(`${ s.url }/chunks/14.cccc3333.js.tmp`)).status, 404);
    assert.equal((await raw(`${ s.url }/%2e%2e/status.json`)).status, 404);
    assert.equal((await raw(`${ s.url }/entry.js?x=1`)).status, 200, 'a query is ignored, never read');

    // A failed build leaves the served one where it was: the old ETag is still a 304.
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'failed', build: 2, errors: [{ message: 'SyntaxError: Unexpected token', file: 'pkg/dev-extension/index.ts' }] }));
    assert.equal((await raw(`${ s.url }/entry.js`, { headers: { 'if-none-match': etag } })).status, 304);
    const failed = JSON.parse((await raw(`${ s.url }/status`)).body);

    assert.equal(failed.state, 'failed');
    assert.equal(failed.current, 1);
    assert.equal(failed.serving, 1);
    assert.match(failed.errors[0].message, /SyntaxError/);

    // The next good one is a new ETag, a new config line, and #1's files still answer.
    laidBuild(dir, 3, { files: { 'chunks/12.dddd4444.js': 'chunk three' } });
    const third = await raw(`${ s.url }/entry.js`, { headers: { 'if-none-match': etag } });

    assert.equal(third.status, 200);
    assert.notEqual(third.headers.etag, etag);
    assert.ok(third.body.toString().startsWith('window.__devLiveConfig = {"build":3,'));
    assert.equal((await raw(`${ s.url }/chunks/12.aaaa1111.js`)).status, 200);

    fs.writeFileSync(path.join(dir, 'build.log'), 'one\ntwo\nthree\nfour\n');
    const log = await raw(`${ s.url }/log/2`);

    assert.equal(log.body.toString(), 'three\nfour\n');
    assert.equal((await raw(`${ s.url }/nothing/here`)).status, 404);
  } finally {
    s.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the served wrapper: a tab whose channel is not live runs none of the build; a live one runs it', async() => {
  const dir = scratch('wrap');
  const s = await serving(dir);

  try {
    laidBuild(dir, 4);
    const body = (await raw(`${ s.url }/entry.js`)).body.toString('utf8');
    const tab = (search, stored) => {
      const window = {};

      window.self = window;
      const context = vm.createContext({
        window, self: window, location: { search }, sessionStorage: { getItem: (k) => (k === 'dev.channel' ? stored : null) },
      });

      vm.runInContext(body, context);

      return window;
    };

    const stable = tab('', null);

    assert.equal(stable.__p1ran, undefined, 'none of the build ran');
    assert.equal(stable[LIVE_LIBRARY].default(), undefined);
    assert.equal(stable.__devLiveConfig.build, 4);
    assert.equal(tab('?dev-channel=stable', 'live').__p1ran, undefined, 'the URL first');
    const live = tab('?x=1&dev-channel=live', null);

    assert.equal(live.__p1ran, 1);
    assert.equal(live[LIVE_LIBRARY].default(), 4);
    assert.equal(tab('', 'live').__p1ran, 1, 'then this tab\'s sessionStorage');
  } finally {
    s.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the hold: the build served now stays served while a newer one lands, until it is let go; 30 minutes at most', async() => {
  const dir = scratch('hold');
  const s = await serving(dir);

  try {
    assert.equal((await raw(`${ s.url }/hold/10`, { method: 'POST' })).status, 409, 'nothing to hold yet');
    laidBuild(dir, 1);
    const held = await raw(`${ s.url }/hold/10`, { method: 'POST' });
    const answer = JSON.parse(held.body);

    assert.equal(held.status, 200);
    assert.equal(answer.hold.build, 1);
    assert.ok(Date.parse(answer.hold.until) - Date.now() > 9 * 60_000);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'hold.json'), 'utf8')).build, 1, 'kept on the disk, where the sweep reads it');
    laidBuild(dir, 2);
    let st = JSON.parse((await raw(`${ s.url }/status`)).body);

    assert.equal(st.current, 2);
    assert.equal(st.serving, 1);
    assert.ok((await raw(`${ s.url }/entry.js`)).body.toString().startsWith('window.__devLiveConfig = {"build":1,'));
    // A hold made again keeps the build it held.
    assert.equal(JSON.parse((await raw(`${ s.url }/hold/5`, { method: 'POST' })).body).hold.build, 1);
    assert.equal((await raw(`${ s.url }/hold/31`, { method: 'POST' })).status, 400);
    st = JSON.parse((await raw(`${ s.url }/hold/0`, { method: 'POST' })).body);
    assert.equal(st.hold, null);
    assert.equal(st.serving, 2);
    assert.ok((await raw(`${ s.url }/entry.js`)).body.toString().startsWith('window.__devLiveConfig = {"build":2,'));
  } finally {
    s.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the feed: dev-api\'s follower reads each status the tool pushes on /events, in order, and GET /live reads building then ok #1', async() => {
  const dir = scratch('feed');
  const s = await serving(dir);
  const frames = [];
  const stop = new AbortController();
  const binding = {
    workspace: 'lte-dx-p1', namespace: 'dev-lte-dx-p1-extension-live', since: '', expires: '', removing: false,
  };

  try {
    const followed = liveSlotFollow({
      url: `${ s.url }/events`, get: fetch, signal: stop.signal, onFrame: (f) => frames.push(f),
    });

    await until('the first frame', () => frames.length >= 1);
    assert.equal(frames[0].state, 'starting');
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'building', build: 1, startedAt: new Date().toISOString() }));
    await until('building', () => frames.some((f) => f.state === 'building'));
    assert.equal(liveSlotRecord({ binding, tool: { running: true, ready: true }, status: frames.at(-1) }).state, 'building');
    laidBuild(dir, 1);
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'ok', build: 1, ms: 9000 }));
    await until('ok', () => frames.some((f) => f.state === 'ok' && f.serving === 1));
    const record = liveSlotRecord({ binding, tool: { running: true, ready: true }, status: frames.at(-1) });

    assert.equal(record.state, 'ok');
    assert.equal(record.build.serving, 1);
    assert.deepEqual(frames.map((f) => f.state).filter((x, i, a) => x !== a[i - 1]), ['starting', 'building', 'ok']);
    // The tool's pings keep a quiet connection open past the silence a dead one is taken for.
    const before = frames.length;

    await wait(1000);
    assert.equal(frames.length, before, 'pings are not frames');
    stop.abort();
    assert.equal(await followed, 'it was stopped');
  } finally {
    s.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // A server that never speaks is let go after the silence.
  const mute = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/event-stream' }));

  await new Promise((resolve) => mute.listen(0, '127.0.0.1', resolve));
  try {
    assert.equal(await liveSlotFollow({
      url: `http://127.0.0.1:${ mute.address().port }/events`, get: fetch, onFrame: () => {}, silentMs: 300,
    }), 'nothing arrived for 0s');
    assert.match(await liveSlotFollow({ url: 'http://127.0.0.1:1/events', get: fetch, onFrame: () => {} }), /^it failed \(/);
  } finally {
    mute.closeAllConnections();
    mute.close();
  }
});

test('server.mjs\'s follower: idle with nothing bound, follows the bound tool, publishes each status, and lets go when the tool goes', async() => {
  const dir = scratch('follower');
  const s = await serving(dir);
  const published = [];
  let namespaces = [];
  const unref = (fn, ms) => {
    const t = setTimeout(fn, ms);

    t.unref();

    return t;
  };
  const code = [
    slice('const liveSlotHeld = ', '\n};\n'), slice('function liveSlotNow('), slice('function liveSlotServer('), slice('function liveSlotWait('), slice('function liveSlotMoved('),
    slice('function liveSlotFrame('), slice('async function followLiveSlot('),
  ].join('\n');
  const f = built({
    kubeList:          (kind) => (kind === 'toolNamespaces' ? { items: namespaces } : null),
    liveSlotBinding,
    liveSlotFollow,
    liveSlotRetry,
    liveSlotUrl:       () => s.url,
    TOOL_PORTS:        { 'extension-live': 80 },
    LIVE_SLOT_KIND,
    LIVE_SLOT_IDLE_MS: 30_000,
    hubPublish:        (test) => published.push(test('/live') ? '/live' : 'other'),
    // The always-on keeper looks again after a move (tests/live-always.test.mjs); not this test's business.
    liveAlwaysSoon:    () => {},
    fetch,
    setTimeout:        unref,
  }, code, '{ followLiveSlot, liveSlotMoved, liveSlotHeld }');

  try {
    f.followLiveSlot();
    await wait(100);
    assert.equal(f.liveSlotHeld.open, false, 'nothing bound, nothing followed');
    namespaces = [{ metadata: { name: 'dev-lte-dx-p1-extension-live', labels: { 'dev.rancher.io/tool': 'extension-live', 'dev.rancher.io/tool-of': 'lte-dx-p1' } } }];
    f.liveSlotMoved();
    await until('the follower to open', () => f.liveSlotHeld.open && f.liveSlotHeld.status);
    assert.equal(f.liveSlotHeld.namespace, 'dev-lte-dx-p1-extension-live');
    laidBuild(dir, 1);
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'ok', build: 1 }));
    await until('ok #1 held', () => f.liveSlotHeld.status?.state === 'ok' && f.liveSlotHeld.status.serving === 1);
    assert.ok(published.filter((p) => p === '/live').length >= 2);
    // The tool goes: the connection is closed and what it said forgotten.
    namespaces = [];
    f.liveSlotMoved();
    await until('the follower to let go', () => !f.liveSlotHeld.open && !f.liveSlotHeld.namespace);
    assert.equal(f.liveSlotHeld.status, null);
  } finally {
    namespaces = [];
    f.liveSlotMoved();
    s.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GET /live asks the tool\'s /status once when this process has heard nothing yet', async() => {
  const asked = [];
  const answer = built({
    liveSlotBound: async() => ({
      workspace: 'w', namespace: 'dev-w-extension-live', since: '', expires: '', removing: false,
    }),
    podTool:      async() => ({ running: true, ready: true, proxy: '/p/' }),
    liveSlotHeld: { namespace: '', status: null },
    liveSlotServer: () => 'http://tool',
    LIVE_SLOT_KIND,
    liveSlotRecord,
    // Phase 3's field, read for real in tests/livedev-phase3.test.mjs.
    liveSlotPluginRead: async() => null,
    livePluginState:    () => 'absent',
    // Phase 5b's release field, read for real in tests/livedev-phase5b.test.mjs.
    releaseRunnerAnswer: async() => ({ state: 'idle' }),
    fetch:        async(url) => {
      asked.push(url);

      return { ok: true, json: async() => ({ state: 'ok', build: 7, serving: 7 }) };
    },
  }, slice('async function liveSlotAnswer('), 'liveSlotAnswer');
  const record = await answer();

  assert.deepEqual(asked, ['http://tool/status']);
  assert.equal(record.state, 'ok');
  assert.equal(record.build.serving, 7);
  assert.equal(record.following, null);
});

// ── LiveDonePlugin ─────────────────────────────────────────────────────────────────────────────

/** A hook that keeps its taps and calls them, as tapable's do. */
function hook() {
  const taps = [];

  return {
    tap: (name, fn) => taps.push(fn),
    call: (...args) => taps.forEach((fn) => fn(...args)),
  };
}

/** LiveDonePlugin as the ConfigMap carries it, applied to a compiler that compiles what it is handed. */
function plugged(dir, root = '') {
  const code = scratch('plugin-code');

  fs.writeFileSync(path.join(code, 'live-done-plugin.js'), LIVE_DONE_PLUGIN);
  const LiveDonePlugin = createRequire(path.join(code, 'x.js'))('./live-done-plugin.js');
  const compiler = {
    options: { output: { chunkFilename: 'dev-extension-live-1.0.0.umd.[name].js' } },
    webpack: { Compilation: { PROCESS_ASSETS_STAGE_REPORT: 5000 } },
    hooks:   {
      watchRun: hook(), run: hook(), thisCompilation: hook(), done: hook(), failed: hook(),
    },
  };
  const plugin = new LiveDonePlugin({ dir, root });

  plugin.apply(compiler);

  /** One compile: its files (name -> text) and its errors. */
  const compile = (files, errors = []) => {
    compiler.hooks.watchRun.call(compiler);
    const stages = [];
    const compilation = {
      hooks:     { processAssets: { tap: (opts, fn) => stages.push({ stage: opts.stage, fn }) } },
      getAssets: () => Object.entries(files).map(([name, text]) => ({ name, source: { buffer: () => Buffer.from(text) } })),
      errors,
      warnings:  [{ message: 'a warning' }],
    };

    compiler.hooks.thisCompilation.call(compilation);
    assert.equal(stages[0].stage, 5001, 'after every stage that renames or rewrites a file');
    stages.forEach((st) => st.fn());
    compiler.hooks.done.call({ compilation, hasErrors: () => errors.length > 0 });
  };

  return {
    compiler, compile, plugin, LiveDonePlugin, cleanup: () => fs.rmSync(code, { recursive: true, force: true }),
  };
}

const ENTRY_NAME = `${ LIVE_LIBRARY }.umd.js`;
const goodEntry = (n) => `(function (root, factory) { root["${ LIVE_LIBRARY }"] = factory(); })(self, function () { return { default: function () { return ${ n }; } }; });\n`;
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('LiveDonePlugin: a good build becomes current only once written and checked; a failed one leaves current where it was', () => {
  const dir = scratch('done');
  const p = plugged(dir);

  try {
    assert.equal(p.compiler.options.output.chunkFilename, 'chunks/[name].[contenthash:8].js', 'chunks named by their content');
    p.compile({ [ENTRY_NAME]: goodEntry(1), 'chunks/12.aaaa1111.js': 'one', 'demo.html': '<html>', 'x.js.map': '{}' });
    assert.deepEqual(readJson(path.join(dir, 'current.json')).build, 1);
    let status = readJson(path.join(dir, 'status.json'));

    assert.equal(status.state, 'ok');
    assert.equal(status.build, 1);
    assert.equal(status.warnings, 1);
    assert.ok(Number.isFinite(status.ms));
    assert.ok(Date.parse(status.startedAt) <= Date.parse(status.at));
    assert.equal(fs.readFileSync(path.join(dir, 'builds', '1', 'entry.js'), 'utf8'), goodEntry(1));
    assert.deepEqual(readJson(path.join(dir, 'builds', '1', 'build.json')).files, ['chunks/12.aaaa1111.js']);
    assert.equal(fs.readFileSync(path.join(dir, 'files', 'chunks', '12.aaaa1111.js'), 'utf8'), 'one');
    assert.ok(!fs.existsSync(path.join(dir, 'files', 'demo.html')), 'the demo page and maps are never served');

    // webpack's errors: the first of them, current untouched, no directory for the attempt.
    p.compile({ [ENTRY_NAME]: goodEntry(2) }, [{ message: '\u001b[31mModule parse failed: Unexpected token (3:4)\u001b[39m', module: { resource: '/w/dashboard/pkg/dev-extension/index.ts' } }]);
    status = readJson(path.join(dir, 'status.json'));
    assert.equal(status.state, 'failed');
    assert.equal(status.build, 2);
    assert.deepEqual(status.errors, [{ message: 'Module parse failed: Unexpected token (3:4)', file: '/w/dashboard/pkg/dev-extension/index.ts' }]);
    assert.equal(readJson(path.join(dir, 'current.json')).build, 1);
    assert.ok(!fs.existsSync(path.join(dir, 'builds', '2')));

    // Clean to webpack, and still not servable: it does not parse, or it does not define the global.
    p.compile({ [ENTRY_NAME]: 'root["dev-extension-live-1.0.0"] = function ( {' });
    status = readJson(path.join(dir, 'status.json'));
    assert.equal(status.state, 'failed');
    assert.match(status.errors[0].message, /^build #3 was not kept: it does not parse: SyntaxError/);
    p.compile({ [ENTRY_NAME]: 'window.somethingElse = 1;\n' });
    assert.match(readJson(path.join(dir, 'status.json')).errors[0].message, /^build #4 was not kept: it does not define window\["dev-extension-live-1\.0\.0"\]/);
    p.compile({ 'chunks/1.x.js': 'no entry' });
    assert.match(readJson(path.join(dir, 'status.json')).errors[0].message, /the build has no dev-extension-live-1\.0\.0\.umd\.js/);
    assert.equal(readJson(path.join(dir, 'current.json')).build, 1);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'builds')), ['1']);

    // The next good build: numbered past every attempt, and #1's chunk still there for a tab on #1.
    p.compile({ [ENTRY_NAME]: goodEntry(6), 'chunks/12.bbbb2222.js': 'six' });
    assert.equal(readJson(path.join(dir, 'current.json')).build, 6);
    assert.equal(fs.readFileSync(path.join(dir, 'files', 'chunks', '12.aaaa1111.js'), 'utf8'), 'one');
    assert.equal(fs.readFileSync(path.join(dir, 'files', 'chunks', '12.bbbb2222.js'), 'utf8'), 'six');
    assert.ok(!fs.readdirSync(dir).some((n) => n.endsWith('.tmp')), 'nothing half-written left');
  } finally {
    p.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LiveDonePlugin\'s sweep: ten builds back, the current one and a held one stay, with the files they name; the rest go', () => {
  const dir = scratch('sweep');
  const p = plugged(dir);

  try {
    p.compile({ [ENTRY_NAME]: goodEntry(1), 'chunks/a.00000001.js': 'held' });
    fs.writeFileSync(path.join(dir, 'hold.json'), JSON.stringify({ build: 1, until: new Date(Date.now() + 600_000).toISOString() }));
    for (let n = 2; n <= 15; n++) {
      p.compile({ [ENTRY_NAME]: goodEntry(n), [`chunks/b.${ String(n).padStart(8, '0') }.js`]: `chunk ${ n }`, 'chunks/shared.11111111.js': 'shared' });
    }
    assert.deepEqual(fs.readdirSync(path.join(dir, 'builds')).map(Number).sort((a, b) => a - b), [1, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    const files = fs.readdirSync(path.join(dir, 'files', 'chunks')).sort();

    assert.ok(files.includes('a.00000001.js'), 'the held build\'s chunk');
    assert.ok(files.includes('shared.11111111.js'));
    assert.ok(files.includes('b.00000006.js') && files.includes('b.00000015.js'));
    assert.ok(!files.includes('b.00000005.js') && !files.includes('b.00000002.js'), 'a swept build\'s chunks go with it');
  } finally {
    p.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LiveDonePlugin: the commit and whether the tree has changes, read without git\'s index lock', () => {
  const dir = scratch('git-live');
  const root = scratch('git-root');
  const git = (...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, encoding: 'utf8' });

  try {
    git('init', '-q');
    fs.writeFileSync(path.join(root, 'a.txt'), 'a');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'one');
    const sha = git('rev-parse', 'HEAD').stdout.trim();
    const p = plugged(dir, root);

    p.compile({ [ENTRY_NAME]: goodEntry(1) });
    assert.deepEqual([readJson(path.join(dir, 'current.json')).sha, readJson(path.join(dir, 'current.json')).dirty], [sha, false]);
    fs.writeFileSync(path.join(root, 'a.txt'), 'b');
    p.compile({ [ENTRY_NAME]: goodEntry(2) });
    assert.equal(readJson(path.join(dir, 'builds', '2', 'build.json')).dirty, true);
    assert.ok(!fs.existsSync(path.join(root, '.git', 'index.lock')));
    assert.ok(!fs.existsSync(path.join(root, 'pkg')), 'no .shell made in a tree that is not a dev-extension checkout');
    p.cleanup();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('LiveDonePlugin as a command: build.sh\'s states, and a build that stopped without finishing said as failed with its log', () => {
  const dir = scratch('cli');
  const code = scratch('cli-code');
  const run = (...args) => spawnSync(process.execPath, [path.join(code, 'live-done-plugin.js'), ...args], { env: { ...process.env, LIVE_DIR: dir }, encoding: 'utf8' });

  try {
    fs.writeFileSync(path.join(code, 'live-done-plugin.js'), LIVE_DONE_PLUGIN);
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'ok', build: 3, sha: 'c'.repeat(40) }));
    assert.equal(run('status', 'waiting', 'the', 'node', 'is', 'busy').status, 0);
    let st = readJson(path.join(dir, 'status.json'));

    assert.deepEqual([st.state, st.why, st.build], ['waiting', 'the node is busy', 3], 'the numbers carry through a wait');
    run('status', 'starting', 'webpack is starting');
    fs.writeFileSync(path.join(dir, 'build.log'), 'Error: Cannot find module \'./.shell/pkg/vue.config\'\n    at x\n');
    run('stopped', '1');
    st = readJson(path.join(dir, 'status.json'));
    assert.equal(st.state, 'failed');
    assert.match(st.errors[0].message, /^the build stopped \(exit 1\)\nError: Cannot find module/);
    run('status', 'building');
    run('stopped', '137');
    assert.match(readJson(path.join(dir, 'status.json')).why, /exit 137\): most likely it ran out of memory/);
    // A run whose first build failed has said so already; the stop adds nothing.
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'failed', build: 4, errors: [{ message: 'the real one' }] }));
    run('stopped', '1');
    assert.equal(readJson(path.join(dir, 'status.json')).errors[0].message, 'the real one');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(code, { recursive: true, force: true });
  }
});

// ── The build script, run ─────────────────────────────────────────────────────────────────────

test('the build script, run with a fake vue-cli-service: the link and its exclude, the arguments, niced and idle, again after a change, stopped by TERM', async(t) => {
  if (!['setsid', 'ionice', 'nice', 'tee', 'find'].every((cmd) => spawnSync('sh', ['-c', `command -v ${ cmd }`]).status === 0)) {
    t.skip('this machine lacks the tools node:24 has');

    return;
  }
  const top = scratch('build-sh');
  const ws = path.join(top, 'workspaces', 'lte-dx-p1');
  const root = path.join(ws, 'dashboard');
  const cfg = path.join(top, 'live-config');
  const live = path.join(ws, '.live');
  const calls = path.join(top, 'calls');

  fs.mkdirSync(path.join(root, 'node_modules', '.bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', '@rancher', 'shell'), { recursive: true });
  fs.mkdirSync(path.join(root, 'pkg', 'dev-extension'), { recursive: true });
  fs.mkdirSync(path.join(root, '.git', 'info'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.home'), { recursive: true });
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(root, '.install-done'), '');
  fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'package.json'), '{}');
  // Figures that stand still: nothing in use.
  fs.writeFileSync(path.join(top, 'stat'), 'cpu  0 0 0 0 0 0 0 0 0 0\n');
  // Records how it was run, then ends as vue-cli does when a run's first build fails.
  fs.writeFileSync(path.join(root, 'node_modules', '.bin', 'vue-cli-service'), [
    '#!/bin/sh',
    `echo "$(pwd)|$*|$VUE_CLI_SERVICE_CONFIG_PATH|$(nice)|$(ionice -p $$ | cut -d: -f1)" >> "${ calls }"`,
    'echo "Build failed with errors."',
    'exit 3',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(cfg, 'live-done-plugin.js'), LIVE_DONE_PLUGIN);
  const script = LIVE_BUILD_SCRIPT.replaceAll('/workspaces/', `${ top }/workspaces/`).replaceAll('/live-config/', `${ cfg }/`).replaceAll('/proc/stat', `${ top }/stat`);

  fs.writeFileSync(path.join(cfg, 'build.sh'), script);
  const child = spawn('sh', [path.join(cfg, 'build.sh')], { env: { ...process.env, LIVE_WORKSPACE: 'lte-dx-p1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';

  child.stdout.on('data', (c) => {
    out += c;
  });
  try {
    await until('the first run', () => fs.existsSync(calls) && fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).length === 1, 10_000);
    const [cwd, args, configPath, niceness, ioClass] = fs.readFileSync(calls, 'utf8').trim().split('|');

    assert.equal(cwd, path.join(root, 'pkg', 'dev-extension'));
    assert.equal(args, `build --mode production --target lib index.ts --name dev-extension-live-1.0.0 --formats umd --dest ${ live }/staging --no-clean --watch --silent`);
    assert.equal(configPath, path.join(cfg, 'vue.config.js'));
    // Fifteen above whatever this test runs at, which the kernel holds at 19: live dev's release Job (Phase 5b)
    // runs the whole suite at nice 19, where the build script's own `nice -n 15` can go no further.
    assert.equal(Number(niceness), Math.min(os.getPriority() + 15, 19));
    assert.equal(ioClass, 'idle');
    assert.equal(fs.readlinkSync(path.join(root, 'pkg', 'dev-extension', '.shell')), path.join(root, 'node_modules', '@rancher', 'shell'));
    assert.equal(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), '/pkg/dev-extension/.shell\n');
    const failed = await until('the stop reported', () => {
      const st = fs.existsSync(path.join(live, 'status.json')) && readJson(path.join(live, 'status.json'));

      return st?.state === 'failed' && st;
    });

    assert.match(failed.errors[0].message, /^the build stopped \(exit 3\)\nBuild failed with errors\./);
    assert.match(fs.readFileSync(path.join(live, 'build.log'), 'utf8'), /Build failed with errors\./);
    // Nothing changed: it waits. A save: it builds again.
    await wait(3500);
    assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 1, 'no second cold build of the same tree');
    await wait(1100);
    fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'index.ts'), 'export default 1;\n');
    await until('the second run', () => fs.readFileSync(calls, 'utf8').trim().split('\n').length === 2, 10_000);
    assert.equal(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), '/pkg/dev-extension/.shell\n', 'the exclude written once');
    // The stop.
    const ended = new Promise((resolve) => child.on('exit', (code) => resolve(code)));

    child.kill('SIGTERM');
    assert.equal(await Promise.race([ended, wait(5000).then(() => 'still running')]), 0);
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(top, { recursive: true, force: true });
  }
  assert.match(out, /\[extension-live\] the build stopped \(exit 3\); it starts again after the next change/);
});

test('the build script waits for the workspace\'s install, and for a busy node, and says so in the status', async(t) => {
  if (spawnSync('sh', ['-c', 'command -v setsid']).status !== 0) {
    t.skip('no setsid');

    return;
  }
  const top = scratch('build-wait');
  const ws = path.join(top, 'workspaces', 'lte-dx-p1');
  const root = path.join(ws, 'dashboard');
  const cfg = path.join(top, 'live-config');
  const live = path.join(ws, '.live');

  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(cfg, 'live-done-plugin.js'), LIVE_DONE_PLUGIN);
  // Nineteen ticks of twenty in use, for as long as the script looks. Renamed into place, so no read finds half of one.
  let ticks = 0;
  const work = () => {
    ticks += 100;
    fs.writeFileSync(path.join(top, 'stat.next'), `cpu  ${ 19 * ticks } 0 0 ${ ticks } 0 0 0 0 0 0\n`);
    fs.renameSync(path.join(top, 'stat.next'), path.join(top, 'stat'));
  };

  work();
  const working = setInterval(work, 100);
  const script = LIVE_BUILD_SCRIPT.replaceAll('/workspaces/', `${ top }/workspaces/`).replaceAll('/live-config/', `${ cfg }/`).replaceAll('/proc/stat', `${ top }/stat`);

  fs.writeFileSync(path.join(cfg, 'build.sh'), script);
  const child = spawn('sh', [path.join(cfg, 'build.sh')], { env: { ...process.env, LIVE_WORKSPACE: 'lte-dx-p1' }, stdio: 'ignore' });
  const state = () => fs.existsSync(path.join(live, 'status.json')) && readJson(path.join(live, 'status.json'));

  try {
    await until('the wait for the install', () => state()?.state === 'waiting');
    assert.equal(state().why, 'the workspace is installing its dependencies');
    fs.mkdirSync(path.join(root, 'node_modules', '.bin'), { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules', '@rancher', 'shell'), { recursive: true });
    fs.mkdirSync(path.join(root, 'pkg', 'dev-extension'), { recursive: true });
    fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'package.json'), '{}');
    fs.writeFileSync(path.join(root, 'node_modules', '.bin', 'vue-cli-service'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    assert.equal(state().why, 'the workspace is installing its dependencies', 'not before .install-done, which comes after the whole copy');
    fs.writeFileSync(path.join(root, '.install-done'), '');
    await until('the wait for the node', () => state()?.why === 'the node is busy (95% of its processors\' time is in use); the build waits up to 5 minutes for it', 25_000);
  } finally {
    clearInterval(working);
    child.kill('SIGKILL');
    fs.rmSync(top, { recursive: true, force: true });
  }
});

// ── The wrapper config, over the package's real one ────────────────────────────────────────────

test('the wrapper vue.config.js: the package\'s own config, with the live build\'s changes on top', (t) => {
  const shell = path.join(REPO, 'node_modules', '@rancher', 'shell');
  const chainPath = path.join(REPO, 'node_modules', 'webpack-chain');

  if (!fs.existsSync(path.join(shell, 'pkg', 'vue.config.js')) || !fs.existsSync(chainPath)) {
    t.skip('no node_modules here');

    return;
  }
  const top = scratch('wrap-config');
  const pkg = path.join(top, 'pkg', 'dev-extension');
  const cfg = path.join(top, 'live-config');
  const cwd = process.cwd();

  fs.mkdirSync(pkg, { recursive: true });
  fs.mkdirSync(cfg);
  fs.copyFileSync(path.join(PKG, 'vue.config.js'), path.join(pkg, 'vue.config.js'));
  fs.symlinkSync(fs.realpathSync(shell), path.join(pkg, '.shell'));
  for (const [name, text] of Object.entries(liveConfigFiles())) {
    fs.writeFileSync(path.join(cfg, name), text);
  }
  try {
    process.chdir(pkg);
    process.env.LIVE_DIR = path.join(top, '.live');
    const base = createRequire(path.join(cfg, 'x.js'))('./vue.config.js');
    const Chain = createRequire(path.join(REPO, 'package.json'))('webpack-chain');
    const chain = new Chain();

    chain.plugin('define').use(class Define {}, [{ 'process.env': { NODE_ENV: '"production"' } }]);
    chain.plugin('fork-ts-checker').use(class Checker {});
    assert.equal(base.parallel, false);
    assert.equal(base.productionSourceMap, false);
    assert.equal(base.css.extract, true, 'live builds extract CSS for zero-reload CSS HMR');
    base.chainWebpack(chain);
    assert.equal(chain.plugins.has('webpack-bundle-analyzer'), false, 'the package\'s analyzer, added and then taken out');
    assert.equal(chain.plugins.has('fork-ts-checker'), false);
    assert.deepEqual(chain.plugin('define').get('args')[0]['process.env'], { NODE_ENV: '"production"', DEV_CHANNEL: '"live"' });
    const config = {
      resolve: { alias: {} }, plugins: [], module: { rules: [] }, optimization: { minimize: true, splitChunks: false },
    };

    base.configureWebpack(config);
    assert.equal(config.resolve.alias['@shell'], path.join(pkg, '.shell'), 'the shell\'s own configureWebpack ran');
    assert.deepEqual(config.cache, { type: 'memory' });
    assert.equal(config.devtool, false);
    assert.equal(config.optimization.minimize, false);
    assert.deepEqual(config.optimization.splitChunks.cacheGroups.styles, {
      name: 'styles', type: 'css/mini-extract', chunks: 'all', enforce: true,
    });
    assert.deepEqual(config.performance, { hints: false });
    assert.equal(config.watchOptions.aggregateTimeout, 1500);
    assert.ok(config.watchOptions.ignored.test('/w/dashboard/node_modules/x.js'));
    assert.ok(!config.watchOptions.ignored.test('/w/dashboard/pkg/dev-extension/index.ts'));
    const plugin = config.plugins.at(-1);

    assert.equal(plugin.constructor.name, 'LiveDonePlugin');
    assert.equal(plugin.dir, path.join(top, '.live'));
  } finally {
    process.chdir(cwd);
    delete process.env.LIVE_DIR;
    fs.rmSync(top, { recursive: true, force: true });
  }
});

// ── The size ───────────────────────────────────────────────────────────────────────────────────

test('dev-api stays under its budget, grown by Phase 1\'s pieces and little else; the aggregator is untouched', () => {
  const devSource = devApiSource();

  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  // About 412,700 since P1 put the settings, a tool's own password and the aggregator's names in (2026-11-28).
  // About 420,000 since Next up's links, milestones and board rule (2026-12-01): its line moved to 425,000.
  // About 438,400 since the Releases page's route (2026-12-04): its line moved to 445,000.
  // About 452,700 since multi-user's route guard (phase 1's P1.1, 2026-12-08): its line moved to 460,000.
  // About 483,000 since multi-user phase 1's second wave (the migrations, the proof's wiring, the tree links; 2026-12-08): its line moved to 495,000.
  // About 499,000 since multi-user phase 1's third wave (the NetworkPolicies, the grants migration, the workspace image's publication; 2026-12-08): its line moved to 515,000.
  // About 515,700 with main's workspace start merged in (2026-12-10): main's own growth (about 4,850, for which main
  // moved its line from 445,000 to 450,000) took it past 515,000, so its line moved by main's same 5,000, to 520,000.
  // About 515,700 before multi-user phase 2, whose plan adds about 65,000 as sent (about 581,000 after it): its line
  // moved to 590,000 (coordinator decision 5, 2026-12-09).
  // Multi-user phase 3 (its decision 11, 2026-12-11): about 593,200 as sent in R1's wave 3, about 607,000 after R1 by its
  // plan's estimate: its line moved to 640,000.
  // Multi-user phase 5 (Q1, 2026-12-12): about 622,100 before phase 5, whose People, projects, PV/PVC, admission, and
  // downstream proof additions put R1 near 653,000 as sent: its line moved to 700,000.
  // Live hooks phase 2 (LH2.0, 2026-12-13): about 669,800 before live hooks phase 2, whose hook store, versioning,
  // validator, rate limiter, private hooks workspace, and guide put dev-api near 710,000 as sent: its line moved to 760,000.
  // About 688,000 with the Workbench's 0.3.87615 merged in (2026-12-15): Claude Platform on AWS, the shared browser kept
  // up, GitHub's React uploader and merged backports leaving My Work, about 12,900 of it, within its line.
  // The overload guard, the line that starts wait in and the governor that slows workspaces down (2026-12-27): about
  // 732,000 before them and about 764,600 after: its line moved to 800,000.
  // The budget is 900,000.
  assert.ok(devApiAsSent() < 800_000, 'about 325,500, about 332,600 since Phase 5a, about 348,400 since Phase 5b, about 358,600 since Phase 5c, about 376,300 since the browser contexts and the GitHub sign-in (2026-11-19), about 392,400 since the CLI launch options (2026-11-20), and about 400,100 since the workspace ordering & needs-reviewer stage (2026-11-24), and about 430,000 since the Assistant, its feed and its suggested work (2026-12-02), and about 438,400 since the Releases page (2026-12-04), and about 447,300 since a workspace\'s start (2026-12-09), about 515,700 before multi-user phase 2, about 581,000 after it');
  // Under 16,500 since P1 put the live slot's repository read from the settings into it (2026-11-28).
  for (const name of ['async function followLiveSlot(', 'async function liveSlotAnswer(', 'async function liveSlotHold(', 'function liveSlotAlwaysStep(', 'function liveSlotFollow(']) {
    assert.ok(devSource.includes(name), name);
  }
  // The tool's own files are the page's, carried in the App; none of them is in dev-api.
  assert.ok(!devSource.includes('LiveDonePlugin'));
  assert.doesNotMatch(read('ui-aggregator-api/dev-api-writes.mjs'), /\/live/);
});
