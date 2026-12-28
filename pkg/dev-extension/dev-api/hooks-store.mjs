// Live Hooks Phase 2 storage, versioning, status, rate-limiting, and workspace mirror (LH2.1, LH2.2).
//
// Each hook is persisted as a ConfigMap `hook-<id>` in the admin's private namespace `dev-u-<uid>`
// labeled `dev.rancher.io/kind=hook` and `dev.rancher.io/hook-id=<id>`. Runtime status is NEVER
// stored in the ConfigMap so reporting status never triggers ConfigMap watches.
// Version history (last 10 + last-working.json beyond 10), status.json, storage.json, HOOKS.md,
// and work/ mirrors live under `<home>/hooks/`.
//
// Inlined into dev-api/server.mjs by scripts/gen-dev-api.mjs, so every top-level identifier starts
// with `hooksStore` or `HOOKS_STORE_`.
import pathHooks from 'node:path';
import { artifactFs } from './artifacts.mjs';
import { isNavYaml } from '../hooks/nav-yaml.mjs';
import { personIdNamespace } from '../person-id.mjs';
import {
  HOOKS_VALIDATE_CONTEXT_BUDGET, hooksValidateId, hooksValidateHook,
} from './hooks-validate.mjs';
import { hooksGuideMarkdown } from './hooks-guide.mjs';
import { PERSON_RECORD_MOUNTS } from './person-record.mjs';

const fsHooks = artifactFs(PERSON_RECORD_MOUNTS.users);

/**
 * An administrator's hold on one hook. `enabled` is false for as long as it is held, which is all every reader needs, and
 * `ownEnabled` keeps the person's own switch meanwhile, so lifting the hold never turns on what they had turned off.
 */
const HOOKS_STORE_HOLD_FIELDS = ['adminDisabled', 'adminDisabledBy', 'adminDisabledById', 'adminDisabledReason', 'adminDisabledAt', 'ownEnabled'];

/** Why a tool hook may not run now, in words for a 403, or '' when it may: held with all of its person's, held alone, or off. */
export function hooksStoreToolHookOff(meta, adminState) {
  const title = String(meta?.title || meta?.toolKind || meta?.id || 'this tool');
  const why = (reason) => String(reason || '').trim() || 'no reason given';

  if (adminState?.allDisabled) {
    return `An administrator turned off all of your hooks: ${ why(adminState.reason) }`;
  }
  if (meta?.adminDisabled) {
    return `An administrator turned off "${ title }": ${ why(meta.adminDisabledReason) }`;
  }

  return meta?.enabled === false ? `Tool hook "${ title }" is turned off.` : '';
}

/** Label key/value marking a hook ConfigMap in `dev-u-<uid>`. */
export const HOOKS_STORE_KIND_LABEL = 'dev.rancher.io/kind';
export const HOOKS_STORE_KIND_VALUE = 'hook';
export const HOOKS_STORE_ADMIN_KIND_VALUE = 'hooks-admin';
export const HOOKS_STORE_ADMIN_CM_NAME = 'hooks-admin';
export const HOOKS_STORE_MAX_NOTICES = 30;
export const HOOKS_STORE_ID_LABEL = 'dev.rancher.io/hook-id';
export const HOOKS_STORE_HOOK_KIND_LABEL = 'dev.rancher.io/hook-kind';
export const HOOKS_STORE_SIGIL_ANNOTATION = 'dev.rancher.io/hook-sigil';
/** ConfigMap name prefix: `hook-<id>`. */
export const HOOKS_STORE_CM_PREFIX = 'hook-';
/** Maximum recent versions retained per hook (last-working.json is kept beyond this, F-8). */
export const HOOKS_STORE_MAX_VERSIONS = 10;
/** Per-person write rate limit (S-10): 60 writes per 60 seconds. */
export const HOOKS_STORE_RATE_LIMIT = 60;
export const HOOKS_STORE_RATE_WINDOW_MS = 60_000;
/** Per-hook KV storage cap in bytes (64 KiB). */
export const HOOKS_STORE_STORAGE_MAX_BYTES = 64 * 1024;
/** Valid runtime status states reported by the browser tab. */
const HOOKS_STORE_STATUS_STATES = new Set(['ok', 'mounted', 'failed', 'runtime-error', 'disabled', 'unknown']);
/** Allowed origins recorded on hook versions so the Versions modal can show who saved each version. */
export const HOOKS_STORE_SAVED_BY = Object.freeze(['editor', 'agent', 'cli', 'restore']);

function hooksStoreResolveSavedBy(body, caller) {
  const explicit = String(body?.savedBy || '').trim().toLowerCase();

  if (HOOKS_STORE_SAVED_BY.includes(explicit)) {
    return explicit;
  }
  if (body?.restoredFrom) {
    return 'restore';
  }
  const fromCaller = String(caller?.savedBy || caller?.class || caller?.callerClass || caller?.source || '').trim().toLowerCase();

  if (HOOKS_STORE_SAVED_BY.includes(fromCaller)) {
    return fromCaller;
  }
  if (fromCaller === 'browser' || fromCaller === 'user') {
    return 'editor';
  }

  return 'editor';
}

