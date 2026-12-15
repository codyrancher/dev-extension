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
import Pager from '../../ui/base/UiPager.vue';
import { attachPageSwipe } from '../../design/swipe-page.mjs';

export default {
  name:         'DevTable',
  inheritAttrs: false,

  components: { SortableTable, Pager },

  data() {
    return {
      ready:        false,
      stopSwipe:    null,
      peekDir:      0,
      peekProgress: 0,
      peekDx:       0,
      peekWidth:    320,
      peekAnimate:  false,
    };
  },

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

    tableRef() {
      return this.ready ? this.$refs.table : null;
    },

    /** The actual next or previous page's rows, rendered underneath while swiping. */
    peekRows() {
      const t = this.tableRef;

      if (!this.peekDir || !t?.showPaging) {
        return [];
      }
      const next = t.page + this.peekDir;

      if (next < 1 || next > t.totalPages) {
        return [];
      }
      const per = t.perPage || this.rowsPerPage || 10;
      const start = (next - 1) * per;

      return (t.filteredRows || this.rows).slice(start, start + per);
    },

    peekStyle() {
      if (this.peekDir < 0) {
        // Previous page slides in ON TOP of the current page from the left edge.
        const x = Math.min(0, -this.peekWidth + this.peekDx);

        return {
          transform:  `translate3d(${ x.toFixed(1) }px, 0, 0)`,
          opacity:    '1',
          transition: this.peekAnimate ? 'transform 150ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
        };
      }

      // Next page rests underneath and rises into place as the current page slides off.
      const scale = 0.97 + (0.03 * this.peekProgress);
      const opacity = 0.55 + (0.45 * this.peekProgress);

      return {
        transform:  `scale(${ scale.toFixed(3) })`,
        opacity:    opacity.toFixed(3),
        transition: this.peekAnimate ? 'transform 150ms ease-out, opacity 150ms ease-out' : 'transform 60ms ease-out, opacity 60ms ease-out',
      };
    },
  },

  mounted() {
    this.ready = true;
    this.stopSwipe = attachPageSwipe(this.$el, {
      target:      () => this.$refs.table?.$el,
      hasUnderlay: true,
      canPrev:     () => !!this.tableRef?.showPaging && this.tableRef.page > 1,
      canNext:     () => !!this.tableRef?.showPaging && this.tableRef.page < this.tableRef.totalPages,
      onDrag:      (dir, progress, dx = 0, width = 320, animate = false) => {
        this.peekDir = dir;
        this.peekProgress = progress;
        this.peekDx = dx;
        this.peekWidth = width;
        this.peekAnimate = animate;
      },
      onDone:      () => {
        this.peekDir = 0;
        this.peekProgress = 0;
        this.peekDx = 0;
        this.peekAnimate = false;
      },
      onPrev:      () => this.tableRef?.goToPage?.('prev'),
      onNext:      () => this.tableRef?.goToPage?.('next'),
    });
  },

  beforeUnmount() {
    this.stopSwipe?.();
  },

  methods: {
    /** Every column, plus the expander's when the table has one. A method: `$attrs` is not reactive. */
    span() {
      const expander = this.$attrs['sub-expand-column'] ?? this.$attrs.subExpandColumn;

      return this.headers.length + (expander || expander === '' ? 1 : 0);
    },

    setPage(page) {
      this.$refs.table?.setPage?.(page);
    },
  },
};
</script>

<template>
  <div class="dev-table-wrap">
    <div class="dev-table-stage">
      <div
        v-if="peekRows.length"
        class="dev-table__peek"
        :class="{ 'dev-table__peek--over': peekDir < 0 }"
        :style="peekStyle"
        aria-hidden="true"
      >
        <SortableTable
          class="dev-table"
          :headers="headers"
          :rows="peekRows"
          :key-field="keyField"
          :search="false"
          :paging="false"
          :table-actions="false"
          :row-actions="false"
        >
          <template
            v-for="name in Object.keys($slots).filter((n) => n.startsWith('cell:') || n === 'sub-row')"
            #[name]="scope"
          >
            <slot
              :name="name"
              v-bind="scope || {}"
            />
          </template>
        </SortableTable>
      </div>
      <SortableTable
        ref="table"
        class="dev-table dev-table--front"
        v-bind="$attrs"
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
    </div>
    <Pager
      v-if="tableRef && tableRef.showPaging"
      class="dev-table__pager"
      :page="tableRef.page"
      :total="tableRef.totalPages"
      :label="tableRef.pagingDisplay"
      :disabled="!!$attrs.loading"
      @page="setPage"
    />
  </div>
</template>

<style lang="scss" scoped>
.dev-table-wrap {
  min-width:    0;
  overflow-x:   hidden;
  touch-action: pan-y;
}

.dev-table-stage {
  position: relative;
}

.dev-table--front {
  position:   relative;
  z-index:    1;
  background: var(--body-bg);
}

.dev-table__peek {
  position:       absolute;
  inset:          0;
  z-index:        0;
  overflow:       hidden;
  pointer-events: none;

  &--over {
    z-index:    2;
    background: var(--body-bg);
  }
}

.dev-table :deep(.paging) {
  display: none !important;
}

.dev-table__pager {
  margin-top: var(--dev-space-4);
}

.dev-table__empty td {
  color:       var(--muted);
  white-space: normal;
}

@media (max-width: 760px) {
  // On a phone each row is a card (design/mobile.css), with height to spare and no pointer to hover for the rest of
  // a line, so a line a cell would cut short wraps whole instead (lap 4's N3: a browser tab's title was cut mid-word).
  .dev-table :deep(tbody td .ui-text--truncate) {
    white-space:   normal;
    overflow-wrap: anywhere;
  }

  // A cell with a button in it is drawn as a wrapping row of actions. A Stack of lines in one, each with a button of
  // its own (the tabs and their Close), is lines: wrapped as a column it grew to its longest line and ran past the
  // card, and each button grew to fill its line. It keeps to the cell, and each button follows its line, as on a desktop.
  .dev-table :deep(tbody td > .stack) { flex-wrap: nowrap; }
  .dev-table :deep(tbody td > .stack button) { flex: 0 0 auto; }
}
</style>
