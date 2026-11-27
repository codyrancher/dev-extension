<script>
// Get set up: what is left before Dev can start work for this person, from setup-status.ts (which owns
// every step and how each is started), and the way to the first piece of real work. My Work hosts it
// and owns none of it: each step's button is the step's own `start()`, which prompts in place.
//
// Four states: the cluster is still being set up (progress); required steps are open (a checklist);
// all done ("You're set up", with Hide); and a required step broke (it comes back on top, and the
// layout will not let it be removed until it is fixed).
import {
  Stack, Row, Box, UiText, UiButton, UiIcon, UiChip, UiInput, UiLink, UiProgressBar, UiSkeleton, UiSpinner,
} from '../../../ui';
import { firstWork, parseWorkLink } from '../../../row-actions.mjs';
import { home, homeRepo, serviceState } from '../../../home/home-data';
import { connect } from '../../../home/setup-gate';
import { openInbox } from '../../../inbox';
import { runAction } from '../../../home/run-action';
import { openCreateWorkspace } from '../../../create-workspace';
import { DEV_PRODUCT, BLANK_CLUSTER, SETUP_ROUTE } from '../../../config/constants';

const REQUIRED = ['cluster', 'github', 'agent'];
const OPTIONAL = ['jira', 'figma', 'confluence', 'vpn', 'notes-backup'];

