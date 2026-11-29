<script setup lang="ts">
/**
 * What was said about the change, with the code it was said about.
 *
 * This is the other half of the review pass. ReviewPass is for comments the agent has written
 * and you have not posted yet - things to judge. This is for comments that already exist and are
 * waiting on an answer from you: a reviewer's note on your pull request, the agent's reply under
 * it, your own from last week.
 *
 * The rule both halves share is that the code comes to the comment. A review comment read on its
 * own is a sentence about a line you then have to go and find, and going and finding it is the
 * thing the card exists to save. GitHub sends the hunk it anchored to; the agent's own are
 * matched against the pull request's patches. Either way the lines are under the words.
 *
 * Yours are marked and quietened. The point of the card is what is waiting on you, and what you
 * already said is context for reading it rather than part of the queue.
 */
import { computed } from 'vue';
import {
  Box, Card, Row, Spacer, Stack, UiBadge, UiLink, UiText,
} from '../../ui';
import CodeView from '../code/CodeView.vue';
import { fromDiffLines, highlighted } from '../code/rows';
import AppIcon from '../icons/AppIcon.vue';
import SectionHead from './SectionHead.vue';
import AppButton from './AppButton.vue';
import Markdown from './Markdown.vue';
import type { CardComment } from '../../focus-artifacts';

const props = defineProps<{ comments: CardComment[]; busy?: boolean }>();

const emit = defineEmits<{
  (e: 'reply', value: { comment: CardComment }): void;
  (e: 'expand', value: { path: string; mark: [number, number] }): void;
}>();

const rowsFor = (comment: CardComment) => highlighted(fromDiffLines(comment.hunk), comment.path);

/** Theirs, and not answered after it: the ones the card is actually about. */
const waiting = computed(() => props.comments.filter((c, n) => !c.mine && !props.comments.slice(n + 1).some((later) => later.mine)));

const when = (at: string) => {
  const ms = Date.now() - Date.parse(at || '');

  if (!Number.isFinite(ms)) {
    return '';
  }
  const hours = Math.round(ms / 3_600_000);

  return hours < 1 ? 'just now' : hours < 48 ? `${ hours }h ago` : `${ Math.round(hours / 24) }d ago`;
};

const file = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Worth drawing: at least one line with something on it. */
const hasCode = (comment: CardComment) => comment.hunk.some((line) => line.text.trim());
</script>

<template>
  <Stack gap="3" fill>
    <SectionHead label="What was said" :count="`${ comments.length } comments`">
      <Spacer />
      <UiText v-if="waiting.length" size="sm" weight="semibold" tone="accent">{{ waiting.length }} waiting on you</UiText>
    </SectionHead>

    <Box fill scroll="y">
      <Stack gap="3">
        <Card
          v-for="comment in comments"
          :key="comment.id"
          pad="3"
          gap="2"
          :tone="waiting.includes(comment) ? 'accent' : 'plain'"
        >
          <Row gap="2" align="center">
            <UiText size="sm" weight="semibold">{{ comment.author }}</UiText>
            <UiBadge v-if="comment.pending" size="xs" tone="muted">not posted</UiBadge>
            <UiText v-if="comment.path" size="xs" tone="muted" mono truncate dir="rtl">
              {{ file(comment.path) }}<template v-if="comment.line">:{{ comment.line }}</template>
            </UiText>
            <Spacer />
            <UiText size="xs" tone="muted">{{ when(comment.at) }}</UiText>
          </Row>

          <CodeView
            v-if="hasCode(comment)"
            :rows="rowsFor(comment)"
            :mark-lines="comment.line ? [comment.line, comment.line] : null"
            expandable
            expand-label="See the whole file"
            @expand="emit('expand', { path: comment.path, mark: [comment.line || 1, comment.line || 1] })"
          />

          <Markdown :text="comment.body" dense />

          <Row v-if="comment.media.length" gap="2" wrap>
            <UiLink
              v-for="item in comment.media"
              :key="item.src"
              :href="item.src"
              external
              tone="muted"
              :title="item.caption"
            >
              <Row gap="1" align="center">
                <AppIcon :name="item.kind === 'video' ? 'play' : 'expand'" :size="11" />
                <UiText size="xs">{{ item.label }}</UiText>
              </Row>
            </UiLink>
          </Row>

          <Row v-if="waiting.includes(comment)" justify="start">
            <AppButton
              variant="quiet"
              size="sm"
              icon="sparkle"
              :busy="busy"
              @click="emit('reply', { comment })"
            >Answer this one</AppButton>
          </Row>
        </Card>
      </Stack>
    </Box>
  </Stack>
</template>
