<script setup lang="ts">
/**
 * Which two points a branch's diff is taken between: the panel a range chip opens.
 *
 * Two lists of radio buttons in the page rather than two selects or a popover menu. Two
 * full-width selects for this pushed the diff off the screen, and a popover is teleported out of
 * the dialog this sits in, where the dialog's Tab trap cannot reach it - a picker that only a
 * mouse can use is half a picker. Radio buttons are one tab stop a list, with the arrows to choose.
 */
import {
  Box, Grid, Row, Spacer, Stack, UiRadioGroup, UiText,
} from '../../ui';
import PrButton from '../pr/PrButton.vue';

interface RangeOption { id: string; label: string; note?: string }

defineProps<{
  from: string;
  to: string;
  options: { from: RangeOption[]; to: RangeOption[] };
}>();

const emit = defineEmits<{
  (e: 'update:from', id: string): void;
  (e: 'update:to', id: string): void;
  (e: 'done'): void;
}>();

const radios = (options: RangeOption[]) => options.map((option) => ({ value: option.id, label: option.note ? `${ option.label } · ${ option.note }` : option.label }));
</script>

<template>
  <Box
    id="review-range"
    pad="3"
    bordered
    radius="card"
    tone="raised"
    :shrink="false"
  >
    <Stack gap="3">
      <Grid
        cols="2"
        min-col-width="240px"
        gap="4"
      >
        <Stack gap="2">
          <UiText
            size="sm"
            weight="semibold"
          >
            From
          </UiText>
          <Box
            max-height="200px"
            scroll="y"
          >
            <UiRadioGroup
              :model-value="from"
              :options="radios(options.from)"
              aria-label="Diff from"
              @update:model-value="emit('update:from', $event)"
            />
          </Box>
        </Stack>
        <Stack gap="2">
          <UiText
            size="sm"
            weight="semibold"
          >
            To
          </UiText>
          <Box
            max-height="200px"
            scroll="y"
          >
            <UiRadioGroup
              :model-value="to"
              :options="radios(options.to)"
              aria-label="Compare with"
              @update:model-value="emit('update:to', $event)"
            />
          </Box>
        </Stack>
      </Grid>
      <Row
        gap="2"
        align="center"
        wrap
      >
        <UiText
          size="xs"
          tone="muted"
        >
          From "Last commit" to "Working tree" is only what is not committed yet.
        </UiText>
        <Spacer />
        <PrButton
          size="sm"
          @click="emit('done')"
        >
          Done
        </PrButton>
      </Row>
    </Stack>
  </Box>
</template>
