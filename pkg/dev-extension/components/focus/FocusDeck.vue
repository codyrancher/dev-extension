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
import FocusCard from './FocusCard.vue';
import AppIcon from './AppIcon.vue';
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
  const el = deck.value;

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
  return (deck.value?.querySelector('.deck__top') as HTMLElement | null)?.getBoundingClientRect() || null;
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

  while (el && el !== deck.value) {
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
  const box = dots.value;
  const dot = box?.querySelector('.deck__dot--on');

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
  <section ref="deck" class="deck" aria-label="Tasks needing your attention" @wheel="onWheel">
    <!-- The two behind, drawn first so the top card sits over them without a z-index fight. -->
    <div
      v-for="(task, depth) in behind"
      :key="task.id"
      class="deck__behind"
      :class="{ 'deck__behind--dragging': dragging }"
      :style="bandStyle(depth + 1)"
      :inert="narrow"
      aria-hidden="true"
    >
      <FocusCard :task="task" />
    </div>

    <!--
      No `mode`: both cards are on screen at once, which is the whole effect. Going forward the
      top one falls off the bottom of the screen and uncovers the one that was behind it; going
      back that card comes up off the floor and is laid on top of this one.
    -->
    <!-- Off the bottom edge, drawn and ready: the card the deck goes back to. -->
    <!--
      Keyed: when the deck turns, this becomes a different card, and a fresh element starts on
      the floor rather than sliding down to it from wherever the last drag had lifted it.
    -->
    <div v-if="previous" :key="previous.id" class="deck__prev" :style="prevStyle" :inert="narrow" aria-hidden="true">
      <FocusCard :task="previous" />
    </div>

    <Transition
      :name="quiet ? 'turn-none' : (direction === 1 ? 'turn-fwd' : 'turn-back')"
      @before-leave="onBeforeLeave"
      @after-leave="clearCarry"
      @after-enter="clearCarry"
    >
      <div
        v-if="current && !topFailed"
        :key="current.id"
        class="deck__top"
        :class="{ 'deck__top--dragging': dragging, 'deck__top--landing': landing }"
        :style="topStyle"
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
          @prompt-save="emit('prompt-save', $event)"
          @prompt-reset="emit('prompt-reset', $event)"
          :artifacts="(artifacts as any)"
          :stage="(stage as any)"
          :reading="reading"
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
      </div>

      <!--
        It is there, and it could not be drawn. Same place and same padding as the empty state,
        because that is what this is: the deck reporting absent data about itself.
      -->
      <div v-else-if="current" :key="`fail-${ current.id }`" class="deck__empty deck__empty--fail">
        <span class="deck__empty-mark deck__empty-mark--fail"><AppIcon name="cross" :size="28" /></span>
        <h2>{{ current.title || current.what }}</h2>
        <p>This card could not be drawn. Turn the deck past it with the rail, or the arrow keys.</p>
        <code class="deck__why">{{ topFailed }}</code>
      </div>

      <!--
        Not set up, which is not the same as nothing waiting.

        A fresh install has no GitHub token, so nothing is read and the deck is empty - and the
        empty state below would congratulate somebody who has not started. This says what is
        missing and where to put it.
      -->
      <div v-else-if="setup" :key="'setup'" class="deck__empty deck__empty--setup">
        <span class="deck__empty-mark deck__empty-mark--setup"><AppIcon name="settings" :size="28" /></span>
        <h2>Not connected yet</h2>
        <p>{{ setup }}</p>
        <button type="button" class="deck__go" @click="emit('settings')">Open Settings</button>
      </div>

      <!--
        Not readable, which is not the same as nothing waiting either.

        The queue is dev-api's since step B4b, and a dev-api older than this page does not serve it
        yet; nothing the deck could draw from GitHub was read, so the congratulations below would be
        a guess. This says why instead.
      -->
      <div v-else-if="unavailable" :key="'unavailable'" class="deck__empty deck__empty--setup" data-testid="focus-queue-unavailable">
        <span class="deck__empty-mark deck__empty-mark--setup"><AppIcon name="settings" :size="28" /></span>
        <h2>The queue is not available</h2>
        <p>{{ unavailable }}</p>
      </div>

      <!--
        Still reading: say that, rather than the congratulations.

        An empty deck and a deck that has not been filled yet look identical from here, and for
        the second or two a first load takes they were drawn the same - so arriving at Focus
        began with a green tick and "Nothing is waiting on you", which then vanished and was
        replaced by the queue. Reassurance that turns out to be wrong is worse than a pause.
      -->
      <!--
        Still reading, and drawing nothing for it.

        This was a spinner and "Looking for what needs you", which was the second of two things
        saying so: `DeckSkeleton` is on screen for the same stretch, above this. On a first load
        that is quick the heading appeared and dropped out again before it could be read, over
        the top of the card arriving underneath it.

        The branch itself has to stay. It is the only thing standing between a deck that has not
        been filled yet and the `v-else` below, which congratulates whoever is looking at it for
        having nothing left to do - the exact wrong answer, and the one this chain was built to
        avoid. So: no mark, no heading, no transition to notice. The skeleton says we are
        reading; this only says we are not finished.
      -->
      <div v-else-if="loading" :key="'loading'" class="deck__empty deck__empty--loading" aria-hidden="true" />

      <div v-else class="deck__empty">
        <span class="deck__empty-mark"><AppIcon name="check" :size="28" /></span>
        <h2>Nothing is waiting on you</h2>
        <p>Everything that came in is dealt with. The next one will land here.</p>
      </div>
    </Transition>

    <!--
      The rail: where you are in the deck, and what is coming, in the colours of the kinds.

      The hue comes off `task.card.kind` and not `task.kind`: a FocusTask is a queue item with a
      card attached, and the kind belongs to the card. `task.kind` is undefined, which is not an
      error anywhere - the class is just `deck__dot--undefined`, `--dot` goes unset, and every
      dot quietly falls back to grey.
    -->
    <nav v-if="cards.length" class="deck__rail" aria-label="Deck position">
      <!--
        Which way, and how many only on hover.
        
        The chevrons carried the counts beside them - the window has room for about thirteen of
        twenty-six dots, so a rail with no number on it says little about there being a second
        half. But two digits in a 28px control next to a column of dots is three things competing
        in a strip whose whole job is one glance, and the dots already say roughly where you are.
        The counts live in the titles, where they answer the question when it is actually asked.
      -->
      <button
        class="deck__step"
        type="button"
        :title="index ? `${ index } above — previous card (←)` : 'Previous card (←)'"
        aria-label="Previous card"
        @click="go(-1)"
      >
        <AppIcon name="chevron-up" :size="16" />
      </button>

      <ol ref="dots" class="deck__dots">
        <li v-for="(task, n) in cards" :key="task.id">
          <button
            type="button"
            class="deck__dot"
            :class="[`deck__dot--${ task.card.kind }`, { 'deck__dot--on': n === index }]"
            :title="task.title"
            :aria-label="`Card ${ n + 1 }: ${ task.title }`"
            :aria-current="n === index"
            @click="emit('jump', n)"
          />
        </li>
      </ol>

      <button
        class="deck__step"
        type="button"
        :title="cards.length - index - 1 ? `${ cards.length - index - 1 } below — next card (→)` : 'Next card (→)'"
        aria-label="Next card"
        @click="go(1)"
      >
        <AppIcon name="chevron-down" :size="16" />
      </button>
    </nav>
  </section>
</template>

<style scoped>
.deck {
  position: relative;
  display: grid;
  /*
   * `minmax(0, …)`, not `auto`: a grid track sized to its content takes the widest thing
   * inside it, and the card's actions are a row that does not wrap on a phone - so the track,
   * the card and then the page all grew wider than the screen, and the whole thing scrolled
   * sideways. The track is told it may be narrower than its content; the row keeps its own
   * scroller.
   */
  grid-template-columns: minmax(0, 1fr);
  /*
   * One row, exactly the height there is.
   *
   * This is what makes a card a fixed object rather than one that grows with what is on it. With
   * no explicit row the grid gets an implicit `auto` one, which is sized to its tallest item - so
   * `height: 100%` bounded this element while the row inside it grew with the card's content, and
   * a card with forty comments on it ran off the bottom of the screen, taking its actions with it.
   * `minmax(0, 1fr)` pins the row to the deck, the card stretches to the row, and the scrolling
   * happens where it belongs: inside the card's body. See FocusCard.
   */
  grid-template-rows: minmax(0, 1fr);
  place-items: stretch center;
  height: 100%;
  min-height: 0;
  /*
   * The card takes the room. What is left is only what something else needs: a lane on the
   * right for the rail, a line at the bottom for what is coming next, and a hair at the top so
   * the card does not touch the header.
   */
  /*
   * The card takes the room, and the room is most of what this screen is for: 293px of a 478px
   * card was chrome and 195px was content. The top was 34px for the stack's bands to show above
   * the card (`--stack-y` is -15px), which needs 24, and the two horizontal numbers are published
   * by the page as tokens so the chat bar can land on the card's own edges. See `--pins-w` in
   * pages/Focus.vue.
   */
  padding: var(--s5) var(--deck-pad-r, 62px) var(--s3) var(--deck-pad-l, clamp(var(--s3), 2vw, var(--s6)));
  /* The axis the deck turns around is horizontal and in front of the screen. */
  perspective: 2200px;
  perspective-origin: 50% 45%;

  /*
   * The two places a card is, other than here.
   *
   * In the stack: a step up, a hair smaller, a shade darker. On the floor: off the bottom of
   * the screen entirely, which is why the travel is the card's own height plus a piece of the
   * viewport rather than a percentage that leaves a corner showing on a short window.
   *
   * Every transition below is written against these, so the place a card leaves for is exactly
   * the place the card that replaces it is drawn - nothing is ever in two positions for a
   * frame.
   */
  --stack-y: -15px;
  --stack-scale: 0.984;
  --stack-dim: 0.86;
  --floor-y: calc(100% + 24vh);
  --floor-scale: 0.94;
  --floor-tilt: 9deg;

  /*
   * Falling is quicker than being placed, and accelerates; arriving decelerates and settles.
   * Neither overshoots: a card that bounces reads as a widget, and this one is meant to read as
   * a piece of card with somewhere to be.
   */
  --turn-fall: 430ms;
  --turn-reveal: 400ms;
  --turn-place: 440ms;
  --turn-settle: 380ms;
  --ease-fall: cubic-bezier(0.42, 0, 0.72, 0.36);
  --ease-reveal: cubic-bezier(0.22, 0.74, 0.3, 1);
  --ease-place: cubic-bezier(0.16, 0.84, 0.28, 1);
}

.deck__top,
.deck__behind,
.deck__prev {
  grid-area: 1 / 1;
  /*
   * As wide as a card is worth being, which is not as wide as the window.
   *
   * It was `min(1680px, 100%)`, and every part of this card but one is a fixed height - the 119px
   * header, the 37px facts band, the 61px footer - so every extra pixel of width went to a surface
   * that was still two rows tall. On a big monitor that is a 1660px letterbox over a 127px diff.
   * Capped, the proportions are the ones the surface was budgeted against, and the deck's own
   * `place-items: stretch center` puts it in the middle of whatever room there is.
   *
   * Then 1100 proved too mean. On a 1512px screen it left 400px of empty desk either side of a
   * card whose subject is a diff, and a diff is the one thing on here that is genuinely better
   * wide: more of each line before it wraps, and the file tree beside it rather than under it.
   * The letterbox argument was about *height* going unused, and it is answered by the surface
   * growing with the window rather than by starving the width. Prose does not get worse either,
   * because a paragraph is capped at 78ch where it is drawn (see Markdown.vue), not by the card.
   */
  width: min(1600px, 100%);
  min-width: 0;
  max-width: 100%;
  min-height: 0;
  /*
   * Every card in the deck is measured from its top edge - the edge the stack is made of - so
   * a scaled card in the stack and a card scaled by a transition land on the same pixel.
   */
  transform-origin: 50% 0;
  backface-visibility: hidden;
  /* The deck owns the vertical gesture now, so the browser keeps the horizontal one. */
  touch-action: pan-x;
}

.deck__top {
  /* Above the stack, and opaque: the bands are only ever an edge above this card's own edge. */
  z-index: 10;
  cursor: grab;
  will-change: transform;
  transform-style: preserve-3d;
  transition: transform var(--base) var(--ease-spring), filter var(--base) var(--ease-spring);
}
.deck__top--dragging { cursor: grabbing; }

/*
 * The rest of the deck, stacked above the card you are reading.
 *
 * Each one is set back and lifted by its depth, so what shows of it is a band along the top -
 * and that band is its own colour, which is the point: the stack says what is coming without
 * anything having to be read. They are pulled down as a drag gets closer to turning, so the
 * deck answers the gesture before it commits to it.
 */
/*
 * Position, depth and dimming all come from `bandStyle` in script. What is left here is how
 * they move: with the card that is being revealed, and at once with the drag that is pulling
 * them.
 *
 * Opaque, always. Fading these made the ground and the card below show through the band, which
 * reads as a smear rather than as another card - so depth is carried by the scale and by each
 * one being a step darker than the one in front of it, and never by transparency.
 */
.deck__behind {
  transition: transform var(--turn-reveal) var(--ease-reveal), filter var(--turn-reveal) var(--ease-reveal);
  pointer-events: none;
}

/* A drag is the hand's, not the deck's: the stack follows the finger frame for frame. */
.deck__behind--dragging { transition: none; }

/*
 * Only the top edge of these is ever seen, so from here a card wears its band - the layer the
 * card itself carries, which a turn can fade off as it comes forward.
 */
.deck__behind :deep(.card__band) { opacity: 1; }
.deck__behind :deep(.card) { box-shadow: var(--shadow-2); }

/*
 * The cards in the stack are drawn in full, contents and all.
 *
 * They used to be blanked - only the coloured band shows, so why lay out a card nobody can
 * see - but that is exactly what made the turn feel like a pop: the band slid down into place
 * as an empty card and its contents appeared at the end of the journey. The card that arrives
 * is now the card that was already there, finished, the whole way.
 *
 * Nothing of it is visible above the card in front anyway: the band is fifteen pixels and a
 * card's own padding is three times that.
 */

/*
 * The card the deck came from, parked where a card leaves to. Same transform as
 * `.turn-fwd-leave-to`, on purpose: going back, this is what comes up, and it should come up
 * from where the last one went down.
 */
.deck__prev {
  z-index: 0;
  transform: translate3d(0, var(--floor-y), 0) scale(var(--floor-scale)) rotateX(var(--floor-tilt));
  transition: transform var(--turn-settle) var(--ease-reveal);
  pointer-events: none;
}

/*
 * ── The turn ──────────────────────────────────────────────────────────────
 *
 * Two readings, one for each direction, and the difference between them is mostly which card
 * is in front.
 *
 * Forward, the card you have finished with falls: it stays on top, accelerates off the bottom
 * of the screen, and uncovers the card that was behind it. That card barely moves - a step down
 * out of the stack, brightening as it comes - because it is being revealed, not thrown in. A
 * card that flew in from somewhere would be a second event competing with the first.
 *
 * Back, the reading is a hand putting a card down: the one that left comes up off the floor and
 * is laid over the top of the deck, which settles a step back under it without going anywhere.
 *
 * Both ends are seams rather than fades. A card leaves for exactly where the element that
 * replaces it is already drawn - the floor for `.deck__prev`, the first step of the stack for
 * `.deck__behind` - so when Vue takes the leaving element away, nothing on the screen changes.
 */

/* Forward: this one falls, in front, all the way off. */
.turn-fwd-leave-active {
  z-index: 30;
  transition: transform var(--turn-fall) var(--ease-fall);
}
.turn-fwd-leave-from,
.turn-back-leave-from { transform: var(--carry-out, none); }

/* `--carry-dim` belongs to whichever card is between brightnesses; only one ever is. */
.turn-back-leave-from { filter: var(--carry-dim, none); }

.turn-fwd-leave-to {
  transform: translate3d(0, var(--floor-y), 0) scale(var(--floor-scale)) rotateX(var(--floor-tilt));
}

/* Forward: this one is uncovered where it already was, and stops being a band as it comes. */
.turn-fwd-enter-active {
  transition: transform var(--turn-reveal) var(--ease-reveal), filter var(--turn-reveal) var(--ease-reveal);
}
.turn-fwd-enter-from {
  transform: var(--carry-in, translate3d(0, var(--stack-y), 0) scale(var(--stack-scale)));
  filter: var(--carry-dim, brightness(var(--stack-dim)));
}
.turn-fwd-enter-active :deep(.card__band) { transition: opacity calc(var(--turn-reveal) * 0.6) linear; }
.turn-fwd-enter-from :deep(.card__band) { opacity: 1; }

/* Back: this one is picked up off the floor and laid on top. */
.turn-back-enter-active {
  z-index: 30;
  transition: transform var(--turn-place) var(--ease-place);
}
.turn-back-enter-from {
  transform: var(--carry-in, translate3d(0, var(--floor-y), 0) scale(var(--floor-scale)) rotateX(var(--floor-tilt)));
}

/*
 * Back: this one settles into the stack under it, taking on the band as it goes and arriving
 * as the thing that is already drawn there. The last of the opacity is the only fade in the
 * whole turn, and it is a card dissolving into its own copy, a step from the top of the
 * screen, under the card that has just been put down.
 */
.turn-back-leave-active {
  transition:
    transform var(--turn-settle) var(--ease-reveal),
    filter var(--turn-settle) var(--ease-reveal),
    opacity calc(var(--turn-settle) * 0.3) linear calc(var(--turn-settle) * 0.7);
}
.turn-back-leave-to {
  transform: translate3d(0, var(--stack-y), 0) scale(var(--stack-scale));
  filter: brightness(var(--stack-dim));
  opacity: 0;
}
.turn-back-leave-active :deep(.card__band) { transition: opacity calc(var(--turn-settle) * 0.6) linear; }
.turn-back-leave-to :deep(.card__band) { opacity: 1; }

/* ── Nothing left ─────────────────────────────────────────────────────────── */
.deck__empty {
  grid-area: 1 / 1;
  display: grid;
  justify-items: center;
  gap: var(--s3);
  max-width: 44ch;
  text-align: center;
  color: var(--text-dim);
}

.deck__empty-mark {
  display: grid;
  place-items: center;
  width: 64px;
  height: 64px;
  margin-bottom: var(--s2);
  border-radius: var(--r-pill);
  background: var(--success-wash);
  color: var(--success);
}

.deck__empty h2 { font-size: var(--t-xl); color: var(--text); }

/* Not a success, so not the success colour. */
.deck__empty--fail { max-width: 52ch; }
.deck__empty-mark--fail { background: var(--danger-wash); color: var(--danger); }

.deck__why {
  max-width: 100%;
  color: var(--text-faint);
  font-family: var(--mono);
  font-size: var(--t-xs);
  overflow-wrap: anywhere;
}

/* ── The rail ─────────────────────────────────────────────────────────────── */
/*
 * Bounded, because the deck is real.
 *
 * Thirty-six cards is thirty-six dots, and with no `max-height` the rail was a 1117px column
 * centred on a 678px window: 241px of it above the top edge, 198px below the bottom, with no
 * scroller of its own - so the first eight dots, the last eight, and one of the two step
 * buttons were off-screen and unclickable. Most of the deck could not be reached from its only
 * navigation control. The rail is now at most the stage's height and the dots scroll inside it;
 * the two steps stay pinned outside the scroller.
 */
.deck__rail {
  position: absolute;
  top: 50%;
  right: clamp(6px, 1.6vw, 22px);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--s2);
  max-height: calc(100% - var(--s6));
  transform: translateY(-50%);
}

