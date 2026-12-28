<script>
// The workspace page while a workspace starts (designs/workspace-start, 2026-12-09): the card that stands in for the
// rail until its pod runs (states A to D and F to H), and the one line above the rail while the last part comes up (E).
// What it says is workspace-start-view.mjs's; this draws it and ticks its clock, once a second while a time shows.
//
// The rows are a polite live region and each row's time is its status line's aria-hidden `trail`, so a screen reader
// hears a row when its state or words change and not every second. Nothing here writes: an action is emitted as
// `pick(id, prompt)` for the page, which owns the workspace's start, stop and restart.
import {
  Box, Card, Stack, UiHeading, UiStatusLine, UiText,
} from '../ui';
import SetupAction from './setup/SetupAction.vue';
import { startView } from '../workspace-start-view.mjs';
import { subscribeNow } from '../now';

export default {
  name: 'WorkspaceStart',

  components: {
    Box, Card, SetupAction, Stack, UiHeading, UiStatusLine, UiText,
  },

  props: {
    /** What the page knows (workspace-start-view.mjs startView's input). */
    input: { type: Object, required: true },
    /** An action the person pressed is running. */
    busy: { type: Boolean, default: false },
  },

  emits: ['pick'],

  data() {
    return { now: Date.now(), stopClock: null };
  },

  computed: {
    view() {
      return startView(this.input, this.now);
    },

    /** Whether anything on screen is a time that has to tick. */
    ticks() {
      const v = this.view;

      return !!v && (v.kind === 'server' ? !!v.row?.trail : (v.rows || []).some((r) => r.trail));
    },
  },

  watch: {
    ticks: {
      handler(on) {
        this.stopClock?.();
        this.stopClock = on ? subscribeNow(1000, (t) => {
          this.now = t;
        }) : null;
      },
      immediate: true,
    },

    // A new reading is drawn at its own moment, not up to a second late.
    input() {
      this.setNow(Date.now());
    },
  },

  beforeUnmount() {
    this.stopClock?.();
  },

  methods: {
    setNow(t) {
      this.now = t;
    },
    /** A step under way is "In progress" to a screen reader, not the status line's own "Checking". */
    spoken(state) {
      return state === 'running' ? 'In progress' : null;
    },

    pick(id) {
      this.$emit('pick', id, this.view?.prompt || '');
    },
  },
};
</script>

<template>
  <!-- E: one line above the rail while the dev server or the dependencies come up; boxed, quoted and with its action once stuck. -->
  <template v-if="view && view.kind === 'server'">
    <Box
      v-if="view.stuck"
      pad="3"
      bordered
      radius="card"
      tone="raised"
      data-testid="dev-workspace-start-server"
      data-state="stuck"
    >
      <Stack gap="3">
        <UiStatusLine
          :state="view.row.state"
          role="status"
        >
          {{ view.row.label }}
          <template #trail>
            {{ view.row.trail }}
          </template>
          <template
            v-if="view.row.quote"
            #quote
          >
            {{ view.row.quote }}
          </template>
        </UiStatusLine>
        <!-- Outlined: a stuck dev server does not block the stage, so its action stays the page's one filled button. -->
        <SetupAction
          v-if="view.action"
          bare
          :face="view.action.face"
          :menu="view.action.menu"
          :about="view.action.about"
          variant="secondary"
          :busy="busy"
          testid="dev-workspace-start-action"
          @pick="pick"
        />
      </Stack>
    </Box>
    <UiStatusLine
      v-else
      :state="view.row.state"
      :spoken="spoken(view.row.state)"
      role="status"
      data-testid="dev-workspace-start-server"
      data-state="coming"
    >
      {{ view.row.label }}
      <template #trail>
        {{ view.row.trail }}
      </template>
    </UiStatusLine>
  </template>

  <!-- A to D and F to H: in place of the rail, a card in a readable column (full width on a phone). -->
  <Box
    v-else-if="view"
    inset
  >
    <Box
      center
      max-width="640px"
    >
      <Card
        pad="5"
        gap="4"
        tone="raised"
        data-testid="dev-workspace-start"
        :data-kind="view.kind"
      >
        <UiHeading :level="2">
          {{ view.heading }}
        </UiHeading>
        <UiText
          as="p"
          tone="muted"
        >
          {{ view.line }}
        </UiText>
        <UiStatusLine
          v-if="view.notice"
          state="info"
          strong
          data-testid="dev-workspace-start-restarted"
        >
          {{ view.notice }}
        </UiStatusLine>
        <Stack
          v-if="view.rows.length"
          gap="2"
          role="status"
        >
          <UiStatusLine
            v-for="row in view.rows"
            :key="row.step"
            :state="row.state"
            :spoken="spoken(row.state)"
            :data-step="row.step"
          >
            {{ row.label }}
            <template
              v-if="row.trail"
              #trail
            >
              {{ row.trail }}
            </template>
            <template
              v-if="row.quote"
              #quote
            >
              {{ row.quote }}
            </template>
            <template
              v-if="row.fix"
              #fix
            >
              {{ row.fix }}
            </template>
          </UiStatusLine>
        </Stack>
        <!-- Outlined when all there is to press is Pause it: what waits for room starts by itself. -->
        <SetupAction
          v-if="view.action"
          :face="view.action.face"
          :menu="view.action.menu"
          :about="view.action.about"
          :variant="view.action.face.id === 'pause' ? 'secondary' : 'primary'"
          :busy="busy"
          testid="dev-workspace-start-action"
          @pick="pick"
        />
      </Card>
    </Box>
  </Box>
</template>
