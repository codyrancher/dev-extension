<script setup lang="ts">
// One thread of a pull request: the code it is on, every message in it, and what can be done there.
//
// It was the workspace rail's own markup, and the pull request view needed the same card: a second
// copy would have been the third drawing of a thread in this product, each drifting from the others.
// So the card is here and both draw it - the rail for its sections, the pull request view for its
// conversation and beside the lines in its diff.
//
// The card keeps its own editing state: which message is being edited, the reply being typed, the
// lines read above and below the hunk. What outlives it is the parent's: whether a discussion is open
// and which conversation it is, which every tab on every device shares (open-discussions.ts), so the
// card says what was pressed (`discuss`, `session`) and the parent keeps it.
//
// `thread` is one card from workspace-rail.ts `threads()` (or a finding of the rail's, `local`, whose
// actions the rail passes in the `local` slot). Nothing here posts on its own except what the person
// presses: Post (a reply goes to GitHub at once, as GitHub's own box does), Save and Delete on their
// own unsent pending comments. A reply an agent drafted is only marked, edited or discarded here;
// the drafts go out together from the parent.
import {
  computed, nextTick, ref
} from 'vue';
import {
  Box, Card, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiIcon, UiIconButton, UiLink, UiRichText, UiText, UiTextarea
} from '../../ui';
import { UiPath } from '../../ui/code';
import CodeView from '../code/CodeView.vue';
import { fromRailRows } from '../code/rows';
import { UiDialog as DevDialog } from '../../ui'; // ── workspace design ── from the library, not by file
import { useAsk } from '../ask';
import CommentDiscussion from './CommentDiscussion.vue';
import CommentAttachments from './CommentAttachments.vue';
import { ago, contextRows } from '../../workspace-rail';
import {
  prFile, replyToComment, commentOnPr, quoted, editReviewComment, deleteReviewComment, amendPrReviewComment, markReplyDraft, updateReplyDraft, discardReplyDraft
} from '../../reviews';
import { commentStyleProblems } from '../../comment-style.mjs';
import { requireSetup } from '../../setup-status';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const props = withDefaults(defineProps<{
  /** The card: a thread on the diff, a comment under the pull request, or the rail's finding. */
  thread: Json;
  pr: number;
  repo: string;
  workspace: string;
  /** The person's comment-style rules (Settings), checked against what is not sent yet. */
  commentStyle?: Json | null;
  /** Which discussions are open, by key (`gh<id>`, `rd<id>`), and the conversation each is. */
  discussing?: Record<string, boolean>;
  sessions?: Record<string, string>;
  /** The one the person was sent to: an index entry pressed, a "Since you last spoke" row. */
  selected?: boolean;
  /** Whether GitHub calls the thread resolved or outdated; null where it was not read. */
  state?: { resolved: boolean; outdated: boolean } | null;
  /** Draw the hunk the thread is on. Off beside the diff's own lines, which already are the hunk. */
  code?: boolean;
  /** Offer a way to the thread's place in the diff. */
  inDiff?: boolean;
  /** Which discussions were opened by a press (CommentDiscussion's `raise`); without it, guessed. */
  raised?: Record<string, boolean> | null;
  /**
   * Only the messages: replies drafted to what has no thread - a review's own summary - drawn under it
   * with the same Mark good, Edit, Discuss and Discard, and without a place, code or a Reply of its own.
   */
  bare?: boolean;
}>(), {
  commentStyle: null, discussing: () => ({}), sessions: () => ({}), selected: false, state: null, code: true, inDiff: false, raised: null, bare: false,
});

const emit = defineEmits<{
  (e: 'discuss', key: string, open: boolean): void;
  (e: 'session', key: string, session: string): void;
  (e: 'error', message: string): void;
  /** Something was changed that a read draws: a draft discarded. */
  (e: 'changed'): void;
  /** A press inside a rendered message: an image or a recording, which the parent's viewer opens. */
  (e: 'shot', event: Event): void;
  (e: 'in-diff'): void;
}>();

