<script setup lang="ts">
/**
 * Strata: notes, the labels on them, and the lines labelled within them.
 */
import { computed, onMounted, ref } from 'vue';
import { useHostRoute, useHostRouter } from '../strata/router';
import {
  Page, Stack, Row, Grid, UiButton, UiBanner, UiEmptyState, UiText, UiModal, UiRadioGroup, UiCombobox, UiInput, UiSpinner
} from '../ui';
import PinnedBar from '../components/strata/PinnedBar.vue';
import SearchBar from '../components/strata/SearchBar.vue';
import NoteCard from '../components/strata/NoteCard.vue';
import UndoToast from '../components/strata/UndoToast.vue';
import StrataBackup from '../components/strata/StrataBackup.vue';
import {
  useNotesStore, useLabelsStore, loadStrata, strataProblem
} from '../strata/stores';
import { api, STRATA_STORE } from '../strata/api';
import { strataBackupView, strataBackupPreselect, strataBackupPreview } from '../strata/backup-view.mjs';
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
const backupMode = ref<'existing' | 'create' | 'local'>('create');
const selectedRepo = ref('');
const newRepoName = ref('workbench-notes');
const backupError = ref('');
const backupKey = ref(0);
/** The person's choice as their preferences keep it ('enabled', 'disabled' or ''), and whether dev-api keeps `local`. */
const notesBackupPref = ref('');
const backupKnowsLocal = ref(false);

// Keeping the notes on this Rancher alone is a choice like the other two, not a second button (the person, 2026-11-30).
const backupModeOptions = [
  { value: 'existing', label: 'Use an existing private repository' },
  { value: 'create', label: 'Create a new private repository' },
  { value: 'local', label: 'Keep notes on this Rancher only' },
];

/** The one button's words, by the choice. */
const backupFace = computed(() => {
  if (backupBusy.value) {
    return 'Saving…';
  }

  return { local: 'Save', create: 'Create & enable backup', existing: 'Enable daily backup' }[backupMode.value];
});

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

/**
 * The sheet, started on the choice in use: a chosen repository, notes kept here, or, when nothing was chosen, a new
 * private repository (strata/backup-view.mjs). It used to start on `<login>/strata`, or on the first private repository,
 * for a person who had chosen nothing, which was another Rancher's backup (W3).
 */
async function openBackupPrompt() {
  backupError.value = '';
  const backup = strataBackupPreview(window.location.search, await api.getBackup({ repos: true }).catch(() => null));
  const start = strataBackupPreselect(strataBackupView(backup, notesBackupPref.value), backup?.login || '');

  backupKnowsLocal.value = typeof backup?.local === 'boolean';
  backupLogin.value = backup?.login || '';
  backupRepos.value = backup?.repos || [];
  backupMode.value = start.mode as 'existing' | 'create' | 'local';
  selectedRepo.value = start.selected;
  newRepoName.value = start.newName;
  showBackupPrompt.value = true;
}

onMounted(async() => {
  await loadStrata(true);
  if (filtering.value) {
    notesStore.search();
  }
  if (!STRATA_STORE) {
    const forced = route.value?.query?.['notes-backup-prompt'] === '1';
    const prefs = await readPrefs().catch(() => ({}));

    notesBackupPref.value = String(prefs?.notesBackup || '');
    if (forced || !prefs?.notesBackup) {
      await openBackupPrompt();
    }
  }
});

/**
 * The sheet's Save (`enable`, or the choice to keep the notes here), or its close (`closed`: asked again only when the
 * person opens it). Keeping them here is saved in dev-api as well, so it stays chosen on every page and after a reload
 * (W3); a dev-api from before that has only the preference, and is never sent the POST, which it would take as Back up now.
 */
