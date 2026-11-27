<script setup lang="ts">
/**
 * "Note deleted · Undo" after a delete; Undo brings the note back and opens it. How long it stays is UiToast's (six
 * seconds, paused while the pointer or focus is on it, so Undo can be reached), and it says when it closed.
 */
import { ref, watch } from 'vue';
import { useHostRouter } from '../../strata/router';
import { useNotesStore } from '../../strata/stores';
import { DEV_PRODUCT, BLANK_CLUSTER, STRATA_NOTE_ROUTE } from '../../config/constants';
import {
  Row, UiButton, UiIconButton, UiText, UiToast
} from '../../ui';

const router = useHostRouter();
const notesStore = useNotesStore();
const show = ref(false);

watch(() => notesStore.lastDeletedNoteId, (id) => {
  show.value = !!id;
}, { immediate: true });

/** UiToast's own six seconds ran out. */
function expired() {
  show.value = false;
  notesStore.lastDeletedNoteId = null;
}

async function undo() {
  const id = notesStore.lastDeletedNoteId;

  if (!id) {
    return;
  }
  show.value = false;
  notesStore.lastDeletedNoteId = null;
  await notesStore.restoreNote(id);
  router.push({ name: STRATA_NOTE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id } });
}

function dismiss() {
  show.value = false;
  notesStore.lastDeletedNoteId = null;
}
</script>

<template>
  <Teleport to="body">
    <Transition name="strata-toast">
      <UiToast
        v-if="show"
        :key="notesStore.lastDeletedNoteId || ''"
        data-testid="strata-undo-toast"
        @close="expired"
      >
        <Row
          gap="4"
          align="center"
        >
          <UiText size="md">
            Note deleted
          </UiText>
          <UiButton
            variant="link"
            size="small"
            data-testid="strata-undo"
            @click="undo"
          >
            Undo
          </UiButton>
          <UiIconButton
            icon="icon-close"
            size="sm"
            aria-label="Dismiss"
            @click="dismiss"
          />
        </Row>
      </UiToast>
    </Transition>
  </Teleport>
</template>
