// Setup, as one derived source, and the just-in-time gate every action that needs a credential calls
// (install-onboarding 3.3a; the person's rule: "open them as needed. If something is activated that
// needs creds open something then to set it up").
//
//   setupStatus()                     the steps as they stand now (synchronous; `checked` false until read)
//   watchSetupStatus(cb)              cb now and on every change; answers the stop
//   refreshSetupStatus(fresh?)        read the sources again, after a save
//   requireSetup(steps, why)          true when every step listed is done, asking in place for each that is
//                                     not; false when the person cancels. Never throws, never navigates.
//   credentialMissing(service)        whether a credential is missing or broken now, read the same way and never
//                                     asked; null when it could not be read.
//
// The rules are setup-status.mjs's. This file reads the sources: the install's state, the person's
// secret keys, GitHub's word on their token (asked from the browser), dev-api's GET /system/health,
// their preferences, who may use Dev (administrators only) and their workspaces. It writes nothing
// itself; the prompts it opens write, and only once dev-api answers (`canAct`).
import { reactive, watch as vueWatch } from 'vue';
import { storeScopeRun } from './store-scope.mjs';
import { installState } from './install-state';
import { whenAdminKnown } from './install-gate';
import {
  setSecretKeys, secretValue, currentOwner, devFetch, DEV_API, meNow, readMe,
} from './api';
import { meRecordAgentOwn } from './me-record.mjs';
import { readPrefs, onPrefs, patchPrefs } from './prefs';
import { watch as watchApi } from './events';
import { setupStatusOf, setupCredentialMissing } from './setup-status.mjs';
import { checkSavedGithubToken, GithubTokenVerdict } from './github-token-check';
import { answeredState, loadAnswered, markAnswered } from './answered';
import { openSetupPrompt, setupPromptHosted } from './setup-prompt';
import {
  requireAuthor, requireAws, requireRancherOauth, requireCertEmail, awsMissing, rancherOauthMissing, certEmailMissing, onConnectionSaved,
} from './connect';
import { promptForSecret } from './secret-prompt';
import { askAgentSignin, requireAgentSignin, agentSignedInAt } from './agent-signin';
import { signinHealth, signinPreviewHealth } from './agent-signin.mjs';
import { dashboardApp } from './dashboard-app';
import { DEV_PRODUCT, BLANK_CLUSTER, SETUP_ROUTE } from './config/constants';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export type SetupNeed = 'github' | 'agent' | 'jira' | 'figma' | 'confluence' | 'vpn' | 'author' | 'aws' | 'registry' | 'rancher-oauth' | 'cert-email';
export type SetupState = 'done' | 'todo' | 'running' | 'blocked' | 'failed';
/** Who can use Dev: administrators only, until per-person access ships (the person's decision). */
export type AccessChoice = 'admins';
export type SetupStepId = 'cluster' | 'github' | 'agent' | 'access' | 'first-work' | 'jira' | 'figma' | 'confluence' | 'vpn' | 'notes-backup';

export interface SetupStep {
  id: SetupStepId;
  label: string;
  /** One sentence: why it is needed, and where it is stored. */
  why: string;
  required: boolean;
  state: SetupState;
  detail?: string;
  /** cluster: install rows ready of all. */
  progress?: { done: number; total: number };
  tokenUrl?: string;
  /** The person chose "Later" (prefs.setupLater). */
  later?: boolean;
  /** Open this step's prompt (or the setup page, for cluster and access); answers whether it was finished. */
  start?(): Promise<boolean>;
}

