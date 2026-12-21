/**
 * Lazy Live Hooks compiler and runtime chunk (`LH2.4`).
 *
 * Loaded ONLY via dynamic `import()` when hooks are enabled and at least one hook exists (`R-1`).
 * Never statically imported by the main bundle so zero-hook and `?dev-hooks=off` tabs pay zero bytes.
 */
import { compile as compileTemplate } from '@vue/compiler-dom';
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
  vue:              Record<string, unknown>;
  api:              WorkbenchHookApi;
  modules?:         Record<string, HookRecord>;
  unstableResolve?: (subpath: string) => unknown;
  onUnstable?:      (subpath: string) => void;
  onError?:         (err: Error, info?: string) => void;
}

export interface CompiledPageHook {
  component:    Record<string, unknown>;
  rawComponent: Record<string, unknown>;
  scopedCss:    string;
  unstable:     boolean;
}

export interface CompiledChatHook {
  component:         Record<string, unknown>;
  rawComponent:      Record<string, unknown>;
  scopedCss:         string;
  unstable:          boolean;
  supportsStreaming: boolean;
}

export interface CompiledWidgetHook {
  component:    Record<string, unknown>;
  rawComponent: Record<string, unknown>;
  scopedCss:    string;
  unstable:     boolean;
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
  const src = String(source || '');
  const scriptOpenRe = /<script([^>]*)>/gi;
  let scriptMatch: RegExpExecArray | null;

  while ((scriptMatch = scriptOpenRe.exec(src)) !== null) {
    const attrs = scriptMatch[1] || '';

    if (/\bsetup\b/i.test(attrs)) {
      throw new Error('<script setup> is not supported in hooks; use standard export default { ... }');
    }
    if (/\blang\s*=\s*["'](?:ts|typescript)["']/i.test(attrs)) {
      throw new Error('TypeScript (<script lang="ts">) is not supported in hooks; use plain JavaScript');
    }
  }

  const tplMatch = /<template[^>]*>([\s\S]*?)<\/template>/i.exec(src);
  const scrMatch = /<script[^>]*>([\s\S]*?)<\/script>/i.exec(src);
  const styles: string[] = [];
  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let stMatch: RegExpExecArray | null;

  while ((stMatch = styleRe.exec(src)) !== null) {
    const body = (stMatch[1] || '').trim();

    if (body) {
      styles.push(body);
    }
  }

  return {
    template: tplMatch ? tplMatch[1].trim() : '',
    script:   scrMatch ? scrMatch[1].trim() : '',
    styles,
  };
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

  return raw.replace(/(^|[}\s])([^{}@][^{}]*)\{/g, (full, lead: string, selectorList: string) => {
    const trimmed = selectorList.trim();

    if (!trimmed || trimmed.startsWith('@') || trimmed.startsWith('from') || trimmed.startsWith('to') || /^\d+%$/.test(trimmed)) {
      return full;
    }
    const scoped = trimmed
      .split(',')
      .map((sel) => {
        const s = sel.trim();

        if (!s) {
          return '';
        }
        if (s.includes(scope)) {
          return s;
        }
        if (s === ':host' || s === ':root') {
          return scope;
        }

        return `${ scope } ${ s }`;
      })
      .filter(Boolean)
      .join(', ');

    return `${ lead }${ scoped } {`;
  });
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

/** Remove an injected hook stylesheet from `document.head`. */
export function removeHookStyle(hookId: string): void {
  if (typeof document === 'undefined' || !document.head) {
    return;
  }
  const safeId = String(hookId || '').replace(/[^a-z0-9-]/gi, '');
  const styleEl = document.head.querySelector(`style[data-hook-style="${ safeId }"]`);

  if (styleEl) {
    styleEl.remove();
  }
}

/**
 * Rewrite basic ESM `import` / `export` statements into CommonJS `require` / `exports`
 * so hook authors can write standard ES modules without a browser bundler.
 */
export function transpileHookEsm(code: string): string {
  let out = String(code || '');

  // import * as ns from 'spec'
  out = out.replace(
    /^\s*import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]\s*;?/gm,
    'const $1 = require("$2");',
  );
  // import { a, b as c } from 'spec'
  out = out.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]\s*;?/gm,
    (_m, names: string, spec: string) => {
      const mapped = names
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);

