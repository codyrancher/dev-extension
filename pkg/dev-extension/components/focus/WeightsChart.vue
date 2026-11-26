<script setup lang="ts">
/**
 * What decides the order, as something to look at rather than a list of numbers.
 *
 * Twenty-four rules with a slider each is a form, and a form does not answer the question
 * somebody opens this with - which is never "what is rule 14 worth" but "why is *that* at the
 * top, and what happens to the order if I care less about it". So:
 *
 *   - the rules are **banded** by what their score means (cannot move without you, waiting on
 *     you, yours to finish, background). The bands are the thing the numbers were standing in
 *     for, and a rule that crosses one as you drag it has visibly changed meaning.
 *   - each rule is a **bar** in the hue of the card that draws it, so the colour families
 *     gather by score and a glance says which kind of work this person's ranking favours.
 *   - the bar carries **what it is holding right now**, and a rule holding nothing is dimmed:
 *     half of these are about work nobody has, and they should not read the same as the ones
 *     doing the ranking today.
 *   - the **shipped value** stays on the bar as a notch once it has been moved, because "what
 *     did I change" is the second question and there is nowhere else to read it.
 *
 * Dragging is a drag on the bar itself - the whole row is the control - so the chart and the
 * form are one object instead of a chart with a form under it.
 */
import { computed } from 'vue';
import KindChip from './KindChip.vue';
import type { WeightRow } from '../../focus';
import type { FocusKind, CardDef } from '../../focus';
import {
  Box, Card, Divider, Row, Spacer, Stack, UiBadge, UiHeading, UiText,
} from '../../ui';

const props = defineProps<{
  rows: WeightRow[];
  cards: CardDef[];
  /** The top of the queue as it stands, so a change is seen rather than described. */
  top: { what: string; title: string; needs: string; score: number; kind: FocusKind }[];
}>();

const emit = defineEmits<{ (e: 'set', payload: { id: string; score: number }): void }>();

/** The four things a score can mean. A rule's band is the whole of what its number says. */
const BANDS = [
  { id: 'now', label: 'Cannot move without you', from: 80, about: 'Something has stopped and only you can start it again.' },
  { id: 'waiting', label: 'Somebody is waiting on you', from: 55, about: 'Work in flight that is held up at your step.' },
  { id: 'yours', label: 'Yours to finish', from: 35, about: 'Nobody is blocked; it is on your own plate.' },
  { id: 'background', label: 'Background', from: 0, about: 'Worth knowing about. Can wait until Friday.' },
];

/** Which card draws a rule, and therefore which hue the rule is drawn in. */
const kindOf = (id: string): FocusKind => props.cards.find((card) => (card.rules || []).includes(id))?.kind || 'signal';

const kindTone: Record<FocusKind, string> = {
  review:   'accent',
  issue:    'attention',
  agent:    'working',
  question: 'asking',
  signal:   'waiting',
};

/**
 * The rules, in their bands.
 *
 * A band owns the scores from its own floor up to the next band's, so every rule lands in
 * exactly one and nothing is lost between two. Written as a pass down the list rather than as a
 * filter per band, because the "is it in this one" test needs to know about the band above it
 * and a filter that has to look at its neighbours is a filter that is wrong in one direction.
 */
const banded = computed(() => {
  const bands = BANDS.map((band) => ({ ...band, rows: [] as WeightRow[] }));

  for (const row of props.rows) {
    (bands.find((band) => row.score >= band.from) || bands[bands.length - 1]).rows.push(row);
  }

  return bands.filter((band) => band.rows.length);
});

/** How many things the ranking is actually holding, which is the one number worth a headline. */
const holding = computed(() => props.rows.reduce((total, row) => total + row.count, 0));
const changed = computed(() => props.rows.filter((row) => row.score !== row.shipped).length);

function drag(row: WeightRow, event: MouseEvent) {
  const track = (event.currentTarget as HTMLElement);
  const move = (at: MouseEvent) => {
    const box = track.getBoundingClientRect();
    const score = Math.round(Math.min(100, Math.max(0, ((at.clientX - box.left) / box.width) * 100)));

    emit('set', { id: row.id, score });
  };

  move(event);
  const stop = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', stop);
  };

  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', stop);
}