export interface SetupStatus {
  /** False until the install was probed and whether the person is an admin is known: draw nothing setup-ish before. */
  checked: boolean;
  phase: string;
  admin: boolean;
  /** dev-api answers and nothing is being set up: buttons that write may be pressed. */
  canAct: boolean;
  /** Every required step is done. */
  ready: boolean;
  steps: SetupStep[];
  /** Who may use Dev: administrators only, for now. */
  access: AccessChoice;
  /** An admin's cluster waits on their "Set up now", is being set up, or is broken: the home route goes to the setup page. */
  adminSetupNeeded: boolean;
  /** This person's GitHub login, from their own token. */
  viewerLogin: string;
  /**
   * The person has an agent of their own (design B3, multi-user P2.13): GET /me's `agentPod`, true with no record (a
   * dev-api from before phase 2), null until GET /me answers. What exists only for an agent is drawn only when true.
   */
  agentOwn: boolean | null;
  /** The person's record is finished: GET /me answered a record without `finish`. */
  finished: boolean;
}

/** The sources, as last read. `null` is "not read yet". */
const sources = reactive<{
  keys: string[] | null;
  github: GithubTokenVerdict | null;
  health: Json;
  prefs: Json;
  workspaces: { owner: string }[] | null;
  owner: string;
  /** The sources were read once: setup says nothing before (`checked`). */
  read: boolean;
}>({
  keys: null, github: null, health: null, prefs: null, workspaces: null, owner: '', read: false,
});

const listeners = new Set<(s: SetupStatus) => void>();
let started = false;
let current: SetupStatus = withStarts(setupStatusOf({ install: installState, agentOwn: null }));
let lastRead = 0;
let reading: Promise<void> | null = null;

/** How often the sources that nothing pushes are read again while a page is open. */
const READ_EVERY_MS = 5 * 60_000;
/** How often it is looked at whether they are due, so a read that failed is tried again this soon. */
const READ_AGAIN_MS = 15_000;
/** A refresh asked for within this of the last one is answered with what was read. */
const FRESH_MS = 30_000;

function goToSetup(hash = ''): Promise<boolean> {
  const router = dashboardApp()?.config?.globalProperties?.$router;

  router?.push({ name: SETUP_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, ...(hash ? { hash } : {}) }).catch(() => {});

  return Promise.resolve(false);
}

function withStarts(status: Json): SetupStatus {
  const starts: Record<string, () => Promise<boolean>> = {
    cluster:    () => goToSetup(),
    github:     () => openSetupPrompt('github'),
    agent:      () => askAgentSignin(null, { cli: sources.prefs?.cli || 'claude' }),
    jira:       () => promptForSecret('jira'),
    figma:      () => promptForSecret('figma'),
    confluence: () => promptForSecret('confluence'),
    vpn:        () => promptForSecret('vpn'),
  };

  return {
    ...status,
    steps: status.steps.map((step: Json) => (starts[step.id] ? { ...step, start: starts[step.id] } : step)),
  };
}

function recompute(): void {
  current = withStarts(setupStatusOf({
    install: installState,
    keys:    sources.keys,
    github:  sources.github,
    // A sign-in made in this browser stands over a health read older than it (the CLI is read every five minutes).
    health:  signinHealth(sources.health, { signedInAt: agentSignedInAt(), agySignedInAt: agentSignedInAt('agy') }),
    prefs:   sources.prefs,
    laterHere:  laterHere(),
    workspaces: sources.workspaces,
    owner:      sources.owner,
    // Before Workbench is up there is no store to read, and that it is not up is what setup has to say.
    read:       sources.read || ['needs-consent', 'bootstrapping', 'needs-admin'].includes(installState.phase),
    me:         meNow.record,
    agentOwn:   meRecordAgentOwn(meNow.record, meNow.known),
  }));
  for (const listener of [...listeners]) {
    try {
      listener(current);
    } catch {
      // A listener's own failure is its business.
    }
  }
}

