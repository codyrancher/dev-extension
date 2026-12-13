<script>
// Catch-all host for user-defined page hooks under `/${DEV_PRODUCT}/c/:cluster/:hookPath(.*)*`.
//
// Whenever no hook page matches the path (P-4 / Q1 (a)), this renders nothing:
// zero error, zero visual noise, matching the empty `<RouterView>` baseline at 0.3.923.
// Updates `document.title` to `${title} · Workbench` while a custom hook page is mounted (`P-10`),
// re-asserting after Rancher's router settles and restoring the previous title on unmount.
import { resolvePageOverride } from '../hooks/page-lookup.mjs';
import { hooksState, resolveActivePageHook } from '../hooks/loader';

export default {
  name: 'HookPageHost',

  data() {
    return {
      hooksState,
      previousTitle:    '',
      stopRouteGuard:   null,
    };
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

    pageTitle() {
      const title = String(this.matchedPage?.title || this.activeHook?.hook?.title || '').trim();

      return title ? `${ title } · Workbench` : '';
    },
  },

  watch: {
    pageTitle() {
      this.applyDocumentTitle();
    },
  },

  mounted() {
    if (typeof document !== 'undefined') {
      this.previousTitle = document.title;
    }
    this.applyDocumentTitle();
    if (typeof this.$router?.afterEach === 'function') {
      this.stopRouteGuard = this.$router.afterEach(() => {
        this.applyDocumentTitle();
      });
    }
  },

  beforeUnmount() {
    this.stopRouteGuard?.();
    this.stopRouteGuard = null;
    if (typeof document !== 'undefined' && this.previousTitle) {
      document.title = this.previousTitle;
    }
  },

  methods: {
    applyDocumentTitle() {
      if (typeof document === 'undefined' || !this.pageTitle) {
        return;
      }
      document.title = this.pageTitle;
      this.$nextTick(() => {
        if (this.pageTitle && document.title !== this.pageTitle) {
          document.title = this.pageTitle;
        }
      });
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
