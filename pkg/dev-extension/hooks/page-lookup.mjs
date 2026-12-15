/**
 * Page-lookup hook point (`live-hooks/phase1-plan.md` §2.2, `spec.md` §5.3).
 *
 * Protected paths (`hooks`, `hooks/*`, `setup`) can never be overridden so the way back to the
 * Hooks UI and first-run setup always stays reachable. In Phase 1 no hooks are registered, so
 * every lookup returns `null` (`Q1 (a)`), leaving stock routing and unknown-path fallback
 * identical to `0.3.923`.
 */

/** Top-level Workbench paths that a page hook may never claim or replace. */
export const PROTECTED_HOOK_PATHS = Object.freeze(['hooks', 'setup']);

/** Internal Phase 1 registry (empty until Phase 2 loads user page hooks). */
const hookPages = new Map();

/**
 * Normalize a Workbench route path or catch-all param into a clean relative path without leading
 * or trailing slashes, query string, hash, or the `/dashboard/dev/c/<cluster>/` prefix.
 */
export function normalizeHookPath(routePath) {
  let raw = '';

  if (Array.isArray(routePath)) {
    raw = routePath.filter((seg) => seg !== undefined && seg !== null).join('/');
  } else if (routePath !== undefined && routePath !== null) {
    raw = String(routePath);
  }

  raw = raw.split('#')[0].split('?')[0].trim();
  if (!raw) {
    return '';
  }

  raw = raw.replace(/^\/+/, '');
  raw = raw.replace(/^(?:dashboard\/)?dev\/c\/[^/]+\/?/, '');
  raw = raw.replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');

  return raw;
}

/** Whether `routePath` points at a protected Workbench path (`hooks`, `hooks/*`, `setup`, `setup/*`). */
export function isProtectedHookPath(routePath) {
  const normalized = normalizeHookPath(routePath).toLowerCase();

  if (!normalized) {
    return false;
  }

  return PROTECTED_HOOK_PATHS.some((prefix) => normalized === prefix || normalized.startsWith(`${ prefix }/`));
}

/**
 * Match a normalized path against a registered hook pattern that may contain `:param` segments.
 * Exact matches are checked first by callers; this handles parameterized patterns like `workspaces/:workspace`.
 */
function matchHookPattern(pattern, target) {
  const patternParts = pattern.split('/');
  const targetParts = target.split('/');

  if (patternParts.length !== targetParts.length) {
    return false;
  }

  for (let i = 0; i < patternParts.length; i++) {
    const seg = patternParts[i];

    if (seg.startsWith(':')) {
      if (!targetParts[i]) {
        return false;
      }
      continue;
    }
    if (seg !== targetParts[i]) {
      return false;
    }
  }

  return true;
}

/**
 * Register a hook page descriptor for `routePath`. Refuses empty or protected paths so `hooks`
 * and `setup` can never be hijacked.
 */
export function registerHookPage(routePath, entry) {
  const normalized = normalizeHookPath(routePath);

  if (!normalized) {
    throw new Error('Hook page path must be a non-empty Workbench path');
  }
  if (isProtectedHookPath(normalized)) {
    throw new Error(`Hook page path "${ normalized }" is protected and cannot be overridden`);
  }
  if (!entry || typeof entry !== 'object') {
    throw new Error('Hook page entry must be an object');
  }

  const descriptor = Object.freeze({
    ...entry,
    path: normalized,
  });

  hookPages.set(normalized, descriptor);

  return descriptor;
}

/** Resolve a registered hook page for `routePath`, returning `null` when protected or unmatched. */
export function resolveHookPage(routePath) {
  const normalized = normalizeHookPath(routePath);

  if (!normalized || isProtectedHookPath(normalized) || hookPages.size === 0) {
    return null;
  }

  const exact = hookPages.get(normalized);

  if (exact) {
    return exact;
  }

  for (const [pattern, descriptor] of hookPages.entries()) {
    if (pattern.includes(':') && matchHookPattern(pattern, normalized)) {
      return descriptor;
    }
  }

  return null;
}

/** Return a frozen snapshot of all currently registered hook page descriptors. */
export function listHookPages() {
  return Object.freeze([...hookPages.values()]);
}

/** Remove all registered hook pages from the lookup registry. */
export function clearHookPages() {
  hookPages.clear();
}

/**
 * Look up a page override for `routePath` against an optional external `registry` (a `Map` or
 * plain object), falling back to the internal registry. Always returns `null` for protected paths
 * or when no hooks are registered (`Q1 (a)`).
 */
export function resolvePageOverride(routePath, registry = null) {
  const normalized = normalizeHookPath(routePath);

  if (!normalized || isProtectedHookPath(normalized)) {
    return null;
  }

  if (registry === null || registry === undefined) {
    return resolveHookPage(normalized);
  }

  if (registry instanceof Map) {
    if (registry.has(normalized)) {
      return registry.get(normalized) ?? null;
    }
    for (const [pattern, descriptor] of registry.entries()) {
      const normPattern = normalizeHookPath(pattern);

      if (normPattern.includes(':') && matchHookPattern(normPattern, normalized)) {
        return descriptor ?? null;
      }
    }

    return null;
  }

  if (typeof registry === 'object') {
    if (Object.prototype.hasOwnProperty.call(registry, normalized)) {
      return registry[normalized] ?? null;
    }
    for (const key of Object.keys(registry)) {
      const normPattern = normalizeHookPath(key);

      if (normPattern.includes(':') && matchHookPattern(normPattern, normalized)) {
        return registry[key] ?? null;
      }
    }
  }

  return null;
}

/**
 * Detect whether a custom `page` hook originally created as a new path (`originallyNew === true`)
 * now collides with a stock Workbench route shipped in the current release (`P-7`).
 * The user's hook still renders at that path; `/hooks` shows a quiet `UiStatusLine info` notice.
 */
export function detectStockCollision(hook, stockPaths = []) {
  if (!hook || hook.kind !== 'page' || !hook.originallyNew || !hook.path) {
    return null;
  }
  const norm = normalizeHookPath(hook.path);

  if (!norm) {
    return null;
  }
  const stockSet = new Set(
    (Array.isArray(stockPaths) ? stockPaths : [...stockPaths])
      .map((p) => normalizeHookPath(p))
      .filter(Boolean),
  );

  if (stockSet.has(norm)) {
    return { path: norm };
  }
  for (const stock of stockSet) {
    if (stock.includes(':') && matchHookPattern(stock, norm)) {
      return { path: norm };
    }
  }

  return null;
}
