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
 * - On a phone the conversation opens in the conversation dialog every conversation opens in
 *   (ConversationModal): the whole screen, "Discussing: <file>:<line>" and the Terminal/Chat switch in
 *   its header, the phone's back gesture to take it down. It comes up by itself when the discussion was
 *   opened by a press (`sheetOnMount`), not when it was put back after a reload. Closing it closes the
 *   discussion (`close`), as the item's Discuss does on a desktop; the conversation keeps running.
 *
 * - With `collapsed` it starts folded on every width: nothing drawn, started or focused until it is shown (a
 *   discussion put back with the view, with nothing new in it). The prop going false while it is folded (an answer
 *   arrived unread) draws it whole on a desktop, without taking the cursor.
 *
 * - Folded, or on a phone with its dialog down, it draws nothing: the item's own Discuss (DiscussButton) shows it
 *   (`show`, exposed), and hears whether it is on screen from `shown`. It drew a row of its own there ("Discussion
 *   <file> Open ×"), which the person asked to go (2026-12-05): the Discuss button toggles the discussion instead.
 *
 * - On a desktop, without `fill`, it is one fixed height (`--dev-discussion-height`), whatever the
 *   conversation's length: only the transcript scrolls, the composer stays in view at its foot, and
 *   nothing under the discussion moves as replies arrive (2026-11-27: "findings discussion chats are
 *   growing indefinitely"). Taller makes it most of the screen while it is open.
 *
 * `session` is emitted once there is a conversation, with the title it was given; `close` from × (or the phone's
 * dialog going), which leaves the conversation running; `shown` whenever it comes on screen or goes from it.
 *
 * `anchor` is what the discussion is about, kept with it when it starts (discussion-anchor.ts): the comment and the
 * code around it, so a link to the discussion can show them after they change or go. A phone's dialog does not draw
 * them: its header names the place ("Discussing: <file>:<line>"), and the transcript and the composer keep the screen
 * (the person, 2026-12-05: "The discuss modal doesn't need to show the relevant code in the modal on mobile"). A
 * caller whose discussion has no place on the screen behind the dialog puts what it was about at the dialog's top
 * (`sheet-top`): the pull request view's discussion whose comment is gone, drawn at its Conversation tab's top
 * (WorkspacePr), which the dialog would otherwise cover (the person, 2026-12-22: "not a separate modal with the
 * discussion and no context").
 *
 * A landing raises it with a `dev-discussion-open` event on its box (WorkspaceRail landOnDiscussion): it is drawn (on a
 * phone, its dialog comes up) without taking the cursor, so the landing can light its first unread turn.
 */
import {
  computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch,
} from 'vue';
import {
  Box, Row, Spacer, Stack, UiBanner, UiButton, UiIconButton, UiSpinner, UiText, UiTextarea,
} from '../../ui';
import StudioTerminal from '../StudioTerminal.vue';
import ConversationModal from '../ConversationModal.vue';
import ConversationViewSwitch from '../ConversationViewSwitch.vue';
import { CONVERSATION_HEAD, createConversationHead } from '../../conversation-head';
import { conversationModalDiscussionHeading } from '../../conversation-modal.mjs';
import { focusConversation } from '../../chat-focus';
import { paneCommand, listConversations, onConversations } from '../../conversations';
import { onReadMarks, markConversationRead } from '../../conversation-reads';
import { conversationUnread, conversationReadAt, DISCUSSION_LOOKBACK_MS } from '../../conversation-unread.mjs';
import { startDiscussion } from '../../reviews';
import { useNarrow } from '../../design/narrow';
import type { ConversationOrigin } from '../../agent';
import { requireSetup } from '../../setup-status';
import { keepAnchor } from '../../discussion-anchor';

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
  (e: 'shown', on: boolean): void;
}>();

const current = ref(props.session || '');
const starting = ref(false);
const error = ref('');
const draft = ref('');
/** Phone-width, where the discussion is the conversation dialog over the page rather than a box. */
const narrow = useNarrow();
/** On a phone, whether its dialog is up; with it down the discussion draws nothing, and its Discuss shows it. */
const sheet = ref(false);

watch(narrow, (now) => {
  // Wide again: the box takes the dialog's place, and the discussion stays open.
  if (!now) {
    sheet.value = false;
  }
});

/** The desktop box's header, where its pane's Terminal/Chat switch goes (conversation-head.ts); the dialog has its own. */
const head = createConversationHead();

provide(CONVERSATION_HEAD, head);

/** What the dialog's header says: "Discussing: <file>:<line>", and the whole place under it. */
const heading = computed(() => conversationModalDiscussionHeading(props.where));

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

/** Folded (`collapsed`) until it is shown: decided as it mounts, and never folded again under the person. */
const asRow = ref(props.collapsed);
/** The box is drawn: a desktop's, unfolded. */
const drawn = computed(() => !narrow.value && !asRow.value);
/** On screen: the box on a desktop, the dialog on a phone. */
const shown = computed(() => (narrow.value ? sheet.value : !asRow.value));

/** Taller pressed: the box is most of the screen rather than the cap, for as long as it is open. */
const tall = ref(false);
/** The header, which Taller brings to the top of whatever scrolls around the discussion. */
const header = ref<any>(null);
/** The cap applies on a desktop to a discussion that is not given a height (the change view's dock gives one). */
const capped = computed(() => !props.fill && drawn.value);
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
    // An agent that did not come up is said, and the draft kept: read as "no such discussion", it made a second one.
    const existing = props.reuse ? (await listConversations(props.workspace, { wake: true, again: true }).catch((e) => {
      if (e?.agentDown) {
        throw e;
      }

      return [];
    })).find((c) => c.title === title) : undefined;
    const conversation = existing || await startDiscussion(props.workspace, title, props.context, props.from, message);

    // None yet when agents-api could not take the message (W5): the workspace's setup keeps and sends it, and says so.
    if (!conversation) {
      draft.value = '';

      return;
    }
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

/** Its Discuss, pressed while it is there but not on screen: the dialog on a phone, the whole box on a desktop. */
function show(pressed = true) {
  if (narrow.value) {
    sheet.value = true;
  }
  if (asRow.value) {
    asRow.value = false;
    wake(pressed);
  } else if (pressed && current.value) {
    focusConversation(current.value);
  }
}

defineExpose({ show });

watch(() => props.collapsed, (now) => {
  if (!now && asRow.value) {
    asRow.value = false;
    wake(false);
  }
});

/** A landing's raise: the conversation drawn (on a phone, its dialog up), the cursor left to the landing. */
function raise() {
  show(false);
}

function openSheet() {
  if (narrow.value) {
    sheet.value = true;
  }
}

/**
 * Its dialog went (×, Escape, the back gesture, or another conversation took its place): the discussion closes, as a
 * press on its Discuss closes it on a desktop. The conversation keeps running, and the item's Discuss opens it again.
 */
function closeSheet() {
  if (!sheet.value) {
    return;
  }
  sheet.value = false;
  emit('close');
}

watch(shown, (on) => emit('shown', on));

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
  (root.value?.$el || root.value)?.addEventListener?.('dev-discussion-open', raise);
  if (narrow.value && props.sheetOnMount) {
    nextTick(openSheet);
  }
  emit('shown', shown.value);
});

