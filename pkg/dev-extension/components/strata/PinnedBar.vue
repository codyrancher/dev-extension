<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from 'vue';
import { useHostRouter } from '../../strata/router';
import { useNotesStore, useLabelsStore } from '../../strata/stores';
import LabelChip from './LabelChip.vue';
import { LONG_PRESS_MS } from '../../strata/colors';
import {
  DEV_PRODUCT, BLANK_CLUSTER, STRATA_NOTE_ROUTE, STRATA_LABEL_ROUTE
} from '../../config/constants';
import {
  Box, Row, UiChip, UiIcon, UiPopover, UiText
} from '../../ui';

// The pinned notes and labels, in their pinned order. A click opens one; holding one picks it up
// to drag to a new place, and the new order is kept. Kept from Strata as it was.

interface PinnedItem {
  type: 'note' | 'label';
  id: string;
  pin_order: number;
}

const router = useHostRouter();
const notesStore = useNotesStore();
const labelsStore = useLabelsStore();

const held = ref(false);
const dragFrom = ref(-1);
const dropTo = ref(-1);
const pointerX = ref(0);
const pointerY = ref(0);
const grabOffsetX = ref(0);
const grabOffsetY = ref(0);
let holdTimer: ReturnType<typeof setTimeout> | null = null;
let didDrag = false;
let itemRects: DOMRect[] = [];
const itemsEl = ref<HTMLElement | { $el?: HTMLElement } | null>(null);

function itemsDom(): HTMLElement | null {
  const r = itemsEl.value;

  if (!r) {
    return null;
  }

  return '$el' in r ? (r.$el ?? null) : r;
}

const items = computed<PinnedItem[]>(() => {
  const all: PinnedItem[] = [];
  for (const n of notesStore.pinnedNotes) {
    all.push({ type: 'note', id: n.id, pin_order: n.pin_order || 0 });
  }
  for (const l of labelsStore.pinnedLabels) {
    all.push({ type: 'label', id: l.id, pin_order: l.pin_order || 0 });
  }
  all.sort((a, b) => a.pin_order - b.pin_order);
  return all;
});

function getTitle(item: PinnedItem): string {
  if (item.type === 'note') return notesStore.getNoteById(item.id)?.title || 'Untitled';
  return labelsStore.getLabelById(item.id)?.name || '';
}

function getColor(item: PinnedItem): string | undefined {
  if (item.type === 'label') return labelsStore.getLabelById(item.id)?.color;
  return undefined;
}

const previewOrder = computed<PinnedItem[]>(() => {
  if (!held.value || dragFrom.value < 0 || dropTo.value < 0 || dragFrom.value === dropTo.value) {
    return items.value;
  }
  const arr = [...items.value];
  const [moved] = arr.splice(dragFrom.value, 1);
  arr.splice(dropTo.value, 0, moved);
  return arr;
});

const draggedItem = computed(() =>
  dragFrom.value >= 0 ? items.value[dragFrom.value] : null
);

function handleClick(item: PinnedItem) {
  if (didDrag) { didDrag = false; return; }
  router.push({
    name:   item.type === 'note' ? STRATA_NOTE_ROUTE : STRATA_LABEL_ROUTE,
    params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id: item.id },
  });
}

function snapshotRects() {
  const container = itemsDom();
  if (!container) return;
  const els = Array.from(container.children) as HTMLElement[];
  itemRects = els.map(el => el.getBoundingClientRect());
}

function calcDropSlot(x: number): number {
  if (itemRects.length === 0) return 0;
  for (let i = 0; i < itemRects.length; i++) {
    const center = itemRects[i].left + itemRects[i].width / 2;
    if (x < center) return i;
  }
  return itemRects.length - 1;
}

function onPointerDown(e: PointerEvent, idx: number) {
  didDrag = false;
  pointerX.value = e.clientX;
  pointerY.value = e.clientY;
  const target = e.currentTarget as HTMLElement;
  const rect = target.getBoundingClientRect();
  grabOffsetX.value = e.clientX - rect.left - rect.width / 2;
  grabOffsetY.value = e.clientY - rect.top - rect.height / 2;

  clearHold();
  // A press let go of before it counts as a hold is a click: the timer must not outlive it, or
  // it fires later, picks the item up with nobody holding it, and the next click anywhere -
  // on the page the click opened - drops it at the front.
  window.addEventListener('pointerup', clearHold, { once: true });
  window.addEventListener('pointercancel', clearHold, { once: true });
  holdTimer = setTimeout(() => {
    holdTimer = null;
    if (!itemsDom()) {
      return;
    }
    snapshotRects();
    held.value = true;
    dragFrom.value = idx;
    dropTo.value = idx;
    didDrag = true;
    window.addEventListener('pointermove', onWindowMove);
    window.addEventListener('pointerup', onWindowUp);
    window.addEventListener('pointercancel', onWindowCancel);
  }, LONG_PRESS_MS);
}