const { asking, ask } = useAsk();
const root = ref<Json>(null);

const c = computed(() => props.thread || {});
/** Whether a reply can be written here: a thread on GitHub, on a pull request this page knows. */
const replyable = computed(() => !c.value.local && !!props.pr && !props.bare);

/**
 * The card's messages, with the replies an agent drafted into it on the end as messages too.
 *
 * Keyed `rd<id>`: a draft's id is dev-api's counter, which would collide with nothing on GitHub in
 * practice but is not GitHub's to begin with, and the same key is what Edit and Discuss are tracked
 * by. `rd` carries the draft itself, for Mark good and Discard.
 */
const messages = computed<Json[]>(() => {
  const drafts = (c.value.drafts || []).map((r: Json) => ({
    id: `rd${ r.id }`, rd: r, who: r.who, body: r.body, html: r.html, at: r.at, pending: false, isNew: false, author: false,
  }));

  return drafts.length ? [...(c.value.thread || []), ...drafts] : (c.value.thread || []);
});

/** A discussion key that cannot collide with a finding's: GitHub's ids are not dev-api's. */
function msgKey(t: Json): string {
  return t.rd ? t.id : `gh${ t.id }`;
}

/** A thread already on GitHub, talked over in the same panel as a finding: keyed by its first comment's id. */
const threadKey = computed(() => `gh${ c.value.id }`);

const threadComment = computed(() => {
  const first = (c.value.thread || [])[0] || {};

  return {
    id: c.value.id, body: first.body || c.value.body || '', path: c.value.path || '', line: c.value.line || null, author: first.who || '',
  };
});

function setDiscussing(key: string, open: boolean) {
  emit('discuss', key, open);
}

// ── The code the thread is on ──
// Shut once it is answered or resolved: what is left to read there is the conversation.
const codeOpened = ref<boolean | null>(null);
/** A comment under the pull request is on no line: there is no code to show or hide. */
const hasCode = computed(() => props.code && c.value.where !== 'discussion');
const codeOpen = computed(() => codeOpened.value ?? !(c.value.answered || props.state?.resolved));
const moreAbove = ref<Json[]>([]);
const moreBelow = ref<Json[]>([]);
const rows = computed(() => [...moreAbove.value, ...(c.value.rows || []), ...moreBelow.value]);

/** More of the file around the hunk, read from the PR's head and put above or below the rows it already has. */
async function extend(where: 'up' | 'down') {
  const had = where === 'up' ? moreAbove.value.length : moreBelow.value.length;
  const numbered = (c.value.rows || []).filter((r: Json) => r.newN);

  if (!numbered.length || !c.value.headSha || !c.value.path) {
    return;
  }
  const first = numbered[0].newN - had;
  const last = numbered[numbered.length - 1].newN + had;
  const from = where === 'up' ? Math.max(1, first - 20) : last + 1;
  const to = where === 'up' ? first - 1 : last + 20;

  if (to < from) {
    return;
  }
  try {
    const text = await prFile(props.pr, c.value.path, c.value.headSha, props.repo);
    const extra = contextRows(c.value.path, text, from, to);

    if (where === 'up') {
      moreAbove.value = [...extra, ...moreAbove.value];
    } else {
      moreBelow.value = [...moreBelow.value, ...extra];
    }
  } catch (e: Json) {
    emit('error', `More of ${ c.value.path } could not be read: ${ e?.message || e }`);
  }
}

// ── Comment style ──
/**
 * How an unsent finding or drafted reply breaks the comment-style profile, before it is marked good:
 * the person's own rules (Settings), checked as the skills check them. Nothing for anything posted.
 */
