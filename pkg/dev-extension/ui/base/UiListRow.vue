<script>
// One row of a list of things to act on: a title, a line of small facts under it, and the row's
// actions at the end, which never leave the row. Laid out as a grid with the text column flexible
// and the actions column sized to its content, so a long title wraps instead of pushing the button
// out of view at any width, and a phone gets the same row rather than a card of labeled lines.
export default {
  name: 'UiListRow',

  props: {
    /** `li` inside a UiList, `div` anywhere else. */
    as: {
      type:      String,
      default:   'li',
      validator: (v) => ['li', 'div'].includes(v),
    },

    /** Muted: a row that is there for reference rather than to act on. */
    muted: {
      type:    Boolean,
      default: false,
    },

    /**
     * A card: bordered and padded, its title clamped at word boundaries, and its detail (where the host
     * puts a full-width action) below everything. Next up's rows on a phone (2026-11-27).
     */
    card: {
      type:    Boolean,
      default: false,
    },
    /** The row's top and bottom padding, a step on the space scale: '2' (default) or '4' for a roomier list. */
    pad: {
      type:      String,
      default:   '2',
      validator: (v) => ['2', '4'].includes(v),
    },
    /**
     * Unseen: a 6px accent dot in the gutter left of the title, outside the text column so nothing moves. It is
     * the cue that is not only color; say it in words too (`<UiText srOnly>New</UiText>`).
     */
    marker: {
      type:    Boolean,
      default: false,
    },
    /**
     * A state glyph in a 16px column before the title, as UiStatusLine draws it: `ok`, `warn`, `error`, `running`,
     * `idle` (a hollow ring) or `info`. Setup's and removal's rows (P2). Below 760px the actions drop under the title
     * so a long object name keeps the row's width.
     */
    state: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'ok', 'warn', 'error', 'running', 'idle', 'info'].includes(v),
    },
    /** Show keyboard-accessible move-up / move-down controls for reorderable lists (nav List editor). */
    reorderable: {
      type:    Boolean,
      default: false,
    },
    canMoveUp: {
      type:    Boolean,
      default: true,
    },
    canMoveDown: {
      type:    Boolean,
      default: true,
    },
    moveUpLabel: {
      type:    String,
      default: 'Move up',
    },
    moveDownLabel: {
      type:    String,
      default: 'Move down',
    },
  },

  emits: ['move-up', 'move-down'],

  computed: {
    stateGlyph() {
      return {
        ok: 'icon-checkmark', warn: 'icon-warning', error: 'icon-error', info: 'icon-info-circle', running: 'icon-spinner icon-spin',
      }[this.$props.state] || '';
    },
  },

  methods: {
    onRowKeydown(event) {
      if (!this.reorderable || !event.altKey) {
        return;
      }
      if (event.key === 'ArrowUp' && this.canMoveUp) {
        event.preventDefault();
        this.$emit('move-up');
      } else if (event.key === 'ArrowDown' && this.canMoveDown) {
        event.preventDefault();
        this.$emit('move-down');
      }
    },
  },
};
</script>

