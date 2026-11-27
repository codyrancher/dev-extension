<script>
// Pull requests: the ones waiting on you (your review is requested, they are assigned to you, or you
// reviewed them and they are still open), or the ones you wrote. One row each, with one button for the
// next step; the list, its order, its details and its actions are the widget's config (home-layout.mjs).
import {
  Stack, Row, UiBadge, UiText, UiLink, UiEmptyState, UiButton,
} from '../../../ui';
import WorkList from '../WorkList.vue';
import WorkRow from '../WorkRow.vue';
import { prRows, rowActions, waitingOnMe } from '../../../row-actions.mjs';
import {
  home, homeRepo, workspaceOf, prWork, serviceState, refreshHome,
} from '../../../home/home-data';
import { NarrowMixin } from '../../../design/narrow';
import { connect } from '../../../home/setup-gate';
import { workspaceRoute } from '../../../home/run-action';
import { knownStatus } from '../../../workspace-status';
import { ago } from '../../../chat-state.mjs';

export default {
  name: 'HomePrListWidget',

  mixins: [NarrowMixin],

  components: {
    Stack, Row, UiBadge, UiText, UiLink, UiEmptyState, UiButton, WorkList, WorkRow,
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

    // Skeleton rows until there is something true to say: the queue heard, and the person's token checked.
    loading() {
      return !home.queue.work && (!home.queue.heard || (!!home.setup && !home.setup.checked));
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
        out.push({ label: `${ checks.pending } pending`, tone: 'attention' });
      }

      return out.length ? out : [{ label: 'CI green', tone: 'done' }];
    },

    ago(when) {
      return ago(when) || 'never';
    },

    connectGithub() {
      connect('github', 'My Work reads the pull requests waiting on you from GitHub with your token.');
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
    :rows="rows"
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
      <UiEmptyState
        v-if="github === 'todo' || github === 'failed'"
        icon="icon-git"
        :title="github === 'failed' ? 'GitHub stopped accepting your token' : 'Connect GitHub to fill this in'"
        :description="mine
          ? 'Your open pull requests show up here, with Fix CI when one goes red and Merge once it is approved.'
          : 'Pull requests where someone asks for your review, or that are assigned to you, show up here, with a Review button that starts an agent on them.'"
      >
        <template #actions>
          <UiButton
            variant="link"
            data-testid="home-connect-github"
            @click="connectGithub"
          >
            {{ github === 'failed' ? 'Replace token' : 'Connect GitHub' }}
          </UiButton>
        </template>
      </UiEmptyState>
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
      <UiEmptyState
        v-else-if="mine"
        icon="icon-git"
        title="You have no open pull requests."
        description="Start a fix from an issue, and the pull request your agent opens lands here."
      />
      <UiEmptyState
        v-else
        icon="icon-checkmark"
        title="Nobody is waiting on your review."
        description="When someone asks for your review or assigns you a pull request, it shows up here."
      />
    </template>
  </WorkList>
</template>
