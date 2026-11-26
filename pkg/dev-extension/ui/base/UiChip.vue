<script>
// Selectable chip / pill button or link (for file pickers, filter toggles, tag lists, swatches, and compact toolbar controls).
export default {
  name: 'UiChip',

  props: {
    selected: {
      type:    Boolean,
      default: false,
    },

    tone: {
      type:      String,
      default:   'default',
      validator: (v) => ['default', 'accent', 'attention', 'done', 'error'].includes(v),
    },

    size: {
      type:      String,
      default:   'sm',
      validator: (v) => ['xs', 'sm', 'md'].includes(v),
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    title: {
      type:    String,
      default: '',
    },

    /** Optional custom CSS tint color (e.g. user-chosen label color). */
    color: {
      type:    String,
      default: '',
    },

    /** Subtle borderless chip style for inline strips and quiet toolbar controls. */
    subtle: {
      type:    Boolean,
      default: false,
    },

    /** Compact square icon/glyph button geometry. */
    square: {
      type:    Boolean,
      default: false,
    },

    /** Solid accent-filled primary action chip (e.g. compact send button). */
    solid: {
      type:    Boolean,
      default: false,
    },

    /** Circular color swatch button (uses `color` as fill). */
    swatch: {
      type:    Boolean,
      default: false,
    },

    /** Compact square icon-only toolbar button geometry. */
    iconOnly: {
      type:    Boolean,
      default: false,
    },

    /** Optional URL: renders an <a> link chip instead of a <button>. */
    href: {
      type:    String,
      default: '',
    },

    /** Open `href` in a new tab with rel="noopener noreferrer". */
    external: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <a
    v-if="href"
    class="ui-chip"
    :class="[
      `ui-chip--${ size }`,
      `ui-chip--tone-${ tone }`,
      {
        'ui-chip--selected':  selected,
        'ui-chip--tinted':    !!color && !swatch,
        'ui-chip--subtle':    subtle,
        'ui-chip--square':    square,
        'ui-chip--solid':     solid,
        'ui-chip--swatch':    swatch,
        'ui-chip--icon-only': iconOnly,
      },
    ]"
    :style="color ? { '--ui-chip-tint': color } : undefined"
    :href="href"
    :target="external ? '_blank' : undefined"
    :rel="external ? 'noopener noreferrer' : undefined"
    :title="title || undefined"
  >
    <slot />
  </a>
  <button
    v-else
    type="button"
    class="ui-chip"
    :class="[
      `ui-chip--${ size }`,
      `ui-chip--tone-${ tone }`,
      {
        'ui-chip--selected':  selected,
        'ui-chip--tinted':    !!color && !swatch,
        'ui-chip--subtle':    subtle,
        'ui-chip--square':    square,
        'ui-chip--solid':     solid,
        'ui-chip--swatch':    swatch,
        'ui-chip--icon-only': iconOnly,
      },
    ]"
    :style="color ? { '--ui-chip-tint': color } : undefined"
    :disabled="disabled"
    :title="title || undefined"
  >
    <slot />
  </button>
</template>

<style lang="scss" scoped>
.ui-chip {
  display:         inline-flex;
  align-items:     center;
  gap:             var(--dev-space-1);
  min-height:      0;
  border:          1px solid var(--border);
  border-radius:   var(--dev-r-ctl);
  background:      transparent;
  color:           var(--body-text);
  font-weight:     500;
  line-height:     1.3;
  white-space:     nowrap;
  text-decoration: none;
  cursor:          pointer;

  &--xs { font-size: 11px; padding: 2px 7px; }
  &--sm { font-size: 12px; padding: 4px 10px; }
  &--md { font-size: 13px; padding: 6px 12px; }

  &--tone-attention { border-color: var(--status-attention); color: var(--status-attention); }
  &--tone-accent    { border-color: var(--dev-accent); color: var(--dev-accent); }
  &--tone-done      { border-color: var(--status-done); color: var(--status-done); }
  &--tone-error     { border-color: var(--status-error); color: var(--status-error); }

  &:hover:not(:disabled) {
    background: var(--default-hover-bg, var(--sortable-table-header-bg));
  }

  &--selected {
    background:   color-mix(in srgb, var(--dev-accent) 16%, transparent);
    border-color: var(--dev-accent);
    color:        var(--dev-accent);
    font-weight:  600;
  }

  &--tinted {
    background:   color-mix(in srgb, var(--ui-chip-tint) 16%, transparent);
    border-color: color-mix(in srgb, var(--ui-chip-tint) 55%, var(--border));
    color:        color-mix(in srgb, var(--ui-chip-tint) 75%, var(--body-text));
  }

  &--subtle {
    border-color: transparent;
    background:   transparent;
    color:        var(--muted);

    &:hover:not(:disabled) {
      background: var(--nav-hover, var(--accent-btn));
      color:      var(--body-text);
    }

    &.ui-chip--selected {
      border-color: transparent;
      background:   color-mix(in srgb, var(--dev-accent) 12%, transparent);
      color:        var(--dev-accent);
    }
  }

  &--square,
  &--icon-only {
    justify-content: center;
    width:           28px;
    height:          28px;
    padding:         0;
    font-size:       14px;
  }

  &--swatch {
    justify-content: center;
    width:           24px;
    height:          24px;
    padding:         0;
    border-radius:   999px;
    border:          2px solid transparent;
    background:      var(--ui-chip-tint, var(--dev-accent));

    &.ui-chip--selected {
      border-color: var(--body-text);
      background:   var(--ui-chip-tint, var(--dev-accent));
    }
  }

  &--solid {
    border-color: transparent;
    background:   var(--dev-accent);
    color:        var(--dev-on-accent, var(--body-bg));

    &:hover:not(:disabled) {
      background: color-mix(in srgb, var(--dev-accent) 88%, var(--body-text));
    }

    &:disabled {
      border-color: var(--border);
      background:   color-mix(in srgb, var(--body-text) 8%, transparent);
      color:        var(--muted);
      opacity:      0.65;
    }
  }

  &:disabled {
    opacity: 0.5;
    cursor:  not-allowed;
  }
}
</style>
