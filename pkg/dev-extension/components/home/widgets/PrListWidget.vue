<script>
// Pull requests: the ones waiting on you (your review is requested, they are assigned to you, or you
// reviewed them and they are still open), or the ones you wrote. One row each, with one button for the
// next step; the list, its order, its details and its actions are the widget's config (home-layout.mjs).
import {
  Stack, Row, UiBadge, UiText, UiLink, UiEmptyState, UiButton, UiNoticeRow,
} from '../../../ui';
import WorkList from '../WorkList.vue';
import WorkRow from '../WorkRow.vue';
import PasteLink from '../PasteLink.vue';
import { prRows, rowActions, waitingOnMe } from '../../../row-actions.mjs';
import { emptySentence } from '../../../first-run-copy.mjs';
import {
  home, homeRepo, workspaceOf, prWork, serviceState, refreshHome, queueSyncingNow,
} from '../../../home/home-data';
import { NarrowMixin } from '../../../design/narrow';
import { requireSetup } from '../../../setup-status';
import { workspaceRoute, runAction } from '../../../home/run-action';
import { knownStatus } from '../../../workspace-status';
import { agoCompact as ago } from '../../../time-format.mjs';

export default {
  name: 'HomePrListWidget',

  mixins: [NarrowMixin],

  components: {
    Stack, Row, UiBadge, UiText, UiLink, UiEmptyState, UiButton, UiNoticeRow, WorkList, WorkRow, PasteLink,
  },

  data() {
    return { pasting: false };
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
  },

  computed: {
    config() {
      return this.widget.config;
    },

    mine() {
      return this.config.source === 'mine';
    },

    /** What the list is and what fills it, when it is empty (onboarding P4, R10). */
    emptySentence() {
      return emptySentence(this.widget);
    },

    rows() {
      return prRows(home.queue.work, this.config);
    },

    /** Everything the source holds before this widget's filters, to say how many they hide. */
    total() {
      return (this.mine ? home.queue.work?.mine : waitingOnMe(home.queue.work))?.length || 0;
    },

    github() {
      return serviceState('github');
    },

    // Skeleton rows until there is something true to say: the queue heard, the person's token checked, and GitHub
    // read with it once (W2: "appear here" while the first read was still to come).
    loading() {
      return (!home.queue.work && (!home.queue.heard || (!!home.setup && !home.setup.checked))) || queueSyncingNow();
    },

    /** Why the queue could not be read, when there is nothing drawn to show instead. */
    unavailable() {
      return !home.queue.work && home.queue.heard && home.queue.standing?.state === 'unavailable' ? home.queue.standing.note : '';
    },

    columns() {
      return new Set(this.config.columns);
    },

    /** The repository most rows are in, which its chip leaves out as noise. */
    homeRepo() {
      return homeRepo();
    },
  },

  methods: {
    /** A pasted pull request link that passed its check: the review starts, and its workspace opens (G-5). */
    async startReview(link) {
      const result = await runAction('review', 'review', link, { router: this.$router });
      const made = result.ok ? home.notice?.workspace || '' : '';

      if (made) {
        home.notice = null;
        this.pasting = false;
        this.$router.push(workspaceRoute(made));
      }

      return result;
    },

    workspace(pr) {
      return workspaceOf(prWork(pr).context, pr.repo);
    },

    actionsFor(pr) {
      const ws = this.workspace(pr);

      return rowActions(this.mine ? 'mine' : 'review', pr, { workspace: ws, findings: !!ws && knownStatus(ws)?.stage === 'findings' }, this.config.actions);
    },

    badges(checks) {
      if (!checks || !checks.total) {
        return [];
      }
      const out = [];

      if (checks.failing) {
        out.push({ label: `${ checks.failing } failing`, tone: 'error' });
      }
      if (checks.pending) {
        out.push({ label: `${ checks.pending } running`, tone: 'attention' });
      }

      return out.length ? out : [{ label: 'Checks passing', tone: 'done' }];
    },

    ago(when) {
      return ago(when) || 'never';
    },

    connectGithub() {
      requireSetup(['github'], 'My Work reads the pull requests waiting on you from GitHub with your token.');
    },

    retry() {
      refreshHome(false);
    },

    route(name) {
      return workspaceRoute(name);
    },
  },
};
</script>