onBeforeUnmount(() => {
  stopRows();
  stopMarks();
  (root.value?.$el || root.value)?.removeEventListener?.('dev-discussion-open', raise);
  emit('shown', false);
});
</script>

<template>
  <!--
    A flex column of fixed height (or the dock's): the header and banner fixed, the conversation the rest. Folded, or
    on a phone, it draws nothing, and is only the place a landing finds the discussion by.
  -->
  <Box
    ref="root"
    :bordered="drawn"
    :radius="drawn ? 'ctl' : 'none'"
    :tone="drawn ? 'surface' : 'transparent'"
    :fill="drawn"
    :data-conversation="current || null"
    :data-unread="unread || null"
    @pointerdown.capture="readIt"
    @input.capture="readIt"
    :min-height="height"
    :max-height="height"
    :clip="drawn"
    data-testid="code-discussion"
    :data-tall="capped && tall ? 'true' : null"
    :data-collapsed="asRow ? 'true' : null"
    :data-shown="shown ? 'true' : null"
  >
    <Stack
      v-if="drawn"
      gap="0"
      fill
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
          <!-- Its pane's Terminal/Chat switch, in this header rather than over the transcript (conversation-head.ts). -->
          <ConversationViewSwitch
            :head="head"
            :session="current"
          />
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
      <template v-if="drawn">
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

  <!-- A phone: the conversation dialog every conversation opens in, its header "Discussing: <file>:<line>". -->
  <ConversationModal
    v-if="narrow && sheet"
    :title="heading.title"
    :about="heading.about"
    @close="closeSheet"
  >
    <template #actions>
      <slot name="actions" />
    </template>
    <!-- The conversation under a header that names its place: no code over it on a phone, but what a caller puts at its top. -->
    <Stack
      gap="0"
      fill
      data-testid="discussion-sheet"
      :data-conversation="current || null"
    >
      <slot name="sheet-top" />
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
  </ConversationModal>
</template>
