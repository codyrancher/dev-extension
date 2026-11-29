<script setup lang="ts">
/**
 * The button, in four weights.
 *
 * `primary` is the one thing a card wants you to do and there is never more than one on screen;
 * `ghost` is everything else a card offers; `quiet` is for a row of controls that should read as
 * furniture; `kind` borrows the current card's hue, which is how a card's own actions stay part
 * of the card rather than part of the app.
 */
import { computed } from 'vue';
import { Row, UiButton, UiText } from '../../ui';
import AppIcon from '../icons/AppIcon.vue';
import type { IconName } from '../icons/icons';

const props = withDefaults(defineProps<{
  variant?: 'primary' | 'ghost' | 'quiet' | 'kind';
  size?: 'sm' | 'md' | 'lg';
  icon?: IconName;
  iconAfter?: IconName;
  busy?: boolean;
}>(), { variant: 'ghost', size: 'md', busy: false });

const buttonVariant = computed(() => {
  if (props.variant === 'primary' || props.variant === 'kind') {
    return 'primary';
  }

  return props.variant === 'quiet' ? 'tertiary' : 'secondary';
});

const buttonSize = computed(() => ({
  sm: 'small',
  md: 'medium',
  lg: 'large',
}[props.size] || 'medium'));
</script>

<template>
  <UiButton
    :variant="buttonVariant"
    :size="buttonSize"
    :disabled="busy"
    :aria-busy="busy ? 'true' : undefined"
  >
    <Row gap="2" align="center" justify="center">
      <AppIcon v-if="busy" name="spinner" :size="size === 'lg' ? 18 : 16" />
      <AppIcon v-else-if="icon" :name="icon" :size="size === 'lg' ? 18 : 16" />
      <UiText truncate><slot /></UiText>
      <AppIcon v-if="iconAfter && !busy" :name="iconAfter" :size="size === 'lg' ? 18 : 16" />
    </Row>
  </UiButton>
</template>
