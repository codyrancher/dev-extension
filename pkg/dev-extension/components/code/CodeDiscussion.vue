<script setup lang="ts">
/**
 * A conversation with an agent about one place in some code: a few lines, a file, a whole change,
 * a finding, a conclusion. The one discussion panel, whatever the place is.
 *
 * What the caller decides is what the conversation is called (`title`, or `titleFor` the first
 * message), what the header says it is about (`where`), and what the agent is told before the
 * person says anything (`context`, given quietly - wrap it in reviews.ts's quietContext). What it
 * does is the same everywhere:
 *
 * - It starts the conversation and the pane (StudioTerminal) and hands the cursor to it
 *   (chat-focus.ts); with `session` it reattaches instead, and with `reuse` it first looks for a
 *   conversation of the workspace's already called `title` (one per Jira bug, say).
 * - With `opener` and nothing said yet it waits: a box takes the first message, and the
 *   conversation starts when it is sent, so asking "a new question" makes nothing until there is
 *   a question.
 * - On a phone the conversation is a sheet with the whole screen rather than a box 320px tall:
 *   the box becomes a row that opens it, and the phone's back gesture takes it down again. It
 *   comes up by itself when the discussion was opened by a press (`sheetOnMount`), not when it
 *   was put back after a reload.
 *
 * - With `collapsed` it starts as that row on every width: the header with Open, nothing started or focused, the
 *   conversation drawn once the person opens it (a discussion put back with the view, with nothing new in it). The
 *   prop going false while it is a row (an answer arrived unread) draws it whole, without taking the cursor.
 *
 * - On a desktop, without `fill`, it is one fixed height (`--dev-discussion-height`), whatever the
 *   conversation's length: only the transcript scrolls, the composer stays in view at its foot, and
 *   nothing under the discussion moves as replies arrive (2026-11-27: "findings discussion chats are
 *   growing indefinitely"). Taller makes it most of the screen while it is open.
 *
 * `session` is emitted once there is a conversation, with the title it was given; `close` from ×,
 * which leaves the conversation running.
 *
 * `anchor` is what the discussion is about, kept with it when it starts (discussion-anchor.ts): the comment and the
 * code around it, so a link to the discussion can show them after they change or go. On a phone the sheet covers that
 * place, so the sheet draws it at its top (DiscussionContext).
 *
 * A landing raises it with a `dev-discussion-open` event on its box (WorkspaceRail landOnDiscussion): on a phone its
 * sheet comes up without taking the cursor, so the landing can light its first unread turn.
 */
import {
  computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch,
} from 'vue';
import {
  Box, Divider, Row, Spacer, Stack, UiBanner, UiButton, UiIconButton, UiModal, UiSpinner, UiText, UiTextarea,
} from '../../ui';
import DiscussionContext from './DiscussionContext.vue';
import StudioTerminal from '../StudioTerminal.vue';
import { focusConversation } from '../../chat-focus';
import { paneCommand, listConversations, onConversations } from '../../conversations';
import { onReadMarks, markConversationRead } from '../../conversation-reads';
import { conversationUnread, conversationReadAt, DISCUSSION_LOOKBACK_MS } from '../../conversation-unread.mjs';
import { startDiscussion } from '../../reviews';
import { isNarrow, onNarrowChange } from '../../design/narrow';
import type { ConversationOrigin } from '../../agent';
import { requireSetup } from '../../setup-status';
import { keepAnchor, keptAnchor, lookAnchor } from '../../discussion-anchor';
import { anchorShown, anchorSnapshot } from '../../discussion-anchor.mjs';

const props = withDefaults(defineProps<{
  /** The workspace whose conversations this joins. */
  workspace: string;
  /** What the conversation is called, when it is started here. */
  title: string;
  /** The title from the first message instead, for a conversation named by its question. */
  titleFor?: ((message: string) => string) | null;
  /** Where it is about, as the header says it: `shell/x.vue L12–18`, `The whole change`. */
  where: string;
  /** What the agent is told before the person says anything, already quiet (reviews.ts, quietContext). */
  context: string;
  /** Where it was started, for the conversation's id (conversation-id.mjs). */
  from?: ConversationOrigin;
  /** The person's own first words, when they typed some before it opened. */
  initialMessage?: string;
  /** A conversation already opened for this place: reattach rather than start another. */
  session?: string;
  /** Look for a conversation already called `title` before starting one. */
  reuse?: boolean;
  /** With nothing said yet, wait for the first message rather than start an empty conversation. */
  opener?: boolean;
  /** The opener's placeholder. */
  placeholder?: string;
  /** Take the height it is given rather than a box of its own. */
  fill?: boolean;
  /** On a phone, put the sheet up as it mounts: it was opened by a press. */
  sheetOnMount?: boolean;
  /** Start as its one row, the conversation drawn once the person presses Open. */
  collapsed?: boolean;
  /** What it is about, as discussion-anchor.mjs `anchorSnapshot` takes it: kept with the conversation it starts. */
  anchor?: Record<string, unknown> | null;
}>(), {
  titleFor: null, from: '', initialMessage: '', session: '', reuse: false, opener: false, placeholder: 'What do you want to know?', fill: false, sheetOnMount: true, collapsed: false, anchor: null,
});

