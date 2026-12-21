// Workspaces page filter (consistent with My Work's NextUpFilterBar and WorkbenchFilterField):
// one filter string holding free text and qualifier terms (`repo:`, `role:`, `state:`, plus `-` exclusions),
// with picker options and counts computed within the rest of the active filter so every number says what
// choosing it will show. Pure JavaScript so `node --test` loads it directly.
import { IDENTITY_DEFAULT_REPO, identityOf } from './workspace-identity.mjs';
import { ROLES } from './workspace-roles.mjs';
import { RUN_STATES, workspaceHits } from './workspace-inventory.mjs';
import { nextUpRepoId } from './next-up-filter.mjs';

const lower = (v) => String(v || '').trim().toLowerCase();

/**
 * The repository a workspace is about, `owner/name` in lower case, or '' when it names none.
 * Reads `workspace.repo` first, then any GitHub link in `status.links`, falling back to
 * `IDENTITY_DEFAULT_REPO` for issue/PR workspaces that predate explicit repo values.
 */
export function workspaceRepoOf(workspace, status = null) {
  const direct = nextUpRepoId(workspace?.repo || '');

  if (direct && !direct.endsWith('/*')) {
    return direct;
  }
  for (const link of Array.isArray(status?.links) ? status.links : []) {
    const gh = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/\d+/i.exec(String(link?.url || ''));

    if (gh) {
      return lower(gh[1]);
    }
  }
  const id = identityOf(workspace);

  if (id.kind === 'fix' || id.kind === 'review') {
    return IDENTITY_DEFAULT_REPO;
  }

  return '';
}

/**
 * Split a filter string into tokens while keeping quoted phrases together, so values with spaces
 * stay intact and qualifier terms (`repo:`, `role:`, `state:`) are read cleanly.
 */
function tokenize(query) {
  const out = [];
  const text = String(query || '');
  let i = 0;

  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) {
      i++;
    }
    if (i >= text.length) {
      break;
    }
    let token = '';
    let quote = '';

    while (i < text.length) {
      const ch = text[i];

      if (quote) {
        if (ch === quote) {
          quote = '';
        } else {
          token += ch;
        }
        i++;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        i++;
      } else if (/\s/.test(ch)) {
        break;
      } else {
        token += ch;
        i++;
      }
    }
    if (token) {
      out.push(token);
    }
  }

  return out;
}

/**
 * Parse a Workspaces filter string into structured qualifiers (`repos`, `roles`, `states`, each with
 * `include` and `exclude` lists) and the remaining free-text `text` query.
 */
export function parseWorkspaceFilter(query) {
  const repos = { include: [], exclude: [] };
  const roles = { include: [], exclude: [] };
  const states = { include: [], exclude: [] };
  const free = [];
  const buckets = { repo: repos, role: roles, state: states };

  for (const token of tokenize(query)) {
    const match = /^(-?)(repo|role|state):(.*)$/i.exec(token);

    if (!match) {
      free.push(token);
      continue;
    }
    const neg = match[1] === '-';
    const key = lower(match[2]);
    const values = match[3].split(',').map(lower).filter(Boolean);

    if (!values.length) {
      continue;
    }
    const list = neg ? buckets[key].exclude : buckets[key].include;

    for (const v of values) {
      if (!list.includes(v)) {
        list.push(v);
      }
    }
  }

  return {
    repos,
    roles,
    states,
    text: free.join(' '),
  };
}

/** Whether a workspace's `owner/name` matches a `repo:` term (`owner/name` or `owner/*`). */
function repoMatchesTerm(repo, term) {
  if (!repo) {
    return false;
  }

  return term.endsWith('/*') ? repo.startsWith(term.slice(0, -1)) : repo === term;
}

/**
 * Whether a workspace row passes a parsed filter. `ignore` omits one qualifier (`repo`, `role`, or
 * `state`) so that picker counts rows within the rest of the active filter, matching My Work's pickers.
 */
export function workspaceFilterMatches(row, parsed, { scope = 'mine', ignore = '' } = {}) {
  const f = typeof parsed === 'string' ? parseWorkspaceFilter(parsed) : (parsed || parseWorkspaceFilter(''));

  if (f.text) {
    const q = lower(f.text);
    const hit = workspaceHits(row.workspace, row.status, f.text) ||
      (scope === 'all' && (
        lower(row.ownerName).includes(q) ||
        lower(row.workspace?.owner).includes(q)
      ));

    if (!hit) {
      return false;
    }
  }
  if (ignore !== 'repo') {
    const repo = lower(row.repo || '');

    if (f.repos.include.length && !f.repos.include.some((term) => repoMatchesTerm(repo, term))) {
      return false;
    }
    if (f.repos.exclude.length && f.repos.exclude.some((term) => repoMatchesTerm(repo, term))) {
      return false;
    }
  }
  if (ignore !== 'role') {
    const role = lower(row.role || '');

    if (f.roles.include.length && !f.roles.include.includes(role)) {
      return false;
    }
    if (f.roles.exclude.length && f.roles.exclude.includes(role)) {
      return false;
    }
  }
  if (ignore !== 'state') {
    const state = lower(row.run?.state || '');

    if (f.states.include.length && !f.states.include.includes(state)) {
      return false;
    }
    if (f.states.exclude.length && f.states.exclude.includes(state)) {
      return false;
    }
  }

  return true;
}

