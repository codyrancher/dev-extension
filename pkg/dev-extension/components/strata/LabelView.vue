<script setup lang="ts">
/**
 * One label: Strata's LabelDetailView. Its name (saved on Enter or leaving the box), its colour,
 * the label it sits under, and everything filed under it. Mounted once per label, keyed by id.
 *
 * Deleting asks first, which Strata did not: it takes the label off every note and every line,
 * and there is no undo for that.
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
  Section, Stack, UiBanner, UiButton, UiDialog, UiDot, UiInput, UiText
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

async function deleteLabel() {
  confirmDelete.value = false;
  router.push({ name: STRATA_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } });
  await labelsStore.deleteLabel(props.labelId);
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
  <UiText
    v-else-if="!label"
    as="p"
    tone="muted"
    data-testid="strata-label-missing"
  >
    There is no such label. It may have been deleted.
  </UiText>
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
