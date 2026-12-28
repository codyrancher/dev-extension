<script>
/**
 * A heading row that stays at the top of its scroller while its section scrolls under it: Next up's group
 * headers on a phone (the designer's guidance of 2026-11-27, §8.1), landmarks in a long list. It sits on
 * the band's own background, so cards pass under it cleanly, and shows a rule under itself only while it
 * is stuck, which is when something is passing under it.
 *
 * Stuck is read off a zero-height sentinel just above the bar: once the sentinel has scrolled out of the
 * top of the scroller, the bar is pinned. `sticky=false` is a plain heading row (desktop's group headers).
 *
 * `edge="bottom"` is the other use: a card's action bar on a phone, kept in view at the bottom of the screen
 * while the card above it is taller than the screen (P2's setup card). Its sentinel sits just below it, its rule
 * is above it while stuck, and it holds its content at full width. The sentinel takes back its parent's row gap,
 * so a card's foot under the bar is the card's own padding and not a gap after an element nobody sees.
 *
 * With no tone, that bar is the page's own (a workspace's action on a phone): the last thing on the page, in the page's
 * color, and down to the foot of the screen rather than above the page's bottom padding (`--dev-page-foot`, Page.vue).
 */
export default {
  name: 'StickyBar',

  // Two roots (the sentinel must sit outside the sticky bar, in the same parent), so attributes go on the bar.
  inheritAttrs: false,

  props: {
    /** Pinned to the top of its scroller while its section scrolls. False: a plain row. */
    sticky: {
      type:    Boolean,
      default: true,
    },
    /**
     * A row of controls rather than a heading (a findings section's position row): no inset, its controls
     * centered on one 32px line (44 on a phone), on the surface it sits on, a dialog's or the page's.
     */
    controls: {
      type:    Boolean,
      default: false,
    },
    /**
     * The ground it sits on: '' the page's or a dialog's, 'raised' a raised box's (`--dev-card-bg`), so a tracker's
     * head stuck at the top of its scroller is the color of the box it heads, not of the page under the box.
     * 'accent' and 'warning' are those Cards' own, drawn opaque over the ground under the card (`--dev-ground`, which a
     * terminal-toned Box sets), so a chat's question card has one color under its answer row while the row is stuck.
     */
    tone: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'raised', 'accent', 'warning'].includes(v),
    },
    /** Which edge of its scroller it sticks to: 'top' (a heading) or 'bottom' (an action bar). */
    edge: {
      type:      String,
      default:   'top',
      validator: (v) => ['top', 'bottom'].includes(v),
    },
  },

  emits: ['stuck'],
  data() {
    return { stuck: false, inset: 0, pull: 0 };
  },

  watch: {
    /** Pinned or not, told to the host (the Workbench marks its section chip only while its bar is pinned). */
    stuck(now) {
      this.$emit('stuck', now);
    },
    sticky() {
      this.observe();
    },
    edge() {
      this.observe();
    },
  },

  mounted() {
    this.observe();
  },

  beforeUnmount() {
    this.observer?.disconnect();
  },

  methods: {
    /**
     * Its scroller's padding on the edge it sticks to (the Workbench's section bar, 2026-12-01): sticky holds a bar
     * that far inside the scroller's edge, and what scrolls passes through that strip above it (a page's 10px inset
     * showed the card under the bar). The bar is drawn that much further out, so it sits on the scroller's very edge.
     */
    scrollerPad() {
      const at = this.scroller();

      return at ? parseFloat(getComputedStyle(at)[this.edge === 'bottom' ? 'paddingBottom' : 'paddingTop']) || 0 : 0;
    },

    /**
     * The element that scrolls it, or null for the page itself: as for `position: sticky`, the nearest ancestor whose
     * overflow is anything but visible or clip. `hidden` counts: the workspace page's main is `overflow: hidden`, and
     * passing over it reached Rancher's own main, zero pixels tall, so every bar on the page read as pinned.
     */
    scroller() {
      let at = this.$refs.sentinel?.parentElement;

      while (at && at !== document.body && /^(visible|clip)$/.test(getComputedStyle(at).overflowY)) {
        at = at.parentElement;
      }

      return at && at !== document.body ? at : null;
    },

    observe() {
      this.observer?.disconnect();
      this.observer = null;
      this.stuck = false;
      this.inset = this.sticky ? this.scrollerPad() : 0;
      // A bottom sentinel is one more item in its parent's column, so the parent's gap would open under the bar.
      this.pull = this.edge === 'bottom' && this.$refs.sentinel ? parseFloat(getComputedStyle(this.$refs.sentinel.parentElement).rowGap) || 0 : 0;
      if (!this.sticky || typeof IntersectionObserver === 'undefined' || !this.$refs.sentinel) {
        return;
      }
      // The sentinel leaves the scroller's edge exactly when the bar starts to stick.
      const bottom = this.edge === 'bottom';

      // Measured against its own scroller, so a bar pinned under an app bar is stuck from the moment it pins.
      this.observer = new IntersectionObserver(([entry]) => {
        this.stuck = !entry.isIntersecting && (bottom ? entry.boundingClientRect.top > (entry.rootBounds?.bottom ?? Infinity) - 1 : entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0) + 1);
      }, {
        root: this.scroller(), rootMargin: bottom ? '0px 0px -1px 0px' : '-1px 0px 0px 0px', threshold: [0],
      });
      this.observer.observe(this.$refs.sentinel);
    },
  },
};
</script>

