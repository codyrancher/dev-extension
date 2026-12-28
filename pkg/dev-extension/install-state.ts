// Reactive cluster bootstrap, upgrade, and readiness state shared between the background
// installers (api.ts, main.ts, install-gate.ts), the readiness reads (install-readiness.ts), the
// status chip and DevShell.vue.
//
// The phase rules are install-phase.mjs's, so node tests run them. A row is ready when the cluster
// says its thing runs (install-readiness.ts), not when the function that created it returned; a row
// running past twice its typical time is stuck and carries the pod's own reason; and "Updating
// cluster services" shows only while a Deployment is really rolling.
import { reactive, ref } from 'vue';
import { UI_AGG_APISERVICE } from './ui-aggregator-api/names.mjs';
import { uiAggOnGroup } from './ui-aggregator-group.mjs';
import {
  INSTALL_TYPICAL_MS, INSTALL_DEGRADED_GRACE_MS, installPhaseNext, installStepStuck, installHealthFinish,
} from './install-phase.mjs';
import { previewBrowserRow, previewArrivingRow } from './install-previews.mjs';
import { INSTALL_KEPT, installMessage } from './install-messages.mjs';
import { meRecordFinishForm } from './me-record.mjs';
import { SHARED_BROWSER_USE } from './browser-session.mjs';
import { markSetupPending, releaseSetupHold } from './setup-hold.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export type InstallStepStatus = 'pending' | 'running' | 'ready' | 'failed';
export type InstallPhase = 'idle' | 'needs-consent' | 'bootstrapping' | 'upgrading' | 'ready' | 'degraded' | 'needs-admin' | 'needs-finish';

export interface InstallStep {
  id: string;
  label: string;
  status: InstallStepStatus;
  detail: string;
  /** Direct Rancher Explorer URL so an admin can inspect the underlying resource or pod logs. */
  href: string;
  resourceLabel: string;
  /** When this row started running (ms), 0 when it is not running. */
  startedAt: number;
  /** How long this row usually takes; twice this is stuck. */
  typicalMs: number;
  /** Running for more than twice its typical time (install-phase.mjs). */
  stuck: boolean;
  /** What the cluster says is in the way (a pod's ImagePullBackOff), '' when nothing is. */
  reason: string;
  /** The failure in a person's words, from install-messages.mjs: what failed, the reason quoted, the fix. */
  failure: { id: string; what: string; quote: string; fix: string } | null;
  /** When this row first started in this tab (ms), kept after it is ready, for "took 1 min 12 s". */
  firstStartedAt: number;
  /** How long it took to become ready, 0 until it is. */
  tookMs: number;
  /** Does not hold the gate: Dev opens without it (the shared browser, P2's R10). */
  optional: boolean;
  /** A second line while it runs ("Making the workspace templates"), '' for none. */
  doing: string;
  /** What its pod is downloading (install-messages.mjs installDownloadOf), null when nothing is: not slow, not stuck. */
  downloading: InstallDownload | null;
  /** While it is ready, when its newest container started running (ms, the cluster's clock), 0 otherwise. */
  runningSince: number;
  /** Its state in words of its own, in place of the ones every row has. */
  said?: string;
}

export interface InstallDownload {
  image: string;
  size: string;
  /** When its first try began (ms, the cluster's clock). */
  since: number;
  tries: number;
  /** The kubelet is pulling now; false while it waits out its back-off after an interrupted try. */
  pulling: boolean;
  /** The last try's reason when it was cut off partway, '' otherwise. */
  interrupted: string;
}

function step(id: string, label: string, detail: string, href: string, resourceLabel: string, optional = false): InstallStep {
  return {
    id, label, status: 'pending', detail, href, resourceLabel, startedAt: 0, typicalMs: (INSTALL_TYPICAL_MS as Record<string, number>)[id] || 60_000, stuck: false, reason: '', failure: null, firstStartedAt: 0, tookMs: 0, optional, doing: '', downloading: null, runningSince: 0,
  };
}

