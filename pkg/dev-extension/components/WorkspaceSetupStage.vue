<script>
// A workspace being set up (onboarding P4, design 4.3): one heading, the line under it with the measured estimate and
// "You can close this", the four steps with the current one marked and each passed one's time, and Retry only when a
// step failed, waits, or has run past twice its usual time. The words are setup-stage.mjs's.
import {
  Row, Stack, UiHeading, UiList, UiListRow, UiSplitButton, UiStatusLine, UiText,
} from '../ui';
import { NarrowMixin } from '../design/narrow';
import { workspaceSetups } from '../workspace-service';
import { setupStageView } from '../setup-stage.mjs';
import { subscribeNow } from '../now';

export default {
  name: 'WorkspaceSetupStage',

  components: {
    Row, Stack, UiHeading, UiList, UiListRow, UiSplitButton, UiStatusLine, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** dev-api's setup record for the workspace. */
    setup: { type: Object, default: null },
    repo: { type: String, default: '' },
    /** The work: `fix` or `review`, for what Next up shows it for. */
    kind: { type: String, default: 'fix' },
    /** The person's default CLI, for the agent a waiting first message names when it does not say its own (UP-3n). */
    cli: { type: String, default: '' },
    retrying: { type: Boolean, default: false },
    readOnly: { type: Boolean, default: false },
  },

  emits: ['retry'],

  data() {
    return { now: Date.now() };
  },

  computed: {
    view() {
      return setupStageView(this.setup, {
        repo: this.repo, kind: this.kind, history: Object.values(workspaceSetups.byName || {}), now: this.now, cli: this.cli,
      });
    },
  },

  // The elapsed times move each second while it is being set up; nothing is read for it.
  mounted() {
    this.stopClock = subscribeNow(1000, (t) => {
      this.now = t;
    });
  },

  beforeUnmount() {
    this.stopClock?.();
  },
};
</script>

<template>
  <Stack
    v-if="view"
    gap="3"
    data-testid="dev-setup-stage"
  >
    <UiHeading
      :level="2"
      focus-target
    >
      {{ view.heading }}
    </UiHeading>
    <UiText
      as="p"
      data-testid="dev-setup-stage-line"
    >
      {{ view.line }}
    </UiText>
    <UiList label="Setup steps">
      <UiListRow
        v-for="row in view.rows"
        :key="row.id"
        :state="row.state"
        :data-testid="`dev-setup-step-${ row.id }`"
      >
        <template #title>
          <UiText
            :weight="row.state === 'running' || row.state === 'warn' || row.state === 'error' ? 'semibold' : 'normal'"
            :tone="row.state === 'ok' ? 'secondary' : 'default'"
          >
            {{ row.label }}
          </UiText>
        </template>
        <template
          v-if="row.time"
          #actions
        >
          <UiText
            size="sm"
            :tone="row.state === 'warn' ? 'attention' : 'muted'"
            tabular
          >
            {{ row.time }}
          </UiText>
        </template>
      </UiListRow>
    </UiList>
    <UiStatusLine
      v-if="view.problem"
      :state="setup && setup.state === 'failed' ? 'error' : 'warn'"
      strong
      data-testid="dev-setup-stage-problem"
    >
      {{ view.problem.sentence }}
      <template
        v-if="view.problem.quote"
        #quote
      >
        {{ view.problem.quote }}
      </template>
    </UiStatusLine>
    <Row
      v-if="view.retry && !readOnly"
      justify="end"
    >
      <UiSplitButton
        variant="primary"
        :options="[{ id: 'retry', label: 'Try again' }]"
        value="retry"
        label="Try again"
        :busy="retrying"
        :block="narrow"
        testid="dev-setup-stage-retry"
        @pick="$emit('retry')"
      >
        Try again
      </UiSplitButton>
    </Row>
  </Stack>
</template>
