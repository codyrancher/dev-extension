<script setup lang="ts">
/**
 * One note open: Strata's EditorView. Mounted once per note (the page keys it by id), so moving
 * from one note to another starts clean rather than carrying the last one's text.
 *
 * A note that does not exist yet is made on the first thing typed, labeled or pinned, under the
 * id the URL already has, but only when the address asks for a new one (`?new=1`, New note's): an
 * unknown id without it is somebody else's note, or one that is gone, and draws "You can't open this
 * note" (P2.13 part 2). Once the note is made, `new=1` leaves the address, so a copy of it opens the
 * note rather than another blank editor. How its text is saved, and never lost, is
 * strata/note-saving.mjs's.
 */
import {
  computed, ref, shallowRef, onMounted, onBeforeUnmount, watch
} from 'vue';
import { useHostRouter, useHostRoute } from '../../strata/router';
import NoteEditor from './NoteEditor.vue';
import {
  useNotesStore, loadStrata, savingOf, strataProblem
} from '../../strata/stores';
import { api, NO_SUCH_NOTE } from '../../strata/api';
import type { Note } from '../../strata/api';
import {
  DEV_PRODUCT, BLANK_CLUSTER, STRATA_NOTE_ROUTE, STRATA_ROUTE
} from '../../config/constants';
import {
  Box, Row, Stack, UiBanner, UiButton, UiEmptyState, UiSplitButton, UiText
} from '../../ui';

const props = defineProps<{ noteId: string }>();
const route = useHostRoute();
const router = useHostRouter();
const notesStore = useNotesStore();

const title = ref('');
const content = ref('');
const labelIds = ref<string[]>([]);
const pinned = ref(false);
const highlightLineKey = ref<string | null>(null);
const unreadable = ref('');
/**
 * The person can't open this note, and trying again cannot change that: dev-api refused the read (403), or there is no
 * such note of theirs and the address did not ask for a new one.
 */
const cantOpen = ref(false);
/** The note's text on its way to dev-api, once the note is read: nothing is drawn to type in, or saved, before that. */
const saving = shallowRef<Awaited<ReturnType<typeof savingOf>> | null>(null);
const other = computed(() => saving.value?.state.other);

/** Whether the address asks for a new note: New note's `?new=1`. */
function asksNew(): boolean {
  return String(route.value.query.new ?? '') === '1';
}

/** Draw the saving's text, with the rest of the note as dev-api answered it. */
function show(note: Note | null) {
  ({ title: title.value, content: content.value } = saving.value!.text());
  labelIds.value = [...(note?.label_ids || [])];
  pinned.value = !!note?.pinned;
}

async function load() {
  unreadable.value = '';
  cantOpen.value = false;
  await loadStrata();
  const its = await savingOf(props.noteId);
  const since = its.landed();
  let note: Note | null = null;

  try {
    // Read on its own, fresh: the list may be minutes old.
    note = await api.getNote(props.noteId);
    notesStore.upsert(note);
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (e?.status === 403) {
      // Refused, whether or not the note exists, so the state says neither (S4; phase1-design.md 5.2).
      cantOpen.value = true;

      return;
    }
    if (e?.message !== NO_SUCH_NOTE) {
      // Not "there is no such note" but "dev-api did not answer": an empty editor here would
      // save over the real note with whatever was typed, so there is no editor until it does.
      unreadable.value = e?.message || String(e);

      return;
    }
    if (!asksNew() && !its.unsent()) {
      // Not among this person's notes (another person's is theirs alone), and nothing asked for a new one: the same
      // state as a refusal, so the words never say which (design review R2-B3).
      cantOpen.value = true;

      return;
    }
  }
  its.open(note, since);
  saving.value = its;
  show(note);
  highlightLineKey.value = (route.value.query.hl as string) || null;
}

/** The page is looked at again, or the connection is back: send what is waiting, else draw what changed elsewhere. */
async function lookAgain() {
  const note = await saving.value?.refresh().catch(() => null);

  if (note) {
    notesStore.upsert(note);
    show(note);
  }
}

/** Put away: the tab may be closed without another word. */
function visibilityChanged() {
  if (document.visibilityState === 'hidden') {
    saving.value?.save();
  } else {
    lookAgain();
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', visibilityChanged);
  window.addEventListener('focus', lookAgain);
  window.addEventListener('online', lookAgain);
  load();
});

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', visibilityChanged);
  window.removeEventListener('focus', lookAgain);
  window.removeEventListener('online', lookAgain);
  saving.value?.save();
});

/**
 * The note is made: the address loses `new=1`, in place and keeping the rest of its query (`hl`), so a copy of it never
 * opens a blank editor. Only while the address is still this note's: the person may have gone on before the save came
 * back.
 */
function leaveNew() {
  const at = route.value;

  if (String(at.params?.id || '') !== props.noteId || !asksNew()) {
    return;
  }
  const query = { ...(at.query || {}) };

  delete query.new;
  router.push({
    path: at.path, query, hash: at.hash, replace: true,
  });
}

watch(() => saving.value?.state.exists, (exists) => exists && leaveNew());
watch(() => saving.value?.state.look, (times) => times && lookAgain());
watch([title, content], () => saving.value?.changed({ title: title.value, content: content.value }));
watch(() => route.value.query.hl, (hl) => {
  highlightLineKey.value = (hl as string) || null;
});

/** A label, a pin or a picture needs a note to be on. */
async function ensureCreated() {
  try {
    await saving.value?.ensure();
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    strataProblem.value = e?.message || String(e);
    throw e;
  }
}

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
  const its = saving.value!;

  router.push(listTo);
  // What was typed last goes first, so that Undo brings back all of it.
  const sent = its.save();

  if (!its.state.exists) {
    await sent;
  }
  if (!its.state.exists) {
    // Nothing was ever saved, so there is nothing to delete or undo.
    its.forget();

    return;
  }
  notesStore.lastDeletedNoteId = props.noteId;
  await notesStore.deleteNote(props.noteId);
}

/** The version of this note that was written somewhere else, and is kept as a note of its own. */
function openOther() {
  router.push({ name: STRATA_NOTE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id: other.value!.id } });
}

/** The one way on from a note this person can't open. */
function goToNotes() {
  router.push(listTo);
}

async function restore() {
  const note = await notesStore.restoreNote(props.noteId);

  if (note) {
    saving.value!.state.deleted = false;
  }
}
</script>

<template>
  <Stack
    v-if="saving"
    gap="4"
    fill
    data-testid="strata-note"
  >
    <UiBanner
      v-if="saving.state.deleted"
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
    <Box
      v-if="other"
      bordered
      edge-tone="info"
      radius="card"
      pad="3"
      role="status"
    >
      <Row
        gap="4"
        align="center"
        wrap
      >
        <UiText size="md">
          This note was also changed somewhere else. That version is kept as "{{ other.title }}".
        </UiText>
        <UiButton
          variant="secondary"
          size="small"
          data-testid="strata-open-other"
          @click="openOther"
        >
          Open it
        </UiButton>
      </Row>
    </Box>
    <UiBanner
      v-if="saving.state.problem"
      color="warning"
      :label="`Your last changes aren't saved yet, and are sent again until they are. ${ saving.state.problem }`"
      role="status"
      data-testid="strata-unsaved"
    />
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
    v-else-if="cantOpen"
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
