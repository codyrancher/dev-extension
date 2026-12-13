// Streaming-safe parser for fenced `workbench:<sigil>` conversation hook blocks, plus pure
// guardrails for the `conversation` handle passed to chat hooks (`conversation-hooks/spec.md` §3–§6).
//
// Plain `.mjs` with zero Vue or DOM dependencies so Node tests exercise the exact runtime logic.

/** Maximum raw UTF-8 byte size of a single `workbench:<sigil>` block payload (128 KiB). */
export const CHAT_BLOCK_MAX_BYTES = 128 * 1024;

/** Maximum number of `workbench:<sigil>` hook blocks rendered in a single assistant turn. */
export const CHAT_BLOCK_MAX_PER_TURN = 10;

/** Allowed sigil grammar (`conversation-hooks/spec.md` §2.1). */
export const CHAT_BLOCK_SIGIL_RE = /^[a-z][a-z0-9-]{0,31}$/;

/** Opening fence for a conversation hook block (3+ backticks). */
const WORKBENCH_FENCE_OPEN_RE = /^\s*(`{3,})workbench:([a-z][a-z0-9-]{0,31})\s*$/;

/** Any standard fenced code block opener (3+ backticks). */
const ANY_FENCE_OPEN_RE = /^\s*(`{3,})([^`]*)$/;

const UTF8_ENCODER = new TextEncoder();

/** Fast-path check before running the line scanner (matches 3+ and 4+ backtick fences). */
export function hasWorkbenchFence(text) {
  return typeof text === 'string' && text.includes('```workbench:');
}

/** UTF-8 byte length of a string, safe in both browser and Node. */
export function utf8ByteLength(text) {
  return UTF8_ENCODER.encode(String(text || '')).length;
}

/**
 * Split assistant markdown text into an ordered list of `markdown` and `hook` segments.
 *
 * - Supports 3+ and 4+ backtick fences so payloads containing markdown code blocks never
 *   prematurely close the outer hook block.
 * - Ignores `workbench:<sigil>` lines nested inside non-workbench fenced code blocks.
 * - Marks unclosed fences `complete: false` without calling `JSON.parse` mid-stream.
 * - Enforces `maxBytes` (128 KiB) and `maxBlocks` (10 per turn) with graceful fallback metadata.
 */
export function parseChatBlocks(text, renderMd = (s) => s, opts = {}) {
  const source = String(text || '');
  const turnKey = String(opts.turnKey || 'turn');
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : CHAT_BLOCK_MAX_BYTES;
  const maxBlocks = Number(opts.maxBlocks) > 0 ? Number(opts.maxBlocks) : CHAT_BLOCK_MAX_PER_TURN;

  if (!source) {
    return [];
  }

  if (!hasWorkbenchFence(source)) {
    return [{
      kind:     'markdown',
      key:      `${ turnKey }:md:0`,
      html:     renderMd(source),
      markdown: source,
    }];
  }

  const lines = source.replace(/\r/g, '').split('\n');
  const segments = [];
  let mdLines = [];
  let segIndex = 0;
  let hookCount = 0;
  let outerFenceTicks = 0;

  const flushMarkdown = () => {
    if (!mdLines.length) {
      return;
    }
    const md = mdLines.join('\n');

    mdLines = [];
    if (!md.trim()) {
      return;
    }
    segments.push({
      kind:     'markdown',
      key:      `${ turnKey }:md:${ segIndex++ }`,
      html:     renderMd(md),
      markdown: md,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Inside a regular non-workbench fenced code block: keep everything as markdown until closed.
    if (outerFenceTicks > 0) {
      mdLines.push(line);
      const closeMatch = /^\s*(`{3,})\s*$/.exec(line);

      if (closeMatch && closeMatch[1].length >= outerFenceTicks) {
        outerFenceTicks = 0;
      }
      continue;
    }

    const wbOpen = WORKBENCH_FENCE_OPEN_RE.exec(line);

    if (wbOpen) {
      flushMarkdown();

      const openTicks = wbOpen[1];
      const sigil = wbOpen[2];
      const bodyLines = [];
      const rawFenceLines = [line];
      let complete = false;

      for (i = i + 1; i < lines.length; i++) {
        const bodyLine = lines[i];
        const closeMatch = /^\s*(`{3,})\s*$/.exec(bodyLine);

        if (closeMatch && closeMatch[1].length >= openTicks.length) {
          rawFenceLines.push(bodyLine);
          complete = true;
          break;
        }
        bodyLines.push(bodyLine);
        rawFenceLines.push(bodyLine);
      }

      const raw = bodyLines.join('\n');
      const rawFence = rawFenceLines.join('\n');
      const rawHtml = renderMd(rawFence);
      const bytes = utf8ByteLength(raw);
      const key = `${ turnKey }:hook:${ segIndex++ }:${ sigil }`;

      if (hookCount >= maxBlocks) {
        segments.push({
          kind:          'hook',
          key,
          sigil,
          raw,
          rawHtml,
          args:          null,
          complete,
          bytes,
          limitExceeded: true,
        });
        continue;
      }

      hookCount++;

      if (bytes > maxBytes) {
        segments.push({
          kind:      'hook',
          key,
          sigil,
          raw,
          rawHtml,
          args:      null,
          complete,
          bytes,
          oversized: true,
        });
        continue;
      }

      if (!complete) {
        segments.push({
          kind:     'hook',
          key,
          sigil,
          raw,
          rawHtml,
          args:     null,
          complete: false,
          bytes,
        });
        continue;
      }

      let args = null;
      let parseError = '';

      try {
        args = JSON.parse(raw);
      } catch (err) {
        parseError = err instanceof Error ? err.message : String(err);
      }

      const seg = {
        kind:     'hook',
        key,
        sigil,
        raw,
        rawHtml,
        args,
        complete: true,
        bytes,
      };

      if (parseError) {
        seg.parseError = parseError;
      }
      segments.push(seg);
      continue;
    }

    // Track regular fenced code blocks so a ```workbench: example inside ```markdown stays markdown.
    const anyOpen = ANY_FENCE_OPEN_RE.exec(line);

    if (anyOpen) {
      outerFenceTicks = anyOpen[1].length;
    }
    mdLines.push(line);
  }

  flushMarkdown();

  return segments;
}

// ── Conversation handle guardrails & attachment validation (spec §4.1, §6, D4) ────────────────

/** Maximum raw input size per attachment blob (5 MiB, matching state-api.mjs ATTACHMENT_MAX). */
export const HOOK_ATTACHMENT_MAX_BYTES = 5_000_000;

/** Maximum number of attachments per `conversation.send()` call. */
export const HOOK_ATTACHMENT_MAX_COUNT = 4;

/** Image MIME types normalized through `fitImage` before upload. */
export const HOOK_ATTACHMENT_IMAGE_MIMES = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

/** Non-image text/JSON/SVG MIME types uploaded verbatim (chunked over 700 KiB). */
export const HOOK_ATTACHMENT_TEXT_MIMES = Object.freeze([
  'text/plain',
  'application/json',
  'image/svg+xml',
  'text/markdown',
  'text/csv',
  'application/yaml',
  'text/yaml',
]);

/** All allowed MIME types for `conversation.send()` and `conversation.uploadAttachment()`. */
export const HOOK_ATTACHMENT_ALLOWED_MIMES = Object.freeze([
  ...HOOK_ATTACHMENT_IMAGE_MIMES,
  ...HOOK_ATTACHMENT_TEXT_MIMES,
]);

const MIME_TO_EXT = Object.freeze({
  'image/png':        'png',
  'image/jpeg':       'jpg',
  'image/webp':       'webp',
  'text/plain':       'txt',
  'application/json': 'json',
  'image/svg+xml':    'svg',
  'text/markdown':    'md',
  'text/csv':         'csv',
  'application/yaml': 'yaml',
  'text/yaml':        'yaml',
});

const EXT_TO_MIME = Object.freeze({
  png:  'image/png',
  jpg:  'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  txt:  'text/plain',
  json: 'application/json',
  svg:  'image/svg+xml',
  md:   'text/markdown',
  csv:  'text/csv',
  yaml: 'application/yaml',
  yml:  'application/yaml',
});

/** Normalize a MIME string by stripping parameters and lowercasing. */
export function normalizeAttachmentMime(mime, filename = '') {
  const clean = String(mime || '').split(';')[0].trim().toLowerCase();

  if (clean && HOOK_ATTACHMENT_ALLOWED_MIMES.includes(clean)) {
    return clean;
  }
  const ext = String(filename || '').split('.').pop()?.toLowerCase() || '';

  if (ext && EXT_TO_MIME[ext]) {
    return EXT_TO_MIME[ext];
  }

  return clean;
}

/** Whether a normalized MIME type is a raster image that should go through `fitImage`. */
export function isHookImageMime(mime) {
  return HOOK_ATTACHMENT_IMAGE_MIMES.includes(mime);
}

/**
 * Sanitize an attachment filename into a safe `<stamp>-<base>.<ext>` name matching
 * `state-api.mjs`'s `IMAGE_NAME` (`/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.[a-z0-9]{1,10}$/`).
 */
export function sanitizeAttachmentFilename(filename, mime, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const defaultExt = MIME_TO_EXT[mime] || 'bin';
  const raw = String(filename || '').trim().split(/[\\/]/).pop() || '';
  const dotAt = raw.lastIndexOf('.');
  const rawBase = dotAt > 0 ? raw.slice(0, dotAt) : raw;
  const rawExt = dotAt > 0 ? raw.slice(dotAt + 1).toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  const ext = (rawExt && EXT_TO_MIME[rawExt] ? rawExt : defaultExt).slice(0, 10);
  const safeBase = rawBase.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const stem = safeBase ? `${ stamp }-${ safeBase }` : stamp;

  return `${ stem.slice(0, 100) }.${ ext }`;
}

/**
 * Validate a single attachment `{ blob, filename? }` against D4 size and MIME rules.
 * Returns `{ mime, isImage, safeName }`, or throws a descriptive Error.
 */
export function validateHookAttachment(blob, filename = '') {
  if (!blob || typeof blob !== 'object' || typeof blob.size !== 'number') {
    throw new Error('Attachment must be a Blob or File');
  }
  if (blob.size <= 0) {
    throw new Error('Attachment is empty');
  }
  if (blob.size > HOOK_ATTACHMENT_MAX_BYTES) {
    throw new Error(`Attachment exceeds the 5 MiB limit (${ blob.size } bytes)`);
  }
  const effectiveName = filename || (typeof blob.name === 'string' ? blob.name : '');
  const mime = normalizeAttachmentMime(blob.type, effectiveName);

  if (!HOOK_ATTACHMENT_ALLOWED_MIMES.includes(mime)) {
    throw new Error(`Attachment type "${ mime || 'unknown' }" is not supported`);
  }

  return {
    mime,
    isImage:  isHookImageMime(mime),
    safeName: sanitizeAttachmentFilename(effectiveName, mime),
  };
}

/** Validate an array of attachments for `conversation.send()`. */
export function validateHookAttachments(attachments) {
  if (attachments === undefined || attachments === null) {
    return [];
  }
  if (!Array.isArray(attachments)) {
    throw new Error('attachments must be an array');
  }
  if (attachments.length > HOOK_ATTACHMENT_MAX_COUNT) {
    throw new Error(`At most ${ HOOK_ATTACHMENT_MAX_COUNT } attachments are allowed per send()`);
  }

  return attachments.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new Error('Each attachment must be an object with a blob');
    }

    return {
      blob:     item.blob,
      filename: item.filename || '',
      meta:     validateHookAttachment(item.blob, item.filename || ''),
    };
  });
}

