// My Work's one door to setup: the just-in-time gate and the setup status, both owned by setup-status.ts.
//
// My Work hosts setup and does not own it. Every action that starts work asks `requireSetup` first, so a
// person is asked for a credential at the moment it is needed rather than sent to Settings, and the
// Get set up widget and the landing route read `watchSetup`. Everything else on the page goes through
// these two functions, so the day the shape moves there is one file to change.
//
// If the module cannot be loaded, the gate lets the action run, as it always has, and the status says
// setup is not being tracked, so My Work never stops working for want of it.
import { installState } from '../install-state';
import { promptForSecret, SECRET_SERVICES } from '../secret-prompt';

export type SetupNeed = 'github' | 'agent' | 'jira' | 'figma' | 'confluence' | 'vpn' | 'author' | 'aws' | 'registry' | 'rancher-oauth' | 'cert-email';
export type SetupState = 'done' | 'todo' | 'running' | 'blocked' | 'failed';

export interface SetupStep {
  id: string;
  label: string;
  why: string;
  required: boolean;
  state: SetupState;
  detail?: string;
  progress?: { done: number; total: number };
  tokenUrl?: string;
  later?: boolean;
  start?(): Promise<boolean>;
}

export interface SetupStatus {
  checked: boolean;
  phase: string;
  canAct: boolean;
  ready: boolean;
  steps: SetupStep[];
  queueLogin: string;
  viewerLogin: string;
  sharedStoreConflict: boolean;
  admin: boolean;
  adminSetupNeeded: boolean;
  /** True when setup-status.ts is not in this build, so nothing here is derived. */
  untracked?: boolean;
}

interface SetupModule {
  requireSetup(steps: SetupNeed[], why: string): Promise<boolean>;
  setupStatus(): SetupStatus;
  watchSetupStatus(cb: (status: SetupStatus) => void): () => void;
  refreshSetupStatus?(): Promise<SetupStatus>;
}

let loading: Promise<SetupModule | null> | null = null;

/** The setup module, loaded once; null if it cannot be loaded, so the page still works without it. */
export function setupModule(): Promise<SetupModule | null> {
  if (!loading) {
    loading = import('../setup-status').then((mod) => mod as unknown as SetupModule).catch(() => null);
  }

  return loading;
}

/** What the page assumes with no setup module: the install's own state, and nothing else known. */
export function untrackedStatus(): SetupStatus {
  const phase = installState.phase;

  return {
    checked:             true,
    phase,
    canAct:              phase !== 'bootstrapping' && phase !== 'upgrading' && phase !== 'needs-admin',
    ready:               true,
    steps:               [],
    queueLogin:          '',
    viewerLogin:         '',
    sharedStoreConflict: false,
    admin:               false,
    adminSetupNeeded:    false,
    untracked:           true,
  };
}

/**
 * Ask for what `steps` need before the work starts: true when it may go ahead, false when the person
 * put it off. Never throws and never navigates, so a caller can await it in front of any action.
 */
export async function requireSetup(steps: SetupNeed[], why: string): Promise<boolean> {
  const mod = await setupModule();

  if (mod) {
    try {
      return await mod.requireSetup(steps, why);
    } catch {
      return false;
    }
  }

  // No setup module: nothing here can tell a missing credential from a present one, so the action runs
  // as it did before the gate, and fails with its own reason if something is missing.
  return true;
}

/**
 * A widget's "Connect GitHub" / "Connect Jira": the same gate for one step, so it prompts in place.
 * With no setup module, the service's own secret prompt when there is one.
 */
export async function connect(step: SetupNeed, why: string): Promise<boolean> {
  const mod = await setupModule();

  if (mod) {
    return requireSetup([step], why);
  }

  return SECRET_SERVICES[step] ? promptForSecret(step, why) : false;
}

/** Hear the setup status now and on each change; the untracked status when there is no module. */
export function watchSetup(cb: (status: SetupStatus) => void): () => void {
  let stop: (() => void) | null = null;
  let stopped = false;

  setupModule().then((mod) => {
    if (stopped) {
      return;
    }
    if (mod) {
      stop = mod.watchSetupStatus(cb);
    } else {
      cb(untrackedStatus());
    }
  });

  return () => {
    stopped = true;
    stop?.();
  };
}
