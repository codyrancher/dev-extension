<script setup lang="ts">
/**
 * The conversation, scrolled.
 *
 * Everything about *what* a turn is comes in as a prop - the composable worked it out - so the
 * only things this owns are the two that are genuinely about being on a screen: where the
 * scroller is, and whether to follow the bottom.
 *
 * `grew` and `restarted` are counters rather than events because the conversation has no
 * emitter: it is a composable, and a host that watched a boolean would miss two polls that
 * landed in the same tick. A log follows the bottom only while the person is already there, so
 * reading back is never interrupted; a restart - the first load, a different conversation, a
 * subagent's transcript - goes to the bottom unconditionally, because that is where the
 * conversation is.
 *
 * Paths are handled by delegation rather than by a handler per link: `linkPaths` in chat.ts
 * writes `data-path` into the rendered HTML, and there are hundreds of them in a long log.
 */
import {
  computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, watch,
} from 'vue';
import ChatTurn from './ChatTurn.vue';
import SubagentStrip from './SubagentStrip.vue';
import {
  Box, Row, Stack, UiButton, UiChip, UiSpinner, UiText,
} from '../../ui';
import { appLinkPressed, thumbInto } from '../../chat';
import { isNarrow } from '../../design/narrow';
import { askTop, followsGrowth } from '../../chat-ask-pin.mjs';
import type { ConversationTurn } from '../../chat-conversation';

const props = defineProps<{
  turns: ConversationTurn[];
  /** claude is mid-turn, and what it says it is doing. */
  working?: boolean;
  /** Its socket dropped and is being opened again: a turn's Continue waits for it (ChatTurn). */
  reconnecting?: boolean;
  status?: string;
  /** Subagents at work, each said under claude's own working row: `{ id, description, last }`. */
  agents?: { id: string; description: string; last?: string }[];
  /** Everything running beside the conversation, as rows (subagents.mjs): the live strip's. */
  subagents?: any[];
  /** When the person's current turn began: what ended before it is the panel's, not the strip's list. */
  turnAt?: string;
  /** What to say when there is nothing yet, which depends on why there is nothing. */
  empty?: string;
  times?: boolean;
  toolIo?: boolean;
  thoughts?: boolean;
  /** A turn's Commands row open without being asked. */
  commands?: boolean;
  /** Whose conversation it is, for each turn's label: "Claude", "Antigravity". */
  agent?: string;
  /** Bumped by the conversation when a poll landed transcript, and when it landed a new one. */
  grew?: number;
  restarted?: number;
  /**
   * How a picture in the log is read, for its thumbnail: the conversation's `thumbFor`. Without
   * it a placeholder stays empty - which a pasted screenshot, drawn as its thumbnail alone, cannot
   * afford: it would be nothing at all (see linkPaths in chat.ts).
   */
  thumb?: (path: string) => Promise<string>;
  /** A question is up: the host's card (`#ask`) is drawn as the last of the history, and followed like it. */
  asking?: boolean;
}>();

const emit = defineEmits<{
  (e: 'resend', turn: ConversationTurn): void;
  (e: 'discard', turn: ConversationTurn): void;
  (e: 'path', path: string): void;
  (e: 'stop'): void;
  /** Continue, under a turn its CLI ended by itself (ChatTurn). */
  (e: 'continue'): void;
  /** "+N more" in the live strip: the host's panel of everything running, hung from that control. */
  (e: 'subagents', from: Element | null): void;
}>();

const log = ref<HTMLElement | { $el?: HTMLElement } | null>(null);
const ask = ref<HTMLElement | { $el?: HTMLElement } | null>(null);
const atBottom = ref(true);

function logEl(): HTMLElement | null {
  const v = log.value;

  return v && '$el' in v ? (v.$el ?? null) : v;
}

/** The open card's box, at the end of the log or in its turn, or null. */
function askEl(): HTMLElement | null {
  const v = ask.value;

  return v && '$el' in v ? (v.$el ?? null) : v;
}

/** The card's box, in whichever of its two places it is drawn: a function, as the one in a turn is inside the turns' loop. */
function setAsk(el: HTMLElement | { $el?: HTMLElement } | null): void {
  ask.value = el;
}

