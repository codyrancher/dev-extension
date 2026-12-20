<script>
// Borderless navigation/list row primitive with glyph, name, optional detail line, and trailing slot.
export default {
  name: 'UiNavItem',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    as: {
      type:      String,
      default:   'div',
      validator: (v) => ['div', 'button', 'router-link'].includes(v),
    },

    to: {
      type:    [String, Object],
      default: null,
    },

    tall: {
      type:    Boolean,
      default: false,
    },

    current: {
      type:    Boolean,
      default: false,
    },

    /** Shows something on hover or focus (a hover card): lit under the pointer, with a focus ring. */
    hint: {
      type:    Boolean,
      default: false,
    },

    /** A heading's height rather than a row's, so a section's name sits close to what is under it. */
    /** A word in a header's row of destinations: inline, as wide as its name, the current one underlined. */
    bar: {
      type:    Boolean,
      default: false,
    },
    compact: {
      type:    Boolean,
      default: false,
    },

    /**
     * Something here the person has not seen: the name in the accent at weight 600, an accent dot at the
     * row's end, and a tint and halo that breathe behind both (`--dev-unseen-cycles` times, design/tokens.css).
     * Never the name's opacity, so it keeps its full contrast. A steady tint and the dot under reduced
     * motion. The caller says why in words too (a title or screen-reader text): a pulse alone says nothing
     * to a screen reader.
     */
    pulse: {
      type:    Boolean,
      default: false,
    },
    /** ── workspace design ── A list's row on the control scale: 44 tall (a name over its detail, or one line with room), the height a phone's row has too. */
    listRow: {
      type:    Boolean,
      default: false,
    },

    /** Changes when something new is unseen here: the pulse starts over, so it is caught again. */
    pulseKey: {
      type:    [String, Number],
      default: '',
    },

    /** The name's widest (e.g. '240px'), past which it is cut short with an ellipsis: a bar item whose words vary. */
    nameMax: {
      type:    String,
      default: '',
    },
  },

  computed: {
    tag() {
      return this.to ? 'router-link' : this.as;
    },
  },

  watch: {
    pulseKey() {
      this.rearm();
    },
  },

  mounted() {
    document.addEventListener('visibilitychange', this.onVisible);
  },

  beforeUnmount() {
    document.removeEventListener('visibilitychange', this.onVisible);
  },

  methods: {
    /** Coming back to the tab is another chance to notice it. */
    onVisible() {
      if (document.visibilityState === 'visible') {
        this.rearm();
      }
    },

    /** The pulse from its first cycle: what rested after its cycles breathes again. */
    rearm() {
      const el = this.$el;

      if (!this.pulse || !el?.getAnimations) {
        return;
      }
      for (const anim of el.getAnimations({ subtree: true })) {
        anim.cancel();
        anim.play();
      }
    },
  },
};
</script>

<template>
  <component
    v-clean-tooltip="title || undefined"
    :is="tag"
    :to="to || undefined"
    :type="tag === 'button' ? 'button' : undefined"
    class="ui-nav-item"
    :class="{
      'ui-nav-item--tall': tall,
      'ui-nav-item--compact': compact,
      'ui-nav-item--bar': bar,
      'ui-nav-item--current': current,
      'ui-nav-item--hint': hint,
      'ui-nav-item--pulse': pulse,
      'ui-nav-item--list-row': listRow,
      'ui-nav-item--interactive': tag === 'button' || tag === 'router-link',
    }"
  >
    <span
      v-if="$slots.glyph"
      class="ui-nav-item__glyph"
    >
      <slot name="glyph" />
    </span>
    <span class="ui-nav-item__body">
      <span
        class="ui-nav-item__name"
        :style="nameMax ? { maxWidth: nameMax } : undefined"
      >
        <slot name="name" />
      </span>
      <span
        v-if="$slots.detail"
        class="ui-nav-item__detail"
      >
        <slot name="detail" />
      </span>
    </span>
    <span
      v-if="$slots.trail"
      class="ui-nav-item__trail"
    >
      <slot name="trail" />
    </span>
  </component>
</template>

