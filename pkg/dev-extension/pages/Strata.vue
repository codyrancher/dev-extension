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
const backupLogin = ref('');
const backupRepos = ref<string[]>([]);
const backupMode = ref<'existing' | 'create'>('create');
const selectedRepo = ref('');
const repoMenuOpen = ref(false);
const repoActiveIdx = ref(-1);
const newRepoName = ref('notes');
const backupError = ref('');
const backupKey = ref(0);

const filteredBackupRepos = computed(() => {
  const q = selectedRepo.value.trim().toLowerCase();

  if (!q) {
    return backupRepos.value;
  }

  return backupRepos.value.filter((r) => r.toLowerCase().includes(q));
});

function pickExistingRepo(repo: string) {
  selectedRepo.value = repo;
  repoMenuOpen.value = false;
  repoActiveIdx.value = -1;
}

function onRepoKeydown(e: KeyboardEvent) {
  const list = filteredBackupRepos.value;

  if (e.key === 'Escape') {
    repoMenuOpen.value = false;

    return;
  }
  if (!list.length) {
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    repoMenuOpen.value = true;
    repoActiveIdx.value = (repoActiveIdx.value + 1) % list.length;
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    repoMenuOpen.value = true;
    repoActiveIdx.value = repoActiveIdx.value <= 0 ? list.length - 1 : repoActiveIdx.value - 1;
  } else if (e.key === 'Enter' && repoMenuOpen.value && repoActiveIdx.value >= 0) {
    e.preventDefault();
    pickExistingRepo(list[repoActiveIdx.value]);
  }
}

function closeRepoMenuLater() {
  setTimeout(() => {
    repoMenuOpen.value = false;
  }, 150);
}

const chosenBackupRepo = computed(() => {
  if (backupMode.value === 'existing') {
    return selectedRepo.value.trim();
  }
  const name = newRepoName.value.trim().replace(/^\/+|\/+$/g, '');

  if (!name) {
    return '';
  }

  return name.includes('/') ? name : (backupLogin.value ? `${ backupLogin.value }/${ name }` : '');
});

const repoValid = computed(() => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(chosenBackupRepo.value));

async function openBackupPrompt() {
  backupError.value = '';
  const backup = await api.getBackup({ repos: true }).catch(() => null);

  backupLogin.value = backup?.login || (backup?.repo?.includes('/') ? backup.repo.split('/')[0] : '');
  backupRepos.value = backup?.repos || [];

  const current = backup?.repo || '';

  if (current && backupRepos.value.includes(current)) {
    backupMode.value = 'existing';
    selectedRepo.value = current;
  } else if (backupRepos.value.length && !current) {
    backupMode.value = 'existing';
    selectedRepo.value = backupRepos.value[0];
  } else {
    backupMode.value = 'create';
    newRepoName.value = current.includes('/') ? current.split('/')[1] : 'notes';
    selectedRepo.value = backupRepos.value[0] || '';
  }
  showBackupPrompt.value = true;
}

onMounted(async() => {
  await loadStrata(true);
  // Back from a note with a search still up: run it again, so an edit there shows here.
  if (filtering.value) {
    notesStore.search();
  }
  if (!STRATA_STORE) {
    const forced = route.value?.query?.['notes-backup-prompt'] === '1';
    const prefs = await readPrefs().catch(() => ({}));

    if (forced || !prefs?.notesBackup) {
      await openBackupPrompt();
    }
  }
});

