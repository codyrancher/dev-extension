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
//
// What an agent wrote carries the agent mark and says "agent", and what is not sent yet says, in one
// badge, whether it is still to go ("draft · to go", "finding · good"). A card whose drafted reply
// answers a comment that is no longer on the pull request (`gone`) can only be discarded.
import {
  computed, nextTick, onBeforeUnmount, reactive, ref
} from 'vue';
import {
  Box, Card, Divider, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiIcon, UiIconButton, UiLink, UiMenu, UiRichText, UiText, UiTextarea
} from '../../ui';
import { UiPath } from '../../ui/code';
import CodeView from '../code/CodeView.vue';
import { fromRailRows } from '../code/rows';
import { UiDialog as DevDialog } from '../../ui'; // ── workspace design ── from the library, not by file
import { useAsk } from '../ask';
import CommentDiscussion from './CommentDiscussion.vue';
import DiscussButton from '../DiscussButton.vue';
import { discussPress } from '../../discussion-button.mjs';
import CommentAttachments from './CommentAttachments.vue';
import { ago, contextRows } from '../../workspace-rail';
import {
  prFile, replyToComment, commentOnPr, quoted, editReviewComment, deleteReviewComment, amendPrReviewComment, markReplyDraft, updateReplyDraft, discardReplyDraft
} from '../../reviews';
import { commentStyleProblems } from '../../comment-style.mjs';
import { requireSetup } from '../../setup-status';
import { isNarrow, onNarrowChange } from '../../design/narrow';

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
  /** The open discussions drawn as their one row until the person opens them, by key (CommentDiscussion's `collapsed`). */
  collapsed?: Record<string, boolean>;
  /**
   * The thread's own Reply, Quote and Discuss. Off in the pull request view's tracker, where the card is there for its
   * drafted replies and their actions alone; the feed draws the thread's own.
   */
  threadActions?: boolean;
  /**
   * Only the last message, with a press for the ones before it: the conversation's "Earlier replies" off. `'new'` (the
   * walk's Yours): from the first message new since the person's review, else from their own last word, else the last.
   */
  latest?: boolean | 'new';
  /** Start with the code shut, one place row to open it from (the walk's Yours, which opens on what is new). */
  codeShut?: boolean;
  /**
   * Only the messages: replies drafted to what has no thread - a review's own summary - drawn under it
   * with the same Mark good, Edit, Discuss and Discard, and without a place, code or a Reply of its own.
   */
  bare?: boolean;
  /**
   * The conversation's walk (FindingsSection `walk`): each unsent finding or drafted reply in a dashed box in its
   * state's color, labelled as staged and not on GitHub yet ("reply · staged · to go"), and `data-walk` on it for the
   * walk's boxes to land on.
   */
  staged?: boolean;
  /** Threaded: each reply under the one before it on a left rule, and a "New since your review" rule before the first new one. */
  threaded?: boolean;
  /**
   * The head row (the walk, 2026-12-11: "which are my comments vs Phil's"): whose thread it is and what happened to it
   * since the person's review, as walk.mjs headBadges says them, `{ id, text, tone, title }` each. A state the head row
   * says ('resolved', 'changed') is not said again on the place line.
   */
  head?: { id: string; text: string; tone: string; title: string; edge?: boolean }[];
  /** The person's GitHub login: their messages say "You" with an accent initial, everyone else's a muted one. */
  viewer?: string;
}>(), {
  commentStyle: null, discussing: () => ({}), sessions: () => ({}), selected: false, state: null, code: true, inDiff: false, raised: null, collapsed: () => ({}), threadActions: true, bare: false, latest: false, codeShut: false, staged: false, threaded: false, head: () => [], viewer: '',
});

const emit = defineEmits<{
  (e: 'discuss', key: string, open: boolean): void;
  (e: 'session', key: string, session: string): void;
  (e: 'error', message: string): void;
  /** Something was changed that a read draws: a draft discarded. */
  (e: 'changed'): void;
  /** A drafted reply marked good or unmarked, after dev-api took it: the draft, with its new `status`. */
  (e: 'marked', draft: Json): void;
  /** A press inside a rendered message: an image or a recording, which the parent's viewer opens. */
  (e: 'shot', event: Event): void;
  (e: 'in-diff'): void;
}>();

