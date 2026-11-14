<script>
/**
 * The product's one table: Rancher's SortableTable, with the choices every list here makes the
 * same way already made.
 *
 * Every table in this product is plain objects rather than Steve models, so none has a bulk
 * action or a row menu for SortableTable to offer, and each used to switch both off, write out
 * the same empty row by hand and decide its own paging. Those are made once here; a page says
 * only what is its own - the columns, the rows and the cells.
 *
 * It is also the table design/mobile.css turns into one card per row on a phone, from the
 * `data-title` SortableTable writes on every cell. A list drawn through this gets that for
 * nothing, which a hand-written <table> never did.
 *
 * Every other SortableTable prop passes straight through (`default-sort-by`, `loading`,
 * `group-by`, `show-headers`, `sub-rows`, ...), and so does every slot: `cell:<column>`,
 * `sub-row`, `header-left`, `group-by`, `no-rows`.
 */
import SortableTable from '@shell/components/SortableTable';

export default {
  name: 'DevTable',

  components: { SortableTable },

  props: {
    /** SortableTable's column shape: `{ name, label | labelKey, value, sort?, width?, align? }`. */
    headers: {
      type:     Array,
      required: true,
    },

    rows: {
      type:     Array,
      required: true,
    },

    keyField: {
      type:    String,
      default: 'key',
    },

    /** What the table says when it has no rows, as one muted line across it. A `no-rows` slot wins. */
    empty: {
      type:    String,
      default: '',
    },

    search: {
      type:    Boolean,
      default: false,
    },

    /**
     * Rows to a page. Paging switches itself on once there is more than one page of them, so a
     * short list carries no pager; without it, a table that pages uses the person's own preference.
     */
    rowsPerPage: {
      type:    Number,
      default: null,
    },

    /** On or off regardless of `rowsPerPage`; left unset, it follows it. */
    paging: {
      type:    Boolean,
      default: null,
    },
  },

  computed: {
    pages() {
      return this.paging ?? (!!this.rowsPerPage && this.rows.length > this.rowsPerPage);
    },
  },

  methods: {
    /** Every column, plus the expander's when the table has one. A method: `$attrs` is not reactive. */
    span() {
      const expander = this.$attrs['sub-expand-column'] ?? this.$attrs.subExpandColumn;

      return this.headers.length + (expander || expander === '' ? 1 : 0);
    },
  },
};
</script>

<template>
  <SortableTable
    class="dev-table"
    :headers="headers"
    :rows="rows"
    :key-field="keyField"
    :search="search"
    :paging="pages"
    :rows-per-page="rowsPerPage"
    :table-actions="false"
    :row-actions="false"
  >
    <template
      v-for="name in Object.keys($slots)"
      #[name]="scope"
    >
      <slot
        :name="name"
        v-bind="scope || {}"
      />
    </template>
    <template
      v-if="empty && !$slots['no-rows']"
      #no-rows
    >
      <tr class="dev-table__empty">
        <td :colspan="span()">
          {{ empty }}
        </td>
      </tr>
    </template>
  </SortableTable>
</template>

<style lang="scss" scoped>
.dev-table__empty td {
  color:       var(--muted);
  white-space: normal;
}
</style>
