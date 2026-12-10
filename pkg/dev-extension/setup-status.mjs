// What a person still has to do before Dev works for them, derived from what is already true: the
// install's phase, the person's secret keys, what GitHub said about their token, dev-api's health
// document, their preferences and their workspaces (install-onboarding 3.3a, AC 37). Nothing here is
// stored except an explicit "Later" on an optional integration (prefs.setupLater), so a reload, another
// tab or another device all see the same steps.
//
// Pure, for node tests; setup-status.ts reads the sources and adds each step's `start()`.
import { GITHUB_SCOPE_NAMES, githubTokenNewUrl } from './github-scopes.mjs';
import { meRecordFinished } from './me-record.mjs';

/** Steps in the order they are drawn. */
export const SETUP_STEP_IDS = ['cluster', 'github', 'agent', 'access', 'first-work', 'jira', 'figma', 'confluence', 'vpn', 'notes-backup'];

/** The keys each optional integration needs, all of them, in the person's own store. */
export const SETUP_INTEGRATION_KEYS = {
  jira:       ['JIRA_TOKEN'],
  figma:      ['FIGMA_API_KEY'],
  confluence: ['CONFLUENCE_TOKEN'],
  vpn:        ['VPN_REMOTE', 'VPN_USERNAME', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH'],
};

/** The scopes the token link asks for, and the link: github-scopes.mjs's one list. */
export const SETUP_GITHUB_SCOPES = GITHUB_SCOPE_NAMES;
export const SETUP_GITHUB_TOKEN_URL = githubTokenNewUrl();

/** The phases in which the person can act on the cluster: dev-api answers and nothing is being set up. */
const SETUP_CAN_ACT = ['ready', 'degraded', 'upgrading'];

const SETUP_CLI_NAMES = { claude: 'Claude Code', agy: 'Antigravity' };

function setupClusterStep(install) {
  const phase = install?.phase || 'idle';
  const rows = install?.steps || [];
  const progress = { done: rows.filter((r) => r.status === 'ready').length, total: rows.length };
  const step = {
    id: 'cluster', label: 'Workbench is running on this cluster', why: 'Workbench runs a few services in this cluster: Workbench\'s API, the agent pod and an API that Rancher serves for Workbench, which carries your writes as you.', required: true, progress,
  };

  if (phase === 'ready' || phase === 'upgrading') {
    return { ...step, state: 'done', ...(phase === 'upgrading' ? { detail: 'Updating its services.' } : {}) };
  }
  if (phase === 'degraded') {
    const failed = rows.find((r) => r.status === 'failed' || r.stuck);

    return { ...step, state: 'failed', detail: failed ? `${ failed.label }: ${ failed.reason || failed.detail }` : 'A service reported a problem.' };
  }
  if (phase === 'needs-consent') {
    return { ...step, state: 'todo', detail: 'Workbench has not been set up on this Rancher yet.' };
  }
  // dev-api not answering at all, on a page that is not an administrator's (install-state.ts, markNeedsAdmin).
  if (phase === 'needs-admin') {
    return { ...step, state: 'blocked', label: 'Workbench is not answering', detail: 'Workbench\'s services are not answering. An administrator can see why in the dev-system namespace.' };
  }

  return { ...step, state: 'running', detail: phase === 'bootstrapping' ? 'Setting up Workbench\'s services.' : 'Checking Workbench\'s services.' };
}

/** Why a saved token stopped working, in the few words the reconnect card and the inbox put in brackets. */
export function setupGithubReason(github) {
  if (github?.state === 'refused') {
    return 'it was revoked or has expired';
  }
  if (github?.state === 'missing-scope' && github?.missing?.includes('repo')) {
    return 'it is missing repo';
  }

  return 'GitHub refused it';
}

function setupGithubStep(keys, github) {
  const step = {
    id:       'github',
    label:    'Connect GitHub',
    why:      'Connect GitHub to see the pull requests and issues waiting on you.',
    required: true,
    tokenUrl: SETUP_GITHUB_TOKEN_URL,
  };

  if (!keys) {
    return { ...step, state: 'todo', detail: '' };
  }
  if (!keys.includes('GH_TOKEN')) {
    return { ...step, state: 'todo', detail: '' };
  }
  // A saved token that stopped working: one card, one sentence, one Replace token (P3, section 7).
  if (github?.fatal) {
    return {
      ...step, state: 'failed', label: 'GitHub is disconnected', detail: `Your GitHub token stopped working (${ setupGithubReason(github) }).`,
    };
  }

  return { ...step, state: 'done', ...(github?.detail ? { detail: github.detail } : {}), ...(github?.login ? { label: `GitHub: @${ github.login }` } : {}) };
}

function setupAgentStep(prefs, health) {
  // Claude Code unless the person chose another (decision D1): choosing is not a step, and the sign-in is asked
  // by the conversation that first starts it, so nothing here is required before Dev is useful.
  const cli = prefs?.cli || 'claude';
  const name = SETUP_CLI_NAMES[cli] || 'your coding agent';
  const step = {
    id: 'agent', label: `Coding agent: ${ name }`, why: 'Your agents run on your Claude account. It asks you to sign in when it first starts.', required: false,
  };
  const signin = health?.cli?.[cli];

  if (signin?.state === 'signed-out') {
    return { ...step, state: 'todo', label: `Sign ${ name } in`, detail: `${ signin.detail } Conversations stop at a sign-in prompt until someone signs it in.` };
  }

  // Not done before anyone has signed in (P3, 3.2): only a sign-in the plan-usage read saw counts.
  return { ...step, state: signin?.state === 'signed-in' ? 'done' : 'todo', ...(signin?.state === 'not-installed' ? { detail: signin.detail } : {}) };
}

function setupIntegrationStep(id, keys, later) {
  const labels = {
    jira: 'Jira', figma: 'Figma', confluence: 'Confluence', vpn: 'VPN',
  };
  const whys = {
    jira:       'Lists your team\'s SURE bugs in My Work and lets agents read Jira issues.',
    figma:      'Lets design reviews read the Figma frames an issue or pull request links.',
    confluence: 'Lets conversations search and read docs on Confluence.',
    vpn:        'Lets workspaces reach a lab\'s private network through your VPN profile.',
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
 *   me        GET /me's answer (multi-user P2.2), or null: whether the person's record is finished
 *   agentOwn  whether they have an agent of their own (me-record.mjs meRecordAgentOwn): true, false, or null while
 *             GET /me has not answered. Left out, as before phase 2: true
 */
export function setupStatusOf(src) {
  const s = src || {};
  const install = s.install || {};
  const admin = install.admin === true;
  // Put off in the person's preferences, or in this browser while dev-api does not keep `setupLater` yet.
  const later = [...new Set([...(Array.isArray(s.prefs?.setupLater) ? s.prefs.setupLater : []), ...(Array.isArray(s.laterHere) ? s.laterHere : [])])];
  const cluster = setupClusterStep(install);
  const github = setupGithubStep(s.keys, s.github);
  // Without an agent of their own the "Coding agent" step is absent (design B3), and while that is not known yet it is
  // not drawn either, so it never flashes in and out (design review R2-S1).
  const agentOwn = s.agentOwn === undefined ? true : s.agentOwn;
  const steps = [cluster, github, ...(agentOwn === true ? [setupAgentStep(s.prefs, s.health)] : [])];
  // Who can use Dev is not a choice yet (the person's decision, 2026-11-27): administrators only, until
  // per-person access ships. Said to administrators as a fact, never asked.
  const access = 'admins';

  if (admin) {
    steps.push({
      id:       'access',
      label:    'Only administrators can use Workbench',
      why:      'For now Workbench is for Rancher administrators only; per-person access is coming.',
      required: false,
      state:    'done',
    });
  }
  steps.push({
    id:       'first-work',
    label:    'Start your first piece of work',
    why:      'Pick a real issue or pull request: Workbench makes a workspace with a checkout and starts your agent on it.',
    required: false,
    state:    setupMine(s) > 0 ? 'done' : 'todo',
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
    agentOwn,
    // The person's record is finished (multi-user P2.13): the queue is theirs, so Setup's queue-owner section and the
    // bell's `github-default` item say nothing true any more (design S1). Finish's chooser decided whose the work is.
    finished:            meRecordFinished(s.me),
    queueLogin:          String(s.queue?.login || ''),
    viewerLogin:         String(s.github?.login || ''),
    sharedStoreConflict: !!(healthGithub && (healthGithub.conflict || healthGithub.ownerMissing)),
  };
}

/** The steps a credential a conversation named is read from: `failed`, or `todo` once setup was read. */
export const SETUP_MISSING_FROM_STEPS = ['github', 'jira', 'confluence', 'figma', 'vpn'];

/**
 * Whether a credential a conversation's words named (credentialWaits, chat-transcript.mjs) is missing or broken now,
 * decided as requireSetup decides each need and asking nothing. null when it could not be read, which the chat takes
 * as no:
 *   status   setupStatusOf's answer, read just now
 *   keys     the person's secret keys it was made from; empty is how a failed read of the store answers (api.ts)
 *   github   GitHub's verdict on their token: `unreachable` is a token nobody could check
 *   session  dev-api's GET /github/session, for the shared browser's sign-in
 */
export function setupCredentialMissing(service, {
  status, keys, github, session,
} = {}) {
  if (service === 'github-signin') {
    return session && session.reachable !== false && typeof session.signedIn === 'boolean' ? !session.signedIn : null;
  }
  if (!Array.isArray(keys) || !keys.length) {
    return null;
  }
  if (service === 'registry') {
    return !(keys.includes('PRIME_REGISTRY_USER') && keys.includes('PRIME_REGISTRY_PASSWORD'));
  }
  const step = SETUP_MISSING_FROM_STEPS.includes(service) ? (status?.steps || []).find((st) => st.id === service) : undefined;

  if (!step || (service === 'github' && github?.state === 'unreachable')) {
    return null;
  }

  if (step.state === 'failed') {
    return true;
  }

  return step.state === 'todo' ? (status?.checked ? true : null) : false;
}

/**
 * How many workspaces are this person's: those whose owner is theirs. Since multi-user phase 2 (P2.13) a workspace with
 * no owner is nobody's, never the cluster owner's: the owners step gives every workspace one, so one without is
 * nobody's to count, and two people would both count it.
 */
export function setupMine(src) {
  const list = Array.isArray(src?.workspaces) ? src.workspaces : [];
  const me = String(src?.owner || '');

  return me ? list.filter((w) => w?.owner === me).length : 0;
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

/**
 * Get set up's heading on My Work, from the widget's own title and the steps: "Last step · Connect GitHub" when
 * connecting GitHub is the one required step left, which is a first visit right after P2's "Dev is installed." (the
 * coordinator's wording, 2026-11-28, so the two cards agree that one step is left); "Get set up · 2 steps" when more
 * are open; the title alone when none is, or when GitHub's token stopped working (the card's own heading says so).
 */
export function setupCardTitle(title, steps = []) {
  const open = (steps || []).filter((s) => s.required && s.id !== 'cluster' && s.state === 'todo');

  if (open.length === 1 && open[0].id === 'github') {
    return 'Last step · Connect GitHub';
  }

  return open.length ? `${ title } · ${ open.length } step${ open.length === 1 ? '' : 's' }` : title;
}
