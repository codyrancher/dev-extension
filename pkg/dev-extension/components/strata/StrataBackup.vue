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
import {
  Row, UiButton, UiCode, UiIcon, UiLink, UiText
} from '../../ui';

const props = defineProps<{ choice?: string }>();
const emit = defineEmits<{ (e: 'configure'): void }>();

const state = ref<BackupState | null>(null);
const busy = ref(false);
const failed = ref('');

function ago(iso?: string): string {
  const at = Date.parse(iso || '');

  if (!at) {
    return '';
  }
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));

  if (s < 60) {
    return 'just now';
  }
  if (s < 3600) {
    return `${ Math.floor(s / 60) }m ago`;
  }
  if (s < 86400) {
    return `${ Math.floor(s / 3600) }h ago`;
  }

  return new Date(at).toLocaleDateString();
}

async function read() {
  try {
    state.value = strataBackupPreview(window.location.search, await api.getBackup());
    failed.value = '';
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    failed.value = e?.message || String(e);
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
    v-if="state || failed"
    gap="3"
    align="baseline"
    wrap
    data-testid="strata-backup"
  >
    <UiIcon
      name="icon-backup"
      size="sm"
      tone="muted"
    />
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
      The backup could not be reached: {{ failed }}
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
    <UiButton
      variant="link"
      size="small"
      :disabled="busy || state?.running"
      data-testid="strata-backup-configure"
      @click="emit('configure')"
    >
      {{ view.mode === 'github' ? 'Change repo' : 'Choose a repository' }}
    </UiButton>
  </Row>
</template>