async function chooseNotesBackup(enable: boolean, closed = false) {
  // Closed after a choice was made: that choice stands.
  if (closed && notesBackupPref.value) {
    showBackupPrompt.value = false;

    return;
  }
  backupBusy.value = true;
  backupError.value = '';
  try {
    await patchPrefs([{ op: 'set', path: 'notesBackup', value: enable ? 'enabled' : 'disabled' }]).catch(() => {});
    notesBackupPref.value = enable ? 'enabled' : 'disabled';
    if (enable) {
      const res = await api.backupNow(chosenBackupRepo.value);

      if (res?.result === 'failed' && res?.error) {
        backupError.value = res.error;

        return;
      }
    } else if (!closed && backupKnowsLocal.value) {
      await api.keepLocal();
    }
    backupKey.value++;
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
    fill
  >
    <template #actions>
      <UiButton
        variant="primary"
        size="small"
        data-testid="strata-new"
        @click="newNote"
      >
        New note
      </UiButton>
    </template>

    <Stack gap="5">
      <UiBanner
        v-if="strataProblem"
        color="error"
        :label="strataProblem"
      />
      <PinnedBar />
      <SearchBar />

      <UiSpinner
        v-if="empty && (notesStore.loading || notesStore.searchPending)"
        label="Loading…"
      />
      <UiEmptyState
        v-else-if="empty && !notesStore.loaded"
        title="The notes could not be read."
        data-testid="strata-unreadable"
      >
        <template #actions>
          <UiButton
            variant="secondary"
            size="small"
            @click="loadStrata(true)"
          >
            Try again
          </UiButton>
        </template>
      </UiEmptyState>
      <UiEmptyState
        v-else-if="empty"
        :title="filtering ? 'Nothing matches.' : 'No notes yet.'"
        :description="filtering ? '' : 'New note makes one.'"
        data-testid="strata-empty"
      />
      <Grid
        v-else
        min-col-width="300px"
        gap="4"
        align="start"
        :dimmed="notesStore.searchPending"
        data-testid="strata-notes"
      >
        <NoteCard
          v-for="note in notesStore.sortedNotes"
          :key="note.id"
          :note="note"
          @open="openNote(note.id)"
          @label-click="handleLabelClick"
        />
      </Grid>
      <StrataBackup
        v-if="!STRATA_STORE"
        :key="backupKey"
        :choice="notesBackupPref"
        @configure="openBackupPrompt"
      />
    </Stack>

    <UndoToast />

    <UiModal
      v-if="showBackupPrompt"
      title="Back up your notes?"
      width="sm"
      @close="chooseNotesBackup(false, true)"
    >
      <Stack
        gap="3"
        data-testid="notes-backup-prompt"
      >
        <Stack gap="1">
          <UiText as="p">
            A daily backup of your notes to a private GitHub repository.
          </UiText>
          <UiText
            as="p"
            tone="secondary"
          >
            Your notes are copied there each day they change, so they outlast this Rancher.
          </UiText>
        </Stack>

        <template v-if="backupLogin">
          <UiRadioGroup
            v-model="backupMode"
            :options="backupModeOptions"
          />

          <UiCombobox
            v-if="backupMode === 'existing'"
            v-model="selectedRepo"
            :options="backupRepos"
            placeholder="Search private repositories or enter owner/repo…"
            aria-label="Existing private repository"
            input-test-id="notes-backup-select"
            list-test-id="notes-backup-options"
          />

          <Row
            v-else-if="backupMode === 'create'"
            gap="2"
            align="center"
          >
            <UiText tone="muted">
              {{ backupLogin }} /
            </UiText>
            <UiInput
              v-model="newRepoName"
              placeholder="workbench-notes"
              aria-label="New repository name"
              data-testid="notes-backup-new-repo"
            />
          </Row>

          <UiText
            as="p"
            size="sm"
            tone="muted"
          >
            You can change this later.
          </UiText>
        </template>
        <UiText
          v-else
          as="p"
          size="sm"
          tone="muted"
        >
          Connect GitHub first to choose or create a private backup repository.
        </UiText>

        <UiText
          v-if="backupError"
          as="p"
          size="sm"
          tone="error"
          role="alert"
        >
          {{ backupError }}
        </UiText>
      </Stack>

      <template #footer>
        <Row
          justify="end"
          fill
        >
          <UiButton
            variant="primary"
            :disabled="backupBusy || (backupMode !== 'local' && !repoValid)"
            data-testid="notes-backup-accept"
            @click="chooseNotesBackup(backupMode !== 'local')"
          >
            {{ backupFace }}
          </UiButton>
        </Row>
      </template>
    </UiModal>
  </Page>
</template>
