<script setup lang="ts">
/**
 * One subagent, background shell or Monitor, in two lines: its state in a word and an icon, its
 * name, its type, how long it has run and what it cost; then what it is doing now, what it
 * produced, or why it failed (subagents.mjs, rowDetail). A subagent's row opens its transcript;
 * a shell's or a Monitor's has no transcript to open, and is not a button.
 */
import { computed } from 'vue';
import {
  UiBadge, UiIcon, UiNavItem, UiText,
} from '../../ui';
import {
  STATE_LOOK, STATE_WORD, costText, rowDetail, rowElapsed, tokensTitle, typeChip,
} from '../../subagents.mjs';

const props = defineProps<{
  row: any;
  /** Now, in ms: the host's clock, so every row's elapsed time moves together. */
  now: number;
  /** The row whose transcript is on show. */
  current?: boolean;
  /** Whether the host can show a subagent's transcript: then a subagent's row is a button. */
  viewable?: boolean;
}>();

const emit = defineEmits<{ (e: 'view', id: string): void }>();

const look = computed(() => STATE_LOOK[props.row.state as keyof typeof STATE_LOOK] || STATE_LOOK.working);
const detail = computed(() => rowDetail(props.row, props.now));
const cost = computed(() => costText(props.row));
const opens = computed(() => props.viewable !== false && props.row.kind === 'agent');
</script>

<template>
  <UiNavItem
    :as="opens ? 'button' : 'div'"
    tall
    :current="current"
    data-testid="subagent-row"
    :data-state="row.state"
    :data-kind="row.kind"
    :data-depth="row.depth"
    @click="opens && emit('view', row.id)"
  >
    <template #glyph>
      <UiText v-if="row.depth > 1" size="xs" tone="muted" aria-hidden="true">↳</UiText>
      <UiIcon :name="look.icon" size="sm" :tone="look.tone" :spin="look.spin" />
    </template>
    <template #name>
      <UiBadge size="xs" :tone="look.tone">{{ STATE_WORD[row.state] }}</UiBadge>
      <UiText size="sm" weight="semibold" truncate>{{ row.name }}</UiText>
      <UiBadge v-if="typeChip(row)" size="xs" tone="muted">{{ typeChip(row) }}</UiBadge>
      <UiText v-if="row.children" size="xs" tone="muted" nowrap>+{{ row.children }} subagent{{ row.children === 1 ? '' : 's' }}</UiText>
    </template>
    <template v-if="detail" #detail>
      <UiText size="xs" :tone="row.state === 'failed' ? 'error' : 'muted'" truncate>{{ detail }}</UiText>
    </template>
    <template #trail>
      <UiText size="xs" tone="muted" nowrap>{{ rowElapsed(row, now) }}</UiText>
      <UiText v-if="cost" size="xs" tone="muted" nowrap :title="tokensTitle(row)">{{ cost }}</UiText>
    </template>
  </UiNavItem>
</template>
