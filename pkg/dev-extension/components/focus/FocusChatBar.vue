<script setup lang="ts">
/**
 * The bar across the bottom: the conversation, and the only thing on the page that is not a card.
 *
 * Two states, one element. Shut it is a single line you type into - quiet enough to read past,
 * and still a chat: what you type goes to the agent, Enter sends it, and the line says when
 * claude is working or waiting on you. Open it is the conversation itself over the dimmed deck,
 * because the card is still the subject.
 *
 * It used to be a *launcher*. Shut, it was a button reading `Ask about "<card>"`; pressed, it
 * revealed the product's whole conversation pane - the drawer's chat, with the drawer's own
 * composer, its terminal toggle and its idea of layout - handed in through a `history` slot and
 * then dressed with 155 lines of overrides keyed on `.mc-chat--skin-loop` (design/focus-chat.css,
 * deleted with this change) to look like this. So a bar that was meant to be a chat was a button
 * in front of a different chat, and the one thing it could not do was be typed into.
 *
 * What makes this possible without a second chat is chat-conversation.ts: the transcript, the
 * live state, the send path, the queue, the pending reconciling and the questions are a
 * composable now, and this file and ChatPane.vue are two skins over one of them. So what you
 * ask here is in the same conversation as what you ask anywhere else, accounted for the same
 * way, and still there tomorrow - which was the right instinct in the note this replaces, now
 * achieved by sharing the conversation rather than by embedding the view.
 *
 * Settings sits at one end and the queue at the other, and both stay put across the change of
 * state so the bar does not rearrange itself under the pointer.
 */
import {
  computed, nextTick, onBeforeUnmount, onMounted, ref, watch,
} from 'vue';
import {
  Box, Card, Row, Spacer, Stack, UiBadge, UiButton, UiChip, UiCode, UiDot, UiText,
} from '../../ui';
import AppIcon from '../icons/AppIcon.vue';
import ChatTurns from '../chat/ChatTurns.vue';
import SubagentPanel from '../chat/SubagentPanel.vue';
import ChatComposer from '../chat/ChatComposer.vue';
import ChatQuestion from '../chat/ChatQuestion.vue';
import { useConversation } from '../../chat-conversation';
import { readLook } from '../../look';
import { AGENT_NS } from '../../pod';
import { AGENT_CONTAINER } from '../../agent';

const props = defineProps<{
  open: boolean;
  /** The card the chat would be about, for the line that says so. */
  about?: string;
  /**
   * That card written out, for the button that puts it in the message.
   *
   * One conversation serves the whole deck, so a question typed here arrives with no idea which
   * card was on screen when it was asked. Rather than prepending this to everything - most
   * messages are a follow-up in a thread that already knows - it is a button, and what it adds
   * is ordinary text the person can edit or delete.
   */
  context?: string;
  /**
   * The conversation this bar is: the agent pod's own, or a workspace's when a card with one
   * is asked about. Empty until the page makes one, which it does on the first open or ask -
   * arriving at the Focus page should not start a conversation.
   */
  session?: string;
  /**
   * The argv for a conversation that is not one of the agent pod's own. A workspace's runs in
   * the agent pod but in that workspace's checkout, which is a different `shell.sh` line - see
   * `paneCommand` in conversations.ts.
   */
  command?: string[] | null;
}>();

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void;
  /** Somebody typed into the shut bar before the page had made a conversation. */
  (e: 'wake'): void;
}>();

/* ── The conversation ─────────────────────────────────────────────────────────────────────── */

/**
 * One conversation for this bar, switched rather than recreated.
 *
 * `enabled` is what keeps the page cheap: a poll is an exec into a pod every 1.5 seconds, and
 * the bar is on screen from the moment Focus loads while the conversation behind it is not made
 * until somebody opens or asks. So the bar reads nothing until it has a session.
 */
const chat = useConversation(() => ({
  session:   props.session || '',
  mode:      'claude' as const,
  command:   props.command || null,
  namespace: AGENT_NS,
  container: AGENT_CONTAINER,
  imageDir:  '/workspace/.images',
  home:      '/workspace/.home',
  label:     'the agent',
  enabled:   !!props.session,
}));

// Destructured so the template reads them as plain names: a ref inside an object is not
// unwrapped in a template, only a top-level one is.
const {
  turns, working, pane, draft, draftImages, canSend, sending, slashMatches, slashSpot, caret,
  grew, restarted, attached, file, error, pasting, pending, modelInfo,
} = chat;

