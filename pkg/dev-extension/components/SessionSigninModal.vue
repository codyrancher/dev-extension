<script>
// Generic browser sign-in modal launched from a `session-ask` notification (`design.md` §2.2).
// Ensures the person's browser pod is running (`GET /me/browser` -> `POST /me/browser/start`
// for non-adopted users), then embeds the desktop in `<UiFrame>` with an "Open in new tab"
// header action. Uses `ui/` primitives exclusively.
import {
  Box, Stack, UiButton, UiFrame, UiLoading, UiModal, UiStatusLine,
} from '../ui';
import {
  DEV_API, devFetch, globalBrowserUrl, meNow,
} from '../api';
import { meRecordAdopted } from '../me-record.mjs';

const POLL_MS = 3000;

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
    Box, Stack, UiButton, UiFrame, UiLoading, UiModal, UiStatusLine,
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
      pollTimer:  null,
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
    clearTimeout(this.pollTimer);
  },

  methods: {
    async ensureBrowserReady() {
      if (meRecordAdopted(meNow.record, meNow.known) === true) {
        this.starting = false;

        return;
      }
      try {
        const current = await devFetch(`${ DEV_API }/me/browser`);

        if (this.gone) {
          return;
        }
        if (current?.desktopUrl) {
          this.desktopUrl = current.desktopUrl;
        }
        if (current?.adopted || current?.state === 'running' || current?.ready) {
          this.starting = false;

          return;
        }
        this.starting = true;
        const started = await devFetch(`${ DEV_API }/me/browser/start`, { method: 'POST', body: '{}' });

        if (this.gone) {
          return;
        }
        if (started?.desktopUrl) {
          this.desktopUrl = started.desktopUrl;
        }
        if (started?.state === 'running' || started?.ready) {
          this.starting = false;

          return;
        }
        this.pollBrowserReady();
      } catch (e) {
        if (!this.gone) {
          this.starting = false;
          this.error = e?.message || String(e);
        }
      }
    },

    pollBrowserReady() {
      clearTimeout(this.pollTimer);
      if (this.gone || !this.starting) {
        return;
      }
      this.pollTimer = setTimeout(async() => {
        try {
          const next = await devFetch(`${ DEV_API }/me/browser`);

          if (this.gone) {
            return;
          }
          if (next?.desktopUrl) {
            this.desktopUrl = next.desktopUrl;
          }
          if (next?.adopted || next?.state === 'running' || next?.ready) {
            this.starting = false;

            return;
          }
        } catch {
          // Keep polling while the browser pod starts.
        }
        this.pollBrowserReady();
      }, POLL_MS);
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

    <Stack
      v-else-if="error"
      gap="3"
      gutter="wide"
    >
      <UiStatusLine
        state="error"
        data-testid="dev-session-signin-error"
      >
        {{ error }}
      </UiStatusLine>
    </Stack>

    <UiFrame
      v-else-if="frameUrl"
      :src="frameUrl"
      :title="modalTitle"
      fill
      data-testid="dev-session-signin-frame"
    />
  </UiModal>
</template>
