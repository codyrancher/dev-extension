// The hooks loader as a tab runs it: hooks/loader.ts and hooks/runtime.ts themselves, with Vue, its compiler and the
// lookup modules real, and dev-api a fake that does what the real one does with a status: keeps it with a new
// `updatedAt`, then publishes /me/hooks to every watcher (server.mjs's hooksPublishChange), a few milliseconds later as
// the hub's push is. What reaches dev-api is counted (`rig.posts`), and so is each page hook compiled (`rig.compiles`)
// and each error a hook's boundary catches (`rig.errors`, as [id, words]).
// `mountShellPage` is DevShell's page area over it. Not a test file: hooks-page-once and hooks-failure-version read it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import './ui-cascade.mjs'; // the document, before Vue is first imported

export const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
const require = createRequire(import.meta.url);

/** Replace `from` in `src` once, failing when it is not there exactly once: a rig that drifts from its file says so. */
function swap(src, from, to) {
  assert.equal(src.split(from).length, 2, `the rig's anchor is in the source once: ${ from.slice(0, 60) }`);

  return src.replace(from, () => to);
}

export async function makeLoaderRig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-loader-'));
  const vue = JSON.stringify(import.meta.resolve('vue'));
  const rig = {
    posts: [], compiles: [], errors: [], statusOf: {}, records: [], watchers: {}, clock: 0, delay: 3, refuse: 0, details: {}, slow: 0,
    payload() {
      return { hooks: rig.records.map((r) => ({ ...r, status: rig.statusOf[r.id] || null })) };
    },
    /** A push of /me/hooks, as the hub sends one after any change (and as the 5 s poll would with nothing changed). */
    push() {
      rig.watchers['/me/hooks']?.(rig.payload());
    },
  };

  globalThis.__hooksLoaderRig = rig;
  fs.writeFileSync(path.join(dir, 'api.ts'), [
    'const rig = (globalThis as any).__hooksLoaderRig;',
    'export const OUR_VERSION = "0.0.0-rig";',
    'export async function listMyHooks() { return rig.payload(); }',
    // `rig.refuse` POSTs fail before dev-api keeps anything, as one does while dev-api restarts.
    'export async function reportMyHookStatus(id: string, status: any) {',
    '  rig.posts.push([id, status]);',
    '  if (rig.refuse > 0) { rig.refuse--; throw new Error("dev-api is restarting"); }',
    '  rig.statusOf[id] = { ...status, updatedAt: new Date(1_800_000_000_000 + ++rig.clock).toISOString() };',
    '  setTimeout(() => rig.push(), rig.delay);',
    '  return { id, status: rig.statusOf[id] };',
    '}',
    // A list without a hook's source makes the tab fetch it, which `rig.slow` makes take that many milliseconds.
    'export async function getMyHook(id: string) {',
    '  if (rig.slow) { await new Promise((resolve) => setTimeout(resolve, rig.slow)); }',
    '  return rig.details[id] ? { hook: rig.details[id] } : {};',
    '}',
    'const none = async () => ({});',
    'export const putMyHook = none, setMyHookEnabled = none, restoreMyHookVersion = none, openMyHooksWorkspace = none, setClusterHooksEnabled = none, deleteMyHook = none, devFetch = none;',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'stubs.ts'), [
    'const rig = (globalThis as any).__hooksLoaderRig;',
    'export const devApi = async () => ({});',
    'export const allTools = () => [], workspaceTools = () => [], startTool = async () => ({}), renewTool = async () => ({}), stopTool = async () => ({});',
    'export function watch(path: string, cb: any) { rig.watchers[path] = cb; return () => { delete rig.watchers[path]; }; }',
    'export const settingsSource = { settings: { hooksEnabled: true } };',
    'export const openAgentPanel = () => undefined;',
    // What a hook is handed as `api`: nothing here reaches it, and the real one would reach Rancher.
    'export const createHookApi = () => ({});',
    'export const STOCK_ROUTES = { myWork: { path: "my-work" } };',
    'export const registerNavHook = () => undefined;',
  ].join('\n'));

  let runtime = read('hooks/runtime.ts');

  runtime = swap(runtime, "import { compile as compileTemplate } from '@vue/compiler-dom';", `import { createRequire } from 'node:module';\nconst compileTemplate = createRequire(import.meta.url)(${ JSON.stringify(require.resolve('@vue/compiler-dom')) }).compile;`);
  runtime = swap(runtime, "from './nav-yaml.mjs';", `from ${ url('hooks/nav-yaml.mjs') };`);
  runtime = swap(runtime, 'export function compileHookPage(hook: HookRecord, ctx: HookCompileContext): CompiledPageHook {', [
    'export function compileHookPage(hook: HookRecord, ctx: HookCompileContext): CompiledPageHook {',
    '  (globalThis as any).__hooksLoaderRig.compiles.push(hook.id);',
    '',
    '  return compilePageNow(hook, ctx);',
    '}',
    '',
    'function compilePageNow(hook: HookRecord, ctx: HookCompileContext): CompiledPageHook {',
  ].join('\n'));
  runtime = swap(runtime, '            opts.onError?.(normalized, info);', [
    '            (globalThis as any).__hooksLoaderRig.errors.push([opts.hookId, normalized.message]);',
    '            opts.onError?.(normalized, info);',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'runtime.ts'), runtime);

  let loader = read('hooks/loader.ts');
  const stubs = JSON.stringify(pathToFileURL(path.join(dir, 'stubs.ts')).href);

  loader = swap(loader, "import * as VueRuntime from 'vue';\nimport { reactive } from 'vue';", `import * as VueRuntime from ${ vue };\nimport { reactive } from ${ vue };`);
  loader = swap(loader, "} from '../api';", `} from ${ JSON.stringify(pathToFileURL(path.join(dir, 'api.ts')).href) };`);
  for (const from of ["'../http'", "'../tools'", "'../events'", "'../settings-source'", "'../overlay'", "'./api-adapter'", "'./nav-surface.mjs'"]) {
    loader = swap(loader, `from ${ from };`, `from ${ stubs };`);
  }
  loader = swap(loader, "from './page-lookup.mjs';", `from ${ url('hooks/page-lookup.mjs') };`);
  loader = swap(loader, "from './tab-state.mjs';", `from ${ url('hooks/tab-state.mjs') };`);
  loader = swap(loader, "from './ui-state.mjs';", `from ${ url('hooks/ui-state.mjs') };`);
  loader = swap(loader, "import(/* webpackChunkName: \"hooks-runtime\" */ './runtime')", `import(${ JSON.stringify(pathToFileURL(path.join(dir, 'runtime.ts')).href) })`);
  loader = swap(loader, "await import('../ui').catch(() => ({} as Record<string, unknown>))", '({} as Record<string, unknown>)');
  fs.writeFileSync(path.join(dir, 'loader.ts'), loader);

  const mod = await import(pathToFileURL(path.join(dir, 'loader.ts')).href);

  return { rig, loader: mod, dir };
}

