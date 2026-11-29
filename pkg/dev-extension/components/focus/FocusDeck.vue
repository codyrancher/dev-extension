<script setup lang="ts">
/**
 * The rolodex.
 *
 * Three cards exist at a time: the one you are reading and two behind it, scaled down and
 * pushed back so the deck has depth without a stack of edges to look at. Moving is one
 * transition - the top card leaves in the direction of travel while the next scales up into
 * its place - and it is driven by three inputs that all end in the same call: drag, keyboard,
 * and the rail of dots.
 *
 * The drag is pointer events rather than a library: a card follows the finger with a little
 * rotation, and lets go past a threshold that scales with the viewport so the gesture feels the
 * same on a phone as on a desktop.
 *
 * Except at phone width, where a vertical drag is the card's own scroll and the turn is a
 * sideways swipe instead. Every branch for that is behind the shared narrow check; what the
 * finger meant is decided in deck-gesture.mjs.
 */
import {
  computed, onBeforeUnmount, onErrorCaptured, onMounted, ref, watch,
} from 'vue';
import type { FocusTask, CardAction } from '../../focus';
import {
  Box, Card, Row, Stack, UiButton, UiChip, UiCode, UiDot, UiEmptyState, UiHeading, UiText,
} from '../../ui';
import FocusCard from './FocusCard.vue';
import AppIcon from '../icons/AppIcon.vue';
import { overlayOpen } from '../layers';
import { isNarrow, onNarrowChange } from '../../design/narrow';
import {
  NOT_A_SWIPE, nearestDelta, ownedByStrip, swipeEvent,
} from '../../deck-gesture.mjs';

const props = defineProps<{
  cards: FocusTask[];
  index: number;
  direction: 1 | -1;
  busy?: boolean;
  /** The agent's comments for the card on top, when its work is a review. See focus-review.ts. */
  notes?: unknown[];
  /** The notes above could not be read, as opposed to there being none. Passed straight on. */
  notesFailed?: boolean;
  /** Edited prompts by key, for the editor a middle click opens. Passed straight on. */
  prompts?: Record<string, string>;
  /** Everything else the card on top has to show. See focus-artifacts.ts; opaque here. */
  artifacts?: unknown;
  /** The card on top's stage actions, where its work is a workspace at a stage. See FocusCard. */
  stage?: unknown;
  /** Those artifacts are still being read, so the top card says so. */
  reading?: boolean;
  /** The queue itself has not been gathered yet, which is not the same as it being empty. */
  loading?: boolean;
  /**
   * A card is in the air between this deck and the pinned rail - see CardFlight.
   *
   * The deck does not turn while that is true, in either direction. Nothing is being dealt: the
   * card is going to the rail or coming back from it, and the flight is the whole of the
   * movement. Left to itself the deck would animate its own half as well, so pinning threw the
   * card off the bottom of the screen at the same time as the copy of it flew to the dock.
   */
  /**
   * Nothing is connected yet, so the deck has nothing to be empty *of*.
   *
   * Without this the first thing a new install says is "Nothing is waiting on you - eight things
   * came in today and all of them are dealt with", which is not true and not recoverable from:
   * there is no token, so nothing was ever read, and the one screen that would tell you is the
   * one claiming you are done.
   */
  setup?: string;
  /** Why the GitHub queue cannot be had, when it cannot: an empty deck is then not a finished one. */
  unavailable?: string;
  quiet?: boolean;
  /**
   * ...and that card is landing on top of this deck, so the top card is not drawn at all. The one
   * flying in is the same card, and two of it is one too many.
   */
  landing?: boolean;
}>();

