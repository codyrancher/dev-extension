// Shared validator for Live Hooks Phase 2 (LH2.0; designs/live-hooks/phase2-plan.md §2.1).
//
// Pure ES module with no external dependencies, inlined into dev-api/server.mjs by scripts/gen-dev-api.mjs.
// Every top-level identifier starts with `hooksValidate` or `HOOKS_VALIDATE_` so inlining never collides.
import vmHooksValidate from 'node:vm';
import { hookSourceBlocks, hookSourceTranspile } from '../hooks/hook-source.mjs';
import { isNavYaml, parseNavYaml } from '../hooks/nav-yaml.mjs';

/** Hook kinds accepted (Phase 5 adds `tool`, Conversation Hooks adds `chat`, v1.2 adds `widget`). */
export const HOOKS_VALIDATE_KINDS = ['nav', 'page', 'module', 'tool', 'chat', 'widget'];
/** Chat hook `sigil` grammar: 1..32 lowercase alphanumeric and hyphens starting with a letter. */
export const HOOKS_VALIDATE_SIGIL_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** Maximum length of a hook's one-line description in characters. */
export const HOOKS_VALIDATE_DESC_MAX = 200;
/** Backward-compatible alias for `HOOKS_VALIDATE_DESC_MAX`. */
export const HOOKS_VALIDATE_CHAT_DESC_MAX = HOOKS_VALIDATE_DESC_MAX;
/** Maximum size of a hook's agent-facing context prompt in UTF-8 bytes (4 KiB). */
export const HOOKS_VALIDATE_CONTEXT_MAX = 4096;
/** Backward-compatible alias for `HOOKS_VALIDATE_CONTEXT_MAX`. */
export const HOOKS_VALIDATE_CHAT_CONTEXT_MAX = HOOKS_VALIDATE_CONTEXT_MAX;
/** Maximum combined agent-facing context budget across all active hooks in UTF-8 bytes (16 KiB). */
export const HOOKS_VALIDATE_CONTEXT_BUDGET = 16 * 1024;
/** Backward-compatible alias for `HOOKS_VALIDATE_CONTEXT_BUDGET`. */
export const HOOKS_VALIDATE_CHAT_CONTEXT_BUDGET = HOOKS_VALIDATE_CONTEXT_BUDGET;
/** Maximum size of a hook's optional SKILL.md body in UTF-8 bytes (16 KiB). */
export const HOOKS_VALIDATE_SKILL_MAX = 16 * 1024;
/** Valid `injectContext` modes for hooks. */
export const HOOKS_VALIDATE_INJECT_CONTEXT = Object.freeze(['auto', 'manual']);
/** Tool hook `name` grammar: 1..20 lowercase alphanumeric and hyphens, producing kind `u-<name>`. */
export const HOOKS_VALIDATE_TOOL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,19}$/;
const HOOKS_VALIDATE_TOOL_KEYS = new Set([
  'kind', 'apiVersion', 'name', 'label', 'what', 'scope', 'image', 'command', 'args',
  'env', 'port', 'scheme', 'mounts', 'resources', 'lease', 'ready', 'dataSize', 'fsGroup', 'files',
]);
const HOOKS_VALIDATE_TOOL_SCOPES = new Set(['workspace', 'personal']);
const HOOKS_VALIDATE_TOOL_MOUNTS = new Set(['scratch', 'workspace', 'data']);
/**
 * A personal tool's `data` disk (2026-12-23: a personal tool such as the comms bridge keeps its sign-in across updates):
 * a folder in its person's home on the node, mounted at /data through a static PersistentVolume and its claim
 * (user-tools.mjs userToolDataVolumes), so no StorageClass is needed. Update and pod restarts keep it; Stop and deleting
 * the hook take it, and a Start begins with it empty. A node folder has no size, so `dataSize` is what the disk says it
 * holds, not a limit; the most it may say is `max`.
 */
