<script>
// The setup page, /dev/c/_/setup: Dev on this cluster, your own connections, and for administrators
// that only administrators use Dev for now, and whose GitHub token runs the shared queue (install-onboarding 3.3). Reached from
// the status chip, the home route while an administrator's cluster is not set up, My Work's Get set up
// widget, and ?setup=1. Every step is derived (setup-status.ts), so a reload lands where it was.
import {
  Page, Row, Section, Stack, UiBadge, UiBanner, UiButton, UiCode, UiText,
} from '../ui';
import ClusterSetup from '../components/setup/ClusterSetup.vue';
import GithubStep from '../components/setup/GithubStep.vue';
import AgentStep from '../components/setup/AgentStep.vue';
import { watchSetupStatus, refreshSetupStatus, setupLater } from '../setup-status';
import { promptForSecret } from '../secret-prompt';
import { setSecretOwner, readSecretOwnerState } from '../secret-owner';
import { DEV_PRODUCT, BLANK_CLUSTER, STRATA_ROUTE } from '../config/constants';

const BADGE = {
  done: ['done', 'Done'], todo: ['muted', 'To do'], running: ['accent', 'In progress'], blocked: ['attention', 'Waiting'], failed: ['error', 'Needs attention'],
};

export default {
  name: 'DevSetup',

  components: {
    Page, Row, Section, Stack, UiBadge, UiBanner, UiButton, UiCode, UiText, ClusterSetup, GithubStep, AgentStep,
  },

  data() {
    return {
      status: null, stop: null, owning: '', error: '', owners: null, strataTo: { name: STRATA_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } },
    };
  },

  computed: {
    steps() {
      return this.status?.steps || [];
    },

    step() {
      return (id) => this.steps.find((s) => s.id === id) || null;
    },

    integrations() {
      return this.steps.filter((s) => ['jira', 'figma', 'confluence', 'vpn', 'notes-backup'].includes(s.id));
    },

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
    badge(step) {
      return BADGE[step?.state] || BADGE.todo;
    },

    scrollToHash() {
      const id = (this.$route?.hash || '').replace(/^#/, '');

      if (id) {
        this.$nextTick(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
      }
    },

    async connect(step) {
      if (step.id === 'notes-backup') {
        this.$router.push(this.strataTo).catch(() => {});

        return;
      }
      await promptForSecret(step.id);
      await refreshSetupStatus(true);
    },

    async later(step) {
      await setupLater(step.id).catch((e) => {
        this.error = e?.message || String(e);
      });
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

      <Section
        id="github"
        boxed
        title="GitHub"
      >
        <template #actions>
          <UiBadge
            v-if="step('github')"
            :tone="badge(step('github'))[0]"
            size="xs"
          >
            {{ badge(step('github'))[1] }}
          </UiBadge>
        </template>
        <GithubStep />
      </Section>

      <Section
        id="agent"
        boxed
        title="Coding agent"
      >
        <template #actions>
          <UiBadge
            v-if="step('agent')"
            :tone="badge(step('agent'))[0]"
            size="xs"
          >
            {{ badge(step('agent'))[1] }}
          </UiBadge>
        </template>
        <AgentStep />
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

      <Section
        id="integrations"
        boxed
        title="Optional connections"
        meta="Each one asks when you first use what needs it. Connect them now, or put them off."
      >
        <Stack gap="3">
          <Row
            v-for="s in integrations"
            :key="s.id"
            gap="3"
            align="center"
            wrap
            :data-testid="`setup-integration-${ s.id }`"
          >
            <Stack
              gap="1"
              fill
            >
              <Row
                gap="2"
                align="center"
              >
                <UiText weight="semibold">
                  {{ s.label }}
                </UiText>
                <UiBadge
                  :tone="s.state === 'done' ? 'done' : 'muted'"
                  size="xs"
                >
                  {{ s.id === 'notes-backup' ? (s.detail || (s.later ? 'Later' : 'Not chosen')) : s.state === 'done' ? 'Connected' : s.later ? 'Later' : 'Not connected' }}
                </UiBadge>
              </Row>
              <UiText
                size="sm"
                tone="muted"
              >
                {{ s.why }}
              </UiText>
            </Stack>
            <UiButton
              size="small"
              @click="connect(s)"
            >
              {{ s.id === 'notes-backup' ? 'Open Notes' : s.state === 'done' ? 'Replace' : 'Connect' }}
            </UiButton>
            <UiButton
              v-if="s.state !== 'done' && !s.later"
              size="small"
              variant="tertiary"
              @click="later(s)"
            >
              Later
            </UiButton>
          </Row>
          <UiBanner
            v-if="error"
            color="error"
            :label="error"
          />
        </Stack>
      </Section>
    </Stack>
  </Page>
</template>
