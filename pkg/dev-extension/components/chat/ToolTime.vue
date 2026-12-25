<script setup lang="ts">
/**
 * When a tool call began, at the end of its row, and on a folded run when the last of them did: how a person watching
 * sees whether the agent is still getting on. To the second for the first minute; the moment itself on hover.
 */
import { computed } from 'vue';
import { useNow } from '../../now';
import { agoCompact } from '../../time-format.mjs';
import { fullTime } from '../../chat-state.mjs';
import { Spacer, UiText } from '../../ui';

const props = defineProps<{
  /** As ISO; nothing is drawn for a call whose start is not known. */
  at?: string;
  /** A folded run's: its last call's. */
  last?: boolean;
}>();

// Each second only in its first minute, so a long history is not drawn again for its old rows.
const slow = useNow(15_000);
const young = computed(() => slow.value - Date.parse(props.at || '') < 75_000);
const fast = useNow(1000, () => young.value);
const said = computed(() => agoCompact(props.at, young.value ? Math.max(fast.value, slow.value) : slow.value, { seconds: true }));
</script>

<template>
  <template v-if="said">
    <Spacer />
    <UiText size="xs" tone="muted" nowrap :title="`${ last ? 'The last one started' : 'Started' } ${ fullTime(at) }`" data-testid="chat-tool-time">{{ said }}</UiText>
  </template>
</template>