/** Subagents at work, said under claude's own working row (ChatTurns). */
// Everything running beside the conversation (subagents.mjs), for the capped live strip and its panel.
const subagentRows = computed(() => chat.subagents.value);
const subagentsAt = ref<Element | null>(null);
const subagentsOpen = ref(false);

function openSubagents(from: Element | null): void {
  subagentsAt.value = from;
  subagentsOpen.value = true;
}

/** The log's own preferences, shared with every other chat in the dashboard. See look.ts. */
const look = ref(readLook());

const composer = ref<InstanceType<typeof ChatComposer> | null>(null);
// Not `turns`: that name is already the conversation's messages, and a template ref of
// the same name would assign the component instance over the array.
const turnsView = ref<InstanceType<typeof ChatTurns> | null>(null);

/**
 * What the shut line says when it is empty.
 *
 * It is a placeholder now rather than a sentence on a button, which is the difference between
 * "press this to ask" and "ask". Named after the card when there is one, because that is what
 * nine of ten questions from this deck are about.
 */
const hint = computed(() => (props.about ? `Ask about \u201c${ props.about }\u201d` : 'Ask the agent about anything here'));

/** The short word for what is going on: the shut bar's chip, and the open bar's status line. */
const doing = computed<{ kind: string; text: string } | null>(() => {
  if (error.value) {
    return { kind: 'error', text: error.value.slice(0, 90) };
  }
  if (pasting.value) {
    return { kind: 'busy', text: pasting.value };
  }
  if (pane.value.dialog) {
    return { kind: 'ask', text: `${ chat.cli.value === 'agy' ? 'Antigravity' : 'Claude' } is waiting for you` };
  }
  if (working.value) {
    return { kind: 'busy', text: pane.value.status || 'Working' };
  }
  if (!props.session) {
    return null;
  }
  if (pane.value.gone) {
    return { kind: 'error', text: 'Claude is not running in this conversation' };
  }
  if (pending.value.some((p: { failed?: boolean }) => p.failed)) {
    return { kind: 'error', text: 'A message was not delivered' };
  }

  return null;
});

/** What the log says when there is nothing in it, which depends on why there is nothing. */
const nothing = computed(() => {
  if (!props.session) {
    return 'Starting a conversation\u2026';
  }
  if (!attached.value) {
    return 'Nothing is running in this conversation yet. Say something to start it.';
  }
  if (!file.value) {
    return 'Waiting for the conversation to begin.';
  }

  return 'Nothing has been said yet.';
});

/* ── Typing and sending ───────────────────────────────────────────────────────────────────── */

function setOpen(open: boolean): void {
  emit('update:open', open);
}

/**
 * Typing into the shut bar before the page has made a conversation.
 *
 * The page makes one on the first open or ask, and typing is an ask that has not finished yet -
 * so the first keystroke wakes it, and by the time Enter is pressed there is somewhere for the
 * message to go. Without this the first thing anybody typed went nowhere, which is the failure
 * this bar is meant to be the end of.
 */
/** Put the card's own description at the top of what is being written. */
function addContext(): void {
  const text = props.context || '';

  if (!text || draft.value.includes(text.trim().split('\n')[0])) {
    return;
  }
  onDraft(text + draft.value);
  setOpen(true);
  nextTick(() => composer.value?.focus?.());
}

function onDraft(text: string): void {
  draft.value = text;
  if (text && !props.session) {
    emit('wake');
  }
}

/**
 * Wait for the page to hand over a conversation id.
 *
 * Polled rather than watched because this is called from a handler rather than from setup, and
 * a `watch` created there is a watcher outside the component's scope - it would have to be
 * stopped by hand and would leak the first time an early return forgot to.
 */
async function waitForSession(timeoutMs = 8000): Promise<boolean> {
  const until = Date.now() + timeoutMs;

  // Asked once and then waited for. Asking on every turn of the loop would be eight requests
  // for one conversation, and the page's own guard is the only thing stopping that becoming
  // eight conversations - see `wakeChat` in pages/Focus.vue. One is clearer than two.
  emit('wake');
  while (!props.session && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 120));
  }

  return !!props.session;
}

async function onSend(): Promise<void> {
  // Or `send` would paste into a pane whose id is the empty string.
  if (!props.session && !await waitForSession()) {
    return;
  }
  await chat.send();
}

/**
 * A card asking something, through the bar rather than past it.
 *
 * Every "ask" on every card in this deck - `Which ones matter?`, `Is it safe?`, `What changed?`,
 * `Who should review this?` - used to queue its prompt through the agent API and then open the
 * shell's terminal drawer over the card you had just asked about. They come through here now, so
 * a card's question is accounted for exactly like one typed: it shows as yours, it is reconciled
 * against the transcript, and the answer arrives in the bar that is already on screen. See
 * pages/Focus.vue.
 */
