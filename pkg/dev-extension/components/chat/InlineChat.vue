<script setup lang="ts">
/**
 * One conversation, inside a card.
 *
 * The second skin over chat-conversation.ts, after the drawer's pane. The composable already
 * holds the transcript, the live state, the send path, the queue and the questions, so what is
 * here is layout: history, the question when there is one, and a box to type in - at the size of
 * a thing that sits inside a card rather than over the page.
 *
 * The conversation belongs to the thing it is about. Several can be open at once, because each
 * one is its own component with its own composable, and an agent waiting on an answer can be
 * answered where the question is rather than by leaving for the workspace page.
 *
 * What makes several affordable is `live`. A poll is an exec into a pod every 1.5 seconds, so a
 * chat that is collapsed or scrolled off reads nothing at all; the host says which one the
 * person is actually looking at. A conversation does not stop existing when it stops being
 * polled - it is a pane in the agent pod either way - so nothing is lost by going quiet.
 */
import { computed, nextTick, ref, watch } from 'vue';
import AppIcon from '../icons/AppIcon.vue';
import ChatTurns from './ChatTurns.vue';
import SubagentPanel from './SubagentPanel.vue';
import ChatComposer from './ChatComposer.vue';
import ChatQuestion from './ChatQuestion.vue';
import { useConversation } from '../../chat-conversation';
import { continueAfterInterrupted } from '../../chat-interrupted.mjs';
import { readLook } from '../../look';
import { room, roomAct } from '../../room';
import { ROOM_RUN_TAKEN_OUT, roomChatAction, roomChatWords } from '../../room-words.mjs';
import { AGENT_NS } from '../../pod';
import { AGENT_CONTAINER } from '../../agent';
import {
  Box, Card, Row, Stack, UiButton, UiCode, UiText,
} from '../../ui';

const props = withDefaults(defineProps<{
  /** The conversation this is: an id of a pane in the agent pod. */
  session: string;
  /** Its argv, when it runs in a workspace's checkout rather than the agent's own directory. */
  command?: string[] | null;
  /** Whether to read. False is a chat that is on the page but not being looked at. */
  live?: boolean;
  /** A line above the history saying which conversation this is. */
  title?: string;
}>(), {
  command: null, live: true, title: '',
});

const chat = useConversation(() => ({
  session:   props.session || '',
  mode:      'claude' as const,
  command:   props.command || null,
  namespace: AGENT_NS,
  container: AGENT_CONTAINER,
  imageDir:  '/workspace/.images',
  home:      '/workspace/.home',
  label:     'the agent',
  enabled:   !!props.session && props.live,
}));

// Destructured so the template reads them as plain names: a ref inside an object is not
// unwrapped in a template, only a top-level one is.
const {
  turns, working, pane, state, draft, draftImages, canSend, sending, canForceSend, forcing, slashMatches, slashSpot, caret,
  grew, restarted, attached, error, pending, paneTail, modelInfo, heldNote, chatLine, chatOut, keptLine, keptWords, wakeWords,
} = chat;
/** A conversation in line for room, as the drawer says it (chat-line.ts), and the one thing to do about it. */
const lineWords = computed(() => (chatLine.value ? roomChatWords(chatLine.value) : chatOut.value ? (chatOut.value.why || ROOM_RUN_TAKEN_OUT) : keptWords.value));
const placeInLine = computed(() => chatLine.value || keptLine.value);
const lineAction = computed(() => (placeInLine.value && !chat.typedBy.value ? roomChatAction(placeInLine.value, room.capacity) : null));
const lineBusy = ref(false);

async function actOnLine(): Promise<void> {
  if (!placeInLine.value || !lineAction.value) {
    return;
  }
  lineBusy.value = true;
  try {
    // Neither of its two is asked about first.
    await roomAct(lineAction.value.id, placeInLine.value, async() => null);
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    lineBusy.value = false;
  }
}
// A message the conversation has as a turn is drawn as that turn while it waits for its ack (hiddenByTurn): not waiting.
const waitingCount = computed(() => pending.value.filter((p) => !p.failed && !chat.hiddenByTurn(p)).length + (Array.isArray(state.value?.queue) ? state.value.queue.length : 0));
/** Whose conversation it is, for the turns' own words ("in Claude's queue"). */
const agentName = computed(() => (chat.cli.value === 'agy' ? 'Antigravity' : 'Claude'));