<template>
  <div
    v-if="edge === 'top'"
    ref="sentinel"
    class="sticky-bar__sentinel"
    aria-hidden="true"
  />
  <div
    class="sticky-bar"
    :class="{ 'sticky-bar--sticky': sticky, 'sticky-bar--stuck': sticky && stuck, 'sticky-bar--controls': controls, 'sticky-bar--raised': tone === 'raised', 'sticky-bar--accent': tone === 'accent', 'sticky-bar--warning': tone === 'warning', 'sticky-bar--bottom': edge === 'bottom' }"
    :style="inset ? { [edge === 'bottom' ? 'bottom' : 'top']: `${ -inset }px` } : undefined"
    v-bind="$attrs"
  >
    <slot />
  </div>
  <div
    v-if="edge === 'bottom'"
    ref="sentinel"
    class="sticky-bar__sentinel"
    :class="{ 'sticky-bar__sentinel--foot': !tone }"
    :style="pull ? { marginTop: `${ -pull }px` } : undefined"
    aria-hidden="true"
  />
</template>

<style lang="scss" scoped>
.sticky-bar__sentinel {
  height: 0;

  /* Under the bar and not on it, so the bar is still seen to be stuck until the page is at its very end. */
  &--foot { margin-bottom: calc(-1 * var(--dev-page-foot, 0px)); }
}

.sticky-bar {
  display:       flex;
  flex-wrap:     wrap;
  align-items:   baseline;
  gap:           var(--dev-space-2);
  min-width:     0;
  min-height:    40px;
  /* The left inset is the cards' (UiItemCard's 1px border and 16px padding), so a header starts where card text does. */
  padding:       var(--dev-space-3) 0 var(--dev-space-2) 17px;
  border-bottom: 1px solid transparent;
}

.sticky-bar--sticky {
  position:   sticky;
  top:        0;
  z-index:    1;
  background: var(--box-bg);
}

.sticky-bar--stuck {
  border-bottom-color: var(--border);
}

.sticky-bar--controls {
  align-items: center;
  min-height:  32px;
  padding:     2px 0;
  background:  var(--dm-bg, var(--body-bg));

  @media (max-width: 760px) {
    min-height: 44px;
    padding:    0;
  }
}

/* After the rules above, so it wins over both grounds they paint. */
.sticky-bar--raised {
  background: var(--dev-card-bg);
}

/* Card's accent and warning tones (ui/layout/Card.vue), the translucent one composed over the ground it sits on. */
.sticky-bar--accent {
  background: color-mix(in srgb, var(--dev-accent) 6%, var(--dev-ground, var(--body-bg)));
}

.sticky-bar--warning {
  background: var(--warning-banner-bg);
}

/* An action bar: its content at full width, and its rule above it while something passes under it. */
.sticky-bar--bottom {
  display:       block;
  top:           auto;
  bottom:        0;
  padding:       var(--dev-space-2) 0;
  border-top:    1px solid transparent;
  border-bottom: 0;

  &:not(.sticky-bar--raised):not(.sticky-bar--accent):not(.sticky-bar--warning) {
    padding-bottom: var(--dev-inset);
    background:     var(--dm-bg, var(--body-bg));
  }

  &.sticky-bar--stuck {
    border-top-color: var(--border);
  }
}
</style>