export const installState = reactive<{
  phase: InstallPhase;
  devApiReachable: boolean;
  /** The HTTP status of the last failed probe of dev-api (403 is no access), 0 for no answer at all. */
  devApiStatus: number;
  checked: boolean;
  retrying: boolean;
  /** Whether the person is a Rancher administrator: null until the shell's management store says (install-gate.ts). */
  admin: boolean | null;
  /** The Deployments being rolled onto a new source right now, by name: what "Updating cluster services" means. */
  writing: Record<string, number>;
  /** Since when something has been failing (ms), 0 when nothing is. */
  failingSince: number;
  problems: Record<string, string>;
  steps: InstallStep[];
  /**
   * This tab watched setup reach ready and has not pressed Continue yet: the gate shows "Dev is installed." (P2's R14).
   * Every other tab, and this one after a reload, simply shows Dev's pages.
   */
  readyCard: boolean;
  /** When setup started on this cluster (the marker on dev-system), 0 when it is not running. */
  setupStartedAt: number;
  /** When rows 1 to 7 were all ready, for "Set up in 5 min 40 s". */
  setupDoneAt: number;
  /** Setup was started by a tab that went away, and this one carries it on (A5). */
  interrupted: boolean;
  /** Another tab is running setup: this one reads the rows and starts nothing (R12). */
  following: boolean;
  /** What an earlier Dev left here (install-checks.mjs's installLeftover): `none`, `services`, `newer`, `terminating`, `folders`. */
  leftover: { kind: string; line: Json | null };
  /**
   * The gate found Workbench set up here before this load (install-gate.ts): a dev-api that has not answered yet is
   * the link's or the moment's, not setup's, and never holds the page (the person, 2026-12-07, on a phone in London
   * with the cluster in Phoenix: "I now sometimes see this page when I reload").
   */
  setUp: boolean;
  /**
   * The setup isn't finished: GET /me's `finish` (me-record.mjs), '' when it is. `whose` is a question for an
   * administrator, about the notes and conversations an earlier Workbench kept.
   */
  finish: '' | 'needed' | 'setup' | 'whose';
  /** What became of those, for the setup's last card (install-messages.mjs installKeptLine). */
  kept: { how: '' | 'back' | 'theirs' | 'left' | 'said'; name: string };
  /**
   * GET /me was refused (403) as well as dev-api's /live: someone with no road to Workbench, refused by Rancher before
   * dev-api sees the call. The gate draws its no-access state on every page, and nothing is read after it (design review
   * R4-M1). It is an end: the page does not ask again.
   */
  noAccess: boolean;
}>({
  phase:           'idle',
  devApiReachable: false,
  devApiStatus:    0,
  checked:         false,
  retrying:        false,
  admin:           null,
  writing:         {},
  failingSince:    0,
  problems:        {},
  readyCard:       false,
  setupStartedAt:  0,
  setupDoneAt:     0,
  interrupted:     false,
  following:       false,
  leftover:        { kind: 'none', line: null },
  setUp:           false,
  finish:          '',
  kept:            { how: '', name: '' },
  noAccess:        false,
  // The rows of P2's design 1.4, in order: each thing on the consent card has one (install-objects.mjs maps them).
  steps:           [
    step('cluster', 'Cluster check', 'Creates the two namespaces, then asks the cluster whether it admits the agent pod', '/dashboard/c/local/explorer/namespace/dev-system', 'namespace/dev-system'),
    step('rbac', 'Permissions', 'Roles and bindings', '/dashboard/c/local/explorer/rbac.authorization.k8s.io.clusterrolebinding/dev-agents-cluster-admin', 'clusterrolebinding/dev-agents-cluster-admin'),
    step('extApi', 'External services API', 'Handles GitHub, Jira, and Confluence requests', '/dashboard/c/local/explorer/apps.deployment/dev-system/external-services-api', 'deployment/external-services-api'),
    step('devApi', 'Workbench\'s API', 'Manages workspaces, automations, notes, and live events', '/dashboard/c/local/explorer/apps.deployment/dev-system/dev-api', 'deployment/dev-api'),
    step('uiAgg', 'API that Rancher serves for Workbench', 'Carries your writes as you, and the page\'s streams', `/dashboard/c/local/explorer/apiregistration.k8s.io.apiservice/${ UI_AGG_APISERVICE }`, `apiservice/${ UI_AGG_APISERVICE }`),
    step('apps', 'Workspace types and templates', 'Provides workspace templates and installations', '/dashboard/c/local/explorer/apiextensions.k8s.io.customresourcedefinition/appinstances.appsplus.io', 'crd/appinstances.appsplus.io'),
    step('agent', 'Agent pod and its folders on the node', 'Runs conversations and terminal panes', '/dashboard/c/local/explorer/apps.deployment/dev-agents/agent', 'deployment/agent'),
    step('browser', 'Shared browser', `Agents drive it to ${ SHARED_BROWSER_USE }`, '/dashboard/c/local/explorer/apps.deployment/dev-system/github-browser', 'deployment/github-browser', true),
  ],
});