/** Subagents at work, said under claude's own working row (ChatTurns). */
// Everything running beside the conversation (subagents.mjs), for the capped live strip and its panel.
const subagentRows = computed(() => chat.subagents.value);
const subagentsAt = ref<Element | null>(null);
const subagentsOpen = ref(false);

function openSubagents(from: Element | null): void {
  subagentsAt.value = from;
  subagentsOpen.value = true;
}

/*
 * A message that went in and was never recorded, which means something in the pane ate it.
 *
 * The drawer has `takenOver` for this, and it would not have helped: that only fires when *you*
 * typed a manager command like `/mcp`, so a prompt claude raised itself - the "How is Claude
 * doing this session?" survey, a permission question the parser does not know, a recap waiting
 * to be dismissed - is detected nowhere. The pane stops accepting messages and the chat says
 * only "not recorded".
 *
 * So this hangs off the symptom rather than off a guess about what is in the pane: a turn that
 * failed is a turn claude never saw, whatever the reason. The pane's last lines go with it,
 * because the thing in the way is usually obvious once you can read it.
 *
 * Escape is offered and is not promised. Measured on the session survey, which is the one that
 * prompted this: Escape twice left it exactly where it was, and `0` - its own Dismiss - cleared
 * it at once. That shape is a dialog now (see `readPane`), so the common case should never
 * reach here; this is the net under the ones that are not.
 */
// A terminal's trouble: a structured chat has none, and its message that did not go says so on its own bubble.
const stuck = computed(() => !chat.structured.value && turns.value.some((turn) => turn.failed));

const look = ref(readLook());
const turnsView = ref<InstanceType<typeof ChatTurns> | null>(null);

// Open a thread and you want its last word, not its first.
watch(() => turns.value.length, (n, was) => {
  if (n && !was) {
    nextTick(() => turnsView.value?.scrollToEnd(true));
  }
});

/** What the history says before anything has been said in it. */
const nothing = computed(() => {
  if (!props.session) {
    return 'Starting a conversation…';
  }
  if (!attached.value && !chat.structured.value && !lineWords.value) {
    return 'Nothing is running here yet. Say something to start it.';
  }

  return 'Nothing has been said yet.';
});

