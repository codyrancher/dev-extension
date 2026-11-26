<script setup lang="ts">
/**
 * What is on the branch, for work that has no pull request yet.
 *
 * The question this card asks is whether the work is ready to be shown to somebody, and the
 * commits are how you tell at a glance: six tidy messages is a change somebody can review, and
 * one commit called "wip" is not. So they are listed newest first with their author, because a
 * branch an agent wrote and a branch you wrote want different things from you next.
 */
import { computed } from 'vue';
import {
  Box, Card, Row, Stack, UiCode, UiText,
} from '../../ui';
import SectionHead from './SectionHead.vue';
import type { CardCommit } from '../../focus-artifacts';

const props = withDefaults(defineProps<{
  commits: CardCommit[];
  /** The fact the card's lede already said. See `claimed` in FocusCard. */
  claimed?: string;
  /**
   * When your review was given (ISO), for the card about what has happened since.
   *
   * The review-pushed card's whole subject is the commits that arrived after it, and the list was
   * every commit on the branch with nothing distinguishing them - so the second review was the
   * first review again. Marked rather than filtered: the commits you already read are the context
   * for the ones you have not, and a list that silently drops half of itself is worse than a list
   * that says which half is which.
   */
  since?: string;
}>(), { claimed: '', since: '' });

const at = computed(() => Date.parse(props.since || ''));

/** A commit with no parseable date counts as new, for the reason `fresh` in FocusCard gives. */
const isNew = (commit: CardCommit) => Number.isFinite(at.value) && !(Date.parse(commit.at) <= at.value);

const fresh = computed(() => props.commits.filter(isNew).length);

const when = (at: string) => {
  const ms = Date.now() - Date.parse(at || '');

  if (!Number.isFinite(ms)) {
    return '';
  }
  const hours = Math.round(ms / 3_600_000);

  return hours < 1 ? 'just now' : hours < 48 ? `${ hours }h` : `${ Math.round(hours / 24) }d`;
};
</script>

<template>
  <Stack gap="2" fill>
    <SectionHead
      :label="since ? 'Since your review' : 'On the branch'"
      :count="claimed === 'commits' || claimed === 'fresh'
        ? (since ? `${ commits.length - fresh } you have read` : '')
        : `${ commits.length } commit${ commits.length === 1 ? '' : 's' }`"
    />

    <Box fill scroll="y">
      <Stack gap="1">
        <Card
          v-for="commit in [...commits].reverse()"
          :key="commit.sha"
          pad="2"
          :tone="since && isNew(commit) ? 'accent' : 'plain'"
        >
          <Row gap="2" align="center">
            <UiCode>{{ commit.sha }}</UiCode>
            <Row fill>
              <UiText size="sm" :tone="since && isNew(commit) ? 'default' : 'muted'" truncate>{{ commit.message }}</UiText>
            </Row>
            <UiText size="xs" tone="muted">{{ commit.author }}</UiText>
            <UiText size="xs" tone="muted">{{ when(commit.at) }}</UiText>
          </Row>
        </Card>
      </Stack>
    </Box>
  </Stack>
</template>
