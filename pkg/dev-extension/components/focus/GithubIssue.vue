<script setup lang="ts">
/**
 * An issue the way GitHub states one: what it asks for, how old it is, who has it, what it says.
 *
 * The companion to GithubPr, and the same division: this is the summary, not the conversation.
 * `IssueMarks` already draws the four facts that decide whether an issue is worth starting and
 * is used here rather than drawn again - the difference between the two components is that this
 * one is the whole issue on a pane of its own, body included, and that one is a line on a card.
 */
import type { PoolIssue } from '../../focus-artifacts';
import CommentBody from './CommentBody.vue';
import IssueMarks from './IssueMarks.vue';
import MediaViewer from '../media/MediaViewer.vue';
import { ghAssetUrl } from '../../reviews';
import type { NoteMedia } from '../../focus-review';
import { ref } from 'vue';
import {
  Box, Divider, Row, Stack, UiCode, UiHeading, UiText,
} from '../../ui';

defineProps<{ issue: PoolIssue }>();

/** What a recording in the body opens into, full size. The same viewer the findings use. */
const viewer = ref<{ items: NoteMedia[]; at: number } | null>(null);
</script>

<template>
  <Box as="article" fill>
    <Stack gap="2" fill>
      <!--
        No state badge.

        An issue a pull request says it closes is open by definition - that is what the `Fixes`
        is for - and a closed one is a fact about this change having already landed, not about
        the issue. Saying "Open" on every one of them would be a pill that is never anything
        else, which is a pill nobody reads.
      -->
      <UiHeading :level="3">{{ issue.title }}</UiHeading>

      <Row gap="3" align="center">
        <UiCode>#{{ issue.number }}</UiCode>
        <UiText size="sm" tone="muted">{{ issue.repo }}</UiText>
      </Row>

      <!-- The area labels, the age, how much was said, and whether somebody else has it. -->
      <IssueMarks :issue="issue" />

      <Divider />

      <!--
        The body through CommentBody, not Markdown.

        An issue is written with its evidence in it - a screenshot of the bug, a recording of the
        thing not working - and GitHub writes a recording as a bare `user-attachments` URL on a
        line of its own, which is a player there and was a line of blue text here. CommentBody
        already knows that shape, and knows the `[[attach:]]` marker the agents write, so this is
        the one component in the view that draws a body with what is in it.
      -->
      <Box v-if="issue.body" fill scroll="both">
        <CommentBody :body="issue.body" :asset-url="ghAssetUrl" @open="viewer = $event" />
      </Box>
      <UiText v-else as="p" size="sm" tone="muted">No description on the issue.</UiText>

      <!-- Over the page, opened on the thumbnail that was clicked. MediaViewer is a DevModal. -->
      <MediaViewer
        v-if="viewer"
        :items="viewer.items"
        :start="viewer.at"
        @close="viewer = null"
      />
    </Stack>
  </Box>
</template>
