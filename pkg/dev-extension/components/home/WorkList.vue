<script>
// A widget's list: the first few rows, "Show all N" to open it in place, and pages of 25 past that.
// While nothing has been read it draws skeleton rows in the rows' own shape - as many cards as the row will
// show, each a two-line title over its button, and the "Show all" line under them - so nothing moves when the
// rows land; read and empty, it draws the widget's own empty state, never a blank.
import {
  Box, Stack, Row, UiList, UiItemCard, UiSkeleton, UiButton, UiPager,
} from '../../ui';

const PAGE = 25;

export default {
  name: 'HomeWorkList',

  components: {
    Box, Stack, Row, UiList, UiItemCard, UiSkeleton, UiButton, UiPager,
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
    return {
      all: false, page: 1, perRow: 0, phone: false,
    };
  },

  mounted() {
    this.measure = () => {
      const phone = !!window.matchMedia?.('(max-width: 760px)').matches;
      const width = this.$el?.getBoundingClientRect?.().width || 0;

      this.phone = phone;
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
    <template v-if="loading && !rows.length">
      <UiList
        grid
        min-card="280px"
        :max-cols="3"
        :label="label"
        aria-busy="true"
      >
        <!-- The cards the row will show (rowLimit), each a two-line title over its button. -->
        <UiItemCard
          v-for="n in rowLimit"
          :key="n"
          tone="muted"
          data-testid="work-list-skeleton"
        >
          <template #title>
            <UiSkeleton width="90%" />
            <UiSkeleton :width="`${ 70 - n * 10 }%`" />
          </template>
          <!-- In a Row, so the bar is the button's height and not a line of text's around it. -->
          <template #footer>
            <Row>
              <UiSkeleton
                size="control"
                width="100%"
              />
            </Row>
          </template>
        </UiItemCard>
      </UiList>
      <!-- The "Show all" line's place: a small button's height, a phone's 44. -->
      <Box
        :min-height="phone ? '44px' : '24px'"
      >
        <UiSkeleton
          size="meta"
          width="96px"
        />
      </Box>
    </template>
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
