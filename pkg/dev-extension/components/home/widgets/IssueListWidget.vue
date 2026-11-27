<script>
// Issues: the ones assigned to you and the ones you follow (what were the Issues and Tracker tabs),
// or the unassigned pool. Each row opens to the stages its fix goes through, the same stepper the
// workspace rail draws. Following one by number is at the foot of the widget.
import {
  Stack, Row, Box, UiBadge, UiText, UiLink, UiEmptyState, UiButton, UiInput, UiDisclosure,
} from '../../../ui';
import WorkList from '../WorkList.vue';
import WorkRow from '../WorkRow.vue';
import StageSteps from '../../StageSteps.vue';
import { issueRows, rowActions, parseIssueKey } from '../../../row-actions.mjs';
import {
  home, homeRepo, workspaceOf, serviceState, readFollowed,
} from '../../../home/home-data';
import { connect } from '../../../home/setup-gate';
import { workspaceRoute } from '../../../home/run-action';
import { issuesByNumber } from '../../../github';
import { patchPrefs } from '../../../prefs';
import { issueStage } from '../../../issue-stage.mjs';
import { stepsFor } from '../../../workspace-rail';
import { knownStatus, storedStages } from '../../../workspace-status';
import { statusHue } from '../../../issue-table';
import { ago } from '../../../chat-state.mjs';

/** The stored stages, read once a visit for every issue widget on the page. */
let stagesRead = null;

const HUE_TONES = {
  success: 'done', warning: 'attention', info: 'accent', error: 'error', muted: 'muted', accent: 'accent',
};

export default {
  name: 'HomeIssueListWidget',

  components: {
    Stack, Row, Box, UiBadge, UiText, UiLink, UiEmptyState, UiButton, UiInput, UiDisclosure, WorkList, WorkRow, StageSteps,
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
  },

  data() {
    return {
      stages: {}, adding: '', addError: '', following: false, opened: {},
    };
  },

  async mounted() {
    if (this.config.showStages) {
      stagesRead = stagesRead || storedStages().catch(() => ({}));
      this.stages = await stagesRead;
    }
  },

  computed: {
    config() {
      return this.widget.config;
    },

    rows() {
      return issueRows(home.queue.work, home.followed, this.config);
    },

    github() {
      return serviceState('github');
    },

    // Skeleton rows until there is something true to say: the queue heard, and the person's token checked.
    loading() {
      return !home.queue.work && (!home.queue.heard || (!!home.setup && !home.setup.checked));
    },

    columns() {
      return new Set(this.config.columns);
    },

    steps() {
      return stepsFor('fix');
    },

    projectStatusError() {
      return home.queue.work?.projectStatusError || '';
    },

    poolUrl() {
      return `https://github.com/${ homeRepo() }/issues?q=${ encodeURIComponent('is:open is:issue no:assignee') }`;
    },
  },

  methods: {
    workspace(issue) {
      return workspaceOf({ issue: issue.number }, issue.repo);
    },

    actionsFor(issue) {
      return rowActions('issue', issue, { workspace: this.workspace(issue) }, this.config.actions);
    },

    stageOf(issue) {
      const ws = this.workspace(issue);

      return issueStage(issue, {
        workspace: ws, statuses: ws && knownStatus(ws) ? { [ws]: knownStatus(ws) } : {}, stages: this.stages, steps: this.steps.map((step) => step.key),
      });
    },

    stageLabel(issue) {
      const at = this.stageOf(issue);

      return at.index < 0 ? 'Not started' : `${ this.steps[at.index]?.label || at.stage }${ at.round > 1 ? `, round ${ at.round }` : '' }`;
    },

    tone(status) {
      return HUE_TONES[statusHue(status)] || 'default';
    },

    ago(when) {
      return ago(when) || '';
    },

    homeRepo() {
      return homeRepo();
    },

    route(name) {
      return workspaceRoute(name);
    },

    connectGithub() {
      connect('github', 'My Work reads the issues assigned to you from GitHub with your token.');
    },

    async follow() {
      this.addError = '';
      const key = parseIssueKey(this.adding, homeRepo());

      if (!key) {
        this.addError = 'An issue number, or a link to one.';

        return;
      }
      if ((home.prefs?.trackedIssues || []).includes(key)) {
        this.addError = `${ key } is already followed.`;

        return;
      }
      this.following = true;
      try {
        const [repo, number] = key.split('#');
        const found = await issuesByNumber(repo, [Number(number)]);

        // Checked before it is saved: a number nobody can resolve would be followed for ever as a row
        // that never appears.
        if (!found.length) {
          this.addError = `${ key } could not be read. Check the number, and that the token can see that repository.`;

          return;
        }
        await patchPrefs([{ op: 'add', path: 'trackedIssues', value: key }]);
        this.adding = '';
        await readFollowed(true);
      } catch (e) {
        this.addError = e.message || String(e);
      } finally {
        this.following = false;
      }
    },
  },
};
</script>

