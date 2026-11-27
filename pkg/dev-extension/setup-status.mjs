// What a person still has to do before Dev works for them, derived from what is already true: the
// install's phase, the person's secret keys, what GitHub said about their token, dev-api's health
// document, their preferences and their workspaces (install-onboarding 3.3a, AC 37). Nothing here is
// stored except an explicit "Later" on an optional integration (prefs.setupLater), so a reload, another
// tab or another device all see the same steps.
//
// Pure, for node tests; setup-status.ts reads the sources and adds each step's `start()`.

/** Steps in the order they are drawn. */
export const SETUP_STEP_IDS = ['cluster', 'github', 'agent', 'access', 'first-work', 'jira', 'figma', 'confluence', 'vpn', 'notes-backup'];

/** The keys each optional integration needs, all of them, in the person's own store. */
export const SETUP_INTEGRATION_KEYS = {
  jira:       ['JIRA_TOKEN'],
  figma:      ['FIGMA_API_KEY'],
  confluence: ['CONFLUENCE_TOKEN'],
  vpn:        ['VPN_USERNAME', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH'],
};

/** The scopes Dev's token link asks for: `project` rather than `read:project`, since moving a card on a board writes. */
export const SETUP_GITHUB_SCOPES = ['repo', 'read:user', 'project'];
export const SETUP_GITHUB_TOKEN_URL = 'https://github.com/settings/tokens/new?description=Rancher+Dev&scopes=repo,read:user,project';

/** The phases in which the person can act on the cluster: dev-api answers and nothing is being set up. */
const SETUP_CAN_ACT = ['ready', 'degraded', 'upgrading'];

const SETUP_CLI_NAMES = { claude: 'Claude Code', agy: 'Antigravity' };

function setupClusterStep(install) {
  const phase = install?.phase || 'idle';
  const rows = install?.steps || [];
  const progress = { done: rows.filter((r) => r.status === 'ready').length, total: rows.length };
  const step = {
    id: 'cluster', label: 'Dev is running on this cluster', why: 'Dev runs a few services in this cluster: an API, the agent pod and an aggregated API that carries your writes as you.', required: true, progress,
  };

  if (phase === 'ready' || phase === 'upgrading') {
    return { ...step, state: 'done', ...(phase === 'upgrading' ? { detail: 'Updating its services.' } : {}) };
  }
  if (phase === 'degraded') {
    const failed = rows.find((r) => r.status === 'failed' || r.stuck);

    return { ...step, state: 'failed', detail: failed ? `${ failed.label }: ${ failed.reason || failed.detail }` : 'A service reported a problem.' };
  }
  if (phase === 'needs-consent') {
    return { ...step, state: 'todo', detail: 'Dev has not been set up on this Rancher yet.' };
  }
  // Somebody who is not an administrator: for now only administrators use Dev (the person's decision), so
  // nothing here promises access, and nothing says it opens by itself.
  if (phase === 'needs-admin' && (install?.devApiStatus >= 500 || install?.devApiStatus === 0)) {
    return { ...step, state: 'blocked', label: 'Dev is not answering', detail: 'Dev\'s services are not answering. An administrator can see why in the dev-system namespace.' };
  }
  if (phase === 'needs-admin' || phase === 'no-access') {
    return { ...step, state: 'blocked', label: 'Dev is for administrators for now', detail: 'Only Rancher administrators can use Dev on this Rancher for now; per-person access is coming.' };
  }

  return { ...step, state: 'running', detail: phase === 'bootstrapping' ? 'Setting up Dev\'s services.' : 'Checking Dev\'s services.' };
}

function setupGithubStep(keys, github) {
  const step = {
    id:       'github',
    label:    'Connect GitHub',
    why:      'Dev reads the pull requests and issues waiting on you, and your agents clone and push with it. The token is stored in your own Secret on this cluster.',
    required: true,
    tokenUrl: SETUP_GITHUB_TOKEN_URL,
  };

  if (!keys) {
    return { ...step, state: 'todo', detail: 'Checking your token…' };
  }
  if (!keys.includes('GH_TOKEN')) {
    return { ...step, state: 'todo', detail: 'No GitHub token yet.' };
  }
  if (github?.fatal) {
    return { ...step, state: 'failed', label: 'Replace your GitHub token', detail: github.detail };
  }

  return { ...step, state: 'done', ...(github?.detail ? { detail: github.detail } : {}), ...(github?.login ? { label: `GitHub: @${ github.login }` } : {}) };
}

function setupAgentStep(prefs, health) {
  const cli = prefs?.cli || '';
  const name = SETUP_CLI_NAMES[cli] || 'your coding agent';
  const step = {
    id: 'agent', label: 'Choose your coding agent', why: 'It runs in every workspace. Its login is shared by everyone on this Rancher; per-person logins are coming.', required: true,
  };

  if (!cli) {
    return { ...step, state: 'todo', detail: 'Pick Claude Code or Antigravity, and the model and effort new conversations start with.' };
  }
  const signin = health?.cli?.[cli];

  if (signin?.state === 'signed-out') {
    return { ...step, state: 'todo', label: `Sign ${ name } in`, detail: `${ signin.detail } Conversations stop at a sign-in prompt until someone signs it in.` };
  }

  return { ...step, state: 'done', label: `Coding agent: ${ name }`, ...(signin?.state === 'not-installed' ? { detail: signin.detail } : {}) };
}

function setupIntegrationStep(id, keys, later) {
  const labels = {
    jira: 'Jira', figma: 'Figma', confluence: 'Confluence', vpn: 'VPN',
  };
  const whys = {
    jira:       'Lists your team\'s SURE bugs in My Work and lets agents read Jira issues.',
    figma:      'Lets design reviews read the Figma frames an issue or pull request links.',
    confluence: 'Lets conversations search and read docs on Confluence.',
    vpn:        'Lets workspaces reach internal networks through SUSE InfraVPN.',
  };
  const need = SETUP_INTEGRATION_KEYS[id];
  const set = !!keys && need.every((k) => keys.includes(k));

  return {
    id, label: labels[id], why: whys[id], required: false, state: set ? 'done' : 'todo', ...(later.includes(id) && !set ? { later: true } : {}),
  };
}

/**
 * The whole status from its sources:
 *   install   installState: { checked, phase, devApiReachable, devApiStatus, admin, steps }
 *   keys      the person's secret keys, or null while unread
 *   github    what GitHub said about their token (github-token.mjs's verdict), or null
 *   queue     the My Work queue's `{ login, reason }`, or null
 *   health    dev-api's GET /system/health, or null
 *   prefs     the person's preferences (cli, setupLater, notesBackup)
 *   laterHere  integrations put off in this browser (answered.ts), until dev-api keeps `setupLater`
 *   workspaces  every workspace's `{ owner }`, or null while unread
 *   owner     this person's owner id (what a workspace's dev.rancher.io/owner label holds)
 *   read      the sources above have been read once: nothing is said about setup before
 */
export function setupStatusOf(src) {
  const s = src || {};
  const install = s.install || {};
  const admin = install.admin === true;
  // Put off in the person's preferences, or in this browser while dev-api does not keep `setupLater` yet.
  const later = [...new Set([...(Array.isArray(s.prefs?.setupLater) ? s.prefs.setupLater : []), ...(Array.isArray(s.laterHere) ? s.laterHere : [])])];
  const cluster = setupClusterStep(install);
  const github = setupGithubStep(s.keys, s.github);
  const agent = setupAgentStep(s.prefs, s.health);
  const steps = [cluster, github, agent];
  // Who can use Dev is not a choice yet (the person's decision, 2026-11-27): administrators only, until
  // per-person access ships. Said to administrators as a fact, never asked.
  const access = 'admins';

  if (admin) {
    steps.push({
      id:       'access',
      label:    'Only administrators can use Dev',
      why:      'For now Dev is for Rancher administrators only; per-person access is coming.',
      required: false,
      state:    'done',
    });
  }
  steps.push({
    id:       'first-work',
    label:    'Start your first piece of work',
    why:      'Pick a real issue or pull request: Dev makes a workspace with a checkout and starts your agent on it.',
    required: false,
    state:    setupMine(s, admin) > 0 ? 'done' : 'todo',
  });
  for (const id of ['jira', 'figma', 'confluence', 'vpn']) {
    steps.push(setupIntegrationStep(id, s.keys, later));
  }
  steps.push({
    id:       'notes-backup',
    label:    'Notes backup',
    why:      'Backs Strata\'s notes up once a day to a private GitHub repository of yours.',
    required: false,
    state:    s.prefs?.notesBackup ? 'done' : 'todo',
    ...(s.prefs?.notesBackup ? { detail: s.prefs.notesBackup === 'enabled' ? 'On' : 'Off' } : {}),
    ...(later.includes('notes-backup') && !s.prefs?.notesBackup ? { later: true } : {}),
  });

  const phase = install.phase || 'idle';
  // Nothing setup-ish is said until the install was probed, whether the person is an admin is known, and
  // the person's own sources were read once: before that a set-up person would read as not set up.
  const checked = !!install.checked && install.admin !== null && install.admin !== undefined && !!s.read;
  const healthGithub = s.health?.github || null;

  return {
    checked,
    phase,
    admin,
    canAct:              !!install.devApiReachable && SETUP_CAN_ACT.includes(phase),
    ready:               steps.filter((st) => st.required).every((st) => st.state === 'done'),
    steps,
    access,
    // Only the cluster sends an administrator to the setup page: waiting on their "Set up now", still being set
    // up, or broken in a way only they can fix. Who can use Dev is asked where it matters (the person's rule:
    // open things as they are needed), never by redirecting anybody.
    adminSetupNeeded:    admin && checked && (['needs-consent', 'bootstrapping'].includes(phase) || cluster.state === 'failed'),
    queueLogin:          String(s.queue?.login || ''),
    viewerLogin:         String(s.github?.login || ''),
    sharedStoreConflict: !!(healthGithub && (healthGithub.conflict || healthGithub.ownerMissing)),
  };
}

/**
 * How many workspaces are this person's. A workspace made before the owner label existed, or listed by a
 * dev-api older than its `owner` field, is the cluster owner's: one person per cluster was the rule then.
 * The cluster owner is the person whose GitHub token runs the queue (the queue's login is theirs), or with
 * either login unknown, an admin.
 */
export function setupMine(src, admin) {
  const list = Array.isArray(src?.workspaces) ? src.workspaces : [];
  const me = String(src?.owner || '');
  const queueLogin = String(src?.queue?.login || '');
  const viewerLogin = String(src?.github?.login || '');
  const clusterOwner = queueLogin && viewerLogin ? queueLogin === viewerLogin : !!admin;

  return list.filter((w) => (w?.owner ? !!me && w.owner === me : clusterOwner)).length;
}

/**
 * Whether saving a GitHub token now would make a second store hold one with nobody named to answer the
 * calls nobody can place (F38): the My Work queue and every automation would then stop for everyone.
 * `health` is GET /system/health; `holdsOwn` says this person's own store already holds one (replacing
 * your own token never adds a store).
 */
export function setupGithubWouldConflict(health, holdsOwn) {
  const g = health?.github;

  if (!g) {
    return false;
  }

  return !g.named && (Number(g.holding) || 0) >= 1 && !holdsOwn;
}