const { asking, ask } = useAsk();
const root = ref<Json>(null);

/** A phone: Mark good the card's width at 44, the rest of a draft's actions sharing a 44 row. */
const narrow = ref(isNarrow());
const stopNarrow = onNarrowChange((now) => {
  narrow.value = now;
});

onBeforeUnmount(stopNarrow);

const c = computed(() => props.thread || {});

/** Whether the head row says a state, which the place line then leaves out: each state said once per card. */
function headSays(id: string): boolean {
  return (props.head || []).some((b) => b.id === id);
}

/** A message the person posted (not a draft an agent wrote for them): it says "You". */
function isViewer(t: Json): boolean {
  return !!props.viewer && !t.rd && String(t.who || '').toLowerCase() === props.viewer.toLowerCase();
}
/**
 * A card of drafts answering a comment that is no longer on the pull request: nothing to place it, reply to
 * or send it into, so it shows why and offers only Discard.
 */
const gone = computed(() => c.value.gone === true);
const placeShown = computed(() => !props.bare && !gone.value && !(c.value.local && !c.value.path));
/** Whether a reply can be written here: a thread on GitHub, on a pull request this page knows. */
const replyable = computed(() => !c.value.local && !c.value.review && !!props.pr && !props.bare && !gone.value && props.threadActions);

/** The finding's own message: the first of a local (unsent) finding's thread. */
function isFinding(t: Json): boolean {
  return !!c.value.local && !c.value.answered && t.id === c.value.thread?.[0]?.id;
}

/** Written by an agent rather than the person: every drafted reply, and a finding whose author is not "you". */
function byAgent(t: Json): boolean {
  if (t.rd) {
    return String(t.rd.who || t.who || 'agent') !== 'you';
  }

  return isFinding(t) && String(t.who || 'agent') !== 'you';
}

/**
 * What is not sent yet, and whether it still needs the person, as one badge: "draft · to go", "finding · good".
 * A gone draft is always to go: it can only be discarded. Null for anything already on GitHub.
 */
function unsentBadge(t: Json): { label: string; tone: string } | null {
  if (props.staged && (t.rd || isFinding(t))) {
    const what = t.rd ? 'reply' : 'finding';
    const state = stagedState(t);

    return { label: `${ what } · staged · ${ state === 'good' ? 'marked good' : state === 'skipped' ? 'skipped' : 'to go' }`, tone: state === 'good' ? 'done' : state === 'skipped' ? 'muted' : 'attention' };
  }
  if (t.rd) {
    return t.rd.status === 'approved' && !gone.value ? { label: 'draft · good', tone: 'done' } : { label: 'draft · to go', tone: 'attention' };
  }
  if (isFinding(t)) {
    return c.value.status === 'approved' ? { label: 'finding · good', tone: 'done' } : { label: 'finding · to go', tone: 'attention' };
  }

  return null;
}

/** A staged item's state: a drafted reply or a finding to go, marked good, or (a finding) skipped. */
function stagedState(t: Json): 'todo' | 'good' | 'skipped' {
  if (t.rd) {
    return t.rd.status === 'approved' && !gone.value ? 'good' : 'todo';
  }

  return c.value.status === 'approved' ? 'good' : c.value.status === 'skipped' ? 'skipped' : 'todo';
}

/** The edge a staged item's dashed box is drawn in: its state's --status-* color. */
function stagedEdge(t: Json): '' | 'attention' | 'done' | 'idle' {
  if (!props.staged || !(t.rd || isFinding(t))) {
    return '';
  }
  const state = stagedState(t);

  return state === 'good' ? 'done' : state === 'skipped' ? 'idle' : 'attention';
}

/** Where the walk's box for a drafted reply lands: `rd:<id>`. A finding's lands on its whole card, with its actions. */
function walkKey(t: Json): string | null {
  return props.staged && t.rd ? `rd:${ t.rd.id }` : null;
}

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

