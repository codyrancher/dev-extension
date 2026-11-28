<script setup lang="ts">
/**
 * The four facts that decide whether an issue is worth starting, on one line.
 *
 * Which area of the dashboard it is (its labels), how old it is, how much has been said on it,
 * and whether somebody already has it. CardPool drew exactly these for every issue it offers,
 * and the card about a *single* issue drew none of them - so the browsing card was richer than
 * the one asking you to commit a workspace to the thing. Both read this now.
 *
 * The tag cleaning is shared too (`issueTags`): this repository labels nearly everything
 * `kind/bug` and `area/...`, and the area is the useful half.
 */
import { computed } from 'vue';
import { issueTags } from '../../focus-artifacts';
import type { PoolIssue } from '../../focus-artifacts';
import { Row, UiBadge, UiText } from '../../ui';

const props = defineProps<{
  issue: PoolIssue;
  /**
   * The fact the card's lede already said. See `claimed` in FocusCard.
   *
   * On the start-fix cards the lede is the wait, so `1039d old` here was the third printing of
   * one number - under a header badge reading `waiting 1417 days` and a lede reading `1417 days
   * waiting`.
   */
  claimed?: string;
}>();

const tags = computed(() => issueTags(props.issue));
</script>

<template>
  <Row gap="2" align="center">
    <UiBadge v-for="tag in tags" :key="tag" size="xs">{{ tag }}</UiBadge>
    <UiText v-if="!tags.length" as="em" size="xs" tone="muted">no labels</UiText>

    <UiText v-if="claimed !== 'waited'" size="xs" tone="muted">{{ issue.age }}d old</UiText>
    <UiText size="xs" tone="muted">
      {{ issue.comments || 'no' }} {{ issue.comments === 1 ? 'comment' : 'comments' }}
    </UiText>
    <!--
      Somebody *else* already has it: the one fact that makes "start the fix" the wrong button.

      It drew whenever `issue.assignee` was set, and these cards are built from the viewer's own
      assigned issues - so it said "<your login> has it" on 6 of 6 of them, in `--warning`, to the
      person it was naming. `readArtifacts` takes the reader out of the list now (see `assignee` on
      PoolIssue); what is left is the case worth the colour, and "also" is why.
    -->
    <UiText v-if="issue.assignee" size="xs" weight="semibold" tone="attention">
      {{ issue.assignee }} {{ issue.mine ? 'also has it' : 'has it' }}
    </UiText>
  </Row>
</template>