<template>
  <component
    :is="as"
    class="ui-list-row"
    :class="{ 'ui-list-row--muted': muted, 'ui-list-row--lead': !!$slots.lead || !!state || reorderable, 'ui-list-row--card': card, 'ui-list-row--pad-4': pad === '4', 'ui-list-row--marker': marker, 'ui-list-row--state': !!state, 'ui-list-row--reorderable': reorderable, [`ui-list-row--state-${ state }`]: !!state }"
    :data-state="state || undefined"
    @keydown="onRowKeydown"
  >
    <span
      v-if="reorderable"
      class="ui-list-row__reorder"
    >
      <button
        type="button"
        class="ui-list-row__move"
        :disabled="!canMoveUp"
        :aria-label="moveUpLabel"
        @click="$emit('move-up')"
      >
        <i
          class="icon icon-chevron-up"
          aria-hidden="true"
        />
      </button>
      <button
        type="button"
        class="ui-list-row__move"
        :disabled="!canMoveDown"
        :aria-label="moveDownLabel"
        @click="$emit('move-down')"
      >
        <i
          class="icon icon-chevron-down"
          aria-hidden="true"
        />
      </button>
    </span>
    <span
      v-if="state"
      class="ui-list-row__state"
      aria-hidden="true"
    >
      <i
        v-if="stateGlyph"
        :class="`icon ${ stateGlyph }`"
      />
      <span
        v-else
        class="ui-list-row__ring"
      />
    </span>
    <span
      v-if="$slots.lead"
      class="ui-list-row__lead"
    >
      <slot name="lead" />
    </span>
    <span class="ui-list-row__body">
      <span class="ui-list-row__title">
        <slot name="title" />
      </span>
      <span
        v-if="$slots.meta"
        class="ui-list-row__meta"
      >
        <slot name="meta" />
      </span>
    </span>
    <span
      v-if="$slots.actions"
      class="ui-list-row__actions"
    >
      <slot name="actions" />
    </span>
    <span
      v-if="$slots.detail"
      class="ui-list-row__detail"
    >
      <slot name="detail" />
    </span>
  </component>
</template>

<style lang="scss" scoped>
.ui-list-row {
  display:               grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items:           center;
  column-gap:            var(--dev-space-3);
  row-gap:               var(--dev-space-2);
  min-width:             0;
  padding:               var(--ui-list-row-pad, var(--dev-space-2)) 0;
  list-style:            none;

  & + & {
    border-top: 1px solid var(--dev-card-border, var(--border));
  }

  &--lead {
    grid-template-columns: auto minmax(0, 1fr) auto;
  }

  &--muted .ui-list-row__title {
    color: var(--muted);
  }

  &--pad-4 { --ui-list-row-pad: var(--dev-space-4); }

  // Level with the middle of the title's first line, 6px left of the gutter's edge plus the dot.
  &--marker { position: relative; }

  &--marker::before {
    content:       '';
    position:      absolute;
    top:           calc(var(--ui-list-row-pad, var(--dev-space-2)) + 7px);
    left:          -12px;
    width:         6px;
    height:        6px;
    border-radius: 50%;
    background:    var(--dev-accent);
  }
}

// A phone's boxed list keeps 10px either side (UiList): the dot inside it, not on its border.
@media (max-width: 760px) {
  .ui-list-row--marker::before { left: -9px; }
}

.ui-list-row__lead {
  align-self:  start;
  min-width:   1.5em;
  color:       var(--muted);
  font-size:   13px;
  line-height: 22px;
  text-align:  right;
}

.ui-list-row__body {
  display:        flex;
  flex-direction: column;
  gap:            2px;
  min-width:      0;
}

.ui-list-row__title {
  min-width:     0;
  font-size:     14px;
  line-height:   1.4;
  overflow-wrap: anywhere;
}

.ui-list-row__meta {
  display:     flex;
  flex-wrap:   wrap;
  align-items: center;
  gap:         var(--dev-space-1) var(--dev-space-2);
  min-width:   0;
  color:       var(--muted);
  font-size:   12px;
  line-height: 1.5;

  > :deep(.stack),
  > :deep(.ui-grid) {
    width: 100%;
    flex:  1 1 100%;
  }
}

.ui-list-row__actions {
  display:         flex;
  align-items:     center;
  justify-content: flex-end;
  gap:             var(--dev-space-2);
  flex-wrap:       nowrap;
}

// A state row (P2's setup and removal rows): the glyph level with the title's first line, in the soft status palette.
.ui-list-row__state {
  display:         inline-flex;
  align-self:      start;
  align-items:     center;
  justify-content: center;
  width:           16px;
  height:          20px;
  font-size:       14px;
  color:           var(--muted);

  .ui-list-row--state-ok &      { color: var(--status-done); }
  .ui-list-row--state-warn &    { color: var(--status-attention); }
  .ui-list-row--state-error &   { color: var(--status-error); }
  .ui-list-row--state-running & { color: var(--status-working); }
  .ui-list-row--state-idle &    { color: var(--status-idle, var(--muted)); }
}