const emit = defineEmits<{
  (e: 'session', id: string, title: string): void;
  (e: 'close'): void;
}>();

const current = ref(props.session || '');
const starting = ref(false);
const error = ref('');
const draft = ref('');
/** Phone-width, where the discussion is a sheet over the page rather than a box. */
const narrow = ref(isNarrow());
/** On a phone, whether the sheet is up; with it down the discussion is a row that opens it. */
const sheet = ref(false);
/** Whether the sheet put an entry in history, so the phone's back gesture takes it down. */
let sheetInHistory = false;
let stopNarrow: () => void = () => {};

/*
 * What the person has read (conversation-unread.md). Its agent's answer since their read mark is "New" (ChatPane's
 * divider, from `newSince`, held while it is open so the divider stays where it was). A click on the discussion or a
 * keystroke in it is reading it, one write; being on screen is not. A question stays until it is answered.
 */
const newSince = ref<string | null>(null);
const row = ref<any>(null);
const marks = ref<{ discussions: any; since: number }>({ discussions: {}, since: 0 });
const root = ref<any>(null);
const unread = computed(() => conversationUnread(row.value, marks.value.discussions, marks.value.since));

provide('devTurnsNewSince', newSince);

let stopRows: () => void = () => {};
let stopMarks: () => void = () => {};

function readIt() {
  if (unread.value === 'results' && current.value) {
    markConversationRead(current.value, String(row.value?.changedAt || ''), { workspace: props.workspace });
  }
}

/** Drawn as its one row (`collapsed`) until it is opened: decided as it mounts, and never collapsed again under the person. */
const asRow = ref(props.collapsed);

/** Taller pressed: the box is most of the screen rather than the cap, for as long as it is open. */
const tall = ref(false);
/** The header, which Taller brings to the top of whatever scrolls around the discussion. */
const header = ref<any>(null);
/** The cap applies on a desktop to a discussion that is not given a height (the change view's dock gives one). */
const capped = computed(() => !props.fill && !narrow.value && !asRow.value);
const height = computed(() => (capped.value ? (tall.value ? 'var(--dev-discussion-height-tall)' : 'var(--dev-discussion-height)') : ''));

/** Taller scrolls the whole discussion into view; Shorter leaves the scroll where it is. */
function toggleTall() {
  tall.value = !tall.value;
  if (tall.value) {
    nextTick(() => (header.value?.$el || header.value)?.scrollIntoView?.({ block: 'start' }));
  }
}

/** Waiting for its first message: an opener with nothing said and no conversation yet. */
const waiting = computed(() => !current.value && props.opener && !props.initialMessage && !starting.value && !error.value);

async function start(message = props.initialMessage || '') {
  if (starting.value) {
    return;
  }
  // ── onboarding: a discussion starts the coding agent, asked for here if it is not set up ──
  if (!await requireSetup(['agent'], 'A discussion starts your coding agent.')) {
    return;
  }
  // ── end onboarding ──
  starting.value = true;
  error.value = '';
  const title = props.titleFor ? props.titleFor(message) : props.title;

  try {
    const existing = props.reuse ? (await listConversations(props.workspace).catch(() => [])).find((c) => c.title === title) : undefined;
    const conversation = existing || await startDiscussion(props.workspace, title, props.context, props.from, message);

    current.value = conversation.id;
    draft.value = '';
    // Kept as it is now, once: the comment or the code may change or go before the discussion is read again.
    keepAnchor(conversation.id, props.anchor).catch(() => false);
    emit('session', conversation.id, title);
    focusConversation(conversation.id);
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    starting.value = false;
  }
}

function send() {
  const message = draft.value.trim();

  if (message) {
    start(message);
  }
}

/** Its conversation, reattached (taking the cursor only when a press asked for it) or started as it was asked for. */
function wake(pressed: boolean) {
  if (current.value) {
    if (pressed) {
      focusConversation(current.value);
    }
  } else if (!props.opener || props.initialMessage) {
    start();
  }
}

/** The row's Open: the sheet on a phone, the whole discussion on a desktop. */
function openRow() {
  if (narrow.value) {
    openSheet();
  }
  if (asRow.value) {
    asRow.value = false;
    wake(true);
  }
}