/** The keyboard way, because a bar you can only drag is a bar some people cannot use. */
function nudge(row: WeightRow, by: number) {
  emit('set', { id: row.id, score: Math.min(100, Math.max(0, row.score + by)) });
}
</script>

<template>
  <Stack gap="5">
    <!--
      What the ranking is doing right now, at the top: the three things it has put first. Change
      a weight and this is where you see what it did - which is the only honest way to show the
      effect of a number nobody can feel.
    -->
    <Box v-if="top.length" as="section">
      <Stack gap="2">
        <UiHeading :level="5" tone="muted">At the top right now</UiHeading>
        <Stack gap="1">
          <Card v-for="(item, n) in top" :key="item.what" row pad="2" gap="3">
            <UiText size="xs" tone="muted">{{ n + 1 }}</UiText>
            <Stack gap="1" fill>
              <UiText size="sm" truncate>{{ item.title || item.what }}</UiText>
              <UiText size="xs" tone="muted" truncate>{{ item.needs }}</UiText>
            </Stack>
            <UiText size="sm" weight="semibold" :tone="kindTone[item.kind]">{{ item.score }}</UiText>
          </Card>
        </Stack>
      </Stack>
    </Box>

    <UiText as="p" size="xs" tone="muted">
      <UiText weight="bold">{{ holding }}</UiText> waiting, ranked by <UiText weight="bold">{{ rows.length }}</UiText> rules.
      <template v-if="changed">{{ changed }} changed from what shipped.</template>
      <template v-else>None of them changed from what shipped.</template>
    </UiText>

    <Box v-for="band in banded" :key="band.id" as="section">
      <Stack gap="2">
        <Row gap="2" align="baseline">
          <UiHeading :level="5" tone="muted">{{ band.label }}</UiHeading>
          <Spacer />
          <UiText size="xs" tone="muted">{{ band.from }}+</UiText>
        </Row>
        <UiText as="p" size="xs" tone="muted">{{ band.about }}</UiText>

        <Stack gap="3">
          <template v-for="row in band.rows" :key="row.id">
            <Divider />
            <Stack gap="1">
              <Row gap="2" align="baseline">
                <UiText size="sm" :tone="row.count ? 'default' : 'muted'">{{ row.label }}</UiText>
                <UiBadge v-if="row.count" :tone="kindTone[kindOf(row.id)]" size="xs">{{ row.count }} waiting</UiBadge>
                <Spacer />
                <UiText size="sm" :tone="row.score !== row.shipped ? 'accent' : 'muted'">{{ row.score }}</UiText>
              </Row>

              <!--
                The bar is the control: pressing anywhere on it sets the weight, and the arrow keys
                move it by one. A notch marks what it shipped as, once the two differ.
              -->
              <Box
                pad="2"
                tone="sunk"
                bordered
                radius="ctl"
                role="slider"
                tabindex="0"
                :aria-label="`${ row.label }: ${ row.score }`"
                :aria-valuenow="row.score"
                aria-valuemin="0"
                aria-valuemax="100"
                @mousedown.prevent="drag(row, $event)"
                @keydown.left.prevent="nudge(row, -1)"
                @keydown.right.prevent="nudge(row, 1)"
                @keydown.down.prevent="nudge(row, -5)"
                @keydown.up.prevent="nudge(row, 5)"
              >
                <Row gap="2" align="center">
                  <UiBadge :tone="kindTone[kindOf(row.id)]" size="xs">{{ row.score }} / 100</UiBadge>
                  <UiText
                    v-if="row.score !== row.shipped"
                    size="xs"
                    tone="muted"
                    :title="`Shipped at ${ row.shipped }`"
                  >Shipped at {{ row.shipped }}</UiText>
                </Row>
              </Box>

              <UiText as="p" size="xs" tone="muted">{{ row.about }}</UiText>
            </Stack>
          </template>
        </Stack>
      </Stack>
    </Box>

    <!-- The hues, once, so the bars above do not have to say what they mean one by one. -->
    <Divider />
    <Row gap="2" wrap>
      <KindChip v-for="kind in (['question', 'review', 'agent', 'issue', 'signal'] as FocusKind[])" :key="kind" :kind="kind" size="sm" />
    </Row>
  </Stack>
</template>
