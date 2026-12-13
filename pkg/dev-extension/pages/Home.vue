<script>
// Where pressing Dev arrives. It decides and replaces itself, so Back never bounces off it:
// - an admin whose cluster setup is not done goes to the setup page;
// - otherwise where My Work's layout says (`landing` in its ConfigMap): My Work by default, or the
//   workspace the person was last in, as Dev used to open.
// The rule is home-layout.mjs's `landingTarget`, which the tests pin.
import { Page, UiLoading } from '../ui';
import { listAllWorkspaces } from '../api';
import { lastWorkspace } from '../recent';
import { landingTarget, layoutOf } from '../home-layout.mjs';
import { layoutSource, readLayout } from '../home/layout-source';
import { watchSetupStatus as watchSetup } from '../setup-status';
import {
  DEV_PRODUCT, BLANK_CLUSTER, MY_WORK_ROUTE, WORKSPACE_ROUTE, HOME_ROUTE, SETUP_ROUTE
} from '../config/constants';

/** How long to wait for the setup status before going on without it. */
const SETUP_WAIT_MS = 4000;

/** The first setup status heard, or null when none comes in time. */
function firstSetupStatus() {
  return new Promise((resolve) => {
    let stop = null;
    const timer = setTimeout(() => {
      stop?.();
      resolve(null);
    }, SETUP_WAIT_MS);

    stop = watchSetup((status) => {
      if (status?.checked) {
        clearTimeout(timer);
        Promise.resolve().then(() => stop?.());
        resolve(status);
      }
    });
  });
}

export default {
  name: 'DevHome',

  components: { Page, UiLoading },

  async mounted() {
    const [status] = await Promise.all([
      firstSetupStatus(),
      readLayout(),
    ]);
    // Where Dev opens is the layout's `landing` (home-layout.mjs), My Work when it says nothing.
    const landing = layoutOf(layoutSource.doc, { setupReady: true }).landing;
    const workspaces = landing === 'last-workspace' ? await listAllWorkspaces().catch(() => []) : [];
    const target = landingTarget({
      adminSetupNeeded: !!status?.adminSetupNeeded,
      setupRoute:       this.$router.hasRoute(SETUP_ROUTE),
      landing,
      last:             lastWorkspace(),
      workspaces,
    });
    const params = { product: DEV_PRODUCT, cluster: BLANK_CLUSTER };
    const name = { setup: SETUP_ROUTE, workspace: WORKSPACE_ROUTE }[target.to] || MY_WORK_ROUTE;

    // Unless somebody has already gone elsewhere while this was deciding.
    if (this.$route.name === HOME_ROUTE) {
      this.$router.replace({
        name,
        params: target.workspace ? { ...params, workspace: target.workspace } : params,
        query:  this.$route.query,
        hash:   this.$route.hash,
      });
    }
  },
};
</script>

<template>
  <Page title="Workbench">
    <UiLoading label="Opening Workbench…" />
  </Page>
</template>
