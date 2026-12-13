<script>
// Catch-all host for user-defined page hooks under `/${DEV_PRODUCT}/c/:cluster/:hookPath(.*)*`.
//
// Whenever no hook page matches the path (P-4 / Q1 (a)), this renders nothing:
// zero error, zero visual noise, matching the empty `<RouterView>` baseline at 0.3.923.
// Custom page `document.title` (`P-10`) is owned by `DevShell.vue`, which swaps `<RouterView>`
// out when `pageOverride` is active so unmounting this catch-all never resets the title.
import { resolvePageOverride } from '../hooks/page-lookup.mjs';
import { hooksState, resolveActivePageHook } from '../hooks/loader';

export default {
  name: 'HookPageHost',

  data() {
    return { hooksState };
  },

  computed: {
    hookPath() {
      const param = this.$route?.params?.hookPath;

      if (Array.isArray(param)) {
        return param.join('/');
      }

      return typeof param === 'string' ? param : '';
    },

    activeHook() {
      void this.hooksState.versionBump;

      return resolveActivePageHook(this.hookPath);
    },

    matchedPage() {
      void this.hooksState.versionBump;
      if (this.activeHook.showingOriginal) {
        return null;
      }

      return resolvePageOverride(this.hookPath);
    },
  },
};
</script>

<template>
  <component
    :is="matchedPage.component"
    v-if="matchedPage && matchedPage.component"
    v-bind="matchedPage.props || {}"
  />
</template>