<style lang="scss" scoped>
.ui-nav-item {
  display:         flex;
  align-items:     center;
  gap:             var(--dev-nav-gap, var(--dev-space-2));
  flex:            0 0 auto;
  width:           100%;
  min-width:       0;
  min-height:      var(--dev-row, 32px);
  padding:         4px var(--dev-nav-pad-r, 12px) 4px var(--dev-nav-pad-l, 16px);
  border:          none;
  border-radius:   0;
  background:      transparent;
  color:           var(--body-text);
  font-family:     inherit;
  font-size:       14px;
  line-height:     1.25;
  text-align:      left;
  text-decoration: none;
  box-sizing:      border-box;

  // Two lines, close together: the name and its status line are one thing, and the rows of a
  // long list read as a list rather than as a column of separate blocks.
  &--tall {
    min-height:     var(--dev-row-tall, 36px);
    padding-top:    2px;
    padding-bottom: 2px;
  }

  // ── workspace design ── one of the token heights (44), not the 33 or 40 a row's content happened to make.
  &--list-row {
    min-height:     44px;
    padding-top:    var(--dev-space-2);
    padding-bottom: var(--dev-space-2);
  }

  &--compact {
    min-height:     var(--dev-row-compact, 24px);
    padding-top:    2px;
    padding-bottom: 2px;
  }

  // The ring inside the row: a row runs the width of a list that clips what crosses its edge, and the page's ring,
  // outside the row, lost its sides there (2026-11-27). Beside the current row's 3px bar, not over it.
  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: -2px;
  }

  &--interactive {
    cursor: pointer;

    &:hover {
      background: var(--nav-hover, var(--accent-btn));
    }
  }

  &--hint {
    &:hover {
      background: var(--nav-hover, var(--accent-btn));
    }

    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: -2px;
    }
  }

  // The current row: its own ground, a 3px accent bar and a weight-600 name, so "current" is told by more
  // than a color one step off the hovered row's (design/tokens.css).
  &--current {
    background: var(--dev-row-current, var(--nav-hover));
    box-shadow: inset 3px 0 0 var(--dev-accent);
    color:      var(--body-text);

    .ui-nav-item__name {
      font-weight: 600;
    }
  }

  // A header's destinations: words on the bar, a rounded ground on hover, and the current one in the accent with a
  // 2px underline at the bar's foot rather than the list's side bar.
  &--bar {
    width:         auto;
    min-height:    32px;
    padding:       0 var(--dev-space-3);
    border-radius: var(--border-radius, 4px);
    white-space:   nowrap;

    .ui-nav-item__name {
      color: var(--muted);
    }

    &:hover .ui-nav-item__name {
      color: var(--body-text);
    }

    &.ui-nav-item--current {
      background: transparent;
      box-shadow: inset 0 -2px 0 var(--dev-accent);
      border-radius: 0;

      .ui-nav-item__name {
        color: var(--body-text);
      }
    }
  }

  &__glyph {
    flex:            0 0 auto;
    width:           var(--dev-row-glyph, 16px);
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
  }

  &__body {
    flex:           1 1 auto;
    min-width:      0;
    display:        flex;
    flex-direction: column;
    gap:            1px;
  }

  &__name {
    display:       block;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
    color:         var(--body-text);
  }

  &__detail {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-2);
    min-width:   0;
    min-height:  15px;
    font-size:   11px;
    line-height: 1.3;
    color:       var(--muted);
    overflow:    hidden;
  }

  // Not yet seen: a resting tint with the tint and halo breathing over it (`dev-unseen`, design/tokens.css),
  // the name in the accent at full opacity, and a 6px accent dot at the end of the row.
  &--pulse {
    background-color: color-mix(in srgb, var(--dev-accent) 8%, transparent);
    animation:        dev-unseen 2.4s ease-in-out var(--dev-unseen-cycles);

    &::after {
      content:       '';
      flex:          0 0 6px;
      width:         6px;
      height:        6px;
      border-radius: 50%;
      background:    var(--dev-accent);
      color:         var(--dev-accent);
      animation:     dev-halo 2.4s ease-in-out var(--dev-unseen-cycles);
    }
  }

  &--pulse &__name {
    color:       var(--dev-accent);
    font-weight: 600;
  }

  &__trail {
    flex:        0 0 auto;
    display:     inline-flex;
    align-items: center;
    gap:         var(--dev-space-1);
  }
}

// Under reduced motion: the resting tint and the dot, still.
@media (prefers-reduced-motion: reduce) {
  .ui-nav-item--pulse,
  .ui-nav-item--pulse::after {
    animation: none;
  }
}

@media (max-width: 760px) {
  .ui-nav-item {
    min-height: 44px;

    &__glyph {
      font-size: 16px;

      :deep(.ui-icon) { font-size: 16px; }
    }

    &__name {
      white-space: normal;
      max-height:  2.7em;
      line-height: 1.3;
    }
  }
}
</style>
