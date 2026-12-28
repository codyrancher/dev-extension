// The cluster's own settings: what used to be written into this extension's code as one person's
// repositories, hosts and team, and is now one ConfigMap on the cluster, dev-system/dev-settings.
//
// One document, read by the page (through Rancher, as the person), by dev-api and by
// external-services-api, each through `devSettingsFrom` here, so the three read a key the same way.
// A value set in a service's Deployment env (the DEV_* names below) wins over the ConfigMap, as it
// did before the ConfigMap existed. Every key may be unset, and unset is safe and quiet: the feature
// that needs it is off, or says in one line which key is missing. Nothing falls back to a person or an
// account; the two exceptions are hosts, the Jira and Confluence servers, which are fixed rather than
// configured (the person, 2026-11-30): unset, they are SUSE's. pkg/dev-extension/CLAUDE.md lists the keys.
//
// Pure, and shared: dev-api and external-services-api inline it (scripts/server-bundle.mjs), so every
// top-level name starts with `devSettings`/`DEV_SETTINGS_`.

export const DEV_SETTINGS_NAMESPACE = 'dev-system';
export const DEV_SETTINGS_MAP = 'dev-settings';
/** How long a service keeps what it read before it reads the ConfigMap again: a change is seen within it. */
export const DEV_SETTINGS_HOLD_MS = 30_000;

/** Each key, the env var that overrides it, and what it is for. */
export const DEV_SETTINGS_KEYS = {
  extensionRepo: {
    env: 'DEV_EXTENSION_REPO', about: 'owner/name of this extension\'s own repository: live dev, Ship and the release runner build it. Unset: all three are off',
  },
  skillsRepo: {
    env: 'DEV_AI_SKILLS_REPO', about: 'owner/name of the repository the agents\' skills come from. Unset: no skills are installed from a repository',
  },
  jiraBase: {
    env: 'DEV_JIRA_BASE', about: 'https address of the Jira server. Unset: SUSE\'s Jira, which is fixed rather than configured',
  },
  confluenceBase: {
    env: 'DEV_CONFLUENCE_BASE', about: 'https address of the Confluence server. Unset: SUSE\'s Confluence, which is fixed rather than configured',
  },
  jiraQueue: {
    env: 'DEV_JIRA_QUEUE', about: 'JSON: the saved filter per queue ({"filters":{"new":1,...},"dashboard":2,"teamField":"customfield_1","team":"UI"}). Unset: My Work shows no Jira queues',
  },
  releasePlanning: {
    env: 'DEV_RELEASE_PLANNING', about: 'JSON: the Releases page\'s sources ({"page":"<Confluence page id>","dashboard":"owner/name","rancher":"owner/name","dynamicContent":"owner/name"}). Unset: there is no Releases page',
  },
  jiraTriageOwner: {
    env: 'DEV_JIRA_TRIAGE_OWNER', about: 'the Jira login a bug is assigned to when it needs a UI engineer, with an optional label after a space or as JSON {"login","label"}. Unset: the step asks who',
  },
  instanceAdminOrgs: {
    env: 'DEV_INSTANCE_ADMIN_ORGS', about: 'GitHub organization ids whose members are administrators of every new Rancher instance, separated by commas. Unset: only the creator and dev-instance-admins',
  },
  labPage: {
    env: 'DEV_LAB_PAGE', about: 'the id of the Confluence page whose table lists the shared lab instances (GET /lab). Unset: GET /lab says no lab page is set and reads nothing',
  },
  suseLab: {
    env: 'DEV_SUSE_LAB', about: 'on or off: Show SUSE lab connections. Unset: on when one is connected',
  },
  devApiCallerProof: {
    env: 'DEV_API_CALLER_PROOF', about: 'report or enforce: whether dev-api refuses a caller its route does not allow, or serves it and counts it on /system/calls. Unset: enforce where ui-aggregator-api serves this cluster\'s pages, report elsewhere',
  },
  devApiWorkspaceProof: {
    env: 'DEV_API_WORKSPACE_PROOF', about: 'compat, report or enforce: whether a workspace command without a proof acts as the workspace\'s owner on a person\'s route (compat, counted; report, counted as a refusal too) or as nobody. Unset: enforce where ui-aggregator-api serves this cluster\'s pages, compat elsewhere',
  },
  hooksEnabled: {
    env: 'DEV_HOOKS_ENABLED', about: 'true or false: whether Live Hooks run for everyone on this Rancher. Unset: true (on)',
  },
  hooksToolsEnabled: {
    env: 'DEV_HOOKS_TOOLS_ENABLED', about: 'true or false: whether user-defined tool hooks can be started on this Rancher. Unset: true (on)',
  },
  hooksToolsUsers: {
    env: 'DEV_HOOKS_TOOLS_USERS', about: 'JSON array of users granted permission to add and start user tools ([{id,login,name}] or user ids). Unset: []',
  },
  hooksToolsImages: {
    env: 'DEV_HOOKS_TOOLS_IMAGES', about: 'JSON array or newline/comma list of allowed registry/image prefixes for user tools. Unset: quay.io, ghcr.io, docker.io/library',
  },
  hooksToolsLimits: {
    env: 'DEV_HOOKS_TOOLS_LIMITS', about: 'JSON ceilings for user tools ({"cpu":2,"memory":"4Gi","maxRunning":2,"maxLeaseHours":8}). Unset: defaults',
  },
  capacity: {
    env: 'DEV_CAPACITY', about: 'JSON: when new work waits for room ({"guard":"off","governor":"off","setupsAtOnce":2,"reserveCores":2,"reservePercent":15,"busyAt":75,"fullAt":90,"memoryBusyAt":80,"memoryFullAt":90}, any of them). Unset: those numbers, with both on',
  },
  // No env: the agent pod reads the ConfigMap itself, so an env here would name another connection than it takes.
  claudeConnection: {
    about: 'JSON {"via":"aws"|"login","workspace","region"}: how new conversations connect. Unset: the login',
  },
};

