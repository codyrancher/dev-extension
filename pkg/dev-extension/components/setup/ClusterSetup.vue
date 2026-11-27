<script>
// Dev on this cluster: what setting it up creates, asked before anything is (install-onboarding 3.2,
// F6, AC 6), then each service's real state while it comes up (F7, F8, AC 7 and 8). And for somebody
// who is not an administrator, which of three things is in the way: nobody set Dev up yet, their
// account has no access, or Dev's services are not answering (F36, AC 33 and 34).
//
// Drawn by DevShell's full-page gate while Dev cannot be used yet, and at the top of the setup page.
import {
  Card, Divider, Row, Spacer, Stack, UiBanner, UiButton, UiCode, UiDisclosure, UiDot, UiHeading, UiIcon, UiLink, UiProgressBar, UiText,
} from '../../ui';
import { installState, retryClusterInstall } from '../../install-state';
import { probeDevApiHealth } from '../../api';
import { consentToInstall } from '../../install-gate';

/** What setting Dev up creates, for the consent card: by kind and name, the risky ones named first. */
const CREATES = [
  { what: 'A privileged agent pod bound to cluster-admin', where: 'dev-agents: Deployment agent, ServiceAccount agent, ClusterRoleBinding dev-agents-cluster-admin, Service agents-api', why: 'Where coding agents run. Anyone who can exec into it acts as cluster-admin, so the agent drawer is for administrators.' },
  { what: 'An aggregated API, ui-aggregator-api', where: 'APIService v1alpha1.ui.dev-extension.ourhome.dev, Deployment and Service in dev-system, a ClusterRole that may impersonate users', why: 'Carries your writes to Dev as you. While its APIService is unavailable, no namespace on this cluster finishes deleting.' },
  { what: 'Dev\'s API and the external services API', where: 'dev-system: Deployments dev-api and external-services-api, their Services, ServiceAccounts and roles; ClusterRoleBinding dev-api-edit (edit, cluster-wide)', why: 'Workspaces, automations, notes and the live events every page follows; GitHub, Jira and Confluence calls.' },
  { what: 'Apps Plus types and workspace templates', where: 'CRDs apps.appsplus.io and appinstances.appsplus.io, and about nine Apps', why: 'What a workspace is made from.' },
  { what: 'A shared browser', where: 'dev-system: Deployment github-browser (about 1.5 GB image)', why: 'Attaches screenshots and recordings to GitHub comments.' },
  { what: 'Files on the node', where: 'hostPath directories under /var/lib/rancher for the agent\'s home and each workspace\'s tree', why: 'Conversations and checkouts survive a pod restart. Dev assumes a single-node Rancher.' },
];

