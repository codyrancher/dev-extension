<script>
// Multi-line text input on the token border and radius scale.
export default {
  name: 'UiTextarea',

  props: {
    modelValue: {
      type:    String,
      default: '',
    },

    placeholder: {
      type:    String,
      default: '',
    },

    rows: {
      type:    [Number, String],
      default: 4,
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    ariaLabel: {
      type:    String,
      default: '',
    },

    mono: {
      type:    Boolean,
      default: false,
    },

    fill: {
      type:    Boolean,
      default: false,
    },

    /** Borderless auto-growing input for composite bordered containers (e.g. chat composers). */
    borderless: {
      type:    Boolean,
      default: false,
    },

    /** Constrain to a single compact line (30px height, no overflow). */
    singleLine: {
      type:    Boolean,
      default: false,
    },

    spellcheck: {
      type:    Boolean,
      default: true,
    },
  },

  emits: ['update:modelValue'],

  methods: {
    focus(opts) {
      this.$el?.focus?.(opts);
    },
  },
};
</script>

<template>
  <textarea
    class="ui-textarea"
    :class="{
      'ui-textarea--mono':       mono,
      'ui-textarea--fill':       fill,
      'ui-textarea--borderless': borderless,
      'ui-textarea--single':     singleLine,
    }"
    :value="modelValue"
    :placeholder="placeholder"
    :rows="rows"
    :disabled="disabled"
    :spellcheck="spellcheck"
    :aria-label="ariaLabel || placeholder || undefined"
    @input="$emit('update:modelValue', $event.target.value)"
  />
</template>

<style lang="scss" scoped>
.ui-textarea {
  width:         100%;
  padding:       var(--dev-space-2) var(--dev-space-3);
  border:        1px solid var(--border);
  border-radius: var(--dev-r-ctl);
  background:    var(--input-bg, var(--body-bg));
  color:         var(--body-text);
  font-family:   inherit;
  font-size:     13px;
  line-height:   1.45;
  resize:        vertical;
  box-sizing:    border-box;

  &--mono {
    font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size:   12px;
    line-height: 1.5;
  }

  &--fill {
    flex:       1 1 auto;
    min-height: 0;
    resize:     none;
  }

  &--borderless {
    flex:       0 0 auto;
    padding:    9px 11px 4px;
    min-height: calc(1.45em + 13px);
    max-height: calc(4.35em + 13px);
    border:     0;
    border-radius: 0;
    background: transparent;
    resize:     none;
    overflow-y: auto;
    position:   relative;
    z-index:    0;

    &:focus {
      outline:      none;
      border-color: transparent;
    }
  }

  &--single {
    min-height: 30px;
    max-height: 30px;
    padding:    4px var(--dev-space-2);
    overflow:   hidden;
  }

  &:focus {
    outline:      none;
    border-color: var(--dev-accent);
  }

  &:disabled {
    opacity: 0.55;
    cursor:  not-allowed;
  }
}
</style>