/** Real time passing, for timers and the fake hub's pushes. */
export const pass = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * DevShell's page area over the rig's loader: its own pageOverride and activePageHook computeds, drawn as its template
 * draws them (no key on the component), on a route that moves client-side. `button()` is what the Workbench menu button
 * shows for hooks: whether it pulses, and what it says.
 */
export async function mountShellPage(loader, at) {
  const { h, createApp, reactive, nextTick } = await import('vue');
  const { resolvePageOverride } = await import('../hooks/page-lookup.mjs');
  const { hooksSwitchView } = await import('../hooks/ui-state.mjs');
  const shell = read('pages/DevShell.vue');
  const member = (head, names = {}) => {
    const start = shell.indexOf(`\n    ${ head }`, shell.indexOf('  computed: {'));

    assert.ok(start >= 0, `DevShell has ${ head }`);
    const body = shell.slice(start + 5, shell.indexOf('\n    },', start) + 6);

    // eslint-disable-next-line no-new-func
    return new Function(...Object.keys(names), `return function ${ body }`)(...Object.values(names));
  };
  const route = reactive({ path: at });
  const Host = {
    data: () => ({ hooksState: loader.hooksState }),
    computed: {
      activePageHook: member('activePageHook() {', { resolveActivePageHook: loader.resolveActivePageHook }),
      pageOverride:   member('pageOverride() {', { resolvePageOverride }),
    },
    render() {
      return this.pageOverride && this.pageOverride.component ? h(this.pageOverride.component, this.pageOverride.props || {}) : h('main', 'a stock page');
    },
  };
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = createApp(Host);

  app.config.globalProperties.$route = route;
  app.config.errorHandler = () => undefined; // as the shell's: an error a boundary let through is not the test's

  return {
    host,
    app,
    shell,
    mount: () => app.mount(host),
    button: () => {
      const row = hooksSwitchView(loader.hooksState, null, { admin: true });

      return { pulse: Boolean(row?.pulse), failing: row?.failing?.label || '' };
    },
    go: async(to) => {
      route.path = to;
      await nextTick();
      await pass(20);
    },
  };
}
