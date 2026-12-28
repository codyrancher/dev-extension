// The workspace, tool and preview Apps as the page writes them, rendered as what reaches the apiserver, for multi-user
// phase 1's template tests (P1.9b, P1.10, P1.12b). lte.ts's body and apps.ts's App functions are run with their types
// stripped and the constants they import read from their sources (constants.ts and api.ts run browser code at their
// tops, so their lines are read rather than the modules run). Not a test file itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

import * as liveTool from '../live-tool.mjs';
import { NODE_BUSY_SH } from '../node-busy.mjs';
import { WORKSPACE_REAPER } from '../workspace-reaper.mjs';
import { renderSourceVolume } from '../render-core.mjs';
import {
  WORKSPACE_VUE_CONFIG, WORKSPACE_VITE_CONFIG, WORKSPACE_DEV_SERVER, DEV_SERVER_PROCESS,
} from '../workspace-config.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');

export const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const yaml = createRequire(path.join(PKG, 'package.json'))('js-yaml');

export const TREES_ROOT = '/var/lib/rancher/dev-workspaces';
/** A workspace image by digest, as the release Job writes WORKSPACE_IMAGE_RELEASED. */
export const RELEASED = `ghcr.io/example/dev-workspace@sha256:${ 'a'.repeat(64) }`;

const built = (names, code, result) => new Function(...Object.keys(names), `${ code }\nreturn ${ result };`)(...Object.values(names));

function names() {
  const constants = read('config/constants.ts');
  const one = (name, text = constants) => {
    const m = new RegExp(`^export const ${ name } = '([^']*)';$`, 'm').exec(text);

    assert.ok(m, name);

    return m[1];
  };

  return {
    ...Object.fromEntries([
      'LABEL_WORKSPACE', 'LABEL_APP', 'LABEL_CLUSTER', 'LABEL_TOOL', 'LABEL_TOOL_OF', 'APP_KIND_LABEL', 'APP_KIND_WORKSPACE',
      'LTE_APP', 'WORKSPACE_PORT_ANNOTATION', 'WORKSPACE_SCHEME_ANNOTATION', 'DEV_API_IN_CLUSTER', 'DEFAULT_APP',
    ].map((n) => [n, one(n)])),
    TOOL_APPS:                built({}, `const apps = ${ /export const TOOL_APPS: Record<string, string> = (\{[\s\S]*?\n\});/.exec(constants)[1] };`, 'apps'),
    GITHUB_BROWSER_CDP:       one('GITHUB_BROWSER_CDP', read('api.ts')),
    // The browser beside every workspace, pinned by the shared browser's digest since main's workspace start (0.3.895).
    GITHUB_BROWSER_IMAGE:     one('GITHUB_BROWSER_IMAGE', read('api.ts')),
    // The dev server's configs, its start script and the pattern that finds it running, as the module exports them:
    // the Vite config's own `export default` would not survive the line-start `export ` strip the others take.
    WORKSPACE_VUE_CONFIG, WORKSPACE_VITE_CONFIG, WORKSPACE_DEV_SERVER, DEV_SERVER_PROCESS, NODE_BUSY_SH,
    // What a release the image Job has not published one for ships; each App takes the image as an argument.
    WORKSPACE_IMAGE_RELEASED: '',
    WORKSPACE_REAPER,
    // apps-vpn.ts's name, read by DEFAULT_APPS in the slice and by no App body.
    VPN_APP:                  one('VPN_APP', read('apps-vpn.ts')),
    ...liveTool,
  };
}

/** lte.ts's and apps.ts's App functions, from this tree's source. */
export function appsFromSource() {
  const lte = read('lte.ts');
  const apps = read('apps.ts');
  const slice = (text, from, to) => {
    const a = text.indexOf(from);
    const b = text.indexOf(to, a);

    assert.ok(a >= 0 && b > a, `${ from } .. ${ to }`);

    return text.slice(a, b);
  };
  const fn = (text, name) => {
    const at = text.indexOf(`function ${ name }(`);

    return text.slice(at, text.indexOf('\n}\n', at) + 3);
  };
  const code = [
    lte.slice(lte.indexOf("from './api';") + "from './api';".length),
    slice(apps, 'const WORKSPACE_SCRIPT = [', 'export function devBrowserApp('),
    fn(apps, 'definitionVersion'),
  ].join('\n');

  return built(names(), stripTypeScriptTypes(code).replace(/^export /gm, ''), `{
    lteWorkspaceApp, devServerToolApp, storybookToolApp, rancherToolApp, firefoxToolApp, e2eToolApp, extensionLiveToolApp,
    rancherWorkspaceApp, dashboardPreviewApp, TREE_STORE,
  }`);
}

/**
 * dev-api's substitute(), cut out of server.mjs: a string that is only `${x}` takes the value's own type, which is how
 * a tool's env value could reach the apiserver as a number.
 */
export function devApiSubstitute() {
  const server = read('dev-api/server.mjs');
  const at = server.indexOf('function substitute(node, values) {');

  assert.ok(at >= 0, 'dev-api has substitute()');

  return built({}, server.slice(at, server.indexOf('\n}\n', at) + 3), 'substitute');
}

/** A tool App rendered as dev-api's renderTool renders it: each JSON template, substituted over the App's values. */
export function renderTool(app, workspace = 'lte-mu-a-ws1', kind = 'tool') {
  const substitute = devApiSubstitute();
  const values = {
    ...app.spec.values, workspace, namespace: `${ workspace }-${ kind }`, install: `${ workspace }-${ kind }`, app: app.metadata.name, instance: `${ workspace }-${ kind }`,
  };

  return app.spec.templates.map((t) => substitute(JSON.parse(t.content), values));
}

/** An App rendered as Apps Plus renders it: every `${name}` replaced as text in each YAML template, then parsed. */
export function renderApp(app, values = {}) {
  const all = {
    ...app.spec.values, install: 'lte-x', namespace: 'dev-lte-x', app: app.metadata.name, instance: 'lte-x', ...values,
  };

  // The built-in render-core.mjs works out from the values, as mergeAppValues does.
  all.sourceVolume = renderSourceVolume(all.sourceDir);
  const text = (t) => t.replace(/\$\{([A-Za-z0-9_]+)\}/g, (m, k) => (k in all ? String(all[k]) : m));

  return app.spec.templates.flatMap((t) => yaml.loadAll(text(t.content)).filter(Boolean));
}

/** The pod spec of the first Deployment among rendered objects. */
export function podOf(objects) {
  const dep = objects.find((o) => o.kind === 'Deployment');

  assert.ok(dep, 'a Deployment');

  return dep.spec.template.spec;
}

/** Every container of a pod spec, init containers first. */
export const containersOf = (pod) => [...(pod.initContainers || []), ...pod.containers];

/**
 * Kubernetes' `$(VAR)` expansion of one container's env, in order, as the kubelet does it: a reference to a variable
 * defined earlier is replaced, `$$` is a literal `$`, and anything else is left as written.
 */
export function expandEnv(env) {
  const seen = {};

  for (const { name, value } of env) {
    if (typeof value !== 'string') {
      continue;
    }
    seen[name] = value.replace(/\$\$|\$\(([A-Za-z_][A-Za-z0-9_]*)\)/g, (all, ref) => (all === '$$' ? '$' : (ref in seen ? seen[ref] : all)));
  }

  return seen;
}
