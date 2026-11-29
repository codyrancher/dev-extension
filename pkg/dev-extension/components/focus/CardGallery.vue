<script setup lang="ts">
/**
 * The cards, as cards.
 *
 * A card definition is a thing you recognise by sight - a hue, a chip, a title, a row of
 * buttons - so a list of its field names is the one way of showing it that helps nobody. Each
 * one is drawn here as the card it makes: the real component, with a sample task built from the
 * definition, scaled down inside a frame. Not a drawing of a card that has to be kept in step
 * with the card, which is the other way this is usually done and is wrong within a month.
 *
 * What a miniature adds that a real card does not have is the part that is about the definition
 * rather than the work: the rules it claims, and how many things in the queue those rules are
 * holding right now. That is the question somebody opens this panel with, because a card
 * claiming nothing is a card they will never see.
 */
import { computed } from 'vue';
import {
  Card, Grid, Row, Spacer, Stack, UiBadge, UiIconButton, UiText,
} from '../../ui';
import MiniCard from './MiniCard.vue';
import AppIcon from '../icons/AppIcon.vue';
import type { CardDef, FocusTask } from '../../focus';

const props = defineProps<{
  cards: CardDef[];
  /** Rule id to how many things it is holding, so a card can say whether it is in play. */
  counts: Record<string, number>;
}>();

const emit = defineEmits<{ (e: 'edit', id: string): void; (e: 'add'): void }>();

/** What a verb does, in a word, for the line under the frame. */
const VERBS: Record<string, string> = {
  open:   'goes to the work',
  url:    'opens it on GitHub',
  ask:    'asks the agent',
  snooze: 'puts it off',
  done:   'takes it off the deck',
};

function sample(card: CardDef): FocusTask {
  const rule = card.rules[0] || 'example';

  return {
    id:           `sample-${ card.id }`,
    key:          `sample-${ card.id }`,
    what:         'PR #19212',
    title:        card.label,
    needs:        card.actions[0]?.label || 'Deal with it',
    why:          'what the rule said about this one',
    workspace:    'lte-issue-12212',
    url:          '',
    rule,
    score:        props.counts[rule] ? 80 : 60,
    since:        new Date(Date.now() - 36 * 3600 * 1000).toISOString(),
    card,
    about:        card.summary.replace(/\{why\}/g, 'what the rule said about this one'),
    summary:      card.summary.replace(/\{why\}/g, 'what the rule said about this one'),
    waitingHours: 36,
    pinned:       false,
    snoozedUntil: '',
  } as FocusTask;
}

const shown = computed(() => props.cards.map((card) => ({ card, task: sample(card) })));
</script>

<template>
  <Grid min-col-width="320px" gap="4">
    <Card
      v-for="entry in shown"
      :key="entry.card.id"
      as="article"
      pad="3"
      gap="2"
    >
      <Row gap="2" align="center">
        <UiText size="xs" tone="muted" mono>{{ entry.card.id }}</UiText>
        <Spacer />
        <UiIconButton
          icon="icon-edit"
          :aria-label="`Change ${ entry.card.label }`"
          size="sm"
          @click="emit('edit', entry.card.id)"
        />
      </Row>

      <MiniCard :task="entry.task" />

      <Row gap="1" wrap>
        <UiBadge
          v-for="rule in entry.card.rules"
          :key="rule"
          :tone="counts[rule] ? 'accent' : 'muted'"
          size="xs"
        >
          {{ rule }}<template v-if="counts[rule]"> ({{ counts[rule] }})</template>
        </UiBadge>
        <UiBadge
          v-if="!entry.card.rules.length"
          tone="muted"
          size="xs"
        >anything with no card of its own</UiBadge>
      </Row>

      <Stack gap="1">
        <UiText
          v-for="action in entry.card.actions"
          :key="action.label"
          size="xs"
          tone="muted"
        >
          <UiText size="xs" weight="semibold">{{ action.label }}</UiText>
          {{ VERBS[action.verb] || action.verb }}<template v-if="action.verb === 'snooze' && action.hours"> {{ action.hours }}h</template>
        </UiText>
      </Stack>
    </Card>

    <Card
      as="button"
      type="button"
      interactive
      pad="4"
      gap="1"
      @click="emit('add')"
    >
      <AppIcon name="sparkle" :size="20" />
      <UiText size="sm" weight="semibold">Make a new card</UiText>
      <UiText size="xs" tone="muted">Describe it to the agent and it writes the definition.</UiText>
    </Card>
  </Grid>
</template>