/** Read everything nothing pushes: the keys, GitHub's word on the token, access, workspaces. */
function readSources(): Promise<void> {
  if (!reading) {
    reading = (async() => {
      const owner = await currentOwner().catch(() => '');

      sources.owner = owner;
      // With no place for a store yet nothing is saved. Any other failure is not an answer: what was read before stands,
      // and before the first read setup says nothing, where it asked a connected person to connect GitHub.
      const keys = await setSecretKeys().catch((e: Json) => (e?.status === 409 && (meNow.known || meNow.finish) ? [] as string[] : null));

      if (keys) {
        const token = keys.includes('GH_TOKEN') ? await secretValue('GH_TOKEN').catch(() => '') : '';

        sources.keys = keys;
        sources.github = token ? await checkSavedGithubToken(token) : null;
        sources.read = true;
        lastRead = Date.now();
      }
      // Every workspace is an administrator's list (decision 17): nobody else's page asks for it.
      if (installState.devApiReachable && installState.admin === true) {
        const workspaces = await devFetch(`${ DEV_API }/workspaces`, { timeoutMs: 15_000 }).catch(() => null);

        if (Array.isArray(workspaces?.workspaces)) {
          sources.workspaces = workspaces.workspaces.map((w: Json) => ({ owner: String(w?.owner || '') }));
        }
      }
    })().finally(() => {
      reading = null;
    });
  }

  return reading;
}

/**
 * The health the setup reads, followed: /system/health on an administrator's page; on anyone else's their own agent's
 * sign-ins, GET /me/usage's `cli` (decision 17), since the cluster's health answers an administrator only. Nothing is
 * asked before Rancher says which.
 */
function watchHealth(): void {
  whenAdminKnown().then((admin) => {
    if (admin) {
      watchApi('/system/health', (value: Json) => {
        sources.health = value && typeof value === 'object' ? value : null;
      }, { every: 60_000 });

      return;
    }
    watchApi('/me/usage', (value: Json) => {
      sources.health = value?.cli && typeof value.cli === 'object' ? { cli: value.cli } : null;
    }, { every: 60_000, read: () => devFetch(`${ DEV_API }/me/usage`, { timeoutMs: 10_000 }) });
  }).catch(() => undefined);
}

function start(): void {
  if (started) {
    return;
  }
  started = true;
  // Started once per tab, so it runs in the tab's scope: in the first caller's, the watchers below stopped when that
  // component unmounted and setup was never derived again (store-scope.mjs).
  storeScopeRun(follow);
}

function follow(): void {
  vueWatch(() => [installState.phase, installState.checked, installState.admin, installState.devApiReachable, installState.steps.map((s) => s.status).join()], recompute);
  vueWatch(sources, recompute, { deep: true });
  vueWatch(() => answeredState.map, recompute);
  vueWatch(() => [meNow.known, meNow.record], recompute);
  loadAnswered().then(recompute).catch(() => {});
  // dev-api's own documents are watched once it answers this person: for somebody it refuses they would
  // only be a 403 every minute.
  let healthWatched = false;
  const whenUp = (up: boolean) => {
    if (!up) {
      return;
    }
    readSources().catch(() => {});
    readMe().catch(() => undefined);
    if (!healthWatched) {
      healthWatched = true;
      watchHealth();
    }
  };

  vueWatch(() => installState.devApiReachable, whenUp);
  whenUp(installState.devApiReachable);
  onPrefs((prefs) => {
    sources.prefs = prefs;
  });
  readPrefs().then((prefs) => {
    sources.prefs = prefs;
  }).catch(() => {});
  readSources().catch(() => {});
  setInterval(() => {
    if (Date.now() - lastRead >= READ_EVERY_MS && typeof document !== 'undefined' && !document.hidden) {
      readSources().catch(() => {});
    }
  }, READ_AGAIN_MS);
  recompute();
}

/** The steps as they stand now. */
export function setupStatus(): SetupStatus {
  start();

  return current;
}

/** `cb` now, and on every change; answers the stop. */
export function watchSetupStatus(cb: (s: SetupStatus) => void): () => void {
  start();
  listeners.add(cb);
  Promise.resolve().then(() => {
    if (listeners.has(cb)) {
      cb(current);
    }
  });

  return () => {
    listeners.delete(cb);
  };
}

