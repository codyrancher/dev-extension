<script>
// Everything that floats beside the control that opened it: menus, the reviewer picker, a card's
// popovers, the hover cards on a row.
//
// There were ten of these and seven ways of placing them. Each one measured its button, guessed
// a corner, listened on the document for a click elsewhere and for Escape - some while closed as
// well as open, some at the capture phase and some not, some not at all - and picked a z-index
// to beat whatever had been in the way: 40, 100, 1000, 1100, 1400, 2000, 3100. So a menu in a
// dialog took Escape from the dialog or lost it to the dialog depending on which one it was.
//
// This is all of that once:
//
//   - teleported to the body, because every one of them is opened from inside something that
//     clips - a scrolling tab row, a card that is `overflow: hidden` four boxes deep and
//     transformed by the deck besides, a column in a dialog - and no z-index reaches out of a
//     clipping ancestor;
//   - placed by menu-place.mjs from what the control and the panel actually measure, after the
//     panel has rendered (it is hidden for that one frame rather than drawn somewhere and
//     moved), and placed again on any scroll or resize while it is open, because the panel is
//     fixed to the window and the control is not;
//   - on the pile of open layers (layers.ts) while it is open, which is what gives it Escape
//     before the dialog under it and closes it on a press anywhere else - and nothing is
//     listened for while it is shut.
//
// The panel is the surface - the edge, the background, the shadow - and the slot is what is in
// it. A caller styles its own content rather than this element: a slot's elements carry the
// caller's scope, and this element carries this file's.
import { placeMenu } from '../menu-place.mjs';
import { depthOf, openLayer } from './layers';

/** Room between the anchor and a panel with a pointer, for the point to sit in. */
const POINT_GAP = 10;

/**
 * The pointer for a panel placed beside its anchor: on the edge facing the anchor, level with the
 * anchor's middle, kept clear of the panel's corners; none when the panel ended up over the anchor.
 */
function pointAt(anchor, at, width, height) {
  const edge = at.left >= anchor.right ? 'left' : at.left + width <= anchor.left ? 'right' : '';
  const middle = anchor.top + anchor.height / 2 - at.top;

  return { edge, y: Math.round(Math.max(12, Math.min(middle, height - 12))) };
}

