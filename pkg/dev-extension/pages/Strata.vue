<script setup lang="ts">
/**
 * Strata: notes, the labels on them, and the lines labelled within them.
 *
 * The notes list - Strata's NotesView - in this product's page frame: pinned notes and labels at
 * the top, search and its label filters, then the notes as cards. Strata's sync, offline store,
 * sign-in and app install are not here; dev-api keeps the notes (strata-store.mjs).
 */
import { computed, onMounted, ref } from 'vue';
import { useHostRoute, useHostRouter } from '../strata/router';
import { RcButton } from '@components/RcButton';
import Page from '../design/Page.vue';
import DevModal from '../components/DevModal.vue';
import PinnedBar from '../components/strata/PinnedBar.vue';
import SearchBar from '../components/strata/SearchBar.vue';
import NoteCard from '../components/strata/NoteCard.vue';
import UndoToast from '../components/strata/UndoToast.vue';
import StrataBackup from '../components/strata/StrataBackup.vue';
import {
  useNotesStore, useLabelsStore, loadStrata, strataProblem
} from '../strata/stores';
import { api, STRATA_STORE } from '../strata/api';
import { readPrefs, patchPrefs } from '../prefs';
import '../strata/style';
import {
  DEV_PRODUCT, BLANK_CLUSTER, STRATA_NOTE_ROUTE
} from '../config/constants';

const route = useHostRoute();
const router = useHostRouter();
const notesStore = useNotesStore();
const labelsStore = useLabelsStore();

const filtering = computed(() => !!(notesStore.searchQuery.trim() || notesStore.searchLabels));
const empty = computed(() => notesStore.sortedNotes.length === 0);
const showBackupPrompt = ref(false);
const backupBusy = ref(false);
const backupRepo = ref('');

onMounted(async() => {
  await loadStrata(true);
  // Back from a note with a search still up: run it again, so an edit there shows here.
  if (filtering.value) {
    notesStore.search();
  }
  if (!STRATA_STORE) {
    const forced = route.value?.query?.['notes-backup-prompt'] === '1';
    const [prefs, backup] = await Promise.all([
      readPrefs().catch(() => ({})),
      api.getBackup().catch(() => null),
    ]);

    backupRepo.value = backup?.repo || '';
    if (forced || !prefs?.notesBackup) {
      showBackupPrompt.value = true;
    }
  }
});

async function chooseNotesBackup(enable: boolean) {
  backupBusy.value = true;
  try {
    await patchPrefs([{ op: 'set', path: 'notesBackup', value: enable ? 'enabled' : 'disabled' }]).catch(() => {});
    if (enable) {
      await api.backupNow().catch(() => {});
    }
    showBackupPrompt.value = false;
  } finally {
    backupBusy.value = false;
  }
}

function openNote(id: string) {
  router.push({ name: STRATA_NOTE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id } });
}

function newNote() {
  openNote(crypto.randomUUID());
}

function handleLabelClick(labelId: string) {
  const label = labelsStore.getLabelById(labelId);

  if (label) {
    notesStore.addLabelFilter(label.name);
  }
}
</script>

<template>
  <Page
    :title="STRATA_STORE ? `Notes (${ STRATA_STORE } store)` : 'Notes'"
    lede="Rich notes with note-level and line-level labels."
    class="strata-page"
  >
    <template #actions>
      <RcButton
        variant="primary"
        size="small"
        data-testid="strata-new"
        @click="newNote"
      >
        New note
      </RcButton>
    </template>

    <div class="strata-page__body">
      <p
        v-if="strataProblem"
        class="strata-page__problem"
        role="alert"
      >
        {{ strataProblem }}
      </p>
      <PinnedBar />
      <SearchBar />
      <p
        v-if="empty && (notesStore.loading || notesStore.searchPending)"
        class="text-muted strata-page__empty"
      >
        Loading…
      </p>
      <div
        v-else-if="empty && !notesStore.loaded"
        class="strata-page__empty"
        data-testid="strata-unreadable"
      >
        <p>The notes could not be read.</p>
        <button
          type="button"
          class="btn role-secondary btn-sm"
          @click="loadStrata(true)"
        >
          Try again
        </button>
      </div>
      <div
        v-else-if="empty"
        class="strata-page__empty"
        data-testid="strata-empty"
      >
        <template v-if="filtering">
          <p>Nothing matches.</p>
        </template>
        <template v-else>
          <p>No notes yet.</p>
          <p class="text-muted">
            New note makes one.
          </p>
        </template>
      </div>
      <div
        v-else
        class="strata-page__grid"
        :class="{ 'strata-page__grid--stale': notesStore.searchPending }"
        data-testid="strata-notes"
      >
        <NoteCard
          v-for="note in notesStore.sortedNotes"
          :key="note.id"
          :note="note"
          @open="openNote(note.id)"
          @label-click="handleLabelClick"
        />
      </div>
      <StrataBackup v-if="!STRATA_STORE" />
    </div>
    <UndoToast />
    <DevModal
      v-if="showBackupPrompt"
      title="Back up your notes?"
      width="480px"
      @close="chooseNotesBackup(false)"
    >
      <div
        class="strata-page__backup-copy"
        data-testid="notes-backup-prompt"
      >
        <p>
          Your notes are stored on this Rancher cluster (not just your browser) and stay private here by default.
        </p>
        <p v-if="backupRepo">
          If you enable daily backup, the extension will automatically create a private GitHub repository named <code class="strata-page__code">{{ backupRepo }}</code> (after the notes engine) and commit changes once a day.
        </p>
        <p v-else>
          Once GitHub is connected in <strong>Settings</strong>, daily backup automatically creates a private <code class="strata-page__code">strata</code> repository on your GitHub account and commits changes once a day.
        </p>
        <p class="strata-page__backup-note">
          You can change this or trigger a backup anytime at the bottom of Notes.
        </p>
      </div>
      <template #footer>
        <RcButton
          variant="primary"
          size="small"
          :disabled="backupBusy || !backupRepo"
          data-testid="notes-backup-accept"
          @click="chooseNotesBackup(true)"
        >
          {{ backupBusy ? 'Enabling…' : 'Enable daily backup' }}
        </RcButton>
        <RcButton
          variant="secondary"
          size="small"
          :disabled="backupBusy"
          data-testid="notes-backup-decline"
          @click="chooseNotesBackup(false)"
        >
          Keep on cluster only
        </RcButton>
      </template>
    </DevModal>
  </Page>
</template>

<style lang="scss" scoped>
.strata-page {
  height:     100%;
  min-height: 0;

  &__body {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-5);
    margin-top:     var(--dev-space-5);
  }

  .btn { line-height: 1.4; }

  &__problem {
    margin:        0;
    padding:       var(--dev-space-3) var(--dev-space-4);
    border-radius: var(--r-sm);
    background:    var(--error-banner-bg);
    color:         var(--error);
    font-size:     13px;
  }

  &__empty {
    padding:    60px var(--dev-space-5);
    text-align: center;

    p { margin: 0 0 var(--dev-space-2); }
  }

  &__grid {
    display:               grid;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    align-items:           start;
    gap:                   var(--dev-space-4);
    transition:            opacity 0.15s ease;

    &--stale { opacity: 0.6; }
  }

  &__backup-copy {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-3);
    font-size:      13px;
    line-height:    1.45;

    p { margin: 0; }
  }

  &__backup-note {
    font-size: 12px;
    color:     var(--muted);
  }

  &__code {
    padding:       1px 5px;
    border-radius: 3px;
    font-size:     12px;
  }
}

@media (max-width: 760px) {
  .strata-page__grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