const emit = defineEmits<{
  /** Nothing is connected: take them to where the token goes. */
  (e: 'settings'): void;
  (e: 'prompt-save', value: { key: string; text: string }): void;
  (e: 'prompt-reset', key: string): void;
  (e: 'go', step: 1 | -1): void;
  (e: 'jump', index: number): void;
  (e: 'act', payload: { task: FocusTask; action: CardAction }): void;
  (e: 'ask', task: FocusTask): void;
  (e: 'pin', task: FocusTask): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (e: 'resolve', value: any): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (e: 'ask-code', value: any): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (e: 'reply', value: any): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (e: 'expand', value: any): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (e: 'answer', value: any): void;
  /*
   * The four the card emits that this never declared, so they stopped here.
   *
   * Focus.vue listens for all four on this component - `@take`, `@about-issue`, `@ask-reviewer`
   * - and the card emits them, and nothing in between passed them on: "Take it and start" on the
   * pool card, "Is it worth doing?" beside it, and "Nudge them" on the reviewers card were
   * buttons that did nothing at all. A pass-through that forgets an event is the quietest
   * possible failure, which is why they are listed rather than relayed with `v-bind`.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (e: 'take', issue: any): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (e: 'about-issue', issue: any): void;
  (e: 'ask-reviewer', who: string): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (e: 'merge-bump', row: any): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (e: 'about-bump', row: any): void;
  (e: 'make-workspace'): void;
}>();

const current = computed(() => props.cards[props.index] || null);

/**
 * The stack above the card you are reading.
 *
 * Three are rendered and two are ever seen: the third sits at the second's exact position,
 * behind it and completely hidden by it. That is what a card mounts into. A deck that rendered
 * only what shows had to mount a new band on every turn, and a band appearing out of nothing at
 * the top of the screen is a pop no easing can cover - this way the new one is already there,
 * and the turn only uncovers it.
 */
const behind = computed(() => {
  const n = props.cards.length;

  // A ring, not a run: at the end of the deck the stack shows the cards it is about to come
  // back round to, so the last card looks like a card in a deck rather than the last page of
  // one. Capped at n - 1 so the card you are reading is never also stacked above itself.
  return Array.from({ length: Math.min(3, Math.max(0, n - 1)) }, (_, k) => props.cards[(props.index + k + 1) % n]);
});

const elOf = (v: unknown): HTMLElement | null => ((v as { $el?: HTMLElement } | null)?.$el ?? (v as HTMLElement | null)) || null;
const deck = ref<HTMLElement>();

/** How far back each step in the stack sits, shrinks and dims. */
const STEP_Y = 15;
const STEP_SCALE = 0.016;
const STEP_DIM = 0.14;
const DEEPEST = 2;

/** And how a card lies on the floor, below the screen. Mirrors `--floor-*` on `.deck`. */
const FLOOR_SCALE = 0.94;
const FLOOR_TILT = 9;

/**
 * On the floor, raised by however many pixels a hand has pulled it.
 *
 * Pixels rather than a fraction of the journey: the card under the finger moves with the
 * finger, and the one coming up from below has to move with it too or the two halves of the
 * gesture travel at different speeds. It stays flat and small the whole time it is down there -
 * the scale and the tilt are the turn's to resolve, which is what makes a released drag finish
 * as the same movement a wheel or a key starts.
 */
function floorLifted(by = 0) {
  return `translate3d(0, calc(var(--floor-y) - ${ Math.round(by) }px), 0)`
    + ` scale(${ FLOOR_SCALE }) rotateX(${ FLOOR_TILT }deg)`;
}

/** How far up off the floor a drag is allowed to pull it, so a turn is always left to play. */
const REACH = 300;

/** `lift` is how many steps back in the stack, and takes fractions while a drag is pulling. */
function stackAt(lift: number) {
  return `translate3d(0, ${ (-STEP_Y * lift).toFixed(2) }px, 0) scale(${ (1 - STEP_SCALE * lift).toFixed(4) })`;
}

/**
 * Where a band sits, as a style rather than a custom property.
 *
 * It was `--depth` on the element and the arithmetic in CSS, which is tidier to read and does
 * not animate: the whole stack stepped down in one frame while the card it belonged to took
 * half a second to move. Written out as a transform, the browser has two values it understands
 * and interpolates between them.
 */
function bandStyle(depth: number) {
  const lift = Math.min(depth - progressValue(), DEEPEST);

  return {
    transform: stackAt(lift),
    filter: `brightness(${ (1 - STEP_DIM * lift).toFixed(3) })`,
    zIndex: 9 - depth,
  };
}

/*
 * ── Picking a turn up where the drag put it ───────────────────────────────
 *
 * A turn is two elements swapping, and Vue hands each of them a start state from a class - so
 * a card let go of halfway down snapped back to the top and fell again from there, which is the
 * one moment in the deck where the animation argued with the hand.
 *
 * The start states are read from these instead, set at the moment of release to wherever the
 * drag had got to, and unset afterwards so a turn from the keyboard or the rail starts from the
 * places the classes name.
 */
function carry(out: string | null, into: string | null, dim: string | null) {
  const el = elOf(deck.value);

  if (!el) {
    return;
  }
  for (const [name, value] of [['--carry-out', out], ['--carry-in', into], ['--carry-dim', dim]] as const) {
    if (value) {
      el.style.setProperty(name, value);
    } else {
      el.style.removeProperty(name);
    }
  }
}

const clearCarry = () => carry(null, null, null);

/**
 * Where the card on top is, for something outside the deck that has to fly to or from it.
 *
 * This replaces `enterFrom`, which tried to start the deck's own turn from the pinned rail by
 * setting `--carry-in`. Two things were wrong with that and neither was fixable from here. The
 * forward reading uncovers the arriving card from *underneath* the one leaving - on purpose, it
 * is the whole of what dealing a card looks like - so a card coming back from the rail arrived
 * behind the card on top. And the custom property was cleared by a transition end, so when the
 * card landed on the index that was already showing, no transition ran, nothing cleared, and the
 * animation played once and never again. A flight is not a turn; it is drawn as its own thing.
 */
function topRect(): DOMRect | null {
  return (elOf(deck.value)?.querySelector('[data-deck-top]') as HTMLElement | null)?.getBoundingClientRect() || null;
}

defineExpose({ topRect });

/** Every input ends here: the deck only carries a start state when a hand chose one. */
function go(step: 1 | -1) {
  clearCarry();
  emit('go', step);
}

/**
 * The card on its way out keeps the inline transform of the drag that sent it, because Vue
 * leaves rather than patches it - and an inline transform beats the class that is meant to be
 * moving it, so the card simply stopped. Handing it back to the stylesheet is what lets it go.
 */
function onBeforeLeave(el: Element) {
  (el as HTMLElement).style.transform = '';
  (el as HTMLElement).style.transition = '';
}

/**
 * The card before this one, kept on the page below the bottom edge.
 *
 * Going back used to mount it at the moment the turn began, so what came up from underneath
 * was an empty card that filled in as it arrived. It is rendered and laid out the whole time
 * now; the window clips it, which costs nothing and means the way back looks like the way
 * forward.
 */
const previous = computed(() => (props.cards.length > 1
  ? props.cards[(props.index - 1 + props.cards.length) % props.cards.length]
  : null));

/* ── The drag ─────────────────────────────────────────────────────────────── */
/*
 * Vertical, like the thing it is named after: a rolodex turns around a horizontal axis, so the
 * card lifts away upward and the next one comes up from underneath. The card tilts as it goes
 * (rotateX, against the deck's perspective) rather than sliding flat, which is what makes the
 * stack read as a stack of cards rather than a carousel of panels.
 */
const dragY = ref(0);
const dragging = ref(false);
let startY = 0;
let pointer = 0;
let pressed = false;

/** How far the hand has to move before this is a drag rather than a click. */
const SLOP = 6;

/** Past this and letting go turns the card; short of it the card springs back. */
const threshold = () => Math.min(170, Math.max(80, window.innerHeight * 0.12));

function onDown(event: PointerEvent) {
  if (isNarrow()) {
    swipeDown(event);

    return;
  }
  // Only a drag that starts on the card's own surface, not on a button inside it.
  if ((event.target as HTMLElement).closest('button, a, input, textarea')) {
    return;
  }
  pressed = true;
  startY = event.clientY;
  pointer = event.pointerId;
}

/**
 * A press is not a drag until it has gone somewhere.
 *
 * The capture used to be taken on pointerdown, which is tidy and wrong: a captured pointer
 * sends its click to the element that captured it, so every click inside a card - a line of a
 * diff, a file in the tree, anything that is not a real button - was being delivered to the
 * deck and quietly swallowed. Nothing is captured until the hand has moved past the slop, and
 * by then it really is a drag.
 */
function onMove(event: PointerEvent) {
  if (press) {
    swipeMove(event);

    return;
  }
  if (!pressed) {
    return;
  }
  const moved = event.clientY - startY;

  if (!dragging.value) {
    if (Math.abs(moved) < SLOP) {
      return;
    }
    dragging.value = true;
    (event.currentTarget as HTMLElement).setPointerCapture(pointer);
  }
  dragY.value = moved;
}

function onUp(event: PointerEvent) {
  if (press) {
    swipeEnd(event);

    return;
  }
  pressed = false;
  if (!dragging.value) {
    return;
  }
  const moved = dragY.value;
  const turned = Math.abs(moved) > threshold();
  const pull = progress.value;


  dragging.value = false;
  if (turned) {
    // Both halves of the turn start from where the hand left them: this card from under the
    // finger, and the one arriving from however far the drag had already brought it forward.
    carry(
      moved > 0
        ? `translate3d(0, ${ moved }px, 0) rotateX(${ (moved * 0.02).toFixed(2) }deg)`
        : stackAt(pull),
      moved > 0 ? stackAt(1 - pull) : floorLifted(Math.min(-moved, REACH)),
      // Whichever card is dimming: the one being uncovered going forward, the one stepping
      // back going back.
      `brightness(${ (1 - STEP_DIM * (moved > 0 ? 1 - pull : pull)).toFixed(3) })`,
    );
  }
  dragY.value = 0;
  if (turned) {
    // The rest of the deck is stacked above this card, so pulling this one down takes the next
    // one out of the stack; pushing it up puts it back and returns the one before.
    emit('go', moved > 0 ? 1 : -1);
  }
}

/* ── The swipe, at phone width ────────────────────────────────────────────── */
/*
 * Nothing is captured until the direction is clearly sideways. Until then the browser is free to
 * take the press as the card's vertical scroll, in which case this hears a pointercancel and
 * stops; and a tap goes nowhere, so its click lands where it always did.
 *
 * `press` is only ever set behind the narrow check in `onDown`, and the handlers follow it from
 * there rather than asking again, so one gesture cannot start on one path and end on the other.
 */
const swipeX = ref(0);
const swiping = ref(false);
let press: { id: number; x: number; y: number; at: number; swiping: boolean; dx: number } | null = null;
let pressedOn: HTMLElement | null = null;

function applySwipe(out: ReturnType<typeof swipeEvent>, top?: HTMLElement) {
  press = out.press;
  swiping.value = !!press?.swiping;
  swipeX.value = press?.swiping ? press.dx : 0;
  if (out.capture && press) {
    top?.setPointerCapture(press.id);
  }
  if (out.turn) {
    // The same turn a key starts, picked up from where the finger left the card.
    carry(`translate3d(${ Math.round(out.dx) }px, 0, 0)`, null, null);
    emit('go', out.turn as 1 | -1);
  }
}

function endSwipe() {
  press = null;
  swiping.value = false;
  swipeX.value = 0;
}

function swipeDown(event: PointerEvent) {
  const target = event.target as HTMLElement;

  if (event.isPrimary) {
    pressedOn = target;
  }
  applySwipe(swipeEvent(press, {
    type:    'down',
    id:      event.pointerId,
    primary: event.isPrimary,
    button:  event.button,
    x:       event.clientX,
    y:       event.clientY,
    t:       event.timeStamp,
    blocked: overlayOpen.value || !!target.closest(NOT_A_SWIPE),
  }));
}

/** The horizontal scrollers between the finger and the card, for `ownedByStrip`. */
function stripsAt(target: HTMLElement | null, top: HTMLElement) {
  const chain = [];

  for (let el = target; el && el !== top; el = el.parentElement) {
    chain.push({
      overflowX: getComputedStyle(el).overflowX, scrollLeft: el.scrollLeft, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
    });
  }

  return chain;
}

function swipeMove(event: PointerEvent) {
  const top = event.currentTarget as HTMLElement;

  applySwipe(swipeEvent(press, {
    type: 'move', id: event.pointerId, x: event.clientX, y: event.clientY, buttons: event.buttons,
  }, (dx: number) => ownedByStrip(stripsAt(pressedOn, top), dx)), top);
}

function swipeEnd(event: PointerEvent) {
  applySwipe(swipeEvent(press, {
    type:    event.type === 'pointerup' ? 'up' : 'cancel',
    id:      event.pointerId,
    t:       event.timeStamp,
    width:   window.innerWidth,
    // One card has nowhere to turn to, and no transition would come along to clear a carry.
    canTurn: props.cards.length > 1,
  }));
}

/** A capture lost before the release. After one, `press` is already gone and this does nothing. */
function onLostCapture(event: PointerEvent) {
  // Ours only. A touch starts with an implicit capture on whatever was under the finger, and it
  // is released the moment ours is taken: that bubbles here, and it is not the swipe ending.
  if (press && event.target === event.currentTarget) {
    swipeEnd(event);
  }
}

/** The card under a live swipe was replaced, so nothing will ever release on this one. */
watch(() => current.value?.id, endSwipe);

/**
 * The card below, brought up with an upward drag.
 *
 * Without this it sat on the floor until the gesture finished and then jumped up to meet the
 * hand. Dragging back now lifts it, so letting go only finishes a movement that is already
 * most of the way there.
 */
const prevStyle = computed(() => {
  const lifted = dragY.value < 0 ? Math.min(-dragY.value, REACH) : 0;

  return lifted
    ? { transform: floorLifted(lifted), transition: dragging.value ? 'none' : undefined }
    : {};
});

/** How far through a turn the drag is, for the cards behind to come forward as it goes. */
const progress = computed(() => Math.min(1, Math.abs(dragY.value) / threshold()));

/*
 * Signed, and read by `bandStyle`, which is declared before the drag it depends on.
 *
 * Pulling down takes the stack a step towards you; pushing up takes it a step away, because the
 * card you are holding is about to join it. Either way the whole deck moves with the hand.
 */
function progressValue() {
  return dragY.value > 0 ? progress.value : -progress.value;
}

/*
 * Forward, this card is leaving, so it goes with the finger and keeps going.
 *
 * Back, it is not leaving at all - it steps back into the stack while the card below is laid
 * over it - so it moves the fifteen pixels it has to move and no further. It used to follow the
 * finger the whole way up and then come back down to the stack when let go, which is the one
 * place in the deck where the card went one way and then the other, and no easing hides that.
 * Damped like this, letting go finishes the movement that was already happening: the same turn
 * a wheel or a key starts, picked up part-way through.
 */
const topStyle = computed(() => {
  if (swiping.value) {
    return { transform: `translate3d(${ swipeX.value }px, 0, 0)`, transition: 'none' };
  }
  const y = dragY.value;

  if (!dragging.value && !y) {
    return {};
  }
  const held = dragging.value ? 'none' : undefined;

  if (y < 0) {
    const p = progress.value;

    return { transform: stackAt(p), filter: `brightness(${ (1 - STEP_DIM * p).toFixed(3) })`, transition: held };
  }

  return {
    transform: `translate3d(0, ${ y }px, 0) rotateX(${ (y * 0.02).toFixed(2) }deg)`,
    transition: held,
  };
});

/* ── The wheel ────────────────────────────────────────────────────────────── */
/*
 * A wheel over the deck turns it, and a wheel over a card's own scrolling body scrolls that
 * body until it has no more to give - which is the behaviour every long page has taught
 * people, and the only way a card with a list in it can have both.
 *
 * Accumulated and locked: one notch of a mouse wheel is 100-ish pixels and one swipe of a
 * trackpad is forty events, so without a floor and a lockout a trackpad would riffle the whole
 * deck in a second.
 */
let wheelLock = 0;
let wheelSum = 0;

/**
 * Is the pointer over something that scrolls?
 *
 * Not "can it scroll further the way the wheel is going", which is what this asked before. That
 * is scroll chaining, and it means reading a list of review comments to the end hands the next
 * notch to the deck: the list stops, the card turns, and the place in the list is gone. Reaching
 * the bottom of something is not a request to leave it.
 *
 * So: anything under the pointer with room to scroll keeps the wheel for as long as the pointer
 * is over it, at its end or not. Turning the deck is then the arrow keys, the rail, a drag, or a
 * wheel over the card's own margins - all of which are deliberate in a way that a fifth notch of
 * the same scroll is not.
 */
function scrollingUnder(target: HTMLElement | null): boolean {
  let el: HTMLElement | null = target;

  while (el && el !== elOf(deck.value)) {
    if (el.scrollHeight - el.clientHeight > 1) {
      const how = getComputedStyle(el).overflowY;

      if (how === 'auto' || how === 'scroll') {
        return true;
      }
    }
    el = el.parentElement;
  }

  return false;
}

function onWheel(event: WheelEvent) {
  if (overlayOpen.value) {
    return;
  }
  if (scrollingUnder(event.target as HTMLElement)) {
    // Its scroller keeps the wheel; the sum is dropped so leaving it does not turn on momentum
    // the scroller already consumed.
    wheelSum = 0;

    return;
  }
  event.preventDefault();
  const now = Date.now();

  if (now < wheelLock) {
    return;
  }
  wheelSum += event.deltaY;
  if (Math.abs(wheelSum) < 42) {
    return;
  }
  go(wheelSum > 0 ? 1 : -1);
  wheelSum = 0;
  wheelLock = now + 340;
}

/* ── The keyboard ─────────────────────────────────────────────────────────── */
function onKey(event: KeyboardEvent) {
  const typing = (event.target as HTMLElement)?.closest?.('input, textarea, [contenteditable]');

  // Something open over the deck owns the arrows while it is open.
  if (typing || overlayOpen.value) {
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight' || event.key === 'j' || event.key === ' ') {
    event.preventDefault();
    go(1);
  }
  if (event.key === 'ArrowUp' || event.key === 'ArrowLeft' || event.key === 'k') {
    event.preventDefault();
    go(-1);
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

/** The cards behind the top one are `inert` on a phone: focus landing in one would scroll it. */
const narrow = ref(isNarrow());
let stopNarrow = () => {};

onMounted(() => {
  stopNarrow = onNarrowChange((now) => {
    narrow.value = now;
    // A turned phone crosses the breakpoint. Whatever was held belongs to a layout that has gone.
    endSwipe();
    pressed = false;
    dragging.value = false;
    dragY.value = 0;
    clearCarry();
  });
});
onBeforeUnmount(() => stopNarrow());

/* ── When a card cannot be drawn ──────────────────────────────────────────── */
/**
 * The deck's own empty state, for the case the cards could not report themselves.
 *
 * A FocusCard that throws while rendering leaves a comment node behind, and the stage said
 * nothing at all: a 746x484 hole next to a rail reading "1 of 36 waiting". That is the
 * empty-state rule turned on the deck - absent data should say so - and it is the one place
 * where the component that would say it is the component that failed. So the deck says it,
 * keyed by card id, and the rail goes on working so the deck can be turned past it.
 *
 * Keyed by id rather than a single flag because the deck renders five cards at once (the top,
 * three behind, one below): a flag would blame whichever card is on top for a band's failure.
 */
const failed = ref<Record<string, string>>({});

onErrorCaptured((error, instance) => {
  const id = (instance?.$props as { task?: FocusTask } | undefined)?.task?.id;

  if (!id) {
    return undefined;
  }
  failed.value = { ...failed.value, [id]: String((error as Error)?.message || error) };

  // Stopped here: above this is Focus.vue and the dashboard's own handler, and a card that
  // cannot draw is not a reason to take the page down.
  return false;
});

const topFailed = computed(() => (current.value ? failed.value[current.value.id] || '' : ''));

/* ── Keeping the rail's mark in view ──────────────────────────────────────── */
/**
 * The rail scrolls now (36 real cards do not fit a window), so the current dot has to be
 * brought to where it can be seen - otherwise turning the deck moves a mark nobody can find.
 *
 * The strip's own scroll offsets rather than `scrollIntoView`, which also moves every scrollable
 * ancestor, `overflow: hidden` included. A rail below the fold took the whole page with it.
 */
const dots = ref<HTMLElement>();

function showDot() {
  const box = elOf(dots.value);
  const dot = box?.querySelector('[aria-current="true"]');

  if (!box || !dot) {
    return;
  }
  const port = box.getBoundingClientRect();
  const at = dot.getBoundingClientRect();

  box.scrollTop += nearestDelta(port.top, port.bottom, at.top, at.bottom);
  box.scrollLeft += nearestDelta(port.left, port.right, at.left, at.right);
}

watch(() => props.index, () => {
  requestAnimationFrame(showDot);
}, { immediate: true });
</script>

<template>
  <Box ref="deck" as="section" fill :pad="narrow ? 2 : 4" max-width="1120px" center aria-label="Tasks needing your attention" @wheel="onWheel">
    <component :is="narrow ? Stack : Row" :gap="narrow ? 2 : 4" align="stretch" fill>
      <Stack gap="3" fill>
        <Transition
          :name="quiet ? 'turn-none' : (direction === 1 ? 'turn-fwd' : 'turn-back')"
          @before-leave="onBeforeLeave"
          @after-leave="clearCarry"
          @after-enter="clearCarry"
        >
          <Box
            v-if="current && !topFailed"
            :key="current.id"
            data-deck-top
            fill
            @pointerdown="onDown"
            @pointermove="onMove"
            @pointerup="onUp"
            @pointercancel="onUp"
            @lostpointercapture="onLostCapture"
          >
            <FocusCard
              :task="current"
              interactive
              :busy="busy"
              :pinned="current.pinned"
              :notes="(notes as any)"
              :notes-failed="notesFailed"
              :prompts="prompts"
              :artifacts="(artifacts as any)"
              :stage="(stage as any)"
              :reading="reading"
              @prompt-save="emit('prompt-save', $event)"
              @prompt-reset="emit('prompt-reset', $event)"
              @act="(action) => emit('act', { task: current!, action })"
              @ask="emit('ask', current!)"
              @pin="emit('pin', current!)"
              @resolve="emit('resolve', $event)"
              @ask-code="emit('ask-code', $event)"
              @reply="emit('reply', $event)"
              @expand="emit('expand', $event)"
              @answer="emit('answer', $event)"
              @take="emit('take', $event)"
              @about-issue="emit('about-issue', $event)"
              @ask-reviewer="emit('ask-reviewer', $event)"
              @merge-bump="emit('merge-bump', $event)"
              @about-bump="emit('about-bump', $event)"
              @make-workspace="emit('make-workspace')"
            />
          </Box>

          <Card v-else-if="current" :key="`fail-${ current.id }`" pad="6" gap="3">
            <Stack gap="2" align="center">
              <AppIcon name="cross" :size="28" />
              <UiHeading :level="2">{{ current.title || current.what }}</UiHeading>
              <UiText as="p" size="sm" tone="muted">This card could not be drawn. Turn the deck past it with the rail, or the arrow keys.</UiText>
              <UiCode block>{{ topFailed }}</UiCode>
            </Stack>
          </Card>

          <UiEmptyState
            v-else-if="setup"
            :key="'setup'"
            icon="icon-gear"
            title="Not connected yet"
            :description="setup"
          >
            <template #actions>
              <UiButton variant="primary" @click="emit('settings')">Open Settings</UiButton>
            </template>
          </UiEmptyState>

          <UiEmptyState
            v-else-if="unavailable"
            :key="'unavailable'"
            data-testid="focus-queue-unavailable"
            icon="icon-gear"
            title="The queue is not available"
            :description="unavailable"
          />

          <Box v-else-if="loading" :key="'loading'" aria-hidden="true" />

          <UiEmptyState
            v-else
            icon="icon-checkmark"
            title="Nothing is waiting on you"
            description="Everything that came in is dealt with. The next one will land here."
          />
        </Transition>
      </Stack>

      <Box v-if="cards.length" as="nav" compact aria-label="Deck position">
        <component :is="narrow ? Row : Stack" gap="2" align="center" :justify="narrow ? 'between' : 'center'" :fill="!narrow">
          <UiChip
            size="xs"
            icon-only
            :title="index ? `${ index } above — previous card (←)` : 'Previous card (←)'"
            aria-label="Previous card"
            @click="go(-1)"
          >
            <AppIcon :name="narrow ? 'chevron-left' : 'chevron-up'" :size="16" />
          </UiChip>

          <Box ref="dots" :scroll="narrow ? 'x' : 'y'" :max-height="narrow ? '' : '60vh'" :fill="narrow">
            <component :is="narrow ? Row : Stack" gap="1" align="center" :justify="narrow ? 'center' : 'start'">
              <UiChip
                v-for="(task, n) in cards"
                :key="task.id"
                size="xs"
                subtle
                :selected="n === index"
                :title="task.title"
                :aria-label="`Card ${ n + 1 }: ${ task.title }`"
                :aria-current="n === index ? 'true' : undefined"
                @click="emit('jump', n)"
              >
                <UiDot
                  :size="n === index ? 'md' : 'sm'"
                  :tone="n === index ? 'accent' : 'muted'"
                />
              </UiChip>
            </component>
          </Box>

          <UiChip
            size="xs"
            icon-only
            :title="cards.length - index - 1 ? `${ cards.length - index - 1 } below — next card (→)` : 'Next card (→)'"
            aria-label="Next card"
            @click="go(1)"
          >
            <AppIcon :name="narrow ? 'chevron-right' : 'chevron-down'" :size="16" />
          </UiChip>
        </component>
      </Box>
    </component>
  </Box>
</template>
