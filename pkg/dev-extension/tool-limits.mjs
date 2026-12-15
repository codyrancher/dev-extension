/**
 * How many workspaces may hold a tool at the same time, and what the one asking over it is told.
 *
 * Each workspace leases its own dev server (`dev-<workspace>-dev-server`), and each is about 2 GB
 * and a webpack build that takes every core it is given. Three at once is the cluster ceiling;
 * per-person caps (`TOOL_LIMITS_PER_PERSON`) sit underneath so one person cannot take every slot.
 *
 * Pure and import-free: dev-api inlines it (scripts/gen-dev-api.mjs) and checks it on every
 * start, the Tools page reads the same numbers for its "2 of 2 in use", and node --test loads it.
 */

/**
 * Cluster ceilings, by tool kind. A kind not listed has none.
 *
 * `extension-live` is the live build of the Dev extension (agents/docs/live-dev/plan.md, Phase 1): one for the whole
 * cluster, and a slot of its own outside the agents' dev servers. `e2e` is two: each runner is Cypress and a
 * browser, a few gigabytes while a spec runs.
 */
export const TOOL_LIMITS = { 'dev-server': 3, 'extension-live': 1, e2e: 2 };

/**
 * Per-person limits underneath the cluster ceilings (multi-user phase 4, P4.4; F23.3).
 * `extension-live` is cluster-wide 1 and admin-only, so it has no separate per-person cap.
 */
export const TOOL_LIMITS_PER_PERSON = { 'dev-server': 2, e2e: 1 };

/** What a refusal calls each kind with a ceiling, in the plural it takes. */
const TOOL_LIMIT_LABELS = { 'dev-server': 'dev servers', 'extension-live': 'live builds', e2e: 'e2e runners' };

/** Singular label for each kind with a ceiling (design review §2.3). */
export const TOOL_LIMIT_ONE = { 'dev-server': 'dev server', 'extension-live': 'live build', e2e: 'e2e runner' };

/** The cluster ceiling for a kind, or 0 for none. */
export function toolLimit(kind, limits = TOOL_LIMITS) {
  return Number(limits?.[kind]) || 0;
}

/** The per-person cap for a kind, or 0 for none. */
export function toolPerPersonLimit(kind, limits = TOOL_LIMITS_PER_PERSON) {
  return Number(limits?.[kind]) || 0;
}

/**
 * Parse an optional `dev-settings` `toolLimits` JSON string or object into `{ perPerson, cluster }`,
 * falling back to the built-in defaults for any missing or invalid entry.
 */
export function toolLimitsFrom(raw) {
  const perPerson = { ...TOOL_LIMITS_PER_PERSON };
  const cluster = { ...TOOL_LIMITS };
  let parsed = raw;

  if (typeof raw === 'string' && raw.trim()) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const merge = (target, src) => {
      if (!src || typeof src !== 'object') {
        return;
      }
      for (const k of Object.keys(target)) {
        const n = Number(src[k]);

        if (Number.isInteger(n) && n >= 1 && n <= 100) {
          target[k] = n;
        }
      }
    };

    merge(perPerson, parsed.perPerson);
    merge(cluster, parsed.cluster);
  }

  return { perPerson, cluster };
}

/** Strip `login.password` from a tool item for `GET /tools` (F23.2); leaves other fields intact. */
export function toolStripPassword(tool) {
  if (!tool || typeof tool !== 'object' || !tool.login || !('password' in tool.login)) {
    return tool;
  }
  const { password: _omitted, ...login } = tool.login;

  return { ...tool, login };
}

/** How long until a lease ends, said the way a person reads it: `in 42 min`, `in 1 h 5 min`. */
export function leaseLeft(expires, now = Date.now()) {
  const ms = Date.parse(expires || '') - now;

  if (!Number.isFinite(ms)) {
    return 'with no lease';
  }
  if (ms <= 0) {
    return 'now';
  }
  const minutes = Math.max(1, Math.round(ms / 60000));

  return minutes < 60 ? `in ${ minutes } min` : `in ${ Math.floor(minutes / 60) } h${ minutes % 60 ? ` ${ minutes % 60 } min` : '' }`;
}

function toolHoldersWho(holders, now) {
  return holders
    .slice()
    .sort((a, b) => (Date.parse(a.expires) || Infinity) - (Date.parse(b.expires) || Infinity))
    .map((h) => `${ h.workspace } (lease ends ${ leaseLeft(h.expires, now) })`)
    .join(', ');
}

/**
 * Structured slot check for `startTool`: `{ refused, reason, status, message }` where `reason` is
 * `'personal'` (caller hit their own per-person cap), `'cluster'` (cluster ceiling full), or `''`.
 *
 * When `opts.owner` is set (multi-user mode), personal refusals name ONLY the caller's own workspaces
 * and cluster-ceiling refusals name NO other person's workspaces (F23.3, design review §2.3).
 */
export function toolSlotCheck(kind, workspace, holders = [], now = Date.now(), opts = {}) {
  const ok = { refused: false, reason: '', status: 0, message: '' };
  const clusterLimit = toolLimit(kind, opts?.clusterLimits);
  const perPersonLimit = toolPerPersonLimit(kind, opts?.perPersonLimits);

  if ((!clusterLimit && !perPersonLimit) || holders.some((h) => h.workspace === workspace)) {
    return ok;
  }
  const label = TOOL_LIMIT_LABELS[kind] || `${ kind } tools`;
  const one = TOOL_LIMIT_ONE[kind] || kind;
  const owner = String(opts?.owner || '');

  if (owner) {
    const ownHolders = holders.filter((h) => String(h.owner || '') === owner);

    if (perPersonLimit > 0 && ownHolders.length >= perPersonLimit) {
      const who = toolHoldersWho(ownHolders, now);
      const message = perPersonLimit === 1
        ? `You can run 1 ${ one } at a time, and ${ who } is using yours. Stop it first (\`tools stop ${ kind }\` in that workspace, or Stop on the Tools page), or wait for its lease to end.`
        : `You can run up to ${ perPersonLimit } ${ label } at a time, and all ${ perPersonLimit } are in use: ${ who }. Stop one first (\`tools stop ${ kind }\` in its workspace, or Stop on the Tools page), or wait for a lease to end.`;

      return { refused: true, reason: 'personal', status: 409, message };
    }
    if (clusterLimit > 0 && holders.length >= clusterLimit) {
      const message = clusterLimit === 1
        ? `The ${ one } slot on this Rancher is in use right now. Try again once it stops or its lease ends.`
        : `All ${ clusterLimit } ${ label } on this Rancher are in use right now. Try again once one stops or its lease ends.`;

      return { refused: true, reason: 'cluster', status: 409, message };
    }

    return ok;
  }

  if (!clusterLimit || holders.length < clusterLimit) {
    return ok;
  }
  const who = toolHoldersWho(holders, now);
  const message = clusterLimit === 1
    ? `The ${ kind } slot is in use: ${ who }. Only one runs at a time, cluster-wide: stop that one first (DELETE /tools/<its workspace>/${ kind }), or wait for its lease to end.`
    : `All ${ clusterLimit } ${ label } are in use: ${ who }. One has to be stopped first - \`tools stop ${ kind }\` in its workspace, or Stop on the Tools page - or wait for a lease to end.`;

  return { refused: true, reason: 'cluster', status: 409, message };
}

/**
 * Whether `workspace` may start a `kind`, given who holds one now.
 * Returns '' when it may, and otherwise the refusal text.
 */
export function toolSlotRefusal(kind, workspace, holders = [], now = Date.now(), opts = {}) {
  return toolSlotCheck(kind, workspace, holders, now, opts).message;
}