/** The earlier messages shown after all, by a press, while `latest` hides them. */
const earlierShown = ref(false);
/** Where `latest` starts the messages: the last one, or under `'new'` the first new one, else the person's last word. */
const latestFrom = computed(() => {
  const all = messages.value;
  const last = Math.max(0, all.length - 1);

  if (props.latest !== 'new') {
    return last;
  }
  const fresh = all.findIndex((t: Json) => t.isNew && !t.pending);
  const me = String(props.viewer || '').toLowerCase();
  const mine = me ? all.map((t: Json) => !t.rd && String(t.who || '').toLowerCase() === me).lastIndexOf(true) : -1;

  return fresh >= 0 ? fresh : mine >= 0 ? mine : last;
});
/** The messages drawn: under `latest`, from where it starts until the person asks for the rest. */
const shownMessages = computed<Json[]>(() => (props.latest && !earlierShown.value ? messages.value.slice(latestFrom.value) : messages.value));
const earlierHidden = computed(() => messages.value.length - shownMessages.value.length);
/** Threaded: the first message drawn that is new since the person's review, which the "New since your review" rule goes before. */
const firstNew = computed(() => (props.threaded ? shownMessages.value.findIndex((t: Json) => t.isNew && !t.pending) : -1));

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

/*
 * The Discuss buttons (DiscussButton): a discussion on screen is hidden, one there but folded (or with its phone dialog
 * down) is shown, and otherwise it is opened, on the conversation it had when it had one (`sessions`). Which are on
 * screen is each discussion's to say (CommentDiscussion `shown`).
 */
const discussShown = reactive<Record<string, boolean>>({});
const discussionHeld: Record<string, any> = {};

function pressDiscuss(key: string) {
  const act = discussPress({ discussing: !!props.discussing[key], shown: !!discussShown[key] });

  if (act === 'show') {
    discussionHeld[key]?.show();
  } else {
    setDiscussing(key, act === 'open');
  }
}

function holdDiscussion(key: string, el: any) {
  if (el) {
    discussionHeld[key] = el;
  } else {
    delete discussionHeld[key];
  }
}

