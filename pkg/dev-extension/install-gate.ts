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
import { installState, markAdmin, markNeedsConsent } from './install-state';
// Registers the readiness reads with install-state, for the installers to ask for.
import './install-readiness';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** The aggregator's group: its discovery is open to every signed-in person, and answers whether Dev was set up here. */
const UI_AGG_DISCOVERY = '/apis/ui.dev-extension.ourhome.dev';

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
        resolve(admin);
      })));
    });
  }

  return adminKnown;
}

/**
 * Whether Dev was set up on this cluster before: its dev-api Deployment is there. Only a 404 says no;
 * a read that fails any other way is taken as yes, which keeps today's behavior where it is set up.
 */
async function setUpBefore(): Promise<boolean> {
  try {
    await devFetch(`${ clusterBase('local') }/v1/apps.deployments/${ DEV_SYSTEM_NAMESPACE }/dev-api`, { timeoutMs: 10_000 });

    return true;
  } catch (e: Json) {
    return Number(e?.status) !== 404;
  }
}

/**
 * Whether Dev's aggregated API is registered here, as anyone may ask: what tells a person dev-api
 * refused (403) "you have no access" from "nobody set Dev up yet".
 */
export async function devRegistered(): Promise<boolean> {
  try {
    await devFetch(`${ clusterBase('local') }${ UI_AGG_DISCOVERY }`, { timeoutMs: 8_000 });

    return true;
  } catch (e: Json) {
    return Number(e?.status) !== 404;
  }
}

/**
 * Run `then` once this page may install: an administrator's, on a cluster that has Dev or once they
 * have said "Set up now". Never for anybody else.
 */
export function whenInstallAllowed(then: () => void): void {
  if (!allowed) {
    allowed = whenAdminKnown().then(async(admin) => {
      if (!admin) {
        return false;
      }
      if (await setUpBefore()) {
        return true;
      }
      markNeedsConsent();
      await new Promise<void>((resolve) => {
        consent = resolve;
      });

      return true;
    });
  }
  allowed.then((ok) => {
    if (ok) {
      then();
    }
  });
}

/** Whether this page is waiting on an administrator's "Set up now". */
export function awaitingConsent(): boolean {
  return !!consent && installState.phase === 'needs-consent';
}

/** The administrator's "Set up now": everything waiting in whenInstallAllowed runs. */
export function consentToInstall(): void {
  installState.phase = 'bootstrapping';
  const go = consent;

  consent = null;
  go?.();
}
