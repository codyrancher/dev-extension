<script>
// A list of UiListRows: a `ul` with the browser's bullets and indent taken off, so assistive
// technology still hears "list, 5 items" while the rows draw their own dividers.
export default {
  name: 'UiList',

  props: {
    /** What the list is, for a screen reader, when the heading above it does not already say. */
    label: {
      type:    String,
      default: '',
    },
    /**
     * A wrapping grid of cards (UiItemCard) rather than a column of rows: as many columns as fit at
     * `minCard` each, one on a phone, every card in a row the same height (the person, 2026-11-27:
     * "display multiple cards in rows and wrap depending on window size"). Still a list to a screen reader.
     */
    grid: {
      type:    Boolean,
      default: false,
    },
    /**
     * At most this many columns, however wide (the person, 2026-11-27: "no more than 3 per row"): the cards
     * grow instead. 0 is no cap.
     */
    maxCols: {
      type:    Number,
      default: 0,
    },
    /** The narrowest a card in the grid may be before the grid drops a column. */
    minCard: {
      type:    String,
      default: '280px',
    },
    /** A bordered group box with horizontal padding around its divided rows (Settings → Connections). */
    boxed: {
      type:    Boolean,
      default: false,
    },
    /** A vertical stack of bordered card rows (`UiListRow card`) on a narrow screen: no outer border, 8px gap. */
    cards: {
      type:    Boolean,
      default: false,
    },
    /**
     * A plain bulleted list of short lines (`UiText as="li"`, a release's planning notes): the browser's bullets and
     * indent kept, the lines close together.
     */
    bullets: {
      type:    Boolean,
      default: false,
    },
    /** Enable reorderable list mode with an aria-live announcement region for keyboard/button moves. */
    reorderable: {
      type:    Boolean,
      default: false,
    },
    /** Live-region text announcing the most recent reorder step to assistive technology. */
    announcement: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <ul
    class="ui-list"
    :class="{ 'ui-list--grid': grid, 'ui-list--capped': grid && maxCols > 0, 'ui-list--boxed': boxed && !grid, 'ui-list--cards': cards && !grid, 'ui-list--bullets': bullets && !grid, 'ui-list--reorderable': reorderable && !grid }"
    :style="grid ? { '--ui-list-min-card': minCard, '--ui-list-max-cols': maxCols || 1 } : undefined"
    role="list"
    :aria-label="label || undefined"
  >
    <slot />
    <li
      v-if="reorderable"
      class="ui-list__live"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {{ announcement }}
    </li>
  </ul>
</template>

<style lang="scss" scoped>
.ui-list {
  display:        flex;
  flex-direction: column;
  min-width:      0;
  margin:         0;
  padding:        0;
  list-style:     none;
}

.ui-list--boxed {
  padding:       0 var(--dev-space-5);
  border:        1px solid var(--dev-card-border, var(--border));
  border-radius: var(--dev-r-md);
}

.ui-list--cards {
  padding: 0;
  border:  0;
}

.ui-list--bullets {
  gap:          var(--dev-space-1);
  padding-left: var(--dev-space-5);
  list-style:   disc outside;

  :deep(li) { display: list-item; }
}

@media (max-width: 760px) {
  .ui-list--boxed {
    padding: 0 var(--dev-space-4);
  }
}

.ui-list--grid {
  display:               grid;
  grid-template-columns: repeat(auto-fill, minmax(min(var(--ui-list-min-card, 320px), 100%), 1fr));
  gap:                   var(--dev-space-4);
  align-items:           stretch;
}

/* Capped: a column is at least a 1/maxCols share of the row (less the gaps), so no more than maxCols fit. */
.ui-list--capped {
  grid-template-columns: repeat(auto-fill, minmax(max(min(var(--ui-list-min-card, 280px), 100%), calc((100% - (var(--ui-list-max-cols) - 1) * var(--dev-space-4)) / var(--ui-list-max-cols))), 1fr));
}

.ui-list__live {
  position:    absolute;
  width:       1px;
  height:      1px;
  padding:     0;
  margin:      -1px;
  overflow:    hidden;
  clip:        rect(0, 0, 0, 0);
  white-space: nowrap;
  border:      0;
}
</style>