async function chooseNotesBackup(enable: boolean) {
  backupBusy.value = true;
  backupError.value = '';
  try {
    await patchPrefs([{ op: 'set', path: 'notesBackup', value: enable ? 'enabled' : 'disabled' }]).catch(() => {});
    if (enable) {
      const res = await api.backupNow(chosenBackupRepo.value);

      if (res?.result === 'failed' && res?.error) {
        backupError.value = res.error;

        return;
      }
      backupKey.value++;
    }
    showBackupPrompt.value = false;
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    backupError.value = e?.message || String(e);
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
      <StrataBackup
        v-if="!STRATA_STORE"
        :key="backupKey"
        @configure="openBackupPrompt"
      />
    </div>
    <UndoToast />
    <DevModal
      v-if="showBackupPrompt"
      title="Back up your notes?"
      width="500px"
      @close="chooseNotesBackup(false)"
    >
      <div
        class="strata-page__backup-copy"
        data-testid="notes-backup-prompt"
      >
        <p>
          Your notes are stored on this Rancher cluster and stay private here by default.
          To also back them up daily to GitHub, select an existing private repository or create a new one.
        </p>

        <template v-if="backupLogin">
          <div class="strata-page__backup-modes">
            <label class="strata-page__backup-mode">
              <input
                v-model="backupMode"
                type="radio"
                value="existing"
              >
              <span>Use an existing private repository</span>
            </label>
            <label class="strata-page__backup-mode">
              <input
                v-model="backupMode"
                type="radio"
                value="create"
              >
              <span>Create a new private repository</span>
            </label>
          </div>

          <div
            v-if="backupMode === 'existing'"
            class="strata-page__backup-field strata-page__backup-combo"
          >
            <input
              v-model="selectedRepo"
              type="text"
              class="strata-page__backup-input"
              placeholder="Search private repositories or enter owner/repo…"
              autocomplete="off"
              role="combobox"
              :aria-expanded="repoMenuOpen && filteredBackupRepos.length > 0"
              aria-autocomplete="list"
              aria-label="Existing private repository"
              data-testid="notes-backup-select"
              @focus="repoMenuOpen = true"
              @input="repoMenuOpen = true; repoActiveIdx = -1"
              @blur="closeRepoMenuLater"
              @keydown="onRepoKeydown"
            >
            <ul
              v-if="repoMenuOpen && filteredBackupRepos.length"
              class="strata-page__backup-dropdown"
              role="listbox"
              data-testid="notes-backup-options"
            >
              <li
                v-for="(r, idx) in filteredBackupRepos"
                :key="r"
                role="option"
                :aria-selected="r === selectedRepo"
                class="strata-page__backup-option"
                :class="{ 'strata-page__backup-option--active': idx === repoActiveIdx || r === selectedRepo }"
                @mousedown.prevent="pickExistingRepo(r)"
              >
                {{ r }}
              </li>
            </ul>
          </div>

          <div
            v-else
            class="strata-page__backup-field strata-page__backup-create"
          >
            <span class="strata-page__backup-owner">{{ backupLogin }} /</span>
            <input
              v-model="newRepoName"
              type="text"
              class="strata-page__backup-input"
              placeholder="notes"
              aria-label="New repository name"
              data-testid="notes-backup-new-repo"
            >
          </div>

          <p class="strata-page__backup-note">
            Notes are only ever written to a private repository. You can change this or back up manually anytime at the bottom of Notes.
          </p>
        </template>
        <p
          v-else
          class="strata-page__backup-note"
        >
          Connect GitHub in <strong>Settings</strong> first to choose or create a private backup repository.
        </p>

        <p
          v-if="backupError"
          class="strata-page__backup-error"
          role="alert"
        >
          {{ backupError }}
        </p>
      </div>
      <template #footer>
        <RcButton
          variant="primary"
          size="small"
          :disabled="backupBusy || !repoValid"
          data-testid="notes-backup-accept"
          @click="chooseNotesBackup(true)"
        >
          {{ backupBusy ? 'Saving…' : (backupMode === 'create' ? 'Create & enable backup' : 'Enable daily backup') }}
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

  &__backup-modes {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-2);
  }

  &__backup-mode {
    display:     inline-flex;
    align-items: center;
    gap:         var(--dev-space-2);
    font-size:   13px;
    cursor:      pointer;
  }

  &__backup-field {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-2);
  }

  &__backup-combo {
    display:        flex;
    flex-direction: column;
    gap:            4px;
    align-items:    stretch;
  }

  &__backup-dropdown {
    max-height:    180px;
    overflow-y:    auto;
    margin:        0;
    padding:       4px 0;
    list-style:    none;
    background:    var(--dropdown-bg, var(--box-bg));
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
  }

  &__backup-option {
    padding:     6px 10px;
    font-size:   13px;
    font-family: monospace;
    color:       var(--body-text);
    cursor:      pointer;

    &:hover,
    &--active {
      background: color-mix(in srgb, var(--dev-accent) 16%, transparent);
      color:      var(--dev-accent);
    }
  }

  &__backup-owner {
    color:       var(--muted);
    font-family: monospace;
    font-size:   13px;
    white-space: nowrap;
  }

  &__backup-input {
    flex:          1 1 auto;
    min-width:     0;
    padding:       6px 10px;
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    background:    var(--input-bg);
    color:         var(--input-text);
    font-size:     13px;
  }

  &__backup-error {
    margin:    0;
    color:     var(--error);
    font-size: 12px;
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
