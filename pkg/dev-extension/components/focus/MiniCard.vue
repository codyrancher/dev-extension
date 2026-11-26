<script setup lang="ts">
/**
 * A card, small.
 *
 * Two places want one and they want it for the same reason: the card gallery, where you are
 * judging what a kind of work will look like, and the pinned rail, where you have taken a card
 * out of the deck and want to know it is still there. In both, a drawing of a card that has to
 * be kept in step with the card is wrong within a month - so this is the real component, laid
 * out at the size it lays itself out for, and scaled into whatever room it is given.
 *
 * `blur` is what makes it honest in the rail. A pinned card is a card you are not reading: its
 * detail is stale the moment it is parked, and keeping it true would mean re-reading the pull
 * request to redraw something 102px tall. So it is blurred - the shape of the card, its hue and
 * its weight, with none of the words claiming to be current.
 *
 * It carried its title and what it wanted, unblurred, over the top. They are gone: at this size
 * a line of text is a grey smear with a serif on it, and the card's own colour and shape say
 * which one it is faster than four words do. The name is on the button's title for anyone who
 * wants it spelled out.
 */
import {
  onBeforeUnmount, onMounted, ref
} from 'vue';
import FocusCard from './FocusCard.vue';
import type { FocusTask } from '../../focus';
import { Box } from '../../ui';

defineProps<{
  task: FocusTask;
  /** Blur the card behind the labels, for a miniature nobody is meant to read. */
  blur?: boolean;
}>();

/**
 * The size the card is drawn at before it is shrunk.
 *
 * A card clamps its type against the viewport and lays its footer out as a row of full-size
 * buttons, so a miniature has to be that card at that width - draw it at 200px and it is not a
 * small card, it is a different card.
 */
const DRAWN = { w: 840, h: 520 };

const frame = ref<HTMLElement | { $el?: HTMLElement } | null>(null);

function frameDom(): HTMLElement | null {
  const v = frame.value;

  return v && '$el' in v ? (v.$el ?? null) : (v as HTMLElement | null);
}

/** The scale, measured: this sits in a 345px grid cell in one place and a 180px rail in another. */
function fit() {
  const el = frameDom();

  if (el) {
    el.style.setProperty('--mini-scale', String(el.clientWidth / DRAWN.w));
  }
}

let watching: ResizeObserver | null = null;

onMounted(() => {
  fit();
  watching = new ResizeObserver(fit);
  const el = frameDom();

  if (el) {
    watching.observe(el);
  }
});

onBeforeUnmount(() => watching?.disconnect());
</script>

<template>
  <Box ref="frame" tone="sunk" bordered radius="card">
    <Box inert>
      <FocusCard :task="task" />
    </Box>
  </Box>
</template>
