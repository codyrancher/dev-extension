<script>
// The setup page, /dev/c/_/setup: Dev on this cluster, and your own connections. Reached from the status chip, the
// home route while an administrator's cluster is not set up, My Work's Get set up widget, and ?setup=1. Every step is
// derived (setup-status.ts), so a reload lands where it was. Since multi-user R2 there is no shared queue to name an
// owner for: each person's lists use their own GitHub.
import { Page, Section, Stack } from '../ui';
import ClusterSetup from '../components/setup/ClusterSetup.vue';
import ConnectionsSection from '../components/connect/ConnectionsSection.vue';
import { watchSetupStatus, refreshSetupStatus } from '../setup-status';

export default {
  name: 'DevSetup',

  components: {
    Page, Section, Stack, ClusterSetup, ConnectionsSection,
  },

  data() {
    return { status: null, stop: null };
  },

  mounted() {
    this.stop = watchSetupStatus((s) => {
      this.status = s;
    });
    refreshSetupStatus(true).then(() => this.scrollToHash()).catch(() => {});
  },

  beforeUnmount() {
    this.stop?.();
  },

  methods: {
    scrollToHash() {
      const id = (this.$route?.hash || '').replace(/^#/, '');

      if (id) {
        this.$nextTick(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
      }
    },
  },
};
</script>

<template>
  <Page
    title="Set up Workbench"
    lede="Workbench on this cluster, and your own connections."
  >
    <Stack
      gap="5"
      data-testid="dev-setup-page"
    >
      <ClusterSetup page />

      <!-- Your own connections: the same rows as Settings → Connections, each asked for when first needed. -->
      <Section
        id="connections-setup"
        boxed
        title="Your connections"
        meta="GitHub comes first. The rest are asked for when you first need them."
      >
        <ConnectionsSection bare />
      </Section>
    </Stack>
  </Page>
</template>
