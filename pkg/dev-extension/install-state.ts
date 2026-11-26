// Reactive cluster bootstrap, upgrade, and readiness state shared between the background
// installers (api.ts, main.ts, product.ts) and DevShell.vue.
//
// Prevents users from interacting with pages or getting trapped in QuickSetupModal while cluster
// resources (dev-system, dev-api, external-services-api, ui-aggregator-api, agent, Apps Plus)
// are still bootstrapping, and surfaces live progress + failures instead of silent swallows.
import { reactive } from 'vue';

export type InstallStepStatus = 'pending' | 'running' | 'ready' | 'failed';
export type InstallPhase = 'idle' | 'bootstrapping' | 'upgrading' | 'ready' | 'degraded' | 'needs-admin';

export interface InstallStep {
  id: string;
  label: string;
  status: InstallStepStatus;
  detail: string;
  /** Direct Rancher Explorer URL so an admin can inspect the underlying resource or pod logs. */
  href: string;
  resourceLabel: string;
}

export const installState = reactive<{
  phase: InstallPhase;
  devApiReachable: boolean;
  checked: boolean;
  retrying: boolean;
  problems: Record<string, string>;
  steps: InstallStep[];
}>({
  phase:           'idle',
  devApiReachable: false,
  checked:         false,
  retrying:        false,
  problems:        {},
  steps:           [
    {
      id:            'rbac',
      label:         'Namespace & RBAC',
      status:        'pending',
      detail:        'Creates dev-system namespace and service permissions',
      href:          '/dashboard/c/local/explorer/namespace/dev-system',
      resourceLabel: 'dev-system',
    },
    {
      id:            'extApi',
      label:         'External services API',
      status:        'pending',
      detail:        'Handles GitHub, Jira, and Confluence requests',
      href:          '/dashboard/c/local/explorer/apps.deployment/dev-system/external-services-api',
      resourceLabel: 'deployment/external-services-api',
    },
    {
      id:            'devApi',
      label:         'Workspace & automation API',
      status:        'pending',
      detail:        'Manages workspaces, automations, notes, and live events',
      href:          '/dashboard/c/local/explorer/apps.deployment/dev-system/dev-api',
      resourceLabel: 'deployment/dev-api',
    },
    {
      id:            'uiAgg',
      label:         'UI aggregator & APIService',
      status:        'pending',
      detail:        'Proxies authenticated writes and streams',
      href:          '/dashboard/c/local/explorer/apps.deployment/dev-system/ui-aggregator-api',
      resourceLabel: 'deployment/ui-aggregator-api',
    },
    {
      id:            'agent',
      label:         'Agent pod',
      status:        'pending',
      detail:        'Runs interactive conversations and terminal panes',
      href:          '/dashboard/c/local/explorer/apps.deployment/dev-agents/agent',
      resourceLabel: 'dev-agents/agent',
    },
    {
      id:            'apps',
      label:         'Apps Plus CRDs & templates',
      status:        'pending',
      detail:        'Provides workspace templates and installations',
      href:          '/dashboard/c/local/explorer/appsplus.io.app',
      resourceLabel: 'appsplus.io.app',
    },
  ],
});

let retryHandler: (() => Promise<void>) | null = null;
let degradedTimer: ReturnType<typeof setTimeout> | null = null;
/** Brief glitches during a normal rolling upgrade shouldn't flash a banner across every page. */
const DEGRADED_GRACE_MS = 45_000;
const TRANSIENT_PROBLEM = /^(?:waiting for |starting |restarting |rollout )/i;

function persistentProblems(): [string, string][] {
  return Object.entries(installState.problems).filter(([, why]) => why && !TRANSIENT_PROBLEM.test(why.trim()));
}

export function registerInstallRetry(fn: () => Promise<void>) {
  retryHandler = fn;
}

export function setInstallStep(id: string, status: InstallStepStatus, detail?: string) {
  const step = installState.steps.find((s) => s.id === id);

  if (step) {
    step.status = status;
    if (detail !== undefined) {
      step.detail = detail;
    } else if (status === 'running') {
      step.detail = 'Configuring and waiting for readiness…';
    } else if (status === 'ready') {
      step.detail = 'Ready';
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

export function markDevApiReachable(reachable: boolean) {
  installState.devApiReachable = reachable;
  installState.checked = true;
  if (reachable && installState.phase === 'needs-admin') {
    installState.phase = 'ready';
  }
  syncPhase();
}

export function markNeedsAdmin() {
  installState.checked = true;
  if (!installState.devApiReachable) {
    installState.phase = 'needs-admin';
  }
}

export function markInstallStarted() {
  installState.phase = installState.devApiReachable ? 'upgrading' : 'bootstrapping';
}

export function markInstallCompleted() {
  syncPhase(true);
}

function syncPhase(completed = false) {
  if (installState.phase === 'needs-admin' && !installState.devApiReachable) {
    return;
  }
  const anyRunning = installState.steps.some((s) => s.status === 'running');
  const anyFailed = installState.steps.some((s) => s.status === 'failed') || persistentProblems().length > 0;

  if (!installState.devApiReachable) {
    if (degradedTimer) {
      clearTimeout(degradedTimer);
      degradedTimer = null;
    }
    if (installState.phase === 'bootstrapping') {
      installState.phase = 'bootstrapping';
    } else if (installState.checked && (anyRunning || (completed && anyFailed))) {
      installState.phase = 'bootstrapping';
    }

    return;
  }
  if (anyRunning) {
    if (degradedTimer) {
      clearTimeout(degradedTimer);
      degradedTimer = null;
    }
    installState.phase = 'upgrading';
  } else if (anyFailed) {
    if (installState.phase !== 'degraded' && !degradedTimer) {
      degradedTimer = setTimeout(() => {
        degradedTimer = null;
        if (installState.devApiReachable && !installState.steps.some((s) => s.status === 'running') && (installState.steps.some((s) => s.status === 'failed') || persistentProblems().length > 0)) {
          installState.phase = 'degraded';
        }
      }, DEGRADED_GRACE_MS);
    }
  } else {
    if (degradedTimer) {
      clearTimeout(degradedTimer);
      degradedTimer = null;
    }
    installState.phase = 'ready';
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
