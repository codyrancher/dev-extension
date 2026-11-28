<script>
// The setup page, /dev/c/_/setup: Dev on this cluster, your own connections, and for administrators
// that only administrators use Dev for now, and whose GitHub token runs the shared queue (install-onboarding 3.3). Reached from
// the status chip, the home route while an administrator's cluster is not set up, My Work's Get set up
// widget, and ?setup=1. Every step is derived (setup-status.ts), so a reload lands where it was.
import {
  Page, Row, Section, Stack, UiBadge, UiBanner, UiButton, UiCode, UiText,
} from '../ui';
import ClusterSetup from '../components/setup/ClusterSetup.vue';
import ConnectionsSection from '../components/connect/ConnectionsSection.vue';
import { watchSetupStatus, refreshSetupStatus } from '../setup-status';
import { setSecretOwner, readSecretOwnerState } from '../secret-owner';

export default {
  name: 'DevSetup',

  components: {
    Page, Row, Section, Stack, UiBadge, UiBanner, UiButton, UiCode, UiText, ClusterSetup, ConnectionsSection,
  },

  data() {
    return {
      status: null, stop: null, owning: '', error: '', owners: null,
    };
  },

  computed: {
    /** The store a call nobody can place is answered from: the one named, else the only holder. */
    standing() {
      const o = this.owners;

      if (!o) {
        return '';
      }

      return o.owner ? (o.holders.find((h) => h === o.owner || h === `dev-secrets-${ o.owner }`) || '') : (o.holders.length === 1 ? o.holders[0] : '');
    },
  },

  mounted() {
    this.stop = watchSetupStatus((s) => {
      this.status = s;
    });
    refreshSetupStatus(true).then((s) => {
      this.scrollToHash();
      if (s.admin) {
        this.readOwners();
      }
    }).catch(() => {});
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

    /** Which stores hold a token and which is named, read as the administrator from the cluster. */
    async readOwners() {
      this.owners = await readSecretOwnerState().catch(() => null);
    },

    async makeDefault(store) {
      this.owning = store;
      this.error = '';
      try {
        await setSecretOwner(store);
        await Promise.all([refreshSetupStatus(true), this.readOwners()]);
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.owning = '';
      }
    },
  },
};
</script>

<template>
  <Page
    title="Set up Dev"
    lede="Dev on this cluster, your own connections, and who can use it. Each step is read from what is already true, so this page picks up where you left it."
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
        meta="GitHub is the one Dev needs first. The rest are asked for when you first use what needs them."
      >
        <ConnectionsSection bare />
      </Section>

      <Section
        v-if="status && status.admin"
        id="access"
        boxed
        title="Who can use Dev"
      >
        <UiText
          size="sm"
          tone="muted"
          data-testid="setup-access-note"
        >
          Only Rancher administrators can use Dev on this Rancher for now. Per-person access is coming; until then anybody else who opens Dev is told so, and nothing is set up for them.
        </UiText>
      </Section>

      <Section
        v-if="status && status.admin && owners"
        id="queue"
        boxed
        title="Whose GitHub token runs the shared queue"
        meta="Administrators only. The My Work queue, automations and every GitHub call that cannot be traced to a person use one token, until per-person queues ship."
      >
        <Stack gap="3">
          <UiBanner
            v-if="!owners.owner && owners.holders.length > 1"
            color="warning"
            label="More than one person has saved a GitHub token and nobody is named as the default, so those calls are refused and the queue is stopped for everyone. Choose one below."
          />
          <UiBanner
            v-if="owners.owner && !standing"
            color="warning"
            :label="`The default is ${ owners.owner }, which holds no GitHub token. Choose a store that does.`"
          />
          <UiText
            v-if="!owners.holders.length"
            size="sm"
            tone="muted"
          >
            Nobody has saved a GitHub token yet.
          </UiText>
          <Row
            v-for="holder in owners.holders"
            :key="holder"
            gap="2"
            align="center"
            wrap
          >
            <UiCode>{{ holder }}</UiCode>
            <UiBadge
              v-if="standing === holder"
              tone="done"
              size="xs"
            >
              runs the queue
            </UiBadge>
            <UiButton
              v-else
              size="small"
              :disabled="!!owning"
              :data-testid="`setup-queue-default-${ holder }`"
              @click="makeDefault(holder)"
            >
              {{ owning === holder ? 'Saving…' : 'Make this the default' }}
            </UiButton>
          </Row>
          <UiText
            size="sm"
            tone="muted"
          >
            Choosing restarts Dev's API, which takes a few seconds.
          </UiText>
        </Stack>
      </Section>
    </Stack>
  </Page>
</template>
