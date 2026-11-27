<script>
/**
 * A heading row that stays at the top of its scroller while its section scrolls under it: Next up's group
 * headers on a phone (the designer's guidance of 2026-11-27, §8.1), landmarks in a long list. It sits on
 * the band's own background, so cards pass under it cleanly, and shows a rule under itself only while it
 * is stuck, which is when something is passing under it.
 *
 * Stuck is read off a zero-height sentinel just above the bar: once the sentinel has scrolled out of the
 * top of the scroller, the bar is pinned. `sticky=false` is a plain heading row (desktop's group headers).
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
     */
    tone: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'raised'].includes(v),
    },
  },

  data() {
    return { stuck: false };
  },

  watch: {
    sticky() {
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
    observe() {
      this.observer?.disconnect();
      this.observer = null;
      this.stuck = false;
      if (!this.sticky || typeof IntersectionObserver === 'undefined' || !this.$refs.sentinel) {
        return;
      }
      // The sentinel leaves the scroller's top edge exactly when the bar starts to stick.
      this.observer = new IntersectionObserver(([entry]) => {
        this.stuck = !entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0) + 1;
      }, { rootMargin: '-1px 0px 0px 0px', threshold: [0] });
      this.observer.observe(this.$refs.sentinel);
    },
  },
};
</script>

<template>
  <div
    ref="sentinel"
    class="sticky-bar__sentinel"
    aria-hidden="true"
  />
  <div
    class="sticky-bar"
    :class="{ 'sticky-bar--sticky': sticky, 'sticky-bar--stuck': sticky && stuck, 'sticky-bar--controls': controls, 'sticky-bar--raised': tone === 'raised' }"
    v-bind="$attrs"
  >
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.sticky-bar__sentinel {
  height: 0;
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
</style>