// ── The code the thread is on ──
// Shut once it is answered or resolved, or from the start under `codeShut`: what is left to read there is the conversation.
const codeOpened = ref<boolean | null>(null);
/** A comment under the pull request is on no line: there is no code to show or hide. */
const hasCode = computed(() => props.code && c.value.where !== 'discussion');
const codeOpen = computed(() => codeOpened.value ?? !(props.codeShut || c.value.answered || props.state?.resolved));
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
    // After the write, so a host that moves on to the next one to go (FindingsSection) never moves on from a mark that failed.
    emit('marked', rd);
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
  if (!await ask({
    title:        'Discard this drafted reply?',
    message:      'It hasn\'t been sent.',
    confirmLabel: 'Discard',
    danger:       true,
  })) {
    return;
  }
  // Asked again after the question: something else may have started while it was up.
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
      <!-- Whose thread it is, then what happened to it since the person's review: the first thing on the card. -->
      <Row
        v-if="head.length"
        gap="2"
        align="center"
        wrap
        data-testid="dev-thread-head"
      >
        <UiBadge
          v-for="b in head"
          :key="b.id"
          size="xs"
          :tone="b.tone"
          :edge="!!b.edge"
          :title="b.title"
          :data-head="b.id"
        >
          {{ b.text }}
        </UiBadge>
      </Row>
      <UiBanner
        v-if="gone"
        color="warning"
        label="Answers a comment that's gone: discard it."
        data-testid="dev-draft-gone"
      />
      <Box
        v-if="!bare && !gone"
        v-show="placeShown"
        pad="2"
        tone="raised"
        bordered
        radius="ctl"
      >
        <Stack gap="2">
          <!--
            One line on a phone: the place shrinks (its path gives up its directory first) rather than
            "on GitHub" wrapping to a line of its own, which would push the item's Mark good below the fold.
          -->
          <Row
            gap="2"
            align="center"
            :wrap="!narrow"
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
                  :path="c.review ? 'Review' : c.where === 'discussion' ? 'Conversation' : c.where"
                  mono
                  size="xs"
                  weight="semibold"
                />
              </Box>
            </Row>
            <!-- A review's own words, drawn as a thread: its verdict beside it. -->
            <UiBadge
              v-if="c.review && c.review.label"
              size="xs"
              :tone="c.review.tone || 'muted'"
            >
              {{ c.review.label }}
            </UiBadge>
            <!-- Not on a phone, where the row is the path's room: the messages are on screen, or counted by "Show N earlier". -->
            <UiBadge
              v-if="!narrow && (c.thread || []).length > 1"
              size="xs"
              tone="muted"
            >
              {{ c.thread.length }} messages
            </UiBadge>
            <UiBadge
              v-if="state?.resolved && !headSays('resolved')"
              size="xs"
              tone="done"
              title="Resolved on GitHub"
            >
              resolved
            </UiBadge>
            <UiBadge
              v-if="state?.outdated && !headSays('changed')"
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
        <UiButton
          v-if="earlierHidden > 0"
          variant="tertiary"
          size="small"
          @click="earlierShown = true"
        >
          Show {{ earlierHidden }} earlier {{ earlierHidden === 1 ? 'message' : 'messages' }}
        </UiButton>
        <template
          v-for="(t, k) in shownMessages"
          :key="t.id || `at${ k }`"
        >
          <Divider
            v-if="k === firstNew"
            label="New since your review"
            tone="accent"
            data-testid="dev-new-divider"
          />
          <Box
            :rule="threaded && k > 0 ? 'left' : ''"
            :data-walk="walkKey(t)"
          >
            <Box
              pad="3"
              :tone="stagedEdge(t) ? 'surface' : t.pending || t.rd ? 'sunk' : 'surface'"
              bordered
              :border-style="stagedEdge(t) ? 'dashed' : 'solid'"
              :edge-tone="stagedEdge(t)"
              radius="ctl"
              :data-gh-comment="t.rd ? null : t.id"
            >
              <Stack gap="2">
                <Row
                  gap="2"
                  align="center"
                  wrap
                >
                  <!-- An agent's: its mark and "agent", whatever name it was written under; nothing it wrote says "yours". -->
                  <template v-if="byAgent(t)">
                    <UiIcon
                      name="dev-agent"
                      size="md"
                    />
                    <UiText
                      size="xs"
                      weight="semibold"
                    >
                      agent
                    </UiText>
                  </template>
                  <!-- The person's own say "You" over an accent initial; everyone else keeps their login over a muted one. -->
                  <template v-else>
                    <UiBadge
                      size="xs"
                      :tone="isViewer(t) || !viewer ? 'accent' : 'muted'"
                    >
                      {{ (t.who || '?').slice(0, 1).toUpperCase() }}
                    </UiBadge>
                    <UiText
                      size="xs"
                      weight="semibold"
                      :title="isViewer(t) ? t.who : undefined"
                    >
                      {{ isViewer(t) ? 'You' : t.who }}
                    </UiText>
                  </template>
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
                    :tone="threaded ? 'accent' : 'attention'"
                    data-testid="dev-new-pill"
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
                    v-if="unsentBadge(t)"
                    size="xs"
                    :tone="unsentBadge(t)?.tone"
                    :title="t.rd ? 'Drafted for you to send. Nothing is on GitHub until every reply is marked good and they are sent together.' : 'Not posted yet. It goes to GitHub with the other findings once every one is marked good.'"
                    data-testid="dev-unsent-badge"
                  >
                    {{ unsentBadge(t)?.label }}
                  </UiBadge>
                  <Spacer />
                  <UiButton
                    v-if="!c.local && !t.pending && !t.rd && pr && threadActions"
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
                  v-if="!narrow && editingMsg !== t.id && styleNotes(t).length"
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
                <!--
                  A drafted reply's actions, a finding's set: Mark good the one filled button while it is to go (green and
                  pressed once marked, pressed again to unmark), Edit, Discuss, and Discard behind ⋯, which asks first.
                -->
                <Stack
                  v-if="t.rd && editingMsg !== t.id && !gone"
                  gap="3"
                  data-testid="dev-draft-actions"
                >
                  <UiButton
                    v-if="narrow"
                    size="large"
                    min-width="100%"
                    :variant="t.rd.status === 'approved' ? 'success' : 'primary'"
                    left-icon="checkmark"
                    :aria-pressed="t.rd.status === 'approved' ? 'true' : 'false'"
                    data-testid="dev-draft-good"
                    :disabled="msgBusy === t.id"
                    @click="markDraft(t)"
                  >
                    {{ t.rd.status === 'approved' ? 'Marked good' : 'Mark good' }}
                  </UiButton>
                  <Row
                    gap="3"
                    align="center"
                    wrap
                  >
                    <UiButton
                      v-if="!narrow"
                      size="small"
                      :variant="t.rd.status === 'approved' ? 'success' : 'primary'"
                      left-icon="checkmark"
                      :aria-pressed="t.rd.status === 'approved' ? 'true' : 'false'"
                      data-testid="dev-draft-good"
                      :disabled="msgBusy === t.id"
                      @click="markDraft(t)"
                    >
                      {{ t.rd.status === 'approved' ? 'Marked good' : 'Mark good' }}
                    </UiButton>
                    <UiButton
                      :size="narrow ? 'large' : 'small'"
                      variant="secondary"
                      :disabled="msgBusy === t.id"
                      data-testid="dev-draft-edit"
                      @click="startMsgEdit(t)"
                    >
                      Edit
                    </UiButton>
                    <DiscussButton
                      :size="narrow ? 'large' : 'small'"
                      :session="sessions[msgKey(t)] || ''"
                      :open="!!discussing[msgKey(t)] && !!discussShown[msgKey(t)]"
                      data-testid="dev-draft-discuss"
                      @click="pressDiscuss(msgKey(t))"
                    />
                    <UiMenu
                      :items="[{ id: 'discard', label: 'Discard draft', icon: 'icon-delete', danger: true, testid: 'dev-draft-discard' }]"
                      align="left"
                      @select="(id) => id === 'discard' && dropDraft(t)"
                    >
                      <template #toggle="{ open: menuOpen, toggle }">
                        <UiIconButton
                          icon="icon-actions"
                          :size="narrow ? 'bar' : 'md'"
                          tone="default"
                          aria-label="More for this draft"
                          :aria-expanded="menuOpen ? 'true' : 'false'"
                          aria-haspopup="menu"
                          :disabled="msgBusy === t.id"
                          data-testid="dev-draft-more"
                          @click="toggle"
                        />
                      </template>
                    </UiMenu>
                  </Row>
                </Stack>
                <!-- A gone draft: nothing to mark or send it into, so Discard is its one action, and it asks first. -->
                <Row
                  v-if="t.rd && editingMsg !== t.id && gone"
                  gap="3"
                >
                  <UiButton
                    :size="narrow ? 'large' : 'small'"
                    variant="primary"
                    :min-width="narrow ? '100%' : ''"
                    :disabled="msgBusy === t.id"
                    data-testid="dev-draft-discard"
                    @click="dropDraft(t)"
                  >
                    Discard draft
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
                  <DiscussButton
                    :session="sessions[msgKey(t)] || ''"
                    :open="!!discussing[msgKey(t)] && !!discussShown[msgKey(t)]"
                    data-testid="dev-pending-discuss"
                    @click="pressDiscuss(msgKey(t))"
                  />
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
                  :ref="(el) => holdDiscussion(msgKey(t), el)"
                  :pr="pr"
                  :repo="repo"
                  :workspace="workspace"
                  :comment="{ id: t.rd ? t.rd.id : t.id, body: t.body, path: c.path, line: c.line }"
                  :lives="t.rd ? 'draft' : 'github'"
                  :session="sessions[msgKey(t)] || ''"
                  :raise="raised ? !!raised[msgKey(t)] : null"
                  :collapsed="!!collapsed[msgKey(t)]"
                  @session="emit('session', msgKey(t), $event)"
                  @shown="(on) => (discussShown[msgKey(t)] = on)"
                  @close="setDiscussing(msgKey(t), false)"
                />
              </Stack>
            </Box>
          </Box>
        </template>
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
          <DiscussButton
            :session="sessions[threadKey] || ''"
            :open="!!discussing[threadKey] && !!discussShown[threadKey]"
            data-testid="dev-thread-discuss"
            @click="pressDiscuss(threadKey)"
          />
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
        :ref="(el) => holdDiscussion(threadKey, el)"
        :pr="pr"
        :repo="repo"
        :workspace="workspace"
        :comment="threadComment"
        lives="thread"
        :session="sessions[threadKey] || ''"
        :raise="raised ? !!raised[threadKey] : null"
        :collapsed="!!collapsed[threadKey]"
        @session="emit('session', threadKey, $event)"
        @shown="(on) => (discussShown[threadKey] = on)"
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