export const DEV_SETTINGS_HOOKS_TOOLS_IMAGES_DEFAULT = Object.freeze(['quay.io', 'ghcr.io', 'docker.io/library']);
export const DEV_SETTINGS_HOOKS_TOOLS_LIMITS_DEFAULT = Object.freeze({
  cpu: 2, memory: '4Gi', maxRunning: 2, maxLeaseHours: 8,
});

const DEV_SETTINGS_REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
/** A Claude Platform on AWS workspace id, and an AWS region: the shapes claudeConnection accepts (claude-connection.mjs shares them). */
export const DEV_SETTINGS_CLAUDE_WORKSPACE = /^wrkspc_[A-Za-z0-9]{6,64}$/;
export const DEV_SETTINGS_CLAUDE_REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;

/** The Jira and Confluence servers when nothing sets them: fixed, not configured (the person, 2026-11-30). */
export const DEV_SETTINGS_FIXED = { jiraBase: 'https://jira.suse.com', confluenceBase: 'https://confluence.suse.com' };

function devSettingsText(data, env, key) {
  const fromEnv = env?.[DEV_SETTINGS_KEYS[key].env];

  return String((fromEnv !== undefined && fromEnv !== '' ? fromEnv : data?.[key]) ?? '').trim();
}

function devSettingsRepo(value) {
  return DEV_SETTINGS_REPO.test(value) ? value : '';
}

function devSettingsBase(value) {
  try {
    const url = new URL(value);

    return /^https?:$/.test(url.protocol) && url.host ? `${ url.protocol }//${ url.host }${ url.pathname.replace(/\/+$/, '') }` : '';
  } catch {
    return '';
  }
}