/** Read the sources again (only if the last read is older than half a minute, unless `fresh`), and answer the status. */
export async function refreshSetupStatus(fresh = false): Promise<SetupStatus> {
  start();
  if (fresh || Date.now() - lastRead > FRESH_MS) {
    await readSources().catch(() => {});
  } else if (reading) {
    await reading.catch(() => {});
  }
  recompute();

  return current;
}

/** The dev-api health document as last heard, for the status chip. */
export function setupHealth(): Json {
  start();

  return signinPreviewHealth(signinHealth(sources.health, { signedInAt: agentSignedInAt(), agySignedInAt: agentSignedInAt('agy') }), typeof window === 'undefined' ? '' : window.location.search);
}

/** The integrations put off in this browser (answered.ts): `later:<id>`. */
function laterHere(): string[] {
  return Object.keys(answeredState.map).filter((k) => k.startsWith('later:')).map((k) => k.slice('later:'.length));
}

/**
 * Put an optional integration off: it stops being offered, and still prompts when something needs it.
 * Kept in this browser at once, so it holds across a refresh whatever dev-api does, and in the person's
 * preferences too, which a dev-api older than `setupLater` refuses: that refusal changes nothing here.
 */
export async function setupLater(id: SetupStepId): Promise<void> {
  markAnswered(`later:${ id }`);
  recompute();
  if (current.canAct) {
    await patchPrefs([{ op: 'add', path: 'setupLater', value: id }]).catch(() => undefined);
  }
}

/**
 * The gate. Every listed step that is not done gets its own prompt, in order: GitHub and the coding
 * agent their focused prompts, an integration its keys. True once all are done; false the moment the
 * person cancels one. With no page mounted that can draw a prompt (the drawer opened on a Rancher page),
 * the action goes ahead as it did before the gate. `ctx.cli` is the assistant the press starts, when it is known: each
 * is asked for its own sign-in only (V105), and without one it is what a new conversation starts with (`newCliNow`).
 */
export async function requireSetup(needs: SetupNeed[], why: string, ctx: { repo?: string; cli?: string } = {}): Promise<boolean> {
  try {
    start();
    // Without an agent of their own, a press that needs the agent opens the panel to design B3's line and starts
    // nothing, before anything else is asked: nobody connects GitHub for a press that can't run (design review R2-S2).
    // While GET /me has not answered this waits for it (R2-S1), on any page, since the panel is on every page.
    if (needs.includes('agent') && await agentOwnNow() === false) {
      await import('./overlay').then(({ openAssistant }) => openAssistant(), () => undefined);

      return false;
    }
    if (!setupPromptHosted()) {
      return true;
    }
    if (!current.checked || sources.keys === null) {
      await refreshSetupStatus();
    }
    for (const need of needs) {
      // Anything that will commit: the first time, who commits and where it is pushed are confirmed (P3, 3.3).
      if (need === 'author') {
        if (!await requireAuthor(ctx.repo || 'rancher/dashboard')) {
          return false;
        }
        continue;
      }
      if (need === 'aws') {
        if (!await requireAws()) {
          return false;
        }
        continue;
      }
      if (need === 'rancher-oauth') {
        if (!await requireRancherOauth()) {
          return false;
        }
        continue;
      }
      if (need === 'cert-email') {
        if (!await requireCertEmail()) {
          return false;
        }
        continue;
      }
      if (need === 'registry') {
        if (!(sources.keys?.includes('PRIME_REGISTRY_USER') && sources.keys?.includes('PRIME_REGISTRY_PASSWORD'))) {
          if (!await promptForSecret('registry', why)) {
            return false;
          }
          await refreshSetupStatus(true);
        }
        continue;
      }
      // The coding agent: Claude Code's sign-in, asked before the agent starts when dev-api reads it signed out (the
      // fresh-install test, B4: a fix started signed out stopped at once on "Not logged in"). Its choice is never asked.
      if (need === 'agent') {
        if (!await requireAgentSignin(sources.health, ctx.cli || await newCliNow())) {
          return false;
        }
        continue;
      }
      const step = current.steps.find((s) => s.id === need);

      if (!step || step.state === 'done') {
        continue;
      }
      if (need === 'github') {
        if (!await openSetupPrompt('github', why)) {
          return false;
        }
        await refreshSetupStatus(true);
        if (current.steps.find((s) => s.id === 'github')?.state !== 'done') {
          return false;
        }
      } else {
        if (!await promptForSecret(need, why)) {
          return false;
        }
        await refreshSetupStatus(true);
      }
    }

    return true;
  } catch {
    // The gate must never be why an action fails: a fault here lets it run as it did before.
    return true;
  }
}