/** The card is drawn in the turn whose question or plan it is (the conversation's `asking`), else after the list. */
const inTurn = computed(() => !!props.asking && props.turns.some((turn) => turn.asking));

/**
 * The open card brought into view (chat-ask-pin.mjs `askTop`): whole at the end when it fits, else from its top. `user`
 * for the person's own press, which may move a phone's card to it as `toNewest` does; an arrival never moves that.
 */
function showAsk(user = false): void {
  const el = logEl();
  const top = askTop(el, askEl());

  if (top === null || !el) {
    if (user) {
      toNewest();
    } else {
      scrollToEnd(true);
    }

    return;
  }
  // Off the bottom first, so the scroll this makes is not followed back down (onScroll).
  atBottom.value = false;
  el.scrollTop = top;
}

/**
 * What scrolls this log when it does not scroll itself, which is inside a card on a phone: the log
 * is laid flat there and the card is the one scroller (design/mobile.css). Null everywhere else.
 */
function outerScroller(el: HTMLElement): HTMLElement | null {
  if (!isNarrow() || getComputedStyle(el).overflowY !== 'visible') {
    return null;
  }
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) {
      return box;
    }
  }

  return null;
}

function scrollToEnd(force = false): void {
  const el = logEl();
  const outer = el && outerScroller(el);

  if (outer) {
    // Never moved by a poll or by opening: a card starts at its own top, and the card is not this
    // log's to move. `toNewest` is how. Nothing here can tell where the reader is, so the jump is
    // offered for as long as the thread is taller than the card's window.
    atBottom.value = el.offsetHeight <= outer.clientHeight;

    return;
  }
  if (el && (force || atBottom.value)) {
    el.scrollTop = el.scrollHeight;
    atBottom.value = true;
  }
}

/** Somebody asked for the end of the thread, by pressing for it or by sending to it. */
function toNewest(): void {
  const el = logEl();
  const outer = el && outerScroller(el);

  if (outer) {
    outer.scrollTop += el.getBoundingClientRect().bottom - outer.getBoundingClientRect().bottom;
  } else {
    scrollToEnd(true);
  }
}

/*
 * Your own messages, one at a time, either way.
 *
 * The drawer has had this for a while and it is the quickest way back to a question you asked
 * twenty turns ago - the agent's answers are long, yours are short, and scrolling past them is
 * most of the work of finding one. Inline chats render through this component, so putting it
 * here gives it to every one of them at once.
 */
const mineAt = ref(-1);

/* Whether stepping is worth offering: one message of yours needs no way to find it. */
/** The two chips over the log's end, and the room kept free under its last message for them: they would lie on it. */
const steps = ref<{ $el?: HTMLElement } | null>(null);
const stepsHeight = ref(0);
let stepsObserver: ResizeObserver | null = null;

const mineCount = computed(() => props.turns.filter((turn) => turn.role === 'user').length);

function stepMine(direction: number): void {
  const el = logEl();
  const mine = [...(el?.querySelectorAll('[data-turn-role="user"]') || [])] as HTMLElement[];

  if (!el || !mine.length) {
    return;
  }
  const next = mineAt.value < 0
    ? (direction > 0 ? 0 : mine.length - 1)
    : Math.min(mine.length - 1, Math.max(0, mineAt.value + direction));

  mineAt.value = next;
  mine.forEach((one) => one.removeAttribute('data-found'));
  mine[next].setAttribute('data-found', 'true');

  /*
   * The log's own scrollTop, not `scrollIntoView`.
   *
   * `scrollIntoView` walks every scrollable ancestor, and this component is often inside a card
   * inside a page: it moved the whole page and left it somewhere it would not come back from.
   * Here the scroller is known, so the sum is simple and nothing outside it moves.
   */
  const outer = outerScroller(el);

  if (outer) {
    const port = outer.getBoundingClientRect();
    const at = mine[next].getBoundingClientRect();

    outer.scrollTop += at.top + at.height / 2 - (port.top + port.height / 2);
  } else {
    el.scrollTop = Math.max(0, mine[next].offsetTop - el.clientHeight / 2 + mine[next].offsetHeight / 2);
  }
  atBottom.value = false;
}

