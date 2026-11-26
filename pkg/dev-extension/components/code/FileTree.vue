<script setup lang="ts">
/**
 * The files a diff changes, as a tree: where they are, what happened to each, and how much.
 *
 * The pull request tab's navigator, made a component (its rows come from file-tree.mjs, which
 * folds a directory of one directory into one row the way the tab always has). A file row says
 * what happened to it - A, M, D or R - and its +/- counts, which never wrap; the row the reader
 * is on is `current`, and is kept in view as it changes. Pressing a file emits `open`.
 *
 * It is a WAI-ARIA tree: one tab stop, the arrows move through the rows, Right and Left open and
 * fold a directory (or go into it and back out to it), Enter opens a file.
 *
 * `trail` replaces a file row's counts; `below` draws under the current file's row (the pull
 * request tab lists the comments on the file there).
 */
import { computed, nextTick, ref, watch } from 'vue';
import { Box, Stack, UiText } from '../../ui';
import { UiPath, UiTreeItem } from '../../ui/code';
import { fileTreeRows, treeKey } from './file-tree.mjs';

interface TreeFile {
  path: string;
  status?: string;
  additions?: number;
  deletions?: number;
  binary?: boolean;
  untracked?: boolean;
}

const props = withDefaults(defineProps<{
  files: TreeFile[];
  /** The path of the file being read. */
  current?: string;
  /** The tree's accessible name. */
  label?: string;
}>(), { current: '', label: 'Changed files' });

const emit = defineEmits<{ (e: 'open', path: string): void }>();

const collapsed = ref<Set<string>>(new Set());
const rows = computed(() => fileTreeRows(props.files, collapsed.value));
const focusAt = ref(-1);
const root = ref<{ $el?: HTMLElement } | null>(null);

/** The tree's one tab stop: the row last focused, else the current file, else the first row. */
const stop = computed(() => {
  if (focusAt.value >= 0 && focusAt.value < rows.value.length) {
    return focusAt.value;
  }
  const at = rows.value.findIndex((row) => row.kind === 'file' && row.path === props.current);

  return at >= 0 ? at : 0;
});

const STATUS: Record<string, { letter: string; tone: string; word: string }> = {
  added:    { letter: 'A', tone: 'done', word: 'Added' },
  removed:  { letter: 'D', tone: 'error', word: 'Deleted' },
  renamed:  { letter: 'R', tone: 'accent', word: 'Renamed' },
  // In the body's own colour: the attention colour on a light page is 3.4:1 at this size.
  modified:  { letter: 'M', tone: 'default', word: 'Modified' },
  untracked: { letter: 'U', tone: 'muted', word: 'Untracked: not added to git yet' },
};

function statusOf(file?: TreeFile) {
  return file?.untracked ? STATUS.untracked : STATUS[file?.status || 'modified'] || STATUS.modified;
}

function toggle(path: string) {
  const next = new Set(collapsed.value);

  if (next.has(path)) {
    next.delete(path);
  } else {
    next.add(path);
  }
  collapsed.value = next;
}

function activate(i: number) {
  const row = rows.value[i];

  focusAt.value = i;
  if (!row) {
    return;
  }
  if (row.kind === 'dir') {
    toggle(row.path);
  } else {
    emit('open', row.path);
  }
}

function el(): HTMLElement | null {
  return root.value?.$el || null;
}

function focusRow(i: number) {
  focusAt.value = i;
  nextTick(() => (el()?.querySelector(`[data-tree-index="${ i }"]`) as HTMLElement | null)?.focus());
}

function onKey(event: KeyboardEvent) {
  const item = (event.target as HTMLElement | null)?.closest?.('[data-tree-index]') as HTMLElement | null;

  if (!item) {
    return;
  }
  const at = Number(item.dataset.treeIndex);
  const move = treeKey(rows.value, at, event.key);

  if (!move) {
    return;
  }
  event.preventDefault();
  if (move.focus !== undefined) {
    focusRow(move.focus);
  } else if (move.toggle !== undefined) {
    toggle(move.toggle);
  } else if (move.open !== undefined) {
    activate(move.open);
  }
}

// The reader's file, kept in view as they scroll the diff - without taking the keyboard.
watch(() => props.current, () => nextTick(() => {
  (el()?.querySelector('[aria-current="true"]') as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' });
}));

defineExpose({
  /** Put the keyboard in the tree, on the current file. */
  focus: () => focusRow(stop.value),
});
</script>

<template>
  <Box
    ref="root"
    role="tree"
    :aria-label="label"
    @keydown="onKey"
  >
    <Stack gap="0">
      <template
        v-for="(row, i) in rows"
        :key="row.key"
      >
        <UiTreeItem
          :depth="row.depth"
          :branch="row.kind === 'dir'"
          :expanded="!!row.expanded"
          :current="row.kind === 'file' && row.path === current"
          :tabbable="i === stop"
          :muted="row.kind === 'dir'"
          :data-tree-index="i"
          :data-path="row.path"
          :title="row.kind === 'file' ? `${ row.path } (${ statusOf(row.file).word.toLowerCase() })` : row.path"
          @click="activate(i)"
          @focus="focusAt = i"
        >
          <template
            v-if="row.kind === 'file'"
            #glyph
          >
            <UiText
              size="xs"
              mono
              weight="semibold"
              :tone="statusOf(row.file).tone"
            >
              {{ statusOf(row.file).letter }}
            </UiText>
          </template>
          <!-- A file's name, cut at its words when there is no room; its whole path is the accessible text. -->
          <UiPath
            v-if="row.kind === 'file'"
            :path="row.path"
            name-only
          />
          <UiPath
            v-else
            :path="row.name"
          />
          <template
            v-if="row.kind === 'file'"
            #trail
          >
            <slot
              name="trail"
              :file="row.file"
            >
              <UiText
                size="xs"
                tone="done"
                mono
                nowrap
              >
                +{{ row.file?.additions ?? 0 }}
              </UiText>
              <UiText
                size="xs"
                tone="error"
                mono
                nowrap
              >
                −{{ row.file?.deletions ?? 0 }}
              </UiText>
            </slot>
          </template>
        </UiTreeItem>
        <slot
          v-if="row.kind === 'file' && row.path === current"
          name="below"
          :file="row.file"
        />
      </template>
    </Stack>
  </Box>
</template>
