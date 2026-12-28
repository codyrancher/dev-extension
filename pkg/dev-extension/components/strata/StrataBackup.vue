<script setup lang="ts">
/**
 * Where the notes are backed up, and when they last were: dev-api writes them to a private GitHub
 * repository once a day when something changed (strata-backup.mjs). Back up now runs it at once.
 * With no repository chosen, or the notes kept on this Rancher only, it says so and offers the choice
 * (strata/backup-view.mjs, W3), never a repository nobody chose.
 */
import { computed, onMounted, ref } from 'vue';
import { api } from '../../strata/api';
import type { BackupState } from '../../strata/api';
import { strataBackupView, strataBackupPreview } from '../../strata/backup-view.mjs';
import { agoCompact } from '../../time-format.mjs';
import {
  Row, UiButton, UiCode, UiIcon, UiLink, UiText
} from '../../ui';

const props = defineProps<{ choice?: string }>();
const emit = defineEmits<{ (e: 'configure'): void }>();

const state = ref<BackupState | null>(null);
const busy = ref(false);
/** What dev-api said of a backup that could not be started, and whether where the notes go could not be read at all. */
const failed = ref('');
const unread = ref(false);

function ago(iso?: string): string {
  return agoCompact(iso, Date.now(), { floor: true, afterDay: (at: number) => new Date(at).toLocaleDateString() });
}

async function read() {
  try {
    state.value = strataBackupPreview(window.location.search, await api.getBackup());
    unread.value = false;
  } catch {
    unread.value = true;
  }
}

async function backUp() {
  busy.value = true;
  try {
    state.value = await api.backupNow();
    failed.value = '';
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    failed.value = e?.message || String(e);
  } finally {
    busy.value = false;
  }
}

onMounted(read);

const view = computed(() => strataBackupView(state.value, props.choice || ''));
const repoUrl = computed(() => (state.value?.repo ? `https://github.com/${ state.value.repo }` : ''));
const commitUrl = computed(() => (repoUrl.value && state.value?.commit ? `${ repoUrl.value }/commit/${ state.value.commit }` : ''));
</script>

<template>
  <Row
    v-if="state || unread"
    gap="3"
    align="baseline"
    data-testid="strata-backup"
  >
    <UiIcon
      name="icon-backup"
      size="sm"
      tone="muted"
    />
    <Row
      gap="3"
      align="baseline"
      wrap
    >
      <UiText
        v-if="busy || state?.running"
        size="sm"
        tone="muted"
      >
        Backing up…
      </UiText>
      <UiText
        v-else-if="failed"
        size="sm"
        tone="error"
      >
        The backup did not start: {{ failed }}
      </UiText>
      <UiText
        v-else-if="!state"
        size="sm"
        tone="muted"
      >
        Where your notes are backed up could not be read.
      </UiText>
      <UiText
        v-else-if="state?.result === 'failed'"
        size="sm"
        tone="error"
        data-testid="strata-backup-error"
      >
        The last backup, {{ ago(state.checkedAt) }}, failed: {{ state.error }}
      </UiText>
      <UiText
        v-else-if="view.mode === 'local'"
        size="sm"
        tone="muted"
        data-testid="strata-backup-local"
      >
        Kept on this Rancher only, with no backup.
      </UiText>
      <UiText
        v-else-if="view.mode === 'unset'"
        size="sm"
        tone="muted"
        data-testid="strata-backup-unset"
      >
        Not backed up: your notes are kept on this Rancher until you choose a private GitHub repository for them.
      </UiText>
      <UiText
        v-else-if="state?.backedUpAt"
        size="sm"
        tone="muted"
      >
        Backed up daily, when anything changed, to
        <UiLink
          :href="repoUrl"
          external
        >
          {{ state.repo }}
        </UiLink>.
        Last <UiLink
          v-if="commitUrl"
          :href="commitUrl"
          external
          :title="state.commit"
        >
          backup {{ ago(state.backedUpAt) }}
        </UiLink><template v-else>backup {{ ago(state.backedUpAt) }}</template><template v-if="state.result === 'unchanged'">; checked {{ ago(state.checkedAt) }}, nothing new</template>.
      </UiText>
      <UiText
        v-else-if="state?.result === 'empty'"
        size="sm"
        tone="muted"
      >
        Backed up daily to <UiCode>{{ state.repo || 'your-login/strata' }}</UiCode>, a private GitHub repository, once there is a note.
      </UiText>
      <UiText
        v-else
        size="sm"
        tone="muted"
      >
        Backed up daily to <UiCode>{{ state?.repo || 'your-login/strata' }}</UiCode>, a private GitHub repository. Not yet backed up.
      </UiText>
      <UiButton
        v-if="view.mode === 'github'"
        variant="link"
        size="small"
        :disabled="busy || state?.running"
        data-testid="strata-backup-now"
        @click="backUp"
      >
        Back up now
      </UiButton>
      <!-- Until it is read, a repository may well be chosen already. -->
      <UiButton
        v-if="!state"
        variant="link"
        size="small"
        @click="read"
      >
        Try again
      </UiButton>
      <UiButton
        v-else
        variant="link"
        size="small"
        :disabled="busy || state?.running"
        data-testid="strata-backup-configure"
        @click="emit('configure')"
      >
        {{ view.mode === 'github' ? 'Change repo' : 'Choose a repository' }}
      </UiButton>
    </Row>
  </Row>
</template>