function styleNotes(t: Json): string[] {
  if (!props.commentStyle) {
    return [];
  }
  if (t.rd) {
    return commentStyleProblems(t.rd.body, props.commentStyle);
  }
  if (c.value.local && !c.value.answered && t.id === c.value.thread?.[0]?.id) {
    return commentStyleProblems(t.body, props.commentStyle, { review: true });
  }

  return [];
}

// ── Replying ──
const replyOpen = ref(false);
const replyDraft = ref('');
const replySending = ref(false);

/** Open or shut the reply box. Shutting it drops what was typed, which is what Cancel means. */
function toggleReply() {
  replyOpen.value = !replyOpen.value;
  replyDraft.value = '';
}

/**
 * Quote one message into the reply box, as GitHub's own Quote reply does.
 *
 * It appends rather than replaces, so two messages of a thread can be answered in one reply - GitHub
 * behaves the same way, and a second press that wiped the first quote would be a surprise with
 * somebody's typing in it. The box opens if it is not open.
 */
function quoteReply(message: Json) {
  const quote = quoted(message.body || '');

  replyOpen.value = true;
  replyDraft.value = replyDraft.value ? `${ replyDraft.value.replace(/\n*$/, '') }\n\n${ quote }` : quote;
  nextTick(() => {
    const box = root.value?.$el?.querySelector?.(`[data-reply="${ c.value.id }"] textarea`);

    if (box) {
      box.focus();
      box.selectionStart = box.selectionEnd = box.value.length;
    }
  });
}

/**
 * Post the reply. It goes to GitHub now - there is no draft for a reply, unlike a finding.
 *
 * Which call depends on what the thread is, and the two are not interchangeable: a thread on a line is
 * a review comment and the reply goes into that thread; the discussion under a pull request is issue
 * comments, which have no threads, so a message there is a new comment on the pull request.
 */
async function sendReply() {
  const body = replyDraft.value.trim();

  if (!body || replySending.value) {
    return;
  }
  if (!await requireSetup(['github'], 'A reply is posted on GitHub as you.')) {
    return;
  }
  replySending.value = true;
  try {
    if (c.value.where === 'discussion') {
      await commentOnPr(props.pr, body, props.repo);
    } else {
      await replyToComment(props.pr, Number(c.value.id), body, props.repo);
    }
    replyOpen.value = false;
    replyDraft.value = '';
    // The new message is drawn from dev-api's push of the item, like every other change.
  } catch (e: Json) {
    emit('error', `The reply was not posted: ${ e?.message || e }`);
  } finally {
    replySending.value = false;
  }
}

// ── Editing a message of yours that is not sent ──
const editingMsg = ref<number | string>(0);
const editMsgDraft = ref('');
const msgBusy = ref<number | string>(0);
const draftErrors = ref<Record<string, string>>({});

function startMsgEdit(t: Json) {
  editingMsg.value = t.id;
  editMsgDraft.value = t.rd ? t.rd.body : (t.body || '');
}

function cancelMsgEdit() {
  editingMsg.value = 0;
  editMsgDraft.value = '';
}

function draftError(t: Json, text: string) {
  const next = { ...draftErrors.value };

  if (text) {
    next[t.id] = text;
  } else {
    delete next[t.id];
  }
  draftErrors.value = next;
}

async function saveMsgEdit(t: Json) {
  const body = editMsgDraft.value.trim();

  if (!body || msgBusy.value) {
    return;
  }
  if (!await requireSetup(['github'], 'Your pending reply is changed on GitHub as you.')) {
    return;
  }
  msgBusy.value = t.id;
  try {
    await editReviewComment(t.id, body, props.repo, props.pr);
    amendPrReviewComment(props.pr, t.id, body, props.repo);
    // Only if the box is still this message's: another editor may have been opened meanwhile.
    if (editingMsg.value === t.id) {
      cancelMsgEdit();
    }
  } catch (e: Json) {
    // The typing stays in the box on a failure: it is the thing that would be lost.
    emit('error', e?.message || String(e));
  } finally {
    msgBusy.value = 0;
  }
}