async function ask(prompt: string): Promise<boolean> {
  if (!props.session && !await waitForSession()) {
    return false;
  }
  setOpen(true);

  return chat.ask(prompt);
}

function focusBox(): void {
  composer.value?.focus();
}

/** Opening is also focusing: the first thing anybody does with an open chat is type in it. */
watch(() => props.open, (open) => {
  if (!open) {
    return;
  }
  nextTick(focusBox);
  /*
   * And at the bottom, where the newest message is.
   *
   * The history is `v-if="open"`, so every open mounts the scroller fresh at the top - which on
   * a conversation of any length means opening it shows a thread from hours ago.
   *
   * Not on `nextTick`, which is what the first attempt did and why it did nothing: the panel
   * grows from zero through a height transition, so one tick after the open its scroller is
   * still 0px tall and `scrollTop = scrollHeight` has nothing to move. This keeps asking until
   * the box has a height and the scroll takes, and gives up rather than spinning.
   */
  let tries = 0;
  const toEnd = () => {
    turnsView.value?.scrollToEnd(true);
    tries += 1;
    if (tries < 24 && !turnsView.value?.atBottom) {
      requestAnimationFrame(toEnd);
    }
  };

  requestAnimationFrame(toEnd);
});

/** An image pasted into the box: into the pod beside the pane, its path into the message. */
function onPaste(event: ClipboardEvent): void {
  const images = [...(event.clipboardData?.items || [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/'));

  if (!images.length) {
    return;
  }
  event.preventDefault();
  images.forEach((item) => chat.attachImage(item.getAsFile()));
}

function onCode(text: string): void {
  chat.code.value = text;
  chat.submitCode();
}

/**
 * The two answers that are not part of the conversation, and were being dropped.
 *
 * You can type anything into this box, including the things Claude Code answers somewhere other
 * than the conversation. `/cost` and `/status` print to the terminal and nowhere else, so the
 * conversation reads the pane back and hands over a `panel`; `/mcp` and `/permissions` open a
 * full-screen picker in the pane that no chat can draw, and the conversation says so with
 * `takenOver`. The drawer has a modal for the first and a warning with an Escape button for the
 * second. The bar had neither, so typing `/cost` into it did nothing anybody could see and
 * typing `/mcp` left the pane in a picker that ate every message typed afterwards.
 *
 * One line and a way out is enough here: the deck is not where somebody drives a terminal UI,
 * and the whole of `/usage` does not belong over a card. Escape is the one control that always
 * has to exist.
 */
const panel = chat.panel;
const takenOver = chat.takenOver;

function closePanel(): void {
  chat.panel.value = null;
}

/**
 * A path in what was said.
 *
 * The bar has no file viewer of its own - that is the drawer's, and a modal over a modal over
 * the deck is three layers for one file - so this says where it is and, when it is gone, says
 * that instead. Which is the half of it that matters: a path an agent named an hour ago is
 * usually either in the workspace or deleted, and silence does not distinguish them.
 */
const noted = ref('');
let noteTimer: ReturnType<typeof setTimeout> | null = null;

async function onPath(path: string): Promise<void> {
  const there = await chat.pathExists(path).catch(() => false);

  noted.value = there ? path : `${ path } is not in the workspace (any more).`;
  if (noteTimer) {
    clearTimeout(noteTimer);
  }
  noteTimer = setTimeout(() => {
    noted.value = '';
  }, 6000);
}

const barEl = ref<HTMLElement | null>(null);
let lastKbInset = 0;

function onViewport(): void {
  const vv = window.visualViewport;
  const raw = barEl.value as unknown as { $el?: HTMLElement } | HTMLElement | null;
  const el = raw && '$el' in raw ? raw.$el : raw;

  if (!vv || !el) {
    return;
  }
  const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));

  el.style.setProperty('--kb-inset', `${ covered }px`);
  el.style.setProperty('--vv-height', `${ Math.round(vv.height) }px`);
  if (Math.abs(covered - lastKbInset) >= 12) {
    lastKbInset = covered;
    requestAnimationFrame(() => turnsView.value?.scrollToEnd());
  }
}

onMounted(() => {
  window.visualViewport?.addEventListener('resize', onViewport);
  window.visualViewport?.addEventListener('scroll', onViewport);
  onViewport();
});

onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener('resize', onViewport);
  window.visualViewport?.removeEventListener('scroll', onViewport);
});

