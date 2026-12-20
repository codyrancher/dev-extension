// The hooks loader as a tab runs it: hooks/loader.ts and hooks/runtime.ts themselves, with Vue, its compiler and the
// lookup modules real, and dev-api a fake that does what the real one does with a status: keeps it with a new
// `updatedAt`, then publishes /me/hooks to every watcher (server.mjs's hooksPublishChange), a few milliseconds later as
// the hub's push is. What reaches dev-api is counted (`rig.posts`), and so is each page hook compiled (`rig.compiles`).
// Not a test file: hooks-page-once reads it.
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
    posts: [], compiles: [], statusOf: {}, records: [], watchers: {}, clock: 0, delay: 3, refuse: 0,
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
    'const none = async () => ({});',
    'export const getMyHook = none, putMyHook = none, setMyHookEnabled = none, restoreMyHookVersion = none, openMyHooksWorkspace = none, setClusterHooksEnabled = none, deleteMyHook = none, devFetch = none;',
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
