<script>
// Get set up: on a first visit, one card that asks for the one thing Dev needs first, GitHub (onboarding P3,
// decision D1), and once that is connected, the way to the first piece of real work. My Work hosts it and owns
// none of it: the button is the GitHub step's own `start()`, the one ask (connect.ts).
//
// Four states: the cluster is still being set up (progress); GitHub is not connected (one card: Connect
// GitHub); its saved token stopped working (the same card: GitHub is disconnected, Replace token); and done
// ("You're set up", with Hide, and the first piece of work). The coding agent, Jira, Figma, Confluence and the
// VPN are never offered here: each is asked for when something that needs it is pressed.
import {
  Stack, Row, Box, UiText, UiButton, UiIcon, UiInput, UiLink, UiProgressBar, UiSkeleton, UiHeading, UiSplitButton,
} from '../../../ui';
import { NarrowMixin } from '../../../design/narrow';
import { firstWork, parseWorkLink } from '../../../row-actions.mjs';
import { home, homeRepo, serviceState } from '../../../home/home-data';
import { connect } from '../../../home/setup-gate';
import { runAction } from '../../../home/run-action';
import { openCreateWorkspace } from '../../../create-workspace';
import { DEV_PRODUCT, BLANK_CLUSTER, TOOLS_ROUTE, STRATA_ROUTE } from '../../../config/constants';
import { ask as askConnect } from '../../../connect';

export default {
  name: 'HomeSetupWidget',

  components: {
    Stack, Row, Box, UiText, UiButton, UiIcon, UiInput, UiLink, UiProgressBar, UiSkeleton, UiHeading, UiSplitButton,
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
    return {
      link: '', linkError: '', starting: '', busy: '',
    };
  },

  computed: {
    /** Tools and Notes, linked from the first-visit line: the pages the side menu shows only as icons. */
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

    showFirstWork() {
      const github = this.step('github') || { state: serviceState('github') === 'done' ? 'done' : 'todo' };
      const first = this.step('first-work');

      return (first ? first.state !== 'done' : home.workspacesLoaded && !home.workspaces.length) && github.state !== 'blocked';
    },

    offers() {
      return firstWork(home.queue.work);
    },

    poolUrl() {
      return `https://github.com/${ homeRepo() }/issues?q=${ encodeURIComponent('is:open is:issue no:assignee') }`;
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
          await connect('github', one.why);
        }
      } finally {
        this.busy = '';
      }
    },

    async begin(offer) {
      this.starting = offer.kind === 'review' ? `review-${ offer.row.number }` : `fix-${ offer.row.number }`;
      try {
        await runAction(offer.kind === 'review' ? 'review' : 'issue', offer.kind === 'review' ? 'review' : 'fix', offer.row, { router: this.$router });
      } finally {
        this.starting = '';
      }
    },

    async beginLink() {
      this.linkError = '';
      const work = parseWorkLink(this.link);

      if (!work) {
        this.linkError = 'Paste a link to a pull request or an issue on GitHub.';

        return;
      }
      this.starting = 'link';
      try {
        const row = { number: work.number, repo: work.repo, title: '' };
        const result = await runAction(work.kind === 'pr' ? 'review' : 'issue', work.kind === 'pr' ? 'review' : 'fix', row, { router: this.$router });

        if (result.ok) {
          this.link = '';
        } else if (result.error) {
          this.linkError = result.error;
        }
      } finally {
        this.starting = '';
      }
    },

    create() {
      openCreateWorkspace();
    },
  },
};
</script>

<template>
  <Stack gap="4">
    <Stack
      v-if="!status || !status.checked"
      gap="2"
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
        Setting up Dev on this cluster
      </UiText>
      <UiProgressBar
        v-if="cluster && cluster.progress"
        :value="cluster.progress.done"
        :max="cluster.progress.total"
        :label="`${ cluster.progress.done } of ${ cluster.progress.total }`"
        aria-label="Dev's install progress"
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
        Dev isn't installed on this cluster yet
      </UiText>
      <UiText
        size="sm"
        tone="muted"
      >
        Ask a cluster admin to open Dev once. It installs itself.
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
          Dev works now: open <UiLink
            :to="toolsLink"
            data-testid="home-setup-tools"
          >Tools</UiLink> and <UiLink
            :to="notesLink"
            data-testid="home-setup-notes"
          >Notes</UiLink> from the side menu. Connect GitHub to see your pull requests and issues.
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

    <!-- C: done. -->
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

    <!-- Start your first piece of work: through the same gate as every row. -->
    <Box
      v-if="status && status.checked && ready && showFirstWork && !installing && phase !== 'needs-admin'"
      pad="3"
      tone="sunk"
      radius="card"
    >
      <Stack gap="2">
        <UiText weight="semibold">
          Start your first piece of work
        </UiText>
        <UiText
          size="sm"
          tone="muted"
        >
          Pick something real. Dev makes a workspace with a checkout and starts your agent on it.
        </UiText>
        <Row
          v-if="offers.length"
          gap="2"
          wrap
        >
          <UiButton
            v-for="offer in offers"
            :key="offer.label"
            variant="secondary"
            :disabled="!!starting"
            @click="begin(offer)"
          >
            {{ offer.label }}
          </UiButton>
        </Row>
        <Box
          as="form"
          @submit.prevent="beginLink"
        >
          <Row
            gap="2"
            align="center"
            wrap
          >
            <Box
              max-width="420px"
              fill
            >
              <UiInput
                v-model="link"
                placeholder="Paste a pull request or issue link"
                aria-label="A GitHub pull request or issue link to start on"
                :disabled="!!starting"
              />
            </Box>
            <UiButton
              variant="secondary"
              type="submit"
              :disabled="!!starting || !link.trim()"
            >
              {{ starting === 'link' ? 'Starting…' : 'Start' }}
            </UiButton>
          </Row>
        </Box>
        <UiText
          v-if="linkError"
          size="sm"
          tone="error"
        >
          {{ linkError }}
        </UiText>
        <Row
          v-if="!offers.length"
          gap="3"
          align="center"
          wrap
        >
          <UiText
            size="sm"
            tone="muted"
          >
            Nothing assigned?
          </UiText>
          <UiLink
            :href="poolUrl"
            external
          >Browse unassigned issues</UiLink>
          <UiButton
            variant="tertiary"
            size="small"
            @click="create"
          >
            Create a workspace
          </UiButton>
        </Row>
      </Stack>
    </Box>

  </Stack>
</template>