// The API row names the APIService of the group this cluster uses (install-names.ts).
uiAggOnGroup(() => {
  const row = installState.steps.find((s) => s.id === 'uiAgg');

  if (row) {
    row.href = `/dashboard/c/local/explorer/apiregistration.k8s.io.apiservice/${ UI_AGG_APISERVICE }`;
    row.resourceLabel = `apiservice/${ UI_AGG_APISERVICE }`;
  }
});

/** How long a roll is believed to be under way when nothing reads it finishing: the readiness loop normally does. */
const WRITING_FORGET_MS = 3 * 60_000;

let retryHandler: (() => Promise<void>) | null = null;
let phaseTimer: ReturnType<typeof setTimeout> | null = null;
let stuckTicker: ReturnType<typeof setInterval> | null = null;

let verifyHandler: (() => Promise<void>) | null = null;

export function registerInstallRetry(fn: () => Promise<void>) {
  retryHandler = fn;
}

/** The readiness reads (install-readiness.ts), registered here so the installers in api.ts can ask for them without importing them. */
export function registerInstallVerify(fn: () => Promise<void>) {
  verifyHandler = fn;
}

/** Read the rows back from the cluster now, and keep reading while anything is coming up. */
export async function verifyInstallNow(): Promise<void> {
  await verifyHandler?.().catch(() => undefined);
}

/** When this page first drew `?browser-preview=arriving`, and its clock, which ticks only for that preview. */
let arrivingFrom = 0;
const arrivingClock = ref(0);

/** `?browser-preview=arriving`'s row: downloading, then up, as its clock moves (install-previews.mjs). */
function arrivingRow(search: string): InstallStep | null {
  if (!arrivingFrom) {
    if (!previewArrivingRow(search, 0, 0)) {
      return null;
    }
    arrivingFrom = Date.now();
    setInterval(() => {
      arrivingClock.value = Date.now();
    }, 1000);
  }

  return previewArrivingRow(search, Math.max(arrivingClock.value, arrivingFrom), arrivingFrom) as InstallStep | null;
}

/**
 * The shared browser's setup row: the one reading Tools and Settings say it from (lap 4's N1), so the two never
 * disagree about whether it is downloading, failed or up. `?browser-preview=` draws a state instead, for a capture
 * (install-previews.mjs), and changes nothing else.
 */
export function sharedBrowserRow(): InstallStep | null {
  return (previewBrowserRow(window.location.search) as InstallStep | null) || arrivingRow(window.location.search) || installState.steps.find((s) => s.id === 'browser') || null;
}

export function setInstallStep(id: string, status: InstallStepStatus, detail?: string, reason?: string) {
  const row = installState.steps.find((s) => s.id === id);

  if (row) {
    if (status === 'running' && row.status !== 'running') {
      row.startedAt = Date.now();
      row.firstStartedAt = row.firstStartedAt || row.startedAt;
    } else if (status === 'ready' && row.status !== 'ready') {
      row.tookMs = row.firstStartedAt ? Date.now() - row.firstStartedAt : 0;
      row.startedAt = 0;
    } else if (status !== 'running') {
      row.startedAt = 0;
    }
    if (status !== 'running') {
      row.downloading = null;
    }
    if (status === 'ready') {
      row.failure = null;
      row.doing = '';
    }
    row.status = status;
    if (reason !== undefined) {
      row.reason = reason;
    } else if (status === 'ready') {
      row.reason = '';
    }
    if (detail !== undefined) {
      row.detail = detail;
    } else if (status === 'running') {
      row.detail = 'Configuring and waiting for readiness…';
    } else if (status === 'ready') {
      row.detail = 'Ready';
    }
  }
  syncPhase();
}

export function noteInstallStateProblem(key: string, why: string | null) {
  if (why) {
    installState.problems[key] = why;
  } else {
    delete installState.problems[key];
  }
  syncPhase();
}

/** What the last probe of dev-api said: reachable, or the status it failed with (0 for no answer). */
export function markDevApiReachable(reachable: boolean, status = 0) {
  installState.devApiReachable = reachable;
  installState.devApiStatus = reachable ? 0 : status;
  installState.checked = true;
  if (reachable) {
    installState.noAccess = false;
    releaseSetupHold();
  }
  syncPhase();
}

/** /live and GET /me both refused with 403: the gate's no-access state (design review R4-M1). */
export function markNoAccess() {
  installState.noAccess = true;
  markDevApiReachable(false, 403);
}

