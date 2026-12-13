<script>
// Catch-all host for user-defined page hooks under `/${DEV_PRODUCT}/c/:cluster/:hookPath(.*)*`.
//
// In Phase 1 (and whenever no hook page matches the path, P-4 / Q1 (a)), this renders nothing:
// zero error, zero visual noise, matching the empty `<RouterView>` baseline at 0.3.923.
import { resolvePageOverride } from '../hooks/page-lookup.mjs';

export default {
  name: 'HookPageHost',

  computed: {
    hookPath() {
      const param = this.$route?.params?.hookPath;

      if (Array.isArray(param)) {
        return param.join('/');
      }

      return typeof param === 'string' ? param : '';
    },

    matchedPage() {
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