.deck__step {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  /* Never squeezed: it is a flex item in a bounded column, which shrinks by default - and a
     step button compressed to 12px is the same bug the card's header had. */
  flex: 0 0 auto;
  width: var(--control-h);
  min-height: var(--control-h);
  padding: 2px 0;
  border: 1px solid var(--border);
  border-radius: var(--r-pill);
  background: var(--surface);
  color: var(--text-muted);
  cursor: pointer;
  transition: color var(--fast), border-color var(--fast), transform var(--fast) var(--ease-spring);
}

/* How many are that way, under the arrow: tabular so the two counts do not jitter as you turn. */
.deck__step:hover { color: var(--text); border-color: var(--border-strong); transform: scale(1.06); }

/*
 * Not drawn, but still laid out: the card flying in needs to know where it is going, and
 * `visibility` keeps the box measurable where `display: none` would not. See CardFlight.
 */
.deck__top--landing { visibility: hidden; }

/*
 * The scroller, and the only thing in the rail that gives.
 *
 * `min-height: 0` because an unbounded flex column refuses to be smaller than its content and
 * would push the steps out again. No gap: the 30px targets below supply the rhythm, and 6px on
 * top of them was 36px between marks.
 */
.deck__dots {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-height: 0;
  margin: var(--s2) 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
  /* The scrollbar would be wider than the dots it sits beside. */
  scrollbar-width: none;
}

