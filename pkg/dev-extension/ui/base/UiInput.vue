<script>
// Single-line text or search input on the token height and border scale.
export default {
  name: 'UiInput',

  props: {
    modelValue: {
      type:    String,
      default: '',
    },

    type: {
      type:    String,
      default: 'text',
    },

    placeholder: {
      type:    String,
      default: '',
    },

    icon: {
      type:    String,
      default: '',
    },

    clearable: {
      type:    Boolean,
      default: false,
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    readonly: {
      type:    Boolean,
      default: false,
    },

    ariaLabel: {
      type:    String,
      default: '',
    },

    name: {
      type:    String,
      default: '',
    },

    autocomplete: {
      type:    String,
      default: '',
    },

    hidden: {
      type:    Boolean,
      default: false,
    },

    multiple: {
      type:    Boolean,
      default: false,
    },

    /**
     * Height: `md` the form field's (38), or `sm` a toolbar's (32, a medium button's), for a field that sits in a line of
     * buttons. A phone gives every control 44 either way (design/mobile.css).
     */
    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['md', 'sm'].includes(v),
    },

    /** Visual style: `default` bordered form input, or `title` heading-scale input. */
    variant: {
      type:      String,
      default:   'default',
      validator: (v) => ['default', 'title'].includes(v),
    },
  },

  emits: ['update:modelValue'],

  methods: {
    focus() {
      this.$refs.input?.focus?.();
    },

    click() {
      this.$refs.input?.click?.();
    },
  },
};
</script>

<template>
  <div
    class="ui-input"
    :class="[
      `ui-input--variant-${ variant }`,
      { 'ui-input--with-icon': !!icon, 'ui-input--clearable': clearable && !!modelValue, 'ui-input--hidden': hidden, 'ui-input--sm': size === 'sm' },
    ]"
  >
    <i
      v-if="icon"
      :class="`icon ${ icon } ui-input__icon`"
      aria-hidden="true"
    />
    <input
      ref="input"
      class="ui-input__control"
      :type="type"
      :name="name || undefined"
      :autocomplete="autocomplete || undefined"
      :value="modelValue"
      :placeholder="placeholder"
      :disabled="disabled"
      :readonly="readonly || undefined"
      :multiple="multiple || undefined"
      :aria-label="ariaLabel || placeholder || undefined"
      @input="$emit('update:modelValue', $event.target.value)"
    >
    <button
      v-if="clearable && modelValue && !disabled"
      type="button"
      class="ui-input__clear"
      aria-label="Clear"
      @click="$emit('update:modelValue', '')"
    >
      <i class="icon icon-close" />
    </button>
  </div>
</template>

<style lang="scss" scoped>
.ui-input {
  position:    relative;
  display:     flex;
  align-items: center;
  width:       100%;
  min-width:   0;

  &__icon {
    position:       absolute;
    left:           12px;
    // Over the field: the input after it is positioned too, and would otherwise paint its background over the icon.
    z-index:        1;
    color:          var(--muted);
    font-size:      14px;
    pointer-events: none;
  }

  &__control {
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

    &:read-only:not(:disabled) {
      border-color: var(--dev-card-border, var(--border));
      background:   color-mix(in srgb, var(--body-text) 3%, var(--input-bg, var(--body-bg)));
      color:        var(--dev-text-secondary, var(--body-text));
      cursor:       default;
    }
  }

  &--sm &__control { height: var(--dev-control, 32px); }
  &--with-icon &__control { padding-left: 34px; }
  &--clearable &__control { padding-right: 32px; }

  // A search field's own ×, which drew beside the Clear above it: one clear control, on every variant.
  &--clearable &__control::-webkit-search-cancel-button { appearance: none; }
  &--hidden { display: none; }

  &--variant-title &__control {
    height:        auto;
    padding:       2px 0;
    border:        0;
    border-bottom: 1px solid transparent;
    border-radius: 0;
    background:    transparent;
    box-shadow:    none;
    font-size:     24px;
    font-weight:   600;
    line-height:   1.3;

    &:focus {
      border-bottom-color: var(--dev-accent);
    }

    &::placeholder {
      color: var(--muted);
    }
  }

  &__clear {
    position:        absolute;
    right:           6px;
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    width:           22px;
    height:          22px;
    min-height:      0;
    padding:         0;
    border:          none;
    border-radius:   var(--dev-r-xs);
    background:      transparent;
    color:           var(--muted);
    cursor:          pointer;

    .icon { margin: 0; font-size: 11px; }
    &:hover { color: var(--body-text); }

    // A bigger target on a phone, its × where it was. Important, over the 44px floor in design/mobile.css.
    @media (max-width: 760px) {
      right:      1px;
      min-width:  32px !important;
      min-height: 32px !important;
    }
  }
}

// The browser draws a date's picker itself, and on the dark theme its light one is a black icon on a dark field.
body.theme-dark .ui-input__control[type='date'] { color-scheme: dark; }
</style>
