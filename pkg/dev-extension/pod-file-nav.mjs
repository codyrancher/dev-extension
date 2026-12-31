// Pure navigation history, sibling file cycling, and file-kind icon helpers for PodFileViewer.
// Plain ESM with no Vue or DOM imports so `node --test` imports it directly.
import { childPath, crumbs, humanSize, parentPath } from './fs-listing.mjs';

export { childPath, crumbs, humanSize, parentPath };
export const formatFileSize = humanSize;

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'mkv']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac']);
const MARKDOWN_EXTS = new Set(['md', 'markdown', 'mdx']);
const CODE_EXTS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx', 'vue', 'json', 'yaml', 'yml', 'toml',
  'sh', 'bash', 'zsh', 'py', 'go', 'rs', 'rb', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'css',
  'scss', 'less', 'html', 'htm', 'xml', 'sql', 'graphql', 'gql', 'dockerfile', 'tf', 'hcl',
  'diff', 'patch', 'ini', 'conf', 'env',
]);

/** Only verified Rancher 2.16 HOST_ICONS (see tests/trust-story.test.mjs). */
const KIND_ICONS = {
  dir:      'icon-folder',
  image:    'icon-snapshot',
  video:    'icon-play',
  audio:    'icon-play',
  markdown: 'icon-document',
  pdf:      'icon-document',
  code:     'icon-code',
  file:     'icon-file',
};

/** Trim trailing slashes while preserving the filesystem root `/`. */
export function navNormalize(path) {
  const raw = String(path || '').trim();

  if (!raw) {
    return '';
  }

  const trimmed = raw.replace(/\/+$/, '');

  return trimmed || '/';
}

/** Initialize a navigation history stack at `path`. */
export function navInit(path) {
  const norm = navNormalize(path);

  return norm ? { entries: [norm], index: 0 } : { entries: [], index: -1 };
}

export const navCreate = navInit;

/** The active path in the history stack, or '' when empty. */
export function navCurrent(state) {
  if (!state || !Array.isArray(state.entries) || state.index < 0 || state.index >= state.entries.length) {
    return '';
  }

  return state.entries[state.index];
}

export function navCanBack(state) {
  return Boolean(state && Array.isArray(state.entries) && state.index > 0);
}

export function navCanForward(state) {
  return Boolean(state && Array.isArray(state.entries) && state.index >= 0 && state.index < state.entries.length - 1);
}

/**
 * Push a new path onto the history stack, deduplicating consecutive identical paths
 * and truncating any forward branch when navigating after Back.
 */
export function navPush(state, path) {
  const norm = navNormalize(path);

  if (!norm) {
    return state;
  }
  if (!state || !Array.isArray(state.entries) || state.index < 0 || !state.entries.length) {
    return { entries: [norm], index: 0 };
  }
  if (navCurrent(state) === norm) {
    return state;
  }

  const entries = [...state.entries.slice(0, state.index + 1), norm];

  return { entries, index: entries.length - 1 };
}

/**
 * Replace the current history entry in place. Used by Previous/Next sibling cycling
 * so Back (or Mouse 4) returns straight to the parent directory instead of stepping
 * back through every sibling file.
 */
export function navReplace(state, path) {
  const norm = navNormalize(path);

  if (!norm) {
    return state;
  }
  if (!state || !Array.isArray(state.entries) || state.index < 0 || !state.entries.length) {
    return { entries: [norm], index: 0 };
  }
  if (state.entries[state.index] === norm) {
    return state;
  }

  const entries = state.entries.slice();

  entries[state.index] = norm;

  return { entries, index: state.index };
}

export function navBack(state) {
  if (!navCanBack(state)) {
    return state;
  }

  return { entries: state.entries, index: state.index - 1 };
}

export function navForward(state) {
  if (!navCanForward(state)) {
    return state;
  }

  return { entries: state.entries, index: state.index + 1 };
}

/** Return non-directory entries sorted consistently by natural case-insensitive name. */
export function siblingFiles(entries) {
  if (!Array.isArray(entries)) {
    return [];
  }

  return entries
    .filter((e) => e && typeof e.name === 'string' && e.name && !e.dir)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

/**
 * Step `delta` (+1 / -1) from `currentPath` within `files` (entry objects or filenames).
 * Wraps around by default (Option A). Returns `{ path, index, total }` or `null`.
 */
export function siblingStep(files, currentPath, delta, { wrap = true } = {}) {
  const norm = navNormalize(currentPath);

  if (!norm || !Array.isArray(files)) {
    return null;
  }

  const names = files
    .map((f) => (typeof f === 'string' ? f : (f && !f.dir && typeof f.name === 'string' ? f.name : '')))
    .filter(Boolean);

  if (names.length <= 1) {
    return null;
  }

  const base = norm.split('/').filter(Boolean).pop() || '';
  const currentIndex = names.indexOf(base);

  if (currentIndex < 0) {
    return null;
  }

  const raw = currentIndex + delta;
  let nextIndex;

  if (wrap) {
    nextIndex = ((raw % names.length) + names.length) % names.length;
  } else if (raw < 0 || raw >= names.length) {
    return null;
  } else {
    nextIndex = raw;
  }

  const dir = parentPath(norm);

  return {
    path:  childPath(dir, names[nextIndex]),
    index: nextIndex,
    total: names.length,
  };
}

/** Compute the current sibling position (`index`, `total`) and `prev`/`next` paths for `currentPath`. */
export function siblingCycle(entries, currentPath, { wrap = true } = {}) {
  const files = siblingFiles(entries);
  const norm = navNormalize(currentPath);
  const base = norm.split('/').filter(Boolean).pop() || '';
  const index = files.findIndex((e) => e.name === base);
  const total = files.length;

  if (index < 0 || total <= 1) {
    return {
      index, total, prev: null, next: null,
    };
  }

  const prevStep = siblingStep(files, norm, -1, { wrap });
  const nextStep = siblingStep(files, norm, 1, { wrap });

  return {
    index,
    total,
    prev: prevStep ? prevStep.path : null,
    next: nextStep ? nextStep.path : null,
  };
}

/** Classify a directory entry by extension for icon rendering. */
export function podFileKind(name, dir = false) {
  if (dir) {
    return 'dir';
  }

  const base = String(name || '').split('/').pop() || '';
  const parts = base.split('.');
  const ext = parts.length > 1 ? parts.pop().toLowerCase() : '';

  if (IMAGE_EXTS.has(ext)) {
    return 'image';
  }
  if (VIDEO_EXTS.has(ext)) {
    return 'video';
  }
  if (AUDIO_EXTS.has(ext)) {
    return 'audio';
  }
  if (ext === 'pdf') {
    return 'pdf';
  }
  if (MARKDOWN_EXTS.has(ext)) {
    return 'markdown';
  }
  if (CODE_EXTS.has(ext)) {
    return 'code';
  }

  return 'file';
}

/** Map a file kind to a verified Rancher HOST_ICONS class name. */
export function podFileIcon(kind) {
  return KIND_ICONS[kind] || KIND_ICONS.file;
}