export default {
  name: 'DevPopover',

  inheritAttrs: false,

  props: {
    open: {
      type:    Boolean,
      default: false,
    },

    /**
     * What it hangs from: an element, or a point `{ x, y }` - where a right-click landed.
     *
     * A press on an element anchor is not a press outside, so the control that opened the panel
     * can close it with the same press rather than the press closing it and the click opening it
     * again.
     */
    anchor: {
      type:    null,
      default: null,
    },

    /** `end`: right edges together, a caret's menu. `start`: left edges together. */
    align: {
      type:    String,
      default: 'end',
    },

    /** The side tried first: `below`, `above`, or `right` for beside the anchor. */
    side: {
      type:    String,
      default: 'below',
    },

    /**
     * In the Focus view's look rather than the dashboard's. Its tokens are declared on
     * `.dev-focus`, and this is on the body, outside that element - so the class travels with
     * the panel, as it does with DevModal's `focus`.
     */
    focus: {
      type:    Boolean,
      default: false,
    },

    /** Along the bottom of the screen rather than beside the anchor: the shape a phone wants. */
    sheet: {
      type:    Boolean,
      default: false,
    },

    /**
     * Beside its anchor (`side="right"`), a point on the edge facing it, level with the anchor's
     * middle: a card for a full-width row lands past the row's far end, and the point is what
     * says which row it came from.
     */
    pointer: {
      type:    Boolean,
      default: false,
    },
    /** False for a hover card. See `holds` in layers.ts. */
    holds: {
      type:    Boolean,
      default: true,
    },

    role: {
      type:    String,
      default: 'menu',
    },

    /** A fixed width (e.g. '380px'), still never wider than the window. Empty: as wide as its content. */
    width: {
      type:    String,
      default: '',
    },

    /** Room between the anchor and the panel, in px: e.g. to hang it clear of the bar the anchor sits in. */
    gap: {
      type:    Number,
      default: null,
    },
  },

  /** `close`, with why: 'escape' or 'outside'. Opening and closing are the caller's state. */
  emits: ['close'],

  data() {
    return {
      at: {
        top: 0, left: 0, maxHeight: 0, above: false,
      },
      /** False for the one frame between rendering the panel and measuring it. */
      placed: false,
      /** Where the pointer is: the edge it is on ('' for none) and how far down the panel. */
      point:  { edge: '', y: 0 },
      depth:  0,
      /** Opened from inside a toast (P2's "Dev is installed" notice): drawn above toasts, not under the one it belongs to. */
      overToast: false,
      /** A sheet being dragged down by its grabber: how far, in px. */
      dragY:  0,
    };
  },

  computed: {
    placement() {
      const z = `calc(var(${ this.overToast ? '--dev-z-toast' : '--dev-z-popover' }) + ${ this.depth + (this.overToast ? 1 : 0) })`;

      if (this.sheet) {
        return { zIndex: z, transform: this.dragY ? `translateY(${ this.dragY }px)` : null };
      }

      return {
        width:                   this.width || null,
        top:                     `${ this.at.top }px`,
        left:                    `${ this.at.left }px`,
        maxHeight:               this.at.maxHeight ? `${ this.at.maxHeight }px` : null,
        visibility:              this.placed ? null : 'hidden',
        zIndex:                  z,
        '--dev-popover-point-y': this.point.edge ? `${ this.point.y }px` : null,
      };
    },
  },

  watch: {
    open(now) {
      return now ? this.show() : this.hide();
    },

    // A hover card moving from one row to the next is the same panel with a new anchor.
    anchor() {
      if (this.open) {
        this.$nextTick(this.place);
      }
    },
  },

  mounted() {
    if (this.open) {
      this.show();
    }
  },

  beforeUnmount() {
    this.hide();
  },

  methods: {
    show() {
      if (this.closeLayer) {
        return;
      }
      this.placed = false;
      this.layer = {
        holds:     this.holds,
        // The sheet's scrim is its own: a tap there closes it on the click, so the click lands on nothing underneath.
        contains:  (node) => !!(this.$refs.panel?.contains(node) || this.anchorEl()?.contains(node) || this.$refs.scrim?.contains(node)),
        onOutside: () => this.$emit('close', 'outside'),
        onKey:     (event) => {
          // Tab from inside closes it back to its control, as a menu does: the dialog under it
          // would otherwise take the key and pull focus out of a list it cannot see into.
          if (event.key === 'Tab' && this.$refs.panel?.contains(document.activeElement)) {
            event.preventDefault();
            this.$emit('close', 'tab');
            this.anchorEl()?.focus?.({ preventScroll: true });

            return true;
          }
          if (event.key !== 'Escape') {
            return false;
          }
          event.stopPropagation();
          // Focus goes back to the control only when it was in here: a hover card closed from
          // the keyboard should not move the caret of somebody typing elsewhere.
          const inside = this.$refs.panel?.contains(document.activeElement);

          this.$emit('close', 'escape');
          if (inside) {
            this.anchorEl()?.focus?.({ preventScroll: true });
          }

          return true;
        },
      };
      this.closeLayer = openLayer(this.layer);
      this.depth = depthOf(this.layer);
      this.overToast = !!this.anchorEl()?.closest?.('.ui-toast');
      // Captured, because what moves the anchor is usually an inner scroller - a tab row, a
      // column - and its scroll does not bubble to the window.
      window.addEventListener('scroll', this.place, true);
      window.addEventListener('resize', this.place);
      this.$nextTick(this.place);
    },

    hide() {
      if (!this.closeLayer) {
        return;
      }
      this.closeLayer();
      this.closeLayer = null;
      window.removeEventListener('scroll', this.place, true);
      window.removeEventListener('resize', this.place);
    },

    anchorEl() {
      return this.anchor instanceof Element ? this.anchor : null;
    },

    /** The sheet's grabber: drag it down past 64px and the sheet closes, as a phone's sheets do. */
    dragStart(event) {
      const startY = event.clientY;
      const grabber = event.currentTarget;
      const move = (e) => {
        this.dragY = Math.max(0, e.clientY - startY);
      };
      const end = () => {
        grabber.removeEventListener('pointermove', move);
        grabber.removeEventListener('pointerup', end);
        grabber.removeEventListener('pointercancel', end);
        if (this.dragY > 64) {
          this.$emit('close', 'swipe');
        }
        this.dragY = 0;
      };

      grabber.setPointerCapture?.(event.pointerId);
      grabber.addEventListener('pointermove', move);
      grabber.addEventListener('pointerup', end);
      grabber.addEventListener('pointercancel', end);
    },

    anchorRect() {
      const el = this.anchorEl();

      if (el) {
        const r = el.getBoundingClientRect();
        // Opened from a toast: above or below the whole toast, so it does not cover the words it is a menu for.
        const toast = this.overToast ? el.closest('.ui-toast')?.getBoundingClientRect() : null;

        return toast ? {
          left: r.left, right: r.right, width: r.width, top: toast.top, bottom: toast.bottom, height: toast.height,
        } : r;
      }
      const { x, y } = this.anchor || {};

      return Number.isFinite(x) && Number.isFinite(y) ? {
        top: y, bottom: y, left: x, right: x, width: 0, height: 0,
      } : null;
    },

    /**
     * Put it where it fits, from what both rectangles measure.
     *
     * The panel's height is its content's rather than its box's: once a short window has capped
     * it, the box is the cap, and placing by that would decide it fits and uncap it on the next
     * scroll - a panel that grew and shrank as the page moved.
     */
    place() {
      if (!this.open || this.sheet) {
        this.placed = true;

        return;
      }
      const anchor = this.anchorRect();
      const panel = this.$refs.panel;

      if (!anchor || !panel) {
        // Shown where it last was rather than open and invisible, which reads as a dead control.
        this.placed = true;

        return;
      }
      const box = panel.getBoundingClientRect();
      const height = Math.max(box.height, panel.scrollHeight + panel.offsetHeight - panel.clientHeight);

      this.at = placeMenu(anchor, { width: box.width, height }, { width: window.innerWidth, height: window.innerHeight }, {
        align: this.align, side: this.side, ...(this.pointer ? { gap: POINT_GAP } : {}), ...(this.gap !== null ? { gap: this.gap } : {}),
      });
      this.point = this.pointer && this.side === 'right' ? pointAt(anchor, this.at, box.width, this.at.maxHeight || height) : { edge: '', y: 0 };
      this.placed = true;
    },
  },
};
</script>

