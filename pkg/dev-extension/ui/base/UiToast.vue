<script>
// Fixed bottom-center floating toast on the token scale: an outcome that landed somewhere other than where the person
// pressed ("Reviewing #19961 in lte-pr-19961 · Open"). Never an error: an error stays where the work was, until the
// person retries or dismisses it.
//
// The rules live here so every caller gets them (the notification spec, 3.1): a polite status for a screen reader;
// six seconds, paused while the pointer is over it or focus is inside it; and one at a time, so a newer toast
// replaces the one on screen. A caller that keeps a toast up for longer passes `duration: 0` and closes it itself.

/** The toast on screen now, so a newer one can put it away. */
let current = null;

export default {
  name: 'UiToast',

  props: {
    tone: {
      type:      String,
      default:   'default',
      validator: (v) => ['default', 'info', 'success'].includes(v),
    },

    /** Vertical placement: `bottom` at standard safe-area offset, or `bar` above a bottom bar. */
    offset: {
      type:      String,
      default:   'bottom',
      validator: (v) => ['bottom', 'bar'].includes(v),
    },

    /**
     * `center` (bottom-center), or `end`: the bottom-right corner, 20px in, 360px wide, and full width with 16px
     * gutters below 760px. Nothing of Rancher's lives there, so a notice drawn over any Rancher page covers no
     * control of it (P2's "Dev is installed" notice).
     */
    placement: {
      type:      String,
      default:   'center',
      validator: (v) => ['center', 'end'].includes(v),
    },

    /** How long it stays, in ms, not counting time under the pointer or with focus inside; 0 stays until closed. */
    duration: {
      type:    Number,
      default: 6000,
    },
  },

  emits: ['close'],

  data() {
    return {
      shown: true, left: this.duration, startedAt: 0, timer: null, held: false,
    };
  },

  mounted() {
    if (current && current !== this) {
      current.dismiss();
    }
    current = this;
    this.run();
  },

  beforeUnmount() {
    clearTimeout(this.timer);
    if (current === this) {
      current = null;
    }
  },

  methods: {
    run() {
      if (!this.duration || this.held || !this.shown) {
        return;
      }
      this.startedAt = Date.now();
      this.timer = setTimeout(() => this.dismiss(), this.left);
    },

    /** Hover or focus: the clock stops, so the person can read it or reach its action. */
    hold() {
      if (this.held) {
        return;
      }
      this.held = true;
      clearTimeout(this.timer);
      this.left = Math.max(1000, this.left - (Date.now() - this.startedAt));
    },

    release(event) {
      // Focus moving within the toast is not leaving it.
      if (event?.relatedTarget && this.$el?.contains?.(event.relatedTarget)) {
        return;
      }
      this.held = false;
      this.run();
    },

    dismiss() {
      clearTimeout(this.timer);
      if (this.shown) {
        this.shown = false;
        this.$emit('close');
      }
      if (current === this) {
        current = null;
      }
    },
  },
};
</script>

<template>
  <div
    v-if="shown"
    class="ui-toast"
    :class="[`ui-toast--tone-${ tone }`, `ui-toast--offset-${ offset }`, `ui-toast--placement-${ placement }`]"
    role="status"
    aria-live="polite"
    @mouseenter="hold"
    @mouseleave="release"
    @focusin="hold"
    @focusout="release"
  >
    <span class="ui-toast__body"><slot /></span>
    <span
      v-if="$slots.action"
      class="ui-toast__action"
    ><slot name="action" /></span>
  </div>
</template>

<style lang="scss" scoped>
/*
 * Every bottom stands on the window's footer (--dev-footer-h, which AppShell keeps on the document while it draws one,
 * and none on a phone), so a toast that waits to be closed is never over its meters. A centered toast is as wide as its
 * words, up to the window less 16px a side: placed at 50% with no width, it shrank to the half of the window right of
 * its left edge, and five words took four lines on a phone.
 */
.ui-toast {
  position:      fixed;
  left:          50%;
  bottom:        calc(var(--dev-space-5, 24px) + var(--dev-footer-h, 0px) + env(safe-area-inset-bottom, 0px));
  z-index:       var(--dev-z-toast, 200);
  display:       inline-flex;
  align-items:   center;
  gap:           var(--dev-space-3);
  width:         max-content;
  max-width:     min(720px, calc(100vw - 2 * var(--dev-space-4, 16px)));
  padding:       var(--dev-space-2) var(--dev-space-4);
  border:        1px solid var(--border);
  border-radius: var(--dev-r-ctl);
  background:    var(--body-bg);
  color:         var(--body-text);
  font-size:     13px;
  // Per theme (design/tokens.css): the body text's color made a white glow under it in dark.
  box-shadow:    var(--dev-shadow-toast);
  transform:     translateX(-50%);

  &--offset-bar {
    bottom: calc(var(--dev-space-5, 24px) + 64px + var(--dev-footer-h, 0px) + env(safe-area-inset-bottom, 0px));
  }

  &--placement-end {
    left:           auto;
    right:          calc(20px + env(safe-area-inset-right, 0px));
    bottom:         calc(20px + var(--dev-footer-h, 0px) + env(safe-area-inset-bottom, 0px));
    flex-direction: column;
    align-items:    stretch;
    width:          360px;
    max-width:      calc(100vw - 2 * var(--dev-space-4, 16px));
    padding:        var(--dev-space-3) var(--dev-space-4);
    transform:      none;

    @media (max-width: 760px) {
      left:   var(--dev-space-4, 16px);
      right:  var(--dev-space-4, 16px);
      bottom: calc(var(--dev-space-4, 16px) + var(--dev-footer-h, 0px) + env(safe-area-inset-bottom, 0px));
      width:  auto;
    }
  }

  &--tone-info {
    border-color: var(--dev-accent);
  }

  &--tone-success {
    border-color: var(--status-done);
  }
}
.ui-toast__body {
  min-width:   0;
  line-height: 18px;
}

.ui-toast__action {
  display:         flex;
  justify-content: flex-end;

  .ui-toast--placement-center & { flex: none; }
}
</style>
