<script setup lang="ts">
/** A round control with one icon in it: the chat bar's two ends, a card's dismiss. */
import AppIcon from './AppIcon.vue';
import type { IconName } from './icons';
import { UiChip } from '../../ui';

withDefaults(defineProps<{ name: IconName; label: string; size?: number; active?: boolean }>(), {
  size: 42,
  active: false,
});
</script>

<template>
  <UiChip
    :selected="active"
    :size="size <= 32 ? 'xs' : size <= 38 ? 'sm' : 'md'"
    :title="label"
    :aria-label="label"
    :aria-pressed="active"
  >
    <AppIcon :name="name" :size="Math.round(size * 0.44)" />
  </UiChip>
</template>
