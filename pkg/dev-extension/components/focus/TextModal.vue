<script setup lang="ts">
/**
 * A long piece of prose, read over the card rather than on it.
 *
 * A pull request's description is the one artifact with no natural size: three lines on one and
 * two screens on the next. Put on the card it either takes the card - which is what happened, a
 * description eating the space the diff was supposed to be in - or it is clipped to a few lines,
 * which is a paragraph cut off mid-sentence and no use to anybody.
 *
 * So the card carries a control that says what it is and how much there is, and this opens it at
 * a readable width over the top. The same shape as the whole-file view, for the same reason: it
 * is a thing you dip into and come back from.
 *
 * A DevModal in the Focus look with prose in it, and nothing more: the name and its props are kept
 * because card modules held in ConfigMaps ask for `TextModal` by name (see card-api.ts).
 */
import { UiModal as DevModal } from '../../ui'; // ── workspace design ── the library's components from its index, never by file or from Rancher.
import Markdown from './Markdown.vue';
import { Box } from '../../ui';

const props = withDefaults(defineProps<{
  title: string;
  /** The prose to draw. Optional, because a caller may put its own thing in the slot instead. */
  text?: string;
  at?: string;
  /**
   * Size to the content rather than to the reading height.
   *
   * The fixed height below is right for prose - a dialog that changes size with the length of
   * what is in it is a dialog that jumps - and wrong for a form, which has an end. The prompt
   * editor came out 760px tall around 500px of content, most of it empty.
   */
  fit?: boolean;
}>(), { text: '', at: '', fit: false });

const emit = defineEmits<{ (e: 'close'): void }>();

</script>

<template>
  <DevModal
    focus
    size="medium"
    :title="title"
    :subtitle="at"
    @close="emit('close')"
  >
    <!--
      Prose by default, through the one component that draws prose, and whatever the caller
      gives instead: the prompt editor puts a form here.
    -->
    <Box :fill="!fit">
      <slot>
        <Markdown :text="props.text" />
      </slot>
    </Box>
  </DevModal>
</template>
