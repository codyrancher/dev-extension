<script>
// The Browser tab: a frame, and nothing else.
//
// There is no address bar, no Reload and no Open, and no banner explaining any of it. The tab
// exists only when there is something in it (see WorkspaceDetail, which is what decides that),
// so everything this used to say about why the frame was empty had nothing left to describe.
// Starting and stopping the browser is on the Sidecars tab, with every other sidecar's, rather
// than duplicated here.
//
// What is framed depends on the template, and the difference is not cosmetic:
//
//   - a template with a browser sidecar frames the browser, which is in the cluster with the
//     workspace. That is the only way to show a workspace served at an origin of its own: it is
//     on a development certificate nothing has accepted, and a subframe gets no certificate
//     interstitial to click through, so framing it directly shows nothing at all. Reload and an
//     address bar are the browser's own, inside the frame, which is why this has neither.
//   - a template without one frames the workspace through the apiserver's service proxy, on
//     Rancher's origin. A dashboard framed that way sends its API calls to Rancher rather than
//     to the dev server it came from, which is why the rancher template does not do this.
import {
  workspaceProxyUrl, workspaceNamespace, devFetch, clusterBase
} from '../api';
import { Box, UiFrame, UiText } from '../ui';

/** How soon a refused look is made again: the owner's and a collaborator's right to it comes within a minute (V74). */
const AGAIN_MS = 5000;

export default {
  name: 'WorkspaceBrowser',

  components: { Box, UiFrame, UiText },

  props: {
    workspace: {
      type:     Object,
      required: true,
    },
  },

  data() {
    return {
      browserPort: null, checked: false, refused: false, again: null, gone: false,
    };
  },

  fetch() {
    return this.look();
  },

  beforeUnmount() {
    this.gone = true;
    clearTimeout(this.again);
  },

  methods: {
    /**
     * Whether this workspace has a browser beside it: the rancher-dev App's Chromium container, published on the
     * Service as a port named `browser`. Read once, since the Service does not change, but for a refusal: framing the
     * workspace after one would show Rancher's own refusal in the frame.
     */
    async look() {
      const namespace = workspaceNamespace(this.workspace.name);
      let refused = false;
      const service = await devFetch(`${ clusterBase(this.workspace.cluster || 'local') }/v1/services/${ namespace }/${ namespace }`).catch((e) => {
        refused = e?.status === 403;

        return null;
      });

      this.refused = refused;
      if (refused) {
        this.again = this.gone ? null : setTimeout(() => this.look(), AGAIN_MS);

        return;
      }
      this.browserPort = (service?.spec?.ports || []).find((p) => p.name === 'browser')?.port || null;
      this.checked = true;
    },
  },

  computed: {
    // The browser beside the workspace when there is one (its desktop, Chromium already on the
    // dev server and able to click through its certificate), else what the workspace itself
    // serves, through the apiserver's service proxy. The port and the scheme are the
    // workspace's own, written on its namespace by the App that made it.
    src() {
      if (!this.checked) {
        return '';
      }

      return this.browserPort
        ? workspaceProxyUrl(this.workspace.name, this.browserPort, 'http')
        : workspaceProxyUrl(this.workspace.name, this.workspace.port, this.workspace.scheme);
    },
  },
};
</script>

<template>
  <UiFrame
    v-if="src"
    :src="src"
    title="What this workspace serves"
    fill
  />
  <Box
    v-else
    fill
    pad="4"
  >
    <UiText
      v-if="refused"
      tone="muted"
      role="status"
      data-testid="workspace-browser-not-yet"
    >
      It can't be opened yet. This page asks again by itself.
    </UiText>
  </Box>
</template>
