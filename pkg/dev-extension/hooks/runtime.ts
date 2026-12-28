/**
 * Lazy Live Hooks compiler and runtime chunk (`LH2.4`).
 *
 * Loaded ONLY via dynamic `import()` when hooks are enabled and at least one hook exists (`R-1`).
 * Never statically imported by the main bundle so zero-hook and `?dev-hooks=off` tabs pay zero bytes.
 */
import { compile as compileTemplate } from '@vue/compiler-dom';
import { hookSourceBlocks, hookSourceTranspile } from './hook-source.mjs';
import { isNavYaml, createNavYamlTransform } from './nav-yaml.mjs';
import type { WorkbenchHookApi } from './surface';

/** Major hook API version supported by this runtime (`U-4`). */
const HOOK_API_MAJOR = 1;

export interface ParsedSfc {
  template: string;
  script:   string;
  styles:   string[];
}

export interface HookRuntimeProbe {
  ok:      boolean;
  reason?: 'csp' | 'no-compiler';
}

export interface HookRecord {
  id:                   string;
  kind:                 'nav' | 'page' | 'module' | 'tool' | 'chat' | 'widget';
  title?:               string;
  path?:                string;
  sigil?:               string;
  scope?:               'workspace' | 'personal' | string;
  description?:         string;
  context?:             string;
  skill?:               string;
  injectContext?:       'auto' | 'manual';
  version?:             number;
  enabled?:             boolean;
  unstable?:            boolean;
  apiVersion?:          number;
  source:               string;
  replaces?:            boolean;
  originallyNew?:       boolean;
  savedBy?:             string;
  format?:              string;
  toolName?:            string;
  toolKind?:            string;
  image?:               string;
  port?:                number;
  scheme?:              string;
  what?:                string;
  adminDisabled?:       boolean;
  adminDisabledBy?:     string;
  adminDisabledReason?: string;
  adminDisabledAt?:     string;
  /** When dev-api saved this write of the hook: what orders two snapshots of one version. */
  updatedAt?:           string;
}

export interface HookCompileContext {
  vue:          Record<string, unknown>;
  api:          WorkbenchHookApi;
  modules?:     Record<string, HookRecord>;
  /** The modules evaluated so far, for every hook that shares this: a module runs once, however many import it. */
  moduleCache?: Map<string, HookModuleRun>;
  /** A module's own surface; without it a module is handed that of the first hook to import it. */
  apiOf?:       (moduleId: string) => WorkbenchHookApi;
  onError?:     (err: Error, info?: string) => void;
}

/** One module run: what it exports, and whether it reached for something outside the versioned surface. */
export interface HookModuleRun {
  exports:  Record<string, unknown>;
  unstable: boolean;
}

/** A `page`, `chat` or `widget` hook compiled. `component` is `rawComponent` inside its error boundary. */
export interface CompiledHook {
  component:         Record<string, unknown>;
  rawComponent:      Record<string, unknown>;
  scopedCss:         string;
  unstable:          boolean;
  /** A chat block that draws while its JSON is still arriving. */
  supportsStreaming: boolean;
}

/** What a hook that cannot be compiled throws, beyond its words. */
export interface HookCompileError extends Error {
  apiVersionMismatch?: boolean;
  requiredApiVersion?: number;
  reason?:             string;
  missingModule?:      string;
}

const ALLOWED_LOCAL_IMPORT_RE = /^\.\/[a-z0-9][a-z0-9-]{0,62}(?:\.js)?$/i;
const UNSTABLE_PREFIX = '@workbench/hooks/unstable/';

/** Probe whether `new Function` and `@vue/compiler-dom` can run in this browser (`F-7`). */
export function probeHookRuntime(): HookRuntimeProbe {
  if (typeof compileTemplate !== 'function') {
    return { ok: false, reason: 'no-compiler' };
  }
  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('return 1 + 1;');

    if (fn() !== 2) {
      return { ok: false, reason: 'csp' };
    }
  } catch {
    return { ok: false, reason: 'csp' };
  }

  return { ok: true };
}

/**
 * Parse a Vue Single File Component into `<template>`, `<script>`, and `<style>` blocks.
 * Refuses `<script setup>` and TypeScript (`lang="ts"` / `lang="typescript"`) per spec §14.
 */