export default {
  name: 'ClusterSetup',

  components: {
    Card, Divider, Row, Spacer, Stack, UiBanner, UiButton, UiCode, UiDisclosure, UiDot, UiHeading, UiIcon, UiLink, UiProgressBar, UiText,
  },

  props: {
    /** On the setup page rather than the full-page gate: a ready cluster is one line, not a card. */
    page: { type: Boolean, default: false },
    /**
     * Draw one state as it would look, for a visual check: `?setup-gate=` progress, consent, not-set-up,
     * no-access or down. It changes what is drawn and nothing else; Set up now does nothing in it.
     */
    preview: { type: String, default: '' },
  },

  data() {
    return {
      install: installState, creates: CREATES, now: Date.now(), timer: null, copied: false, showCreates: false,
    };
  },

  computed: {
    phase() {
      return {
        consent: 'needs-consent', 'not-set-up': 'needs-admin', down: 'needs-admin', 'no-access': 'no-access', progress: 'bootstrapping',
      }[this.preview] || this.install.phase;
    },

    status() {
      return { down: 503, 'not-set-up': 404 }[this.preview] ?? this.install.devApiStatus;
    },

    readyCount() {
      return this.install.steps.filter((s) => s.status === 'ready').length;
    },

    progress() {
      return Math.round((this.readyCount / (this.install.steps.length || 1)) * 100);
    },

    /**
     * Not an administrator, and dev-api does not answer them: why, in their words. For now only
     * administrators use Dev (the person's decision, 2026-11-27), so nothing here promises access or says
     * the page opens by itself: it would not.
     */
    blocked() {
      if (this.phase === 'needs-admin' && (this.status >= 500 || this.status === 0)) {
        return {
          title: 'Dev\'s services aren\'t answering', text: 'Dev is installed, but its API is not answering right now. An administrator can see why in the dev-system namespace.', retry: true,
        };
      }
      if (this.phase === 'no-access' || this.phase === 'needs-admin') {
        return {
          title: 'Dev is for administrators for now',
          text:  `Only Rancher administrators can use Dev on this Rancher for now; per-person access is coming.${ this.phase === 'needs-admin' ? ' It has not been set up here yet either.' : '' } Nothing has been set up or saved for your account.`,
          copy:  'Copy a note for your administrator',
        };
      }

      return null;
    },

    showProgress() {
      return this.phase === 'bootstrapping' || (this.page && this.install.admin && this.phase !== 'needs-consent');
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
    setUpNow() {
      if (!this.preview) {
        consentToInstall();
      }
    },

    async retry() {
      if (this.preview) {
        return;
      }
      await retryClusterInstall();
      await probeDevApiHealth();
    },

    async copy() {
      const link = `${ window.location.origin }/dashboard/dev/c/_/setup`;
      const text = `I tried to open Dev on this Rancher (${ link }). It is for administrators only for now; per-person access is coming. Could you let me know when I can use it?`;

      try {
        await navigator.clipboard.writeText(text);
        this.copied = true;
      } catch {
        this.copied = false;
      }
    },

    elapsed(step) {
      if (!step.startedAt) {
        return '';
      }
      const s = Math.max(0, Math.round((this.now - step.startedAt) / 1000));

      return s >= 60 ? `${ Math.floor(s / 60) }m ${ s % 60 }s` : `${ s }s`;
    },

    word(step) {
      if (step.status === 'ready') {
        return 'Ready';
      }
      if (step.status === 'failed') {
        return 'Failed';
      }
      if (step.stuck) {
        return 'Stuck';
      }

      return step.status === 'running' ? 'Waiting' : 'Not started';
    },

    tone(step) {
      if (step.status === 'ready') {
        return 'done';
      }
      if (step.status === 'failed') {
        return 'error';
      }
      if (step.stuck) {
        return 'attention';
      }

      return step.status === 'running' ? 'accent' : 'muted';
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    data-testid="dev-cluster-setup"
  >
    <!-- Not an administrator, and Dev cannot be used: which of three reasons. -->
    <Card
      v-if="blocked"
      pad="5"
      gap="3"
      tone="raised"
      data-testid="dev-setup-blocked"
    >
      <UiHeading :level="2">
        {{ blocked.title }}
      </UiHeading>
      <UiText
        as="p"
        tone="muted"
      >
        {{ blocked.text }}
      </UiText>
      <Row
        gap="2"
        align="center"
      >
        <UiButton
          v-if="blocked.copy"
          @click="copy"
        >
          {{ copied ? 'Copied' : blocked.copy }}
        </UiButton>
        <UiButton
          v-if="blocked.retry"
          @click="retry"
        >
          Retry
        </UiButton>
      </Row>
    </Card>

    <!-- An administrator, on a cluster where Dev was never set up: what it will create, before it does. -->
    <Card
      v-else-if="phase === 'needs-consent'"
      pad="5"
      gap="4"
      tone="raised"
      data-testid="dev-setup-consent"
    >
      <UiHeading :level="2">
        Set up Dev on this Rancher
      </UiHeading>
      <UiText
        as="p"
        tone="muted"
      >
        Dev runs a few services in this cluster. Setting up takes about three minutes on a node with no cached images, and needs a Rancher administrator: you are one. Nothing has been created yet.
      </UiText>
      <Stack gap="3">
        <Row
          v-for="c in creates"
          :key="c.what"
          gap="2"
          align="start"
        >
          <UiDot tone="muted" />
          <Stack gap="1">
            <UiText weight="semibold">
              {{ c.what }}
            </UiText>
            <UiText
              size="sm"
              tone="muted"
            >
              {{ c.why }}
            </UiText>
            <UiText
              v-if="showCreates"
              size="xs"
              mono
            >
              {{ c.where }}
            </UiText>
          </Stack>
        </Row>
      </Stack>
      <Row
        gap="2"
        align="center"
        wrap
      >
        <UiButton
          variant="primary"
          data-testid="dev-setup-now"
          @click="setUpNow"
        >
          Set up now
        </UiButton>
        <UiButton
          variant="link"
          @click="showCreates = !showCreates"
        >
          {{ showCreates ? 'Hide the object names' : 'What exactly is created?' }}
        </UiButton>
      </Row>
      <UiText
        size="sm"
        tone="muted"
      >
        To remove Dev later, uninstall the extension and delete the APIService before the dev-system and dev-agents namespaces.
      </UiText>
    </Card>

    <!-- Coming up, or (on the setup page) how each service stands. -->
    <Card
      v-else-if="showProgress"
      pad="5"
      gap="4"
      tone="raised"
      data-testid="dev-bootstrap-gate"
    >
      <UiHeading :level="2">
        {{ phase === 'bootstrapping' ? 'Setting up Dev…' : 'Dev\'s services' }}
      </UiHeading>
      <UiText
        v-if="phase === 'bootstrapping'"
        as="p"
        tone="muted"
      >
        Each row turns ready when the cluster says it runs. Pulling images takes most of the time; a row that takes more than twice its usual time says so, with the reason the cluster gives. Dev opens as soon as its API answers, and the agent pod can finish after.
      </UiText>
      <Row
        justify="between"
        align="center"
      >
        <UiText
          size="sm"
          tone="muted"
        >
          {{ readyCount }} of {{ install.steps.length }} ready
        </UiText>
        <UiText
          size="sm"
          tone="muted"
        >
          {{ progress }}%
        </UiText>
      </Row>
      <UiProgressBar :value="progress" />
      <Stack gap="3">
        <Row
          v-for="s in install.steps"
          :key="s.id"
          gap="2"
          align="start"
          :data-testid="`dev-setup-row-${ s.id }`"
        >
          <UiDot
            :tone="tone(s)"
            :pulse="s.status === 'running' && !s.stuck"
          />
          <Stack
            gap="1"
            fill
          >
            <Row
              gap="2"
              align="baseline"
              wrap
            >
              <UiText weight="medium">
                {{ s.label }}
              </UiText>
              <UiText
                size="xs"
                :tone="s.stuck ? 'attention' : s.status === 'failed' ? 'error' : 'muted'"
              >
                {{ word(s) }}<template v-if="s.status === 'running'">
                  · {{ elapsed(s) }}
                </template>
              </UiText>
              <Spacer />
              <UiLink
                v-if="s.href"
                :href="s.href"
                external
                :title="`Open ${ s.resourceLabel } in Rancher`"
              >
                <Row
                  gap="1"
                  align="center"
                >
                  <UiText
                    size="xs"
                    mono
                    tone="accent"
                  >
                    {{ s.resourceLabel }}
                  </UiText>
                  <UiIcon
                    name="icon-external-link"
                    size="xs"
                    tone="accent"
                  />
                </Row>
              </UiLink>
            </Row>
            <UiText
              v-if="s.stuck"
              size="sm"
              tone="attention"
            >
              Taking longer than usual{{ s.reason ? `: ${ s.reason }` : '' }}.
            </UiText>
            <UiText
              v-else-if="s.detail"
              size="sm"
              :tone="s.status === 'failed' ? 'error' : 'muted'"
            >
              {{ s.detail }}
            </UiText>
          </Stack>
        </Row>
      </Stack>
      <Row justify="end">
        <UiButton
          v-if="install.admin"
          variant="secondary"
          size="small"
          :disabled="install.retrying"
          data-testid="dev-setup-retry"
          @click="retry"
        >
          {{ install.retrying ? 'Retrying…' : 'Retry setup' }}
        </UiButton>
      </Row>
    </Card>
  </Stack>
</template>
