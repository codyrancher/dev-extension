// Shared validator for Live Hooks Phase 2 (LH2.0; designs/live-hooks/phase2-plan.md §2.1).
//
// Pure ES module with no external dependencies, inlined into dev-api/server.mjs by scripts/gen-dev-api.mjs.
// Every top-level identifier starts with `hooksValidate` or `HOOKS_VALIDATE_` so inlining never collides.

/** Hook kinds accepted in Phase 2 (`tool` is reserved for Phase 5). */
export const HOOKS_VALIDATE_KINDS = ['nav', 'page', 'module'];
/** Hook id grammar: DNS-label-compatible, 1..63 lowercase alphanumeric and hyphens. */
export const HOOKS_VALIDATE_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Normalized page route path grammar: lowercase segments with optional `:param`. */
export const HOOKS_VALIDATE_PATH_RE = /^[a-z0-9:_-]+(?:\/[a-z0-9:_-]+)*$/;
/** Protected route prefixes that no page hook may shadow (P-5). */
export const HOOKS_VALIDATE_PROTECTED_PATHS = ['hooks', 'setup'];
/** Maximum single hook source size in bytes (256 KiB). */
export const HOOKS_VALIDATE_MAX_FILE_BYTES = 256 * 1024;
/** Maximum combined hook source size per user in bytes (900 KiB). */
export const HOOKS_VALIDATE_MAX_TOTAL_BYTES = 900 * 1024;
/** Supported hook API major version (U-4). */
export const HOOKS_VALIDATE_API_MAJOR = 1;
/** Local module import pattern: `./<id>` with optional `.js` suffix. */
const HOOKS_VALIDATE_LOCAL_IMPORT_RE = /^\.\/([a-z0-9][a-z0-9-]{0,62})(?:\.js)?$/;
/** Unstable internal import prefix (`@workbench/hooks/unstable/<path>`, A-4). */
const HOOKS_VALIDATE_UNSTABLE_PREFIX = '@workbench/hooks/unstable/';

/** Validate a hook id (`[a-z0-9][a-z0-9-]{0,62}`). */
export function hooksValidateId(raw) {
  const id = String(raw ?? '').trim();

  if (!id) {
    return { ok: false, id: '', error: 'Hook id is required.' };
  }
  if (!HOOKS_VALIDATE_ID_RE.test(id)) {
    return { ok: false, id, error: `Hook id "${ id.slice(0, 64) }" must match ${ HOOKS_VALIDATE_ID_RE }.` };
  }

  return { ok: true, id, error: '' };
}

/** Normalize and validate a page hook path, rejecting protected paths (`hooks`, `setup`, P-5). */
export function hooksValidatePath(raw) {
  const trimmed = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '');

  if (!trimmed) {
    return { ok: false, path: '', error: 'Page hook path is required.' };
  }
  if (trimmed.includes('..') || trimmed.includes('//') || !HOOKS_VALIDATE_PATH_RE.test(trimmed)) {
    return { ok: false, path: trimmed, error: `Page hook path "${ trimmed.slice(0, 80) }" is not a valid route path.` };
  }
  const first = trimmed.split('/')[0];

  if (HOOKS_VALIDATE_PROTECTED_PATHS.includes(first)) {
    return { ok: false, path: trimmed, error: `Path "${ trimmed }" is protected and cannot be replaced by a hook.` };
  }

  return { ok: true, path: trimmed, error: '' };
}

/** Parse major version from `apiVersion` (`1`, `'1'`, `'1.0'`). Returns `{ ok, major, apiVersion, error }`. */
export function hooksValidateApiVersion(raw = 1) {
  const text = String(raw ?? 1).trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);

  if (!m) {
    return { ok: false, major: 0, apiVersion: text, error: `Invalid apiVersion "${ text }"; expected ${ HOOKS_VALIDATE_API_MAJOR }.` };
  }
  const major = Number(m[1]);

  if (major !== HOOKS_VALIDATE_API_MAJOR) {
    return { ok: false, major, apiVersion: text, error: `Unsupported apiVersion ${ text }; this Workbench supports apiVersion ${ HOOKS_VALIDATE_API_MAJOR }.` };
  }

  return { ok: true, major, apiVersion: major, error: '' };
}

