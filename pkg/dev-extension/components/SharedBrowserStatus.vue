<script>
// The shared browser in the footer: whether its Chromium answers, so a person sees it stop before an agent has to ask
// (2026-12-15: it was gone for five hours while its pod was Running). Why it does not, and what is being done about it,
// is its hover; pressing it opens Tools, where its card is. Nothing is drawn until dev-api has said.
import { watch } from '../events';
import { UiDot, UiNavItem, UiText } from '../ui';
import { sharedBrowserSaid } from '../shared-browser-status.mjs';
import { DEV_PRODUCT, BLANK_CLUSTER, TOOLS_ROUTE } from '../config/constants';

export default {
  name: 'SharedBrowserStatus',

  components: { UiDot, UiNavItem, UiText },

  data() {
    return { health: null, stop: null };
  },

  computed: {
    said() {
      return sharedBrowserSaid(this.health);
    },

    to() {
      return { name: TOOLS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },
  },

  mounted() {
    this.stop = watch('/system/health', (seen) => {
      this.health = seen || null;
    }, { every: 30000 });
  },

  beforeUnmount() {
    this.stop?.();
  },
};
</script>

<template>
  <UiNavItem
    v-if="said"
    bar
    :to="to"
    :title="said.title"
    :data-state="said.state"
    data-testid="dev-footer-browser"
  >
    <template #glyph>
      <UiDot :tone="said.tone" />
    </template>
    <template #name>
      Shared browser
      <UiText
        size="sm"
        tone="muted"
      >
        {{ said.text }}
      </UiText>
    </template>
  </UiNavItem>
</template>
