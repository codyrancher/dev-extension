<script>
// SURE bugs: the team's SURE queues in Jira, by the saved filters the team keeps (jira-queue.mjs), each
// row with the triage step its status is waiting on. Read when shown, then pushed while open. A queue
// already drawn stays drawn when a read fails, under the reason.
import {
  Stack, Row, Section, UiBadge, UiText, UiEmptyState, UiButton, UiBanner,
} from '../../../ui';
import WorkList from '../WorkList.vue';
import WorkRow from '../WorkRow.vue';
import { rowActions } from '../../../row-actions.mjs';
import { home, readJira, liveJira } from '../../../home/home-data';
import { connect } from '../../../home/setup-gate';
import { actionForBug, TRIAGE_ACTIONS } from '../../../jira';
import { settingsSource } from '../../../settings-source';

export default {
  name: 'HomeJiraWidget',

  components: {
    Stack, Row, Section, UiBadge, UiText, UiEmptyState, UiButton, UiBanner, WorkList, WorkRow,
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
  },

  mounted() {
    if (!home.jira.loaded) {
      readJira();
    }
    this.stop = liveJira();
  },

  beforeUnmount() {
    this.stop?.();
  },

  computed: {
    jira() {
      return home.jira;
    },

    /** The Jira server's host, from the cluster's `jiraBase` setting, for the words that name it. */
    jiraHost() {
      try {
        return new URL(settingsSource.settings.jiraBase).host;
      } catch {
        return 'your Jira server';
      }
    },

    categories() {
      const wanted = new Set(this.widget.config.queues);

      // A queue with nothing in it is not drawn (desktop.md W6): no "Nothing in this queue." lists.
      return (this.jira.queue?.categories || []).filter((cat) => wanted.has(cat.id) && ((cat.bugs || []).length || cat.error));
    },
  },

  methods: {
    triage(bug, cat) {
      return TRIAGE_ACTIONS[actionForBug(bug, cat)]?.label || '';
    },

    actionsFor(bug, cat) {
      return rowActions('jira', bug, { triage: this.triage(bug, cat) });
    },

    open(url) {
      window.open(url, '_blank', 'noopener');
    },

    async connectJira() {
      if (await connect('jira', `My Work lists your team's SURE bugs from ${ this.jiraHost } with your Jira token.`)) {
        readJira(true);
      }
    },
  },
};
</script>

<template>
  <Stack gap="4">
    <WorkList
      v-if="!jira.loaded"
      :rows="[]"
      loading
      label="SURE bugs"
    />
    <template v-else>
      <UiBanner
        v-if="jira.error"
        color="warning"
        data-testid="my-work-jira-error"
      >
        {{ jira.error }}<template v-if="jira.queue">
          The queues below are as they were last read.
        </template>
      </UiBanner>
      <UiEmptyState
        v-if="jira.queue && !jira.queue.configured && jira.queue.reason"
        icon="icon-warning"
        title="Jira is not set up on this cluster"
        :description="jira.queue.reason"
        data-testid="my-work-jira-unset"
      />
      <UiEmptyState
        v-else-if="jira.queue && !jira.queue.configured"
        icon="icon-warning"
        title="Connect Jira to see your team's SURE bugs"
        :description="`Connects to ${ jiraHost } with your own token, stored in your Secret on this cluster. If a token is already set, Jira refused it.`"
        data-testid="my-work-jira-unconfigured"
      >
        <template #actions>
          <UiButton
            variant="secondary"
            data-testid="my-work-connect-jira"
            @click="connectJira"
          >
            Connect Jira
          </UiButton>
        </template>
      </UiEmptyState>
      <template v-else-if="jira.queue">
        <Row
          gap="3"
          align="baseline"
          wrap
          data-testid="my-work-jira-who"
        >
          <UiText
            v-if="jira.queue.login"
            size="sm"
            tone="muted"
          >Signed in to Jira as {{ jira.queue.login }}</UiText>
          <UiButton
            variant="tertiary"
            size="small"
            right-icon="external-link"
            @click="open(jira.queue.dashboardUrl)"
          >
            Open the team dashboard
          </UiButton>
        </Row>
        <Section
          v-for="cat in categories"
          :key="cat.id"
          :level="4"
          :title="cat.label"
          :count="cat.total"
        >
          <template #actions>
            <UiButton
              variant="tertiary"
              size="small"
              right-icon="external-link"
              :aria-label="`Open ${ cat.label } in Jira`"
              @click="open(cat.url)"
            >
              Open in Jira
            </UiButton>
          </template>
          <UiText
            v-if="cat.error"
            size="sm"
            tone="error"
          >
            This filter could not be read: {{ cat.error }}
          </UiText>
          <WorkList
            v-else
            :rows="cat.bugs"
            :limit="widget.config.rows"
            :label="cat.label"
          >
            <template #default="{ row }">
              <WorkRow
                kind="jira"
                :row="row"
                :actions="actionsFor(row, cat)"
                :title="`${ row.key } ${ row.summary }`"
                :href="row.url"
                :context="{ cat }"
              >
                <template #meta>
                  <UiBadge
                    tone="muted"
                    size="xs"
                  >{{ row.status }}</UiBadge>
                  <UiText
                    v-if="row.priority"
                    size="xs"
                    tone="muted"
                  >{{ row.priority }}</UiText>
                  <UiText
                    size="xs"
                    tone="muted"
                  >{{ row.assignee ? row.assignee.displayName : 'unassigned' }}</UiText>
                  <UiText
                    size="xs"
                    :tone="row.overdue ? 'error' : 'muted'"
                    :weight="row.overdue ? 'semibold' : 'normal'"
                    :title="row.overdue ? 'Past the deadline for this status' : 'Business days since it was raised'"
                  >{{ row.ageDays }}d</UiText>
                </template>
              </WorkRow>
            </template>
            <template #empty>
              <UiText
                size="sm"
                tone="muted"
              >
                Nothing in this queue.
              </UiText>
            </template>
          </WorkList>
        </Section>
      </template>
    </template>
  </Stack>
</template>