/**
 * Whether the person has an agent of their own, once GET /me has answered (me-record.mjs meRecordAgentOwn): read now if
 * it has not. null when it could not be read, which the gate takes as today's Workbench.
 */
export async function agentOwnNow(): Promise<boolean | null> {
  if (!meNow.known) {
    await readMe().catch(() => undefined);
  }

  return meRecordAgentOwn(meNow.record, meNow.known);
}

/**
 * The assistant a conversation starts with when nobody picked one: dev-api's answer, as it decides the same way when it
 * makes the conversation (launch-options.mjs launchFor). The person's preference stands in for a read that failed.
 */
async function newCliNow(): Promise<string> {
  const defaults = await devFetch(`${ DEV_API }/me/agent-defaults`, { timeoutMs: 5_000 }).catch(() => null);

  if (defaults) {
    return String(defaults.cli || 'claude');
  }
  if (sources.prefs === null) {
    sources.prefs = await readPrefs().catch(() => null);
  }

  return sources.prefs?.cli || 'claude';
}

/** A check answered this recently is answered again as it was, so a conversation's many matches ask once. */
const MISSING_FRESH_MS = 15_000;
const missingAsked = new Map<string, { at: number; answer: Promise<boolean | null> }>();
let missingForgets = false;

/**
 * Whether the credential a conversation's words name (credentialWaits, chat-transcript.mjs) is missing or broken right
 * now, by Workbench's own reading: requireSetup's decision for each need (setupCredentialMissing), with none of its
 * prompts. null when it could not be read, which a caller takes as no: words in a transcript are a reason to look,
 * never the answer.
 */
export function credentialMissing(service: string): Promise<boolean | null> {
  if (!missingForgets) {
    missingForgets = true;
    onConnectionSaved(() => missingAsked.clear());
  }
  const kept = missingAsked.get(service);

  if (kept && Date.now() - kept.at < MISSING_FRESH_MS) {
    return kept.answer;
  }
  const answer = credentialMissingNow(service).catch(() => null);

  missingAsked.set(service, { at: Date.now(), answer });

  return answer;
}

async function credentialMissingNow(service: string): Promise<boolean | null> {
  if (service === 'aws') {
    return awsMissing();
  }
  if (service === 'rancher-oauth') {
    return rancherOauthMissing();
  }
  if (service === 'cert-email') {
    return certEmailMissing();
  }
  if (service === 'github-signin') {
    // The shared browser's cookies as dev-api reads them, asked directly: reviews.ts's reader retries through a sign-in.
    // The shared browser is an administrator's until phase 4 (decision 17): anyone else's page does not ask.
    const session = installState.admin === true ? await devFetch(`${ DEV_API }/github/session`, { timeoutMs: 15_000 }).catch(() => null) : null;

    return setupCredentialMissing(service, { session });
  }
  const status = await refreshSetupStatus(true);

  return setupCredentialMissing(service, { status, keys: sources.keys, github: sources.github });
}
