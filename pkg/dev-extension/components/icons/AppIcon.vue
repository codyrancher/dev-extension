<script setup lang="ts">
/**
 * A small set of named icons, drawn with Rancher's icon font: the chat composer's send, the code
 * view's chevron, the media viewer's controls. `size` is a number, so a caller never has to think
 * in em.
 */
import { computed } from 'vue';
import { UiIcon } from '../../ui';
import type { IconName } from './icons';

const props = withDefaults(defineProps<{ name: IconName; size?: number }>(), { size: 18 });

const ICON_MAP: Record<IconName, string> = {
  send:            'icon-chevron-right',
  'chevron-down':  'icon-chevron-down',
  'chevron-left':  'icon-chevron-left',
  'chevron-right': 'icon-chevron-right',
  spinner:         'icon-spinner',
  play:            'icon-play',
  sparkle:         'icon-star',
  expand:          'icon-external-link',
  plus:            'icon-plus',
  minus:           'icon-minus',
  grid:            'icon-apps',
  image:           'icon-picture',
  document:        'icon-file',
};

const iconName = computed(() => ICON_MAP[props.name] || 'icon-dot');

const iconSize = computed(() => {
  if (props.size <= 11) {
    return 'xs';
  }
  if (props.size <= 14) {
    return 'sm';
  }
  if (props.size <= 17) {
    return 'md';
  }

  return 'lg';
});
</script>

<template>
  <UiIcon
    :name="iconName"
    :size="iconSize"
    :spin="props.name === 'spinner'"
  />
</template>
