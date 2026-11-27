import { IPlugin } from '@shell/core/types';
import { installDevResources, probeDevApiHealth } from './api';
import { installState, markNeedsAdmin } from './install-state';
import { whenAdminKnown, whenInstallAllowed, devRegistered } from './install-gate';
import { BLANK_CLUSTER, DEV_PRODUCT, HOME_ROUTE } from './config/constants';

// `store` is the raw Vuex store the extension manager hands to every product init, and
// $plugin.DSL takes it as `any`. There is no narrower type to reach for.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function init($plugin: IPlugin, store: any) {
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
   * Everybody else only asks whether dev-api answers them, and is told which of three things is in
   * the way when it does not: nobody set Dev up, they have no access, or it is not answering.
   */
  whenInstallAllowed(() => {
    installDevResources(store).catch(() => {});
  });
  whenAdminKnown().then(async(admin) => {
    if (admin) {
      return;
    }
    const ok = await probeDevApiHealth();

    // A refusal (403) is no access only where Dev is set up; a service that is not answering is said as such
    // by the gate from the probe's status.
    if (!ok) {
      markNeedsAdmin(installState.devApiStatus === 403 && await devRegistered() ? 'no-access' : 'needs-admin');
    }
  }).catch(() => {});
}
