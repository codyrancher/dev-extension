<script setup lang="ts">
/**
 * "Label this line": at the pointer on a screen, a sheet along the bottom on a phone.
 *
 * A DevPopover, so it closes the way the product's other popovers do - Escape, or a press anywhere
 * else - and that press is not spent closing it: it was an invisible veil over the page that ate
 * the click on whatever was wanted next.
 */
import LabelSearchInput from './LabelSearchInput.vue';
import {
  Box, Row, Stack, UiIconButton, UiPopover, UiText
} from '../../ui';

defineProps<{
  open: boolean;
  pos: { x: number; y: number } | null;
  isMobile: boolean;
  selectedIds: string[];
}>();

const emit = defineEmits<{ (e: 'toggle', labelId: string): void; (e: 'close'): void }>();
</script>

<template>
  <UiPopover
    align="start"
    role="dialog"
    aria-label="Label this line"
    data-testid="strata-line-popover"
    :open="open && !!pos"
    :anchor="pos"
    :sheet="isMobile"
    @close="emit('close')"
  >
    <Box
      :pad="isMobile ? 5 : 4"
      :max-width="isMobile ? '' : '270px'"
    >
      <Stack gap="4">
        <Row
          align="center"
          justify="between"
        >
          <UiText
            size="sm"
            weight="semibold"
            tone="muted"
          >
            Label this line
          </UiText>
          <UiIconButton
            icon="icon-close"
            size="sm"
            aria-label="Close"
            @click="emit('close')"
          />
        </Row>
        <LabelSearchInput
          :selected-ids="selectedIds"
          placeholder="Search or create label..."
          :direction="isMobile ? 'inline' : 'down'"
          autofocus
          @toggle="emit('toggle', $event)"
        />
      </Stack>
    </Box>
  </UiPopover>
</template>
