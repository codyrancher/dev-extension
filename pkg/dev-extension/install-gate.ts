// Who may run Dev's installers on this page, and when (install-onboarding F6, F37, AC 5 and 33).
//
// Two rules, both about not creating anything a person did not mean to:
//   - only a Rancher administrator's page installs, and "administrator" is asked once the shell's
//     management store has loaded. It used to be assumed true until then, and the store is usually
//     not loaded at sign-in, so a non-admin's first page ran every installer, collected 403s and was
//     shown a Retry they could not use;
//   - on a cluster where Dev was never set up, nothing is created until an administrator presses
//     "Set up now" on the setup card, which lists what will be made (a privileged agent pod bound to
//     cluster-admin, an aggregated API). Before, any admin's load of any Rancher page made all of it.
//     A cluster that already has Dev keeps today's behavior: an admin's page brings it up to date.
import { isAdminUser } from '@shell/store/type-map';
import { whenLoggedIn, whenDashboardStore } from './dashboard-app';
import { whenManagementReady } from './channel';
import { devFetch, clusterBase, DEV_SYSTEM_NAMESPACE } from './api';
import {
  installState, markAdmin, markNeedsConsent, verifyInstallNow, setInstallStep, markKept,
} from './install-state';
import { readSetupFacts, setupSituation, adoptHere } from './install-setup';
import { installNames } from './install-names';
import { takeAdminAnswer } from './admin-hold.mjs';
import { markSetupPending, releaseSetupHold } from './setup-hold.mjs';
// Registers the readiness reads with install-state, for the installers to ask for.
import './install-readiness';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;


/** How long after a failed look at the cluster it is looked at again. */
const FACTS_AGAIN_MS = 10_000;

let adminKnown: Promise<boolean> | null = null;
let allowed: Promise<boolean> | null = null;
let consent: (() => void) | null = null;

/**
 * Whether the person is a Rancher administrator: asked once, after sign-in and after the shell has
 * loaded its management store (channel.ts's whenManagementReady), never before. A question that
 * throws even then is answered no, so an installer never runs on a guess.
 */
export function whenAdminKnown(): Promise<boolean> {
  if (!adminKnown) {
    adminKnown = new Promise((resolve) => {
      whenLoggedIn(() => whenDashboardStore((store: Json) => whenManagementReady(store, () => {
        let admin = false;

        try {
          admin = !!isAdminUser(store.getters);
        } catch {
          admin = false;
        }
        markAdmin(admin);
        // What devFetch and the hub hold until now (admin-hold.mjs) goes, or is refused unsent.
        takeAdminAnswer(admin);
        resolve(admin);
      })));
    });
  }

  return adminKnown;
}

/**
 * Whether Dev was set up on this cluster before: its dev-api Deployment was read. A read that failed is not a yes: taken
 * for one, a new Rancher that answered 502 twice had everything installed with no consent. It is asked again instead.
 */
async function setUpBefore(): Promise<boolean> {
  try {
    await devFetch(`${ clusterBase('local') }/v1/apps.deployments/${ DEV_SYSTEM_NAMESPACE }/dev-api`, { timeoutMs: 10_000 });

    return true;
  } catch {
    return false;
  }
}

/** What this page found when it asked (P2): `fresh`, `leftover`, `following`, `resume`, `removing` or `set-up`. */
export const setupFound = { kind: '' };

/** Hooks the removal registers (install-remove.ts), so a page that finds a removal under way resumes it (A2). */
let onRemoving: (() => void) | null = null;

export function registerRemovalResume(fn: () => void): void {
  onRemoving = fn;
  if (setupFound.kind === 'removing') {
    fn();
  }
}

/**
 * Run `then` once this page may install: an administrator's, on a cluster that has Dev or once they have said "Set up
 * Dev" (or "Use what's here" after an earlier Dev, R31). Never for anybody else, never while another tab is running
 * setup (it reads the rows instead, R12), and never while a removal is under way (A2).
 *
 * A cluster set up before P2 has no marker on dev-system, so it is `set-up` exactly as it was: the owner's page brings
 * it up to date with no card. A tab that finds setup started and its tab gone carries it on with no second consent (A5).
 */
