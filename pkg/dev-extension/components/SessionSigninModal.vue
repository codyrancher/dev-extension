<script>
// Generic browser sign-in modal launched from a `session-ask` notification (`design.md` §2.2).
// Starts the person's browser where it is not up (browser-start.ts), then embeds the desktop in `<UiFrame>` with an
// "Open in new tab" header action. Uses `ui/` primitives exclusively.
import {
  Box, UiButton, UiFrame, UiLoading, UiModal, UiStatusLine,
} from '../ui';
import { globalBrowserUrl } from '../api';
import { startPersonBrowser } from '../browser-start';

function withTargetUrl(baseUrl, targetUrl) {
  const base = String(baseUrl || '').trim();
  const target = String(targetUrl || '').trim();

  if (!base || !target) {
    return base;
  }
  try {
    const u = new URL(base, typeof window !== 'undefined' ? window.location.origin : 'https://localhost');

    if (!u.searchParams.has('url')) {
      u.searchParams.set('url', target);
    }

    return u.toString();
  } catch {
    return base;
  }
}

export default {
  name: 'SessionSigninModal',

  components: {
    Box, UiButton, UiFrame, UiLoading, UiModal, UiStatusLine,
  },

  props: {
    ask: {
      type:     Object,
      required: true,
    },
  },

  emits: ['close'],

  data() {
    return {
      starting:   false,
      desktopUrl: '',
      error:      '',
      gone:       false,
    };
  },

  computed: {
    modalTitle() {
      const label = String(this.ask?.label || '').trim();

      return label ? `Sign in to ${ label }` : 'Sign in';
    },

    resolvedDesktopUrl() {
      return this.desktopUrl || globalBrowserUrl();
    },

    frameUrl() {
      return withTargetUrl(this.resolvedDesktopUrl, this.ask?.url || '');
    },
  },

  mounted() {
    this.ensureBrowserReady();
  },

  beforeUnmount() {
    this.gone = true;
  },

  methods: {
    async ensureBrowserReady() {
      const { why, desktopUrl } = await startPersonBrowser({
        onWait: (url) => {
          this.starting = true;
          this.desktopUrl = url;
        },
        gone: () => this.gone,
      }).catch((e) => ({ why: e?.message || String(e), desktopUrl: this.desktopUrl }));

      if (!this.gone) {
        this.starting = false;
        this.desktopUrl = desktopUrl;
        this.error = why;
      }
    },

    openInNewTab() {
      if (this.frameUrl) {
        window.open(this.frameUrl, '_blank', 'noopener');
      }
    },
  },
};
</script>

<template>
  <UiModal
    :title="modalTitle"
    size="large"
    testid="dev-session-signin-modal"
    @close="$emit('close')"
  >
    <template #head>
      <UiButton
        variant="link"
        size="small"
        :disabled="starting || !frameUrl"
        data-testid="dev-session-signin-open-tab"
        @click="openInNewTab"
      >
        Open in new tab
      </UiButton>
    </template>

    <Box
      v-if="starting"
      fill
      gutter="wide"
    >
      <UiLoading
        inline
        min-height="40vh"
        label="Starting your browser…"
        data-testid="dev-session-signin-loading"
      />
    </Box>

    <Box
      v-else-if="error"
      gutter="wide"
      inset-top
      inset-bottom
    >
      <UiStatusLine
        state="error"
        data-testid="dev-session-signin-error"
      >
        {{ error }}
      </UiStatusLine>
    </Box>

    <UiFrame
      v-else-if="frameUrl"
      :src="frameUrl"
      :title="modalTitle"
      fill
      data-testid="dev-session-signin-frame"
    />
  </UiModal>
</template>
