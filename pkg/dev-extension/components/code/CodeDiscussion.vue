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
 * `session` is emitted once there is a conversation, with the title it was given; `close` from ×,
 * which leaves the conversation running.
 */
import {
  computed, nextTick, onBeforeUnmount, onMounted, ref,
} from 'vue';
import {
  Box, Row, Spacer, Stack, UiBanner, UiButton, UiIconButton, UiModal, UiSpinner, UiText, UiTextarea,
} from '../../ui';
import StudioTerminal from '../StudioTerminal.vue';
import { focusConversation } from '../../chat-focus';
import { paneCommand, listConversations } from '../../conversations';
import { startDiscussion } from '../../reviews';
import { isNarrow, onNarrowChange } from '../../design/narrow';
import type { ConversationOrigin } from '../../agent';
import { requireSetup } from '../../setup-status';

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
}>(), {
  titleFor: null, from: '', initialMessage: '', session: '', reuse: false, opener: false, placeholder: 'What do you want to know?', fill: false, sheetOnMount: true,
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
  if (current.value) {
    focusConversation(current.value);
  } else if (!props.opener || props.initialMessage) {
    start();
  }
  stopNarrow = onNarrowChange((now) => {
    narrow.value = now;
    if (!now) {
      closeSheet();
    }
  });
  window.addEventListener('popstate', onSheetPop);
  if (narrow.value && props.sheetOnMount) {
    nextTick(openSheet);
  }
});

onBeforeUnmount(() => {
  stopNarrow();
  window.removeEventListener('popstate', onSheetPop);
  // Closed (×) while it was up: the entry it pushed goes with it, or back would land on nothing.
  if (sheetInHistory) {
    sheetInHistory = false;
    history.back();
  }
});
</script>

<template>
  <Box
    bordered
    radius="ctl"
    tone="surface"
    :fill="fill && !narrow"
    clip
  >
    <Stack
      gap="0"
      :fill="fill && !narrow"
    >
      <Box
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
          <UiButton
            v-if="narrow && !sheet"
            variant="primary"
            size="small"
            data-testid="discussion-sheet-open"
            @click="openSheet"
          >
            Open
          </UiButton>
          <UiIconButton
            icon="icon-close"
            size="sm"
            aria-label="Close the discussion (the conversation keeps running)"
            @click="emit('close')"
          />
        </Row>
      </Box>
      <template v-if="!narrow">
        <UiBanner
          v-if="error"
          color="error"
          :label="error"
        />
        <Box
          fill
          :min-height="fill ? '' : '360px'"
        >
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
    <StudioTerminal
      v-else
      :key="current"
      :session="current"
      :command="paneCommand(workspace, current)"
    />
  </UiModal>
</template>