<template>
  <Teleport to="body">
    <!-- A sheet's scrim: the page under it is out of reach until the sheet goes, and a tap on it closes the sheet. -->
    <div
      v-if="open && sheet"
      ref="scrim"
      class="dev-popover-scrim"
      :style="{ zIndex: placement.zIndex }"
      aria-hidden="true"
      @click="$emit('close', 'scrim')"
    />
    <!-- The Focus view's popovers ease in; the dashboard's menus are simply there. -->
    <Transition
      name="dev-popover"
      :css="focus"
    >
      <div
        v-if="open"
        ref="panel"
        v-bind="$attrs"
        class="dev-popover"
        :class="{
          'dev-focus': focus,
          'dev-popover--focus': focus,
          'dev-popover--above': at.above,
          'dev-popover--capped': !!at.maxHeight && !sheet,
          'dev-popover--sheet': sheet,
          [`dev-popover--point-${ point.edge }`]: !!point.edge && !sheet,
        }"
        :role="role"
        :style="placement"
      >
        <div
          v-if="sheet"
          class="dev-popover__grabber"
          aria-hidden="true"
          @pointerdown="dragStart"
        />
        <slot />
      </div>
    </Transition>
  </Teleport>
</template>

<style lang="scss" scoped>
/*
 * The dashboard's look: the page's background, its border, a shadow that lifts it off the page.
 * Sized by its content and never wider than the window.
 *
 * It scrolls inside itself only when `place` has had to cap it - `overscroll-behavior` keeps that
 * scroll out of the page under it. Otherwise it clips nothing, because what is in it may open
 * something of its own past its edge: the line-label picker's suggestions hang below it.
 */
.dev-popover {
  position:            fixed;
  width:               max-content;
  max-width:           calc(100vw - 16px);
  margin:              0;
  background:          var(--body-bg);
  color:               var(--body-text);
  border:              1px solid var(--border);
  border-radius:       var(--dev-r-ctl);
  // Per theme (design/tokens.css): black shadows read as a smudge on white.
  box-shadow:          var(--dev-shadow-popover);

  // Flipped above its control: the shadow falls the other way, or it hangs from nothing.
  &--above { box-shadow: var(--dev-shadow-popover-above); }

  &--capped,
  &--sheet {
    overflow-y:          auto;
    overscroll-behavior: contain;
  }

  // The Focus view's: its surface, its stronger edge, its larger radius and its own padding.
  &--focus {
    min-width:     220px;
    max-width:     min(420px, 80vw);
    padding:       var(--s3);
    background:    var(--surface);
    color:         var(--text);
    border-color:  var(--border-strong);
    border-radius: var(--r-lg);
    box-shadow:    var(--shadow-3);
    font-family:   var(--font);
  }

  // The point: a square turned to a diamond, half of it out past the edge facing the anchor, in the
  // panel's own background and border so it reads as part of the panel rather than laid on it.
  &--point-left::before,
  &--point-right::before {
    content:       '';
    position:      absolute;
    top:           calc(var(--dev-popover-point-y, 16px) - 6px);
    width:         11px;
    height:        11px;
    background:    inherit;
    border:        inherit;
    border-radius: 0;
    transform:     rotate(45deg);
  }

  &--point-left::before {
    left:         -7px;
    border-width: 0 0 1px 1px;
  }

  &--point-right::before {
    right:        -7px;
    border-width: 1px 1px 0 0;
  }

  &--sheet {
    inset:         auto 0 0 0;
    width:         auto;
    max-width:     none;
    max-height:    80vh;
    padding-bottom: env(safe-area-inset-bottom, 0px);
    border-width:  1px 0 0;
    border-radius: var(--r-lg) var(--r-lg) 0 0;
  }

  // The sheet's grabber: a 36 by 4 bar in a 24px strip, dragged down to close.
  &__grabber {
    display:         flex;
    justify-content: center;
    align-items:     center;
    height:          24px;
    touch-action:    none;
    cursor:          grab;

    &::after {
      content:       '';
      width:         36px;
      height:        4px;
      border-radius: var(--r-pill);
      background:    var(--border);
    }
  }
}

.dev-popover-scrim {
  position:   fixed;
  inset:      0;
  background: var(--dev-scrim);
}

.dev-popover-enter-active { transition: opacity var(--fast) var(--ease-out), transform var(--fast) var(--ease-out); }
.dev-popover-leave-active { transition: opacity var(--fast) linear; }
.dev-popover-enter-from,
.dev-popover-leave-to { opacity: 0; transform: translateY(-4px); }
</style>