function onPaste(event: ClipboardEvent): void {
  const images = [...(event.clipboardData?.items || [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/'));

  if (!images.length) {
    return;
  }
  event.preventDefault();
  images.forEach((item) => chat.attachImage(item.getAsFile()));
}

/** A click or tap into the text box (not its buttons): what warms a resting chat, where focus alone does not (CC-4). */
function onComposerPress(event: PointerEvent): void {
  if ((event.target as Element | null)?.closest?.('textarea')) {
    chat.composerPress();
  }
}

function onCode(text: string): void {
  chat.code.value = text;
  chat.submitCode();
}
</script>

<template>
  <Box as="section" aria-label="The conversation">
    <Stack gap="2">
      <Row v-if="title" gap="2" align="center">
        <AppIcon name="sparkle" :size="13" />
        <UiText size="xs" tone="muted" truncate :title="title">{{ title }}</UiText>
      </Row>

      <Box scroll="y">
        <ChatTurns
          ref="turnsView"
          :turns="turns"
          :working="working"
          :status="pane.status"
          :subagents="subagentRows"
          :turn-at="chat.turnAt.value"
          :agent="agentName"
          :empty="nothing"
          :times="look.times"
          :tool-io="look.toolIo"
          :thoughts="look.thoughts"
          :commands="look.commands"
          :grew="grew"
          :restarted="restarted"
          :thumb="chat.thumbFor"
          :asking="!!pane.dialog"
          :reconnecting="chat.reconnecting.value"
          @resend="chat.resend($event)"
          @continue="continueAfterInterrupted(chat)"
          @discard="chat.discard($event)"
          @stop="chat.stop()"
          @subagents="openSubagents"
        >
          <template #ask>
            <ChatQuestion
              v-if="pane.dialog"
              :dialog="pane.dialog"
              @choose="chat.choose($event)"
              @next="chat.nextQuestion()"
              @code="onCode"
            />
          </template>
        </ChatTurns>
        <SubagentPanel
          :open="subagentsOpen"
          :anchor="subagentsAt"
          :rows="subagentRows"
          :turn-at="chat.turnAt.value"
          :viewable="false"
          @close="subagentsOpen = false"
        />
      </Box>

      <!-- Its terminal has it: why a message here is refused, and the way on, as the drawer's status row has them. -->
      <Row v-if="state?.terminal" gap="2" align="center" wrap role="status" data-testid="chat-in-terminal">
        <UiText size="xs" tone="muted">{{ agentName }} is running in the terminal.</UiText>
        <UiButton
          v-if="chat.canBringBack.value"
          variant="link"
          size="xs"
          :busy="chat.connecting.value"
          :title="`Stops the terminal and what ${ agentName } is doing in it, and goes on in this chat`"
          data-testid="chat-bring-back"
          @click="chat.bringBack()"
        >
          Stop it and go on here
        </UiButton>
      </Row>
      <Row
        v-if="error && (canForceSend || forcing)"
        gap="2"
        align="center"
        justify="between"
        wrap
        data-testid="chat-dialog-refusal"
      >
        <UiText
          as="p"
          size="xs"
          tone="error"
          data-testid="chat-error"
        >
          {{ error }}
        </UiText>
        <Row
          fill
          justify="end"
        >
          <UiButton
            variant="secondary"
            size="small"
            reach
            :busy="sending"
            :disabled="sending || !canSend"
            title="Send your message directly to the agent, even if it looks like a prompt is open"
            data-testid="chat-send-anyway"
            @click="chat.forceSend()"
          >
            Send anyway
          </UiButton>
        </Row>
      </Row>
      <UiText v-else-if="error" as="p" size="xs" tone="error" data-testid="chat-error">{{ error }}</UiText>
      <Row v-else-if="lineWords || wakeWords" gap="2" align="center" wrap role="status" data-testid="chat-in-line">
        <UiText size="xs" :tone="placeInLine || !lineWords ? 'waiting' : 'muted'">{{ lineWords || wakeWords }}</UiText>
        <UiButton v-if="lineAction" variant="link" size="xs" :busy="lineBusy" data-testid="chat-line-action" @click="actOnLine">{{ lineAction.label }}</UiButton>
      </Row>
      <!-- Held for a socket that is not there: the drawer's own words for it (NT-1). -->
      <UiText v-else-if="heldNote" as="p" size="xs" tone="muted">{{ heldNote }}</UiText>
      <UiText v-else-if="waitingCount" as="p" size="xs" tone="muted">{{ waitingCount }} waiting to go in.</UiText>

      <!--
        Something in the pane is eating messages. Show what, and offer the way out.
        See `stuck`: the drawer's `takenOver` cannot see this case.
      -->
      <Card v-if="stuck" tone="warning" pad="2" gap="2">
        <UiText as="p" size="xs">
          The agent's terminal is showing something the chat cannot answer, so your message was not
          delivered. What it says is below. Escape clears most of these; a question with its own
          answers wants one of those instead, typed in the terminal.
        </UiText>
        <UiCode v-if="paneTail" block>{{ paneTail }}</UiCode>
        <Row gap="2">
          <UiButton size="small" variant="secondary" @click="chat.escapePane()">Send Escape</UiButton>
        </Row>
      </Card>

      <Row v-if="modelInfo.spelled" justify="end">
        <UiText as="p" size="xs" tone="muted" truncate role="note" :title="modelInfo.title">
          {{ modelInfo.spelled }}
        </UiText>
      </Row>

      <ChatComposer
        :model-value="draft"
        :images="draftImages"
        :busy="working"
        :sending="sending"
        :can-send="canSend"
        :matches="slashMatches"
        :typing="!!slashSpot"
        placeholder="Say something to the agent…"
        @update:model-value="draft = $event"
        @caret="caret = $event"
        @pick="chat.pickCommand($event)"
        @paste="onPaste"
        @send="chat.send()"
        @focusin="chat.composerFocus(true)"
        @focusout="chat.composerFocus(false)"
        @pointerdown="onComposerPress"
      />
    </Stack>
  </Box>
</template>