defineExpose({ ask, focus: focusBox });
</script>

<template>
  <Transition name="veil">
    <Box v-if="open" backdrop @click="setOpen(false)" />
  </Transition>

  <Box ref="barEl" as="section" :elevated="open" aria-label="The conversation">
    <Card pad="2" gap="2" tone="raised">
      <Transition name="history">
        <Stack v-if="open" gap="2">
          <Row gap="2" align="center">
            <AppIcon name="sparkle" :size="14" />
            <UiBadge v-if="about" size="sm" tone="muted" :title="about">about {{ about }}</UiBadge>
            <UiChip
              v-if="context"
              size="xs"
              title="Put this card's details into the message"
              @click="addContext"
            >
              <AppIcon name="plus" :size="12" />
              Add this card
            </UiChip>
            <Spacer />
          </Row>

          <Box fill scroll="y" max-height="min(52dvh, 460px)">
            <ChatTurns
              ref="turnsView"
              :turns="turns"
              :working="working"
              :status="pane.status"
              :subagents="subagentRows"
              :turn-at="chat.turnAt.value"
              :empty="nothing"
              :times="look.times"
              :tool-io="look.toolIo"
              :thoughts="look.thoughts"
              :commands="look.commands"
              :grew="grew"
              :restarted="restarted"
              :thumb="chat.thumbFor"
              @resend="chat.resend($event)"
              @discard="chat.discard($event)"
              @path="onPath"
              @stop="chat.stop()"
              @subagents="openSubagents"
            />
            <SubagentPanel
              :open="subagentsOpen"
              :anchor="subagentsAt"
              :rows="subagentRows"
              :turn-at="chat.turnAt.value"
              :viewable="false"
              @close="subagentsOpen = false"
            />
          </Box>

          <ChatQuestion
            v-if="pane.dialog"
            :dialog="pane.dialog"
            @choose="chat.choose($event)"
            @next="chat.nextQuestion()"
            @code="onCode"
          />

          <Card v-if="takenOver" pad="2" tone="warning">
            <Row gap="2" align="center">
              <Row fill>
                <UiText size="xs" truncate>Claude Code is showing something here the chat cannot draw.</UiText>
              </Row>
              <UiButton variant="secondary" size="small" title="Send Escape to close it" @click="chat.escapePane()">Escape</UiButton>
            </Row>
          </Card>

          <Card v-if="panel" pad="2" gap="2">
            <Row gap="2" align="center">
              <Row fill>
                <UiText size="xs" weight="semibold" mono truncate>{{ panel.title }}</UiText>
              </Row>
              <UiButton variant="secondary" size="small" title="Close" aria-label="Close" @click="closePanel">Close</UiButton>
            </Row>
            <UiCode block>{{ panel.text }}</UiCode>
          </Card>

          <UiText
            v-if="noted || doing"
            as="p"
            size="xs"
            :tone="doing?.kind === 'error' ? 'error' : (doing?.kind === 'ask' ? 'attention' : 'muted')"
            truncate
          >
            {{ noted || doing?.text }}
          </UiText>
          <UiText v-if="modelInfo.spelled" as="p" size="xs" tone="muted" role="note" :title="modelInfo.title" truncate>
            {{ modelInfo.spelled }}
          </UiText>
        </Stack>
      </Transition>

      <Row gap="2" align="center">
        <UiChip
          v-if="!open && doing"
          size="xs"
          :tone="doing.kind === 'error' ? 'error' : (doing.kind === 'ask' ? 'attention' : 'accent')"
          :title="doing.text"
          @click="setOpen(true)"
        >
          <UiDot
            size="sm"
            :tone="doing.kind === 'error' ? 'error' : (doing.kind === 'ask' ? 'attention' : 'accent')"
            :pulse="doing.kind === 'busy'"
          />
          <UiText size="xs" truncate>{{ doing.text }}</UiText>
        </UiChip>
        <AppIcon v-else-if="!open" name="sparkle" :size="15" />

        <Row fill>
          <ChatComposer
            ref="composer"
            :model-value="draft"
            :images="draftImages"
            :single="!open"
            :placeholder="open ? undefined : hint"
            :busy="working"
            :sending="sending"
            :can-send="canSend"
            :matches="slashMatches"
            :typing="!!slashSpot"
            @update:model-value="onDraft"
            @caret="caret = $event"
            @pick="chat.pickCommand($event)"
            @paste="onPaste"
            @send="onSend"
            @expand="setOpen(true)"
          />
        </Row>
      </Row>
    </Card>
  </Box>
</template>
