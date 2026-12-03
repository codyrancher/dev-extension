<script>
/**
 * A veil over the whole screen with a hole, outlined, around each thing being pointed at: a guided tour's spotlight.
 * `boxes` are rectangles on the screen (`{ x, y, width, height }`, padded already). The veil takes every press while it
 * is up, holes included, so the page under it does only what the tour does; the tour's own card sits over it. With no
 * boxes it is the veil alone. Decorative to a screen reader: the card says what is pointed at.
 */
let ids = 0;

export default {
  name: 'UiSpotlight',

  props: {
    /** The holes: `[{ x, y, width, height }]`, in screen pixels. */
    boxes: {
      type:    Array,
      default: () => [],
    },
    /** A hole's corner radius, in pixels. */
    radius: {
      type:    Number,
      default: 6,
    },
  },

  data() {
    ids += 1;

    return { maskId: `ui-spotlight-mask-${ ids }` };
  },
};
</script>

<template>
  <svg
    class="ui-spotlight"
    aria-hidden="true"
    focusable="false"
    data-testid="ui-spotlight"
  >
    <defs>
      <mask :id="maskId">
        <rect
          class="ui-spotlight__open"
          x="0"
          y="0"
          width="100%"
          height="100%"
        />
        <rect
          v-for="(b, i) in boxes"
          :key="`hole-${ i }`"
          class="ui-spotlight__hole"
          :x="b.x"
          :y="b.y"
          :width="b.width"
          :height="b.height"
          :rx="radius"
        />
      </mask>
    </defs>
    <rect
      class="ui-spotlight__veil"
      x="0"
      y="0"
      width="100%"
      height="100%"
      :mask="`url(#${ maskId })`"
    />
    <rect
      v-for="(b, i) in boxes"
      :key="`outline-${ i }`"
      class="ui-spotlight__outline"
      :x="b.x"
      :y="b.y"
      :width="b.width"
      :height="b.height"
      :rx="radius"
      data-testid="ui-spotlight-hole"
    />
  </svg>
</template>

<style lang="scss" scoped>
.ui-spotlight {
  position:       fixed;
  inset:          0;
  width:          100vw;
  height:         100vh;
  z-index:        var(--dev-z-tour);
  pointer-events: auto;
}

// The mask's two values: what it keeps (the veil) and what it cuts (a hole). Luminance, not a color anyone sees.
.ui-spotlight__open { fill: white; }
.ui-spotlight__hole { fill: black; }

.ui-spotlight__veil { fill: var(--dev-veil); }

.ui-spotlight__outline {
  fill:         none;
  stroke:       var(--dev-accent);
  stroke-width: 2;
}
</style>
