<script setup lang="ts">
/**
 * One label: Strata's LabelDetailView. Its name (saved on Enter or leaving the box), its colour,
 * the label it sits under, and everything filed under it. Mounted once per label, keyed by id.
 *
 * Deleting asks first, which Strata did not: it takes the label off every note and every line,
 * and there is no undo for that.
 *
 * A label that is not among this person's (another person's is theirs alone, or it is gone) is "You can't open this
 * label", with the note state's words and its one way on (P2.13 part 2, design review R2-S4).
 */
import { ref, onMounted, computed, watch } from 'vue';
import { useHostRouter } from '../../strata/router';
import { useLabelsStore, loadStrata, strataProblem } from '../../strata/stores';
import LabelSearchInput from './LabelSearchInput.vue';
import ColorPicker from './ColorPicker.vue';
import TitleBar from './TitleBar.vue';
import LabelContentsTree from './LabelContentsTree.vue';
import { DEV_PRODUCT, BLANK_CLUSTER, STRATA_ROUTE } from '../../config/constants';
import {
  Section, Stack, UiBanner, UiButton, UiDialog, UiDot, UiEmptyState, UiInput, UiSplitButton, UiText
} from '../../ui';

const props = defineProps<{ labelId: string }>();
const router = useHostRouter();
const labelsStore = useLabelsStore();

const editName = ref('');
const loaded = ref(false);
const confirmDelete = ref(false);
const nameEl = ref<{ $el?: HTMLElement } | null>(null);

const label = computed(() => labelsStore.getLabelById(props.labelId));
const parentLabelIds = computed(() => (label.value?.parent_id ? [label.value.parent_id] : []));

onMounted(async() => {
  await loadStrata(true);
  editName.value = label.value?.name || '';
  loaded.value = true;
});

// A rename from elsewhere shows here, unless this box is being typed in.
watch(() => label.value?.name, (name) => {
  const inputDom = nameEl.value?.$el?.querySelector('input') ?? nameEl.value;

  if (name !== undefined && document.activeElement !== inputDom) {
    editName.value = name;
  }
});

async function saveName() {
  const name = editName.value.trim();

  if (!name) {
    editName.value = label.value?.name || '';

    return;
  }
  if (name !== label.value?.name) {
    await labelsStore.updateLabel(props.labelId, { name });
  }
}

async function setColor(color: string) {
  await labelsStore.updateLabel(props.labelId, { color });
}

async function toggleParentLabel(labelId: string) {
  if (labelId === props.labelId) {
    strataProblem.value = 'A label cannot sit under itself.';

    return;
  }
  await labelsStore.updateLabel(props.labelId, { parent_id: label.value?.parent_id === labelId ? null : labelId });
}

const listTo = { name: STRATA_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };

async function deleteLabel() {
  confirmDelete.value = false;
  router.push(listTo);
  await labelsStore.deleteLabel(props.labelId);
}

/** The one way on from a label this person can't open. */
function goToNotes() {
  router.push(listTo);
}
</script>

<template>
  <UiText
    v-if="!loaded"
    as="p"
    tone="muted"
  >
    Opening the label…
  </UiText>
  <Stack
    v-else-if="!labelsStore.loaded"
    gap="3"
    align="start"
    data-testid="strata-label-unreadable"
  >
    <UiText as="p">
      The labels could not be read.
    </UiText>
    <UiButton
      variant="secondary"
      size="small"
      @click="loadStrata(true)"
    >
      Try again
    </UiButton>
  </Stack>
  <UiEmptyState
    v-else-if="!label"
    icon="icon-tag-alt"
    title="You can't open this label"
    description="It isn't here, or it isn't yours."
    fill
    data-testid="strata-label-cant-open"
  >
    <template #actions>
      <UiSplitButton
        variant="primary"
        :options="[{ id: 'notes', label: 'Go to your notes', icon: 'icon-file' }]"
        label="Go to your notes"
        testid="strata-label-cant-open-go"
        @pick="goToNotes"
      >
        Go to your notes
      </UiSplitButton>
    </template>
  </UiEmptyState>
  <Stack
    v-else
    gap="5"
    data-testid="strata-label"
  >
    <TitleBar
      :pinned="!!label.pinned"
      delete-title="Delete label"
      @toggle-pin="labelsStore.togglePin(labelId)"
      @delete="confirmDelete = true"
    >
      <template #leading>
        <UiDot
          :color="label.color"
          size="lg"
        />
      </template>
      <UiInput
        ref="nameEl"
        v-model="editName"
        type="text"
        aria-label="Label name"
        data-testid="strata-label-name"
        @focusout="saveName"
        @keydown.enter="($event.target as HTMLInputElement)?.blur?.()"
      />
    </TitleBar>

    <UiBanner
      v-if="strataProblem"
      color="error"
      :label="strataProblem"
      role="alert"
    />

    <Section
      variant="label"
      level="4"
      title="Colour"
    >
      <ColorPicker
        :model-value="label.color"
        @update:model-value="setColor"
      />
    </Section>

    <Section
      variant="label"
      level="4"
      title="Label this label"
    >
      <LabelSearchInput
        :selected-ids="parentLabelIds"
        placeholder="Add parent label..."
        @toggle="toggleParentLabel"
      />
    </Section>

    <Section
      variant="label"
      level="4"
      title="Contents"
    >
      <LabelContentsTree :label-id="labelId" />
    </Section>

    <UiDialog
      v-if="confirmDelete"
      :title="`Delete ${ label.name }?`"
      message="It comes off every note and every line it is on. This cannot be undone."
      confirm-label="Delete"
      danger
      @confirm="deleteLabel"
      @cancel="confirmDelete = false"
    />
  </Stack>
</template>