          return asMatch ? `${ asMatch[1] }: ${ asMatch[2] }` : part;
        })
        .join(', ');

      return `const { ${ mapped } } = require("${ spec }");`;
    },
  );
  // import def from 'spec'
  out = out.replace(
    /^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]\s*;?/gm,
    'const $1 = (function(m){ return m && m.__esModule && "default" in m ? m.default : m; })(require("$2"));',
  );
  // export default ...
  out = out.replace(/(^|[;\n])\s*export\s+default\s+/gm, '$1 module.exports.default = ');
  // export function name(...)
  out = out.replace(/(^|[;\n])\s*export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/gm, '$1 exports.$3 = $2function $3');
  // export const/let/var name = ...
  out = out.replace(/(^|[;\n])\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm, '$1 exports.$2 =');

  return out;
}

/** Check `apiVersion` compatibility (`U-4`). Throws a structured error when hook requires a newer API major. */
export function assertHookApiVersion(hook: Pick<HookRecord, 'id' | 'apiVersion'>): void {
  const req = hook.apiVersion === undefined || hook.apiVersion === null ? 1 : Number(hook.apiVersion);

  if (!Number.isInteger(req) || req < 1 || req > HOOK_API_MAJOR) {
    const err = new Error(
      `Hook "${ hook.id }" requires hook API ${ req }, and this Workbench has ${ HOOK_API_MAJOR }.`,
    ) as Error & { apiVersionMismatch?: boolean; requiredApiVersion?: number };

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
  const body = transpileHookEsm(scriptSource);
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const moduleCache = new Map<string, Record<string, unknown>>();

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
      ctx.onUnstable?.(subpath);
      try {
        if (typeof ctx.unstableResolve === 'function') {
          return ctx.unstableResolve(subpath);
        }

        return ctx.api.unstable.require(subpath);
      } catch (err) {
        const e = (err instanceof Error ? err : new Error(String(err))) as Error & {
          reason?: string;
          missingModule?: string;
        };

        e.reason = 'unstable-removed';
        e.missingModule = subpath;
        throw e;
      }
    }
    if (ALLOWED_LOCAL_IMPORT_RE.test(s)) {
      const modId = s.slice(2).replace(/\.js$/i, '');

      if (moduleCache.has(modId)) {
        return moduleCache.get(modId);
      }
      if (seenModules.has(modId)) {
        throw new Error(`Circular module import "${ s }"`);
      }
      const target = ctx.modules?.[modId];

      if (!target || target.kind !== 'module') {
        throw new Error(`Module hook "${ s }" was not found`);
      }
      assertHookApiVersion(target);
      const nextSeen = new Set(seenModules);

      nextSeen.add(modId);
      const loaded = evaluateScriptBody(target.source, ctx, nextSeen, state);

      moduleCache.set(modId, loaded);

      return loaded;
    }

    throw new Error(`Import "${ s }" is not allowed in hooks. Allowed: vue, @workbench/hooks, @workbench/hooks/unstable/<path>, or ./<module>`);
  };

  // eslint-disable-next-line no-new-func
  const runner = new Function('require', 'module', 'exports', body);

  runner(constrainedRequire, mod, mod.exports);

  return mod.exports;
}

