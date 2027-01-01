<script>
// Semantic path/location breadcrumbs: borderless ancestor buttons with subtle hover/focus
// highlight, muted `/` separators (never doubled after a leading root `/`), and a non-button
// current leaf with `aria-current="page"`.
export default {
  name: 'UiBreadcrumbs',

  props: {
    /** Ordered path segments (`[{ label, value }]`). */
    items: {
      type:    Array,
      default: () => [],
    },

    /** Accessible landmark name for `<nav>`. */
    label: {
      type:    String,
      default: 'Path',
    },

    /** Use monospace font (e.g. filesystem paths). */
    mono: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['select'],

  computed: {
    itemsKey() {
      return (this.items || []).map((i) => i?.value || '').join('\n');
    },
  },

  watch: {
    itemsKey() {
      this.$nextTick(() => this.scrollToEnd());
    },
  },

  mounted() {
    this.$nextTick(() => this.scrollToEnd());
  },

  methods: {
    /** Suppress the `/` separator immediately after a leading root `'/'` segment to avoid `//`. */
    showSeparator(index) {
      return index > 0 && !(index === 1 && this.items[0]?.label === '/');
    },

    /** On narrow screens where the path scrolls horizontally, land on the rightmost (current) segment. */
    scrollToEnd() {
      const el = this.$refs.list;

      if (el && typeof el.scrollWidth === 'number' && el.scrollWidth > el.clientWidth) {
        el.scrollLeft = el.scrollWidth;
      }
    },
  },
};
</script>

<template>
  <nav
    v-if="items.length"
    class="ui-breadcrumbs"
    :class="{ 'ui-breadcrumbs--mono': mono }"
    :aria-label="label"
  >
    <ol
      ref="list"
      class="ui-breadcrumbs__list"
    >
      <li
        v-for="(item, index) in items"
        :key="item.value"
        class="ui-breadcrumbs__item"
      >
        <span
          v-if="showSeparator(index)"
          class="ui-breadcrumbs__sep"
          aria-hidden="true"
        >/</span>
        <button
          v-if="index < items.length - 1"
          v-clean-tooltip="item.label"
          type="button"
          class="ui-breadcrumbs__btn"
          :aria-label="item.label === '/' ? 'Root directory' : undefined"
          @click="$emit('select', item.value)"
        >
          {{ item.label }}
        </button>
        <span
          v-else
          v-clean-tooltip="item.label"
          class="ui-breadcrumbs__current"
          aria-current="page"
        >{{ item.label }}</span>
      </li>
    </ol>
  </nav>
</template>

<style lang="scss" scoped>
.ui-breadcrumbs {
  min-width: 0;
  max-width: 100%;
}

.ui-breadcrumbs__list {
  display:     flex;
  align-items: center;
  flex-wrap:   wrap;
  row-gap:     var(--dev-space-1);
  column-gap:  0;
  list-style:  none;
  margin:      0;
  padding:     0;
  min-width:   0;
}

.ui-breadcrumbs__item {
  display:     inline-flex;
  align-items: center;
  min-width:   0;
  max-width:   100%;
}

.ui-breadcrumbs__sep {
  color:          var(--muted);
  opacity:        0.6;
  padding-inline: var(--dev-space-1);
  user-select:    none;
  flex:           0 0 auto;
  font-size:      var(--dev-font-md);
  line-height:    var(--dev-font-md-lh);
}

.ui-breadcrumbs__btn {
  appearance:    none;
  background:    transparent;
  border:        none;
  margin:        0;
  color:         var(--muted);
  font-family:   inherit;
  font-size:     var(--dev-font-md);
  line-height:   var(--dev-font-md-lh);
  font-weight:   400;
  padding:       var(--dev-space-1) var(--dev-space-2);
  min-height:    var(--dev-control-row);
  border-radius: var(--dev-r-xs);
  cursor:        pointer;
  max-width:     240px;
  overflow:      hidden;
  text-overflow: ellipsis;
  white-space:   nowrap;
  transition:    background 0.12s ease, color 0.12s ease;

  &:hover {
    color:      var(--body-text);
    background: color-mix(in srgb, var(--body-text) 8%, transparent);
  }

  &:active {
    background: color-mix(in srgb, var(--body-text) 12%, transparent);
  }

  &:focus-visible {
    outline:        2px solid var(--dev-accent);
    outline-offset: 1px;
    color:          var(--body-text);
  }
}

.ui-breadcrumbs__current {
  color:         var(--body-text);
  font-family:   inherit;
  font-size:     var(--dev-font-md);
  line-height:   var(--dev-font-md-lh);
  font-weight:   600;
  padding:       var(--dev-space-1) var(--dev-space-2);
  min-width:     0;
  max-width:     320px;
  overflow:      hidden;
  text-overflow: ellipsis;
  white-space:   nowrap;
}

.ui-breadcrumbs--mono {
  .ui-breadcrumbs__sep,
  .ui-breadcrumbs__btn,
  .ui-breadcrumbs__current {
    font-family: var(--dev-mono, monospace);
  }
}

@media (max-width: 760px) {
  .ui-breadcrumbs {
    width:    100%;
    overflow: hidden;
  }

  .ui-breadcrumbs__list {
    flex-wrap:                  nowrap;
    overflow-x:                 auto;
    overflow-y:                 hidden;
    scrollbar-width:            none;
    -webkit-overflow-scrolling: touch;
    row-gap:                    0;

    &::-webkit-scrollbar {
      display: none;
    }
  }

  .ui-breadcrumbs__item {
    flex: 0 0 auto;
  }

  .ui-breadcrumbs__btn {
    min-height: 32px;
    min-width:  28px;
    padding:    var(--dev-space-1) var(--dev-space-2);
    max-width:  none;
  }

  .ui-breadcrumbs__current {
    min-height:  32px;
    display:     inline-flex;
    align-items: center;
    max-width:   none;
  }
}
</style>