watch(() => props.collapsed, (now) => {
  if (!now && asRow.value) {
    asRow.value = false;
    wake(false);
  }
});

/** A landing's raise: on a phone, the sheet up and the conversation drawn, the cursor left to the landing. */
function raise() {
  if (!narrow.value) {
    return;
  }
  openSheet();
  if (asRow.value) {
    asRow.value = false;
    wake(false);
  }
}

/**
 * What the sheet says it is about, at its top: the snapshot kept when the discussion started, else the pull request's
 * anchor now, else what the caller drew; with what happened to it since. Reads only, once per sheet.
 */
const sheetAnchor = ref<any>(null);

async function readSheetAnchor() {
  const given: any = anchorSnapshot(props.anchor || null);
  const comment = given && ['finding', 'draft', 'reply', 'thread'].includes(given.kind);
  const want = comment
    ? { kind: given.kind, id: Number(given.commentId) }
    : given?.kind === 'lines' ? {
      kind: 'lines', path: given.path, line: given.line, startLine: given.startLine || null, side: given.side,
    } : null;
  const [kept, lookup] = await Promise.all([
    current.value ? keptAnchor(current.value).catch(() => null) : null,
    want && given?.pr ? lookAnchor(given.repo, given.pr, want, 4000).catch(() => null) : null,
  ]);
  const shown = anchorShown(kept, lookup, want);
  const anchor = shown.anchor || given;

  sheetAnchor.value = anchor ? { anchor, since: shown.since, kept: !!kept } : null;
}

watch(sheet, (up) => {
  if (up) {
    readSheetAnchor();
  }
});

function openSheet() {
  if (!narrow.value || sheet.value) {
    return;
  }
  sheet.value = true;
  try {
    history.pushState({ ...(history.state || {}), devDiscussionSheet: true }, '');
    sheetInHistory = true;
  } catch { /* a browser that will not take the entry still gets a sheet with a close button */ }
}

function closeSheet() {
  if (!sheet.value) {
    return;
  }
  sheet.value = false;
  if (sheetInHistory) {
    sheetInHistory = false;
    history.back();
  }
}

/** The phone's back gesture, while the sheet is up: down it comes, and the page stays where it was. */
function onSheetPop() {
  if (sheet.value && sheetInHistory) {
    sheetInHistory = false;
    sheet.value = false;
  }
}

onMounted(() => {
  stopRows = onConversations((answer) => {
    row.value = (answer?.conversations || []).find((c: any) => c?.id === current.value) || null;
    // The divider's place is taken once, when there is something unread to put it over.
    if (newSince.value === null && unread.value) {
      const read = Date.parse(conversationReadAt(marks.value.discussions, current.value)) || 0;

      newSince.value = new Date(Math.max(read, Date.now() - DISCUSSION_LOOKBACK_MS)).toISOString();
    }
  });
  stopMarks = onReadMarks((now) => {
    marks.value = now;
  });
  if (!asRow.value) {
    wake(true);
  }
  stopNarrow = onNarrowChange((now) => {
    narrow.value = now;
    if (!now) {
      closeSheet();
    }
  });
  window.addEventListener('popstate', onSheetPop);
  (root.value?.$el || root.value)?.addEventListener?.('dev-discussion-open', raise);
  if (narrow.value && props.sheetOnMount) {
    nextTick(openSheet);
  }
});

onBeforeUnmount(() => {
  stopRows();
  stopMarks();
  stopNarrow();
  window.removeEventListener('popstate', onSheetPop);
  (root.value?.$el || root.value)?.removeEventListener?.('dev-discussion-open', raise);
  // Closed (×) while it was up: the entry it pushed goes with it, or back would land on nothing.
  if (sheetInHistory) {
    sheetInHistory = false;
    history.back();
  }
});
</script>