function hooksStoreFail(status, message, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

/** Enforce authenticated Workbench caller with a private namespace `dev-u-<uid>` (Phase 4). */
export function hooksStoreRequireCaller(caller) {
  if (!caller || !String(caller.userId || '').trim()) {
    throw hooksStoreFail(401, 'Authentication is required for hooks.');
  }
  const userId = String(caller.userId).trim();
  const namespace = personIdNamespace(userId);

  if (!namespace) {
    throw hooksStoreFail(400, 'Caller has no private namespace for hooks.');
  }

  return {
    admin:     caller.admin === true,
    userId,
    owner:     String(caller.owner || userId),
    name:      String(caller.displayName || caller.name || caller.username || caller.owner || userId),
    namespace,
  };
}

/** Enforce administrator caller for admin-only per-person hook controls. */
export function hooksStoreRequireAdmin(caller) {
  if (!caller || caller.admin !== true) {
    throw hooksStoreFail(403, 'Administrator access is required.');
  }

  return hooksStoreRequireCaller(caller);
}

/** Sliding-window per-person write rate limiter (S-10: 60 writes/min -> 429). */
export function hooksStoreRateLimiter({
  limit = HOOKS_STORE_RATE_LIMIT,
  windowMs = HOOKS_STORE_RATE_WINDOW_MS,
  now = () => Date.now(),
} = {}) {
  const buckets = new Map();

  return {
    check(owner) {
      const key = String(owner || '');
      const t = now();
      const cutoff = t - windowMs;
      const list = (buckets.get(key) || []).filter((ts) => ts > cutoff);

      if (list.length >= limit) {
        const retryAfterSec = Math.max(1, Math.ceil((list[0] + windowMs - t) / 1000));

        buckets.set(key, list);
        throw hooksStoreFail(429, `Hook write rate limit exceeded (${ limit } writes per minute). Try again in ${ retryAfterSec }s.`, { retryAfterSec });
      }
      list.push(t);
      buckets.set(key, list);

      return { remaining: limit - list.length };
    },
    reset() {
      buckets.clear();
    },
  };
}

/** ConfigMap name for hook `id`. */
export function hooksStoreConfigMapName(id) {
  return `${ HOOKS_STORE_CM_PREFIX }${ id }`;
}

/** Build the Kubernetes ConfigMap body for a hook (never includes runtime status). */
export function hooksStoreConfigMapBody({
  namespace, id, source, meta,
}) {
  return {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   {
      namespace,
      name:   hooksStoreConfigMapName(id),
      labels: {
        [HOOKS_STORE_KIND_LABEL]:      HOOKS_STORE_KIND_VALUE,
        [HOOKS_STORE_ID_LABEL]:        id,
        [HOOKS_STORE_HOOK_KIND_LABEL]: String(meta?.kind || 'page'),
        'app.kubernetes.io/managed-by': 'dev-api',
      },
      ...(meta?.kind === 'chat' && meta?.sigil ? {
        annotations: { [HOOKS_STORE_SIGIL_ANNOTATION]: String(meta.sigil) },
      } : {}),
    },
    data: {
      source:      String(source ?? ''),
      'meta.json': JSON.stringify(meta),
    },
  };
}

/** Parse a hook ConfigMap back into `{ id, source, meta }`, or null if malformed. */
export function hooksStoreParseConfigMap(cm) {
  if (!cm || cm.metadata?.labels?.[HOOKS_STORE_KIND_LABEL] !== HOOKS_STORE_KIND_VALUE) {
    return null;
  }
  const id = String(cm.metadata?.labels?.[HOOKS_STORE_ID_LABEL] || '');
  const idCheck = hooksValidateId(id);

  if (!idCheck.ok || cm.metadata?.name !== hooksStoreConfigMapName(idCheck.id)) {
    return null;
  }
  let meta = null;

  try {
    meta = JSON.parse(String(cm.data?.['meta.json'] || '{}'));
  } catch {
    meta = {};
  }
  const source = String(cm.data?.source ?? '');
  const kind = String(meta?.kind || cm.metadata?.labels?.[HOOKS_STORE_HOOK_KIND_LABEL] || 'page');
  const sigil = String(meta?.sigil || cm.metadata?.annotations?.[HOOKS_STORE_SIGIL_ANNOTATION] || '');

  return {
    id:     idCheck.id,
    source,
    meta:   {
      id:         idCheck.id,
      kind,
      title:      String(meta?.title || idCheck.id),
      path:       String(meta?.path || ''),
      version:    Number(meta?.version) || 1,
      enabled:    meta?.enabled !== false,
      unstable:   Boolean(meta?.unstable),
      apiVersion: Number(meta?.apiVersion) || 1,
      updatedAt:  String(meta?.updatedAt || ''),
      updatedBy:  String(meta?.updatedBy || ''),
      ...(meta?.savedBy ? { savedBy: String(meta.savedBy) } : {}),
      ...(meta?.format ? { format: String(meta.format) } : {}),
      ...(meta?.restoredFrom ? { restoredFrom: Number(meta.restoredFrom) } : {}),
      ...(kind === 'chat' ? { sigil } : {}),
      description:   String(meta?.description || ''),
      context:       String(meta?.context || ''),
      skill:         String(meta?.skill || ''),
      injectContext: meta?.injectContext === 'manual' ? 'manual' : 'auto',
      ...(meta?.toolName ? { toolName: String(meta.toolName) } : {}),
      ...(meta?.toolKind ? { toolKind: String(meta.toolKind) } : {}),
      ...(meta?.image ? { image: String(meta.image) } : {}),
      ...(meta?.port ? { port: Number(meta.port) } : {}),
      ...(meta?.scheme ? { scheme: String(meta.scheme) } : {}),
      ...(meta?.what ? { what: String(meta.what) } : {}),
      ...(meta?.scope ? { scope: meta.scope === 'personal' ? 'personal' : 'workspace' } : {}),
      ...(meta?.adminDisabled ? {
        adminDisabled:       true,
        ...(typeof meta.ownEnabled === 'boolean' ? { ownEnabled: meta.ownEnabled } : {}),
        adminDisabledBy:     String(meta.adminDisabledBy || ''),
        adminDisabledById:   String(meta.adminDisabledById || ''),
        adminDisabledReason: String(meta.adminDisabledReason || ''),
        adminDisabledAt:     String(meta.adminDisabledAt || ''),
      } : {}),
    },
  };
}

function hooksStoreReadJson(file, fallback = null) {
  try {
    return JSON.parse(fsHooks.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function hooksStoreWriteTextSafe(file, text) {
  try {
    fsHooks.mkdirSync(pathHooks.dirname(file), { recursive: true });
    const tmp = `${ file }.${ process.pid }.tmp`;

    fsHooks.writeFileSync(tmp, text, 'utf8');
    fsHooks.renameSync(tmp, file);

    return true;
  } catch (e) {
    if (e?.code === 'EROFS' || e?.code === 'EACCES' || e?.code === 'EPERM') {
      return false;
    }
    throw e;
  }
}

function hooksStoreUnlinkSafe(file) {
  try {
    fsHooks.unlinkSync(file);

    return true;
  } catch (e) {
    if (e?.code === 'ENOENT' || e?.code === 'EROFS' || e?.code === 'EACCES' || e?.code === 'EPERM') {
      return false;
    }
    throw e;
  }
}

function hooksStoreRmDirSafe(dir) {
  try {
    fsHooks.rmSync(dir, { recursive: true, force: true });

    return true;
  } catch (e) {
    if (e?.code === 'ENOENT' || e?.code === 'EROFS' || e?.code === 'EACCES' || e?.code === 'EPERM') {
      return false;
    }
    throw e;
  }
}

const HOOKS_STORE_SKILL_DIR_RE = /^hook-[a-z0-9][a-z0-9-]{0,62}$/;

/** Build normalized SKILL.md with valid YAML frontmatter for an active hook skill. */
function hooksStoreSkillMarkdown(id, title, description, rawSkill) {
  const descRaw = String(description || title || `Workbench hook ${ id }`).replace(/[\r\n]+/g, ' ').trim() || `Workbench hook ${ id }`;
  let body = String(rawSkill || '').replace(/^\uFEFF/, '');
  const fm = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(body);

  if (fm) {
    body = body.slice(fm[0].length);
  }
  body = body.trim();

  return `---\nname: hook-${ id }\ndescription: ${ JSON.stringify(descRaw) }\n---\n\n${ body }\n`;
}

/**
 * Build deterministic agent-facing markdown context for enabled `auto` hooks across all 5 kinds.
 * Falls back to a compact index when the combined markdown exceeds `budget` (default 16 KiB).
 */
export function hooksStoreBuildContext(hooks, { budget = HOOKS_VALIDATE_CONTEXT_BUDGET } = {}) {
  const maxBytes = Math.max(256, Number(budget) || HOOKS_VALIDATE_CONTEXT_BUDGET);
  const rawEntries = (Array.isArray(hooks) ? hooks : [])
    .map((h) => {
      const m = h?.meta || h || {};
      const skill = String(m.skill || '').trim();

      return {
        id:            String(h?.id || m.id || ''),
        kind:          String(m.kind || ''),
        sigil:         String(m.sigil || ''),
        path:          String(m.path || ''),
        toolKind:      String(m.toolKind || ''),
        title:         String(m.title || h?.id || m.sigil || ''),
        description:   String(m.description || '').trim(),
        context:       String(m.context || '').trim(),
        hasSkill:      Boolean(skill),
        enabled:       m.enabled !== false,
        adminDisabled: Boolean(m.adminDisabled),
        injectContext: m.injectContext === 'manual' ? 'manual' : 'auto',
      };
    })
    .filter((h) => {
      if (!h.enabled || h.adminDisabled || h.injectContext !== 'auto') {
        return false;
      }
      if (h.kind === 'chat') {
        return Boolean(h.sigil);
      }

      return Boolean(h.id && (h.context || h.hasSkill));
    })
    .sort((a, b) => {
      const aChat = a.kind === 'chat' ? 0 : 1;
      const bChat = b.kind === 'chat' ? 0 : 1;

      if (aChat !== bChat) {
        return aChat - bChat;
      }
      if (aChat === 0) {
        return a.sigil < b.sigil ? -1 : a.sigil > b.sigil ? 1 : 0;
      }
      if (a.kind !== b.kind) {
        return a.kind < b.kind ? -1 : 1;
      }

      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  const entries = rawEntries.map(({
    id, kind, sigil, title, description, context, hasSkill,
  }) => ({
    id, kind, sigil, title, description, context, hasSkill,
  }));

  if (!rawEntries.length) {
    return {
      version:   1,
      count:     0,
      truncated: false,
      bytes:     0,
      budget:    maxBytes,
      markdown:  '',
      hooks:     [],
    };
  }

  const hasChat = rawEntries.some((h) => h.kind === 'chat');
  const hasAnySkill = rawEntries.some((h) => h.hasSkill);
  const introParts = [];

  if (hasChat) {
    introParts.push('For chat hooks, emit fenced code blocks with `workbench:<sigil>` and a JSON payload to render interactive UI in the user\'s chat view. Only emit a sigil when relevant.');
  }
  if (hasAnySkill) {
    introParts.push('Hooks with detailed instructions are installed as auto-discovered skills (`hook-<id>`).');
  }
  if (!introParts.length) {
    introParts.push('The user has enabled the following Workbench hooks with agent instructions.');
  }
  const header = ['# Active Workbench Hooks', '', introParts.join(' ')];

  const fullParts = [...header];

  for (const h of rawEntries) {
    if (h.kind === 'chat') {
      fullParts.push('', `## \`workbench:${ h.sigil }\` — ${ h.title }`);
    } else {
      const extra = h.kind === 'page' && h.path
        ? `, \`/${ h.path.replace(/^\/+/, '') }\``
        : (h.kind === 'tool' && h.toolKind ? `, \`${ h.toolKind }\`` : '');

      fullParts.push('', `## ${ h.title } (\`${ h.kind }\`: \`${ h.id }\`${ extra })`);
    }
    if (h.description) {
      fullParts.push(h.description);
    }
    if (h.context) {
      fullParts.push('', h.context);
    }
    if (h.hasSkill) {
      fullParts.push('', `Full instructions are installed as skill \`hook-${ h.id }\`.`);
    }
  }
  const fullMarkdown = `${ fullParts.join('\n') }\n`;
  const fullBytes = Buffer.byteLength(fullMarkdown, 'utf8');

  if (fullBytes <= maxBytes) {
    return {
      version:   1,
      count:     entries.length,
      truncated: false,
      bytes:     fullBytes,
      budget:    maxBytes,
      markdown:  fullMarkdown,
      hooks:     entries,
    };
  }

  const compactHeader = [
    ...header,
    '',
    'Full hook instructions exceeded the context budget; run `hooks context <id|sigil>` for details.',
    '',
  ];
  const compactLines = [...compactHeader];

  for (const h of rawEntries) {
    const desc = h.description ? `: ${ h.description }` : '';
    const skillNote = h.hasSkill ? `, skill \`hook-${ h.id }\`` : '';
    const line = h.kind === 'chat'
      ? `- \`workbench:${ h.sigil }\` — ${ h.title }${ desc } (run \`hooks context ${ h.sigil }\` for schema${ skillNote })`
      : `- ${ h.title } (\`${ h.kind }\`: \`${ h.id }\`)${ desc } (run \`hooks context ${ h.id }\`${ skillNote })`;
    const candidate = `${ [...compactLines, line].join('\n') }\n`;

    if (Buffer.byteLength(candidate, 'utf8') > maxBytes) {
      break;
    }
    compactLines.push(line);
  }
  const compactMarkdown = `${ compactLines.join('\n') }\n`;

  return {
    version:   1,
    count:     entries.length,
    truncated: true,
    bytes:     Buffer.byteLength(compactMarkdown, 'utf8'),
    budget:    maxBytes,
    markdown:  compactMarkdown,
    hooks:     entries,
  };
}

function hooksStoreMirrorFilename(id, kind, source = '') {
  if (kind === 'page' || kind === 'chat' || kind === 'widget') {
    return `${ id }.vue`;
  }
  if (kind === 'tool' || (kind === 'nav' && isNavYaml(source))) {
    return `${ id }.yaml`;
  }

  return `${ id }.js`;
}

/**
 * Create a Live Hooks store backed by Kubernetes ConfigMaps in `dev-u-<uid>` and local
 * version history / status / mirror files under `hooksRootFor(person)`.
 */
export function hooksStoreCreate({
  k8s,
  hooksRootFor,
  ensureNamespace = null,
  toolPolicy = null,
  onToolDeleted = null,
  onToolHeld = null,
  runningToolsForUser = null,
  isHooksEnabled = null,
  now = () => Date.now(),
  rateLimit = HOOKS_STORE_RATE_LIMIT,
  rateWindowMs = HOOKS_STORE_RATE_WINDOW_MS,
} = {}) {
  const limiter = hooksStoreRateLimiter({ limit: rateLimit, windowMs: rateWindowMs, now });
  let noticeSeq = 0;

  function rootDir(person) {
    const dir = typeof hooksRootFor === 'function' ? hooksRootFor(person) : '';

    return dir ? String(dir) : '';
  }

  function hookDir(person, id) {
    const root = rootDir(person);

    return root ? pathHooks.join(root, id) : '';
  }

  /** How a hook last ran in a tab, which reports a failure and never a success: null once a newer version replaced it. */
  function readStatus(person, id, version) {
    const dir = hookDir(person, id);
    const status = dir ? hooksStoreReadJson(pathHooks.join(dir, 'status.json'), null) : null;

    return status?.version && Number(status.version) < Number(version) ? null : status;
  }

  function readVersions(person, id) {
    const dir = hookDir(person, id);

    if (!dir) {
      return [];
    }
    let files = [];

    try {
      files = fsHooks.readdirSync(dir).filter((f) => /^v\d+\.json$/.test(f));
    } catch {
      files = [];
    }
    const items = files
      .map((f) => hooksStoreReadJson(pathHooks.join(dir, f), null))
      .filter((v) => v && Number.isInteger(v.version))
      .sort((a, b) => b.version - a.version);
    const lastWorking = hooksStoreReadJson(pathHooks.join(dir, 'last-working.json'), null);
    const seen = new Set(items.map((v) => v.version));

    if (lastWorking && Number.isInteger(lastWorking.version)) {
      if (seen.has(lastWorking.version)) {
        for (const item of items) {
          if (item.version === lastWorking.version) {
            item.lastWorking = true;
          }
        }
      } else {
        items.push({ ...lastWorking, lastWorking: true });
      }
    }

    return items;
  }

  function saveVersion(person, id, entry) {
    const dir = hookDir(person, id);

    if (!dir) {
      return;
    }
    hooksStoreWriteTextSafe(pathHooks.join(dir, `v${ entry.version }.json`), `${ JSON.stringify(entry, null, 2) }\n`);
    try {
      const files = fsHooks.readdirSync(dir)
        .filter((f) => /^v\d+\.json$/.test(f))
        .map((f) => ({ file: f, version: Number(f.slice(1, -5)) }))
        .sort((a, b) => b.version - a.version);

      for (const old of files.slice(HOOKS_STORE_MAX_VERSIONS)) {
        try {
          fsHooks.unlinkSync(pathHooks.join(dir, old.file));
        } catch {}
      }
    } catch {}
  }

  function mirrorWrite(person, id, kind, source) {
    const root = rootDir(person);

    if (!root) {
      return;
    }
    const guide = hooksGuideMarkdown();

    hooksStoreWriteTextSafe(pathHooks.join(root, 'HOOKS.md'), guide);
    hooksStoreWriteTextSafe(pathHooks.join(root, 'work', 'HOOKS.md'), guide);
    const workDir = pathHooks.join(root, 'work');

    // Clean any alternate extension if kind or nav format changed between page, yaml, and js.
    const targetName = hooksStoreMirrorFilename(id, kind, source);

    for (const ext of ['.vue', '.js', '.yaml']) {
      const candidate = pathHooks.join(workDir, `${ id }${ ext }`);

      if (pathHooks.basename(candidate) !== targetName) {
        try {
          fsHooks.unlinkSync(candidate);
        } catch {}
      }
    }
    hooksStoreWriteTextSafe(pathHooks.join(workDir, targetName), String(source ?? ''));
  }

  function mirrorRemove(person, id) {
    const root = rootDir(person);

    if (!root) {
      return;
    }
    for (const ext of ['.vue', '.js', '.yaml']) {
      try {
        fsHooks.unlinkSync(pathHooks.join(root, 'work', `${ id }${ ext }`));
      } catch {}
    }
  }

  function agentHookTargets(root) {
    const homeDir = pathHooks.dirname(root);
    const ruleFiles = [
      pathHooks.join(root, 'HOOKS-CONTEXT.md'),
      pathHooks.join(root, 'CONVERSATION-HOOKS.md'),
      pathHooks.join(homeDir, '.claude', 'rules', 'workbench-hooks.md'),
      pathHooks.join(homeDir, '.agents', 'rules', 'workbench-hooks.md'),
    ];
    const legacyRuleFiles = [
      pathHooks.join(homeDir, '.claude', 'rules', 'workbench-conversation-hooks.md'),
      pathHooks.join(homeDir, '.agents', 'rules', 'workbench-conversation-hooks.md'),
    ];
    const skillRoots = [
      pathHooks.join(homeDir, '.claude', 'skills'),
      pathHooks.join(homeDir, '.agents', 'skills'),
    ];
    const dotHome = pathHooks.join(homeDir, '.home');

    try {
      if (fsHooks.existsSync(dotHome)) {
        ruleFiles.push(
          pathHooks.join(dotHome, '.claude', 'rules', 'workbench-hooks.md'),
          pathHooks.join(dotHome, '.agents', 'rules', 'workbench-hooks.md'),
        );
        legacyRuleFiles.push(
          pathHooks.join(dotHome, '.claude', 'rules', 'workbench-conversation-hooks.md'),
          pathHooks.join(dotHome, '.agents', 'rules', 'workbench-conversation-hooks.md'),
        );
        skillRoots.push(
          pathHooks.join(dotHome, '.claude', 'skills'),
          pathHooks.join(dotHome, '.agents', 'skills'),
        );
      }
    } catch {}

    return { ruleFiles, legacyRuleFiles, skillRoots };
  }

  function pruneSkillDirs(skillRoots, activeNames) {
    for (const skillRoot of skillRoots) {
      let entries = [];

      try {
        entries = fsHooks.readdirSync(skillRoot, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && HOOKS_STORE_SKILL_DIR_RE.test(entry.name) && !activeNames.has(entry.name)) {
          hooksStoreRmDirSafe(pathHooks.join(skillRoot, entry.name));
        }
      }
    }
  }

  async function syncAgentHooks(person, { items = null, adminOff = null } = {}) {
    const root = rootDir(person);

    if (!root) {
      return;
    }
    const { ruleFiles, legacyRuleFiles, skillRoots } = agentHookTargets(root);

    for (const legacy of legacyRuleFiles) {
      hooksStoreUnlinkSafe(legacy);
    }
    let enabled = true;

    if (typeof isHooksEnabled === 'function') {
      enabled = Boolean(await Promise.resolve(isHooksEnabled()).catch(() => true));
    }
    const ns = person.namespace || personIdNamespace(person.userId);
    let allDisabled = adminOff;

    if (allDisabled === null && ns) {
      allDisabled = (await readAdminState(ns).catch(() => ({ state: emptyAdminState() }))).state.allDisabled;
    }
    if (!enabled || allDisabled) {
      for (const file of ruleFiles) {
        hooksStoreUnlinkSafe(file);
      }
      pruneSkillDirs(skillRoots, new Set());

      return;
    }
    const list = Array.isArray(items) ? items : (ns ? await listConfigMaps(ns).catch(() => []) : []);
    const ctx = hooksStoreBuildContext(list);

    if (ctx.count > 0 && ctx.markdown) {
      for (const file of ruleFiles) {
        hooksStoreWriteTextSafe(file, ctx.markdown);
      }
    } else {
      for (const file of ruleFiles) {
        hooksStoreUnlinkSafe(file);
      }
    }

    const activeSkillNames = new Set();

    for (const item of list) {
      const m = item?.meta || item || {};
      const id = String(item?.id || m.id || '');
      const rawSkill = String(m.skill || '').trim();

      if (!id || !rawSkill || m.enabled === false || m.adminDisabled || m.injectContext === 'manual') {
        continue;
      }
      const dirName = `hook-${ id }`;

      activeSkillNames.add(dirName);
      const skillDoc = hooksStoreSkillMarkdown(id, m.title, m.description, m.skill);

      for (const skillRoot of skillRoots) {
        hooksStoreWriteTextSafe(pathHooks.join(skillRoot, dirName, 'SKILL.md'), skillDoc);
      }
    }
    pruneSkillDirs(skillRoots, activeSkillNames);
  }

  async function listConfigMaps(namespace) {
    const selector = encodeURIComponent(`${ HOOKS_STORE_KIND_LABEL }=${ HOOKS_STORE_KIND_VALUE }`);
    const res = await k8s(`/api/v1/namespaces/${ namespace }/configmaps?labelSelector=${ selector }`)
      .catch((e) => (e?.status === 404 ? { items: [] } : Promise.reject(e)));

    return (res?.items || []).map(hooksStoreParseConfigMap).filter(Boolean);
  }

  /** The other chat hook answering to `sigil` now, or undefined: one sigil opens one hook. */
  async function sigilHolder(namespace, id, sigil) {
    return (await listConfigMaps(namespace)).find((h) => h.id !== id && h.meta?.kind === 'chat' && h.meta?.enabled !== false && !h.meta?.adminDisabled && h.meta?.sigil === sigil);
  }

  async function getConfigMap(namespace, id) {
    const cm = await k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ hooksStoreConfigMapName(id) }`)
      .catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

    return cm ? { raw: cm, parsed: hooksStoreParseConfigMap(cm) } : null;
  }

  function emptyAdminState() {
    return {
      allDisabled: false, by: '', byId: '', reason: '', at: '', notices: [],
    };
  }

  async function readAdminState(namespace) {
    const cm = await k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ HOOKS_STORE_ADMIN_CM_NAME }`)
      .catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

    if (!cm) {
      return { raw: null, state: emptyAdminState() };
    }
    let parsed = null;

    try {
      parsed = JSON.parse(String(cm.data?.['state.json'] || '{}'));
    } catch {
      parsed = {};
    }

    return {
      raw:   cm,
      state: {
        allDisabled: Boolean(parsed?.allDisabled),
        by:          String(parsed?.by || ''),
        byId:        String(parsed?.byId || ''),
        reason:      String(parsed?.reason || ''),
        at:          String(parsed?.at || ''),
        notices:     Array.isArray(parsed?.notices) ? parsed.notices.slice(0, HOOKS_STORE_MAX_NOTICES) : [],
      },
    };
  }

  async function writeAdminState(namespace, targetUserId, state, prevRaw) {
    const next = {
      allDisabled: Boolean(state?.allDisabled),
      by:          String(state?.by || ''),
      byId:        String(state?.byId || ''),
      reason:      String(state?.reason || ''),
      at:          String(state?.at || ''),
      notices:     Array.isArray(state?.notices) ? state.notices.slice(0, HOOKS_STORE_MAX_NOTICES) : [],
    };
    const cmBody = {
      apiVersion: 'v1',
      kind:       'ConfigMap',
      metadata:   {
        namespace,
        name:   HOOKS_STORE_ADMIN_CM_NAME,
        labels: {
          [HOOKS_STORE_KIND_LABEL]:       HOOKS_STORE_ADMIN_KIND_VALUE,
          'app.kubernetes.io/managed-by': 'dev-api',
        },
      },
      data: { 'state.json': JSON.stringify(next) },
    };
    const base = `/api/v1/namespaces/${ namespace }/configmaps`;

    if (prevRaw) {
      await k8s(`${ base }/${ HOOKS_STORE_ADMIN_CM_NAME }`, {
        method: 'PUT',
        body:   JSON.stringify({
          ...cmBody,
          metadata: { ...cmBody.metadata, resourceVersion: prevRaw.metadata?.resourceVersion },
        }),
      });
    } else {
      await k8s(base, { method: 'POST', body: JSON.stringify(cmBody) });
    }
    const root = rootDir({ userId: targetUserId });

    if (root) {
      hooksStoreWriteTextSafe(pathHooks.join(root, 'admin-state.json'), `${ JSON.stringify(next, null, 2) }\n`);
    }

    return next;
  }

  /**
   * Tell a person what an administrator did (`said`: who, to whom, why, when) with a notice, writing `state` beside it.
   * What it is about is done by now, so a write somebody else got in before (a notice dismissed) is made again.
   */
  async function adminNotice({ actor, target, reason, at }, about, state = {}, tries = 3) {
    const { state: held, raw } = await readAdminState(target.namespace);
    const notice = {
      id: `hn-${ Date.parse(at) }-${ ++noticeSeq }`, ...about, by: actor.name, byId: actor.userId, reason, at,
    };

    try {
      await writeAdminState(target.namespace, target.userId, { ...held, ...state, notices: [notice, ...held.notices] }, raw);
    } catch (e) {
      if (e?.status !== 409 || tries <= 1) {
        throw e;
      }

      return adminNotice({ actor, target, reason, at }, about, state, tries - 1);
    }

    return notice;
  }

  function adminAudit(audit, { actor, target, reason, at }, action, resource) {
    if (typeof audit === 'function') {
      audit({ actor: actor.userId, targetOwner: target.userId, action, resource, reason, at });
    }
  }

  function requireTarget(rawUserId) {
    const userId = String(rawUserId || '').trim();
    const namespace = personIdNamespace(userId);

    if (!userId || !namespace) {
      throw hooksStoreFail(400, 'A valid person userId is required.');
    }

    return { userId, namespace };
  }

  function requireReason(reason) {
    const clean = String(reason || '').trim();

    if (!clean) {
      throw hooksStoreFail(400, 'A reason is required.');
    }

    return clean.slice(0, 500);
  }

  return {
    limiter,

    async list(caller) {
      const person = hooksStoreRequireCaller(caller);
      const [items, adminDoc] = await Promise.all([
        listConfigMaps(person.namespace),
        readAdminState(person.namespace),
      ]);
      let totalBytes = 0;
      const hooks = items
        .map((item) => {
          const bytes = Buffer.byteLength(item.source, 'utf8');

          totalBytes += bytes;

          return {
            ...item.meta,
            id:     item.id,
            source: item.source,
            meta:   item.meta,
            bytes,
            status: readStatus(person, item.id, item.meta.version),
          };
        })
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const adminOff = adminDoc.state.allDisabled ? {
        allDisabled: true,
        by:          adminDoc.state.by,
        byId:        adminDoc.state.byId,
        reason:      adminDoc.state.reason,
        at:          adminDoc.state.at,
      } : null;

      return {
        hooks,
        totalBytes,
        adminOff,
        notices: adminDoc.state.notices,
      };
    },

    async get(caller, rawId) {
      const person = hooksStoreRequireCaller(caller);
      const idCheck = hooksValidateId(rawId);

      if (!idCheck.ok) {
        throw hooksStoreFail(400, idCheck.error);
      }
      const hit = await getConfigMap(person.namespace, idCheck.id);

      if (!hit?.parsed) {
        throw hooksStoreFail(404, `Hook "${ idCheck.id }" was not found.`);
      }

      return {
        ...hit.parsed.meta,
        id:       hit.parsed.id,
        source:   hit.parsed.source,
        meta:     hit.parsed.meta,
        status:   readStatus(person, hit.parsed.id, hit.parsed.meta.version),
        versions: readVersions(person, hit.parsed.id).map((v) => ({
          version:     v.version,
          savedAt:     v.savedAt || '',
          savedBy:     v.savedBy || v.meta?.savedBy || (v.meta?.restoredFrom ? 'restore' : 'editor'),
          lastWorking: Boolean(v.lastWorking),
          title:       v.meta?.title || '',
          kind:        v.meta?.kind || '',
        })),
      };
    },

    async put(caller, rawId, body = {}) {
      const person = hooksStoreRequireCaller(caller);

      limiter.check(person.owner);
      const idCheck = hooksValidateId(rawId);

      if (!idCheck.ok) {
        throw hooksStoreFail(400, idCheck.error);
      }
      if (typeof ensureNamespace === 'function') {
        await ensureNamespace(person);
      }
      const existingList = await listConfigMaps(person.namespace);
      const existingTotalBytes = existingList.reduce((sum, h) => sum + Buffer.byteLength(h.source, 'utf8'), 0);
      const prevHit = await getConfigMap(person.namespace, idCheck.id);
      const prevMeta = prevHit?.parsed?.meta || null;
      const previousBytes = prevHit?.parsed ? Buffer.byteLength(prevHit.parsed.source, 'utf8') : 0;
      const lockedOff = prevMeta?.adminDisabled === true;
      const effectiveKind = String(body.kind ?? prevMeta?.kind ?? '').trim();
      let resolvedToolPolicy = null;

      if (effectiveKind === 'tool') {
        resolvedToolPolicy = typeof toolPolicy === 'function' ? await toolPolicy(person) : (toolPolicy || null);
        if (!prevHit?.raw && resolvedToolPolicy && resolvedToolPolicy.allowed === false) {
          throw hooksStoreFail(403, resolvedToolPolicy.reason || 'An administrator has not allowed you to add tools.');
        }
      }

      const existingSigils = existingList
        .filter((h) => h.id !== idCheck.id && h.meta?.kind === 'chat' && h.meta?.enabled !== false && !h.meta?.adminDisabled && h.meta?.sigil)
        .map((h) => h.meta.sigil);

      const checked = hooksValidateHook({
        id:                 idCheck.id,
        kind:               body.kind ?? prevMeta?.kind,
        title:              body.title ?? prevMeta?.title ?? '',
        path:               body.path ?? prevMeta?.path ?? '',
        sigil:              body.sigil ?? prevMeta?.sigil ?? '',
        description:        body.description ?? prevMeta?.description ?? '',
        context:            body.context ?? prevMeta?.context ?? '',
        skill:              body.skill ?? prevMeta?.skill ?? '',
        injectContext:      body.injectContext ?? prevMeta?.injectContext,
        source:             body.source,
        apiVersion:         body.apiVersion ?? 1,
        enabled:            lockedOff ? false : (body.enabled ?? prevMeta?.enabled ?? true),
        existingTotalBytes,
        previousBytes,
        existingSigils,
        toolPolicy:         resolvedToolPolicy,
      });

      if (!checked.ok) {
        throw hooksStoreFail(effectiveKind === 'tool' ? 422 : 400, checked.errors[0], {
          errors: checked.errors,
          ...(checked.fields ? { fields: checked.fields } : {}),
        });
      }
      const version = (prevMeta?.version || 0) + 1;
      const updatedAt = new Date(now()).toISOString();
      const savedBy = hooksStoreResolveSavedBy(body, caller);
      const meta = {
        id:         idCheck.id,
        kind:       checked.meta.kind,
        title:      checked.meta.title,
        path:       checked.meta.path,
        version,
        enabled:    lockedOff ? false : checked.meta.enabled,
        unstable:   checked.meta.unstable,
        apiVersion: checked.meta.apiVersion,
        updatedAt,
        updatedBy:  person.owner,
        savedBy,
        ...(checked.meta.kind === 'chat' ? { sigil: checked.meta.sigil } : {}),
        description:   checked.meta.description,
        context:       checked.meta.context,
        skill:         checked.meta.skill,
        injectContext: checked.meta.injectContext,
        ...(checked.meta.format ? { format: checked.meta.format } : {}),
        ...(checked.meta.toolName ? { toolName: checked.meta.toolName } : {}),
        ...(checked.meta.toolKind ? { toolKind: checked.meta.toolKind } : {}),
        ...(checked.meta.image ? { image: checked.meta.image } : {}),
        ...(checked.meta.port ? { port: checked.meta.port } : {}),
        ...(checked.meta.scheme ? { scheme: checked.meta.scheme } : {}),
        ...(checked.meta.what ? { what: checked.meta.what } : {}),
        ...(checked.meta.scope ? { scope: checked.meta.scope } : {}),
        ...(body.restoredFrom ? { restoredFrom: Number(body.restoredFrom) } : {}),
        ...(lockedOff ? Object.fromEntries(HOOKS_STORE_HOLD_FIELDS.filter((k) => k in prevMeta).map((k) => [k, prevMeta[k]])) : {}),
      };
      const cmBody = hooksStoreConfigMapBody({
        namespace: person.namespace,
        id:        idCheck.id,
        source:    body.source,
        meta,
      });
      const cmPath = `/api/v1/namespaces/${ person.namespace }/configmaps`;

      if (prevHit?.raw) {
        await k8s(`${ cmPath }/${ hooksStoreConfigMapName(idCheck.id) }`, {
          method: 'PUT',
          body:   JSON.stringify({
            ...cmBody,
            metadata: { ...cmBody.metadata, resourceVersion: prevHit.raw.metadata?.resourceVersion },
          }),
        });
      } else {
        await k8s(cmPath, { method: 'POST', body: JSON.stringify(cmBody) });
      }
      saveVersion(person, idCheck.id, {
        version, source: body.source, meta, savedAt: updatedAt, savedBy,
      });
      mirrorWrite(person, idCheck.id, meta.kind, body.source);
      await syncAgentHooks(person);

      return {
        id:      idCheck.id,
        version,
        meta,
        source:  body.source,
      };
    },

    async remove(caller, rawId) {
      const person = hooksStoreRequireCaller(caller);

      limiter.check(person.owner);
      const idCheck = hooksValidateId(rawId);

      if (!idCheck.ok) {
        throw hooksStoreFail(400, idCheck.error);
      }
      const hit = await getConfigMap(person.namespace, idCheck.id);

      if (!hit?.raw) {
        throw hooksStoreFail(404, `Hook "${ idCheck.id }" was not found.`);
      }
      await k8s(`/api/v1/namespaces/${ person.namespace }/configmaps/${ hooksStoreConfigMapName(idCheck.id) }`, { method: 'DELETE' });
      mirrorRemove(person, idCheck.id);
      await syncAgentHooks(person);
      if (hit.parsed?.meta?.kind === 'tool' && typeof onToolDeleted === 'function') {
        const toolKind = String(hit.parsed.meta.toolKind || `u-${ idCheck.id }`);

        await onToolDeleted(person, toolKind);
      }

      return { ok: true, id: idCheck.id };
    },

    async setEnabled(caller, rawId, enabled) {
      const person = hooksStoreRequireCaller(caller);

      limiter.check(person.owner);
      const idCheck = hooksValidateId(rawId);

      if (!idCheck.ok) {
        throw hooksStoreFail(400, idCheck.error);
      }
      const hit = await getConfigMap(person.namespace, idCheck.id);

      if (!hit?.parsed) {
        throw hooksStoreFail(404, `Hook "${ idCheck.id }" was not found.`);
      }
      if (Boolean(enabled) && hit.parsed.meta.adminDisabled === true) {
        throw hooksStoreFail(403, 'Only an administrator can turn it back on.');
      }
      if (Boolean(enabled) && hit.parsed.meta.kind === 'chat' && hit.parsed.meta.sigil) {
        const dup = await sigilHolder(person.namespace, idCheck.id, hit.parsed.meta.sigil);

        if (dup) {
          throw hooksStoreFail(400, `Sigil "${ hit.parsed.meta.sigil }" is already used by another enabled chat hook ("${ dup.id }").`);
        }
      }
      const nextMeta = {
        ...hit.parsed.meta,
        enabled:   Boolean(enabled),
        ...(hit.parsed.meta.adminDisabled === true ? { ownEnabled: false } : {}),
        updatedAt: new Date(now()).toISOString(),
        updatedBy: person.owner,
      };
      const cmBody = hooksStoreConfigMapBody({
        namespace: person.namespace,
        id:        idCheck.id,
        source:    hit.parsed.source,
        meta:      nextMeta,
      });

      await k8s(`/api/v1/namespaces/${ person.namespace }/configmaps/${ hooksStoreConfigMapName(idCheck.id) }`, {
        method: 'PUT',
        body:   JSON.stringify({
          ...cmBody,
          metadata: { ...cmBody.metadata, resourceVersion: hit.raw.metadata?.resourceVersion },
        }),
      });
      await syncAgentHooks(person);

      return { id: idCheck.id, enabled: nextMeta.enabled, meta: nextMeta };
    },

    async versions(caller, rawId) {
      const person = hooksStoreRequireCaller(caller);
      const idCheck = hooksValidateId(rawId);

      if (!idCheck.ok) {
        throw hooksStoreFail(400, idCheck.error);
      }
      const list = readVersions(person, idCheck.id);

      return {
        id:       idCheck.id,
        versions: list.map((v) => ({
          version:     v.version,
          savedAt:     v.savedAt || '',
          savedBy:     v.savedBy || v.meta?.savedBy || (v.meta?.restoredFrom ? 'restore' : 'editor'),
          lastWorking: Boolean(v.lastWorking),
          meta:        v.meta || null,
          source:      v.source || '',
        })),
      };
    },

    async restore(caller, rawId, rawVersion) {
      const person = hooksStoreRequireCaller(caller);
      const idCheck = hooksValidateId(rawId);

      if (!idCheck.ok) {
        throw hooksStoreFail(400, idCheck.error);
      }
      const ver = Number(rawVersion);

      if (!Number.isInteger(ver) || ver < 1) {
        throw hooksStoreFail(400, 'A positive integer version number is required to restore.');
      }
      const list = readVersions(person, idCheck.id);
      const target = list.find((v) => v.version === ver);

      if (!target) {
        throw hooksStoreFail(404, `Version ${ ver } of hook "${ idCheck.id }" was not found.`);
      }

      return this.put(caller, idCheck.id, {
        kind:          target.meta?.kind,
        title:         target.meta?.title,
        path:          target.meta?.path,
        sigil:         target.meta?.sigil,
        description:   target.meta?.description,
        context:       target.meta?.context,
        skill:         target.meta?.skill,
        injectContext: target.meta?.injectContext,
        source:        target.source,
        apiVersion:    target.meta?.apiVersion ?? 1,
        enabled:       target.meta?.ownEnabled ?? target.meta?.enabled ?? true,
        restoredFrom:  ver,
        savedBy:       'restore',
      });
    },

    async reportStatus(caller, rawId, body = {}) {
      const person = hooksStoreRequireCaller(caller);
      const idCheck = hooksValidateId(rawId);

      if (!idCheck.ok) {
        throw hooksStoreFail(400, idCheck.error);
      }
      const state = HOOKS_STORE_STATUS_STATES.has(String(body.state || '')) ? String(body.state) : 'unknown';
      const version = Number(body.version) || 0;
      const updatedAt = new Date(now()).toISOString();
      const status = {
        version,
        state,
        error:        body.error ? String(body.error).slice(0, 2000) : '',
        line:         Number.isInteger(Number(body.line)) && Number(body.line) > 0 ? Number(body.line) : 0,
        deprecations: Array.isArray(body.deprecations) ? body.deprecations.map((d) => String(d).slice(0, 200)).slice(0, 20) : [],
        updatedAt,
      };
      const dir = hookDir(person, idCheck.id);

      if (dir) {
        hooksStoreWriteTextSafe(pathHooks.join(dir, 'status.json'), `${ JSON.stringify(status, null, 2) }\n`);
        // Pin last-working.json when the browser reports a clean mount/ok so fallback survives >10 bad saves (F-8).
        if ((state === 'ok' || state === 'mounted') && version > 0) {
          let snapshot = hooksStoreReadJson(pathHooks.join(dir, `v${ version }.json`), null);

          if (!snapshot) {
            const hit = await getConfigMap(person.namespace, idCheck.id).catch(() => null);

            if (hit?.parsed && hit.parsed.meta.version === version) {
              snapshot = {
                version, source: hit.parsed.source, meta: hit.parsed.meta, savedAt: hit.parsed.meta.updatedAt,
              };
            }
          }
          if (snapshot) {
            hooksStoreWriteTextSafe(pathHooks.join(dir, 'last-working.json'), `${ JSON.stringify({ ...snapshot, verifiedAt: updatedAt }, null, 2) }\n`);
          }
        }
      }

      return { id: idCheck.id, status };
    },

    async context(caller, { budget = HOOKS_VALIDATE_CONTEXT_BUDGET, hooksEnabled = true } = {}) {
      const person = hooksStoreRequireCaller(caller);

      if (!hooksEnabled) {
        return hooksStoreBuildContext([], { budget });
      }
      const [items, adminDoc] = await Promise.all([
        listConfigMaps(person.namespace),
        readAdminState(person.namespace),
      ]);

      if (adminDoc.state.allDisabled) {
        return hooksStoreBuildContext([], { budget });
      }

      return hooksStoreBuildContext(items, { budget });
    },

    async statusSummary(caller) {
      const { hooks, adminOff } = await this.list(caller);
      let enabled = 0;
      let failing = 0;
      let ok = 0;

      for (const h of hooks) {
        if (h.meta?.enabled !== false && !h.meta?.adminDisabled && !adminOff?.allDisabled) {
          enabled++;
        }
        const st = h.status?.state || '';

        if (st === 'failed' || st === 'runtime-error') {
          failing++;
        } else if (st === 'ok' || st === 'mounted') {
          ok++;
        }
      }

      return {
        hooks:     hooks.map((h) => ({
          id:            h.id,
          kind:          h.meta?.kind || '',
          title:         h.meta?.title || h.id,
          path:          h.meta?.path || '',
          version:       h.meta?.version || 1,
          enabled:       h.meta?.enabled !== false,
          adminDisabled: Boolean(h.meta?.adminDisabled),
          status:        h.status || null,
        })),
        counts:    { total: hooks.length, enabled, failing, ok },
        adminOff,
        updatedAt: new Date(now()).toISOString(),
      };
    },

    async storage(caller, rawId, body = {}) {
      const person = hooksStoreRequireCaller(caller);
      const idCheck = hooksValidateId(rawId);

      if (!idCheck.ok) {
        throw hooksStoreFail(400, idCheck.error);
      }
      const dir = hookDir(person, idCheck.id);
      const file = dir ? pathHooks.join(dir, 'storage.json') : '';
      const data = file ? hooksStoreReadJson(file, {}) : {};
      const op = String(body.op || 'get');
      const key = String(body.key || '');

      if (op === 'keys') {
        return { keys: Object.keys(data).sort() };
      }
      if (op === 'get') {
        return { key, value: Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null };
      }
      if (op === 'set') {
        limiter.check(person.owner);
        if (!key || key.length > 128) {
          throw hooksStoreFail(400, 'Storage key must be 1..128 characters.');
        }
        const next = { ...data, [key]: body.value ?? null };
        const serialized = JSON.stringify(next);

        if (Buffer.byteLength(serialized, 'utf8') > HOOKS_STORE_STORAGE_MAX_BYTES) {
          throw hooksStoreFail(413, `Hook storage exceeds ${ HOOKS_STORE_STORAGE_MAX_BYTES } bytes.`);
        }
        if (file) {
          hooksStoreWriteTextSafe(file, `${ serialized }\n`);
        }

        return { ok: true, key };
      }
      if (op === 'delete') {
        limiter.check(person.owner);
        const next = { ...data };

        delete next[key];
        if (file) {
          hooksStoreWriteTextSafe(file, `${ JSON.stringify(next) }\n`);
        }

        return { ok: true, key };
      }
      throw hooksStoreFail(400, `Unknown storage op "${ op }".`);
    },

    async syncWorkspaceFiles(caller) {
      const person = hooksStoreRequireCaller(caller);
      const root = rootDir(person);

      if (!root) {
        return { synced: 0, guideWritten: false };
      }
      const guide = hooksGuideMarkdown();
      const g1 = hooksStoreWriteTextSafe(pathHooks.join(root, 'HOOKS.md'), guide);
      const g2 = hooksStoreWriteTextSafe(pathHooks.join(root, 'work', 'HOOKS.md'), guide);
      const items = await listConfigMaps(person.namespace);

      for (const item of items) {
        mirrorWrite(person, item.id, item.meta.kind, item.source);
      }
      await syncAgentHooks(person, { items });

      return { synced: items.length, guideWritten: g1 || g2 };
    },

    /** Admin-only cluster summary counts (S-6: counts only, never source or error text). */
    async adminSummary(adminCaller, userIds = []) {
      hooksStoreRequireAdmin(adminCaller);
      const seen = new Set();
      let peopleWithHooks = 0;
      let totalHooks = 0;

      for (const rawId of userIds || []) {
        const uid = String(rawId || '').trim();
        const ns = personIdNamespace(uid);

        if (!uid || !ns || seen.has(uid)) {
          continue;
        }
        seen.add(uid);
        const items = await listConfigMaps(ns);

        if (items.length > 0) {
          peopleWithHooks++;
          totalHooks += items.length;
        }
      }

      return { peopleWithHooks, totalHooks };
    },

    /**
     * A person's `kind: tool` hooks, for the user-tool starts, renew and lists, each with `off` (hooksStoreToolHookOff). An
     * admin state that cannot be read throws: taken for "no hold", a start would slip past one.
     */
    async listToolHooks(rawUserId) {
      const uid = String(rawUserId || '').trim();
      const ns = personIdNamespace(uid);

      if (!uid || !ns) {
        return [];
      }
      const [items, adminDoc] = await Promise.all([listConfigMaps(ns), readAdminState(ns)]);

      return items.filter((item) => item.meta?.kind === 'tool').map((item) => ({ ...item, off: hooksStoreToolHookOff(item.meta, adminDoc.state) }));
    },

    /** Admin-only per-person hook metadata (S-6: never returns source, error text, line, versions, or storage). */
    async adminListForPerson(adminCaller, targetUserId) {
      hooksStoreRequireAdmin(adminCaller);
      const target = requireTarget(targetUserId);
      const [items, adminDoc, runningList] = await Promise.all([
        listConfigMaps(target.namespace),
        readAdminState(target.namespace),
        typeof runningToolsForUser === 'function' ? Promise.resolve(runningToolsForUser(target.userId)).catch(() => []) : Promise.resolve([]),
      ]);
      const runningByKind = new Map();

      for (const r of Array.isArray(runningList) ? runningList : []) {
        const tk = String(r?.toolKind || r?.kind || '');
        const ws = String(r?.workspace || '');

        if (!tk || !ws) {
          continue;
        }
        if (!runningByKind.has(tk)) {
          runningByKind.set(tk, []);
        }
        runningByKind.get(tk).push({ workspace: ws });
      }
      const hooks = items
        .map((item) => {
          const st = readStatus({ userId: target.userId }, item.id, item.meta.version)?.state || '';
          const off = adminDoc.state.allDisabled || item.meta.adminDisabled === true || item.meta.enabled === false;
          const failing = !off && (st === 'failed' || st === 'runtime-error' || st === 'error');
          const state = off ? 'off' : failing ? 'failing' : 'on';
          const kind = String(item.meta.kind || 'page');
          const toolKind = kind === 'tool' ? String(item.meta.toolKind || '') : '';

          return {
            id:              item.id,
            title:           String(item.meta.title || item.id),
            kind,
            state,
            adminDisabled:   Boolean(item.meta.adminDisabled),
            adminDisabledBy: String(item.meta.adminDisabledBy || ''),
            adminDisabledAt: String(item.meta.adminDisabledAt || ''),
            ...(kind === 'chat' ? { sigil: String(item.meta.sigil || '') } : {}),
            ...(kind === 'tool' ? {
              toolKind,
              runningInstances: toolKind ? (runningByKind.get(toolKind) || []) : [],
            } : {}),
          };
        })
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

      return {
        userId:             target.userId,
        total:              hooks.length,
        failing:            hooks.filter((h) => h.state === 'failing').length,
        adminDisabledCount: hooks.filter((h) => h.adminDisabled).length,
        allDisabled:        Boolean(adminDoc.state.allDisabled),
        allDisabledBy:      String(adminDoc.state.by || ''),
        allDisabledAt:      String(adminDoc.state.at || ''),
        hooks,
      };
    },

    /** Admin-only disable/enable of a single hook with required reason, D10 lock, audit, and owner notice (S-12). */
    async adminSetHookEnabled(adminCaller, targetUserId, rawHookId, enabled, { reason = '', audit = null } = {}) {
      const actor = hooksStoreRequireAdmin(adminCaller);
      const target = requireTarget(targetUserId);
      const idCheck = hooksValidateId(rawHookId);

      if (!idCheck.ok) {
        throw hooksStoreFail(400, idCheck.error);
      }
      const cleanReason = requireReason(reason);
      const hit = await getConfigMap(target.namespace, idCheck.id);

      if (!hit?.parsed) {
        throw hooksStoreFail(404, `Hook "${ idCheck.id }" was not found.`);
      }
      const at = new Date(now()).toISOString();
      const nextMeta = { ...hit.parsed.meta };
      // Why a lifted hook does not run again: their own switch is off, or another chat hook took its sigil meanwhile.
      let staysOff = '';

      if (enabled) {
        if (nextMeta.adminDisabled !== true) {
          throw hooksStoreFail(409, `Hook "${ idCheck.id }" is not turned off by an administrator.`);
        }
        // A hold an earlier release set has no `ownEnabled`: lifted, it turns the hook on, as it did there.
        if (nextMeta.ownEnabled === false) {
          staysOff = 'own';
        } else if (nextMeta.kind === 'chat' && nextMeta.sigil && await sigilHolder(target.namespace, idCheck.id, nextMeta.sigil)) {
          staysOff = 'sigil';
        }
        HOOKS_STORE_HOLD_FIELDS.forEach((k) => delete nextMeta[k]);
        nextMeta.enabled = !staysOff;
      } else {
        // Held again (another reason): what their own switch was is what the first hold kept.
        nextMeta.ownEnabled = nextMeta.adminDisabled === true ? nextMeta.ownEnabled !== false : nextMeta.enabled !== false;
        nextMeta.enabled = false;
        nextMeta.adminDisabled = true;
        nextMeta.adminDisabledBy = actor.name;
        nextMeta.adminDisabledById = actor.userId;
        nextMeta.adminDisabledReason = cleanReason;
        nextMeta.adminDisabledAt = at;
      }
      nextMeta.updatedAt = at;
      nextMeta.updatedBy = actor.owner;

      const cmBody = hooksStoreConfigMapBody({
        namespace: target.namespace,
        id:        idCheck.id,
        source:    hit.parsed.source,
        meta:      nextMeta,
      });

      await k8s(`/api/v1/namespaces/${ target.namespace }/configmaps/${ hooksStoreConfigMapName(idCheck.id) }`, {
        method: 'PUT',
        body:   JSON.stringify({
          ...cmBody,
          metadata: { ...cmBody.metadata, resourceVersion: hit.raw.metadata?.resourceVersion },
        }),
      });

      const said = {
        actor, target, reason: cleanReason, at,
      };

      await adminNotice(said, {
        action: enabled ? 'enable-one' : 'disable-one', hookId: idCheck.id, hookTitle: String(hit.parsed.meta.title || idCheck.id), ...(staysOff ? { staysOff } : {}),
      });
      await syncAgentHooks({ userId: target.userId, namespace: target.namespace });
      if (!enabled && nextMeta.kind === 'tool') {
        await onToolHeld?.(target, String(nextMeta.toolKind || `u-${ idCheck.id }`));
      }

      adminAudit(audit, said, enabled ? 'hooks-enable-one' : 'hooks-disable-one', `hook:${ idCheck.id }`);

      return {
        ok:            true,
        userId:        target.userId,
        hookId:        idCheck.id,
        enabled:       nextMeta.enabled,
        adminDisabled: !enabled,
        ...(staysOff ? { staysOff } : {}),
        at,
      };
    },

    /** Admin-only disable/enable of all of a person's hooks with required reason, audit, and owner notice (S-12). */
    async adminSetAllEnabled(adminCaller, targetUserId, enabled, { reason = '', audit = null } = {}) {
      const actor = hooksStoreRequireAdmin(adminCaller);
      const target = requireTarget(targetUserId);
      const cleanReason = requireReason(reason);
      const at = new Date(now()).toISOString();
      const said = {
        actor, target, reason: cleanReason, at,
      };

      await adminNotice(said, { action: enabled ? 'enable-all' : 'disable-all', hookId: '', hookTitle: '' }, {
        allDisabled: !enabled,
        by:          enabled ? '' : actor.name,
        byId:        enabled ? '' : actor.userId,
        reason:      enabled ? '' : cleanReason,
        at:          enabled ? '' : at,
      });
      await syncAgentHooks({ userId: target.userId, namespace: target.namespace }, { adminOff: !enabled });
      if (!enabled) {
        for (const item of (await listConfigMaps(target.namespace)).filter((h) => h.meta?.kind === 'tool')) {
          await onToolHeld?.(target, String(item.meta.toolKind || `u-${ item.id }`));
        }
      }

      adminAudit(audit, said, enabled ? 'hooks-enable-all' : 'hooks-disable-all', 'hooks:all');

      return {
        ok:          true,
        userId:      target.userId,
        allDisabled: !enabled,
        at,
      };
    },

    /** The notice of what an administrator did to a person's workspace or agent; its route asked for the reason and wrote the audit line. */
    async recordAdminAct(actor, targetUserId, reason, about) {
      return adminNotice({
        actor, target: requireTarget(targetUserId), reason, at: new Date(now()).toISOString(),
      }, about);
    },

    /** Admin-only notice + audit record when an administrator stops a person's running user tool (T-9). */
    async recordToolStopped(adminCaller, targetUserId, {
      toolKind = '', toolLabel = '', workspace = '', workspaceTitle = '', reason = '', audit = null,
    } = {}) {
      const actor = hooksStoreRequireAdmin(adminCaller);
      const target = requireTarget(targetUserId);
      const cleanReason = requireReason(reason);
      const at = new Date(now()).toISOString();
      const said = {
        actor, target, reason: cleanReason, at,
      };
      const kind = String(toolKind || '');
      const label = String(toolLabel || kind);
      const notice = await adminNotice(said, {
        action: 'stop-tool', hookId: kind, hookTitle: label, toolKind: kind, toolLabel: label, workspace: String(workspace || ''), ...(workspaceTitle ? { workspaceTitle } : {}),
      });

      adminAudit(audit, said, 'tool-stop', `tool:${ workspace }/${ toolKind }`);

      return {
        ok:     true,
        userId: target.userId,
        notice,
        at,
      };
    },
  };
}
