<script setup lang="ts">
/** One number with its name: files changed, lines added, hours waited. */
import { Box, Row, UiText } from '../../ui';

defineProps<{ label: string; value: string; tone?: 'default' | 'good' | 'warn' | 'bad' }>();

const toneMap: Record<'default' | 'good' | 'warn' | 'bad', string> = {
  default: 'default',
  good:    'done',
  warn:    'attention',
  bad:     'error',
};
</script>

<template>
  <Box pad="1" tone="sunk" bordered radius="xs">
    <Row gap="2" align="baseline">
      <UiText size="md" weight="semibold" :tone="toneMap[tone || 'default']">{{ value }}</UiText>
      <UiText size="xs" tone="muted">{{ label }}</UiText>
    </Row>
  </Box>
</template>