async function dropMsg(t: Json) {
  // Before the question, not after it: a confirmed delete that does nothing is the one outcome a
  // confirmation is supposed to make impossible.
  if (msgBusy.value) {
    return;
  }
  if (!await requireSetup(['github'], 'Your pending reply is deleted on GitHub as you.')) {
    return;
  }
  if (!await ask({
    title:        'Delete this reply?',
    message:      'It is in a review you have not submitted, so it has not been seen by anyone. Deleting it removes it from GitHub.',
    confirmLabel: 'Delete',
    danger:       true,
  })) {
    return;
  }
  if (msgBusy.value) {
    return;
  }
  msgBusy.value = t.id;
  try {
    await deleteReviewComment(t.id, props.repo, props.pr);
    amendPrReviewComment(props.pr, t.id, null, props.repo);
    if (props.discussing[msgKey(t)]) {
      setDiscussing(msgKey(t), false);
    }
    if (editingMsg.value === t.id) {
      cancelMsgEdit();
    }
  } catch (e: Json) {
    emit('error', e?.message || String(e));
  } finally {
    msgBusy.value = 0;
  }
}

/**
 * Mark an agent's draft good, or take the mark off - shown at once, put back if the write fails.
 *
 * Drafts are not sent one at a time: each is marked good, and once every one is they go out together
 * as one review, from the parent. The mark is made on the draft the parent holds, so its count of
 * drafts ready to send moves with the press rather than with the next push.
 */
async function markDraft(t: Json) {
  const rd = t.rd;
  const before = rd.status === 'approved' ? 'approved' : 'pending';
  const next = before === 'approved' ? 'pending' : 'approved';

  if (msgBusy.value) {
    return;
  }
  msgBusy.value = t.id;
  draftError(t, '');
  rd.status = next;
  try {
    await markReplyDraft(props.pr, rd.id, next, props.repo);
  } catch (e: Json) {
    rd.status = before;
    draftError(t, `The draft was not marked: ${ e?.message || e }`);
  } finally {
    msgBusy.value = 0;
  }
}

/** Edit on a draft saves back into the draft; nothing goes to GitHub until the drafts are sent. */
async function saveDraftEdit(t: Json) {
  const body = editMsgDraft.value.trim();

  if (!body || msgBusy.value) {
    return;
  }
  msgBusy.value = t.id;
  draftError(t, '');
  try {
    await updateReplyDraft(props.pr, t.rd.id, body, props.repo);
    // Drawn with the new text now, ahead of the push that will say the same.
    t.rd.body = body;
    if (editingMsg.value === t.id) {
      cancelMsgEdit();
    }
  } catch (e: Json) {
    draftError(t, `The draft was not saved: ${ e?.message || e }`);
  } finally {
    msgBusy.value = 0;
  }
}

async function dropDraft(t: Json) {
  if (msgBusy.value) {
    return;
  }
  msgBusy.value = t.id;
  draftError(t, '');
  try {
    await discardReplyDraft(props.pr, t.rd.id, props.repo);
    // A draft that is gone takes its editor and its discussion with it.
    if (editingMsg.value === t.id) {
      cancelMsgEdit();
    }
    if (props.discussing[t.id]) {
      setDiscussing(t.id, false);
    }
    emit('changed');
  } catch (e: Json) {
    draftError(t, `The draft was not discarded: ${ e?.message || e }`);
  } finally {
    msgBusy.value = 0;
  }
}

defineExpose({ quoteReply });
</script>

