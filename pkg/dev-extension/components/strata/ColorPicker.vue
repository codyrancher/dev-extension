<script setup lang="ts">
import { LABEL_COLORS } from '../../strata/colors';
import { Row, UiChip } from '../../ui';

defineProps<{ modelValue: string }>();
const emit = defineEmits<{ (e: 'update:modelValue', color: string): void }>();
</script>

<template>
  <Row
    gap="3"
    wrap
    role="radiogroup"
    aria-label="Colour"
  >
    <UiChip
      v-for="c in LABEL_COLORS"
      :key="c"
      swatch
      :color="c"
      role="radio"
      :selected="modelValue === c"
      :aria-checked="modelValue === c"
      :aria-label="c"
      :data-testid="`strata-swatch-${ c.slice(1) }`"
      @click="emit('update:modelValue', c)"
    />
  </Row>
</template>
