<script setup lang="ts">
/**
 * The labels on something, and a way to add one: a note's labels, a line's, a label's parent.
 *
 * The chips are what is chosen; + opens a box that filters every label as you type, and Enter
 * either picks the one that matches or makes a new one in a colour no label has yet.
 */
import { computed, nextTick, ref } from 'vue';
import { useLabelsStore } from '../../strata/stores';
import { randomLabelColor } from '../../strata/colors';
import LabelChip from './LabelChip.vue';
import {
  Box, Row, Spacer, Stack, UiDot, UiIcon, UiIconButton, UiInput, UiText
} from '../../ui';

const props = defineProps<{
  selectedIds: string[];
  placeholder?: string;
  /** Where the menu opens; `inline` puts it in the flow, for a sheet that grows to hold it. */
  direction?: 'up' | 'down' | 'inline';
  /** Open with the box showing, for a picker that is nothing else (the line popover). */
  autofocus?: boolean;
}>();

const emit = defineEmits<{ (e: 'toggle', labelId: string): void }>();

const labelsStore = useLabelsStore();
const query = ref('');
const focused = ref(false);
const showInput = ref(!!props.autofocus);
const inputEl = ref<{ focus?: () => void } | null>(null);
const addEl = ref<{ $el?: HTMLElement } | null>(null);
let leaving: ReturnType<typeof setTimeout> | undefined;
const active = ref(-1);

if (props.autofocus) {
  nextTick(() => inputEl.value?.focus?.());
}

function openInput() {
  showInput.value = true;
  nextTick(() => inputEl.value?.focus?.());
}

const filteredLabels = computed(() => {
  const q = query.value.toLowerCase().trim();

  return q ? labelsStore.labels.filter((l) => l.name.toLowerCase().includes(q)) : labelsStore.labels;
});

const exactMatch = computed(() => {
  const q = query.value.toLowerCase().trim();

  return !q || labelsStore.labels.some((l) => l.name.toLowerCase() === q);
});

async function handleEnter() {
  if (active.value >= 0 && filteredLabels.value[active.value]) {
    selectLabel(filteredLabels.value[active.value].id);

    return;
  }
  const q = query.value.trim();

  if (!q) {
    return;
  }
  const existing = labelsStore.labels.find((l) => l.name.toLowerCase() === q.toLowerCase());

  if (existing) {
    emit('toggle', existing.id);
    query.value = '';

    return;
  }
  // Before the label is made: a second Enter meanwhile would find it, and take it off again.
  query.value = '';
  const label = await labelsStore.createLabel({ name: q, color: randomLabelColor(labelsStore.labels.map((l) => l.color)) });

  emit('toggle', label.id);
}

function selectLabel(id: string) {
  emit('toggle', id);
  query.value = '';
  active.value = -1;
}

function move(step: number) {
  const n = filteredLabels.value.length;

  if (n) {
    active.value = (active.value + step + n) % n;
  }
}

function handleFocus() {
  clearTimeout(leaving);
  focused.value = true;
}

/** Escape puts the box away, and the keyboard back on what opened it. */
function handleEscape() {
  if (!props.autofocus) {
    showInput.value = false;
    nextTick(() => addEl.value?.$el?.focus());
  }
}

function handleBlur() {
  clearTimeout(leaving);
  leaving = setTimeout(() => {
    focused.value = false;
    if (!props.autofocus) {
      showInput.value = false;
    }
    query.value = '';
    active.value = -1;
  }, 150);
}
</script>

<template>
  <Row
    gap="3"
    align="center"
    wrap
    data-testid="strata-label-search"
  >
    <LabelChip
      v-for="id in selectedIds"
      :key="id"
      :name="labelsStore.getLabelById(id)?.name || ''"
      :color="labelsStore.getLabelById(id)?.color"
      removable
      @remove="emit('toggle', id)"
    />
    <UiIconButton
      v-if="!showInput"
      ref="addEl"
      icon="icon-plus"
      size="sm"
      :aria-label="placeholder || 'Add label'"
      data-testid="strata-label-add"
      @click="openInput"
    />
    <Stack
      v-else
      gap="2"
      fill
    >
      <UiInput
        ref="inputEl"
        v-model="query"
        type="text"
        :placeholder="placeholder || 'Add label...'"
        data-testid="strata-label-input"
        @focusin="handleFocus"
        @focusout="handleBlur"
        @update:model-value="active = -1"
        @keydown.enter.prevent="handleEnter"
        @keydown.down.prevent="move(1)"
        @keydown.up.prevent="move(-1)"
        @keydown.escape="handleEscape"
      />
      <Box
        v-if="focused && (filteredLabels.length > 0 || !exactMatch)"
        bordered
        radius="ctl"
        tone="surface"
        pad="1"
        scroll="y"
        role="listbox"
        data-testid="strata-label-menu"
      >
        <Stack gap="1">
          <Box
            v-if="!exactMatch && query.trim()"
            pad="2"
            radius="xs"
            role="option"
            data-testid="strata-label-create"
            @mousedown.prevent="handleEnter"
          >
            <Row
              gap="1"
              align="center"
            >
              <UiText
                size="sm"
                tone="accent"
              >
                Create "
              </UiText>
              <UiText
                as="strong"
                size="sm"
                weight="bold"
                tone="accent"
              >
                {{ query.trim() }}
              </UiText>
              <UiText
                size="sm"
                tone="accent"
              >
                "
              </UiText>
            </Row>
          </Box>
          <Box
            v-for="(label, i) in filteredLabels"
            :key="label.id"
            pad="2"
            radius="xs"
            :tone="i === active ? 'sunk' : 'transparent'"
            role="option"
            :aria-selected="selectedIds.includes(label.id)"
            data-testid="strata-label-option"
            @mousedown.prevent="selectLabel(label.id)"
          >
            <Row
              gap="3"
              align="center"
            >
              <UiDot :color="label.color" />
              <UiText
                size="md"
                truncate
              >
                {{ label.name }}
              </UiText>
              <Spacer />
              <UiIcon
                v-if="selectedIds.includes(label.id)"
                name="icon-checkmark"
                size="sm"
                tone="accent"
              />
            </Row>
          </Box>
        </Stack>
      </Box>
    </Stack>
  </Row>
</template>