export function parseSfc(source: string): ParsedSfc {
  const { template, unclosed, scripts, styles } = hookSourceBlocks(source);

  if (unclosed) {
    throw new Error('The <template> block is never closed.');
  }
  for (const { attrs } of scripts) {
    if (/\bsetup\b/i.test(attrs)) {
      throw new Error('<script setup> is not supported in hooks; use standard export default { ... }');
    }
    if (/\blang\s*=\s*["'](?:ts|typescript)["']/i.test(attrs)) {
      throw new Error('TypeScript (<script lang="ts">) is not supported in hooks; use plain JavaScript');
    }
  }

  return {
    template: (template || '').trim(),
    script:   (scripts[0]?.body || '').trim(),
    styles:   styles.map((block) => block.body.trim()).filter(Boolean),
  };
}

/** Where the first of `stops` is in `css` from `at` on, past comments, strings and brackets; its length when nowhere. */
function cssSeek(css: string, at: number, stops: string): number {
  for (let i = at; i < css.length; i++) {
    const ch = css[i];

    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2);

      i = end < 0 ? css.length : end + 1;
    } else if (ch === '\\') {
      i++;
    } else if (stops.includes(ch)) {
      return i;
    } else if (ch === '"' || ch === '\'') {
      for (i++; i < css.length && css[i] !== ch; i++) {
        i += css[i] === '\\' ? 1 : 0;
      }
    } else if (ch === '(' || ch === '[') {
      i = cssSeek(css, i + 1, ch === '(' ? ')' : ']');
    }
  }

  return css.length;
}

/** The end of the block whose body starts at `at`: its own `}`, not one of a block inside it. */
function cssBlockEnd(css: string, at: number): number {
  for (let i = cssSeek(css, at, '{}'); ; i = cssSeek(css, i + 1, '{}')) {
    if (css[i] !== '{') {
      return i;
    }
    i = cssBlockEnd(css, i + 1);
  }
}

/** A rule's selectors, each under `scope`; `:root` and `:host` are the hook's own root. */
function scopeSelectors(list: string, scope: string): string {
  const out: string[] = [];

  for (let at = 0; at < list.length;) {
    const end = cssSeek(list, at, ',');
    const selector = list.slice(at, end).trim();

    if (selector === ':host' || selector === ':root') {
      out.push(scope);
    } else if (selector) {
      out.push(selector.includes(scope) ? selector : `${ scope } ${ selector }`);
    }
    at = end + 1;
  }

  return out.join(', ');
}

