<script>
// Filterable typeahead combobox with an in-flow scrollable option list (safe inside modals).
import { openSuggestions } from '../../components/layers';

let combos = 0;

export default {
  name: 'UiCombobox',

  props: {
    modelValue: {
      type:    String,
      default: '',
    },

    /** Array of strings or `{ value: string, label?: string, detail?: string }`. */
    options: {
      type:    Array,
      default: () => [],
    },

    placeholder: {
      type:    String,
      default: '',
    },

    ariaLabel: {
      type:    String,
      default: '',
    },

    inputTestId: {
      type:    String,
      default: '',
    },

    listTestId: {
      type:    String,
      default: '',
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    /** Show a loading indicator while server-side search options are being fetched (G3). */
    loading: {
      type:    Boolean,
      default: false,
    },

    /** Empty-state text shown inside the list when open, not loading, and zero options match (G3). */
    empty: {
      type:    String,
      default: '',
    },

    /** When true, options are filtered server-side and passed through directly without dropping matches on `detail` (G3). */
    serverSearch: {
      type:    Boolean,
      default: false,
    },

    /** Minimum characters before emitting debounced `update:query` (G3). */
    minChars: {
      type:    Number,
      default: 2,
    },

    /** Debounce window in ms for `update:query` (G3). */
    debounceMs: {
      type:    Number,
      default: 250,
    },
  },

  emits: ['update:modelValue', 'select', 'update:query'],

  data() {
    return {
      open:       false,
      active:     -1,
      queryTimer: null,
      lastQuery:  '',
      listId:     `ui-combo-${ ++combos }`,
    };
  },

  watch: {
    listVisible(now) {
      this.closeLayer?.();
      this.closeLayer = now ? openSuggestions(() => {
        this.open = false;
        this.active = -1;
      }) : null;
    },
  },

  beforeUnmount() {
    clearTimeout(this.queryTimer);
    clearTimeout(this.blurTimer);
    this.closeLayer?.();
  },

  computed: {
    normalized() {
      return (this.options || []).map((o) => (typeof o === 'string' ? { value: o, label: o, detail: '' } : {
        value:  String(o?.value || ''),
        label:  String(o?.label || o?.value || ''),
        detail: String(o?.detail || ''),
      }));
    },

    filtered() {
      if (this.serverSearch) {
        return this.normalized;
      }
      const q = String(this.modelValue || '').trim().toLowerCase();

      if (!q) {
        return this.normalized;
      }

      return this.normalized.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q) || o.detail.toLowerCase().includes(q));
    },

    showEmpty() {
      const len = String(this.modelValue || '').trim().length;

      return !this.loading && !this.filtered.length && Boolean(this.empty) && len >= (this.serverSearch ? this.minChars : 1);
    },

    listVisible() {
      return this.open && (this.filtered.length > 0 || this.loading || this.showEmpty);
    },
  },

  methods: {
    pick(opt) {
      clearTimeout(this.queryTimer);
      this.$emit('update:modelValue', opt.value);
      this.$emit('select', opt.value);
      this.open = false;
      this.active = -1;
    },

    onInput(e) {
      const value = e.target.value;

      this.$emit('update:modelValue', value);
      this.open = true;
      this.active = -1;
      clearTimeout(this.queryTimer);
      const q = String(value || '').trim();

      if (q.length >= this.minChars) {
        this.queryTimer = setTimeout(() => {
          this.lastQuery = q;
          this.$emit('update:query', q);
        }, this.debounceMs);
      } else if (this.lastQuery) {
        this.lastQuery = '';
        this.$emit('update:query', '');
      }
    },

    onFocus() {
      clearTimeout(this.blurTimer);
      this.open = true;
    },

    onBlur() {
      this.blurTimer = setTimeout(() => {
        this.open = false;
      }, 150);
    },

    /** Highlights an option by its place, and keeps it in sight. */
    highlight(at) {
      this.open = true;
      this.active = at;
      this.$nextTick(() => this.$refs.option?.[at]?.scrollIntoView?.({ block: 'nearest' }));
    },

    onKeydown(e) {
      const list = this.filtered;

      if (!list.length) {
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.highlight((this.active + 1) % list.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.highlight(this.active <= 0 ? list.length - 1 : this.active - 1);
      } else if (e.key === 'Enter' && this.open && this.active >= 0) {
        e.preventDefault();
        this.pick(list[this.active]);
      }
    },
  },
};
</script>

