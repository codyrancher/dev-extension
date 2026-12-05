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

    /**
     * A categorical hue (`--dev-hue-*`): tinted as `color` is, from a token. A filter chip of a kind of row, on,
     * matching the rows' icons; off, leave it empty and the chip is plain.
     */
    hue: {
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

    /** A filter that is on or off (the Workspaces page's Running): `selected` is said as `aria-pressed`, not only drawn. */
    toggle: {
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
        'ui-chip--tinted':    !!(color || hue) && !swatch,
        'ui-chip--subtle':    subtle,
        'ui-chip--square':    square,
        'ui-chip--solid':     solid,
        'ui-chip--swatch':    swatch,
        'ui-chip--icon-only': iconOnly,
      },
    ]"
    :style="color || hue ? { '--ui-chip-tint': color || `var(--dev-hue-${ hue })` } : undefined"
    :href="href"
    :target="external ? '_blank' : undefined"
    :rel="external ? 'noopener noreferrer' : undefined"
    v-clean-tooltip="title || undefined"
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
        'ui-chip--tinted':    !!(color || hue) && !swatch,
        'ui-chip--subtle':    subtle,
        'ui-chip--square':    square,
        'ui-chip--solid':     solid,
        'ui-chip--swatch':    swatch,
        'ui-chip--icon-only': iconOnly,
      },
    ]"
    :style="color || hue ? { '--ui-chip-tint': color || `var(--dev-hue-${ hue })` } : undefined"
    :disabled="disabled"
    :aria-pressed="toggle ? String(selected) : undefined"
    v-clean-tooltip="title || undefined"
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
  // A control's boundary, 3:1 on what it sits on (WCAG 1.4.11); `--border` is a divider's.
  border:          1px solid var(--dev-control-border);
  border-radius:   var(--dev-r-ctl);
  background:      transparent;
  color:           var(--body-text);
  font-weight:     500;
  line-height:     1.3;
  white-space:     nowrap;
  text-decoration: none;
  cursor:          pointer;

  // ── workspace design ── no chip under 24 tall (WCAG 2.5.8): xs 11/14 and sm 12/16, both 24.
  &--xs { font-size: 11px; padding: 0 7px; min-height: 24px; }
  &--sm { font-size: 12px; line-height: 16px; padding: 3px 10px; min-height: 24px; }
  // Words set inside a chip take its line, so a chip of UiTexts is as tall as a chip of plain words.
  &--xs :deep(.ui-text),
  &--sm :deep(.ui-text) { line-height: inherit; }
  &--md { font-size: 13px; padding: 6px 12px; }

  &--tone-attention { border-color: var(--status-attention); color: var(--status-attention); }
  &--tone-accent    { border-color: var(--dev-accent); color: var(--dev-accent); }
  &--tone-done      { border-color: var(--status-done); color: var(--status-done); }
  &--tone-error     { border-color: var(--status-error); color: var(--status-error); }

  // A hover tint only where there is a pointer to hover: on a touch screen a tapped chip kept it and read as chosen
  // (Snooze's reasons on a phone, the design review, 2026-12-03).
  @media (hover: hover) {
    &:hover:not(:disabled) {
      background: var(--default-hover-bg, var(--sortable-table-header-bg));
    }
  }

  // Selected: the selected tint, opaque, with an accent edge (design/tokens.css). A quieter word inside it
  // (a count) takes the secondary tier: muted text is 4.2:1 on dark's selected tint.
  &--selected {
    --muted:      var(--dev-text-secondary);
    background:   var(--dev-tint-selected);
    border-color: var(--dev-accent);
    color:        var(--dev-accent);
    font-weight:  600;
  }

  &--tinted {
    background:   color-mix(in srgb, var(--ui-chip-tint) 16%, transparent);
    // Whatever color was chosen, its words at 4.5:1 and its edge at 3:1, per theme (design/tokens.css).
    border-color: color-mix(in srgb, var(--ui-chip-tint) var(--dev-tint-edge), var(--dev-control-border));
    color:        color-mix(in srgb, var(--ui-chip-tint), var(--body-text) var(--dev-tint-ink-mix));
  }

  &--subtle {
    border-color: transparent;
    background:   transparent;
    color:        var(--muted);

    @media (hover: hover) {
      &:hover:not(:disabled) {
        background: var(--nav-hover, var(--accent-btn));
        color:      var(--body-text);
      }
    }

    &.ui-chip--selected {
      border-color: transparent;
      background:   var(--dev-tint-selected);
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

    @media (hover: hover) {
      &:hover:not(:disabled) {
        background: color-mix(in srgb, var(--dev-accent) 88%, var(--body-text));
      }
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