/* A new message means the marked one is no longer where you left off. */
watch(() => props.turns.length, () => { mineAt.value = -1; });

let lastTop = 0;

/**
 * Only the reader's own scroll up leaves the bottom. One the layout made while the log was there (a bubble or a row
 * under the log that grew) is followed down again, so what grew stays in sight and no jump is offered for it.
 */
function onScroll(): void {
  const el = logEl();

  if (!el) {
    atBottom.value = false;

    return;
  }
  const near = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  const up = el.scrollTop < lastTop;

  lastTop = el.scrollTop;
  if (!near && atBottom.value && !up) {
    scrollToEnd(true);

    return;
  }
  atBottom.value = near;
}

// The host's router, from the instance: an extension's own vue-router finds none in useRouter() (strata/router.ts).
const self = getCurrentInstance();

/** A click anywhere in the log that landed on something with a path, or on a page link. */
function onClick(event: Event): void {
  const hit = (event.target as HTMLElement | null)?.closest?.('[data-path]') as HTMLElement | null;

  if (appLinkPressed(event, (self?.proxy as { $router?: { push(path: string): Promise<unknown> } } | null)?.$router) || !hit) {
    return;
  }
  event.preventDefault();
  emit('path', hit.dataset.path || '');
}

/*
 * Thumbnails for the pictures the log names, one after another, as the drawer's ChatPane fills its
 * own. Marked done before the read, so a log that redraws meanwhile does not ask twice; a turn
 * whose HTML is redrawn brings its placeholders back unmarked, and they are filled again.
 */
let hydrating = false;

async function hydrate(): Promise<void> {
  const el = logEl();

  if (hydrating || !el || !props.thumb) {
    return;
  }
  hydrating = true;
  try {
    for (const box of [...el.querySelectorAll<HTMLElement>('.mc-chat__media:not([data-done])')]) {
      const path = box.dataset.path || '';
      const kind = box.dataset.kind || '';

      box.dataset.done = '1';
      thumbInto(box, path, kind, kind === 'video' ? '' : await props.thumb(path).catch(() => 'missing'));
    }
  } finally {
    hydrating = false;
  }
  if (el.querySelector('.mc-chat__media:not([data-done])')) {
    void hydrate();
  }
}

watch(() => props.turns, () => nextTick(hydrate), { immediate: true });

watch(() => props.grew, () => nextTick(() => scrollToEnd()));
watch(() => props.restarted, () => nextTick(() => scrollToEnd(true)));
// The turns themselves, for anything that changes the height without the transcript growing:
// a thumbnail arriving, a tool row opened, the bar going from one line to a panel.
//
// A message the person has just sent goes to the bottom wherever they were reading: it is drawn
// the moment it is sent, and the poll that would otherwise bring it into view is half a second
// behind it.
watch(() => props.turns.length, (now, before) => {
  const sent = now > before && !!props.turns[now - 1]?.queued;

  nextTick(() => (sent ? toNewest() : scrollToEnd()));
});
// The working row is one more row at the bottom, and it arrives between polls too.
watch(() => props.working, (now) => now && nextTick(() => scrollToEnd()));
// A question arriving is brought into view when the log is at the bottom, and never moved to while reading back.
watch(() => props.asking, (now) => now && nextTick(() => atBottom.value && showAsk()));

// Measured only when they come or change size, never as the log is drawn: an answer that is being written draws it many
// times a second.
watch(steps, (now) => {
  const el = now?.$el;

  stepsObserver?.disconnect();
  stepsObserver = null;
  if (!el) {
    return;
  }
  stepsHeight.value = el.offsetHeight;
  if (typeof ResizeObserver !== 'undefined') {
    stepsObserver = new ResizeObserver(() => {
      stepsHeight.value = el.offsetHeight;
    });
    stepsObserver.observe(el);
  }
}, { flush: 'post' });

let logObserver: ResizeObserver | null = null;

