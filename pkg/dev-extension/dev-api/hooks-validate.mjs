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
/** Workbench menu entries that must always stay visible (N-2, N-7). */
export const HOOKS_VALIDATE_KEPT_MENU_IDS = Object.freeze(['hooks', 'live', 'back-to-rancher']);
const HOOKS_VALIDATE_NAV_TOP_KEYS = new Set(['kind', 'apiVersion', 'bar', 'menu']);
const HOOKS_VALIDATE_NAV_ENTRY_KEYS = new Set(['id', 'label', 'to', 'visible', 'hidden', 'order', 'divider']);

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

/** Strip an unquoted `# ...` comment from a YAML line. */
function hooksValidateStripYamlComment(line) {
  let quote = '';

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (quote) {
      if (ch === '\\' && quote === '"') {
        i++;
      } else if (ch === quote) {
        quote = '';
      }
    } else if (ch === '"' || ch === '\'') {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }

  return line;
}

/** Parse a scalar YAML value (quoted string, boolean, finite number, or plain string). */
function hooksValidateParseYamlScalar(raw) {
  const s = String(raw ?? '').trim();

  if (!s) {
    return '';
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith('\'') && s.endsWith('\'') && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, '\'');
  }
  if (s === 'true') {
    return true;
  }
  if (s === 'false') {
    return false;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    return Number(s);
  }

  return s;
}

/** Return true when `nav` hook source uses the YAML list form rather than JS code form (N-7). */
export function hooksValidateIsNavYaml(source) {
  const lines = String(source ?? '').split(/\r?\n/);

  for (const raw of lines) {
    const line = hooksValidateStripYamlComment(raw).trim();

    if (!line) {
      continue;
    }
    if (/^(?:export|import|function|const|let|var|return)\b/.test(line) || line.startsWith('//') || line.startsWith('/*')) {
      return false;
    }
    if (/^(?:kind|apiVersion|bar|menu)\s*:/.test(line)) {
      return true;
    }

    return false;
  }

  return false;
}

/** Validate a `to` target in a `nav` YAML entry: Workbench path or `https://` URL. */
function hooksValidateNavTarget(to) {
  const s = String(to ?? '').trim();

  if (!s) {
    return false;
  }
  if (s.startsWith('https://')) {
    return s.length > 'https://'.length && !/\s/.test(s);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    return false;
  }
  const clean = s.replace(/^\/+|\/+$/g, '');

  return Boolean(clean) && !clean.includes('..') && !clean.includes('//') && HOOKS_VALIDATE_PATH_RE.test(clean);
}

/**
 * Parse and validate a `nav` YAML list-form hook (N-7).
 * Supports top-level `kind`, `apiVersion`, `bar`, and `menu` sections with entries containing
 * `id`, `label`, `to`, `visible`, `hidden`, `order`, and `divider`, and rejects hiding `KEPT_MENU_IDS`.
 */
