<script>
// A picture you can look into: fitted to the box at first, then zoomed and dragged around.
//
// There were four of these - the card's media viewer, a comment's artifact viewer, a pane's file
// viewer and Strata's image viewer - and they disagreed about everything a hand notices: two
// zoomed about the pointer and one about the middle, one could be pinched and three could not, a
// trackpad flick zoomed one of them by a third and another by nothing, and a double-click either
// zoomed or reset depending on which one it was.
//
// So, here and once:
//
//   - the wheel zooms about the pointer, by how far the wheel moved rather than by a fixed step,
//     so a mouse's notch and a trackpad's stream of small deltas zoom at the same speed;
//   - two fingers pinch about their midpoint and pan with it;
//   - one finger or the mouse drags, once there is somewhere to drag to (zoomed in);
//   - a double-click zooms in on the point, or back out to fit;
//   - a click on the space round the picture - not a drag, and not on the picture - is `tap`,
//     which a viewer takes to mean "close".
//
// The slot is the picture, drawn at its fitted size (`max-width`/`max-height: 100%`); this moves
// and scales the box it sits in.
//
// In the library since 2026-11-26: the 0.3.861 migration rewrote it as two Boxes and dropped its
// styles, and with them the clipping, the fitted size and touch-action - so a picture opened far
// too big and would neither zoom nor pan. This is the version from before that, unchanged.

/** Fitted, and as far in as anybody reads a screenshot. */
const MIN = 1;
const MAX = 8;

/** How much one pixel of wheel travel zooms. A mouse notch is about 100px: 1.16x. */
const PER_PX = 0.0015;

export default {
  name: 'UiZoomStage',

  emits: ['zoom', 'tap'],

  data() {
    return {
      scale: MIN,
      x:     0,
      y:     0,
      /** A button or a double-click asked, so the move eases; a hand moves it directly. */
      easing:   false,
      dragging: false,
    };
  },

  computed: {
    moved() {
      return {
        transform:  `translate(${ this.x }px, ${ this.y }px) scale(${ this.scale })`,
        transition: this.easing ? undefined : 'none',
      };
    },
  },

  watch: {
    // From the start, so a viewer showing the last picture's zoom hears this one opened fitted.
    scale: {
      immediate: true,
      handler(now) {
        this.$emit('zoom', now);
      },
    },
  },

  created() {
    /** Every pointer that is down, by id, where it last was. */
    this.pointers = new Map();
    this.pinch = null;
    this.travel = 0;
  },

  methods: {
    /** Back to fitted. */
    reset() {
      this.easing = true;
      this.scale = MIN;
      this.x = 0;
      this.y = 0;
    },

    /** A step from a button: about the middle, eased. */
    zoomBy(factor) {
      this.easing = true;
      this.zoomAt(this.scale * factor);
    },

    /**
     * To `next`, keeping the point at `clientX`/`clientY` where it is on the screen. Without a
     * point, the middle of the box.
     */
    zoomAt(next, clientX, clientY) {
      const to = Math.min(MAX, Math.max(MIN, next));
      const box = this.$el.getBoundingClientRect();

      if (clientX !== undefined && clientY !== undefined) {
        const px = clientX - box.left - box.width / 2;
        const py = clientY - box.top - box.height / 2;
        const ratio = to / this.scale;

        this.x = px - (px - this.x) * ratio;
        this.y = py - (py - this.y) * ratio;
      } else {
        this.x *= to / this.scale;
        this.y *= to / this.scale;
      }
      this.scale = to;
      // Fitted is fitted: nothing left to have dragged it away from the middle.
      if (to === MIN) {
        this.x = 0;
        this.y = 0;
      }
    },

    onWheel(event) {
      event.preventDefault();
      // Lines and pages, which some mice and Firefox report, as pixels.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
      const factor = Math.min(2, Math.max(0.5, Math.exp(-event.deltaY * unit * PER_PX)));

      this.easing = false;
      this.zoomAt(this.scale * factor, event.clientX, event.clientY);
    },

    onDown(event) {
      if (event.button !== undefined && event.button > 0) {
        return;
      }
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      // Kept, because once the pointer is captured the click that ends this press is the box's.
      this.pressedOn = event.target;
      this.$el.setPointerCapture?.(event.pointerId);
      this.easing = false;
      if (this.pointers.size === 1) {
        this.travel = 0;
        this.dragging = this.scale > MIN;
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];

        this.dragging = false;
        this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale: this.scale };
      }
    },

    onMove(event) {
      const was = this.pointers.get(event.pointerId);

      if (!was) {
        return;
      }
      const now = { x: event.clientX, y: event.clientY };

      this.pointers.set(event.pointerId, now);
      this.travel += Math.hypot(now.x - was.x, now.y - was.y);

      if (this.pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };

        // The midpoint moves by half of what one finger did; the picture goes with it.
        this.x += (now.x - was.x) / 2;
        this.y += (now.y - was.y) / 2;
        if (this.pinch.dist > 0) {
          this.zoomAt(this.pinch.scale * Math.hypot(a.x - b.x, a.y - b.y) / this.pinch.dist, mid.x, mid.y);
        }

        return;
      }
      if (this.dragging) {
        this.x += now.x - was.x;
        this.y += now.y - was.y;
      }
    },

    onUp(event) {
      this.pointers.delete(event.pointerId);
      if (this.pointers.size < 2) {
        this.pinch = null;
      }
      if (!this.pointers.size) {
        this.dragging = false;
      }
    },

    onDouble(event) {
      this.easing = true;
      if (this.scale > MIN) {
        this.reset();
      } else {
        this.zoomAt(2.5, event.clientX, event.clientY);
      }
    },

    /** A click that was not the end of a drag, begun on the box rather than on the picture. */
    onClick() {
      if (this.travel > 6) {
        return;
      }
      if (this.pressedOn === this.$el || this.pressedOn === this.$refs.content) {
        this.$emit('tap');
      }
    },
  },
};
</script>

<template>
  <div
    class="zoom-stage"
    :class="{ 'zoom-stage--grab': scale > 1, 'zoom-stage--held': dragging }"
    @wheel="onWheel"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @dblclick="onDouble"
    @click="onClick"
  >
    <div
      ref="content"
      class="zoom-stage__content"
      :style="moved"
    >
      <slot />
    </div>
  </div>
</template>

<style lang="scss" scoped>
// The box clips; what is inside moves and scales, so panning never grows the dialog or scrolls
// the page behind it. `touch-action: none` hands every finger to the handlers above.
.zoom-stage {
  position:            relative;
  // The whole of the room it is put in, whichever way its parent lays things out.
  flex:                1 1 auto;
  align-self:          stretch;
  min-width:           0;
  min-height:          0;
  overflow:            hidden;
  touch-action:        none;
  overscroll-behavior: contain;
  user-select:         none;

  &--grab { cursor: grab; }
  &--held { cursor: grabbing; }
}

.zoom-stage__content {
  display:          flex;
  align-items:      center;
  justify-content:  center;
  width:            100%;
  height:           100%;
  transform-origin: 50% 50%;
  transition:       transform .18s ease-out;
  will-change:      transform;

  // The picture at its fitted size, whatever element it is.
  > :deep(*) {
    max-width:         100%;
    max-height:        100%;
    -webkit-user-drag: none;
  }
}
</style>
