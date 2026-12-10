<script>
// The setup page, /dev/c/_/setup: Dev on this cluster, your own connections, and for administrators
// that only administrators use Dev for now, and whose GitHub token runs the shared queue (install-onboarding 3.3). Reached from
// the status chip, the home route while an administrator's cluster is not set up, My Work's Get set up
// widget, and ?setup=1. Every step is derived (setup-status.ts), so a reload lands where it was.
// Since multi-user phase 2 the queue section shows only before Finish: Finish's chooser is what says whose the work is.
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

    /** Which stores hold a token and which is named: dev-api's answer, or the stores' names alone (secret-owner.ts). */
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

      <!-- Gone once the person's record is finished (multi-user P2.13, design S1): the queue is each person's own. -->
      <Section
        v-if="status && status.admin && !status.finished && owners"
        id="queue"
        boxed
        title="Whose GitHub token runs the shared queue"
        meta="The My Work queue, automations and any GitHub call not made for one person use this token."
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
            Choosing one restarts Workbench's API for a few seconds.
          </UiText>
        </Stack>
      </Section>
    </Stack>
  </Page>
</template>