export default {
  name: 'HomeSetupWidget',

  components: {
    Stack, Row, Box, UiText, UiButton, UiIcon, UiChip, UiInput, UiLink, UiProgressBar, UiSkeleton, UiSpinner,
  },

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

    /** The required steps, and first-work once GitHub is done. Without a setup module, GitHub alone. */
    checklist() {
      if (this.status?.untracked) {
        const github = serviceState('github');

        return github === 'done' || github === 'unknown' ? [] : [{
          id: 'github', label: 'Connect GitHub', required: true, state: github === 'failed' ? 'failed' : 'todo', why: 'Dev reads the pull requests and issues waiting on you, and your agents push branches with it.',
        }];
      }

      return (this.status?.steps || []).filter((one) => REQUIRED.includes(one.id) && one.id !== 'cluster');
    },

    ready() {
      return this.checklist.every((one) => one.state === 'done') && !this.installing && this.phase !== 'needs-admin';
    },

    /** The first required step not done: its button is the primary one on the page. */
    next() {
      return this.checklist.find((one) => one.state !== 'done')?.id || '';
    },

    showFirstWork() {
      const github = this.step('github') || { state: serviceState('github') === 'done' ? 'done' : 'todo' };
      const first = this.step('first-work');

      return (first ? first.state !== 'done' : home.workspacesLoaded && !home.workspaces.length) && github.state !== 'blocked';
    },

    offers() {
      return firstWork(home.queue.work);
    },

    access() {
      const access = this.step('access');

      return access && access.state !== 'done' ? access : null;
    },

    optional() {
      return (this.status?.steps || []).filter((one) => OPTIONAL.includes(one.id));
    },

    done() {
      return this.checklist.filter((one) => one.state === 'done').length;
    },

    poolUrl() {
      return `https://github.com/${ homeRepo() }/issues?q=${ encodeURIComponent('is:open is:issue no:assignee') }`;
    },

    setupTo() {
      return { name: SETUP_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },
  },

  methods: {
    openInbox,

    // ── notifications (onboarding implementer, 2026-11-27): a step's problem or note is the inbox's to say ──
    /**
     * The bell's item a step points to instead of repeating it: its failure, a signed-out agent, or a done step's
     * note the inbox also lists (a GitHub token without the `project` scope). Empty when the step says its own.
     */
    inboxLinkOf(one) {
      if (['failed', 'blocked'].includes(one.state) || (one.detail && one.state !== 'done' && ['github', 'agent', 'cli'].includes(one.id))) {
        return this.inboxIdOf(one);
      }
      if (one.id === 'github' && one.state === 'done' && /`project` scope/.test(one.detail || '')) {
        return 'github-scope';
      }

      return '';
    },

    openInboxAt(one) {
      openInbox(this.inboxLinkOf(one));
    },
    // ── end notifications ──

    /** The bell's item for a step's problem (inbox.ts's stable ids). */
    inboxIdOf(one) {
      if (one.id === 'github') {
        return home.setup?.sharedStoreConflict ? 'github-default' : 'github';
      }

      return { agent: 'cli', cli: 'cli' }[one.id] || `setup-${ one.id }`;
    },

    step(id) {
      return (this.status?.steps || []).find((one) => one.id === id) || null;
    },

    icon(state) {
      return {
        done: 'icon-checkmark', failed: 'icon-warning', blocked: 'icon-warning', running: 'icon-spinner',
      }[state] || 'icon-dot-open';
    },

    tone(state) {
      return { done: 'done', failed: 'error', blocked: 'attention' }[state] || 'muted';
    },

    buttonLabel(one) {
      if (one.id === 'github') {
        return one.state === 'failed' ? 'Replace token' : 'Connect GitHub';
      }
      if (one.id === 'agent') {
        return 'Choose your coding agent';
      }

      return one.label;
    },

    async start(one) {
      this.busy = one.id;
      try {
        if (one.start) {
          await one.start();
        } else if (one.id === 'github') {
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

    <!-- B and D: required steps open, or one broke. -->
    <Stack
      v-else-if="!ready"
      gap="3"
    >
      <UiText
        v-if="!status.untracked"
        size="sm"
        tone="muted"
      >
        {{ done }} of {{ checklist.length }} done
      </UiText>
      <Row
        v-for="one in checklist"
        :key="one.id"
        gap="3"
        align="start"
      >
        <UiIcon
          :name="icon(one.state)"
          :tone="tone(one.state)"
          size="md"
        />
        <Stack
          gap="1"
          fill
        >
          <UiText weight="semibold">
            {{ one.label }}
          </UiText>
          <!--
            A problem is the inbox's to say (the notifications rules, 2026-11-27: one fact in one place), so a
            failed or blocked step links to its item in the bell rather than repeating it. Progress stays here.
          -->
          <!-- notifications (onboarding implementer): a short link at the step's text, not a full-width button. -->
          <Row v-if="inboxLinkOf(one)">
            <UiLink
              href="#notifications"
              :data-testid="`home-setup-${ one.id }-inbox`"
              @click.prevent="openInboxAt(one)"
            >
              {{ one.state === 'done' ? 'See the note in notifications' : 'See what is wrong in notifications' }}
            </UiLink>
          </Row>
          <UiText
            v-else-if="one.detail"
            size="sm"
            tone="muted"
          >
            {{ one.detail }}
          </UiText>
          <UiText
            v-if="one.state !== 'done' && one.why"
            size="sm"
            tone="muted"
          >
            {{ one.why }}
          </UiText>
          <Row
            v-if="one.state !== 'done'"
            gap="2"
            align="center"
            wrap
          >
            <UiButton
              :variant="one.id === next ? 'primary' : 'secondary'"
              :disabled="busy === one.id || one.state === 'blocked'"
              :data-testid="`home-setup-${ one.id }`"
              @click="start(one)"
            >
              {{ busy === one.id ? 'Opening…' : buttonLabel(one) }}
            </UiButton>
            <UiLink
              v-if="one.tokenUrl"
              :href="one.tokenUrl"
              external
            >Create a token</UiLink>
          </Row>
        </Stack>
      </Row>
    </Stack>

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
      v-if="status && status.checked && showFirstWork && !installing && phase !== 'needs-admin'"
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

    <Row
      v-if="access"
      gap="3"
      align="center"
      wrap
    >
      <UiText size="sm">
        Let others use Dev
      </UiText>
      <UiButton
        variant="tertiary"
        size="small"
        @click="$router.push(setupTo)"
      >
        Open setup
      </UiButton>
    </Row>

    <Row
      v-if="optional.length && !installing"
      gap="2"
      align="center"
      wrap
    >
      <UiText
        size="sm"
        tone="muted"
      >
        Optional, when you need them:
      </UiText>
      <UiChip
        v-for="one in optional"
        :key="one.id"
        :selected="one.state === 'done'"
        :tone="one.state === 'failed' ? 'error' : undefined"
        :title="one.detail || one.why"
        :disabled="busy === one.id"
        @click="start(one)"
      >
        {{ one.label }}{{ one.state === 'done' ? ' ✓' : (one.later ? ' (later)' : '') }}
      </UiChip>
    </Row>
  </Stack>
</template>
