<script>
// Get set up: on a first visit, one card that asks for the one thing Dev needs first, GitHub (onboarding P3,
// decision D1), and once that is connected, the way to the first piece of real work. My Work hosts it and owns
// none of it: the button is the GitHub step's own `start()`, the one ask (connect.ts).
//
// Four states: the cluster is still being set up (progress); GitHub is not connected (one card: Connect
// GitHub); its saved token stopped working (the same card: GitHub is disconnected, Replace token); and done. Done
// is First steps for a person who connected GitHub with no workspace (onboarding P4, FirstSteps.vue), and for
// everyone else "You're set up", with Hide, when the layout keeps the widget. The coding agent, Jira, Figma,
// Confluence and the VPN are never offered here: each is asked for when something that needs it is pressed.
import {
  Stack, Row, UiText, UiButton, UiIcon, UiLink, UiProgressBar, UiSkeleton, UiHeading, UiSplitButton,
} from '../../../ui';
import { NarrowMixin } from '../../../design/narrow';
import { home, serviceState, noteGithubConnected } from '../../../home/home-data';
import { requireSetup } from '../../../setup-status';
import { DEV_PRODUCT, BLANK_CLUSTER, TOOLS_ROUTE, STRATA_ROUTE } from '../../../config/constants';
import { ask as askConnect, onConnectionSaved } from '../../../connect';
import { firstStepsShown, startFirstStepsIfNew } from '../../../home/first-steps';
import FirstSteps from './FirstSteps.vue';
import SkillsNotice from '../SkillsNotice.vue';

