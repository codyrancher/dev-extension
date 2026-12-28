<script setup lang="ts">
import { COLOR_NAMES, LABEL_COLORS } from '../../strata/colors';
import { Row, UiChip } from '../../ui';

defineProps<{ modelValue: string }>();
const emit = defineEmits<{ (e: 'update:modelValue', color: string): void }>();
</script>

<template>
  <Row
    gap="3"
    wrap
    role="group"
    aria-label="Color"
  >
    <UiChip
      v-for="c in LABEL_COLORS"
      :key="c"
      swatch
      :color="c"
      :selected="modelValue === c"
      :aria-pressed="modelValue === c"
      :aria-label="COLOR_NAMES[c]"
      :data-testid="`strata-swatch-${ c.slice(1) }`"
      @click="emit('update:modelValue', c)"
    />
  </Row>
</template>
