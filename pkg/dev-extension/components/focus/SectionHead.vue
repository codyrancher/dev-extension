<script setup lang="ts">
/**
 * The line that names a part of a card.
 *
 * Six components had grown their own copy of this - the pool, the reviewers, the commits, the
 * comments, the change set and the pass - and all six copies were the same five declarations:
 * an icon at 14px, six pixels of gap, the card's hue, small, 620. Six copies of a thing that is
 * meant to look identical is six chances for it to stop looking identical, and that drift is
 * exactly what reads as "off" on a card without anybody being able to say why.
 *
 * So: the title on the left, a count beside it in the quiet colour, and whatever the component
 * wants on the right through the default slot - a hint, a warning, a number that matters.
 */
import AppIcon from '../icons/AppIcon.vue';
import type { IconName } from '../icons/icons';
import { Row, Spacer, UiText } from '../../ui';

withDefaults(defineProps<{
  label: string;
  icon?: IconName;
  /** A plain count in the muted colour, beside the title: "8 comments", "42 open". */
  count?: string;
}>(), { icon: 'tasks', count: '' });
</script>

<template>
  <Row gap="3" align="center">
    <Row gap="2" align="center">
      <AppIcon :name="icon" :size="14" />
      <UiText size="sm" weight="semibold" tone="accent">{{ label }}</UiText>
    </Row>
    <UiText v-if="count" size="sm" tone="muted">{{ count }}</UiText>
    <Spacer />
    <slot />
  </Row>
</template>
