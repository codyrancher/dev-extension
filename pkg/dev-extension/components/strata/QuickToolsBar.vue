<script setup lang="ts">
/**
 * The tools for the line and the note, under the text.
 *
 * On a screen: delete line and label line while a line has the caret, clear and uncheck while
 * anything is ticked, and copy and download always. On a phone with the keyboard up it is the
 * line's tools instead (delete, copy, label, outdent, indent), with the keyboard kept up by not
 * letting the buttons take focus; with the keyboard down, the note's.
 */
import { S } from '../../strata/editor/icons';
import {
  Divider, Row, Stack, UiChip, UiText
} from '../../ui';

defineProps<{
  isMobile: boolean;
  keyboardOpen: boolean;
  checkedItems: number;
  clearing: boolean;
  hasCurrentLine: boolean;
}>();

const emit = defineEmits<{
  (e: 'delete-line'): void;
  (e: 'copy-line'): void;
  (e: 'label-line', at: HTMLElement): void;
  (e: 'outdent'): void;
  (e: 'indent'): void;
  (e: 'clear-checked'): void;
  (e: 'uncheck-all'): void;
  (e: 'copy-note'): void;
  (e: 'download-note'): void;
}>();

const deleteLineSvg = S('<line x1=\'3\' y1=\'5\' x2=\'21\' y2=\'5\'/><line x1=\'3\' y1=\'12\' x2=\'13\' y2=\'12\'/><line x1=\'17.25\' y1=\'9.75\' x2=\'21.75\' y2=\'14.25\'/><line x1=\'21.75\' y1=\'9.75\' x2=\'17.25\' y2=\'14.25\'/><line x1=\'3\' y1=\'19\' x2=\'21\' y2=\'19\'/>');
const copySvg = S('<rect x=\'9\' y=\'9\' width=\'13\' height=\'13\' rx=\'2\' ry=\'2\'/><path d=\'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1\'/>');
const downloadSvg = S('<path d=\'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\'/><polyline points=\'7 10 12 15 17 10\'/><line x1=\'12\' y1=\'15\' x2=\'12\' y2=\'3\'/>');
const labelLineSvg = S('<path d=\'M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z\'/><circle cx=\'7\' cy=\'7\' r=\'1\'/>');
const outdentSvg = S('<polyline points=\'11 17 6 12 11 7\'/><line x1=\'6\' y1=\'12\' x2=\'18\' y2=\'12\'/>');
const indentSvg = S('<polyline points=\'13 17 18 12 13 7\'/><line x1=\'6\' y1=\'12\' x2=\'18\' y2=\'12\'/>');
const clearSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/><line x1="4" y1="20" x2="20" y2="4" stroke-width="2.5"/></svg>';
const uncheckSvg = S('<rect x=\'3\' y=\'3\' width=\'18\' height=\'18\' rx=\'2\' ry=\'2\'/>');
</script>

<template>
  <Stack gap="3">
    <Divider />
    <Row
      gap="3"
      align="center"
      justify="end"
      data-testid="strata-quick-tools"
    >
      <template v-if="isMobile && keyboardOpen">
        <UiChip
          size="xs"
          tone="error"
          title="Delete line"
          aria-label="Delete line"
          data-testid="strata-quick-delete-line"
          @pointerdown.prevent
          @mousedown.prevent
          @click="emit('delete-line')"
        >
          <UiText
            as="span"
            v-html="deleteLineSvg"
          />
        </UiChip>
        <UiChip
          size="xs"
          title="Copy line"
          aria-label="Copy line"
          data-testid="strata-quick-copy-line"
          @pointerdown.prevent
          @mousedown.prevent
          @click="emit('copy-line')"
        >
          <UiText
            as="span"
            v-html="copySvg"
          />
        </UiChip>
        <UiChip
          size="xs"
          title="Label this line"
          aria-label="Label this line"
          data-testid="strata-quick-label-line"
          @click="emit('label-line', $event.currentTarget as HTMLElement)"
        >
          <UiText
            as="span"
            v-html="labelLineSvg"
          />
        </UiChip>
        <UiChip
          size="xs"
          title="Outdent"
          aria-label="Outdent"
          data-testid="strata-quick-outdent"
          @pointerdown.prevent
          @mousedown.prevent
          @click="emit('outdent')"
        >
          <UiText
            as="span"
            v-html="outdentSvg"
          />
        </UiChip>
        <UiChip
          size="xs"
          title="Indent"
          aria-label="Indent"
          data-testid="strata-quick-indent"
          @pointerdown.prevent
          @mousedown.prevent
          @click="emit('indent')"
        >
          <UiText
            as="span"
            v-html="indentSvg"
          />
        </UiChip>
      </template>
      <template v-else>
        <UiChip
          v-if="hasCurrentLine && !isMobile"
          size="xs"
          tone="error"
          title="Delete line"
          aria-label="Delete line"
          data-testid="strata-quick-delete-line"
          @mousedown.prevent
          @click="emit('delete-line')"
        >
          <UiText
            as="span"
            v-html="deleteLineSvg"
          />
        </UiChip>
        <UiChip
          v-if="checkedItems > 0"
          size="xs"
          tone="error"
          :disabled="clearing"
          title="Clear checked items"
          aria-label="Clear checked items"
          data-testid="strata-quick-clear-checked"
          @click="emit('clear-checked')"
        >
          <UiText
            as="span"
            v-html="clearSvg"
          />
        </UiChip>
        <UiChip
          v-if="checkedItems > 0"
          size="xs"
          title="Uncheck all"
          aria-label="Uncheck all"
          data-testid="strata-quick-uncheck-all"
          @click="emit('uncheck-all')"
        >
          <UiText
            as="span"
            v-html="uncheckSvg"
          />
        </UiChip>
        <UiChip
          size="xs"
          title="Copy note as Markdown"
          aria-label="Copy note as Markdown"
          data-testid="strata-quick-copy-note"
          @mousedown.prevent
          @click="emit('copy-note')"
        >
          <UiText
            as="span"
            v-html="copySvg"
          />
        </UiChip>
        <UiChip
          size="xs"
          title="Download note as Markdown"
          aria-label="Download note as Markdown"
          data-testid="strata-quick-download"
          @mousedown.prevent
          @click="emit('download-note')"
        >
          <UiText
            as="span"
            v-html="downloadSvg"
          />
        </UiChip>
        <UiChip
          v-if="hasCurrentLine || isMobile"
          size="xs"
          title="Label this line"
          aria-label="Label this line"
          data-testid="strata-quick-label-line"
          @mousedown.prevent
          @click="emit('label-line', $event.currentTarget as HTMLElement)"
        >
          <UiText
            as="span"
            v-html="labelLineSvg"
          />
        </UiChip>
      </template>
    </Row>
  </Stack>
</template>