.deck__dots::-webkit-scrollbar { width: 0; height: 0; }

/*
 * The mark is 9px; the thing you press is 30px.
 *
 * It was one 9px button - a quarter of the 30px this view sets as its own minimum, and the
 * deck's only navigation control. Visual size and target size are different numbers: the button
 * is a transparent 30px square and the dot is drawn in its `::before`, so nothing about the
 * rail's appearance changes and all of it becomes hittable.
 */
.deck__dot {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}

.deck__dot::before {
  content: '';
  display: block;
  width: 9px;
  height: 9px;
  border-radius: var(--r-pill);
  background: var(--dot, var(--text-faint));
  opacity: 0.45;
  transition: opacity var(--fast), height var(--base) var(--ease-spring), transform var(--fast);
}

.deck__dot:hover::before { opacity: 0.85; transform: scale(1.25); }
.deck__dot--on::before { height: 22px; opacity: 1; }

.deck__dot--review   { --dot: var(--kind-review); }
.deck__dot--issue    { --dot: var(--kind-issue); }
.deck__dot--agent    { --dot: var(--kind-agent); }
.deck__dot--question { --dot: var(--kind-question); }
.deck__dot--signal   { --dot: var(--kind-signal); }

@media (max-width: 860px) {
  .deck { padding: 30px var(--s3) var(--s5); }
  .deck__top,
  .deck__behind { min-height: 0; }
  .deck__rail {
    top: auto;
    right: auto;
    bottom: 0;
    left: 50%;
    flex-direction: row;
    transform: translateX(-50%);
  }
  /* On a phone the rail lies along the bottom, so it is the width that has to be bounded and
     the dots that scroll sideways. */
  .deck__rail { max-width: calc(100% - var(--s6)); max-height: none; }
  .deck__dots { flex-direction: row; margin: 0 var(--s2); min-width: 0; overflow-x: auto; overflow-y: visible; }
  .deck__dot--on::before { height: 9px; width: 22px; }
}

/* ── Not connected yet ────────────────────────────────────────────────────── */
.deck__empty--setup h2 { color: var(--text); }

.deck__empty-mark--setup {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  color: var(--accent);
}

.deck__go {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--primary-h);
  margin-top: var(--s4);
  padding: 0 var(--s5);
  border: 0;
  border-radius: var(--r-pill);
  background: var(--accent);
  color: var(--on-accent, #fff);
  font: inherit;
  font-size: var(--t-md);
  font-weight: 650;
  cursor: pointer;
}

.deck__go:hover { filter: brightness(1.08); }
</style>
