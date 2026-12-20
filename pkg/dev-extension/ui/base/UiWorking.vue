<script>
// Something at work right now: three bars that rise and fall in turn and, given words, the words with a band of a deeper
// shade sweeping through them (reviews/working-motion-design.md). Not a spinner (UiSpinner is loading) and not a dot
// (a pulsing dot is something unseen), so it reads as neither.

/** Long enough after the region is drawn that a screen reader has seen it empty, and so reads what fills it. */
const ANNOUNCE_DELAY = 100;

export default {
  name: 'UiWorking',

  inheritAttrs: false,

  props: {
    /** The words beside the mark, "Working for 22s". None draws the mark alone. */
    label: {
      type:    String,
      default: '',
    },

    /** `md` in a status row, `sm` on a running item in a transcript. */
    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['md', 'sm'].includes(v),
    },

    /** The words are a link button that emits `press`; the `aria-*` given to this component name and describe it. */
    pressable: {
      type:    Boolean,
      default: false,
    },

    /**
     * Said once by a screen reader, shortly after the mark is drawn: "Claude is working.". The words themselves are a
     * timer, read on demand, because a live region whose text ticks every second is read out over and over.
     */
    announce: {
      type:    String,
      default: '',
    },
  },

  emits: ['press'],

  data() {
    return { said: '' };
  },

  computed: {
    /** What the press is called and what it opens: only the press carries them, so without one they go nowhere. */
    pressAttrs() {
      return Object.fromEntries(Object.entries(this.$attrs).filter(([key]) => key.startsWith('aria-')));
    },

    rootAttrs() {
      return Object.fromEntries(Object.entries(this.$attrs).filter(([key]) => !key.startsWith('aria-')));
    },
  },

  watch: {
    announce(now) {
      if (this.said) {
        this.said = now;
      }
    },
  },

  mounted() {
    this.timer = setTimeout(() => {
      this.said = this.announce;
    }, ANNOUNCE_DELAY);
  },

  beforeUnmount() {
    clearTimeout(this.timer);
  },

  methods: {
    /** Puts the focus on the press, for a host that closes what it opened and hands the focus back. */
    focus(options) {
      this.$refs.press?.focus(options);
    },
  },
};
</script>

<template>
  <span
    class="ui-working"
    :class="`ui-working--${ size }`"
    v-bind="rootAttrs"
  >
    <span
      class="ui-working__mark"
      aria-hidden="true"
    >
      <span
        v-for="n in 3"
        :key="n"
        class="ui-working__bar"
      />
    </span>
    <template v-if="label">
      <button
        v-if="pressable"
        ref="press"
        type="button"
        class="ui-working__press"
        data-ui-working-press
        v-bind="pressAttrs"
        @click="$emit('press', $event)"
      >
        <span class="ui-working__words">{{ label }}</span>
      </button>
      <span
        v-else
        class="ui-working__words"
        role="timer"
      >{{ label }}</span>
    </template>
    <span
      v-if="announce"
      class="ui-working__say"
      role="status"
    >{{ said }}</span>
  </span>
</template>

<style lang="scss" scoped>
.ui-working {
  // The deeper shade is always toward the body's text: darker on the light theme, lighter on the dark one, so no point
  // of the sweep is less readable than the words' own color.
  --ui-working-band: color-mix(in srgb, var(--status-working), var(--body-text) 50%);

  display:     inline-flex;
  align-items: center;
  gap:         var(--dev-space-2);
  min-width:   0;
  max-width:   100%;
  color:       var(--status-working);

  &__mark {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    gap:             2px;
    flex:            0 0 auto;
    width:           12px;
    height:          12px;
  }

  &--sm &__mark {
    gap:    1px;
    width:  10px;
    height: 10px;
  }

  // Each bar is the box's height, scaled from its center: only `transform` moves, so nothing is laid out again.
  &__bar {
    width:            2px;
    height:           100%;
    border-radius:    1px;
    background:       currentColor;
    transform:        scaleY(0.33);
    transform-origin: center;
    animation:        ui-working-bar 840ms ease-in-out infinite;

    // Below zero, so each bar starts part of the way through its cycle: the first frame is already the wave, where
    // delays above zero held every bar at its lowest until its turn and the mark came up as three dots.
    &:nth-child(1) { animation-delay: -420ms; }
    &:nth-child(2) { animation-delay: -280ms; }
    &:nth-child(3) { animation-delay: -140ms; }
  }

  &__press {
    display:       inline-flex;
    align-items:   center;
    min-width:     0;
    max-width:     100%;
    min-height:    24px;
    margin:        0;
    padding:       0;
    border:        0;
    border-radius: var(--dev-r-xs);
    background:    transparent;
    color:         inherit;
    font:          inherit;
    line-height:   inherit;
    cursor:        pointer;

    &:hover { color: inherit; }

    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: var(--dev-focus-offset);
    }
  }

  &__press:hover &__words,
  &__press:focus-visible &__words {
    text-decoration:       underline;
    text-decoration-color: currentColor;
    text-underline-offset: 2px;
  }

  &__words {
    overflow:      hidden;
    min-width:     0;
    font-size:     var(--dev-font-sm);
    line-height:   var(--dev-font-sm-lh);
    white-space:   nowrap;
    text-overflow: ellipsis;
  }

  &__say {
    position:    absolute;
    width:       1px;
    height:      1px;
    margin:      -1px;
    padding:     0;
    overflow:    hidden;
    clip:        rect(0 0 0 0);
    white-space: nowrap;
    border:      0;
  }
}

// The shimmer is the text's own fill, so it is only drawn where the text can be the gradient's clip.
@supports (background-clip: text) or (-webkit-background-clip: text) {
  .ui-working__words {
    background-image:        linear-gradient(90deg, var(--status-working) 46.67%, var(--ui-working-band) 50%, var(--status-working) 53.33%);
    background-size:         300% 100%;
    background-repeat:       no-repeat;
    -webkit-background-clip: text;
    background-clip:         text;
    -webkit-text-fill-color: transparent;
    animation:               ui-working-shimmer 2400ms linear infinite;
  }
}

@keyframes ui-working-bar {
  0%,
  100% { transform: scaleY(0.33); }
  50%  { transform: scaleY(1); }
}

// From 100% to 0% the band crosses from beyond the words' left edge to beyond their right one.
@keyframes ui-working-shimmer {
  from { background-position: 100% 0; }
  to   { background-position: 0% 0; }
}

// Still, the bars keep the mark's shape (6, 12 and 8 of 12) and the words are their plain color; the seconds counting
// in the words are text, not motion, and say on their own that the turn is alive.
@media (prefers-reduced-motion: reduce) {
  .ui-working__bar {
    animation: none;

    &:nth-child(1) { transform: scaleY(0.5); }
    &:nth-child(2) { transform: scaleY(1); }
    &:nth-child(3) { transform: scaleY(0.67); }
  }

  .ui-working__words {
    background-image:        none;
    -webkit-text-fill-color: currentColor;
    animation:               none;
  }
}

// High contrast: the system's text color, and no gradient text, which would be drawn as nothing.
@media (forced-colors: active) {
  .ui-working {
    color: CanvasText;
  }

  .ui-working__bar {
    background: CanvasText;
  }

  .ui-working__words {
    background-image:        none;
    -webkit-text-fill-color: CanvasText;
    animation:               none;
  }
}
</style>
