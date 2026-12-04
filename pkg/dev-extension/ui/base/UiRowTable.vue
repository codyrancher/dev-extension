<script>
/**
 * A quiet table of aligned rows with a hairline between them, as a panel lists its milestones or steps: `columns` is
 * one CSS track size per column (`['minmax(140px, 1fr)', '1fr', 'auto']`), `rows` the rows (each with a `key`), and
 * the `cell` slot draws one cell (`{ row, col, index }`). `head` labels the columns (drawn when given) and `label`
 * names the table for a screen reader. `selected`, when given (even empty), is the key of the row drawn as chosen: a
 * tint and an accent edge, the rows inset to leave room for it.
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
  },

  computed: {
    template() {
      return { gridTemplateColumns: this.columns.join(' ') };
    },
  },
};
</script>

<template>
  <div
    class="ui-row-table"
    :class="{ 'ui-row-table--selectable': selected !== null }"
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
      :class="{ 'ui-row-table__row--selected': selected !== null && row.key === selected }"
      role="row"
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
}

// A table whose rows can be chosen pads its first column, so the chosen row's tint has an edge to sit inside.
.ui-row-table--selectable .ui-row-table__cell--first { padding-left: var(--dev-space-4); }

.ui-row-table--selectable .ui-row-table__cell--last { padding-right: var(--dev-space-4); }

.ui-row-table__row--selected > .ui-row-table__cell { background: color-mix(in srgb, var(--dev-accent) 10%, transparent); }

.ui-row-table__row--selected > .ui-row-table__cell--first { box-shadow: inset 3px 0 0 var(--dev-accent); }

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

    &--first { flex-basis: 100%; }

    &--last { margin-left: auto; }
  }
}
</style>
