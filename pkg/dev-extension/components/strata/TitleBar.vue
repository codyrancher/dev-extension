<script setup lang="ts">
/**
 * The top of a note or a label: what it is called, then pin and delete.
 *
 * A title bar rather than a page header: the name in it is an input, and the page around it is
 * the note. design/PageHeader.vue is the page's.
 */
import { Row, UiIconButton } from '../../ui';

defineProps<{ pinned: boolean; deleteTitle?: string }>();
const emit = defineEmits<{ (e: 'toggle-pin'): void; (e: 'delete'): void }>();
</script>

<template>
  <Row
    gap="4"
    align="center"
  >
    <slot name="leading" />
    <Row
      fill
      align="center"
    >
      <slot />
    </Row>
    <Row
      gap="2"
      align="center"
    >
      <UiIconButton
        icon="icon-pin"
        size="md"
        :tone="pinned ? 'accent' : 'muted'"
        :aria-label="pinned ? 'Unpin' : 'Pin'"
        :aria-pressed="pinned"
        data-testid="strata-pin"
        @click="emit('toggle-pin')"
      />
      <UiIconButton
        icon="icon-trash"
        size="md"
        tone="error"
        :aria-label="deleteTitle || 'Delete'"
        data-testid="strata-delete"
        @click="emit('delete')"
      />
    </Row>
  </Row>
</template>
