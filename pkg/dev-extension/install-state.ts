// Reactive cluster bootstrap, upgrade, and readiness state shared between the background
// installers (api.ts, main.ts, install-gate.ts), the readiness reads (install-readiness.ts), the
// status chip and DevShell.vue.
//
// The phase rules are install-phase.mjs's, so node tests run them. A row is ready when the cluster
// says its thing runs (install-readiness.ts), not when the function that created it returned; a row
// running past twice its typical time is stuck and carries the pod's own reason; and "Updating
// cluster services" shows only while a Deployment is really rolling.
import { reactive } from 'vue';
import {
  INSTALL_TYPICAL_MS, INSTALL_DEGRADED_GRACE_MS, installPhaseNext, installStepStuck, installPersistentProblems,
} from './install-phase.mjs';

export type InstallStepStatus = 'pending' | 'running' | 'ready' | 'failed';
export type InstallPhase = 'idle' | 'needs-consent' | 'bootstrapping' | 'upgrading' | 'ready' | 'degraded' | 'needs-admin' | 'no-access';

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
}

function step(id: string, label: string, detail: string, href: string, resourceLabel: string): InstallStep {
  return {
    id, label, status: 'pending', detail, href, resourceLabel, startedAt: 0, typicalMs: (INSTALL_TYPICAL_MS as Record<string, number>)[id] || 60_000, stuck: false, reason: '',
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
  steps:           [
    step('rbac', 'Namespace & RBAC', 'Creates the dev-system namespace and service permissions', '/dashboard/c/local/explorer/namespace/dev-system', 'dev-system'),
    step('extApi', 'External services API', 'Handles GitHub, Jira, and Confluence requests', '/dashboard/c/local/explorer/apps.deployment/dev-system/external-services-api', 'deployment/external-services-api'),
    step('devApi', 'Workspace & automation API', 'Manages workspaces, automations, notes, and live events', '/dashboard/c/local/explorer/apps.deployment/dev-system/dev-api', 'deployment/dev-api'),
    step('uiAgg', 'UI aggregator & APIService', 'Carries your writes as you, and the page\'s streams', '/dashboard/c/local/explorer/apps.deployment/dev-system/ui-aggregator-api', 'deployment/ui-aggregator-api'),
    step('agent', 'Agent pod', 'Runs conversations and terminal panes', '/dashboard/c/local/explorer/apps.deployment/dev-agents/agent', 'dev-agents/agent'),
    step('apps', 'Apps Plus CRDs & templates', 'Provides workspace templates and installations', '/dashboard/c/local/explorer/appsplus.io.app', 'appsplus.io.app'),
  ],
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

/** Problems that are faults, not a rollout's normal words. */
export function persistentInstallProblems(): { what: string; why: string }[] {
  return installPersistentProblems(installState.problems).map(([what, why]: [string, string]) => ({ what, why }));
}

export function setInstallStep(id: string, status: InstallStepStatus, detail?: string, reason?: string) {
  const row = installState.steps.find((s) => s.id === id);

  if (row) {
    if (status === 'running' && row.status !== 'running') {
      row.startedAt = Date.now();
    } else if (status !== 'running') {
      row.startedAt = 0;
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
  syncPhase();
}

/** The person is not an admin, and dev-api does not answer them: `no-access` when Dev is set up, `needs-admin` when it is not. */
export function markNeedsAdmin(kind: 'needs-admin' | 'no-access' = 'needs-admin') {
  installState.checked = true;
  if (!installState.devApiReachable) {
    installState.phase = kind;
  }
}

/** An admin on a cluster where Dev was never set up: nothing is created until they say so (install-gate.ts). */
export function markNeedsConsent() {
  installState.checked = true;
  installState.phase = 'needs-consent';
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
  if (!installState.devApiReachable && installState.phase !== 'needs-consent') {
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