/**
 * Which form of Finish `/system/health` says the cluster waits on (install-phase.mjs installHealthFinish). Since
 * multi-user R2 GET /me answers 409 until Finish is done, so this is how a page learns it then (P2.15).
 */
export function finishOfHealth(health: Json): string {
  return installHealthFinish(health);
}

/** The row for what an earlier Workbench kept, undefined when it kept nothing this page knows of. */
export function keptRow(): InstallStep | undefined {
  return installState.steps.find((s) => s.id === 'kept');
}

/** That row's state, the row made the first time. `why` is what refused it, for a failure. */
export function markKept(status: InstallStepStatus, why = '') {
  if (!keptRow()) {
    installState.steps.push(step('kept', INSTALL_KEPT.label, '', '/dashboard/c/local/explorer/apps.deployment/dev-system/dev-api', 'deployment/dev-api'));
  }
  const row = keptRow() as InstallStep;
  const words: Record<string, string> = { running: INSTALL_KEPT.running, ready: INSTALL_KEPT.ready, pending: installState.finish === 'whose' ? INSTALL_KEPT.asks : '' };

  row.said = words[status] || '';
  row.failure = status === 'failed' ? installMessage('kept', {}, why) : null;
  setInstallStep('kept', status, '', why);
}

/** Whether the setup isn't finished, and in which form (GET /me's `finish`, me-record.mjs). */
export function markFinish(form: string) {
  const row = keptRow();

  installState.finish = meRecordFinishForm({ finish: form });
  if (installState.finish === 'whose' && installState.admin !== false) {
    // An answer on its way stays, and so does one that was refused, until Retry setup.
    if (!row || (row.status !== 'running' && (row.status !== 'failed' || installState.retrying))) {
      markKept('pending');
    }
  } else if (row && !installState.finish && !installState.setupStartedAt) {
    // Back without a setup on this page, as after an update: the setup page lists what runs, and this is over.
    installState.steps = installState.steps.filter((s) => s !== row);
  }
  syncPhase();
}

/** The person is not an admin, and dev-api is not answering at all (5xx or no answer): the gate's "not answering" card. */
export function markNeedsAdmin() {
  installState.checked = true;
  if (!installState.devApiReachable) {
    installState.phase = 'needs-admin';
  }
}

/** An admin on a cluster where Dev was never set up: nothing is created until they say so (install-gate.ts). */
export function markNeedsConsent() {
  installState.checked = true;
  installState.phase = 'needs-consent';
  markSetupPending();
}

export function markAdmin(admin: boolean) {
  installState.admin = admin;
}

/**
 * The install pass began. It no longer says "Updating" by itself: a pass that finds everything current
 * writes nothing, and that is most page loads (F9). Only a pass on a cluster whose dev-api is not
 * answering shows the bootstrap card.
 */
export function markInstallStarted() {
  if (!installState.devApiReachable && installState.phase !== 'needs-consent' && !installState.setUp) {
    installState.phase = 'bootstrapping';
  }
  syncPhase();
}

/** A Deployment is being rolled onto a new source: the one moment "Updating cluster services" is true. */
export function markInstallWriting(name: string) {
  installState.writing = { ...installState.writing, [name]: Date.now() };
  syncPhase();
}

/** That roll has finished, as the readiness read saw it. */
export function markInstallWritten(name: string) {
  if (installState.writing[name]) {
    const { [name]: _done, ...rest } = installState.writing;

    installState.writing = rest;
    syncPhase();
  }
}

export function markInstallCompleted() {
  syncPhase();
}

/** Re-apply the rules: the phase, each row's stuck mark, and the timers that will change them later. */
export function syncPhase() {
  const now = Date.now();

  for (const [name, at] of Object.entries(installState.writing)) {
    if (now - at > WRITING_FORGET_MS) {
      const { [name]: _gone, ...rest } = installState.writing;

      installState.writing = rest;
    }
  }
  for (const row of installState.steps) {
    const stuck = installStepStuck(row, now);

    if (row.stuck !== stuck) {
      row.stuck = stuck;
    }
  }
  const next = installPhaseNext({
    phase:        installState.phase,
    reachable:    installState.devApiReachable,
    checked:      installState.checked,
    steps:        installState.steps,
    problems:     installState.problems,
    writing:      Object.keys(installState.writing).length > 0,
    failingSince: installState.failingSince,
    finish:       installState.finish,
    admin:        installState.admin,
    setUp:        installState.setUp,
  }, now);

  installState.phase = next.phase as InstallPhase;
  installState.failingSince = next.failingSince;

  // Look again when the grace runs out, so a failure that lasts becomes `degraded` without another event.
  if (phaseTimer) {
    clearTimeout(phaseTimer);
    phaseTimer = null;
  }
  if (next.failingSince && next.phase !== 'degraded') {
    phaseTimer = setTimeout(syncPhase, Math.max(1_000, next.failingSince + INSTALL_DEGRADED_GRACE_MS - now));
  }
  // And while a row runs or a roll is believed under way, every few seconds, so stuck and the roll's end are seen.
  const moving = installState.steps.some((s) => s.status === 'running') || Object.keys(installState.writing).length > 0;

  if (moving && !stuckTicker) {
    stuckTicker = setInterval(syncPhase, 5_000);
  } else if (!moving && stuckTicker) {
    clearInterval(stuckTicker);
    stuckTicker = null;
  }
}