/** Evaluate a `module` hook into its exported namespace (`U-1`). */
export function evaluateHookModule(
  hook: HookRecord,
  ctx: HookCompileContext,
): { exports: Record<string, unknown>; unstable: boolean } {
  assertHookApiVersion(hook);
  const state = { unstable: Boolean(hook.unstable) };
  const exportsObj = evaluateScriptBody(hook.source, ctx, new Set([hook.id]), state);

  return { exports: exportsObj, unstable: state.unstable };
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
  const { code } = compileTemplate(template, {
    mode:      'function',
    prefixIdentifiers: false,
  });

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
 * Compile a `page` hook SFC (`<template>`, `<script>`, `<style>`) into a Vue 3 component
 * wrapped in an `onErrorCaptured` isolation boundary (`LH2.4`, `F-5`, `P-6`).
 */
export function compileHookPage(hook: HookRecord, ctx: HookCompileContext): CompiledPageHook {
  assertHookApiVersion(hook);
  const parsed = parseSfc(hook.source);

  if (!parsed.template && !parsed.script) {
    throw new Error(`Page hook "${ hook.id }" must contain a <template> or <script> block`);
  }

  const state = { unstable: Boolean(hook.unstable) };
  let options: Record<string, unknown> = {};

  if (parsed.script) {
    const exportsObj = evaluateScriptBody(parsed.script, ctx, new Set([hook.id]), state);
    const def = exportsObj.default ?? exportsObj;

    if (!def || typeof def !== 'object') {
      throw new Error(`Page hook "${ hook.id }" <script> must export a component options object`);
    }
    options = { ...(def as Record<string, unknown>) };
  }

  if (parsed.template) {
    options.render = compileHookTemplate(parsed.template, ctx.vue);
  }

  const scopedCss = parsed.styles.map((css) => scopeHookCss(css, hook.id)).filter(Boolean).join('\n');
  const wrapped = createHookErrorBoundary(options, {
    hookId:  hook.id,
    vue:     ctx.vue,
    onError: ctx.onError,
  });

  return {
    component:    wrapped,
    rawComponent: options,
    scopedCss,
    unstable:     state.unstable,
  };
}

/**
 * Compile a `chat` hook SFC (`<template>`, `<script>`, `<style>`) into a Vue 3 component
 * with Workbench `api.ui` primitives auto-registered and wrapped in `createHookErrorBoundary`.
 */
export function compileHookChat(hook: HookRecord, ctx: HookCompileContext): CompiledChatHook {
  assertHookApiVersion(hook);
  const parsed = parseSfc(hook.source);

  if (!parsed.template && !parsed.script) {
    throw new Error(`Chat hook "${ hook.id }" must contain a <template> or <script> block`);
  }

  const state = { unstable: Boolean(hook.unstable) };
  let options: Record<string, unknown> = {};

  if (parsed.script) {
    const exportsObj = evaluateScriptBody(parsed.script, ctx, new Set([hook.id]), state);
    const def = exportsObj.default ?? exportsObj;

    if (!def || typeof def !== 'object') {
      throw new Error(`Chat hook "${ hook.id }" <script> must export a component options object`);
    }
    options = { ...(def as Record<string, unknown>) };
  }

  const uiComponents = ctx.api?.ui && typeof ctx.api.ui === 'object' ? ctx.api.ui : {};
  const existingComponents = options.components && typeof options.components === 'object'
    ? (options.components as Record<string, unknown>)
    : {};

  if (Object.keys(uiComponents).length > 0) {
    options.components = { ...uiComponents, ...existingComponents };
  }

  if (parsed.template) {
    options.render = compileHookTemplate(parsed.template, ctx.vue);
  }

  const supportsStreaming = Boolean(options.supportsStreaming);
  const scopedCss = parsed.styles.map((css) => scopeHookCss(css, hook.id)).filter(Boolean).join('\n');
  const wrapped = createHookErrorBoundary(options, {
    hookId:  hook.id,
    vue:     ctx.vue,
    onError: ctx.onError,
  });

  return {
    component:    wrapped,
    rawComponent: options,
    scopedCss,
    unstable:     state.unstable,
    supportsStreaming,
  };
}

/**
 * Compile a `widget` hook SFC (`<template>`, `<script>`, `<style>`) into a Vue 3 component
 * with Workbench `api.ui` primitives auto-registered and wrapped in `createHookErrorBoundary`.
 */
export function compileHookWidget(hook: HookRecord, ctx: HookCompileContext): CompiledWidgetHook {
  assertHookApiVersion(hook);
  const parsed = parseSfc(hook.source);

  if (!parsed.template && !parsed.script) {
    throw new Error(`Widget hook "${ hook.id }" must contain a <template> or <script> block`);
  }

  const state = { unstable: Boolean(hook.unstable) };
  let options: Record<string, unknown> = {};

  if (parsed.script) {
    const exportsObj = evaluateScriptBody(parsed.script, ctx, new Set([hook.id]), state);
    const def = exportsObj.default ?? exportsObj;

    if (!def || typeof def !== 'object') {
      throw new Error(`Widget hook "${ hook.id }" <script> must export a component options object`);
    }
    options = { ...(def as Record<string, unknown>) };
  }

  const uiComponents = ctx.api?.ui && typeof ctx.api.ui === 'object' ? ctx.api.ui : {};
  const existingComponents = options.components && typeof options.components === 'object'
    ? (options.components as Record<string, unknown>)
    : {};

  if (Object.keys(uiComponents).length > 0) {
    options.components = { ...uiComponents, ...existingComponents };
  }

  if (parsed.template) {
    options.render = compileHookTemplate(parsed.template, ctx.vue);
  }

  const scopedCss = parsed.styles.map((css) => scopeHookCss(css, hook.id)).filter(Boolean).join('\n');
  const wrapped = createHookErrorBoundary(options, {
    hookId:  hook.id,
    vue:     ctx.vue,
    onError: ctx.onError,
  });

  return {
    component:    wrapped,
    rawComponent: options,
    scopedCss,
    unstable:     state.unstable,
  };
}
