<script>
/**
 * A quoted passage in a quiet box (resolve-in-card.md §1): `--box-bg`, radius 4, padding 6px 12px (the spec's
 * 8 less 2, which keeps two drafted replies inside a card's 240 at rest), 13/18.
 * `cite` is one muted line above the passage (who said what it answers, or a check's name and verdict),
 * `lines` clamps the passage with an ellipsis while the whole text stays in the DOM (a screen reader hears
 * all of it), `mono` sets it as code at 12/18, and `trail` holds one small control at its right edge (a
 * toggle), top-aligned so it stays put whatever the passage's length.
 */
export default {
  name: 'UiQuote',

  props: {
    /** One line above the passage; the `cite` slot takes markup instead. */
    cite: {
      type:    String,
      default: '',
    },
    /** How many lines of the passage show (0: all of it). */
    lines: {
      type:    Number,
      default: 2,
    },
    /** The passage is code or a log line: monospace 12/18. */
    mono: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <span
    class="ui-quote"
    :class="{ 'ui-quote--mono': mono, 'ui-quote--trailed': !!$slots.trail }"
  >
    <span class="ui-quote__text">
      <span
        v-if="cite || $slots.cite"
        class="ui-quote__cite"
      >
        <slot name="cite">{{ cite }}</slot>
      </span>
      <span
        class="ui-quote__body"
        :class="{ 'ui-quote__body--clamped': lines > 0 }"
        :style="lines > 0 ? { '-webkit-line-clamp': lines } : undefined"
      >
        <slot />
      </span>
    </span>
    <span
      v-if="$slots.trail"
      class="ui-quote__trail"
    >
      <slot name="trail" />
    </span>
  </span>
</template>

<style lang="scss" scoped>
.ui-quote {
  display:               grid;
  grid-template-columns: minmax(0, 1fr);
  column-gap:            var(--dev-space-3);
  align-items:           start;
  min-width:             0;
  box-sizing:            border-box;
  padding:               6px 12px;
  border-radius:         var(--dev-r-xs, 4px);
  background:            var(--box-bg);
  color:                 var(--body-text);
  font-size:             var(--dev-font-md, 13px);
  line-height:           var(--dev-font-md-lh, 18px);

  &--trailed { grid-template-columns: minmax(0, 1fr) auto; }
}

.ui-quote__text {
  display:        flex;
  flex-direction: column;
  min-width:      0;
}

.ui-quote__cite {
  display:       flex;
  align-items:   center;
  gap:           var(--dev-space-3);
  min-width:     0;
  overflow:      hidden;
  color:         var(--dev-text-secondary, var(--muted));
  white-space:   nowrap;
  text-overflow: ellipsis;

  > :deep(*) { min-width: 0; }
}

.ui-quote__body {
  min-width:     0;
  overflow-wrap: anywhere;

  &--clamped {
    display:            -webkit-box;
    -webkit-box-orient: vertical;
    overflow:           hidden;
  }
}

.ui-quote--mono .ui-quote__body {
  font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size:   var(--dev-font-sm, 12px);
  line-height: var(--dev-font-md-lh, 18px);
}

.ui-quote__trail {
  display:     flex;
  align-items: flex-start;
  margin:      -3px -6px 0 0;
}

@media (max-width: 760px) {
  .ui-quote { padding: 6px 10px; }
  .ui-quote__trail { margin: -6px -8px -6px 0; }
}
</style>