/** `css` with every rule scoped, the ones inside `@media` and its like too; `@keyframes` and `@font-face` hold none. */
function scopeCssRules(css: string, scope: string): string {
  let out = '';

  for (let at = 0; at < css.length;) {
    const open = cssSeek(css, at, '{;}');

    if (css[open] !== '{') {
      out += css.slice(at, open + 1);
      at = open + 1;
      continue;
    }
    const close = cssBlockEnd(css, open + 1);
    const head = css.slice(at, open).replace(/\/\*[\s\S]*?\*\//g, '');
    const body = css.slice(open + 1, close);
    const lead = (/^\s*/.exec(head) as RegExpExecArray)[0];
    const holdsRules = /^@(?:media|supports|container|layer|scope|starting-style)\b/i.test(head.trim());

    if (head.trim().startsWith('@')) {
      out += `${ head }{${ holdsRules ? scopeCssRules(body, scope) : body }}`;
    } else {
      out += `${ lead }${ scopeSelectors(head, scope) } {${ body }}`;
    }
    at = close + 1;
  }

  return out;
}

/**
 * Scope CSS rules under `[data-hook-scope="<id>"]` so hook styles never leak onto Workbench chrome (`P-6`).
 */
export function scopeHookCss(css: string, hookId: string): string {
  const raw = String(css || '').trim();

  if (!raw) {
    return '';
  }
  const safeId = String(hookId || '').replace(/[^a-z0-9-]/gi, '');
  const scope = `[data-hook-scope="${ safeId }"]`;

  return scopeCssRules(raw, scope);
}

/** Inject or update a `<style data-hook-style="<id>">` element in `document.head`. */
export function injectHookStyle(hookId: string, scopedCss: string): void {
  if (typeof document === 'undefined' || !document.head) {
    return;
  }
  const safeId = String(hookId || '').replace(/[^a-z0-9-]/gi, '');
  const styleEl = document.head.querySelector(`style[data-hook-style="${ safeId }"]`);

  if (!scopedCss) {
    if (styleEl) {
      styleEl.remove();
    }

    return;
  }
  const el = styleEl || document.createElement('style');

  el.setAttribute('data-hook-style', safeId);
  el.textContent = scopedCss;
  if (!styleEl) {
    document.head.appendChild(el);
  }
}

/** Check `apiVersion` compatibility (`U-4`). Throws a structured error when hook requires a newer API major. */
export function assertHookApiVersion(hook: Pick<HookRecord, 'id' | 'apiVersion'>): void {
  const req = hook.apiVersion === undefined || hook.apiVersion === null ? 1 : Number(hook.apiVersion);

  if (!Number.isInteger(req) || req < 1 || req > HOOK_API_MAJOR) {
    const err = new Error(
      `Hook "${ hook.id }" requires hook API ${ req }, and this Workbench has ${ HOOK_API_MAJOR }.`,
    ) as HookCompileError;

    err.apiVersionMismatch = true;
    err.requiredApiVersion = req;
    throw err;
  }
}

/** Evaluate a JS script body with a constrained `require(spec)` allowlist (`A-4`, `W-3`). */
function evaluateScriptBody(
  scriptSource: string,
  ctx: HookCompileContext,
  seenModules: Set<string>,
  state: { unstable: boolean },
): Record<string, unknown> {
  const body = hookSourceTranspile(scriptSource);
  const mod: { exports: Record<string, unknown> } = { exports: {} };

  const constrainedRequire = (spec: string): unknown => {
    const s = String(spec || '').trim();

    if (s === 'vue') {
      return ctx.vue;
    }
    if (s === '@workbench/hooks') {
      return ctx.api;
    }
    if (s.startsWith(UNSTABLE_PREFIX)) {
      const subpath = s.slice(UNSTABLE_PREFIX.length);

      state.unstable = true;
      try {
        return ctx.api.unstable.require(subpath);
      } catch (err) {
        const e = (err instanceof Error ? err : new Error(String(err))) as HookCompileError;

        e.reason = 'unstable-removed';
        e.missingModule = subpath;
        throw e;
      }
    }
    if (ALLOWED_LOCAL_IMPORT_RE.test(s)) {
      const modId = s.slice(2).replace(/\.js$/i, '');

      const run = runModule(modId, ctx, seenModules);

      state.unstable ||= run.unstable;

      return run.exports;
    }

    throw new Error(`Import "${ s }" is not allowed in hooks. Allowed: vue, @workbench/hooks, @workbench/hooks/unstable/<path>, or ./<module>`);
  };

  // eslint-disable-next-line no-new-func
  const runner = new Function('require', 'module', 'exports', body);

  runner(constrainedRequire, mod, mod.exports);

  return mod.exports;
}

/** A module's exports, from this context's one run of it. `seen` is the chain of imports that led here. */
function runModule(id: string, ctx: HookCompileContext, seen: Set<string>): HookModuleRun {
  const kept = ctx.moduleCache?.get(id);

  if (kept) {
    return kept;
  }
  if (seen.has(id)) {
    throw new Error(`Circular module import "./${ id }"`);
  }
  const target = ctx.modules?.[id];

  if (!target || target.kind !== 'module') {
    throw new Error(`Module hook "./${ id }" was not found`);
  }
  if (target.enabled === false || target.adminDisabled) {
    throw new Error(`Module hook "./${ id }" is turned off`);
  }

  return evaluateHookModule(target, { ...ctx, api: ctx.apiOf?.(id) || ctx.api }, seen);
}

/** Evaluate a `module` hook into its exported namespace (`U-1`). */
export function evaluateHookModule(hook: HookRecord, ctx: HookCompileContext, seen: Set<string> = new Set()): HookModuleRun {
  assertHookApiVersion(hook);
  const state = { unstable: Boolean(hook.unstable) };
  const run = { exports: evaluateScriptBody(hook.source, ctx, new Set(seen).add(hook.id), state), unstable: state.unstable };

  ctx.moduleCache?.set(hook.id, run);

  return run;
}

/** Evaluate a YAML list-form or code-form `nav` hook into `{ bar?, menu? }` transforms (`N-1`–`N-7`). */
export function evaluateNavHook(
  hook: HookRecord,
  ctx: HookCompileContext,
): { transform: { bar?: Function; menu?: Function }; unstable: boolean } {
  assertHookApiVersion(hook);
  if (isNavYaml(hook.source)) {
    return {
      transform: createNavYamlTransform(hook.source),
      unstable:  false,
    };
  }
  const state = { unstable: Boolean(hook.unstable) };
  const exportsObj = evaluateScriptBody(hook.source, ctx, new Set([hook.id]), state);
  const def = (exportsObj.default && typeof exportsObj.default === 'object' ? exportsObj.default : exportsObj) as Record<string, unknown>;
  const bar = typeof def.bar === 'function' ? def.bar as Function : undefined;
  const menu = typeof def.menu === 'function' ? def.menu as Function : undefined;

  if (!bar && !menu) {
    throw new Error('Navigation hook must export a `bar` and/or `menu` function');
  }

  return {
    transform: { bar, menu },
    unstable:  state.unstable,
  };
}

/**
 * Compile a Vue template string with `@vue/compiler-dom` into a render function bound to `vue`.
 */
export function compileHookTemplate(template: string, vue: Record<string, unknown>): Function {
  const { code } = compileTemplate(template, { mode: 'function', prefixIdentifiers: false });

  // eslint-disable-next-line no-new-func
  const factory = new Function('Vue', code);

  return factory(vue);
}

/**
 * Wrap a compiled hook component in a Vue 3 `onErrorCaptured` isolation boundary (`F-5`).
 * Catches render errors and child `@click`/event errors without crashing Workbench.
 */
export function createHookErrorBoundary(
  innerComponent: Record<string, unknown>,
  opts: {
    hookId:   string;
    vue:      Record<string, unknown>;
    onError?: (err: Error, info?: string) => void;
  },
): Record<string, unknown> {
  const { h, ref, onErrorCaptured } = opts.vue as {
    h:               (...args: unknown[]) => unknown;
    ref:             <T>(v: T) => { value: T };
    onErrorCaptured: (cb: (err: unknown, instance: unknown, info: string) => boolean | void) => void;
  };

  return {
    name: `HookBoundary_${ opts.hookId }`,
    setup(_props: Record<string, unknown>, { attrs }: { attrs: Record<string, unknown> }) {
      const captured = ref<Error | null>(null);

      if (typeof onErrorCaptured === 'function') {
        onErrorCaptured((err: unknown, _instance: unknown, info: string) => {
          const normalized = err instanceof Error ? err : new Error(String(err));

          captured.value = normalized;
          try {
            opts.onError?.(normalized, info);
          } catch {
            // Never let error reporting re-throw out of the boundary.
          }
          try {
            const perBlock = attrs.onBlockError;

            if (typeof perBlock === 'function') {
              (perBlock as (e: Error, i?: string) => void)(normalized, info);
            }
          } catch {
            // Never let per-block error callbacks re-throw out of the boundary.
          }

          return false;
        });
      }

      return () => {
        const forward: Record<string, unknown> = {};

        for (const [k, v] of Object.entries(attrs)) {
          if (k !== 'onBlockError') {
            forward[k] = v;
          }
        }

        return h(
          'div',
          { 'data-hook-scope': opts.hookId },
          [
            captured.value
              ? null
              : h(innerComponent, forward),
          ],
        );
      };
    },
  };
}

/**
 * Compile a `page`, `chat` or `widget` hook SFC (`<template>`, `<script>`, `<style>`) into a Vue 3 component wrapped in an
 * `onErrorCaptured` isolation boundary. A chat block and a widget have Workbench's `api.ui` components without asking.
 */
export function compileHook(hook: HookRecord, ctx: HookCompileContext): CompiledHook {
  assertHookApiVersion(hook);
  const what = `${ hook.kind.charAt(0).toUpperCase() }${ hook.kind.slice(1) } hook "${ hook.id }"`;
  const parsed = parseSfc(hook.source);

  if (!parsed.template && !parsed.script) {
    throw new Error(`${ what } must contain a <template> or <script> block`);
  }

  const state = { unstable: Boolean(hook.unstable) };
  const options: Record<string, unknown> = {};

  if (parsed.script) {
    const exportsObj = evaluateScriptBody(parsed.script, ctx, new Set([hook.id]), state);
    const def = exportsObj.default ?? exportsObj;

    if (!def || typeof def !== 'object') {
      throw new Error(`${ what } <script> must export a component options object`);
    }
    Object.assign(options, def);
  }
  if (hook.kind !== 'page') {
    options.components = { ...ctx.api?.ui, ...(options.components as Record<string, unknown> | undefined) };
  }
  if (parsed.template) {
    options.render = compileHookTemplate(parsed.template, ctx.vue);
  }

  return {
    component:         createHookErrorBoundary(options, { hookId: hook.id, vue: ctx.vue, onError: ctx.onError }),
    rawComponent:      options,
    scopedCss:         parsed.styles.map((css) => scopeHookCss(css, hook.id)).join('\n'),
    unstable:          state.unstable,
    supportsStreaming: Boolean(options.supportsStreaming),
  };
}