function devSettingsJson(value) {
  if (!value) {
    return null;
  }
  try {
    const parsed = JSON.parse(value);

    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** The Jira queue's ids: each category's saved filter, the dashboard, and the team field triage sets. */
function devSettingsQueue(value) {
  const doc = devSettingsJson(value);

  if (!doc) {
    return null;
  }
  const filters = {};

  for (const [id, filter] of Object.entries(doc.filters || {})) {
    if (/^[a-z-]+$/.test(id) && /^\d+$/.test(String(filter))) {
      filters[id] = Number(filter);
    }
  }
  const dashboard = /^\d+$/.test(String(doc.dashboard ?? '')) ? Number(doc.dashboard) : null;
  const teamField = /^customfield_\d+$/.test(String(doc.teamField || '')) ? doc.teamField : '';
  const team = typeof doc.team === 'string' ? doc.team.trim().slice(0, 100) : '';

  return Object.keys(filters).length || dashboard || teamField ? {
    filters, dashboard, teamField, team
  } : null;
}

/**
 * The Releases page's sources: the Confluence planning page and the three repositories its checks read. Every one is
 * needed, so a value missing any of them is unset rather than half a page.
 */
function devSettingsReleasePlanning(value) {
  const doc = devSettingsJson(value);
  const out = doc && /^\d{1,20}$/.test(String(doc.page ?? '')) ? { page: String(doc.page) } : null;

  for (const key of ['dashboard', 'rancher', 'dynamicContent']) {
    if (out) {
      out[key] = devSettingsRepo(String(doc[key] || ''));
    }
  }

  return out && out.dashboard && out.rancher && out.dynamicContent ? out : null;
}

/**
 * How Claude Code connects: `{ via, workspace, region }`, `via` 'aws' or 'login'. AWS needs both its workspace and its
 * region, or it is unset; the login keeps the last ones so a switch back finds them filled in.
 */
function devSettingsClaude(value) {
  const doc = devSettingsJson(value);
  const workspace = DEV_SETTINGS_CLAUDE_WORKSPACE.test(String(doc?.workspace || '')) ? doc.workspace : '';
  const region = DEV_SETTINGS_CLAUDE_REGION.test(String(doc?.region || '')) ? doc.region : '';

  if (doc?.via === 'aws') {
    return workspace && region ? { via: 'aws', workspace, region } : null;
  }

  return doc?.via === 'login' ? { via: 'login', workspace, region } : null;
}

function devSettingsTriageOwner(value, label) {
  const doc = value.startsWith('{') ? devSettingsJson(value) : null;
  const login = String(doc ? doc.login || '' : value.split(/\s+/)[0]).trim();
  const name = String(doc ? doc.label || '' : label || value.split(/\s+/).slice(1).join(' ')).trim();

  return /^[A-Za-z0-9._@-]{1,100}$/.test(login) ? { login, label: name || login } : null;
}

/** Granted user-tool authors (`[{ id, login, name }]`), deduplicated by id. */
function devSettingsHooksToolsUsers(value) {
  if (!value) {
    return [];
  }
  let raw = null;

  if (value.startsWith('[')) {
    raw = devSettingsJson(value);
  }
  const items = Array.isArray(raw) ? raw : value.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  const seen = new Set();

  for (const item of items) {
    const id = String(typeof item === 'string' ? item : (item?.id || '')).trim();

    if (!id || seen.has(id) || !/^[A-Za-z0-9._:@-]{1,120}$/.test(id)) {
      continue;
    }
    seen.add(id);
    out.push({
      id,
      login: typeof item === 'object' && item ? String(item.login || '').trim().slice(0, 120) : '',
      name:  typeof item === 'object' && item ? String(item.name || '').trim().slice(0, 120) : '',
    });
  }

  return out;
}

/** Allowed image registry/repo prefixes for user tools (`D4`); empty string falls back to stock defaults. */
function devSettingsHooksToolsImages(value) {
  if (!value) {
    return [...DEV_SETTINGS_HOOKS_TOOLS_IMAGES_DEFAULT];
  }
  let list = null;

  if (value.startsWith('[')) {
    const parsed = devSettingsJson(value);

    if (Array.isArray(parsed)) {
      list = parsed;
    }
  }
  if (!list) {
    list = value.split(/[\r\n,]+/);
  }
  const out = [];
  const seen = new Set();

  for (const item of list) {
    const clean = String(item || '').trim().replace(/\/+$/, '');

    if (!clean || /\s/.test(clean) || clean.includes('..') || seen.has(clean)) {
      continue;
    }
    seen.add(clean);
    out.push(clean);
  }

  return out;
}

/** Ceilings for user tools (`D5`), clamped to positive sane bounds. */
function devSettingsHooksToolsLimits(value) {
  const def = DEV_SETTINGS_HOOKS_TOOLS_LIMITS_DEFAULT;
  const doc = value ? devSettingsJson(value) : null;

  if (!doc || Array.isArray(doc)) {
    return { ...def };
  }
  const rawCpu = Number(doc.cpu);
  const cpu = Number.isFinite(rawCpu) && rawCpu > 0 ? Math.min(Math.max(rawCpu, 0.1), 64) : def.cpu;
  const rawMem = String(doc.memory || '').trim();
  const memory = /^\d+(?:\.\d+)?(?:Ki|Mi|Gi|Ti|K|M|G|T)$/.test(rawMem) ? rawMem : def.memory;
  const rawMax = Math.floor(Number(doc.maxRunning));
  const maxRunning = Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(rawMax, 20) : def.maxRunning;
  const rawLease = Math.floor(Number(doc.maxLeaseHours));
  const maxLeaseHours = Number.isFinite(rawLease) && rawLease >= 1 ? Math.min(rawLease, 24) : def.maxLeaseHours;

  return {
    cpu, memory, maxRunning, maxLeaseHours,
  };
}

/**
 * The settings from the ConfigMap's data and an env, each key checked and anything that does not
 * fit its shape taken as unset: `{ extensionRepo, skillsRepo, jiraBase, confluenceBase, jiraQueue,
 * releasePlanning, jiraTriageOwner, instanceAdminOrgs, labPage, suseLab, devApiCallerProof, devApiWorkspaceProof, claudeConnection }`.
 */
export function devSettingsFrom(data = {}, env = {}) {
  return {
    extensionRepo:        devSettingsRepo(devSettingsText(data, env, 'extensionRepo')),
    skillsRepo:           devSettingsRepo(devSettingsText(data, env, 'skillsRepo')),
    jiraBase:             devSettingsBase(devSettingsText(data, env, 'jiraBase')) || DEV_SETTINGS_FIXED.jiraBase,
    confluenceBase:       devSettingsBase(devSettingsText(data, env, 'confluenceBase')) || DEV_SETTINGS_FIXED.confluenceBase,
    jiraQueue:            devSettingsQueue(devSettingsText(data, env, 'jiraQueue')),
    releasePlanning:      devSettingsReleasePlanning(devSettingsText(data, env, 'releasePlanning')),
    jiraTriageOwner:      devSettingsTriageOwner(devSettingsText(data, env, 'jiraTriageOwner'), env?.DEV_JIRA_TRIAGE_OWNER_LABEL),
    instanceAdminOrgs:    [...new Set(devSettingsText(data, env, 'instanceAdminOrgs').split(/[\s,]+/).filter((id) => /^\d{1,12}$/.test(id)))],
    labPage:              /^\d{1,20}$/.test(devSettingsText(data, env, 'labPage')) ? devSettingsText(data, env, 'labPage') : '',
    suseLab:              ['on', 'off'].includes(devSettingsText(data, env, 'suseLab')) ? devSettingsText(data, env, 'suseLab') : '',
    devApiCallerProof:    ['report', 'enforce'].includes(devSettingsText(data, env, 'devApiCallerProof')) ? devSettingsText(data, env, 'devApiCallerProof') : '',
    devApiWorkspaceProof: ['compat', 'report', 'enforce'].includes(devSettingsText(data, env, 'devApiWorkspaceProof')) ? devSettingsText(data, env, 'devApiWorkspaceProof') : '',
    hooksEnabled:         devSettingsText(data, env, 'hooksEnabled').toLowerCase() !== 'false',
    hooksToolsEnabled:    devSettingsText(data, env, 'hooksToolsEnabled').toLowerCase() !== 'false',
    hooksToolsUsers:      devSettingsHooksToolsUsers(devSettingsText(data, env, 'hooksToolsUsers')),
    hooksToolsImages:     devSettingsHooksToolsImages(devSettingsText(data, env, 'hooksToolsImages')),
    hooksToolsLimits:     devSettingsHooksToolsLimits(devSettingsText(data, env, 'hooksToolsLimits')),
    // As text: capacitySettingsFrom (capacity.mjs) takes the default for whatever in it is no number in range.
    capacity:             devSettingsText(data, env, 'capacity'),
    claudeConnection:     devSettingsClaude(devSettingsText(data, {}, 'claudeConnection')),
  };
}

let devSettingsNow = devSettingsFrom();

/** What this process (or page) takes the settings to be from now on. */
export function devSettingsUse(settings) {
  devSettingsNow = settings || devSettingsFrom();

  return devSettingsNow;
}

/** The settings as last read; every key unset until something has read them. */
export function devSettings() {
  return devSettingsNow;
}

/** The one line a feature that needs `key` says while it is unset. */
export function devSettingsMissing(key) {
  return `${ key } is not set: it is a key of the ConfigMap ${ DEV_SETTINGS_NAMESPACE }/${ DEV_SETTINGS_MAP }.`;
}

/**
 * Dev's own repositories, derived and never listed: the extension's and the skills', each also
 * without a `-priv` suffix, which is how a private repository's public mirror is named. Lowercased.
 */
export function devSettingsOwnRepos(settings = devSettingsNow) {
  const out = new Set();

  for (const repo of [settings.extensionRepo, settings.skillsRepo]) {
    if (repo) {
      out.add(repo.toLowerCase());
      out.add(repo.toLowerCase().replace(/-priv$/, ''));
    }
  }

  return [...out];
}

// ── The default skills repository (onboarding P4, D1) ──────────────────────────────────────────────────────────
//
// A new installation's agents follow a default skills repository whose name is put into the chart when a release is
// published (scripts/release-site.sh, DEFAULT_SKILLS_REPO) and is never in this tree. Helm writes it onto Dev's own
// UIPlugin as plugin metadata, where dev-api reads it. The cluster's `skillsRepo` (or DEV_AI_SKILLS_REPO) replaces it
// outright; with neither, agents have no skills and a Start says so (S1).

/** The UIPlugin metadata key the published chart carries the default under. */
export const DEV_SETTINGS_SKILLS_DEFAULT_KEY = 'dev.rancher.io/default-skills-repo';
/** Dev's own UIPlugin, where Rancher installs the chart. */
export const DEV_SETTINGS_PLUGIN = { namespace: 'cattle-ui-plugin-system', name: 'dev-extension' };

/** The default skills repository a UIPlugin's chart named, or '' for none or one not shaped owner/name. */
export function devSettingsSkillsDefault(plugin) {
  return devSettingsRepo(String(plugin?.spec?.plugin?.metadata?.[DEV_SETTINGS_SKILLS_DEFAULT_KEY] ?? '').trim());
}

/**
 * The skills repository in use and where it came from: `chosen` (the cluster's `skillsRepo`, or DEV_AI_SKILLS_REPO,
 * which wins over it), `default` (the published chart's), or none (`repo` '' and `source` '').
 */
export function devSettingsSkills(settings = devSettingsNow, defaultRepo = '') {
  if (settings?.skillsRepo) {
    return { repo: settings.skillsRepo, source: 'chosen' };
  }
  const repo = devSettingsRepo(String(defaultRepo || ''));

  return repo ? { repo, source: 'default' } : { repo: '', source: '' };
}

/**
 * A reader for a service: `get(path)` answers the ConfigMap (or throws, with `status` 404 when there
 * is none), and the answer is held DEV_SETTINGS_HOLD_MS and taken as the process's settings. A
 * ConfigMap that cannot be read keeps what was read last.
 */
export function devSettingsReader({ get, env = {}, now = () => Date.now() }) {
  let at = -Infinity;
  let pending = null;

  // `force` reads it now: a check right after a page saved a key (Settings → Skills' change) must see the new value.
  return async function read(force = false) {
    if (!force && now() - at < DEV_SETTINGS_HOLD_MS) {
      return devSettingsNow;
    }
    if (!pending) {
      pending = get(`/api/v1/namespaces/${ DEV_SETTINGS_NAMESPACE }/configmaps/${ DEV_SETTINGS_MAP }`)
        .then((map) => devSettingsUse(devSettingsFrom(map?.data || {}, env)))
        .catch((e) => (Number(e?.status) === 404 ? devSettingsUse(devSettingsFrom({}, env)) : devSettingsNow))
        .finally(() => {
          at = now();
          pending = null;
        });
    }

    return pending;
  };
}
