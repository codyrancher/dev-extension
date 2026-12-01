<script>
// Multi-line text input on the token border and radius scale.
export default {
  name: 'UiTextarea',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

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
    v-clean-tooltip="title || undefined"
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
  // A control's boundary, 3:1 on what it sits on (WCAG 1.4.11); `--border` is a divider's.
  border:        1px solid var(--dev-control-border);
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

  // Dev's one ring (design/tokens.css), offset onto the page, and the field's edge in the accent. A borderless
  // one's ring is its container's (a composer's `focus-ring`). Important, because Rancher's
  // `TEXTAREA:focus:not(...):not(...):not(...)` outranks any class and sets `outline: none`.
  &:focus:not(.ui-textarea--borderless) {
    outline:        var(--dev-focus-ring) !important;
    outline-offset: var(--dev-focus-offset) !important;
    border-color:   var(--dev-accent) !important;
  }

  &:disabled {
    opacity: 0.55;
    cursor:  not-allowed;
  }

  // A box that `v-grow` (components/pr/grow.ts) is on grows with what is typed, where the browser
  // can, and can be made most of the viewport tall from its corner.
  &.ui-textarea--grows {
    field-sizing:  content;
    min-height:    64px;
    max-height:    70vh;
    // The corner control's lane, so it never sits on the text.
    padding-right: 30px;
  }

  &.ui-textarea--tall { min-height: 45vh; }
}

// The corner control `v-grow` lays over the box. The directive makes it, not this template, and
// copies the box's scope attribute onto it, so it is styled here beside the box it belongs to:
// without this it was drawn as Rancher draws a bare button, a 40px grey bar under every box.
.ui-textarea-grow {
  position:      absolute;
  z-index:       2;
  width:         20px;
  height:        20px;
  min-height:    0;
  padding:       0;
  margin:        0;
  // A control's edge (WCAG 1.4.11): it is a button over the box, not a mark in it.
  border:        1px solid var(--dev-control-border);
  border-radius: var(--dev-r-ctl);
  background:    var(--dev-card-bg, var(--body-bg));
  color:         var(--muted);
  font-size:     13px;
  line-height:   20px;
  text-align:    center;
  opacity:       0;
  transition:    opacity 0.15s, color 0.15s;
  cursor:        pointer;

  &:hover,
  &:focus-visible { opacity: 1; color: var(--dev-accent); }
}

.ui-textarea:hover + .ui-textarea-grow,
.ui-textarea:focus + .ui-textarea-grow,
.ui-textarea--tall + .ui-textarea-grow { opacity: 1; }

@media (pointer: coarse) {
  // No hover on a touch screen: the control is always there to be tapped.
  .ui-textarea-grow { opacity: 1; }
}

@media (max-width: 760px) {
  // A phone's targets are 44px (design/mobile.css), which laid over the box covered the text: here it
  // is a control of its own under the box, at its right, and the box keeps its whole width.
  .ui-textarea.ui-textarea--grows { padding-right: var(--dev-space-3); }

  .ui-textarea-grow {
    position:    static;
    display:     block;
    // Right-aligned in a column of either kind: a flex column or a plain block.
    margin-left: auto;
    width:       44px;
    opacity:     1;
  }
}
</style>
