<script setup lang="ts">
/** "Note deleted · Undo" for five seconds after a delete; Undo brings the note back and opens it. */
import { ref, watch, onBeforeUnmount } from 'vue';
import { useHostRouter } from '../../strata/router';
import { useNotesStore } from '../../strata/stores';
import { DEV_PRODUCT, BLANK_CLUSTER, STRATA_NOTE_ROUTE } from '../../config/constants';
import {
  Row, UiButton, UiIconButton, UiText, UiToast
} from '../../ui';

const router = useHostRouter();
const notesStore = useNotesStore();
const show = ref(false);
let timer: ReturnType<typeof setTimeout>;

watch(() => notesStore.lastDeletedNoteId, (id) => {
  clearTimeout(timer);
  show.value = !!id;
  if (id) {
    timer = setTimeout(() => {
      show.value = false;
      notesStore.lastDeletedNoteId = null;
    }, 5000);
  }
}, { immediate: true });

onBeforeUnmount(() => clearTimeout(timer));

async function undo() {
  const id = notesStore.lastDeletedNoteId;

  if (!id) {
    return;
  }
  clearTimeout(timer);
  show.value = false;
  notesStore.lastDeletedNoteId = null;
  await notesStore.restoreNote(id);
  router.push({ name: STRATA_NOTE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id } });
}

function dismiss() {
  clearTimeout(timer);
  show.value = false;
  notesStore.lastDeletedNoteId = null;
}
</script>

<template>
  <Teleport to="body">
    <Transition name="strata-toast">
      <UiToast
        v-if="show"
        role="status"
        data-testid="strata-undo-toast"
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
