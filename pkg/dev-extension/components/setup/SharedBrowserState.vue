<script>
// The shared browser's setup state where it is next needed (P2's A3): on Tools, under the browser, after "Dev is installed."
// has gone. Setup never waits for it, so what it downloads and for how long, a download cut off, or a failure is said
// here in the words of setup's own row (install-messages.mjs), with Retry where a press helps. Draws nothing while it is
// ready, or on a page that has not read it (a non-administrator's), unless `starting`: its row is Ready and it has not
// answered yet (lap 5's R2). `?browser-preview=` draws a state for a capture (install-previews.mjs) and changes nothing else.
import { Row, Stack, UiButton, UiStatusLine } from '../../ui';
import { installState, retryClusterInstall, sharedBrowserRow } from '../../install-state';
import { installBrowserAccount, installRowMessage } from '../../install-messages.mjs';
import { previewBrowserRow } from '../../install-previews.mjs';
import { subscribeNow } from '../../now';

export default {
  name: 'SharedBrowserState',

  components: {
    Row, Stack, UiButton, UiStatusLine,
  },

  props: {
    /** Its row is Ready and its Chromium has not answered since (install-messages.mjs installBrowserReading). */
    starting: {
      type:    Boolean,
      default: false,
    },
  },

  data() {
    return {
      install: installState, now: Date.now(), stopClock: null, preview: previewBrowserRow(window.location.search),
    };
  },

  computed: {
    /** Setup's own row, as Settings' GitHub browser session row reads it too (lap 4's N1); a preview's, held for its clock. */
    row() {
      return this.preview || sharedBrowserRow();
    },

    /** What is said of it: state `failed`, `retrying` (a download cut off, waiting to try again), `coming` or ''. */
    account() {
      return installBrowserAccount(this.row, this.now, { starting: this.starting });
    },

    state() {
      return this.account.state;
    },

    message() {
      return installRowMessage(this.row, this.now);
    },
  },

  mounted() {
    this.stopClock = subscribeNow(1000, (t) => {
      this.now = t;
    });
  },

  beforeUnmount() {
    this.stopClock?.();
  },

  methods: {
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
      {{ account.sentence }}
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
      {{ account.sentence }}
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
