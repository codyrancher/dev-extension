<script setup lang="ts">
/**
 * An issue, read in full over the card: the description as GitHub renders it, and what was said
 * under it.
 *
 * The cards whose work has no pull request yet - a branch with commits and nothing opened, an
 * issue to pick up - showed the change or a line about the issue, and reading what the issue
 * actually asks for meant leaving for GitHub. This is the issue's page in one press: its labels
 * and age, its body with the recordings and screenshots in it drawn, and the comments, which is
 * where the evidence of a bug report so often is.
 */
import { computed, onMounted, ref } from 'vue';
import TextModal from './TextModal.vue';
import GithubIssue from './GithubIssue.vue';
import CommentBody from './CommentBody.vue';
import MediaViewer from '../media/MediaViewer.vue';
import { issueBody, githubLogin } from '../../github';
import { ghAssetUrl } from '../../reviews';
import type { PoolIssue } from '../../focus-artifacts';
import type { NoteMedia } from '../../focus-review';
import {
  Box, Card, Divider, Row, Stack, UiHeading, UiLink, UiText,
} from '../../ui';

const props = defineProps<{ issue: number; repo: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();

type Read = Awaited<ReturnType<typeof issueBody>>;

const read = ref<Read | null>(null);
const login = ref('');
const loading = ref(true);
const error = ref('');
const viewer = ref<{ items: NoteMedia[]; at: number } | null>(null);

onMounted(async() => {
  githubLogin().then((who) => {
    login.value = who;
  });
  try {
    read.value = await issueBody(props.repo, props.issue);
  } catch (e) {
    error.value = `The issue could not be read: ${ (e as Error)?.message || e }`;
  } finally {
    loading.value = false;
  }
});

/** The read, in the shape the card's own issue view draws. */
const summary = computed<PoolIssue | null>(() => {
  const r = read.value;

  if (!r) {
    return null;
  }
  const whoElse = r.assignees.filter((who) => who.toLowerCase() !== login.value.toLowerCase());

  return {
    number:   props.issue,
    title:    r.title,
    url:      r.url,
    repo:     props.repo,
    labels:   r.labels,
    comments: r.comments,
    age:      Math.max(0, Math.round((Date.now() - Date.parse(r.createdAt || '')) / 86_400_000)) || 0,
    assignee: whoElse.join(', '),
    mine:     r.assignees.length !== whoElse.length,
    body:     r.body,
  } as PoolIssue;
});

function when(iso: string): string {
  const at = iso ? new Date(iso) : null;

  return at && !Number.isNaN(at.getTime()) ? at.toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '';
}
</script>

<template>
  <TextModal
    :title="summary ? `#${ issue } · ${ summary.title }` : `Issue #${ issue }`"
    :at="repo"
    @close="emit('close')"
  >
    <Stack gap="3">
      <UiText v-if="loading" as="p" size="sm" tone="muted">Reading the issue…</UiText>
      <UiText v-else-if="error" as="p" size="sm" tone="error">{{ error }}</UiText>
      <template v-else-if="summary">
        <GithubIssue :issue="summary" />

        <!-- What was said under it, oldest first, the way the thread reads on GitHub. -->
        <template v-if="read && read.comments_list.length">
          <Divider />
          <Box as="section" aria-label="Comments">
            <Stack gap="3">
              <UiHeading :level="5" tone="muted">
                {{ read.comments }} {{ read.comments === 1 ? 'comment' : 'comments' }}<template v-if="read.comments > read.comments_list.length">, the last {{ read.comments_list.length }}</template>
              </UiHeading>
              <Card v-for="(c, i) in read.comments_list" :key="i" as="article" pad="3" gap="2">
                <Row gap="2" align="baseline">
                  <UiText size="sm" weight="bold">{{ c.author }}</UiText>
                  <UiText size="xs" tone="muted">{{ when(c.at) }}</UiText>
                </Row>
                <CommentBody :body="c.body" :asset-url="ghAssetUrl" @open="viewer = $event" />
              </Card>
            </Stack>
          </Box>
        </template>

        <Row v-if="summary.url" justify="end">
          <UiLink :href="summary.url" external tone="muted">Open on GitHub</UiLink>
        </Row>
      </template>
    </Stack>

    <MediaViewer
      v-if="viewer"
      :items="viewer.items"
      :start="viewer.at"
      @close="viewer = null"
    />
  </TextModal>
</template>
