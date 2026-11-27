<script setup lang="ts">
/**
 * The subagent an Agent (or agy's invoke_subagent) call started, said where it was started: its
 * name, type, state and how long it has run, kept live while it runs. Once it has finished, the
 * first line of what it reported, the whole report folded under "Result", and a way into its
 * transcript; once it has failed, why. The note that says it finished, further down, is one line
 * that points back here (chat-transcript.mjs), so the report is not said twice.
 */
import {
  computed, onBeforeUnmount, ref, watch,
} from 'vue';
import {
  Row, Stack, UiButton, UiCode, UiDisclosure, UiIcon, UiText,
} from '../../ui';
import {
  STATE_LOOK, STATE_WORD, costText, isLive, rowElapsed, tokensTitle, typeChip,
} from '../../subagents.mjs';

const props = defineProps<{
  row: any;
  /** A host that can show a subagent's own transcript. */
  viewable?: boolean;
}>();

const emit = defineEmits<{ (e: 'view', id: string): void }>();

// Its own clock, ticking only while the row is live: the history around it is not drawn again each second.
const now = ref(Date.now());
let tick: ReturnType<typeof setInterval> | null = null;

watch(() => isLive(props.row), (live) => {
  if (tick) {
    clearInterval(tick);
    tick = null;
  }
  now.value = Date.now();
  if (live) {
    tick = setInterval(() => {
      now.value = Date.now();
    }, 1000);
  }
}, { immediate: true });
onBeforeUnmount(() => tick && clearInterval(tick));

const look = computed(() => STATE_LOOK[props.row.state as keyof typeof STATE_LOOK] || STATE_LOOK.working);
const head = computed(() => [props.row.name, typeChip(props.row), rowElapsed(props.row, now.value), costText(props.row)].filter(Boolean).join(' · '));
const resultOpen = ref(false);
</script>

<template>
  <Stack gap="1" data-testid="subagent-launch" :data-state="row.state" :data-launch="row.launchId">
    <Row gap="2" align="center">
      <UiIcon :name="look.icon" size="sm" :tone="look.tone" :spin="look.spin" />
      <UiText size="xs" :tone="look.tone" weight="semibold" nowrap>{{ STATE_WORD[row.state] }}</UiText>
      <UiText size="xs" tone="muted" truncate :title="tokensTitle(row)">{{ head }}</UiText>
      <UiButton v-if="viewable && row.kind === 'agent'" variant="link" size="small" :data-subagent-open="row.id" @click="emit('view', row.id)">View transcript</UiButton>
    </Row>
    <UiText v-if="row.state === 'failed' && row.error" size="xs" tone="error">{{ row.error }}</UiText>
    <UiText v-else-if="row.state === 'working' && row.activity" size="xs" tone="muted" truncate>{{ row.activity.label }}</UiText>
    <UiDisclosure v-if="row.result && row.result.summary" :open="resultOpen" @toggle="resultOpen = !resultOpen">
      <template #summary>
        <UiText size="xs" tone="muted" truncate>Result: {{ row.result.summary }}</UiText>
      </template>
      <UiCode block wrap max-height="320px">{{ row.result.full || row.result.summary }}</UiCode>
    </UiDisclosure>
  </Stack>
</template>
