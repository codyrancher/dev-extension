<script setup lang="ts">
/**
 * One card's body, in more than one view of the same subject.
 *
 * A tab strip and nothing else: it owns which tab is on and draws the panes it is handed, and
 * knows nothing about what is in them. That is what makes it usable from any card - it is in
 * `CARD_COMPONENTS`, so a card module's template can ask for it by name the way it asks for
 * `CardSurface`.
 *
 * What it does *not* do is keep its own state across cards. The deck reuses one component per
 * position as it turns, so a tab index living here would follow you onto the next card and show
 * its second tab first. `key` is the card's id where this is used; the selection resets with it.
 *
 * Panes are slots rather than components, so a tab can be anything - a surface, a summary, a
 * sentence - and a card that has nothing for a tab leaves it out of `tabs` rather than passing
 * an empty one. See `review-pass`, which drops Issue when the pull request names none.
 */
import { ref, computed, watch } from 'vue';
import {
  Stack, UiTab, UiTabs,
} from '../../ui';

export interface CardTab {
  /** Matches the slot name. */
  id: string;
  label: string;
  /** Shown beside the label when there is a number worth knowing - findings, comments. */
  count?: number | null;
}

const props = withDefaults(defineProps<{
  tabs: CardTab[];
  /** Which one opens. Falls back to the first, which is the card's own subject. */
  start?: string;
}>(), { start: '' });

const emit = defineEmits<{ (e: 'show', id: string): void }>();

const on = ref(props.start || props.tabs[0]?.id || '');

watch(() => props.tabs.map((tab) => tab.id).join(','), () => {
  if (!props.tabs.some((tab) => tab.id === on.value)) {
    on.value = props.tabs[0]?.id || '';
  }
});

const shown = computed(() => on.value);

function show(id: string) {
  on.value = id;
  emit('show', id);
}

defineExpose({ show, shown });
</script>

<template>
  <Stack
    gap="3"
    fill
  >
    <UiTabs
      :model-value="shown"
      @update:model-value="show($event)"
    >
      <UiTab
        v-for="(tab, idx) in tabs"
        :id="`tab-${ tab.id }`"
        :key="tab.id"
        :name="tab.id"
        :label="tab.count != null ? `${ tab.label } ${ tab.count }` : tab.label"
        :weight="tabs.length - idx"
      >
        <slot :name="tab.id" />
      </UiTab>
    </UiTabs>
  </Stack>
</template>
