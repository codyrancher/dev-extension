<script>
/**
 * The product's one pagination bar, used by DevTable and WorkspaceRail alike.
 *
 * Keeps the My Work table pager's button language (`btn btn-sm role-multi-action`, 32px desktop /
 * 40px mobile icon buttons, muted tabular counter) everywhere, while also supporting optional
 * numbered status pills (`items`: `{ key, label, tone, fresh, title }`) for review findings and
 * threads where each page carries a pending/approved/fresh mark.
 */
export default {
  name: 'Pager',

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

    /** Range or position text, e.g. `1 - 5 of 19` or `1 of 5`. */
    label: {
      type:    String,
      default: '',
    },

    /** Optional per-page items to render as marked numbered pills between Prev and Next. */
    items: {
      type:    Array,
      default: null,
    },

    /** Show First (`«`) and Last (`»`) buttons. Defaults to true when not showing numbered pills. */
    showEnds: {
      type:    Boolean,
      default: null,
    },

    disabled: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['page'],

  computed: {
    hasItems() {
      return Array.isArray(this.items) && this.items.length > 0;
    },

    ends() {
      return this.showEnds === null ? !this.hasItems : this.showEnds;
    },

    text() {
      return this.label || `${ this.page } of ${ this.total }`;
    },
  },

  watch: {
    page() {
      this.$nextTick(() => this.centerActive());
    },
  },

  mounted() {
    this.$nextTick(() => this.centerActive());
  },

  methods: {
    go(next, event) {
      const clamped = Math.max(1, Math.min(this.total, next));

      if (clamped !== this.page) {
        this.$emit('page', clamped, event);
      }
    },

    centerActive() {
      const strip = this.$refs.nums;
      const on = strip?.querySelector('.dev-pager__num--on');

      if (!strip || !on || strip.scrollWidth <= strip.clientWidth) {
        return;
      }
      const s = strip.getBoundingClientRect();
      const b = on.getBoundingClientRect();

      strip.scrollLeft += (b.left + b.width / 2) - (s.left + s.width / 2);
    },
  },
};
</script>

<template>
  <div
    class="dev-pager"
    :class="{ 'dev-pager--pills': hasItems }"
  >
    <button
      v-if="ends"
      type="button"
      class="btn btn-sm role-multi-action dev-pager__btn"
      data-testid="pagination-first"
      aria-label="First page"
      :disabled="disabled || page <= 1"
      @click="go(1, $event)"
    >
      <i class="icon icon-chevron-beginning" />
    </button>
    <button
      type="button"
      class="btn btn-sm role-multi-action dev-pager__btn"
      data-testid="pagination-prev"
      aria-label="Previous page"
      :disabled="disabled || page <= 1"
      @click="go(page - 1, $event)"
    >
      <i class="icon icon-chevron-left" />
    </button>

    <span
      v-if="hasItems"
      ref="nums"
      class="dev-pager__nums"
    >
      <button
        v-for="(item, idx) in items"
        :key="item.key ?? idx"
        type="button"
        class="dev-pager__num"
        :class="[
          item.tone ? `dev-pager__num--${ item.tone }` : '',
          {
            'dev-pager__num--on':  idx + 1 === page,
            'dev-pager__num--new': !!item.fresh,
          },
        ]"
        :title="item.title || ''"
        :disabled="disabled"
        @click="go(idx + 1, $event)"
      >
        {{ item.label ?? (idx + 1) }}
      </button>
    </span>

    <span
      v-else
      class="dev-pager__label"
    >
      {{ text }}
    </span>

    <button
      type="button"
      class="btn btn-sm role-multi-action dev-pager__btn"
      data-testid="pagination-next"
      aria-label="Next page"
      :disabled="disabled || page >= total"
      @click="go(page + 1, $event)"
    >
      <i class="icon icon-chevron-right" />
    </button>
    <button
      v-if="ends"
      type="button"
      class="btn btn-sm role-multi-action dev-pager__btn"
      data-testid="pagination-last"
      aria-label="Last page"
      :disabled="disabled || page >= total"
      @click="go(total, $event)"
    >
      <i class="icon icon-chevron-end" />
    </button>

    <span
      v-if="hasItems"
      class="dev-pager__label"
    >
      {{ text }}
    </span>

    <slot name="end" />
  </div>
</template>

<style lang="scss" scoped>
.dev-pager {
  display:         flex;
  align-items:     center;
  justify-content: center;
  gap:             var(--dev-space-2);
  min-width:       0;

  &--pills {
    justify-content: flex-start;
    width:           100%;
  }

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

  &__nums {
    display:         flex;
    align-items:     center;
    gap:             4px;
    flex:            0 1 auto;
    min-width:       0;
    overflow-x:      auto;
    scrollbar-width: thin;
    scroll-behavior: smooth;
  }

  &__num {
    flex:            0 0 auto;
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    min-width:       28px;
    height:          32px;
    min-height:      0;
    padding:         0 6px;
    border:          1px solid var(--border);
    border-radius:   var(--dev-r-ctl);
    background:      var(--box-bg, transparent);
    color:           var(--muted);
    font:            inherit;
    font-size:       12px;
    font-variant-numeric: tabular-nums;
    cursor:          pointer;

    &:hover { color: var(--body-text); border-color: var(--dev-accent); }

    &--pending {
      color:        var(--pr-warning, var(--warning));
      border-color: var(--pr-warning, var(--warning));
    }

    &--sent {
      color:        var(--pr-success, var(--success));
      border-color: var(--pr-success, var(--success));
    }

    &--new {
      position: relative;

      &::after {
        content:       '';
        position:      absolute;
        top:           3px;
        right:         3px;
        width:         5px;
        height:        5px;
        border-radius: 50%;
        background:    var(--dev-accent);
      }
    }

    &--on {
      background:   var(--dev-accent);
      border-color: var(--dev-accent);
      color:        var(--dev-on-accent);
      font-weight:  700;

      &:hover { color: var(--dev-on-accent); }
    }
  }
}

@media (max-width: 760px) {
  .dev-pager {
    flex-wrap: nowrap;
    gap:       var(--dev-space-2);

    &--pills { flex-wrap: wrap; }

    &__btn {
      min-width:  40px !important;
      height:     40px !important;
      min-height: 40px !important;
      padding:    0 8px !important;
    }

    &__nums {
      flex: 1 1 0;
    }

    &__num {
      min-width:  36px !important;
      height:     40px !important;
      min-height: 40px !important;
    }

    &__label {
      padding: 0 var(--dev-space-2);
    }
  }
}
</style>
