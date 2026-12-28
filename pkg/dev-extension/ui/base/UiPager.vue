<script>
/**
 * The product's one pagination bar (DevTable, My Work's lists): First, Previous, a range label ("1 - 5 of 19"), Next,
 * Last, in the My Work table's button language, 32 on a desktop and 44 on a phone.
 */
export default {
  name: 'UiPager',

  props: {
    /** 1-based current page. */
    page: {
      type:     Number,
      required: true,
    },

    /** Total number of pages. */
    total: {
      type:     Number,
      required: true,
    },

    /** A table's range text, e.g. `1 - 5 of 19`. */
    label: {
      type:    String,
      default: '',
    },

    disabled: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['page'],

  computed: {
    text() {
      return this.label || `${ this.page } of ${ this.total }`;
    },
  },

  methods: {
    go(next, event) {
      const clamped = Math.max(1, Math.min(this.total, next));

      if (clamped !== this.page) {
        this.$emit('page', clamped, event);
      }
    },
  },
};
</script>

<template>
  <div class="ui-pager">
    <button
      type="button"
      class="btn btn-sm role-multi-action ui-pager__btn"
      data-testid="pagination-first"
      aria-label="First page"
      :disabled="disabled || page <= 1"
      @click="go(1, $event)"
    >
      <i class="icon icon-chevron-beginning" />
    </button>
    <button
      type="button"
      class="btn btn-sm role-multi-action ui-pager__btn"
      data-testid="pagination-prev"
      aria-label="Previous page"
      :disabled="disabled || page <= 1"
      @click="go(page - 1, $event)"
    >
      <i class="icon icon-chevron-left" />
    </button>
    <span class="ui-pager__label">{{ text }}</span>
    <button
      type="button"
      class="btn btn-sm role-multi-action ui-pager__btn"
      data-testid="pagination-next"
      aria-label="Next page"
      :disabled="disabled || page >= total"
      @click="go(page + 1, $event)"
    >
      <i class="icon icon-chevron-right" />
    </button>
    <button
      type="button"
      class="btn btn-sm role-multi-action ui-pager__btn"
      data-testid="pagination-last"
      aria-label="Last page"
      :disabled="disabled || page >= total"
      @click="go(total, $event)"
    >
      <i class="icon icon-chevron-end" />
    </button>

    <slot name="end" />
  </div>
</template>

<style lang="scss" scoped>
.ui-pager {
  display:         flex;
  align-items:     center;
  justify-content: center;
  gap:             var(--dev-space-2);
  min-width:       0;

  &__btn {
    flex:            0 0 auto;
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    min-width:       32px;
    height:          32px;
    min-height:      32px;
    padding:         0 8px;
    border-radius:   var(--dev-r-ctl);
  }

  &__label {
    flex:                 0 0 auto;
    display:              inline-flex;
    align-items:          center;
    justify-content:      center;
    padding:              0 var(--dev-space-3);
    color:                var(--muted);
    font-size:            12px;
    font-variant-numeric: tabular-nums;
    white-space:          nowrap;
  }
}

@media (max-width: 760px) {
  .ui-pager {
    flex-wrap: nowrap;
    gap:       var(--dev-space-3);

    &__btn {
      min-width:  44px !important;
      height:     44px !important;
      min-height: 44px !important;
      padding:    0 10px !important;
    }

    &__label {
      padding: 0 var(--dev-space-2);
    }
  }
}
</style>
