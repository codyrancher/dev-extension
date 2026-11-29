<script setup lang="ts">
/**
 * What was recorded, as pictures rather than as a count.
 *
 * It was a pill reading `8 recordings`, and it was pressed to find out what the eight were. The
 * few that say the most are drawn here instead - the fix working, the bug it fixes, see `mediaOf`
 * for how they are chosen - each one a press away from itself at full size, and the rest are
 * behind `Show all`, which opens the viewer on its grid.
 *
 * A thumbnail is a still. Nothing plays on a card: see MediaViewer for why a row of players is a
 * row of things making noise about where you have not looked.
 */
import { computed } from 'vue';
import type { CardMedia } from '../../focus-artifacts';
import AppIcon from '../icons/AppIcon.vue';
import { firstFrame, still } from '../media/media';
import {
  Card, Row, UiChip, UiText,
} from '../../ui';

const props = defineProps<{ items: CardMedia[] }>();

/** `start` is the place in `items` of the one that was pressed; none means all of them. */
const emit = defineEmits<{ (e: 'open', start?: number): void }>();

/** How many are drawn. Four 16:10 stills at the row's height is about a third of a card's width. */
const MOST = 4;

/**
 * The ones to draw, each with its place in `items` so the viewer opens on the one pressed.
 *
 * The chosen ones in the order they were chosen, where anything was chosen. A set nobody ranked -
 * what a reviewer hung on one comment - is taken from the front: it was all attached on purpose.
 */
const shown = computed(() => {
  const pictures = props.items.map((item, at) => ({ item, at })).filter(({ item }) => item.kind !== 'text');
  const chosen = pictures.filter(({ item }) => item.featured).sort((a, b) => (a.item.featured || 0) - (b.item.featured || 0));
  // Ranked, if anything carries a place at all - 0 is "not on the card" - and then only the chosen.
  const ranked = pictures.some(({ item }) => item.featured !== undefined);

  return (ranked ? chosen : pictures).slice(0, MOST);
});

const KIND = { image: 'Screenshot', video: 'Recording', text: 'File' } as const;
</script>

<template>
  <Row gap="2" align="center">
    <!--
      One line of them, and the ones that do not fit are not drawn at all rather than cut in
      half: the box wraps, is one thumbnail tall, and hides what wrapped.
    -->
    <Row v-if="shown.length" gap="2" align="center">
      <Card
        v-for="{ item, at } in shown"
        :key="item.src"
        as="button"
        type="button"
        interactive
        pad="1"
        gap="1"
        :title="`${ KIND[item.kind] }: ${ item.caption || item.label }`"
        @click="emit('open', at)"
      >
        <component
          :is="'video'"
          v-if="item.kind === 'video'"
          :src="firstFrame(item.src)"
          preload="metadata"
          muted
          playsinline
          @loadedmetadata="still"
        />
        <component
          :is="'img'"
          v-else
          :src="item.src"
          :alt="item.caption || item.label"
          loading="lazy"
        />
        <Row v-if="item.kind === 'video' || item.badge || item.dir" gap="1" align="center">
          <AppIcon v-if="item.kind === 'video'" name="play" :size="10" />
          <!-- What it was recorded for, which is the directory it was written into. -->
          <UiText v-if="item.badge || item.dir" size="xs" mono truncate>{{ item.badge || item.dir }}</UiText>
        </Row>
      </Card>
    </Row>

    <UiChip
      v-if="items.length > shown.length"
      size="xs"
      :title="`Look through all ${ items.length }: ${ items.map((item) => item.label).join(', ') }`"
      @click="emit('open')"
    >
      <AppIcon name="grid" :size="11" />
      Show all {{ items.length }}
    </UiChip>
  </Row>
</template>