export const HOOKS_VALIDATE_TOOL_DATA_SIZE = Object.freeze({ default: '1Gi', max: '5Gi' });
/** The data disk's group when the hook names none. It is added to the container's groups, so any user can write. */
export const HOOKS_VALIDATE_TOOL_FS_GROUP_DEFAULT = 1000;
const HOOKS_VALIDATE_TOOL_FS_GROUP_MAX = 2147483647;
const HOOKS_VALIDATE_TOOL_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A file's name is a key of the ConfigMap the files are in, which can be neither `.` nor begin with `..`. */
const HOOKS_VALIDATE_TOOL_FILE_RE = /^(?!\.$|\.\.)[A-Za-z0-9._-]{1,253}$/;
/** The most Linux takes in one argument or one `NAME=value` of a program it starts, in bytes, with the zero that ends it. */
const HOOKS_VALIDATE_TOOL_VALUE_MAX = 128 * 1024;
export const HOOKS_VALIDATE_TOOL_DEFAULT_IMAGES = Object.freeze(['quay.io', 'ghcr.io', 'docker.io/library']);
const HOOKS_VALIDATE_TOOL_DEFAULT_LIMITS = Object.freeze({
  cpu: 2, memory: '4Gi', maxRunning: 2, maxLeaseHours: 8,
});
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