export default {
  name: 'HomeSetupWidget',

  components: {
    Stack, Row, UiText, UiButton, UiIcon, UiLink, UiProgressBar, UiSkeleton, UiHeading, UiSplitButton, FirstSteps, SkillsNotice,
  },

  mixins: [NarrowMixin],

  props: {
    widget: {
      type:     Object,
      required: true,
    },
  },

  emits: ['remove'],

  data() {
    return { busy: '' };
  },

  // Connecting GitHub here, with no workspace yet, is what starts First steps (G-8: nobody else gets the list).
  mounted() {
    this.stopSaved = onConnectionSaved((id) => {
      if (id === 'github') {
        startFirstStepsIfNew();
        // The lists load until GitHub has been read with it, rather than say nothing is waiting (W2).
        noteGithubConnected();
      }
    });
  },

  beforeUnmount() {
    this.stopSaved?.();
  },

  computed: {
    /**
     * Tools and Notes, linked from the first-visit line, which says where else they are: the bar at the top on a desktop,
     * the ☰ menu on a phone (it said "the side menu", which Workbench does not have; C5).
     */
    toolsLink() {
      return { name: TOOLS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

    notesLink() {
      return { name: STRATA_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

    status() {
      return home.setup;
    },

    phase() {
      return this.status?.phase || '';
    },

    installing() {
      return ['bootstrapping', 'upgrading'].includes(this.phase);
    },

    cluster() {
      return this.step('cluster');
    },

    /** GitHub's step: the one required step a person has (decision D1). Without a setup module, from the queue. */
    githubStep() {
      if (this.status?.untracked) {
        const github = serviceState('github');

        return github === 'done' || github === 'unknown' ? null : {
          id: 'github', label: 'Connect GitHub', required: true, state: github === 'failed' ? 'failed' : 'todo', why: '', detail: 'Your GitHub token stopped working.',
        };
      }
      const step = this.step('github');

      return step && step.state !== 'done' ? step : null;
    },

    ready() {
      return !this.githubStep && !this.installing && this.phase !== 'needs-admin';
    },

    firstSteps() {
      return firstStepsShown();
    },
  },

  methods: {
    step(id) {
      return (this.status?.steps || []).find((one) => one.id === id) || null;
    },

    async start(one) {
      this.busy = one.id;
      try {
        if (one.state === 'failed') {
          await askConnect('github', { mode: 'replace' });
        } else if (one.start) {
          await one.start();
        } else {
          await requireSetup(['github'], one.why);
        }
      } finally {
        this.busy = '';
      }
    },
  },
};
</script>

<template>
  <Stack gap="4">
    <!-- B3: no skills repository, or one that cannot be read, said where a new person looks, with the sheet that fixes it. -->
    <SkillsNotice v-if="status && status.checked && ready" />
    <Stack
      v-if="!status || !status.checked"
      gap="2"
      aria-busy="true"
    >
      <UiSkeleton width="40%" />
      <UiSkeleton
        size="meta"
        width="70%"
      />
    </Stack>

    <!-- A: the cluster is still being set up. -->
    <Stack
      v-else-if="installing"
      gap="2"
    >
      <UiText weight="semibold">
        Setting up Workbench on this cluster
      </UiText>
      <UiProgressBar
        v-if="cluster && cluster.progress"
        :value="cluster.progress.done"
        :max="cluster.progress.total"
        :label="`${ cluster.progress.done } of ${ cluster.progress.total }`"
        aria-label="Workbench's install progress"
      />
      <UiText
        size="sm"
        tone="muted"
      >
        {{ (cluster && cluster.detail) || 'You can look around. Buttons that need the cluster unlock when it is ready.' }}
      </UiText>
    </Stack>
    <Stack
      v-else-if="phase === 'needs-admin'"
      gap="2"
    >
      <UiText weight="semibold">
        Workbench's services aren't answering
      </UiText>
      <UiText
        size="sm"
        tone="muted"
      >
        A Rancher administrator can see why by opening Workbench.
      </UiText>
    </Stack>

    <!--
      B and D: GitHub is not connected yet, or its saved token stopped working. One card, one sentence, one button
      (onboarding P3, the design's 2.1 and 4.2): nothing else is asked for here, and nothing is in an error tone.
    -->
    <Row
      v-else-if="!ready && githubStep"
      gap="4"
      align="center"
      justify="between"
      wrap
      data-testid="home-setup-github-card"
    >
      <Stack
        gap="2"
        fill
      >
        <UiHeading :level="3">
          {{ githubStep.state === 'failed' ? 'GitHub is disconnected' : 'Connect GitHub' }}
        </UiHeading>
        <UiText
          v-if="githubStep.state === 'failed'"
          as="p"
        >
          {{ githubStep.detail }}
        </UiText>
        <!-- What works before GitHub, with the two pages as links: the side menu's icons have no words. -->
        <UiText
          v-else
          as="p"
          data-testid="home-setup-works-now"
        >
          Workbench works now: open <UiLink
            :to="toolsLink"
            data-testid="home-setup-tools"
          >Tools</UiLink> and <UiLink
            :to="notesLink"
            data-testid="home-setup-notes"
          >Notes</UiLink> {{ narrow ? 'from the ☰ menu' : 'from the bar at the top' }}. Connect GitHub to see your pull requests and issues.
        </UiText>
      </Stack>
      <UiSplitButton
        variant="primary"
        :options="[{ id: 'github', label: githubStep.state === 'failed' ? 'Replace token' : 'Connect GitHub' }]"
        value="github"
        :label="githubStep.state === 'failed' ? 'Replace token' : 'Connect GitHub'"
        :busy="busy === 'github'"
        :block="narrow"
        testid="home-setup-github"
        @pick="start(githubStep)"
      >
        {{ githubStep.state === 'failed' ? 'Replace token' : 'Connect GitHub' }}
      </UiSplitButton>
    </Row>

    <!-- C: done. First steps for a person new to Dev (onboarding P4); otherwise as before, when the layout keeps it. -->
    <FirstSteps v-else-if="firstSteps" />
    <Row
      v-else
      gap="3"
      align="center"
      justify="between"
      wrap
    >
      <Row
        gap="2"
        align="center"
      >
        <UiIcon
          name="icon-checkmark"
          tone="done"
          size="md"
        />
        <UiText weight="semibold">
          You're set up.
        </UiText>
      </Row>
      <UiButton
        variant="tertiary"
        data-testid="home-setup-hide"
        @click="$emit('remove')"
      >
        Hide
      </UiButton>
    </Row>
  </Stack>
</template>
