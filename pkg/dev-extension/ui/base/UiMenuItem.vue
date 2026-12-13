<script>
// Compact, full-width, left-aligned menu or picker row for floating popovers and command lists.
export default {
  name: 'UiMenuItem',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    to: {
      type:    [String, Object],
      default: null,
    },

    selected: {
      type:    Boolean,
      default: false,
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    /**
     * Something not yet seen, as a nav row's `pulse` shows it: the row's words in the accent, and a tint and halo
     * breathing behind them every 2.4s, never dimming them; steady under reduced motion. Pair it with an
     * accessible label that says why.
     */
    pulse: {
      type:    Boolean,
      default: false,
    },

    /** Semantic color for the leading icon (`'' | 'error' | 'attention' | 'accent'`), preserved even while `pulse` is active. */
    iconTone: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'error', 'attention', 'accent'].includes(v),
    },
  },

  computed: {
    tag() {
      return this.to ? 'router-link' : 'button';
    },
  },
};
</script>

<template>
  <component
    v-clean-tooltip="title || undefined"
    :is="tag"
    :to="to || undefined"
    :type="tag === 'button' ? 'button' : undefined"
    class="ui-menu-item"
    :class="[{ 'ui-menu-item--selected': selected, 'ui-menu-item--pulse': pulse }, iconTone ? `ui-menu-item--icon-${ iconTone }` : '']"
    :data-selected="selected ? 'true' : undefined"
    :data-icon-tone="iconTone || undefined"
    :disabled="tag === 'button' ? disabled : undefined"
  >
    <span
      v-if="$slots.icon"
      class="ui-menu-item__icon"
    >
      <slot name="icon" />
    </span>
    <span class="ui-menu-item__content">
      <slot />
    </span>
    <span
      v-if="$slots.trail"
      class="ui-menu-item__trail"
    >
      <slot name="trail" />
    </span>
  </component>
</template>

<style lang="scss" scoped>
.ui-menu-item {
  display:         flex;
  align-items:     center;
  gap:             8px;
  width:           100%;
  min-width:       0;
  min-height:      30px;
  margin:          0;
  padding:         5px var(--dev-space-4);
  border:          0;
  border-radius:   var(--dev-r-xs);
  background:      transparent;
  color:           var(--body-text);
  font-size:       13px;
  font-family:     inherit;
  line-height:     1.35;
  text-align:      left;
  text-decoration: none;
  box-shadow:      none;
  box-sizing:      border-box;
  cursor:          pointer;

  // The ring inside the row: a menu's list scrolls and clips what crosses its edge (as a nav row's does).
  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: -2px;
  }

  &__icon {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    flex:            0 0 16px;
    width:           16px;
    height:          16px;
    font-size:       15px;
    line-height:     1;

    :deep(svg) {
      width:   16px;
      height:  16px;
      display: block;
    }
  }

  &__content {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-2);
    flex:        1 1 auto;
    min-width:   0;
  }

  &__trail {
    display:     inline-flex;
    align-items: center;
    flex:        0 0 auto;
    margin-left: auto;
  }

  &:hover:not(:disabled),
  &--selected {
    background: var(--nav-hover, var(--accent-btn));
    color:      var(--body-text);
  }

  &--selected {
    color: var(--dev-accent);
  }

  &:disabled {
    opacity: 0.5;
    cursor:  default;
  }

  // Not yet seen: a resting tint with the tint and halo breathing over it (`dev-unseen`, design/tokens.css),
  // and the row's words in the accent at full opacity, as a nav row's are.
  &--pulse {
    background-color: color-mix(in srgb, var(--dev-accent) 8%, transparent);
    animation:        dev-unseen 2.4s ease-in-out var(--dev-unseen-cycles);
  }

  &--pulse &__icon,
  &--pulse &__content {
    color:       var(--dev-accent);
    font-weight: 600;
  }

  // An icon inside a pulsing row takes the row's accent rather than its own muted tone.
  &--pulse &__icon :deep(.icon) {
    color: var(--dev-accent);
  }

  // Explicit icon tone overrides the pulsing accent so failing rows (H4) keep `--status-error` with body ink.
  &--icon-error &__icon,
  &--icon-error &__icon :deep(.icon),
  &--pulse.ui-menu-item--icon-error &__icon,
  &--pulse.ui-menu-item--icon-error &__icon :deep(.icon) {
    color: var(--status-error);
  }

  &--pulse.ui-menu-item--icon-error &__content {
    color: var(--body-text);
  }

  &--icon-attention &__icon,
  &--icon-attention &__icon :deep(.icon),
  &--pulse.ui-menu-item--icon-attention &__icon,
  &--pulse.ui-menu-item--icon-attention &__icon :deep(.icon) {
    color: var(--status-attention);
  }

  &--icon-accent &__icon,
  &--icon-accent &__icon :deep(.icon) {
    color: var(--dev-accent);
  }
}

// Under reduced motion: the resting tint, still.
@media (prefers-reduced-motion: reduce) {
  .ui-menu-item--pulse {
    animation: none;
  }
}
</style>
