<script setup lang="ts">
/**
 * What is running beside the conversation, said once, on one line above the composer (design
 * consult, section 6): "⟳ Working Show ▾", or "✓ Done Show ▾" once nothing is going. One word, in a
 * slot as wide as "Working", so the line is the same length whatever runs and Show never moves (the
 * person, 2026-11-28); the counts are in Show's name and at the top of what it opens. It was three
 * things saying the same - a chip over the transcript, a line in it, and a bordered box that read as a
 * text field - at three sizes in three places (2026-11-27).
 *
 * Opened, a list of at most 200 pixels that scrolls inside itself, a row each on fixed columns -
 * icon, state, title, View - so every View lines up; at its foot, the whole panel (SubagentPanel:
 * sections, a filter, what ended before this turn), which the host opens. The drawer's ChatPane and
 * ChatTurns draw the same one.
 */
import {
  computed, nextTick, onBeforeUnmount, onMounted, ref, watch,
} from 'vue';
import {
  Box, Row, Stack, UiButton, UiDot, UiIcon, UiText,
} from '../../ui';
import {
  STATE_LOOK, STATE_WORD, isLive, rowDetail, stripList,
} from '../../subagents.mjs';
import {
  showLabel, stripCounts, workingLabel,
} from '../../subagent-show.mjs';

const props = defineProps<{
  rows: any[];
  /** Whether the main agent is currently working. */
  working?: boolean;
  /** A host that can show a subagent's own transcript: each row gets a View. */
  viewable?: boolean;
  /** A host with the panel: the list's foot opens it. */
  listed?: boolean;
  /** When the person's current turn began: what ended before it is the panel's, not the list's. */
  turnAt?: string;
  /** The opened list's height at most: 200 pixels, or what the host has room for when that is less. */
  maxList?: string;
  /**
   * The host draws the line, in its own status row (ChatPane's, with the resting line and the cost),
   * and says whether the list is open (`open`) and its element id (`listId`, for its Show's aria-controls).
   */
  lineless?: boolean;
  open?: boolean;
  listId?: string;
}>();

const emit = defineEmits<{
  (e: 'view', id: string): void;
  /** The whole panel, hung from the control that asked. */
  (e: 'all', from: Element | null): void;
  /** Stop the running turn. */
  (e: 'stop'): void;
  /** Opened or closed: a host sizes the list before it is drawn. */
  (e: 'toggle', open: boolean): void;
  /** Closed from inside, with Escape, when the host holds whether it is open. */
  (e: 'update:open', open: boolean): void;
}>();

const own = ref(false);
const open = computed(() => (props.lineless ? !!props.open : own.value));
const now = ref(Date.now());
const toggle = ref<any>(null);
const ownId = `subagent-strip-list-${ Math.random().toString(36).slice(2, 9) }`;
const listId = computed(() => props.listId || ownId);
let tick: ReturnType<typeof setInterval> | null = null;

/** Whether the agent or any subagent/background task is currently working. */
const anyWorking = computed(() => !!(props.working || props.rows.some((r) => r && isLive(r))));
/** Whether there are working subagents/tasks for the person to inspect. */
const hasWorkingSubagents = computed(() => props.rows.some((r) => r && isLive(r)));
/** The unified working label: "Working for <duration>" across the agent and its subagents. */
const workingWords = computed(() => workingLabel({ since: props.turnAt || '', rows: props.rows, now: now.value }));
/** What the link opens, said in its name with the counts: "Show the 6 tasks, 2 working, 3 done". */
const showName = computed(() => showLabel(props.rows, open.value));
/** The counts, at the top of the opened list. */
const counts = computed(() => stripCounts(props.rows));
const list = computed(() => (open.value ? stripList(props.rows, props.turnAt || '') : []));
const look = (row: any) => STATE_LOOK[row.state as keyof typeof STATE_LOOK] || STATE_LOOK.working;
const title = (row: any) => [row.name, rowDetail(row, now.value)].filter(Boolean).join(' · ');

watch(hasWorkingSubagents, (now) => {
  if (!now && own.value) {
    own.value = false;
  }
});

onMounted(() => {
  tick = setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => tick && clearInterval(tick));

function setOpen(now: boolean) {
  emit('toggle', now);
  own.value = now;
}

/** Escape in the list closes it, and the focus goes back to Show (the host's, when it draws the line). */
function close() {
  if (props.lineless) {
    emit('update:open', false);

    return;
  }
  setOpen(false);
  nextTick(() => (toggle.value?.$el || toggle.value)?.focus?.({ preventScroll: true }));
}
</script>

<template>
  <Stack v-if="rows.length || (!lineless && anyWorking)" gap="1" data-testid="subagent-strip">
    <Box
      v-if="open && rows.length"
      :id="listId"
      tone="subtle"
      radius="xs"
      pad="2"
      scroll="y"
      :max-height="maxList || '200px'"
      max-width="var(--dev-prose-max)"
      data-testid="subagent-strip-list"
      @keydown.escape.stop="close"
    >
      <Stack gap="1">
        <UiText size="xs" tone="muted" data-testid="subagent-strip-counts">{{ counts }}</UiText>
        <Box v-for="r in list" :key="`strip-${ r.id }`" min-height="28px" data-testid="subagent-strip-row" :data-state="r.state">
          <Row gap="2" align="center">
            <UiIcon :name="look(r).icon" size="xs" :tone="look(r).tone" :spin="look(r).spin" />
            <Box min-width="72px" max-width="72px">
              <UiText size="xs" weight="semibold" :tone="look(r).tone" nowrap>{{ STATE_WORD[r.state] }}</UiText>
            </Box>
            <Box fill min-width="0">
              <UiText size="sm" tone="muted" truncate :title="title(r)">{{ title(r) }}</UiText>
            </Box>
            <Box min-width="48px" max-width="48px">
              <Row justify="end">
                <UiButton v-if="viewable && r.kind === 'agent'" variant="link" size="xs" :data-subagent-open="r.id" @click="emit('view', r.id)">View</UiButton>
              </Row>
            </Box>
          </Row>
        </Box>
      </Stack>
    </Box>
    <!-- Under the list rather than at its end, where a short list had scrolled it out of sight. -->
    <Row v-if="open && listed && rows.length">
      <UiButton variant="link" size="xs" data-testid="subagent-strip-all" @click="emit('all', ($event as Event).currentTarget as Element | null)">All background work ({{ rows.length }})</UiButton>
    </Row>
    <!--
      One unified working indicator for the conversation and its subagents: "Working for <duration>",
      a link to inspect the subagents when any are working, and Stop while the conversation is mid-turn.
    -->
    <Box v-if="!lineless && anyWorking" min-height="24px" data-testid="subagent-strip-summary-row">
      <Row gap="3" align="center">
        <Row gap="2" align="center" role="status" data-testid="subagent-strip-summary">
          <UiDot tone="working" pulse />
          <UiButton
            v-if="hasWorkingSubagents"
            ref="toggle"
            variant="link"
            size="xs"
            :aria-label="showName"
            :aria-expanded="String(open)"
            :aria-controls="listId"
            data-testid="subagent-strip-open"
            @click="setOpen(!open)"
          >
            {{ workingWords }}
          </UiButton>
          <UiText v-else size="sm" tone="muted">{{ workingWords }}</UiText>
        </Row>
        <UiButton
          v-if="working"
          variant="link"
          size="xs"
          data-testid="chat-stop"
          @click="emit('stop')"
        >
          Stop
        </UiButton>
      </Row>
    </Box>
  </Stack>
</template>