<template>
  <!-- ── workspace design ── a row of the conversation, not a box inside a boxed column. -->
  <Card
    ref="root"
    as="article"
    pad="3"
    flat
    :selected="selected"
  >
    <Stack gap="3">
      <Box
        v-if="!bare"
        pad="2"
        tone="raised"
        bordered
        radius="ctl"
      >
        <Stack gap="2">
          <Row
            gap="2"
            align="center"
            wrap
          >
            <!--
              The control and the place together, as the line's first item: it keeps its line and
              shrinks, so a long path gives up its directory and keeps its file name and line on a
              phone rather than pushing the card wider than the screen.
            -->
            <Row
              gap="1"
              align="center"
            >
              <UiIconButton
                v-if="hasCode"
                :icon="codeOpen ? 'icon-chevron-down' : 'icon-chevron-right'"
                size="sm"
                :aria-label="`${ codeOpen ? 'Hide' : 'Show' } the code at ${ c.where }`"
                :aria-expanded="codeOpen ? 'true' : 'false'"
                @click="codeOpened = !codeOpen"
              />
              <Box>
                <UiPath
                  :path="c.where === 'discussion' ? 'Conversation' : c.where"
                  mono
                  size="xs"
                  weight="semibold"
                />
              </Box>
            </Row>
            <UiBadge
              v-if="(c.thread || []).length > 1"
              size="xs"
              tone="muted"
            >
              {{ c.thread.length }} messages
            </UiBadge>
            <UiBadge
              v-if="state?.resolved"
              size="xs"
              tone="done"
              title="Resolved on GitHub"
            >
              resolved
            </UiBadge>
            <UiBadge
              v-if="state?.outdated"
              size="xs"
              tone="muted"
              title="The lines it is on have changed since it was written"
            >
              outdated
            </UiBadge>
            <Spacer />
            <UiButton
              v-if="inDiff && c.path"
              variant="tertiary"
              size="small"
              :title="`Show ${ c.where } in Files changed`"
              @click="emit('in-diff')"
            >
              In the diff
            </UiButton>
            <UiLink
              v-if="c.url"
              :href="c.url"
              external
              tone="muted"
            >
              <UiText
                size="xs"
                tone="muted"
                nowrap
              >
                on GitHub
              </UiText>
            </UiLink>
          </Row>
          <Stack
            v-if="hasCode && codeOpen"
            gap="1"
          >
            <template v-if="(c.rows || []).length">
              <UiButton
                v-if="c.path && c.headSha && pr"
                variant="tertiary"
                size="small"
                title="Show the lines above"
                @click="extend('up')"
              >
                ↑ more above
              </UiButton>
              <CodeView :rows="fromRailRows(rows)" />
              <UiButton
                v-if="c.path && c.headSha && pr"
                variant="tertiary"
                size="small"
                title="Show the lines below"
                @click="extend('down')"
              >
                ↓ more below
              </UiButton>
            </template>
            <UiText
              v-else
              as="p"
              size="sm"
              tone="muted"
            >
              {{ c.noPatch ? 'The diff is too large for GitHub to send; open it there.' : c.path ? 'The line is not in the PR\'s diff any more.' : 'A comment on the PR as a whole.' }}
            </UiText>
          </Stack>
        </Stack>
      </Box>

      <!-- A card of drafts alone says what they answer, since it has no place or code to say it. -->
      <Row
        v-if="bare && c.label"
        gap="2"
        align="center"
      >
        <UiText
          size="xs"
          weight="semibold"
        >
          {{ c.label }}
        </UiText>
        <Spacer />
        <UiLink
          v-if="c.url"
          :href="c.url"
          external
          tone="muted"
        >
          <UiText
            size="xs"
            tone="muted"
            nowrap
          >
            on GitHub
          </UiText>
        </UiLink>
      </Row>
      <Stack gap="2">
        <Box
          v-for="(t, k) in messages"
          :key="t.id || `at${ k }`"
          pad="3"
          :tone="t.pending || t.rd ? 'sunk' : 'surface'"
          bordered
          radius="ctl"
          :data-gh-comment="t.rd ? null : t.id"
        >
          <Stack gap="2">
            <Row
              gap="2"
              align="center"
              wrap
            >
              <UiBadge
                size="xs"
                tone="accent"
              >
                {{ (t.who || '?').slice(0, 1).toUpperCase() }}
              </UiBadge>
              <UiText
                size="xs"
                weight="semibold"
              >
                {{ t.who }}
              </UiText>
              <UiBadge
                v-if="t.author"
                size="xs"
                tone="muted"
              >
                author
              </UiBadge>
              <UiText
                size="xs"
                tone="muted"
              >
                {{ ago(t.at) }}
              </UiText>
              <UiBadge
                v-if="t.isNew && !t.pending"
                size="xs"
                tone="attention"
              >
                new
              </UiBadge>
              <UiBadge
                v-if="t.pending"
                size="xs"
                tone="attention"
                title="Drafted in a review you have not submitted. Only you can see it."
              >
                pending
              </UiBadge>
              <UiBadge
                v-if="t.rd"
                size="xs"
                :tone="t.rd.status === 'approved' ? 'done' : 'attention'"
                title="Drafted for you to send. Nothing is on GitHub until every reply is marked good and they are sent together."
              >
                {{ t.rd.status === 'approved' ? 'draft · marked good' : 'draft · not posted' }}
              </UiBadge>
              <Spacer />
              <UiButton
                v-if="!c.local && !t.pending && !t.rd && pr"
                variant="tertiary"
                size="small"
                :title="`Quote ${ t.who } in a reply`"
                :aria-label="`Quote ${ t.who } in a reply`"
                @click="quoteReply(t)"
              >
                <UiIcon
                  name="icon-chat"
                  size="xs"
                />
                Quote
              </UiButton>
            </Row>
            <Stack
              v-if="editingMsg === t.id"
              gap="2"
            >
              <UiTextarea
                v-model="editMsgDraft"
                :rows="6"
                :aria-label="`Edit ${ t.rd ? 'the drafted reply' : 'your pending reply' }`"
                @keydown.esc.prevent="cancelMsgEdit"
              />
              <Row gap="2">
                <UiButton
                  size="small"
                  variant="primary"
                  :disabled="!editMsgDraft.trim() || msgBusy === t.id"
                  @click="t.rd ? saveDraftEdit(t) : saveMsgEdit(t)"
                >
                  Save
                </UiButton>
                <UiButton
                  size="small"
                  :disabled="msgBusy === t.id"
                  @click="cancelMsgEdit"
                >
                  Cancel
                </UiButton>
              </Row>
            </Stack>
            <UiRichText
              v-else
              :html="t.html"
              @click="emit('shot', $event)"
              @keydown.enter="emit('shot', $event)"
            />
            <Row
              v-if="editingMsg !== t.id && styleNotes(t).length"
              gap="1"
              align="center"
              data-testid="dev-comment-style"
            >
              <UiIcon
                name="icon-info"
                size="xs"
                tone="muted"
              />
              <UiText
                size="xs"
                tone="muted"
              >
                {{ styleNotes(t).join(' · ') }}
              </UiText>
            </Row>
            <Row
              v-if="t.rd && editingMsg !== t.id"
              gap="2"
              wrap
            >
              <UiButton
                size="small"
                :variant="t.rd.status === 'approved' ? 'secondary' : 'primary'"
                data-testid="dev-draft-good"
                :disabled="msgBusy === t.id"
                @click="markDraft(t)"
              >
                {{ t.rd.status === 'approved' ? 'Marked good' : 'Mark good' }}
              </UiButton>
              <UiButton
                size="small"
                :disabled="msgBusy === t.id"
                @click="startMsgEdit(t)"
              >
                Edit
              </UiButton>
              <UiButton
                size="small"
                variant="secondary"
                @click="setDiscussing(msgKey(t), !discussing[msgKey(t)])"
              >
                {{ discussing[msgKey(t)] ? 'Discussing' : 'Discuss' }}
              </UiButton>
              <UiButton
                size="small"
                variant="danger"
                :disabled="msgBusy === t.id"
                @click="dropDraft(t)"
              >
                Discard
              </UiButton>
            </Row>
            <UiBanner
              v-if="t.rd && draftErrors[t.id]"
              color="error"
              data-testid="dev-draft-error"
              :label="draftErrors[t.id]"
              :closable="true"
              @close="draftError(t, '')"
            />
            <Row
              v-if="t.pending && editingMsg !== t.id"
              gap="2"
              wrap
            >
              <UiButton
                size="small"
                :disabled="msgBusy === t.id"
                @click="startMsgEdit(t)"
              >
                Edit
              </UiButton>
              <UiButton
                size="small"
                variant="secondary"
                @click="setDiscussing(msgKey(t), !discussing[msgKey(t)])"
              >
                {{ discussing[msgKey(t)] ? 'Discussing' : 'Discuss' }}
              </UiButton>
              <UiButton
                size="small"
                variant="danger"
                :disabled="msgBusy === t.id"
                @click="dropMsg(t)"
              >
                Delete
              </UiButton>
            </Row>
            <CommentDiscussion
              v-if="(t.pending || t.rd) && discussing[msgKey(t)]"
              :pr="pr"
              :repo="repo"
              :workspace="workspace"
              :comment="{ id: t.rd ? t.rd.id : t.id, body: t.body, path: c.path, line: c.line }"
              :lives="t.rd ? 'draft' : 'github'"
              :session="sessions[msgKey(t)] || ''"
              :raise="raised ? !!raised[msgKey(t)] : null"
              @session="emit('session', msgKey(t), $event)"
              @close="setDiscussing(msgKey(t), false)"
            />
          </Stack>
        </Box>
      </Stack>

      <CommentAttachments
        v-if="c.attachments && c.attachments.length"
        :pr="pr"
        :attachments="c.attachments"
      />

      <template v-if="replyable">
        <Row
          v-if="!replyOpen"
          gap="2"
          wrap
        >
          <UiButton
            size="small"
            @click="toggleReply"
          >
            {{ c.where === 'discussion' ? 'Comment' : 'Reply' }}
          </UiButton>
          <UiButton
            size="small"
            variant="secondary"
            data-testid="dev-thread-discuss"
            @click="setDiscussing(threadKey, !discussing[threadKey])"
          >
            {{ discussing[threadKey] ? 'Discussing' : 'Discuss' }}
          </UiButton>
        </Row>
        <Stack
          v-else
          gap="2"
          :data-reply="c.id"
        >
          <UiTextarea
            v-model="replyDraft"
            :rows="4"
            :aria-label="c.where === 'discussion' ? 'A comment on the pull request' : `A reply in the thread on ${ c.where }`"
            :placeholder="c.where === 'discussion' ? 'A comment on the pull request — it posts to GitHub straight away' : 'A reply in this thread — it posts to GitHub straight away'"
            @keydown.esc.prevent="toggleReply"
          />
          <Row gap="2">
            <UiButton
              size="small"
              variant="primary"
              :disabled="!replyDraft.trim() || replySending"
              @click="sendReply"
            >
              {{ replySending ? 'Posting…' : 'Post' }}
            </UiButton>
            <UiButton
              size="small"
              :disabled="replySending"
              @click="toggleReply"
            >
              Cancel
            </UiButton>
          </Row>
        </Stack>
      </template>
      <CommentDiscussion
        v-if="replyable && discussing[threadKey]"
        :pr="pr"
        :repo="repo"
        :workspace="workspace"
        :comment="threadComment"
        lives="thread"
        :session="sessions[threadKey] || ''"
        :raise="raised ? !!raised[threadKey] : null"
        @session="emit('session', threadKey, $event)"
        @close="setDiscussing(threadKey, false)"
      />

      <slot name="local" />
    </Stack>
    <DevDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Card>
</template>
