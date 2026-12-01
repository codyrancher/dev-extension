<script>
// The shared browser's setup state where it is next needed (P2's A3): on Tools, under the browser, after "Dev is installed."
// has gone. Setup never waits for it, so a failed or slow download is said here with Retry, and the ready card points
// here. Draws nothing while it is ready, or on a page that has not read it (a non-administrator's).
import { Row, Stack, UiButton, UiStatusLine } from '../../ui';
import { installState, retryClusterInstall } from '../../install-state';

export default {
  name: 'SharedBrowserState',

  components: {
    Row, Stack, UiButton, UiStatusLine,
  },

  data() {
    return { install: installState };
  },

  computed: {
    row() {
      return this.install.steps.find((s) => s.id === 'browser') || null;
    },
  },

  methods: {
    retry() {
      retryClusterInstall();
    },
  },
};
</script>

<template>
  <Stack
    v-if="row && (row.status === 'failed' || row.status === 'running')"
    gap="2"
    data-testid="tools-shared-browser-state"
  >
    <UiStatusLine
      v-if="row.status === 'failed'"
      state="warn"
    >
      The shared browser did not start. Workbench works without it; it is only needed to attach recordings to GitHub.
      <template
        v-if="row.failure && row.failure.quote || row.reason"
        #quote
      >
        {{ (row.failure && row.failure.quote) || row.reason }}
      </template>
      <template #fix>
        {{ (row.failure && row.failure.fix) || 'Press Retry the shared browser. If it fails again, open deployment/github-browser in Rancher to see why.' }}
      </template>
    </UiStatusLine>
    <UiStatusLine
      v-else
      state="running"
    >
      The shared browser is still downloading. Workbench works without it; it is only needed to attach recordings to GitHub.
    </UiStatusLine>
    <Row
      v-if="row.status === 'failed' && install.admin"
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
