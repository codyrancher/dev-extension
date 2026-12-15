<script setup lang="ts">
/**
 * An item's Discuss: a finding's, a thread's, a drafted or pending reply's. One button that starts the item's discussion,
 * opens the one it has, and hides it when it is open, with what that discussion is doing on its face (the person,
 * 2026-12-05; discussion-button.mjs): "Discuss", "Discussion", "Working", "Needs you", "Failed", or "New reply", which
 * breathes until the discussion is opened. It replaced the row an open discussion drew under its item to reopen it.
 *
 * The caller says which conversation the item's discussion is (`session`, '' for none yet) and whether it is on screen
 * (`open`), and does what a press asks (discussion-button.mjs `discussPress`). The states are the page's one watch
 * (discussion-states.ts), not a read per button.
 */
import { computed } from 'vue';
import { UiButton } from '../ui';
import { discussButton } from '../discussion-button.mjs';
import { useDiscussionStates } from '../discussion-states';

const props = withDefaults(defineProps<{
  /** The item's discussion's conversation, or '' when it has none yet. */
  session?: string;
  /** Its discussion is on screen: a press hides it. */
  open?: boolean;
  size?: string;
}>(), { session: '', open: false, size: 'small' });

defineEmits<{ (e: 'click', ev: MouseEvent): void }>();

const states = useDiscussionStates();

const face = computed(() => discussButton({
  session: props.session, open: props.open, row: props.session ? states.rows[props.session] || null : null, discussions: states.discussions, since: states.since,
}));
</script>

<template>
  <UiButton
    :size="size"
    variant="secondary"
    :left-icon="face.icon"
    :status="face.status"
    :pulse="face.pulse"
    :title="face.title"
    :aria-label="face.say"
    :aria-expanded="face.expanded ? 'true' : 'false'"
    :data-discuss-state="face.state"
    @click="$emit('click', $event)"
  >
    {{ face.label }}
  </UiButton>
</template>
