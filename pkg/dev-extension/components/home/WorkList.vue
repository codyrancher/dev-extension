<script>
// A widget's list: the first few rows, "Show all N" to open it in place, and pages of 25 past that.
// While nothing has been read it draws skeleton rows in the rows' own shape; read and empty, it draws
// the widget's own empty state, never a blank.
import {
  Stack, Row, UiList, UiItemCard, UiSkeleton, UiButton, UiPager,
} from '../../ui';

const PAGE = 25;

export default {
  name: 'HomeWorkList',

  components: {
    Stack, Row, UiList, UiItemCard, UiSkeleton, UiButton, UiPager,
  },

  props: {
    rows: {
      type:    Array,
      default: () => [],
    },
    /** How many rows show before "Show all". */
    limit: {
      type:    Number,
      default: 5,
    },
    /** Nothing has been read yet: skeleton rows. */
    loading: {
      type:    Boolean,
      default: false,
    },
    /** What the list is, for a screen reader. */
    label: {
      type:    String,
      default: '',
    },
    keyOf: {
      type:    Function,
      default: (row) => row.key || row.number || row.name,
    },
  },

  data() {
    return { all: false, page: 1, perRow: 0 };
  },

  mounted() {
    this.measure = () => {
      const phone = window.matchMedia?.('(max-width: 760px)').matches;
      const width = this.$el?.getBoundingClientRect?.().width || 0;

      this.perRow = phone ? 3 : Math.min(3, Math.max(1, Math.floor((width + 10) / (280 + 10))));
    };
    this.measure();
    this.watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.measure());
    this.watcher?.observe(this.$el);
  },

  beforeUnmount() {
    this.watcher?.disconnect();
  },

  computed: {
    pages() {
      return Math.max(1, Math.ceil(this.rows.length / PAGE));
    },

    /**
     * One row of cards, then "Show all N" (cards-grid.md §1): as many as the grid fits across at its 280px
     * minimum and 10px gap, three on a phone; the layout's own limit when that is smaller.
     */
    rowLimit() {
      return Math.min(this.limit, this.perRow || this.limit);
    },

    shown() {
      if (!this.all) {
        return this.rows.slice(0, this.rowLimit);
      }
      const start = (Math.min(this.page, this.pages) - 1) * PAGE;

      return this.rows.slice(start, start + PAGE);
    },

    more() {
      return this.rows.length > this.rowLimit;
    },

    range() {
      const start = (Math.min(this.page, this.pages) - 1) * PAGE;

      return `${ start + 1 } - ${ Math.min(start + PAGE, this.rows.length) } of ${ this.rows.length }`;
    },
  },

  watch: {
    rows() {
      if (this.page > this.pages) {
        this.page = this.pages;
      }
    },
  },
};
</script>

<template>
  <Stack gap="2">
    <!-- Every work list is the same wrapping grid of the same card (the person, 2026-11-27). -->
    <UiList
      v-if="loading && !rows.length"
      grid
      min-card="280px"
      :max-cols="3"
      :label="label"
      aria-busy="true"
    >
      <UiItemCard
        v-for="n in 3"
        :key="n"
        tone="muted"
      >
        <template #title>
          <UiSkeleton :width="`${ 70 - n * 10 }%`" />
        </template>
        <template #footer>
          <UiSkeleton
            size="control"
            width="100%"
          />
        </template>
      </UiItemCard>
    </UiList>
    <slot
      v-else-if="!rows.length"
      name="empty"
    />
    <template v-else>
      <UiList
        grid
        min-card="280px"
        :max-cols="3"
        :label="label"
      >
        <template
          v-for="(row, index) in shown"
          :key="keyOf(row)"
        >
          <slot
            :row="row"
            :index="index"
          />
        </template>
      </UiList>
      <Row
        v-if="more"
        gap="3"
        align="center"
        justify="between"
        wrap
      >
        <UiButton
          variant="tertiary"
          size="small"
          flush
          :aria-expanded="String(all)"
          @click="all = !all; page = 1"
        >
          {{ all ? 'Show fewer' : `Show all ${ rows.length }` }}
        </UiButton>
        <UiPager
          v-if="all && pages > 1"
          :page="page"
          :total="pages"
          :label="range"
          @page="page = $event"
        />
      </Row>
    </template>
  </Stack>
</template>
