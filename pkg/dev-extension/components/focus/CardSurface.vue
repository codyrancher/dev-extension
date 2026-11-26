<script setup lang="ts">
/**
 * The eleven surfaces, where a card can reach them.
 *
 * These branches were the shell's. That made the shell the thing that decided what a card shows,
 * which is exactly the decision a card should own - and it meant a card held outside the bundle
 * had to redraw a surface rather than use the one that already existed. So the dispatch moved
 * here, and a card's module invokes it:
 *
 *     template: '<CardSurface surface="files" :api="api" />'
 *
 * A card that wants something none of the eleven are replaces that line with its own markup, and
 * composes the same pieces these branches do. Nothing is lost by moving it and the shell stops
 * having an opinion.
 *
 * `surface` is optional. Without it the ladder below picks, which is what the cards that never
 * named one have always relied on.
 */
import { computed, watch } from 'vue';
import { Box, UiText } from '../../ui';
import type { CardSurface } from '../../focus';
import { subjectOf } from '../../focus-artifacts';
import type { CardApi } from './card-api';

import CardAgent from './CardAgent.vue';
import CardBumps from './CardBumps.vue';
import CardComments from './CardComments.vue';
import CardCommits from './CardCommits.vue';
import CardFacts from './CardFacts.vue';
import CardPool from './CardPool.vue';
import CardReviewers from './CardReviewers.vue';
import ChangeSet from './ChangeSet.vue';
import CheckList from './CheckList.vue';
import ReviewPass from './ReviewPass.vue';

const props = withDefaults(defineProps<{ api: CardApi; surface?: CardSurface }>(), { surface: '' });

const api = props.api;
const art = computed(() => api.artifacts.value);
const notes = computed(() => api.notes.value || []);
const task = computed(() => api.task.value);
const busy = computed(() => api.busy.value);
const claimed = computed(() => api.claimed.value);
const interactive = computed(() => api.interactive.value !== false);
const reading = computed(() => api.reading.value === true);
const notesFailed = computed(() => api.notesFailed?.value === true);
const pr = computed(() => (task.value ? subjectOf(task.value).pr : 0));

function hasFor(which: CardSurface): boolean {
  const a = art.value;

  switch (which) {
  case 'agent':   return Boolean(a.agent);
  case 'pool':    return a.pool.length > 0;
  case 'bumps':   return a.bumps.length > 0;
  case 'facts':   return Boolean(a.advisory || a.bump);
  case 'pass':    return Boolean(notes.value.length);
  case 'talk':    return a.comments.length > 0;
  case 'files':   return a.files.length > 0;
  case 'commits': return a.commits.length > 0;
  case 'checks':  return Boolean(a.ci?.failing);
  case 'who':     return Boolean(a.reviewers);
  case 'said':    return true;
  default:        return false;
  }
}

const ladder = computed<CardSurface>(() => {
  if (art.value.agent) {
    return 'agent';
  }
  if (art.value.pool.length) {
    return 'pool';
  }
  if (art.value.bumps.length) {
    return 'bumps';
  }
  if (art.value.advisory || art.value.bump) {
    return 'facts';
  }
  if (notes.value.length) {
    return 'pass';
  }
  if (art.value.comments.length) {
    return 'talk';
  }
  if (art.value.files.length) {
    return 'files';
  }
  if (art.value.commits.length) {
    return 'commits';
  }

  return art.value.reviewers ? 'who' : '';
});

const named = computed<CardSurface>(() => props.surface || task.value?.card?.surface || '');

const SPEAKS_WHEN_EMPTY: CardSurface[] = ['pass'];

const shown = computed<CardSurface>(() => (
  named.value && (hasFor(named.value) || SPEAKS_WHEN_EMPTY.includes(named.value))
    ? named.value
    : ladder.value
));

/* The frame needs to know what the body chose; see `api.shell.showing`. */
watch(shown, (which) => api.shell.showing(which), { immediate: true });
</script>

<template>
  <!-- What the agent is asking, with its own choices as the buttons. -->
  <CardAgent
    v-if="shown === 'agent' && art.agent"
    :agent="art.agent"
    :busy="busy"
    :workspace="task.workspace"
    :live="interactive"
    @answer="api.emit('answer', $event)"
  />

  <CheckList
    v-else-if="shown === 'checks' && art.ci"
    surface
    :checks="art.checks"
    :failing="art.ci.failing"
    :report="art.report"
    :pr="pr"
    :claimed="claimed"
  />

  <!-- The facts a bump or an advisory is decided on. -->
  <CardFacts
    v-else-if="shown === 'facts'"
    :advisory="art.advisory"
    :bump="art.bump"
    :claimed="claimed"
  />

  <!-- Work to choose from, when nothing is waiting on you. -->
  <CardPool
    v-else-if="shown === 'pool'"
    :pool="art.pool"
    :busy="busy"
    @take="api.emit('take', $event)"
    @ask="api.emit('about-issue', $event)"
  />

  <!-- Every bump nobody has reviewed, one row each. See CardBumps. -->
  <CardBumps
    v-else-if="shown === 'bumps'"
    :bumps="art.bumps"
    :busy="busy"
    :claimed="claimed"
    @merge="api.emit('merge-bump', $event)"
    @ask="api.emit('about-bump', $event)"
  />

  <!-- Who has it, when that is the thing that is missing. -->
  <CardReviewers
    v-else-if="shown === 'who' && art.reviewers"
    :reviewers="art.reviewers"
    :busy="busy"
    @ask="api.emit('ask-reviewer', $event)"
  />

  <Box v-else-if="shown === 'pass' && !notes.length" pad="4">
    <UiText as="p" size="sm" tone="muted">
      <template v-if="reading">Reading the review…</template>
      <template v-else-if="notesFailed">The review could not be read just now. It is on the pull request; opening it is the way through.</template>
      <template v-else>No line-by-line findings on this one. Whatever the agent left is on the pull request itself — opening the review is the way through.</template>
    </UiText>
  </Box>

  <ReviewPass
    v-else-if="shown === 'pass'"
    :notes="notes"
    :workspace="task?.workspace || ''"
    :pr="pr"
    :live="api.interactive.value"
    @kept="api.shell.keeping($event)"
    @undecided="api.shell.undecided($event)"
    @select="api.shell.selected($event)"
    @expand="api.emit('expand', $event)"
    @resolve="api.emit('resolve', $event)"
  />

  <!-- Or the change itself, file by file, when reading it is the job. -->
  <ChangeSet
    v-else-if="shown === 'files'"
    :files="art.files"
    :busy="busy"
    :workspace="task.workspace || ''"
    :pr="pr"
    :live="interactive"
    :comments="art.comments || []"
    @ask="api.emit('ask-code', $event)"
    @expand="api.emit('expand', $event)"
  />

  <CardCommits
    v-else-if="shown === 'commits'"
    :commits="art.commits"
    :claimed="claimed"
    :since="task.newSince || ''"
  />

  <!-- Or what people said about it, when answering them is the job. -->
  <CardComments
    v-else-if="shown === 'talk'"
    :comments="art.comments"
    :busy="busy"
    @reply="api.emit('reply', $event)"
    @expand="api.emit('expand', $event)"
  />
</template>
