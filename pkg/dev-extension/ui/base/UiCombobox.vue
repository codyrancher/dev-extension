<script>
// Filterable typeahead combobox with an in-flow scrollable option list (safe inside modals).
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
  },

  emits: ['update:modelValue', 'select'],

  data() {
    return {
      open:   false,
      active: -1,
    };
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
      const q = String(this.modelValue || '').trim().toLowerCase();

      if (!q) {
        return this.normalized;
      }

      return this.normalized.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q));
    },
  },

  methods: {
    pick(opt) {
      this.$emit('update:modelValue', opt.value);
      this.$emit('select', opt.value);
      this.open = false;
      this.active = -1;
    },

    onInput(e) {
      this.$emit('update:modelValue', e.target.value);
      this.open = true;
      this.active = -1;
    },

    onBlur() {
      setTimeout(() => {
        this.open = false;
      }, 150);
    },

    onKeydown(e) {
      const list = this.filtered;

      if (e.key === 'Escape') {
        this.open = false;

        return;
      }
      if (!list.length) {
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.open = true;
        this.active = (this.active + 1) % list.length;
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.open = true;
        this.active = this.active <= 0 ? list.length - 1 : this.active - 1;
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
      :aria-expanded="open && filtered.length > 0"
      aria-autocomplete="list"
      :aria-label="ariaLabel || placeholder || undefined"
      :data-testid="inputTestId || undefined"
      :disabled="disabled"
      @focus="open = true"
      @input="onInput"
      @blur="onBlur"
      @keydown="onKeydown"
    >
    <ul
      v-if="open && filtered.length"
      class="ui-combo__list"
      role="listbox"
      :data-testid="listTestId || undefined"
    >
      <li
        v-for="(opt, idx) in filtered"
        :key="opt.value"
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
}
</style>