/** Validate a chat hook sigil (`^[a-z][a-z0-9-]{0,31}$`). */
export function hooksValidateSigil(raw) {
  const sigil = String(raw ?? '').trim();

  if (!sigil) {
    return { ok: false, sigil: '', error: 'Chat hooks require a sigil.' };
  }
  if (!HOOKS_VALIDATE_SIGIL_RE.test(sigil)) {
    return { ok: false, sigil, error: `Chat hook sigil "${ sigil.slice(0, 40) }" must match ${ HOOKS_VALIDATE_SIGIL_RE }.` };
  }

  return { ok: true, sigil, error: '' };
}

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
  const errors = [];
  const { template, scripts, styles, unclosed } = hookSourceBlocks(source);

  // Said here, where it is saved: a page of one draws nothing and says nothing.
  if (unclosed) {
    errors.push('The <template> block is never closed.');
  }
  if (template === null && scripts.length === 0) {
    errors.push('Hook source must contain a <template> or <script> block.');
  }
  for (const { attrs } of scripts) {
    if (/\bsetup\b/i.test(attrs)) {
      errors.push('<script setup> is not supported in hooks; use standard Options API or setup() in <script>.');
    }
    if (/\blang\s*=\s*['"]?(?:ts|tsx|typescript)['"]?/i.test(attrs)) {
      errors.push('TypeScript (<script lang="ts">) is not supported in hooks; use plain JavaScript.');
    }
  }
  if (styles.some(({ attrs }) => /\blang\s*=\s*['"]?(?:scss|sass|less|stylus)['"]?/i.test(attrs))) {
    errors.push('CSS preprocessors are not supported in hook <style> blocks; use plain CSS.');
  }

  return {
    ok:       errors.length === 0,
    template: template || '',
    script:   scripts.map((block) => block.body).join('\n'),
    // The tab runs the first script alone.
    runs:     scripts[0]?.body || '',
    style:    styles[0]?.body || '',
    errors,
  };
}

/**
 * Why the tab could not run `script`, with its line in the hook's `source`, or '' when it compiles: the tab's own rewrite,
 * compiled as `new Function` compiles it, and never run.
 */
function hooksValidateCompile(script, source) {
  try {
    vmHooksValidate.compileFunction(hookSourceTranspile(script), ['require', 'module', 'exports'], { filename: 'hook' });

    return '';
  } catch (e) {
    const line = Number(/^hook:(\d+)/.exec(String(e?.stack || ''))?.[1]) || 1;
    const before = source.slice(0, Math.max(0, source.indexOf(script))).split('\n').length - 1;

    return `Line ${ before + line } does not compile, so this hook could not run: ${ e?.message || e }.`;
  }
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
    errors.push(`Hook kind "${ kind }" must be one of: ${ HOOKS_VALIDATE_KINDS.join(', ') }.`);
  }
  const apiCheck = hooksValidateApiVersion(manifest.apiVersion ?? 1);

  if (!apiCheck.ok) {
    errors.push(apiCheck.error);
  }
  let normalizedPath = '';
  const title = String(manifest.title ?? '').trim();
  let chatFields = null;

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
  } else if (kind === 'chat') {
    normalizedPath = '';
    if (!title) {
      errors.push('Chat hooks require a non-empty title.');
    }
    const sigilCheck = hooksValidateSigil(manifest.sigil);

    if (!sigilCheck.ok) {
      errors.push(sigilCheck.error);
    }
    chatFields = { sigil: sigilCheck.sigil };
  } else if (kind === 'widget') {
    normalizedPath = '';
    if (!title) {
      errors.push('Widget hooks require a non-empty title.');
    }
  } else if (kind === 'nav') {
    normalizedPath = '';
  } else if (kind === 'module' || kind === 'tool') {
    normalizedPath = '';
  }
  const description = String(manifest.description ?? '').trim();

  if (description.length > HOOKS_VALIDATE_DESC_MAX) {
    errors.push(`Hook description must be at most ${ HOOKS_VALIDATE_DESC_MAX } characters.`);
  }
  const context = typeof manifest.context === 'string' ? manifest.context : String(manifest.context ?? '');
  const contextBytes = Buffer.byteLength(context, 'utf8');

  if (contextBytes > HOOKS_VALIDATE_CONTEXT_MAX) {
    errors.push(`Hook context is ${ contextBytes } bytes, exceeding the ${ HOOKS_VALIDATE_CONTEXT_MAX }-byte limit.`);
  }
  const skill = typeof manifest.skill === 'string' ? manifest.skill : String(manifest.skill ?? '');
  const skillBytes = Buffer.byteLength(skill, 'utf8');

  if (skillBytes > HOOKS_VALIDATE_SKILL_MAX) {
    errors.push(`Hook skill is ${ skillBytes } bytes, exceeding the ${ HOOKS_VALIDATE_SKILL_MAX }-byte limit.`);
  }
  const rawInject = manifest.injectContext === undefined || manifest.injectContext === null || manifest.injectContext === ''
    ? 'auto'
    : String(manifest.injectContext).trim().toLowerCase();

  if (!HOOKS_VALIDATE_INJECT_CONTEXT.includes(rawInject)) {
    errors.push(`Hook injectContext must be one of: ${ HOOKS_VALIDATE_INJECT_CONTEXT.join(', ') }.`);
  }
  const injectContext = HOOKS_VALIDATE_INJECT_CONTEXT.includes(rawInject) ? rawInject : 'auto';
  const enabled = manifest.enabled === undefined ? true : Boolean(manifest.enabled);

  return {
    ok:     errors.length === 0,
    errors,
    meta:   {
      id:            idCheck.id,
      kind,
      title:         title || (kind === 'nav' ? 'Bar and menu' : idCheck.id),
      path:          normalizedPath,
      apiVersion:    apiCheck.apiVersion,
      enabled,
      description,
      context,
      skill,
      injectContext,
      ...(chatFields || {}),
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

/** Parse a Kubernetes CPU quantity (`"500m"`, `"1"`, `"1.5"`, `2`) into millicores, or `NaN`. */
export function hooksValidateParseCpu(raw) {
  const s = String(raw ?? '').trim();

  if (!s) {
    return NaN;
  }
  const milli = /^(\d+(?:\.\d+)?)m$/.exec(s);

  if (milli) {
    const v = Number(milli[1]);

    return Number.isFinite(v) && v > 0 ? Math.round(v) : NaN;
  }
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const v = Number(s);

    return Number.isFinite(v) && v > 0 ? Math.round(v * 1000) : NaN;
  }

  return NaN;
}

/** Parse a Kubernetes memory quantity (`"512Mi"`, `"2Gi"`, `"1G"`, bytes) into bytes, or `NaN`. */
export function hooksValidateParseMemory(raw) {
  const s = String(raw ?? '').trim();
  const m = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|K|M|G|T)?$/.exec(s);

  if (!m) {
    return NaN;
  }
  const n = Number(m[1]);

  if (!Number.isFinite(n) || n <= 0) {
    return NaN;
  }
  const mult = {
    '': 1,
    Ki: 1024,
    Mi: 1024 ** 2,
    Gi: 1024 ** 3,
    Ti: 1024 ** 4,
    K:  1000,
    M:  1000 ** 2,
    G:  1000 ** 3,
    T:  1000 ** 4,
  }[m[2] || ''];

  return mult ? Math.round(n * mult) : NaN;
}

/** Check whether `image` matches an allowed registry/repository prefix on a path boundary (`D4`). */
export function hooksValidateImageAllowed(image, allowedImages = HOOKS_VALIDATE_TOOL_DEFAULT_IMAGES) {
  const img = String(image ?? '').trim();

  if (!img || /\s/.test(img) || img.includes('..')) {
    return false;
  }
  const list = Array.isArray(allowedImages) ? allowedImages : HOOKS_VALIDATE_TOOL_DEFAULT_IMAGES;

  for (const rawPrefix of list) {
    const prefix = String(rawPrefix || '').trim().replace(/\/+$/, '');

    if (!prefix) {
      continue;
    }
    if (img === prefix || img.startsWith(`${ prefix }/`)) {
      return true;
    }
  }

  return false;
}

/** Split a comma-separated YAML flow collection respecting single/double quotes and nested braces. */
function hooksValidateSplitFlow(inner) {
  const parts = [];
  let cur = '';
  let quote = '';
  let depth = 0;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];

    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        cur += inner[++i];
      } else if (ch === quote) {
        quote = '';
      }
    } else if (ch === '"' || ch === '\'') {
      quote = ch;
      cur += ch;
    } else if (ch === '[' || ch === '{') {
      depth++;
      cur += ch;
    } else if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim() || parts.length > 0) {
    if (cur.trim()) {
      parts.push(cur.trim());
    }
  }

  return parts;
}

