import { IPlugin } from '@shell/core/types';
import { installDevResources, probeDevApiHealth } from './api';
import {
  installState, markNeedsAdmin, setInstallStep, resolveClusterChecked,
} from './install-state';
import { whenAdminKnown, whenInstallAllowed } from './install-gate';
import { BLANK_CLUSTER, DEV_PRODUCT, HOME_ROUTE } from './config/constants';
import { startLoginLanding } from './login-landing';

// `store` is the raw Vuex store the extension manager hands to every product init, and
// $plugin.DSL takes it as `any`. There is no narrower type to reach for.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function init($plugin: IPlugin, store: any) {
  // Here rather than in main.ts, which has no store: the shell runs this inside its own guard of the tab's first
  // navigation, early enough for the landing's beforeResolve to see that navigation too (login-landing.mjs).
  startLoginLanding(store);
  devProduct($plugin, store);
}

/**
 * The Dev product: the Claude Harness on Kubernetes.
 *
 * It owns no cluster, so it takes BLANK_CLUSTER and hides the cluster switcher.
 *
 * It registers no nav entries, because it does not use Rancher's nav: its pages are children of
 * a page template of their own which draws the sidebar (see routing/index.ts). The `product()`
 * call still matters, since that is what puts Dev in the product switcher and tells the header
 * whose page this is.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function devProduct($plugin: IPlugin, store: any) {
  const { product } = $plugin.DSL(store, DEV_PRODUCT);

  // See the note above productOpts: `public` is honoured at runtime but not declared on
  // TypeMapProduct, so the literal is widened for the production build's sake.
  const devOpts: Record<string, unknown> = {
    // Rancher's icon font has nothing that says "dev"; this is the extension's own mark.
    svg:                 require('./assets/dev-icon.svg'),
    public:              true,
    inStore:             'management',
    weight:              99,
    showClusterSwitcher: false,
    // ── My Work landing: pages/Home.vue decides between the setup page, My Work and the last workspace ──
    to:                  {
      name:   HOME_ROUTE,
      params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }
    }
    // ── end My Work landing ──
  };

  product(devOpts);

  // No virtualTypes and no basicTypes for this product: its navigation is its own sidebar
  // (see components/DevSidebar.vue and pages/DevShell.vue), and registering entries that
  // nothing renders would leave two descriptions of the same list.

  /*
   * Everything this extension needs on this cluster, in one ordered pass.
   *
   * This was four calls side by side, each quietly catching its own failure: the identities, the
   * workspace API, the shared browser, and the default template. Three of them write into
   * `dev-system` and only one created it, so on a cluster that did not have it already the order
   * they happened to run in decided whether the other two worked. See installDevResources.
   *
   * Only on an administrator's page, asked once the shell has loaded its management store, and on a
   * cluster that never had Dev only once that administrator has said "Set up now" (install-gate.ts).
   * Dev is for a Rancher whose one user is an administrator (the person, 2026-11-30), so anybody else
   * gets no card of their own: a page only says so when dev-api is not answering at all.
   */
  whenInstallAllowed(() => {
    installDevResources(store).catch((e) => {
      // Thrown before the Cluster check had an answer, it is that row's failure, and the agent's installer (main.ts),
      // which waits for the answer, is let go.
      if (installState.steps.find((s) => s.id === 'cluster')?.status !== 'ready') {
        setInstallStep('cluster', 'failed', String(e?.message || e).slice(0, 160));
      }
      resolveClusterChecked(false);
    });
  });
  whenAdminKnown().then(async(admin) => {
    if (admin) {
      return;
    }
    const ok = await probeDevApiHealth();

    // Only a service that is not answering (5xx, or no answer) holds the page; a refusal or no Dev here does not.
    if (!ok && (installState.devApiStatus >= 500 || installState.devApiStatus === 0)) {
      markNeedsAdmin();
    }
  }).catch(() => {});
}
