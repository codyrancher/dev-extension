<script setup lang="ts">
/**
 * Every icon in the app, as one component.
 *
 * Inline paths rather than a font or a sprite: there are a dozen, they inherit `currentColor`,
 * and a mockup should not load a webfont to draw a cog. `size` is a number, so a caller never
 * has to think in em.
 */
import { computed } from 'vue';
import { UiIcon } from '../../ui';
import type { IconName } from './icons';

const props = withDefaults(defineProps<{ name: IconName; size?: number }>(), { size: 18 });

const ICON_MAP: Record<IconName, string> = {
  pin:             'icon-pin',
  snooze:          'icon-history',
  scales:          'icon-gear',
  settings:        'icon-gear',
  tasks:           'icon-list-flat',
  send:            'icon-chevron-right',
  'chevron-up':    'icon-chevron-up',
  'chevron-down':  'icon-chevron-down',
  check:           'icon-checkmark',
  cross:           'icon-close',
  spinner:         'icon-spinner',
  play:            'icon-play',
  sparkle:         'icon-star',
  clock:           'icon-history',
  'arrow-right':   'icon-arrow-right',
  pencil:          'icon-edit',
  expand:          'icon-external-link',
  'chevron-left':  'icon-chevron-left',
  'chevron-right': 'icon-chevron-right',
  plus:            'icon-plus',
  minus:           'icon-minus',
  copy:            'icon-copy',
  trash:           'icon-trash',
  server:          'icon-host',
  grid:            'icon-apps',
  image:           'icon-picture',
  document:        'icon-file',
  comment:         'icon-comment',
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