export function hooksValidateNavYaml(source) {
  const lines = String(source ?? '').split(/\r?\n/);
  const errors = [];
  const sections = { bar: null, menu: null };
  let kind = 'nav';
  let apiVersion = HOOKS_VALIDATE_API_MAJOR;
  let activeSection = '';
  let currentEntry = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const raw = hooksValidateStripYamlComment(lines[idx]);

    if (!raw.trim()) {
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();

    if (indent === 0) {
      const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);

      if (!m) {
        errors.push(`Line ${ lineNo }: expected a top-level YAML key (kind, apiVersion, bar, or menu).`);
        continue;
      }
      const key = m[1];
      const rest = m[2].trim();

      if (!HOOKS_VALIDATE_NAV_TOP_KEYS.has(key)) {
        errors.push(`Line ${ lineNo }: unknown top-level key "${ key }" in nav YAML.`);
        activeSection = '';
        currentEntry = null;
        continue;
      }
      if (key === 'kind') {
        const val = String(hooksValidateParseYamlScalar(rest));

        if (val !== 'nav') {
          errors.push(`Line ${ lineNo }: nav YAML "kind" must be "nav", got "${ val }".`);
        }
        kind = val;
        activeSection = '';
        currentEntry = null;
      } else if (key === 'apiVersion') {
        const apiCheck = hooksValidateApiVersion(hooksValidateParseYamlScalar(rest));

        if (!apiCheck.ok) {
          errors.push(`Line ${ lineNo }: ${ apiCheck.error }`);
        } else {
          apiVersion = apiCheck.apiVersion;
        }
        activeSection = '';
        currentEntry = null;
      } else {
        if (rest && rest !== '[]') {
          errors.push(`Line ${ lineNo }: "${ key }" must be a YAML list of entries.`);
        }
        sections[key] = [];
        activeSection = key;
        currentEntry = null;
      }
      continue;
    }

    if (!activeSection) {
      errors.push(`Line ${ lineNo }: unexpected indented line outside "bar" or "menu".`);
      continue;
    }
    if (trimmed.startsWith('-')) {
      const afterDash = trimmed.slice(1).trim();
      const entry = { _line: lineNo };

      sections[activeSection].push(entry);
      currentEntry = entry;
      if (afterDash) {
        const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(afterDash);

        if (!kv) {
          errors.push(`Line ${ lineNo }: expected "key: value" in ${ activeSection } list item.`);
        } else if (!HOOKS_VALIDATE_NAV_ENTRY_KEYS.has(kv[1])) {
          errors.push(`Line ${ lineNo }: unknown entry field "${ kv[1] }" in ${ activeSection }.`);
        } else {
          entry[kv[1]] = hooksValidateParseYamlScalar(kv[2]);
        }
      }
      continue;
    }

    if (!currentEntry) {
      errors.push(`Line ${ lineNo }: expected a list item starting with "-" under "${ activeSection }".`);
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);

    if (!kv) {
      errors.push(`Line ${ lineNo }: expected "key: value" inside ${ activeSection } entry.`);
      continue;
    }
    if (!HOOKS_VALIDATE_NAV_ENTRY_KEYS.has(kv[1])) {
      errors.push(`Line ${ lineNo }: unknown entry field "${ kv[1] }" in ${ activeSection }.`);
      continue;
    }
    currentEntry[kv[1]] = hooksValidateParseYamlScalar(kv[2]);
  }

  if (sections.bar === null && sections.menu === null) {
    errors.push('Nav YAML list must define a "bar" or "menu" section.');
  }

  const normalized = { bar: [], menu: [] };

  for (const secName of ['bar', 'menu']) {
    const rawList = sections[secName];

    if (!rawList) {
      continue;
    }
    const seenIds = new Set();

    for (const rawEntry of rawList) {
      const lineNo = rawEntry._line;
      const isDivider = rawEntry.divider === true;

      if (rawEntry.divider !== undefined && typeof rawEntry.divider !== 'boolean') {
        errors.push(`Line ${ lineNo }: "divider" in ${ secName } must be true or false.`);
      }
      if (!isDivider) {
        const idCheck = hooksValidateId(rawEntry.id);

        if (!idCheck.ok) {
          errors.push(`Line ${ lineNo }: ${ secName } entry requires a valid "id" (${ idCheck.error }).`);
        } else if (seenIds.has(idCheck.id)) {
          errors.push(`Line ${ lineNo }: duplicate id "${ idCheck.id }" in ${ secName }.`);
        } else {
          seenIds.add(idCheck.id);
        }
      } else if (rawEntry.id !== undefined) {
        const idCheck = hooksValidateId(rawEntry.id);

        if (!idCheck.ok) {
          errors.push(`Line ${ lineNo }: ${ secName } divider id is invalid (${ idCheck.error }).`);
        } else if (seenIds.has(idCheck.id)) {
          errors.push(`Line ${ lineNo }: duplicate id "${ idCheck.id }" in ${ secName }.`);
        } else {
          seenIds.add(idCheck.id);
        }
      }
      if (rawEntry.label !== undefined && (typeof rawEntry.label !== 'string' || !rawEntry.label.trim())) {
        errors.push(`Line ${ lineNo }: "label" in ${ secName } must be a non-empty string.`);
      }
      if (rawEntry.to !== undefined && (typeof rawEntry.to !== 'string' || !hooksValidateNavTarget(rawEntry.to))) {
        errors.push(`Line ${ lineNo }: "to" in ${ secName } must be a valid Workbench path or https:// URL.`);
      }
      if (rawEntry.visible !== undefined && typeof rawEntry.visible !== 'boolean') {
        errors.push(`Line ${ lineNo }: "visible" in ${ secName } must be true or false.`);
      }
      if (rawEntry.hidden !== undefined && typeof rawEntry.hidden !== 'boolean') {
        errors.push(`Line ${ lineNo }: "hidden" in ${ secName } must be true or false.`);
      }
      if (rawEntry.order !== undefined && (typeof rawEntry.order !== 'number' || !Number.isFinite(rawEntry.order))) {
        errors.push(`Line ${ lineNo }: "order" in ${ secName } must be a number.`);
      }
      const hidden = rawEntry.hidden === true || rawEntry.visible === false;

      if (secName === 'menu' && typeof rawEntry.id === 'string' && HOOKS_VALIDATE_KEPT_MENU_IDS.includes(rawEntry.id) && hidden) {
        errors.push(`Line ${ lineNo }: kept menu entry "${ rawEntry.id }" cannot be hidden.`);
      }

      const cleanEntry = {};

      if (rawEntry.id !== undefined) {
        cleanEntry.id = String(rawEntry.id);
      }
      if (rawEntry.label !== undefined) {
        cleanEntry.label = String(rawEntry.label);
      }
      if (rawEntry.to !== undefined) {
        cleanEntry.to = String(rawEntry.to);
      }
      if (rawEntry.visible !== undefined) {
        cleanEntry.visible = rawEntry.visible;
      }
      if (rawEntry.hidden !== undefined) {
        cleanEntry.hidden = rawEntry.hidden;
      }
      if (rawEntry.order !== undefined) {
        cleanEntry.order = rawEntry.order;
      }
      if (rawEntry.divider !== undefined) {
        cleanEntry.divider = rawEntry.divider;
      }
      normalized[secName].push(cleanEntry);
    }
  }

  return {
    ok:         errors.length === 0,
    format:     'list',
    kind,
    apiVersion,
    bar:        sections.bar ? normalized.bar : null,
    menu:       sections.menu ? normalized.menu : null,
    errors,
  };
}

/**
 * Full validation for a hook write (`PUT /me/hooks/:id`).
 * Checks manifest, size limits (per-file and per-user total), SFC blocks, nav YAML list form, and allowed imports.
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
  let navFormat = '';

  if (manifestCheck.meta?.kind === 'page') {
    const sfc = hooksValidateSfc(srcText);

    if (!sfc.ok) {
      errors.push(...sfc.errors);
    }
    scriptToScan = sfc.script;
  } else if (manifestCheck.meta?.kind === 'nav' && hooksValidateIsNavYaml(srcText)) {
    const navYaml = hooksValidateNavYaml(srcText);

    if (!navYaml.ok) {
      errors.push(...navYaml.errors);
    }
    navFormat = 'list';
    scriptToScan = '';
  } else if (manifestCheck.meta?.kind === 'nav') {
    navFormat = 'code';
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
      ...(navFormat ? { format: navFormat } : {}),
    } : null,
  };
}
