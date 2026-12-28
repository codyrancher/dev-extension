<script setup lang="ts">
/**
 * Everything under a label, as one tree: the labels above it (each with what it holds), the
 * label itself, its notes by title with the lines labelled in them - each line's text read live
 * from the note, and the list items nested under it - then its child labels, the same way down.
 * Labels open their page, notes open the note, lines open the note on that line; the × that
 * shows on hover takes the label off a note or a line.
 */
import { computed, watch } from 'vue';
import { useHostRouter } from '../../strata/router';
import { useLabelsStore, useNotesStore, useLineLabelsStore } from '../../strata/stores';
import type { Note, Label, LineLabel } from '../../strata/api';
import { extractLineText, extractLineDescendants, truncateText } from '../../strata/noteLines';
import {
  DEV_PRODUCT, BLANK_CLUSTER, STRATA_NOTE_ROUTE, STRATA_LABEL_ROUTE
} from '../../config/constants';
import {
  Box, Row, Spacer, Stack, UiDot, UiIcon, UiIconButton, UiLink, UiText
} from '../../ui';

const props = defineProps<{ labelId: string }>();

const router = useHostRouter();
const labelsStore = useLabelsStore();
const notesStore = useNotesStore();
const lineLabelsStore = useLineLabelsStore();

const label = computed(() => labelsStore.getLabelById(props.labelId));

const ancestors = computed(() => {
  const chain: Label[] = [];
  let current = label.value;
  while (current?.parent_id) {
    const parent = labelsStore.getLabelById(current.parent_id);
    if (!parent || chain.some(c => c.id === parent.id)) break;
    chain.unshift(parent);
    current = parent;
  }
  return chain;
});

function notesForLabel(labelId: string): Note[] {
  return notesStore.all
    .filter(n => n.label_ids.includes(labelId))
    .sort((a, b) => a.title.localeCompare(b.title) || a.created_at.localeCompare(b.created_at));
}

interface TreeRow {
  type: 'label' | 'note' | 'line' | 'line-desc';
  id: string;
  depth: number;
  isCurrent?: boolean;
  parentLabelId?: string;
  noteId?: string;
  lineKey?: string;
  lineNumber?: number;
  descText?: string;
  isChecked?: boolean;
}

function rowLabel(row: TreeRow) { return labelsStore.getLabelById(row.id); }
function rowNote(row: TreeRow) { return notesStore.getNoteById(row.noteId || row.id); }
function rowLineText(row: TreeRow): string {
  const num = row.lineNumber || 1;
  const content = notesStore.getNoteById(row.noteId || '')?.content || '';
  const text = extractLineText(content, row.lineKey || '', num);
  const ll = lineLabelsStore.lineLabels.find(l => l.id === row.id);
  return text || ll?.line_text || '';
}

const unifiedTree = computed(() => {
  const rows: TreeRow[] = [];
  if (!label.value) return rows;

  function addLineWithDescendants(ll: LineLabel, baseDepth: number, labelId: string) {
    const num = ll.line_number || (parseInt(ll.line_key.replace(/^(p|pos|line):/, '').split('.')[0]) + 1) || 1;
    rows.push({ type: 'line', id: ll.id, depth: baseDepth, noteId: ll.note_id, parentLabelId: labelId, lineNumber: num, lineKey: ll.line_key });
    const content = notesStore.getNoteById(ll.note_id)?.content || '';
    const descs = extractLineDescendants(content, ll.line_key, num);
    for (const d of descs) {
      rows.push({ type: 'line-desc', id: `${ll.id}-d${rows.length}`, depth: baseDepth + 1 + d.depth, descText: d.text, noteId: ll.note_id, lineKey: ll.line_key, isChecked: d.checked });
    }
  }

  /*
   * `path` is the rest of the way down to the current label: the tree is walked once from the
   * top ancestor, and the label on the path is marked where it sits among its siblings. Walking
   * each ancestor separately listed the current label's subtree under its parent and then again.
   */
  function addLabelContents(labelId: string, depth: number, isCurrent: boolean, path: string[] = []) {
    rows.push({ type: 'label', id: labelId, depth, isCurrent });

    const notes = notesForLabel(labelId);
    const lls = lineLabelsStore.forLabel(labelId);
    const linesByNote = new Map<string, LineLabel[]>();
    for (const ll of lls) {
      const arr = linesByNote.get(ll.note_id) || [];
      arr.push(ll);
      linesByNote.set(ll.note_id, arr);
    }

    const noteIdsShown = new Set<string>();

    for (const note of notes) {
      noteIdsShown.add(note.id);
      rows.push({ type: 'note', id: note.id, depth: depth + 1, parentLabelId: labelId });
      for (const ll of linesByNote.get(note.id) || []) {
        addLineWithDescendants(ll, depth + 2, labelId);
      }
    }

    for (const [noteId, noteLines] of linesByNote) {
      if (noteIdsShown.has(noteId)) continue;
      rows.push({ type: 'note', id: noteId, depth: depth + 1, parentLabelId: labelId });
      for (const ll of noteLines) {
        addLineWithDescendants(ll, depth + 2, labelId);
      }
    }

    for (const child of labelsStore.getChildren(labelId)) {
      if (child.id === path[0]) {
        addLabelContents(child.id, depth + 1, path.length === 1, path.slice(1));
      } else {
        addLabelContents(child.id, depth + 1, false);
      }
    }
  }

  const chain = [...ancestors.value.map((a) => a.id), props.labelId];

  addLabelContents(chain[0], 0, chain.length === 1, chain.slice(1));

  return rows;
});