/**
 * The installers once more on this load, without Retry setup's extras (no back-off kick, no early agent): a tab that
 * just installed the release it already runs, whose own installers ran before that release was there (release-install.ts).
 */
export async function rerunInstall(): Promise<void> {
  await retryHandler?.();
}

export async function retryClusterInstall(): Promise<void> {
  if (!retryHandler || installState.retrying) {
    return;
  }
  installState.retrying = true;
  try {
    await retryHandler();
  } finally {
    installState.retrying = false;
  }
}

/**
 * Whether the Cluster check passed on this page (P2's R11): the agent's installer (main.ts) waits for it, so no
 * workload is created on a cluster that refuses the agent pod. Settled once per page; a Retry that passes settles a
 * fresh one.
 */
let clusterCheckedResolve: ((ok: boolean) => void) | null = null;
let clusterChecked: Promise<boolean> = new Promise((resolve) => {
  clusterCheckedResolve = resolve;
});

export function resolveClusterChecked(ok: boolean): void {
  if (clusterCheckedResolve) {
    clusterCheckedResolve(ok);
    clusterCheckedResolve = null;
  } else if (ok) {
    clusterChecked = Promise.resolve(true);
  }
}

export function whenClusterChecked(): Promise<boolean> {
  return clusterChecked;
}

/**
 * Whether this page's services installer (api.ts, ensureWorkspaceApi: external-services-api, dev-api, ui-aggregator-api)
 * has finished, either way. Outside a setup the agent's installer (main.ts) waits for it: a release that changes the
 * agent pod's template rolls that pod, and a page driven from inside it goes with it. Rolled first, it took such a page
 * down after external-services-api and before dev-api, and 0.3.889 failed its checks half installed (2026-12-07).
 */
let servicesInstalledResolve: (() => void) | null = null;
const servicesInstalled: Promise<void> = new Promise((resolve) => {
  servicesInstalledResolve = resolve;
});

export function resolveServicesInstalled(): void {
  servicesInstalledResolve?.();
  servicesInstalledResolve = null;
}

let installersRanResolve: (() => void) | null = null;
const installersRan: Promise<void> = new Promise((resolve) => {
  installersRanResolve = resolve;
});

/** This page's installers have finished, the agent pod's last (main.ts), whether or not each did what it was for. */
export function resolveInstallersRan(): void {
  installersRanResolve?.();
}

export function whenInstallersRan(): Promise<void> {
  return installersRan;
}

/** What the installers did not do, by row, for the release's record: '' for nothing. `ended` is whether they finished. */
export function installersLeft(ended: boolean): string {
  return installState.steps.filter((s) => s.id !== 'kept' && (s.status === 'failed' || (!ended && s.status !== 'ready')))
    .map((s) => (s.status === 'failed' ? `${ s.label } failed: ${ s.detail }` : `${ s.label } did not finish`)).join('; ');
}

/** That, or `ms` gone by, whichever is first: a services install that hangs never keeps the agent from being made. */
export function whenServicesInstalled(ms: number): Promise<void> {
  return Promise.race([servicesInstalled, new Promise<void>((resolve) => setTimeout(resolve, ms))]);
}

/** Whether a setup is running on this cluster: then the agent pod is made at once, since it is the slowest row. */
export function setupRunning(): boolean {
  return !!installState.setupStartedAt && !installState.setupDoneAt;
}

/** Whether a page says that Workbench is being set up: the setup rows' heading and the footer, so the two agree (R22). */
export function settingUpNow(): boolean {
  return installState.phase === 'bootstrapping' || setupRunning();
}