onMounted(() => {
  const el = logEl();

  if (typeof ResizeObserver !== 'undefined' && el) {
    const sizes = {};

    logObserver = new ResizeObserver(() => {
      const card = askEl();
      // What the history drew is followed; what an open card drew inside itself is not (chat-ask-pin.mjs).
      const follow = followsGrowth(sizes, (el.firstElementChild as HTMLElement | null)?.offsetHeight || 0, card, card?.offsetHeight || 0);

      if (atBottom.value && follow) {
        scrollToEnd(true);
      }
    });
    logObserver.observe(el);
    // And what is in it: a bubble that grows (BTN-1's row on a message not sent) changes no size but its own, and
    // at the bottom it would grow under the jump row, out of sight (N=2, on a phone).
    for (const child of el.children) {
      logObserver.observe(child);
    }
  }
});

onBeforeUnmount(() => {
  logObserver?.disconnect();
  logObserver = null;
  stepsObserver?.disconnect();
  stepsObserver = null;
});

defineExpose({ scrollToEnd, atBottom });
</script>

<template>
  <Box
    fill
    position="relative"
  >
    <Box
      ref="log"
      fill
      scroll="y"
      pad="4"
      @click="onClick"
      @keydown.enter="onClick"
      @scroll.passive="onScroll"
    >
      <Stack gap="4">
        <UiText v-if="!turns.length && empty" as="p" size="sm" tone="muted">{{ empty }}</UiText>

        <!-- Drawn again only when it or something it is handed changes; the turn with the open question in it, every time. -->
        <ChatTurn
          v-for="(turn, idx) in turns"
          :key="turn.key"
          v-memo="[turn, idx === turns.length - 1, times, toolIo, thoughts, commands, agent, subagents, working, reconnecting, asking && turn.asking ? {} : null]"
          :turn="turn"
          :latest="idx === turns.length - 1"
          :times="times"
          :tool-io="toolIo"
          :thoughts="thoughts"
          :commands="commands"
          :agent="agent || 'Claude'"
          :subagents="subagents"
          :working="working"
          :reconnecting="reconnecting"
          @resend="emit('resend', $event)"
          @discard="emit('discard', $event)"
          @continue="emit('continue')"
        >
          <!-- This turn's question or plan, open: where its record goes once it is answered. -->
          <template v-if="asking && turn.asking" #ask>
            <Box :ref="setAsk">
              <slot name="ask" />
            </Box>
          </template>
        </ChatTurn>

        <!-- One unified working indicator for the conversation and all of its subagents (SubagentStrip). -->
        <SubagentStrip v-if="working || subagents?.length" :rows="subagents || []" :working="working" :agent="agent || 'Claude'" :turn-at="turnAt" listed @stop="emit('stop')" @all="emit('subagents', $event)" />

        <!-- What the conversation is waiting on, last: nothing drawn after it can push it out of view. -->
        <Box
          v-if="asking && !inTurn"
          :ref="setAsk"
        >
          <slot name="ask" />
        </Box>

        <!-- Room for the two chips below, so that at the end of the log they lie on nothing. -->
        <Box
          v-if="mineCount > 1 && stepsHeight"
          :min-height="`${ stepsHeight }px`"
          aria-hidden="true"
          data-testid="chat-turns-room"
        />
      </Stack>
    </Box>

    <!--
      Back to the bottom, only while you are not there.

      Over the log rather than in a row of its own: a row that appears and disappears between
      the transcript and the composer moves both of them, and this view has been through that
      with four other rows already.
    -->
    <Box
      v-if="mineCount > 1 || !atBottom"
      ref="steps"
      anchor="bottom-right"
      tone="surface"
    >
      <Row gap="1">
        <template v-if="mineCount > 1">
          <UiChip size="xs" title="Your previous message" @click="stepMine(-1)">↑ mine</UiChip>
          <UiChip size="xs" title="Your next message" @click="stepMine(1)">↓ mine</UiChip>
        </template>
        <Transition name="turns-jump">
          <!-- With no status row outside the log here, the jump is what says a question is waiting below. -->
          <UiChip
            v-if="!atBottom"
            size="xs"
            tone="accent"
            :title="asking ? 'Jump to the question waiting for your answer' : 'Jump to the newest'"
            data-testid="chat-turns-newest"
            @click="asking ? showAsk(true) : toNewest()"
          >
            {{ asking ? '↓ question waiting' : '↓ newest' }}
          </UiChip>
        </Transition>
      </Row>
    </Box>
  </Box>
</template>