/**
 * The text of a YAML `|` block that begins at `lines[from]`, under a key indented by `indent`: its lines as they stand,
 * without the first one's indent and the empty ones at its end. `lines` is how many it takes, `bad` the place in it
 * (from 1) of the first line indented less than its first, which YAML refuses.
 */
function hooksValidateYamlBlock(lines, from, indent) {
  const indentOf = (line) => (line.trim() ? line.length - line.trimStart().length : Infinity);
  const end = lines.findIndex((line, i) => i >= from && indentOf(line) <= indent);
  const block = lines.slice(from, end === -1 ? lines.length : end);
  const own = indentOf(block.find((line) => line.trim()) || '');

  return { lines: block.length, text: block.map((line) => line.slice(own)).join('\n').replace(/\n+$/, ''), bad: block.findIndex((line) => indentOf(line) < own) + 1 };
}

function hooksValidateParseFlowArray(raw) {
  const s = String(raw ?? '').trim();

  if (!s.startsWith('[') || !s.endsWith(']')) {
    return null;
  }
  const inner = s.slice(1, -1).trim();

  if (!inner) {
    return [];
  }

  return hooksValidateSplitFlow(inner).map((item) => hooksValidateParseYamlScalar(item));
}

function hooksValidateParseFlowMap(raw) {
  const s = String(raw ?? '').trim();

  if (!s.startsWith('{') || !s.endsWith('}')) {
    return null;
  }
  const inner = s.slice(1, -1).trim();

  if (!inner) {
    return { ok: true, map: {}, error: '' };
  }
  const map = {};

  for (const part of hooksValidateSplitFlow(inner)) {
    const idx = part.indexOf(':');

    if (idx <= 0) {
      return { ok: false, map, error: `Invalid map entry "${ part }".` };
    }
    const k = String(hooksValidateParseYamlScalar(part.slice(0, idx))).trim();
    const vRaw = part.slice(idx + 1).trim();

    if (vRaw.startsWith('{') || vRaw.startsWith('[')) {
      return { ok: false, map, error: `Field "${ k }" must be a literal scalar value (nested objects/lists are not allowed).` };
    }
    map[k] = hooksValidateParseYamlScalar(vRaw);
  }

  return { ok: true, map, error: '' };
}

/**
 * What of a container is too long for Linux to start it with, as `{ field, error }`: such a tool is saved, and then ends
 * at every start with "argument list too long". `env` is a pod's list of `{ name, value }`.
 */
export function hooksValidateToolTooLong({ command, args, env } = {}) {
  const items = (key, list) => (list || []).map((value, i) => ({ field: key, said: `Item ${ i + 1 } of "${ key }"`, value, around: 1 }));

  return [
    ...items('command', command),
    ...items('args', args),
    ...(env || []).map(({ name, value }) => ({ field: `env.${ name }`, said: `Field "env.${ name }"`, value, around: name.length + 2 })),
  ].flatMap(({ field, said, value, around }) => {
    const bytes = Buffer.byteLength(String(value ?? ''));
    const most = HOOKS_VALIDATE_TOOL_VALUE_MAX - around;

    return bytes > most ? [{
      field,
      error: `${ said } is too long: ${ bytes.toLocaleString('en-US') } bytes, and the most is ${ most.toLocaleString('en-US') }. Put the text under "files" instead.`,
      card:  `It can't start: “${ field }” is too long. Put its text under “files” and update it.`,
    }] : [];
  });
}

/**
 * Parse and strictly validate a `kind: tool` YAML definition (`T-4`, `D4`, `D5`).
 * Rejects any non-whitelisted field (privileged, hostPath, secret, serviceAccount, etc.),
 * images outside `allowedImages`, resources above `limits`, and out-of-range ports or leases.
 */