/**
 * Repository picker groups for Workspaces (`{ total, owners }`), matching `nextUpRepoGroups`'s shape:
 * every repository present in `rows` grouped by owner, counted within the rest of the active filter,
 * sorted by count descending then total descending then name.
 */
export function workspaceRepoGroups(rows = [], query = '', { scope = 'mine', search = '' } = {}) {
  const parsed = parseWorkspaceFilter(query);
  const inRest = rows.filter((row) => workspaceFilterMatches(row, parsed, { scope, ignore: 'repo' }));
  const counts = new Map();
  const every = new Map();

  for (const row of rows) {
    const repo = lower(row.repo || '');

    if (repo && repo.includes('/')) {
      every.set(repo, (every.get(repo) || 0) + 1);
      counts.set(repo, 0);
    }
  }
  for (const row of inRest) {
    const repo = lower(row.repo || '');

    if (repo && repo.includes('/')) {
      counts.set(repo, (counts.get(repo) || 0) + 1);
    }
  }
  for (const asked of parsed.repos.include) {
    const id = nextUpRepoId(asked);

    if (id && !id.endsWith('/*') && !counts.has(id)) {
      counts.set(id, 0);
    }
  }

  const q = lower(search);
  const byOwner = new Map();

  for (const [id, count] of counts) {
    if (q && !id.includes(q)) {
      continue;
    }
    const [owner, name] = id.split('/');

    if (!byOwner.has(owner)) {
      byOwner.set(owner, {
        id: `${ owner }/*`, owner, count: 0, total: 0, repos: [],
      });
    }
    const group = byOwner.get(owner);

    group.repos.push({
      id, name, count, total: every.get(id) || 0,
    });
    group.count += count;
    group.total += every.get(id) || 0;
  }

  const byOrder = (a, b) => b.count - a.count || b.total - a.total || a.id.localeCompare(b.id);
  const owners = [...byOwner.values()]
    .map((group) => ({ ...group, repos: group.repos.sort(byOrder) }))
    .sort(byOrder);

  return {
    total: inRest.length,
    owners,
  };
}

/**
 * Role picker options (`{ total, items }`), each `{ id, label, count, chosen }`, counted within the
 * rest of the active filter. Keeps any role present in `rows` or currently selected in the query.
 */
export function workspaceRoleOptions(rows = [], query = '', { scope = 'mine' } = {}) {
  const parsed = parseWorkspaceFilter(query);
  const inRest = rows.filter((row) => workspaceFilterMatches(row, parsed, { scope, ignore: 'role' }));
  const present = new Set(rows.map((row) => lower(row.role)));
  const counts = new Map();

  for (const row of inRest) {
    const role = lower(row.role);

    if (role) {
      counts.set(role, (counts.get(role) || 0) + 1);
    }
  }
  const items = ROLES
    .filter((role) => present.has(role.id) || parsed.roles.include.includes(role.id))
    .map((role) => ({
      id:     role.id,
      label:  role.label,
      count:  counts.get(role.id) || 0,
      chosen: parsed.roles.include.includes(role.id),
    }));

  return { total: inRest.length, items };
}

/**
 * State picker options (`{ total, items }`), each `{ id, label, count, chosen }`, counted within the
 * rest of the active filter. Keeps any run state present in `rows` or currently selected in the query.
 */
export function workspaceStateOptions(rows = [], query = '', { scope = 'mine' } = {}) {
  const parsed = parseWorkspaceFilter(query);
  const inRest = rows.filter((row) => workspaceFilterMatches(row, parsed, { scope, ignore: 'state' }));
  const present = new Set(rows.map((row) => lower(row.run?.state)));
  const counts = new Map();

  for (const row of inRest) {
    const state = lower(row.run?.state);

    if (state) {
      counts.set(state, (counts.get(state) || 0) + 1);
    }
  }
  const items = Object.keys(RUN_STATES)
    .filter((id) => present.has(id) || parsed.states.include.includes(id))
    .map((id) => ({
      id,
      label:  RUN_STATES[id].label,
      count:  counts.get(id) || 0,
      chosen: parsed.states.include.includes(id),
    }));

  return { total: inRest.length, items };
}