/**
 * Check whether the current call is running inside a direct user gesture (`spec.md` §6.1).
 * Uses `navigator.userActivation.isActive` when available in browsers, or an injected override for tests.
 */
export function hasDirectUserGesture(opts = {}) {
  if (typeof opts.isUserActive === 'function') {
    return Boolean(opts.isUserActive());
  }
  if (typeof navigator !== 'undefined' && navigator.userActivation) {
    return Boolean(navigator.userActivation.isActive);
  }

  return false;
}

/**
 * Construct a frozen `HookConversationContext` handle over injected conversation operations.
 *
 * Enforces:
 * - Direct user gesture (`navigator.userActivation.isActive`) + `visitGate.visited()` on `send()`.
 * - Attachment count (<= 4), raw size (<= 5 MiB), and MIME allowlist on `send()` & `uploadAttachment()`.
 * - Reactive `busy` getter so hooks observe live agent state without re-mounting.
 */
export function createHookConversationContext(deps) {
  const getId = typeof deps.getId === 'function' ? deps.getId : () => String(deps.id || '');
  const getWorkspace = typeof deps.getWorkspace === 'function' ? deps.getWorkspace : () => String(deps.workspace || '');
  const getCli = typeof deps.getCli === 'function' ? deps.getCli : () => String(deps.cli || 'claude');
  const isBusy = typeof deps.isBusy === 'function' ? deps.isBusy : () => Boolean(deps.busy);

  const uploadAttachment = async(blob, filename = '') => {
    const meta = validateHookAttachment(blob, filename);

    if (typeof deps.uploadAttachment !== 'function') {
      throw new Error('conversation.uploadAttachment() is not available in this context');
    }

    return deps.uploadAttachment(blob, meta.safeName, meta);
  };

  const send = async(text, opts = {}) => {
    if (!hasDirectUserGesture(deps)) {
      throw new Error('conversation.send() requires a direct user action');
    }
    if (deps.visitGate && typeof deps.visitGate.visited === 'function' && !deps.visitGate.visited()) {
      throw new Error('conversation.send() requires a direct user action');
    }

    const message = String(text ?? '');
    const checked = validateHookAttachments(opts?.attachments);
    const paths = [];

    for (const item of checked) {
      const uploaded = await deps.uploadAttachment(item.blob, item.meta.safeName, item.meta);

      if (uploaded?.path) {
        paths.push(String(uploaded.path));
      }
    }

    const trimmed = message.trim();
    const combined = paths.length
      ? `${ trimmed ? `${ trimmed }\n` : '' }${ paths.join('\n') }`
      : trimmed;

    if (!combined) {
      return { ok: false, paths };
    }

    if (typeof deps.sendMessage !== 'function') {
      throw new Error('conversation.send() is not available in this context');
    }

    const ok = await deps.sendMessage(combined, {
      draftOnly: Boolean(opts?.draftOnly),
      paths,
    });

    return { ok: ok !== false, paths };
  };

  const readFileUrl = async(filePath) => {
    const clean = String(filePath || '').trim();

    if (!clean) {
      return '';
    }
    if (typeof deps.readFileUrl !== 'function') {
      return '';
    }

    return deps.readFileUrl(clean);
  };

  const openModal = (opts) => {
    if (typeof deps.openModal !== 'function') {
      return Promise.resolve(undefined);
    }

    return deps.openModal(opts);
  };

  return Object.freeze({
    get id() {
      return getId();
    },
    get workspace() {
      return getWorkspace();
    },
    get cli() {
      return getCli();
    },
    get busy() {
      return Boolean(isBusy());
    },
    send,
    uploadAttachment,
    readFileUrl,
    openModal,
  });
}
