<script>
// The loading state for an area whose shape cannot be known yet (when it can, draw that shape with UiSkeleton).
// Full-area by default: Rancher's Loading over the content. `inline` holds its place in the page instead, at
// `min-height`, so what replaces it starts where it stood; both say nothing for their first 250ms, so a quick answer
// never flashes a loader.
import Loading from '@shell/components/Loading';
import UiSpinner from './UiSpinner.vue';

/** As long as the shell's own Loading waits before it says anything. */
const QUIET_MS = 250;

export default {
  name: 'UiLoading',

  components: { Loading, UiSpinner },

  props: {
    /** `inline` only: the words beside the spinner. Rancher's Loading has its own and takes no others. */
    label: {
      type:    String,
      default: '',
    },

    /** In the page's flow rather than over it. */
    inline: {
      type:    Boolean,
      default: false,
    },

    /** `inline`: the space it holds, any CSS length. */
    minHeight: {
      type:    String,
      default: '240px',
    },
  },

  data() {
    return { shown: false };
  },

  mounted() {
    if (this.inline) {
      this.timer = setTimeout(() => {
        this.shown = true;
      }, QUIET_MS);
    }
  },

  beforeUnmount() {
    clearTimeout(this.timer);
  },
};
</script>

<template>
  <div
    v-if="inline"
    class="ui-loading"
    :style="{ minHeight }"
    aria-busy="true"
  >
    <UiSpinner
      v-if="shown"
      :label="label || 'Loading…'"
    />
  </div>
  <Loading v-else />
</template>

<style lang="scss" scoped>
.ui-loading {
  display:         flex;
  align-items:     center;
  justify-content: center;
}
</style>
