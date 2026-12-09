<script setup lang="ts">
/**
 * One note open: Strata's EditorView. Mounted once per note (the page keys it by id), so moving
 * from one note to another starts clean rather than carrying the last one's text.
 *
 * A note that does not exist yet is made on the first thing typed, labelled or pinned, under the
 * id the URL already has. Title and text save 800 ms after the last change, and never when
 * nothing changed; leaving the page saves anything still waiting.
 */
import {
  ref, onMounted, onBeforeUnmount, watch, nextTick
} from 'vue';
import { useHostRouter, useHostRoute } from '../../strata/router';
import NoteEditor from './NoteEditor.vue';
import {
  useNotesStore, loadStrata, strataProblem
} from '../../strata/stores';
import { api, NO_SUCH_NOTE } from '../../strata/api';
import { DEV_PRODUCT, BLANK_CLUSTER, STRATA_ROUTE } from '../../config/constants';
import {
  Row, Stack, UiBanner, UiButton, UiEmptyState, UiSplitButton, UiText
} from '../../ui';

const props = defineProps<{ noteId: string }>();
const route = useHostRoute();
const router = useHostRouter();
const notesStore = useNotesStore();

const title = ref('');
const content = ref('');
const labelIds = ref<string[]>([]);
const pinned = ref(false);
const loaded = ref(false);
const isNew = ref(false);
const wasDeleted = ref(false);
const highlightLineKey = ref<string | null>(null);
const unreadable = ref('');
/** dev-api refused the read (403): the person can't open this note, and trying again cannot change that. */
const refused = ref(false);
let created = false;
let creating: Promise<void> | null = null;

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let dirty = false;
let applying = false;
// What is known to be saved. The watchers below also fire for the load itself, and saving what
// was just read would stamp it with a new time for nothing.
let savedTitle = '';
let savedContent = '';

function take(note: { title: string; content: string; label_ids: string[]; pinned: number }) {
  applying = true;
  title.value = note.title;
  content.value = note.content;
  labelIds.value = [...(note.label_ids || [])];
  pinned.value = !!note.pinned;
  savedTitle = note.title;
  savedContent = note.content;
  nextTick(() => {
    applying = false;
  });
}

async function load() {
  unreadable.value = '';
  refused.value = false;
  await loadStrata();
  try {
    // Read on its own, fresh: the list may be minutes old.
    const note = await api.getNote(props.noteId);

    take(note);
    notesStore.upsert(note);
    wasDeleted.value = !!note.deleted;
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (e?.status === 403) {
      // Refused, whether or not the note exists, so the state says neither (S4; phase1-design.md 5.2).
      refused.value = true;

      return;
    }
    if (e?.message !== NO_SUCH_NOTE) {
      // Not "there is no such note" but "dev-api did not answer": an empty editor here would
      // save over the real note with whatever was typed, so there is no editor until it does.
      unreadable.value = e?.message || String(e);

      return;
    }
    isNew.value = true;
  }
  highlightLineKey.value = (route.value.query.hl as string) || null;
  loaded.value = true;
}

onMounted(load);

function ensureCreated(): Promise<void> {
  if (!isNew.value || created) {
    return creating || Promise.resolve();
  }
  created = true;
  creating = notesStore.createNote({ id: props.noteId, title: title.value, content: content.value }).then(() => undefined);

  return creating;
}

async function save() {
  dirty = false;
  if (!title.value && !content.value && !created) {
    return;
  }
  if (title.value === savedTitle && content.value === savedContent) {
    return;
  }
  const t = title.value;
  const c = content.value;

  if (isNew.value && !created) {
    await ensureCreated();
  } else {
    await notesStore.updateNote(props.noteId, { title: t, content: c });
  }
  savedTitle = t;
  savedContent = c;
}

function scheduleAutoSave() {
  if (applying || !loaded.value) {
    return;
  }
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 800);
}

watch(title, scheduleAutoSave);
watch(content, scheduleAutoSave);
watch(() => route.value.query.hl, (hl) => {
  highlightLineKey.value = (hl as string) || null;
});

onBeforeUnmount(() => {
  clearTimeout(saveTimer);
  if (dirty) {
    save();
  }
});

async function toggleNoteLabel(labelId: string) {
  await ensureCreated();
  if (labelIds.value.includes(labelId)) {
    labelIds.value = labelIds.value.filter((l) => l !== labelId);
    await notesStore.removeNoteLabel(props.noteId, labelId);
  } else {
    labelIds.value = [...labelIds.value, labelId];
    await notesStore.addNoteLabel(props.noteId, labelId);
  }
}

async function handleTogglePin() {
  await ensureCreated();
  await notesStore.togglePin(props.noteId);
  pinned.value = !!notesStore.getNoteById(props.noteId)?.pinned;
}

const listTo = { name: STRATA_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };

async function handleDelete() {
  clearTimeout(saveTimer);
  dirty = false;
  if (isNew.value && !created) {
    // Nothing was ever saved, so there is nothing to delete or undo.
    router.push(listTo);

    return;
  }
  await creating;
  notesStore.lastDeletedNoteId = props.noteId;
  router.push(listTo);
  await notesStore.deleteNote(props.noteId);
}

/** The one way on from a note this person can't open. */
function goToNotes() {
  router.push(listTo);
}

async function restore() {
  const note = await notesStore.restoreNote(props.noteId);

  if (note) {
    wasDeleted.value = false;
  }
}
</script>

<template>
  <Stack
    v-if="loaded"
    gap="4"
    fill
    data-testid="strata-note"
  >
    <UiBanner
      v-if="wasDeleted"
      color="warning"
    >
      <Row
        gap="4"
        align="center"
      >
        <UiText size="md">
          This note is deleted.
        </UiText>
        <UiButton
          variant="secondary"
          size="small"
          data-testid="strata-restore"
          @click="restore"
        >
          Restore it
        </UiButton>
      </Row>
    </UiBanner>
    <UiBanner
      v-if="strataProblem"
      color="error"
      :label="strataProblem"
      role="alert"
    />
    <NoteEditor
      v-model:content="content"
      v-model:title="title"
      :note-id="noteId"
      :note-label-ids="labelIds"
      :note-pinned="pinned"
      :highlight-line-key="highlightLineKey"
      :ensure-created="ensureCreated"
      @toggle-note-label="toggleNoteLabel"
      @toggle-pin="handleTogglePin"
      @delete="handleDelete"
      @clear-highlight="highlightLineKey = null"
    />
  </Stack>
  <UiEmptyState
    v-else-if="refused"
    icon="icon-file"
    title="You can't open this note"
    description="It isn't here, or it isn't yours."
    fill
    data-testid="strata-note-cant-open"
  >
    <template #actions>
      <UiSplitButton
        variant="primary"
        :options="[{ id: 'notes', label: 'Go to your notes', icon: 'icon-file' }]"
        label="Go to your notes"
        testid="strata-note-cant-open-go"
        @pick="goToNotes"
      >
        Go to your notes
      </UiSplitButton>
    </template>
  </UiEmptyState>
  <Stack
    v-else-if="unreadable"
    gap="3"
    align="start"
    data-testid="strata-note-unreadable"
  >
    <UiText as="p">
      The note could not be read: {{ unreadable }}
    </UiText>
    <UiButton
      variant="secondary"
      size="small"
      @click="load"
    >
      Try again
    </UiButton>
  </Stack>
  <UiText
    v-else
    as="p"
    tone="muted"
  >
    Opening the note…
  </UiText>
</template>