export function whenInstallAllowed(then: () => void): void {
  if (!allowed) {
    allowed = whenAdminKnown().then(async(admin) => {
      if (!admin) {
        releaseSetupHold();

        return false;
      }
      let facts: Json = await readSetupFacts().catch(() => null);

      while (!facts) {
        // A read that fails is doubt: only a dev-api that is there says Dev was set up, and the rest is asked again.
        // Not before the names are known, though: a cluster set up with the neutral ones must never be given the first.
        const before = installNames.known && await setUpBefore();

        installState.setUp = before;
        if (before) {
          releaseSetupHold();

          return true;
        }
        // Asked until it answers: settled here, the page held every read and offered no setup until it was reloaded.
        markSetupPending();
        await new Promise((resolve) => setTimeout(resolve, FACTS_AGAIN_MS));
        facts = await readSetupFacts().catch(() => null);
      }
      const found = setupSituation(facts);

      setupFound.kind = found.kind;
      if (found.kind === 'removing') {
        markSetupPending();
        onRemoving?.();

        return false;
      }
      if (found.kind === 'set-up') {
        releaseSetupHold();
        installState.setUp = true;

        return true;
      }
      // Waiting from the start: setup is not done before what an earlier Workbench kept is back.
      if (facts.keptFolders) {
        markKept('pending');
      }
      if (found.kind === 'following') {
        markSetupPending();
        installState.phase = 'bootstrapping';
        installState.following = true;
        readEveryRow();
        installState.setupStartedAt = Number(facts.marker?.startedAt) || Date.now();
        await verifyInstallNow();
        // Followed until it is done, or until the tab running it goes quiet: then this one carries it on (A5).
        if (await followSetup() !== 'resume') {
          return false;
        }
        installState.following = false;
        installState.interrupted = true;

        return true;
      }
      if (found.kind === 'resume') {
        markSetupPending();
        installState.phase = 'bootstrapping';
        installState.interrupted = true;
        installState.setupStartedAt = Number(facts.marker?.startedAt) || Date.now();

        return true;
      }
      installState.leftover = found.leftover || { kind: 'none', line: null };
      markNeedsConsent();
      const choice = await new Promise<string>((resolve) => {
        consent = resolve as unknown as () => void;
      });

      // Somebody else started setup while this card was up (recheckBeforeConsent): follow it, never a second install.
      if (choice === 'following') {
        installState.phase = 'bootstrapping';
        installState.following = true;
        readEveryRow();
        await verifyInstallNow();
        if (await followSetup() !== 'resume') {
          return false;
        }
        installState.following = false;
        installState.interrupted = true;

        return true;
      }
      if (choice === 'set-up-elsewhere') {
        installState.setUp = true;
        installState.phase = 'idle';
        releaseSetupHold();

        return true;
      }
      if (choice === 'use-here') {
        await adoptHere();
      }
      installState.leftover = { kind: 'none', line: null };
      installState.setupStartedAt = Date.now();

      return true;
    });
  }
  allowed.then((ok) => {
    if (ok) {
      then();
    }
  });
}

/** Every row is read from the cluster on a following tab: none is its to create. What was kept comes after the others. */
function readEveryRow(): void {
  for (const row of installState.steps.filter((s) => s.id !== 'kept')) {
    setInstallStep(row.id, 'running');
  }
}

/**
 * A following tab reads the rows every ten seconds until the cluster says setup is done (`done`), or the tab running
 * it has gone quiet (`resume`: it was closed or reloaded, and this one takes over, A5).
 */
async function followSetup(): Promise<'done' | 'resume'> {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const facts = await readSetupFacts().catch(() => null);

    if (facts?.marker?.doneAt) {
      return 'done';
    }
    if (facts && setupSituation(facts).kind === 'resume') {
      return 'resume';
    }
    await verifyInstallNow();
  }
}

/**
 * The consent card asks the cluster again when it is drawn and before it starts anything (R12): a card that has been
 * up since before another tab or another administrator started setup follows that setup instead of starting a second
 * one, and one whose cluster has meanwhile been set up simply opens Dev. Answers whether the card still stands.
 */
export async function recheckBeforeConsent(): Promise<boolean> {
  if (!consent || installState.phase !== 'needs-consent') {
    return false;
  }
  const facts = await readSetupFacts().catch(() => null);

  if (!facts) {
    return true;
  }
  const found = setupSituation(facts);
  const go = consent as unknown as (c: string) => void;

  if (found.kind === 'following' || found.kind === 'resume') {
    consent = null;
    installState.setupStartedAt = Number(facts.marker?.startedAt) || Date.now();
    go(found.kind === 'resume' ? 'set-up' : 'following');

    return false;
  }
  if (found.kind === 'set-up') {
    consent = null;
    go('set-up-elsewhere');

    return false;
  }

  return true;
}

/**
 * The administrator's "Set up Dev" (or `use-here` for "Use what's here", R31): everything waiting in
 * whenInstallAllowed runs.
 */
export function consentToInstall(choice: 'set-up' | 'use-here' = 'set-up'): void {
  installState.phase = 'bootstrapping';
  const go = consent as unknown as ((c: string) => void) | null;

  consent = null;
  go?.(choice);
}