function getAllLabelIds(): string[] {
  const ids = [props.labelId];
  for (const anc of ancestors.value) ids.push(anc.id);
  function walk(parentId: string) {
    for (const child of labelsStore.getChildren(parentId)) {
      ids.push(child.id);
      walk(child.id);
    }
  }
  walk(props.labelId);
  return ids;
}

// Every label the tree shows, fetched again whenever that set changes (a new parent, say).
watch(() => getAllLabelIds().join(','), () => {
  Promise.all(getAllLabelIds().map((lid) => lineLabelsStore.fetchForLabel(lid))).catch(() => {});
}, { immediate: true });

async function removeFromNote(noteId: string, labelId: string) {
  await notesStore.removeNoteLabel(noteId, labelId);
}

async function removeLineLabel(recordId: string) {
  await lineLabelsStore.remove(recordId);
}

function noteTo(id: string, hl?: string) {
  return {
    name: STRATA_NOTE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id }, ...(hl ? { query: { hl } } : {})
  };
}

function labelTo(id: string) {
  return { name: STRATA_LABEL_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id } };
}

function goToLine(noteId: string, lineKey: string) {
  router.push(noteTo(noteId, lineKey));
}
</script>

<template>
  <Box
    bordered
    radius="ctl"
    tone="raised"
    pad="2"
    data-testid="strata-tree"
  >
    <Stack gap="1">
      <Box
        v-for="(row, i) in unifiedTree"
        :key="row.type + '-' + row.id + '-' + i"
        pad="1"
        radius="xs"
        :tone="row.isCurrent ? 'sunk' : 'transparent'"
        :data-testid="`strata-tree-${ row.type }`"
      >
        <Row
          gap="3"
          align="center"
        >
          <Spacer
            v-for="d in row.depth"
            :key="d"
            size="4"
          />
          <template v-if="row.type === 'label'">
            <UiDot :color="rowLabel(row)?.color || ''" />
            <UiLink
              v-if="!row.isCurrent"
              tone="default"
              :to="labelTo(row.id)"
            >
              <UiText
                size="md"
                weight="medium"
              >
                {{ rowLabel(row)?.name }}
              </UiText>
            </UiLink>
            <UiText
              v-else
              size="md"
              weight="bold"
            >
              {{ rowLabel(row)?.name }}
            </UiText>
          </template>
          <template v-else-if="row.type === 'note'">
            <UiIcon
              name="icon-file"
              size="sm"
              tone="muted"
            />
            <UiLink
              tone="default"
              :to="noteTo(row.id)"
            >
              <UiText
                size="md"
                truncate
              >
                {{ rowNote(row)?.title || 'Untitled' }}
              </UiText>
            </UiLink>
            <Spacer />
            <UiIconButton
              icon="icon-close"
              size="sm"
              tone="muted"
              title="Remove label"
              aria-label="Remove label from this note"
              data-testid="strata-tree-remove-note"
              @click.stop="removeFromNote(row.id, row.parentLabelId!)"
            />
          </template>
          <template v-else-if="row.type === 'line'">
            <UiIcon
              name="icon-list-flat"
              size="sm"
              tone="accent"
            />
            <UiLink
              tone="muted"
              :href="router.resolve(noteTo(row.noteId!, row.lineKey!)).href"
              :title="rowLineText(row)"
              @click.prevent="goToLine(row.noteId!, row.lineKey!)"
            >
              <UiText
                size="md"
                tone="muted"
                truncate
              >
                {{ truncateText(rowLineText(row)) || '(empty line)' }}
              </UiText>
            </UiLink>
            <Spacer />
            <UiIconButton
              icon="icon-close"
              size="sm"
              tone="muted"
              title="Remove line label"
              aria-label="Remove label from this line"
              data-testid="strata-tree-remove-line"
              @click.stop="removeLineLabel(row.id)"
            />
          </template>
          <template v-else-if="row.type === 'line-desc'">
            <UiIcon
              v-if="row.isChecked !== undefined"
              :name="row.isChecked ? 'icon-checkmark' : 'icon-dot'"
              size="xs"
              tone="muted"
              :aria-label="row.isChecked ? 'done' : 'not done'"
            />
            <UiText
              v-else
              size="xs"
              tone="muted"
            >
              &#8226;
            </UiText>
            <UiText
              size="sm"
              tone="muted"
              truncate
            >
              {{ truncateText(row.descText || '', 80) }}
            </UiText>
          </template>
        </Row>
      </Box>
    </Stack>
  </Box>
</template>
