<script setup lang="ts">
/**
 * Lines of code, drawn once for everybody who draws them.
 *
 * A diff hunk, a whole file, a run of lines a comment points at - the same grid every time: the
 * two gutters, the sign, and the code. What differs between the places it is used is which of
 * them are numbered, whether you can pick a run out of it, and whether there is more of the file
 * to go and look at.
 *
 * **Wrapping, not scrolling.** A long line used to run off the side behind its own scrollbar, so
 * reading the end of it meant dragging a bar that belonged to one row out of forty. It wraps, and
 * the gutters sit at the top of the row they number, which is what `align-items: start` is doing.
 * `wrap="false"` is there for a caller that really wants a single line, and nothing uses it yet.
 *
 * **Picking.** Click a line, shift-click another, and everything between is the run - the way it
 * works in an editor. The indices are into the rows given, so a caller that slices its rows gets
 * indices into the slice.
 *
 * **The way out.** `expandable` draws one row at the foot of the hunk, and the caller decides what
 * it opens; in practice that is FileModal, with this same component inside it showing the whole
 * file with these lines marked. A hunk is six lines of context either side, and the question it
 * raises most often is what the rest of the function looks like.
 *
 * That control used to be a chip floated into a header, and the header drew whenever *either* a
 * label or the chip was there. `ChangeSet` passes no label, so on all seven diff cards in the deck
 * `.cv__head` measured `{h: 39, label: "", kids: 1}`: a full-width band of `--surface-raised` with
 * nothing in it but one right-floated chip, sitting on top of every piece of code in the view. On
 * the open-pr card the whole code pane was 99px, so 39% of it was an empty strip, and in all four
 * diff screenshots it read as a rendering failure. A header draws when there is a heading; the way
 * out of a hunk goes at the end of the hunk, which is where a diff puts it everywhere else.
 */
import { computed, ref } from 'vue';
import AppIcon from '../focus/AppIcon.vue';
import {
  Box, Divider, Row, Stack, UiButton, UiCode, UiText,
} from '../../ui';
import { UiCodeLines } from '../../ui/code';
import type { CodeRow } from './rows';

/*
 * The lines themselves are UiCodeLines (ui/code). The 0.3.861 migration took this component's
 * styles out and drew each line as a row of UiText, which collapses whitespace: every diff in the
 * extension lost its indentation, its add/remove wash and its syntax colours. The grid, the
 * gutters and the colours are back in one primitive that keeps all three.
 */
const props = withDefaults(defineProps<{
  rows: CodeRow[];
  /** Pickable, for asking about a run of lines. */
  selectable?: boolean;
  /** First and last index of the run to mark, inclusive. */
  picked?: [number, number] | null;
  /** The same, by line number on the new side, for a caller that thinks in lines. */
  markLines?: [number, number] | null;
  wrap?: boolean;
  /** Draw the control that opens the whole file. */
  expandable?: boolean;
  expandLabel?: string;
  /** A heading inside the frame: the path, usually. */
  label?: string;
  /** No frame of its own, for a caller that draws one round it (a file's card in a diff). */
  bare?: boolean;
  /** The lines' accessible name, for a caller whose heading is outside the frame. Defaults to `label`. */
  name?: string;
}>(), {
  wrap: true, selectable: false, picked: null, markLines: null, expandable: false, expandLabel: 'See the whole file', label: '', bare: false, name: '',
});

const emit = defineEmits<{
  /** `how.pointer`: picked with a press rather than a key. */
  (e: 'pick', range: [number, number], how: { extend: boolean; pointer: boolean }): void;
  (e: 'expand'): void;
  /** An `expand` row was pressed: the lines it stands for are the caller's to open, a chunk or `all` of them. */
  (e: 'expand-row', index: number, row: CodeRow, how: 'more' | 'all'): void;
}>();

const marked = computed<[number, number] | null>(() => {
  if (props.picked) {
    return props.picked;
  }
  if (!props.markLines) {
    return null;
  }
  const [from, to] = props.markLines;
  const first = props.rows.findIndex((row) => row.new === from || row.old === from);
  const last = props.rows.findIndex((row) => row.new === to || row.old === to);

  return first < 0 ? null : [first, last < 0 ? first : last];
});

const lines = ref<InstanceType<typeof UiCodeLines> | null>(null);

defineExpose({
  /** Which row a line number is on, for a caller that wants to scroll to it. See FileModal. */
  rowFor: (line: number) => props.rows.findIndex((row) => row.new === line || row.old === line),
  /** Put the keyboard on a row, after jumping to it. */
  focusLine: (index: number) => (lines.value as unknown as { focusLine?: (i: number) => void } | null)?.focusLine?.(index),
});
</script>

<template>
  <Box :bordered="!bare" :radius="bare ? 'none' : 'ctl'" :tone="bare ? 'transparent' : 'sunk'">
    <!-- A heading, only where there is a heading. See the note at the top of this file. -->
    <template v-if="label || $slots.head">
      <Box pad="2" tone="raised">
        <Row gap="2" align="center">
          <UiCode v-if="label">{{ label }}</UiCode>

          <!--
            What the caller has to say about this panel, said on the panel's own bar.

            Every surface that draws a hunk was also drawing a line above it - the path in
            ReviewPass, `@@ -12,7 +12,9 @@` in ChangeSet - which is a second header for one thing and,
            on a 142px pane, 26px of the code's height spent on a label the panel could carry itself.
          -->
          <slot name="head" />
        </Row>
      </Box>
      <Divider />
    </template>

    <Stack gap="0">
      <UiCodeLines
        ref="lines"
        :rows="rows"
        :selectable="selectable"
        :picked="marked"
        :wrap="wrap"
        :label="name || label"
        @pick="(range: [number, number], how: { extend: boolean; pointer: boolean }) => emit('pick', range, how)"
        @expand="(index: number, row: CodeRow, how: 'more' | 'all') => emit('expand-row', index, row, how)"
      >
        <!-- Anything anchored to this line: a question asked about it, a composer, an answer. -->
        <template #after="{ row, index }">
          <slot name="after" :row="row" :index="index" />
        </template>
      </UiCodeLines>

      <!-- The last row of the hunk, in the hunk row's own treatment: the rest of the file. -->
      <UiButton
        v-if="expandable"
        variant="link"
        size="small"
        :title="expandLabel"
        @click="emit('expand')"
      >
        <Row gap="1" align="center">
          <AppIcon name="chevron-down" :size="12" />
          <UiText size="xs" tone="muted">{{ expandLabel }}</UiText>
        </Row>
      </UiButton>
    </Stack>
  </Box>
</template>
