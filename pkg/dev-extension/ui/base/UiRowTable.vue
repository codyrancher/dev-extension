<script>
/**
 * A quiet table of aligned rows with a hairline between them, as a panel lists its milestones or steps: `columns` is
 * one CSS track size per column (`['minmax(140px, 1fr)', '1fr', 'auto']`), `rows` the rows (each with a `key`), and
 * the `cell` slot draws one cell (`{ row, col, index }`). `head` labels the columns (drawn when given) and `label`
 * names the table for a screen reader. `selected`, when given (even empty), is the key of the row drawn as chosen: a
 * tint and an accent edge, the rows inset to leave room for it.
 *
 * `press` makes it a list of places (the Workspaces page): a row tints under a pointer and a press anywhere on it but on
 * a control of its own emits `press` with the row. The row's own link stays the way in for a keyboard and a screen
 * reader, so this adds a larger target for a pointer and nothing a keyboard has to learn. A row with `still` leads
 * nowhere: no tint, no hand, no press.
 *
 * Below 760px a row wraps instead: its first cell on a line of its own, the rest after it.
 */
export default {
  name: 'UiRowTable',

  props: {
    columns: {
      type:    Array,
      default: () => [],
    },
    rows: {
      type:    Array,
      default: () => [],
    },
    head: {
      type:    Array,
      default: () => [],
    },
    label: {
      type:    String,
      default: '',
    },
    selected: {
      type:    String,
      default: null,
    },
    press: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['press'],

  computed: {
    template() {
      return { gridTemplateColumns: this.columns.join(' ') };
    },
  },

  methods: {
    /** A press on the row itself, not on a link, a button or a field inside it, which do their own thing. */
    pressed(row, event) {
      if (!this.press || row.still || event.target?.closest?.('a, button, input, select, textarea, [role="button"], [role="menu"], [role="menuitem"], [role="dialog"]')) {
        return;
      }
      this.$emit('press', row);
    },
  },
};
</script>

<template>
  <div
    class="ui-row-table"
    :class="{ 'ui-row-table--selectable': selected !== null, 'ui-row-table--press': press }"
    role="table"
    :aria-label="label || undefined"
    :style="template"
  >
    <div
      v-if="head.length"
      class="ui-row-table__row ui-row-table__row--head"
      role="row"
    >
      <div
        v-for="(name, col) in head"
        :key="col"
        class="ui-row-table__cell"
        role="columnheader"
      >
        {{ name }}
      </div>
    </div>
    <div
      v-for="(row, index) in rows"
      :key="row.key"
      class="ui-row-table__row"
      :class="{ 'ui-row-table__row--selected': selected !== null && row.key === selected, 'ui-row-table__row--press': press && !row.still }"
      role="row"
      @click="pressed(row, $event)"
    >
      <div
        v-for="(_, col) in columns"
        :key="col"
        class="ui-row-table__cell"
        :class="{ 'ui-row-table__cell--first': col === 0, 'ui-row-table__cell--last': col === columns.length - 1 }"
        role="cell"
      >
        <slot
          name="cell"
          :row="row"
          :col="col"
          :index="index"
        />
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.ui-row-table {
  display:   grid;
  min-width: 0;
}

.ui-row-table__row {
  display: contents;
}

.ui-row-table__cell {
  display:     flex;
  align-items: center;
  gap:         var(--dev-space-3);
  min-width:   0;
  padding:     var(--dev-space-4) var(--dev-space-4) var(--dev-space-4) 0;
  border-top:  1px solid var(--border);
  font-size:   13px;
  line-height: 18px;

  &--last {
    justify-content: flex-end;
    padding-right:   0;
  }

  // What a row is starts at the table's edge. A one-column table's one cell is its last too, and the end-alignment
  // meant for a last column's actions pushed each shorter row in by what it was short of the width (the Workspaces page
  // on a phone, 2026-12-05: rows nested by 18 to 34px for no reason).
  &--first { justify-content: flex-start; }
}

// A table whose rows can be chosen pads its first column, so the chosen row's tint has an edge to sit inside.
.ui-row-table--selectable .ui-row-table__cell--first { padding-left: var(--dev-space-4); }

.ui-row-table--selectable .ui-row-table__cell--last { padding-right: var(--dev-space-4); }

.ui-row-table__row--selected > .ui-row-table__cell { background: color-mix(in srgb, var(--dev-accent) 10%, transparent); }

.ui-row-table__row--selected > .ui-row-table__cell--first { box-shadow: inset 3px 0 0 var(--dev-accent); }

// A row of a list of places: the whole row is the target under a pointer, tinted as a nav row is. The tint reaches a
// step past the words on either side, so the words stay on the page's edge and the tint does not start at a letter.
.ui-row-table--press { margin-inline: calc(-1 * var(--dev-space-3)); }

.ui-row-table--press .ui-row-table__cell--first,
.ui-row-table--press .ui-row-table__row--head > .ui-row-table__cell:first-child { padding-left: var(--dev-space-3); }

.ui-row-table--press .ui-row-table__cell--last { padding-right: var(--dev-space-3); }

.ui-row-table__row--press { cursor: pointer; }

@media (hover: hover) {
  .ui-row-table__row--press:hover > .ui-row-table__cell { background: var(--dev-row-hover); }
}

.ui-row-table__row--head .ui-row-table__cell {
  padding-top:    0;
  border-top:     0;
  color:          var(--muted);
  font-size:      var(--dev-font-xs);
  font-weight:    600;
  letter-spacing: .05em;
  text-transform: uppercase;
}

@media (max-width: 760px) {
  .ui-row-table { display: block; }

  .ui-row-table__row {
    display:     flex;
    flex-wrap:   wrap;
    align-items: center;
    gap:         var(--dev-space-2) var(--dev-space-4);
    padding:     var(--dev-space-4) 0;
    border-top:  1px solid var(--border);
  }

  .ui-row-table__row--head { display: none; }

  .ui-row-table--selectable .ui-row-table__row { padding-inline: var(--dev-space-4); }

  .ui-row-table--press .ui-row-table__row { padding-inline: var(--dev-space-3); }

  .ui-row-table--press .ui-row-table__cell--first { padding-left: 0; }

  .ui-row-table--press .ui-row-table__cell--last { padding-right: 0; }

  .ui-row-table--selectable .ui-row-table__cell--first { padding-left: 0; }

  .ui-row-table--selectable .ui-row-table__cell--last { padding-right: 0; }

  .ui-row-table__row--selected {
    background: color-mix(in srgb, var(--dev-accent) 10%, transparent);
    box-shadow: inset 3px 0 0 var(--dev-accent);
  }

  .ui-row-table__row--selected > .ui-row-table__cell,
  .ui-row-table__row--selected > .ui-row-table__cell--first {
    background: transparent;
    box-shadow: none;
  }

  .ui-row-table__cell {
    padding:    0;
    border-top: 0;

    &--last { margin-left: auto; }

    // After `--last`, so a cell that is both (one column) starts at the edge too.
    &--first {
      flex-basis:  100%;
      margin-left: 0;
    }
  }
}
</style>
