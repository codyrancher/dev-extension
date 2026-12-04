<script>
// The shared browser's setup state where it is next needed (P2's A3): on Tools, under the browser, after "Dev is installed."
// has gone. Setup never waits for it, so what it downloads and for how long, a download cut off, or a failure is said
// here in the words of setup's own row (install-messages.mjs), with Retry where a press helps. Draws nothing while it is
// ready, or on a page that has not read it (a non-administrator's). `?browser-preview=` draws a state for a capture
// (install-previews.mjs) and changes nothing else.
import { Row, Stack, UiButton, UiStatusLine } from '../../ui';
import { installState, retryClusterInstall } from '../../install-state';
import {
  installBrowserComing, installBrowserToolsLine, installRowMessage, installRowRetrying,
} from '../../install-messages.mjs';
import { previewBrowserRow } from '../../install-previews.mjs';

export default {
  name: 'SharedBrowserState',

  components: {
    Row, Stack, UiButton, UiStatusLine,
  },

  data() {
    return {
      install: installState, now: Date.now(), timer: null, preview: previewBrowserRow(window.location.search),
    };
  },

  computed: {
    row() {
      return this.preview || this.install.steps.find((s) => s.id === 'browser') || null;
    },

    /** `failed`, `retrying` (a download cut off, waiting to try again), `coming` (downloading or starting), or ''. */
    state() {
      if (!installBrowserComing(this.row)) {
        return '';
      }
      if (this.row.status === 'failed') {
        return 'failed';
      }

      return installRowRetrying(this.row) ? 'retrying' : 'coming';
    },

    message() {
      return installRowMessage(this.row, this.now);
    },
  },

  mounted() {
    this.timer = setInterval(() => {
      this.now = Date.now();
    }, 1000);
  },

  beforeUnmount() {
    clearInterval(this.timer);
  },

  methods: {
    installBrowserToolsLine,

    retry() {
      if (!this.preview) {
        retryClusterInstall();
      }
    },
  },
};
</script>

<template>
  <Stack
    v-if="state"
    gap="2"
    data-testid="tools-shared-browser-state"
    :data-state="state"
  >
    <UiStatusLine
      v-if="state !== 'coming'"
      state="warn"
    >
      {{ state === 'failed' ? 'The shared browser did not start.' : 'The shared browser\'s download was interrupted, and is being retried.' }} Workbench works without it; it is only needed to attach recordings to GitHub.
      <template
        v-if="message && message.quote"
        #quote
      >
        {{ message.quote }}
      </template>
      <template #fix>
        {{ (message && message.fix) || 'Press Retry the shared browser. If it fails again, open deployment/github-browser in Rancher to see why.' }}
      </template>
    </UiStatusLine>
    <UiStatusLine
      v-else
      state="running"
    >
      {{ installBrowserToolsLine(row, now) }}
    </UiStatusLine>
    <Row
      v-if="state !== 'coming' && (install.admin || preview)"
      justify="end"
    >
      <UiButton
        variant="secondary"
        size="small"
        :busy="install.retrying"
        data-testid="tools-retry-shared-browser"
        @click="retry"
      >
        Retry the shared browser
      </UiButton>
    </Row>
  </Stack>
</template>