/** Strip JS comments before scanning import/require specifiers. */
function hooksValidateStripComments(code) {
  return String(code || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1 ');
}

/**
 * Check all `import` and `require` specifiers in JS source against the Phase 2 allowlist:
 * `vue`, `@workbench/hooks`, `@workbench/hooks/unstable/<path>`, and `./<module>`.
 */
export function hooksValidateImports(code) {
  const cleaned = hooksValidateStripComments(code);
  const specifiers = [];
  const patterns = [
    /\bimport\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+[\s\S]*?\s+from\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];

  for (const re of patterns) {
    for (const m of cleaned.matchAll(re)) {
      if (m[1]) {
        specifiers.push(m[1]);
      }
    }
  }
  const unique = [...new Set(specifiers)];
  const errors = [];
  let unstable = false;

  for (const spec of unique) {
    if (spec === 'vue' || spec === '@workbench/hooks') {
      continue;
    }
    if (spec.startsWith(HOOKS_VALIDATE_UNSTABLE_PREFIX)) {
      const rest = spec.slice(HOOKS_VALIDATE_UNSTABLE_PREFIX.length);

      if (!rest || rest.includes('..') || rest.startsWith('/')) {
        errors.push(`Invalid unstable import "${ spec }".`);
      } else {
        unstable = true;
      }
      continue;
    }
    if (HOOKS_VALIDATE_LOCAL_IMPORT_RE.test(spec)) {
      continue;
    }
    errors.push(`Import "${ spec }" is not allowed in hooks; use vue, @workbench/hooks, @workbench/hooks/unstable/<path>, or ./<module>.`);
  }

  return { ok: errors.length === 0, imports: unique, unstable, errors };
}

/**
 * Parse a Vue SFC (`page` hook) into `<template>`, `<script>`, and `<style>` blocks,
 * rejecting `<script setup>` and TypeScript (`lang="ts"` / `lang="typescript"`).
 */
export function hooksValidateSfc(source) {
  const text = String(source ?? '');
  const errors = [];
  const templateMatch = /<template\b([^>]*)>([\s\S]*?)<\/template>/i.exec(text);
  const scriptMatches = [...text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const styleMatch = /<style\b([^>]*)>([\s\S]*?)<\/style>/i.exec(text);

  if (!templateMatch && scriptMatches.length === 0) {
    errors.push('Page hook source must contain a <template> or <script> block.');
  }
  for (const m of scriptMatches) {
    const attrs = m[1] || '';

    if (/\bsetup\b/i.test(attrs)) {
      errors.push('<script setup> is not supported in hooks; use standard Options API or setup() in <script>.');
    }
    if (/\blang\s*=\s*['"]?(?:ts|tsx|typescript)['"]?/i.test(attrs)) {
      errors.push('TypeScript (<script lang="ts">) is not supported in hooks; use plain JavaScript.');
    }
  }
  if (styleMatch && /\blang\s*=\s*['"]?(?:scss|sass|less|stylus)['"]?/i.test(styleMatch[1] || '')) {
    errors.push('CSS preprocessors are not supported in hook <style> blocks; use plain CSS.');
  }

  return {
    ok:       errors.length === 0,
    template: templateMatch ? templateMatch[2] : '',
    script:   scriptMatches.map((m) => m[2]).join('\n'),
    style:    styleMatch ? styleMatch[2] : '',
    errors,
  };
}

/** Validate a hook manifest object (`{ id, kind, title, path, apiVersion, enabled }`). */
export function hooksValidateManifest(manifest) {
  const errors = [];

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, errors: ['Hook manifest must be an object.'], meta: null };
  }
  const idCheck = hooksValidateId(manifest.id);

  if (!idCheck.ok) {
    errors.push(idCheck.error);
  }
  const kind = String(manifest.kind ?? '').trim();

  if (!HOOKS_VALIDATE_KINDS.includes(kind)) {
    errors.push(kind === 'tool'
      ? 'Hook kind "tool" is reserved for a later phase; Phase 2 supports nav, page, and module.'
      : `Hook kind "${ kind }" must be one of: ${ HOOKS_VALIDATE_KINDS.join(', ') }.`);
  }
  const apiCheck = hooksValidateApiVersion(manifest.apiVersion ?? 1);

  if (!apiCheck.ok) {
    errors.push(apiCheck.error);
  }
  let normalizedPath = '';
  const title = String(manifest.title ?? '').trim();

  if (kind === 'page') {
    if (!title) {
      errors.push('Page hooks require a non-empty title.');
    }
    const pathCheck = hooksValidatePath(manifest.path);

    if (!pathCheck.ok) {
      errors.push(pathCheck.error);
    } else {
      normalizedPath = pathCheck.path;
    }
  } else if (kind === 'nav') {
    normalizedPath = '';
  } else if (kind === 'module') {
    normalizedPath = '';
  }
  const enabled = manifest.enabled === undefined ? true : Boolean(manifest.enabled);

  return {
    ok:     errors.length === 0,
    errors,
    meta:   {
      id:         idCheck.id,
      kind,
      title:      title || (kind === 'nav' ? 'Bar and menu' : idCheck.id),
      path:       normalizedPath,
      apiVersion: apiCheck.apiVersion,
      enabled,
    },
  };
}

/**
 * Full validation for a hook write (`PUT /me/hooks/:id`).
 * Checks manifest, size limits (per-file and per-user total), SFC blocks, and allowed imports.
 */
export function hooksValidateHook({
  id,
  kind,
  title = '',
  path = '',
  source = '',
  apiVersion = 1,
  enabled = true,
  existingTotalBytes = 0,
  previousBytes = 0,
} = {}) {
  const manifestCheck = hooksValidateManifest({
    id, kind, title, path, apiVersion, enabled,
  });
  const errors = [...manifestCheck.errors];
  const srcText = typeof source === 'string' ? source : '';

  if (!srcText.trim()) {
    errors.push('Hook source must not be empty.');
  }
  const bytes = Buffer.byteLength(srcText, 'utf8');

  if (bytes > HOOKS_VALIDATE_MAX_FILE_BYTES) {
    errors.push(`Hook source is ${ bytes } bytes, exceeding the ${ HOOKS_VALIDATE_MAX_FILE_BYTES }-byte per-hook limit.`);
  }
  const projectedTotal = Math.max(0, Number(existingTotalBytes) || 0) - Math.max(0, Number(previousBytes) || 0) + bytes;

  if (projectedTotal > HOOKS_VALIDATE_MAX_TOTAL_BYTES) {
    errors.push(`Total hook size (${ projectedTotal } bytes) exceeds the ${ HOOKS_VALIDATE_MAX_TOTAL_BYTES }-byte per-user limit.`);
  }
  let unstable = false;
  let scriptToScan = srcText;

  if (manifestCheck.meta?.kind === 'page') {
    const sfc = hooksValidateSfc(srcText);

    if (!sfc.ok) {
      errors.push(...sfc.errors);
    }
    scriptToScan = sfc.script;
  }
  if (scriptToScan) {
    const imports = hooksValidateImports(scriptToScan);

    if (!imports.ok) {
      errors.push(...imports.errors);
    }
    unstable = imports.unstable;
  }

  return {
    ok:     errors.length === 0,
    errors,
    meta:   manifestCheck.meta ? {
      ...manifestCheck.meta,
      unstable,
      bytes,
    } : null,
  };
}