function clearHold() {
  if (holdTimer) {
    clearTimeout(holdTimer);
    holdTimer = null;
  }
}

/** A drag the browser took away (a scroll, a system gesture) ends where it started. */
function onWindowCancel() {
  dragFrom.value = -1;
  onWindowUp();
}

onBeforeUnmount(() => {
  clearHold();
  window.removeEventListener('pointerup', clearHold);
  window.removeEventListener('pointercancel', clearHold);
  window.removeEventListener('pointermove', onWindowMove);
  window.removeEventListener('pointerup', onWindowUp);
  window.removeEventListener('pointercancel', onWindowCancel);
  held.value = false;
});

function onPointerLeave() {
  if (holdTimer && !held.value) { clearTimeout(holdTimer); holdTimer = null; }
}

function onWindowMove(e: PointerEvent) {
  if (!held.value) return;
  pointerX.value = e.clientX;
  pointerY.value = e.clientY;
  dropTo.value = calcDropSlot(e.clientX);
}

function onWindowUp() {
  window.removeEventListener('pointermove', onWindowMove);
  window.removeEventListener('pointerup', onWindowUp);
  window.removeEventListener('pointercancel', onWindowCancel);
  if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
  if (held.value && dragFrom.value >= 0 && dropTo.value >= 0 && dragFrom.value !== dropTo.value) {
    commitReorder(dragFrom.value, dropTo.value);
  }
  held.value = false;
  dragFrom.value = -1;
  dropTo.value = -1;
}

function commitReorder(from: number, to: number) {
  const arr = [...items.value];
  const [moved] = arr.splice(from, 1);
  arr.splice(to, 0, moved);

  arr.forEach((item, i) => {
    if (item.pin_order === i) {
      return;
    }
    if (item.type === 'note') {
      notesStore.setPinOrder(item.id, i);
    } else {
      labelsStore.setPinOrder(item.id, i);
    }
  });
}

function isGhost(item: PinnedItem): boolean {
  return held.value && !!draggedItem.value &&
    item.id === draggedItem.value.id && item.type === draggedItem.value.type;
}
</script>

<template>
  <Box
    v-if="items.length > 0"
    data-testid="strata-pinned"
  >
    <Row
      ref="itemsEl"
      gap="3"
      align="center"
      wrap
    >
      <template
        v-for="item in previewOrder"
        :key="item.type + '-' + item.id"
      >
        <LabelChip
          v-if="item.type === 'label'"
          :name="getTitle(item)"
          :color="getColor(item)"
          data-testid="strata-pinned-label"
          @click="handleClick(item)"
          @pointerdown="onPointerDown($event, items.indexOf(item))"
          @pointerleave="onPointerLeave"
          @contextmenu.prevent
        />
        <UiChip
          v-else
          size="sm"
          role="link"
          tabindex="0"
          :disabled="isGhost(item)"
          data-testid="strata-pinned-note"
          @click="handleClick(item)"
          @keydown.enter="handleClick(item)"
          @pointerdown="onPointerDown($event, items.indexOf(item))"
          @pointerleave="onPointerLeave"
          @contextmenu.prevent
        >
          <UiIcon
            name="icon-file"
            size="xs"
            tone="muted"
          />
          <UiText
            size="sm"
            weight="medium"
          >
            {{ getTitle(item) }}
          </UiText>
        </UiChip>
      </template>
    </Row>

    <UiPopover
      :open="held && !!draggedItem"
      :anchor="{ x: pointerX - grabOffsetX, y: pointerY - grabOffsetY }"
    >
      <template v-if="draggedItem">
        <LabelChip
          v-if="draggedItem.type === 'label'"
          :name="getTitle(draggedItem)"
          :color="getColor(draggedItem)"
        />
        <UiChip
          v-else
          size="sm"
        >
          <UiIcon
            name="icon-file"
            size="xs"
            tone="muted"
          />
          <UiText
            size="sm"
            weight="medium"
          >
            {{ getTitle(draggedItem) }}
          </UiText>
        </UiChip>
      </template>
    </UiPopover>
  </Box>
</template>