<template>
  <div class="ui-combo">
    <input
      :value="modelValue"
      type="text"
      class="ui-combo__input"
      :placeholder="placeholder"
      autocomplete="off"
      role="combobox"
      :aria-expanded="listVisible"
      aria-autocomplete="list"
      :aria-controls="listVisible ? listId : undefined"
      :aria-activedescendant="listVisible && active >= 0 ? `${ listId }-${ active }` : undefined"
      :aria-label="ariaLabel || placeholder || undefined"
      :data-testid="inputTestId || undefined"
      :disabled="disabled"
      @focus="onFocus"
      @input="onInput"
      @blur="onBlur"
      @keydown="onKeydown"
    >
    <ul
      v-if="listVisible"
      :id="listId"
      class="ui-combo__list"
      role="listbox"
      :data-testid="listTestId || undefined"
    >
      <li
        v-if="loading"
        class="ui-combo__state"
        role="status"
      >
        Searching…
      </li>
      <li
        v-else-if="showEmpty"
        class="ui-combo__state"
      >
        {{ empty }}
      </li>
      <template v-else>
        <li
          v-for="(opt, idx) in filtered"
          :id="`${ listId }-${ idx }`"
          :key="opt.value"
          ref="option"
          role="option"
          :aria-selected="opt.value === modelValue"
          class="ui-combo__option"
          :class="{ 'ui-combo__option--active': idx === active || opt.value === modelValue }"
          @mousedown.prevent="pick(opt)"
        >
          <span class="ui-combo__label">{{ opt.label }}</span>
          <span
            v-if="opt.detail"
            class="ui-combo__detail"
          >{{ opt.detail }}</span>
        </li>
      </template>
    </ul>
  </div>
</template>

<style lang="scss" scoped>
.ui-combo {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-1);
  width:          100%;
  min-width:      0;

  &__input {
    width:         100%;
    height:        var(--dev-ctl-md, 38px);
    padding:       0 12px;
    // A control's boundary, 3:1 on what it sits on (WCAG 1.4.11); `--border` is a divider's.
    border:        1px solid var(--dev-control-border);
    border-radius: var(--dev-r-ctl);
    background:    var(--input-bg, var(--body-bg));
    color:         var(--body-text);
    font-size:     13px;
    box-sizing:    border-box;

    // Dev's one ring (design/tokens.css), offset onto the page, and the field's edge in the accent. Important,
    // because Rancher's `INPUT[type='text']:focus:not(...):not(...):not(...)` outranks any class and sets
    // `outline: none` with its own border: every field in Dev had no ring.
    &:focus {
      outline:        var(--dev-focus-ring) !important;
      outline-offset: var(--dev-focus-offset) !important;
      border-color:   var(--dev-accent) !important;
    }

    &:disabled {
      opacity: 0.55;
      cursor:  not-allowed;
    }
  }

  &__list {
    margin:        0;
    padding:       4px;
    list-style:    none;
    max-height:    180px;
    overflow-y:    auto;
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    background:    var(--body-bg);
  }

  &__option {
    display:         flex;
    align-items:     center;
    justify-content: space-between;
    gap:             var(--dev-space-2);
    padding:         6px 10px;
    border-radius:   var(--dev-r-xs);
    font-size:       13px;
    color:           var(--body-text);
    cursor:          pointer;

    &:hover,
    &--active {
      background: var(--nav-hover, var(--accent-btn));
    }
  }

  &__label  { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  &__detail { color: var(--muted); font-size: 11px; flex: 0 0 auto; }
  &__state  { padding: 8px 10px; font-size: 12px; color: var(--muted); }
}
</style>