<template>
  <!-- A flex column of fixed height (or the dock's): the header and banner fixed, the conversation the rest. -->
  <Box
    ref="root"
    bordered
    radius="ctl"
    tone="surface"
    :fill="!narrow && !asRow"
    :data-conversation="current || null"
    :data-unread="unread || null"
    @pointerdown.capture="readIt"
    @input.capture="readIt"
    :min-height="height"
    :max-height="height"
    clip
    data-testid="code-discussion"
    :data-tall="capped && tall ? 'true' : null"
    :data-collapsed="asRow ? 'true' : null"
  >
    <Stack
      gap="0"
      :fill="!narrow && !asRow"
    >
      <Box
        ref="header"
        pad="2"
        tone="sunk"
        :shrink="false"
      >
        <Row
          gap="3"
          align="center"
        >
          <UiText
            size="xs"
            weight="semibold"
            nowrap
          >
            Discussion
          </UiText>
          <UiText
            mono
            size="xs"
            tone="accent"
            truncate
            :title="where"
          >
            {{ where }}
          </UiText>
          <Spacer />
          <!-- What a caller adds beside the close: a Jira conclusion's Re-read, for one. -->
          <slot name="actions" />
          <!-- Secondary: the item's own Mark good beside it stays the one filled button. -->
          <UiButton
            v-if="narrow ? !sheet : asRow"
            variant="secondary"
            size="small"
            data-testid="discussion-sheet-open"
            @click="openRow"
          >
            Open
          </UiButton>
          <UiButton
            v-if="capped"
            variant="link"
            size="small"
            data-testid="discussion-taller"
            @click="toggleTall"
          >
            {{ tall ? 'Shorter ▴' : 'Taller ▾' }}
          </UiButton>
          <UiIconButton
            icon="icon-close"
            size="sm"
            aria-label="Close the discussion (the conversation keeps running)"
            @click="emit('close')"
          />
        </Row>
      </Box>
      <template v-if="!narrow && !asRow">
        <UiBanner
          v-if="error"
          color="error"
          :label="error"
        />
        <Box fill>
          <!-- The opener: the conversation starts with what is written here. -->
          <Box
            v-if="waiting"
            pad="3"
          >
            <Stack gap="2">
              <UiTextarea
                v-model="draft"
                :rows="3"
                :placeholder="`${ placeholder } Ctrl+Enter asks.`"
                :aria-label="`Your question about ${ where }`"
                autofocus
                @keydown.enter.ctrl.prevent="send"
                @keydown.enter.meta.prevent="send"
              />
              <Row gap="2">
                <UiButton
                  size="small"
                  variant="primary"
                  :disabled="!draft.trim()"
                  @click="send"
                >
                  Ask
                </UiButton>
              </Row>
            </Stack>
          </Box>
          <Box
            v-else-if="!current"
            pad="4"
          >
            <Row
              gap="3"
              align="center"
              justify="center"
            >
              <UiSpinner
                v-if="starting"
                size="sm"
                :label="`Opening a conversation about ${ where }…`"
              />
              <UiButton
                v-else-if="error"
                variant="primary"
                size="small"
                @click="start()"
              >
                Try again
              </UiButton>
            </Row>
          </Box>
          <StudioTerminal
            v-else
            :key="current"
            :session="current"
            :command="paneCommand(workspace, current)"
          />
        </Box>
      </template>
    </Stack>
  </Box>

  <UiModal
    v-if="narrow && sheet"
    size="large"
    :padded="false"
    fill
    :title="`Discussion: ${ where }`"
    @close="closeSheet"
  >
    <template #title>
      <Row
        gap="2"
        align="center"
      >
        <UiText weight="semibold">
          Discussion
        </UiText>
        <UiText
          mono
          size="xs"
          tone="accent"
          truncate
        >
          {{ where }}
        </UiText>
      </Row>
    </template>
    <template #head>
      <slot name="actions" />
    </template>
    <!-- What it is about over the conversation, which keeps the rest of the height and alone scrolls its history. -->
    <Stack
      gap="0"
      fill
      data-testid="discussion-sheet"
      :data-conversation="current || null"
    >
      <template v-if="sheetAnchor">
        <DiscussionContext
          :anchor="sheetAnchor.anchor"
          :since="sheetAnchor.since"
          :kept="sheetAnchor.kept"
        />
        <Divider />
      </template>
      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />
      <Box
        v-if="waiting"
        pad="3"
      >
        <Stack gap="2">
          <UiTextarea
            v-model="draft"
            :rows="3"
            :placeholder="placeholder"
            :aria-label="`Your question about ${ where }`"
            @keydown.enter.ctrl.prevent="send"
          />
          <Row gap="2">
            <UiButton
              size="small"
              variant="primary"
              :disabled="!draft.trim()"
              @click="send"
            >
              Ask
            </UiButton>
          </Row>
        </Stack>
      </Box>
      <Box
        v-else-if="!current"
        pad="4"
      >
        <Row
          gap="3"
          align="center"
          justify="center"
        >
          <UiSpinner
            v-if="starting"
            size="sm"
            :label="`Opening a conversation about ${ where }…`"
          />
          <UiButton
            v-else-if="error"
            variant="primary"
            size="small"
            @click="start()"
          >
            Try again
          </UiButton>
        </Row>
      </Box>
      <Box
        v-else
        fill
      >
        <StudioTerminal
          :key="current"
          :session="current"
          :command="paneCommand(workspace, current)"
        />
      </Box>
    </Stack>
  </UiModal>
</template>