.ui-list-row__ring {
  width:         12px;
  height:        12px;
  border:        1.5px solid var(--status-idle, var(--muted));
  border-radius: 50%;
}

.ui-list-row__reorder {
  display:        inline-flex;
  flex-direction: column;
  align-items:    center;
  justify-content: center;
  gap:            2px;
  touch-action:   none;
}

.ui-list-row__move {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  width:           24px;
  height:          20px;
  padding:         0;
  border:          1px solid var(--dev-control-border);
  border-radius:   var(--dev-r-xs);
  background:      transparent;
  color:           var(--muted);
  font-size:       11px;
  line-height:     1;
  cursor:          pointer;

  &:hover:not(:disabled) {
    background: var(--nav-hover, var(--accent-btn));
    color:      var(--body-text);
  }

  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: var(--dev-focus-offset);
  }

  &:disabled {
    opacity: 0.35;
    cursor:  default;
  }
}

.ui-list-row--state {
  grid-template-columns: 16px minmax(0, 1fr) auto;
  align-items:           start;
}

.ui-list-row--state .ui-list-row__detail { grid-column: 2 / -1; }

@media (max-width: 760px) {
  .ui-list-row--state { grid-template-columns: 16px minmax(0, 1fr); }

  .ui-list-row--state .ui-list-row__actions {
    grid-column:     2;
    justify-content: flex-start;
    flex-wrap:       wrap;
  }
}

// Opened under the row: it spans every column so what it shows has the row's whole width.
.ui-list-row__detail {
  grid-column: 1 / -1;
  min-width:   0;
}

/* A title that is a button (it opens something over the page) reads as a title: left, and wrapping. */
.ui-list-row__title :deep(.ui-button) {
  justify-content: flex-start;
  max-width:       100%;
  height:          auto;
  min-height:      0;
  padding-left:    0;
  padding-right:   0;
  text-align:      left;
  white-space:     normal;
  overflow-wrap:   anywhere;
  line-height:     1.4;
}

.ui-list-row--card {
  grid-template-columns: minmax(0, 1fr);
  padding:               var(--dev-space-3);
  border:                1px solid var(--dev-card-border, var(--border));
  border-radius:         var(--dev-radius-card, 8px);

  & + & {
    margin-top: var(--dev-space-2);
    border-top: 1px solid var(--dev-card-border, var(--border));
  }

  .ui-list-row__title :deep(.ui-button) {
    display:            -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    overflow:           hidden;
    min-height:         44px;
  }

  .ui-list-row__meta {
    min-width: 0;
  }

  .ui-list-row__meta > :deep(*) {
    min-width:     0;
    max-width:     100%;
    overflow-wrap: anywhere;
  }

  .ui-list-row__detail :deep(.split-btn--block) {
    margin-top: var(--dev-space-1);
  }

  .ui-list-row__detail :deep(.split-btn--block button) {
    min-height: 44px;
  }
}

@media (max-width: 760px) {
  .ui-list-row {
    padding: var(--dev-space-3) 0;
  }

  // Touch: the row's controls are at least 40px tall, which is what the page's touch backstop asks.
  .ui-list-row__actions :deep(button) {
    min-height: 40px;
  }

  // The title's link gets a finger-sized target by padding that the negative margin gives back, so
  // the row is no taller than its text; and two lines at most, so a phone shows several rows, not one
  // title wrapped down the screen (the whole of it is on the page it links to).
  .ui-list-row__title :deep(a) {
    display:            -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow:           hidden;
    min-height:         40px;
    margin:             -10px 0;
    padding:            10px 0;
    box-sizing:         border-box;
  }
}
</style>
