<script setup lang="ts">
/**
 * Search, and the label filters it grows.
 *
 * Typing searches after 300 ms. Labels whose names match appear as chips under the box: the chip
 * opens the label, its dot cycles that label through include, exclude and off. "Unlabeled" is
 * offered when the query looks like it, and "labels" lists every label. What is filtering the
 * list is shown on a line of its own, each removable.
 *
 * And what was searched for can be made, which Strata could not do: a query that is not already a
 * note's title offers a new note with it as the title, and one that is not already a label's name
 * offers a new label by that name. Searching for a thing and finding it missing is exactly when
 * one wants to write it down.
 */
import { computed, ref, watch } from 'vue';
import { useHostRouter } from '../../strata/router';
import { useLabelsStore, useNotesStore } from '../../strata/stores';
import { randomLabelColor } from '../../strata/colors';
import LabelChip from './LabelChip.vue';
import {
  DEV_PRODUCT, BLANK_CLUSTER, STRATA_LABEL_ROUTE, STRATA_NOTE_ROUTE
} from '../../config/constants';
import {
  Row, Stack, UiButton, UiChip, UiIconButton, UiInput, UiText
} from '../../ui';

const router = useHostRouter();
const notesStore = useNotesStore();
const labelsStore = useLabelsStore();

let debounceTimer: ReturnType<typeof setTimeout>;

watch(() => notesStore.searchQuery, () => {
  clearTimeout(debounceTimer);
  notesStore.searchPending = true;
  debounceTimer = setTimeout(() => notesStore.search(), 300);
});

const matchingLabels = computed(() => {
  const q = notesStore.searchQuery.toLowerCase().trim();

  if (!q) {
    return [];
  }
  if (q === 'labels') {
    return labelsStore.labels;
  }

  return labelsStore.labels.filter((l) => l.name.toLowerCase().includes(q));
});

const showUnlabeledOption = computed(() => {
  const q = notesStore.searchQuery.toLowerCase().trim();

  return !!q && ('unlabeled'.includes(q) || 'no label'.includes(q) || q === 'labels');
});

const hasActiveFilters = computed(() => notesStore.includeLabels.size > 0 || notesStore.excludeLabels.size > 0 || notesStore.filterUnlabeled);

function state(name: string) {
  return notesStore.getLabelFilterState(name);
}

function openLabel(id: string) {
  router.push({ name: STRATA_LABEL_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id } });
}

/** The query as a name: what was typed, trimmed, or '' for the words the box already means something by. */
const asName = computed(() => {
  const q = notesStore.searchQuery.trim();

  return ['labels', 'unlabeled', 'no label'].includes(q.toLowerCase()) ? '' : q;
});

const canMakeNote = computed(() => !!asName.value && !notesStore.all.some((n) => n.title.trim().toLowerCase() === asName.value.toLowerCase()));
const canMakeLabel = computed(() => !!asName.value && !labelsStore.labels.some((l) => l.name.toLowerCase() === asName.value.toLowerCase()));
const making = ref(false);

async function makeNote() {
  if (making.value) {
    return;
  }
  making.value = true;
  try {
    const note = await notesStore.createNote({ title: asName.value });

    router.push({ name: STRATA_NOTE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id: note.id } });
  } finally {
    making.value = false;
  }
}

async function makeLabel() {
  if (making.value) {
    return;
  }
  making.value = true;
  try {
    const label = await labelsStore.createLabel({ name: asName.value, color: randomLabelColor(labelsStore.labels.map((l) => l.color)) });

    openLabel(label.id);
  } finally {
    making.value = false;
  }
}
</script>

<template>
  <Stack gap="4">
    <Row
      gap="2"
      align="center"
    >
      <UiInput
        v-model="notesStore.searchQuery"
        type="search"
        icon="icon-search"
        placeholder="Search notes and labels..."
        aria-label="Search notes and labels"
        data-testid="strata-search"
      />
      <UiIconButton
        v-if="notesStore.searchQuery || notesStore.searchLabels"
        icon="icon-close"
        size="sm"
        aria-label="Clear search"
        data-testid="strata-search-clear"
        @click="notesStore.clearFilters()"
      />
    </Row>

    <Row
      v-if="matchingLabels.length > 0 || showUnlabeledOption"
      gap="3"
      align="center"
      wrap
      data-testid="strata-search-labels"
    >
      <LabelChip
        v-if="showUnlabeledOption"
        name="Unlabeled"
        :variant="notesStore.filterUnlabeled ? 'include' : 'unlabeled'"
        data-testid="strata-unlabeled"
        @click="notesStore.toggleUnlabeled()"
      />
      <LabelChip
        v-for="label in matchingLabels"
        :key="label.id"
        :name="label.name"
        :color="label.color"
        :variant="state(label.name) === 'none' ? 'default' : state(label.name)"
        @click="openLabel(label.id)"
      >
        <template #after>
          <UiChip
            size="xs"
            :selected="state(label.name) !== 'none'"
            :tone="state(label.name) === 'include' ? 'done' : state(label.name) === 'exclude' ? 'error' : 'default'"
            :title="state(label.name) === 'include' ? 'Exclude it' : state(label.name) === 'exclude' ? 'Stop filtering on it' : 'Only notes with it'"
            data-testid="strata-filter-toggle"
            @click.stop="notesStore.toggleLabelFilter(label.name)"
          >
            <template v-if="state(label.name) === 'include'">&#10003;</template>
            <template v-else-if="state(label.name) === 'exclude'">&minus;</template>
            <template v-else>&#9679;</template>
          </UiChip>
        </template>
      </LabelChip>
    </Row>

    <Row
      v-if="canMakeNote || canMakeLabel"
      gap="3"
      align="center"
      wrap
      data-testid="strata-search-make"
    >
      <UiButton
        v-if="canMakeNote"
        variant="secondary"
        size="small"
        left-icon="icon-plus"
        :disabled="making"
        data-testid="strata-make-note"
        @click="makeNote"
      >
        New note “{{ asName }}”
      </UiButton>
      <UiButton
        v-if="canMakeLabel"
        variant="secondary"
        size="small"
        left-icon="icon-plus"
        :disabled="making"
        data-testid="strata-make-label"
        @click="makeLabel"
      >
        New label “{{ asName }}”
      </UiButton>
    </Row>

    <Row
      v-if="hasActiveFilters"
      gap="3"
      align="center"
      wrap
      data-testid="strata-active-filters"
    >
      <UiText
        size="sm"
        tone="muted"
      >
        Filtering:
      </UiText>
      <LabelChip
        v-if="notesStore.filterUnlabeled"
        name="Unlabeled"
        variant="unlabeled"
        removable
        @remove="notesStore.toggleUnlabeled()"
      />
      <LabelChip
        v-for="name in [...notesStore.includeLabels]"
        :key="'inc-' + name"
        :name="name"
        variant="include"
        removable
        @remove="notesStore.removeLabelFilter(name)"
      />
      <LabelChip
        v-for="name in [...notesStore.excludeLabels]"
        :key="'exc-' + name"
        :name="name"
        variant="exclude"
        removable
        @remove="notesStore.removeLabelFilter(name)"
      />
    </Row>
  </Stack>
</template>