<template>
  <WorkList
    :rows="github === 'failed' ? [] : rows"
    :limit="config.rows"
    :loading="loading"
    :label="widget.title"
  >
    <template #default="{ row }">
      <WorkRow
        :kind="mine ? 'mine' : 'review'"
        :row="row"
        :actions="actionsFor(row)"
        :title="`#${ row.number } ${ row.title }`"
        :to="workspace(row) ? route(workspace(row)) : null"
        :href="row.url"
        :context="{ workspace: workspace(row) }"
      >
        <template #meta>
          <!-- No "review requested" or "assigned" badge: it restates the widget's own title (desktop.md W3). -->
          <UiText
            v-if="columns.has('repo') && row.repo !== homeRepo"
            size="xs"
            tone="muted"
          >{{ row.repo }}</UiText>
          <UiText
            v-if="!mine && columns.has('author')"
            size="xs"
            tone="muted"
          >@{{ row.author }}</UiText>
          <template v-if="columns.has('ci')">
            <UiBadge
              v-for="badge in badges(row.checks)"
              :key="badge.label"
              :tone="badge.tone"
              size="xs"
            >{{ badge.label }}</UiBadge>
          </template>
          <template v-if="columns.has('issue') && row.issue">
            <UiText
              v-if="narrow"
              size="xs"
              tone="muted"
            >fixes #{{ row.issue.number }}</UiText>
            <UiLink
              v-else
              :href="row.issue.url"
              external
            >fixes #{{ row.issue.number }}</UiLink>
          </template>
          <UiBadge
            v-if="columns.has('draft') && row.draft"
            tone="muted"
            size="xs"
          >draft</UiBadge>
          <UiBadge
            v-if="columns.has('approved') && row.approved"
            tone="done"
            size="xs"
          >approved</UiBadge>
          <UiText
            v-if="columns.has('updated')"
            size="xs"
            tone="muted"
          >updated {{ ago(row.updatedAt) }}</UiText>
          <UiText
            v-if="columns.has('reviewed') && !mine"
            size="xs"
            tone="muted"
          >my last review {{ ago(row.reviewedAt) }}</UiText>
          <UiText
            v-if="columns.has('commented')"
            size="xs"
            tone="muted"
          >last comment {{ ago(row.commentedAt) }}</UiText>
          <UiText
            v-if="columns.has('size') && row.stat"
            size="xs"
            tone="muted"
          >+{{ row.stat.added }} −{{ row.stat.removed }} · {{ row.stat.files }} files</UiText>
          <UiText
            v-if="workspace(row)"
            size="xs"
            tone="muted"
          >in {{ workspace(row) }}</UiText>
        </template>
      </WorkRow>
    </template>
    <template #empty>
      <!-- Not connected, or disconnected: one quiet line in place of the list (P3, section 7), no error tone. -->
      <UiNoticeRow
        v-if="github === 'todo' || github === 'failed'"
        as="div"
        tone="muted"
        quiet-message
        :message="github === 'failed' ? 'GitHub is disconnected.' : 'Connect GitHub to see this.'"
        :action="github === 'failed' ? 'Replace token' : ''"
        data-testid="home-connect-github"
        @action="connectGithub"
      />
      <UiEmptyState
        v-else-if="unavailable"
        icon="icon-warning"
        title="GitHub could not be read"
        :description="unavailable"
      >
        <template #actions>
          <UiButton
            variant="secondary"
            @click="retry"
          >
            Try again
          </UiButton>
        </template>
      </UiEmptyState>
      <UiEmptyState
        v-else-if="total"
        icon="icon-filter"
        title="Nothing matches this widget's settings"
        :description="`${ total } ${ total === 1 ? 'is' : 'are' } left out by its settings in the layout. To change them, ask an agent: Customize, at the top, suggests how.`"
      />
      <!-- Day one (onboarding P4, R10): what the list is and what makes something appear in it, muted. -->
      <UiNoticeRow
        v-else-if="mine || !pasting"
        as="div"
        tone="muted"
        quiet-message
        :message="emptySentence"
        :action="mine ? '' : 'Paste a pull request link'"
        data-testid="home-pr-list-empty"
        @action="pasting = true"
      />
      <PasteLink
        v-else
        kind="pr"
        :start="startReview"
        testid="home-pr-list-paste"
        @cancel="pasting = false"
      />
    </template>
  </WorkList>
</template>
