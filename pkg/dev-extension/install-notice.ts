/**
 * When the "Dev is installed" notice shows (P2's R7, R23, design 1.1): signed in, a Rancher administrator (asked once
 * the management store has loaded, never guessed), Dev never set up here (no dev-system, no dev-agents, no APIService),
 * not on a Dev page, and not dismissed in this browser. It goes for good when Open Dev or Not now is pressed, or once
 * setup has started on this cluster from any tab. "For good" is this browser's localStorage, because nothing may be
 * written to the cluster before consent; after setup, nobody ever sees it.
 *
 * Reads only. Mounted on document.body as its own small app, like the agent drawer, because it lives on Rancher's
 * pages, not Dev's.
 */
import { createApp } from 'vue';
import { CHANNEL } from './channel';
import { whenLoggedIn, dashboardApp } from './dashboard-app';
import { whenAdminKnown } from './install-gate';
import { readSetupFacts } from './install-setup';
import InstallNotice from './components/setup/InstallNotice.vue';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const KEY = 'dev.installed-notice';
const DEV_PATH = /^\/dashboard\/dev(\/|$)/;

function dismissed(): boolean {
  try {
    return !!window.localStorage.getItem(KEY);
  } catch {
    return false;
  }
}

function dismiss(): void {
  try {
    window.localStorage.setItem(KEY, new Date().toISOString());
  } catch {
    // A browser that keeps nothing shows it once more on the next load, which is all that is lost.
  }
}

let host: HTMLElement | null = null;
let app: Json = null;

function hide(): void {
  app?.unmount();
  host?.remove();
  app = null;
  host = null;
}

function show(router: Json): void {
  if (host) {
    return;
  }
  host = document.createElement('div');
  host.className = 'dev-root dev-overlay';
  host.setAttribute('data-dev-installed-notice', '');
  document.body.appendChild(host);
  app = createApp(InstallNotice, {
    onOpen: () => {
      dismiss();
      hide();
      router?.push('/dev/c/_/my-work').catch?.(() => undefined);
      if (!router) {
        window.location.assign(`${ window.location.origin }/dashboard/dev/c/_/my-work`);
      }
    },
    onDismiss: () => {
      dismiss();
      hide();
    },
  });
  app.mount(host);
}

/** Start watching for the moment the notice is due. Called once, from main.ts. */
export function startInstallNotice(): void {
  if (CHANNEL === 'live' || dismissed()) {
    return;
  }
  whenLoggedIn(() => {
    whenAdminKnown().then(async(admin) => {
      if (!admin || dismissed()) {
        return;
      }
      const router = dashboardApp()?.config?.globalProperties?.$router || null;
      const path = () => (router?.currentRoute?.value?.fullPath || window.location.pathname.replace(/^\/dashboard/, '')).replace(/^\/?/, '/dashboard/').replace('/dashboard/dashboard/', '/dashboard/');
      const decide = async() => {
        if (dismissed()) {
          hide();

          return;
        }
        const facts = await readSetupFacts().catch(() => null);

        // Setup has started (or Dev was here before): never again, for anyone in this browser.
        if (!facts || facts.devSystem || facts.devAgents || facts.apiService) {
          if (facts) {
            dismiss();
          }
          hide();

          return;
        }
        if (DEV_PATH.test(path())) {
          hide();
        } else {
          show(router);
        }
      };

      await decide();
      router?.afterEach?.(() => {
        if (!dismissed()) {
          decide();
        }
      });
    }).catch(() => undefined);
  });
}
