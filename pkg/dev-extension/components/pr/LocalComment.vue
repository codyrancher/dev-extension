<script setup lang="ts">
// One of the person's own review comments that is not on GitHub yet: where it is, whether it has
// been marked good, and what can be done with it before the review is submitted.
//
// The pull request view drew this box five times over - the review summary, a line comment beside
// its line, one whose line moved, one whose file is not in the diff, and the phone's list - each a
// copy of the last with a button or two missing. It is one card now, and the place it is drawn
// decides only what the header says and which buttons make sense there.
//
// Editing is the card's own business; everything that changes the comment is the parent's, which
// holds the comments and writes them (reviews.ts), so this only says what was pressed.
import { ref } from 'vue';
import {
  Box, Row, Spacer, Stack, UiBadge, UiButton, UiRichText, UiText, UiTextarea
} from '../../ui';
// ── workspace design ── PrButton is retired: UiButton with its own variants (danger, tertiary, secondary).
import PrBadge from './PrBadge.vue';
import CommentDiscussion from './CommentDiscussion.vue';
import CommentAttachments from './CommentAttachments.vue';
import { renderMd } from './diff';
import { vGrow } from './grow';
import { UiCodeLines } from '../../ui/code';
import type { LocalComment } from '../../reviews';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const props = withDefaults(defineProps<{
  comment: LocalComment;
  /** What the header calls it: "PR-level", a path and line, or a line that moved. */
  where: string;
  pr: number;
  repo: string;
  workspace: string;
  /** Whether its discussion is open, which conversation that is, and what to open it with. */
  discussing?: boolean;
  session?: string;
  seed?: string;
  /** The one the person was sent to from the index. */
  selected?: boolean;
  /** Offer Discuss: not for one whose file is not in the diff, which has nothing to discuss it against. */
  discussable?: boolean;
  /** Offer a way to its line in Files changed. */
  inDiff?: boolean;
  /** Its discussion was opened by a press: on a phone it comes up as a sheet (CommentDiscussion). */
  raise?: boolean | null;
  /** The lines it is on, as UiCodeLines draws them, where it is listed away from the diff. */
  lines?: Json[];
}>(), {
  discussing: false, session: '', seed: '', selected: false, discussable: true, inDiff: false, raise: null, lines: () => [],
});

const emit = defineEmits<{
  (e: 'approve'): void;
  (e: 'save', body: string): void;
  (e: 'delete'): void;
  (e: 'discuss'): void;
  (e: 'session', session: string): void;
  (e: 'close-discussion'): void;
  (e: 'remove-attachment', path: string): void;
  (e: 'shot', event: Event): void;
  (e: 'in-diff'): void;
}>();

const editing = ref(false);
const draft = ref('');

function startEdit() {
  draft.value = props.comment.body;
  editing.value = true;
}

function save() {
  const body = draft.value.trim();

  if (body) {
    emit('save', body);
    editing.value = false;
  }
}
</script>

<template>
  <Stack gap="2">
    <Box
      pad="3"
      :tone="selected ? 'accent' : 'surface'"
      bordered
      radius="ctl"
      :data-local-comment="comment.id"
    >
      <Stack gap="2">
        <Row
          gap="2"
          align="center"
          wrap
        >
          <UiText
            size="xs"
            weight="semibold"
          >
            {{ where }}
          </UiText>
          <PrBadge
            :tone="comment.status === 'approved' ? 'success' : 'warning'"
            :title="comment.status === 'approved' ? 'Marked good: it goes with the review when you submit it' : 'Not marked good yet: every comment must be before the review can be submitted'"
          >
            {{ comment.status === 'approved' ? 'marked good' : 'pending' }}
          </PrBadge>
          <UiBadge
            size="xs"
            tone="muted"
            title="Kept here until the review is submitted; nobody else can see it yet"
          >
            not on GitHub
          </UiBadge>
          <Spacer />
          <Row
            gap="1"
            wrap
          >
            <UiButton
              v-if="inDiff"
              variant="tertiary"
              size="small"
              @click="emit('in-diff')"
            >
              In the diff
            </UiButton>
            <UiButton
              size="xs"
              :variant="comment.status === 'approved' ? 'secondary' : 'primary'"
              @click="emit('approve')"
            >
              {{ comment.status === 'approved' ? 'Unmark' : 'Mark good' }}
            </UiButton>
            <!-- At least 44px wide, a phone's touch target (Next up's findings sheet, 2026-11-27). -->
            <UiButton
              size="xs"
              min-width="44px"
              @click="startEdit"
            >
              Edit
            </UiButton>
            <UiButton
              v-if="discussable"
              size="xs"
              variant="secondary"
              @click="emit('discuss')"
            >
              {{ discussing ? 'Discussing' : 'Discuss' }}
            </UiButton>
            <UiButton
              size="xs"
              variant="danger"
              @click="emit('delete')"
            >
              Delete
            </UiButton>
          </Row>
        </Row>
        <UiCodeLines
          v-if="lines.length"
          :rows="lines"
          :label="where"
        />
        <Stack
          v-if="editing"
          gap="2"
        >
          <UiTextarea
            v-model="draft"
            v-grow
            aria-label="Edit your pending comment"
            @keydown.esc.prevent="editing = false"
          />
          <Row gap="2">
            <UiButton
              size="xs"
              variant="secondary"
              :disabled="!draft.trim()"
              @click="save"
            >
              Save
            </UiButton>
            <UiButton
              size="xs"
              @click="editing = false"
            >
              Cancel
            </UiButton>
          </Row>
        </Stack>
        <UiRichText
          v-else
          :html="renderMd(comment.body)"
          @click="emit('shot', $event)"
        />
        <CommentAttachments
          v-if="comment.attachments?.length"
          :pr="pr"
          :attachments="comment.attachments"
          removable
          @remove="emit('remove-attachment', $event)"
        />
      </Stack>
    </Box>
    <CommentDiscussion
      v-if="discussing && discussable"
      :pr="pr"
      :repo="repo"
      :workspace="workspace"
      :comment="comment"
      :session="session"
      :initial-message="seed"
      :raise="raise"
      @session="emit('session', $event)"
      @close="emit('close-discussion')"
    />
  </Stack>
</template>