export function hooksValidateToolYaml(source, {
  allowedImages = HOOKS_VALIDATE_TOOL_DEFAULT_IMAGES,
  limits = HOOKS_VALIDATE_TOOL_DEFAULT_LIMITS,
} = {}) {
  const effectiveLimits = {
    cpu:           Number(limits?.cpu) > 0 ? Number(limits.cpu) : HOOKS_VALIDATE_TOOL_DEFAULT_LIMITS.cpu,
    memory:        String(limits?.memory || HOOKS_VALIDATE_TOOL_DEFAULT_LIMITS.memory),
    maxRunning:    Number(limits?.maxRunning) > 0 ? Number(limits.maxRunning) : HOOKS_VALIDATE_TOOL_DEFAULT_LIMITS.maxRunning,
    maxLeaseHours: Number(limits?.maxLeaseHours) > 0 ? Number(limits.maxLeaseHours) : HOOKS_VALIDATE_TOOL_DEFAULT_LIMITS.maxLeaseHours,
  };
  const lines = String(source ?? '').split(/\r?\n/);
  const errors = [];
  const fields = {};
  const addErr = (field, msg) => {
    errors.push(msg);
    if (field && !fields[field]) {
      fields[field] = msg;
    }
  };
  const doc = {};
  let activeKey = '';
  let activeIndent = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const raw = hooksValidateStripYamlComment(lines[idx]);

    if (!raw.trim()) {
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();

    if (indent === 0) {
      activeKey = '';
      activeIndent = 0;
      const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);

      if (!m) {
        addErr('yaml', `Line ${ lineNo }: expected a top-level YAML key.`);
        continue;
      }
      const key = m[1];
      const rest = m[2].trim();

      if (!HOOKS_VALIDATE_TOOL_KEYS.has(key)) {
        addErr(key, `Line ${ lineNo }: field "${ key }" is not allowed in a tool hook definition.`);
        activeKey = '__forbidden__';
        continue;
      }
      if (key === 'command' || key === 'args' || key === 'mounts') {
        if (!rest) {
          doc[key] = [];
          activeKey = key;
        } else {
          const arr = hooksValidateParseFlowArray(rest);

          if (!arr) {
            addErr(key, `Line ${ lineNo }: "${ key }" must be a YAML list.`);
          } else {
            doc[key] = arr;
          }
        }
      } else if (key === 'env' || key === 'resources' || key === 'files') {
        if (!rest) {
          doc[key] = {};
          activeKey = key;
        } else {
          const parsed = hooksValidateParseFlowMap(rest);

          if (!parsed) {
            addErr(key, `Line ${ lineNo }: "${ key }" must be a YAML mapping.`);
          } else if (!parsed.ok) {
            addErr(key, `Line ${ lineNo }: invalid "${ key }": ${ parsed.error }`);
          } else {
            doc[key] = parsed.map;
          }
        }
      } else {
        doc[key] = hooksValidateParseYamlScalar(rest);
      }
      continue;
    }

    if (activeKey === '__forbidden__') {
      continue;
    }
    if (!activeKey) {
      addErr('yaml', `Line ${ lineNo }: unexpected indented line.`);
      continue;
    }
    if (activeKey === 'command' || activeKey === 'args' || activeKey === 'mounts') {
      if (!trimmed.startsWith('-')) {
        addErr(activeKey, `Line ${ lineNo }: expected a list item starting with "-" under "${ activeKey }".`);
        continue;
      }
      const itemRaw = trimmed.slice(1).trim();

      if (itemRaw.startsWith('{') || itemRaw.includes(': ')) {
        addErr(activeKey, `Line ${ lineNo }: "${ activeKey }" entries must be plain strings (nested objects are not allowed).`);
        continue;
      }
      doc[activeKey].push(hooksValidateParseYamlScalar(itemRaw));
    } else if (activeKey === 'env' || activeKey === 'resources' || activeKey === 'files') {
      if (activeIndent && indent > activeIndent) {
        addErr(activeKey, `Line ${ lineNo }: nested objects under "${ activeKey }" (such as secret/valueFrom) are not allowed.`);
        continue;
      }
      if (!activeIndent) {
        activeIndent = indent;
      }
      const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(trimmed);

      if (!kv) {
        addErr(activeKey, `Line ${ lineNo }: expected "key: value" under "${ activeKey }".`);
        continue;
      }
      const subKey = kv[1];
      const subRest = kv[2].trim();

      if (activeKey === 'files' && /^\|-?$/.test(subRest)) {
        const block = hooksValidateYamlBlock(lines, idx + 1, indent);

        idx += block.lines;
        doc.files[subKey] = subRest === '|' && block.text ? `${ block.text }\n` : block.text;
        if (block.bad) {
          addErr(`files.${ subKey }`, `Line ${ lineNo + block.bad }: the text of "files.${ subKey }" is indented less than its first line.`);
        }
        continue;
      }
      if (subRest.startsWith('{') || subRest.startsWith('[')) {
        addErr(`${ activeKey }.${ subKey }`, `Line ${ lineNo }: "${ activeKey }.${ subKey }" must be a literal scalar value.`);
        continue;
      }
      if (subRest === '' && activeKey === 'env') {
        // Could be an empty string or the start of a forbidden nested block; keep empty string, deeper lines caught above.
        doc[activeKey][subKey] = '';
      } else {
        doc[activeKey][subKey] = hooksValidateParseYamlScalar(subRest);
      }
    }
  }

  if (doc.kind !== undefined && String(doc.kind) !== 'tool') {
    addErr('kind', `Tool YAML "kind" must be "tool", got "${ doc.kind }".`);
  }
  const apiCheck = hooksValidateApiVersion(doc.apiVersion ?? 1);

  if (!apiCheck.ok) {
    addErr('apiVersion', apiCheck.error);
  }
  const name = String(doc.name ?? '').trim();

  if (!name || !HOOKS_VALIDATE_TOOL_NAME_RE.test(name)) {
    addErr('name', `Field "name" is required and must match ${ HOOKS_VALIDATE_TOOL_NAME_RE } (max 20 characters).`);
  }
  const label = String(doc.label ?? '').trim();

  if (!label || label.length > 80) {
    addErr('label', 'Field "label" is required and must be 1..80 characters.');
  }
  const what = String(doc.what ?? '').trim();

  if (what.length > 240) {
    addErr('what', 'Field "what" must be at most 240 characters.');
  }
  const scope = doc.scope === undefined || doc.scope === '' ? 'workspace' : String(doc.scope).trim().toLowerCase();

  if (!HOOKS_VALIDATE_TOOL_SCOPES.has(scope)) {
    addErr('scope', 'Field "scope" must be "workspace" or "personal".');
  }
  const image = String(doc.image ?? '').trim();

  if (!image) {
    addErr('image', 'Field "image" is required.');
  } else if (!hooksValidateImageAllowed(image, allowedImages)) {
    const allowedText = (Array.isArray(allowedImages) ? allowedImages : HOOKS_VALIDATE_TOOL_DEFAULT_IMAGES).join(', ') || '(none)';

    addErr('image', `Field "image" ("${ image }") is not under an allowed prefix (${ allowedText }).`);
  }
  const command = Array.isArray(doc.command) ? doc.command.map((v) => String(v)) : [];
  const args = Array.isArray(doc.args) ? doc.args.map((v) => String(v)) : [];
  const env = {};

  if (doc.env && typeof doc.env === 'object') {
    for (const [k, v] of Object.entries(doc.env)) {
      if (!HOOKS_VALIDATE_TOOL_ENV_KEY_RE.test(k)) {
        addErr(`env.${ k }`, `Field "env.${ k }" has an invalid environment variable name.`);
      } else if (v !== null && typeof v === 'object') {
        addErr(`env.${ k }`, `Field "env.${ k }" must be a literal value (secret references are not allowed).`);
      } else {
        env[k] = String(v ?? '');
      }
    }
  }
  for (const { field, error } of hooksValidateToolTooLong({ command, args, env: Object.entries(env).map(([envName, value]) => ({ name: envName, value })) })) {
    addErr(field, error);
  }
  const files = {};

  for (const [file, text] of Object.entries(doc.files || {})) {
    if (!HOOKS_VALIDATE_TOOL_FILE_RE.test(file)) {
      addErr(`files.${ file }`, `Field "files.${ file }" is not a file name: letters, digits, dots, dashes and underscores, not beginning with two dots.`);
    }
    files[file] = String(text);
  }
  const port = Number(doc.port);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    addErr('port', 'Field "port" must be an integer between 1 and 65535.');
  }
  const scheme = doc.scheme === undefined || doc.scheme === '' ? 'http' : String(doc.scheme).trim().toLowerCase();

  if (scheme !== 'http' && scheme !== 'https') {
    addErr('scheme', 'Field "scheme" must be "http" or "https".');
  }
  const mounts = [];

  if (Array.isArray(doc.mounts)) {
    for (const rawM of doc.mounts) {
      const m = String(rawM || '').trim();

      if (!HOOKS_VALIDATE_TOOL_MOUNTS.has(m)) {
        addErr('mounts', `Field "mounts" entry "${ m }" is not allowed; only "scratch", "workspace" and "data" are permitted.`);
      } else if (!mounts.includes(m)) {
        mounts.push(m);
      }
    }
  }
  if (scope === 'personal' && mounts.includes('workspace')) {
    addErr('mounts', 'Personal tools cannot mount a workspace tree; use scratch or omit mounts.');
  }
  const keepsData = mounts.includes('data');

  if (keepsData && scope !== 'personal') {
    addErr('mounts', 'Only a personal tool (scope: personal) can keep a data disk: a workspace tool\'s disk would go when its lease ends.');
  }
  const dataSize = doc.dataSize === undefined || doc.dataSize === '' ? HOOKS_VALIDATE_TOOL_DATA_SIZE.default : String(doc.dataSize).trim();
  const dataBytes = hooksValidateParseMemory(dataSize);

  if (doc.dataSize !== undefined && !keepsData) {
    addErr('dataSize', 'Field "dataSize" is the size of the data disk: add data to mounts, or leave dataSize out.');
  } else if (!Number.isFinite(dataBytes)) {
    addErr('dataSize', `Field "dataSize" ("${ dataSize }") is not a size, such as 1Gi.`);
  } else if (dataBytes > hooksValidateParseMemory(HOOKS_VALIDATE_TOOL_DATA_SIZE.max)) {
    addErr('dataSize', `Field "dataSize" ("${ dataSize }") is more than the ${ HOOKS_VALIDATE_TOOL_DATA_SIZE.max } a data disk can have.`);
  }
  const fsGroup = doc.fsGroup === undefined || doc.fsGroup === '' ? HOOKS_VALIDATE_TOOL_FS_GROUP_DEFAULT : Number(doc.fsGroup);

  if (doc.fsGroup !== undefined && !keepsData) {
    addErr('fsGroup', 'Field "fsGroup" is the data disk\'s group: add data to mounts, or leave fsGroup out.');
  } else if (!Number.isInteger(fsGroup) || fsGroup < 1 || fsGroup > HOOKS_VALIDATE_TOOL_FS_GROUP_MAX) {
    addErr('fsGroup', `Field "fsGroup" must be a group id between 1 and ${ HOOKS_VALIDATE_TOOL_FS_GROUP_MAX }.`);
  }
  const rawRes = doc.resources && typeof doc.resources === 'object' ? doc.resources : {};

  for (const rk of Object.keys(rawRes)) {
    if (rk !== 'cpu' && rk !== 'memory') {
      addErr(`resources.${ rk }`, `Field "resources.${ rk }" is not allowed; only "cpu" and "memory" are permitted.`);
    }
  }
  const cpuRaw = rawRes.cpu !== undefined && rawRes.cpu !== '' ? String(rawRes.cpu).trim() : '500m';
  const memRaw = rawRes.memory !== undefined && rawRes.memory !== '' ? String(rawRes.memory).trim() : '512Mi';
  const cpuMilli = hooksValidateParseCpu(cpuRaw);
  const maxCpuMilli = hooksValidateParseCpu(effectiveLimits.cpu);

  if (!Number.isFinite(cpuMilli)) {
    addErr('resources.cpu', `Field "resources.cpu" ("${ cpuRaw }") is not a valid CPU quantity.`);
  } else if (Number.isFinite(maxCpuMilli) && cpuMilli > maxCpuMilli) {
    addErr('resources.cpu', `Field "resources.cpu" ("${ cpuRaw }") exceeds the cluster ceiling of ${ effectiveLimits.cpu } CPU.`);
  }
  const memBytes = hooksValidateParseMemory(memRaw);
  const maxMemBytes = hooksValidateParseMemory(effectiveLimits.memory);

  if (!Number.isFinite(memBytes)) {
    addErr('resources.memory', `Field "resources.memory" ("${ memRaw }") is not a valid memory quantity.`);
  } else if (Number.isFinite(maxMemBytes) && memBytes > maxMemBytes) {
    addErr('resources.memory', `Field "resources.memory" ("${ memRaw }") exceeds the cluster ceiling of ${ effectiveLimits.memory }.`);
  }
  const maxLeaseMin = Math.max(5, Math.round(effectiveLimits.maxLeaseHours * 60));
  const lease = doc.lease === undefined || doc.lease === '' ? Math.min(90, maxLeaseMin) : Number(doc.lease);

  if (!Number.isInteger(lease) || lease < 5 || lease > maxLeaseMin) {
    addErr('lease', `Field "lease" must be an integer between 5 and ${ maxLeaseMin } minutes.`);
  }
  const ready = doc.ready === undefined || doc.ready === '' ? '' : String(doc.ready).trim();

  if (ready && (!ready.startsWith('/') || /\s/.test(ready))) {
    addErr('ready', 'Field "ready" must be a path starting with "/" and containing no whitespace.');
  }

  return {
    ok:     errors.length === 0,
    errors,
    fields,
    spec:   {
      kind:       'tool',
      apiVersion: apiCheck.apiVersion,
      name,
      toolKind:   name ? `u-${ name }` : '',
      label,
      what,
      scope:      HOOKS_VALIDATE_TOOL_SCOPES.has(scope) ? scope : 'workspace',
      image,
      command,
      args,
      env,
      files,
      port:       Number.isInteger(port) ? port : 0,
      scheme,
      mounts,
      data:       keepsData ? { size: dataSize, fsGroup } : null,
      resources:  { cpu: cpuRaw, memory: memRaw },
      lease:      Number.isInteger(lease) ? lease : 90,
      ready,
    },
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
  sigil = '',
  description = '',
  context = '',
  skill = '',
  injectContext = undefined,
  source = '',
  apiVersion = 1,
  enabled = true,
  existingTotalBytes = 0,
  previousBytes = 0,
  existingSigils = null,
  toolPolicy = null,
} = {}) {
  const manifestCheck = hooksValidateManifest({
    id, kind, title, path, sigil, description, context, skill, injectContext, apiVersion, enabled,
  });
  const errors = [...manifestCheck.errors];
  const srcText = typeof source === 'string' ? source : '';

  if (manifestCheck.meta?.kind === 'chat' && manifestCheck.meta.enabled !== false && manifestCheck.meta.sigil && existingSigils) {
    const taken = existingSigils instanceof Set ? existingSigils : new Set(existingSigils);

    if (taken.has(manifestCheck.meta.sigil)) {
      errors.push(`Sigil "${ manifestCheck.meta.sigil }" is already used by another enabled chat hook.`);
    }
  }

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
  let scriptToRun = srcText;
  let navFormat = '';
  let toolFields = null;
  let toolSpec = null;

  if (manifestCheck.meta?.kind === 'page' || manifestCheck.meta?.kind === 'chat' || manifestCheck.meta?.kind === 'widget') {
    const sfc = hooksValidateSfc(srcText);

    if (!sfc.ok) {
      errors.push(...sfc.errors);
    }
    scriptToScan = sfc.script;
    scriptToRun = sfc.ok ? sfc.runs : '';
  } else if (manifestCheck.meta?.kind === 'nav' && isNavYaml(srcText)) {
    errors.push(...parseNavYaml(srcText).errors.map((e) => e.message));
    navFormat = 'list';
    scriptToScan = '';
  } else if (manifestCheck.meta?.kind === 'nav') {
    navFormat = 'code';
  } else if (manifestCheck.meta?.kind === 'tool') {
    const toolCheck = hooksValidateToolYaml(srcText, toolPolicy || {});

    if (!toolCheck.ok) {
      errors.push(...toolCheck.errors);
    }
    toolFields = toolCheck.fields;
    toolSpec = toolCheck.spec;
    scriptToScan = '';
  }
  if (scriptToScan) {
    const imports = hooksValidateImports(scriptToScan);

    if (!imports.ok) {
      errors.push(...imports.errors);
    }
    unstable = imports.unstable;
    const broken = hooksValidateCompile(scriptToRun, srcText);

    if (broken) {
      errors.push(broken);
    }
  }

  return {
    ok:     errors.length === 0,
    errors,
    ...(toolFields ? { fields: toolFields } : {}),
    ...(toolSpec ? { toolSpec } : {}),
    meta:   manifestCheck.meta ? {
      ...manifestCheck.meta,
      ...(toolSpec ? {
        title:    toolSpec.label || manifestCheck.meta.title,
        toolName: toolSpec.name,
        toolKind: toolSpec.toolKind,
        image:    toolSpec.image,
        port:     toolSpec.port,
        scheme:   toolSpec.scheme,
        what:     toolSpec.what,
        scope:    toolSpec.scope || 'workspace',
      } : {}),
      unstable,
      bytes,
      ...(navFormat ? { format: navFormat } : {}),
    } : null,
  };
}