<template>
  <Stack gap="3">
    <UiText
      v-if="projectStatusError && columns.has('status')"
      size="sm"
      tone="muted"
    >
      {{ projectStatusError }} <UiLink
        href="https://github.com/settings/tokens"
        external
      >Edit the token</UiLink>
    </UiText>
    <WorkList
      :rows="rows"
      :limit="config.rows"
      :loading="loading"
      :label="widget.title"
    >
      <template #default="{ row }">
        <WorkRow
          kind="issue"
          :row="row"
          :actions="actionsFor(row)"
          :title="`#${ row.number } ${ row.title }`"
          :to="workspace(row) ? route(workspace(row)) : null"
          :href="row.url"
          :context="{ workspace: workspace(row) }"
          :state="config.showStages && config.source !== 'unassigned' ? stageLabel(row) : ''"
        >
          <template #meta>
            <UiBadge
              v-if="row.followed"
              tone="muted"
              size="xs"
            >followed</UiBadge>
            <UiText
              v-if="columns.has('repo') && row.repo !== homeRepo()"
              size="xs"
              tone="muted"
            >{{ row.repo }}</UiText>
            <UiBadge
              v-if="columns.has('status') && row.projectStatus"
              :tone="tone(row.projectStatus)"
              size="xs"
              :title="row.projectStatus.project"
            >{{ row.projectStatus.name }}</UiBadge>
            <UiText
              v-if="columns.has('milestone') && row.milestone"
              size="xs"
              tone="muted"
              :title="row.milestoneDue ? `Due ${ row.milestoneDue }` : undefined"
            >{{ row.milestone }}</UiText>
            <UiText
              v-if="columns.has('age') && row.createdAt"
              size="xs"
              tone="muted"
            >opened {{ ago(row.createdAt) }}</UiText>
            <UiText
              v-if="columns.has('assigned') && row.assignedAt"
              size="xs"
              tone="muted"
            >assigned {{ ago(row.assignedAt) }}</UiText>
            <template v-if="columns.has('labels')">
              <UiBadge
                v-for="label in row.labels"
                :key="label"
                tone="muted"
                size="xs"
              >{{ label }}</UiBadge>
            </template>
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
          v-if="(github === 'todo' || github === 'failed') && config.source !== 'followed'"
          icon="icon-file"
          :title="github === 'failed' ? 'GitHub stopped accepting your token' : 'Connect GitHub to fill this in'"
          description="Issues assigned to you show up here, with Start fix, which makes a workspace and starts your agent on the issue."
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
          v-else-if="config.source === 'followed'"
          icon="icon-file"
          title="You are not following any issues."
          description="Follow one by number or link below, and it shows up here with its stages."
        />
        <UiEmptyState
          v-else-if="config.source === 'unassigned'"
          icon="icon-checkmark"
          title="Nobody has left anything unassigned."
          :description="`Open issues in ${ homeRepo() } that nobody has taken show up here.`"
        />
        <UiEmptyState
          v-else
          icon="icon-checkmark"
          title="No issues are assigned to you."
          description="Pick one from the unassigned issues, or follow one by number below."
        >
          <template #actions>
            <UiLink
              :href="poolUrl"
              external
            >Browse unassigned issues</UiLink>
          </template>
        </UiEmptyState>
      </template>
    </WorkList>
    <UiDisclosure v-if="config.source !== 'unassigned'">
      <template #summary>
        <UiText size="sm">
          Follow an issue
        </UiText>
      </template>
      <Box
        as="form"
        @submit.prevent="follow"
      >
        <Row
          gap="2"
          align="center"
          wrap
        >
          <Box
            max-width="320px"
            fill
          >
            <UiInput
              v-model="adding"
              placeholder="19152, or a link to it"
              aria-label="Follow an issue by number or link"
              :disabled="following"
            />
          </Box>
          <UiButton
            variant="secondary"
            size="small"
            type="submit"
            :disabled="following || !adding.trim()"
          >
            {{ following ? 'Reading…' : 'Follow' }}
          </UiButton>
          <UiText
            v-if="addError"
            size="sm"
            tone="error"
          >
            {{ addError }}
          </UiText>
        </Row>
      </Box>
    </UiDisclosure>
  </Stack>
</template>
