<script>
// Top-bar brand/product switcher trigger with a generous leading mark slot, semibold label, and optional chevron.
export default {
  name: 'UiBrandButton',

  props: {
    /** Product or brand label shown beside the icon. */
    label: {
      type:    String,
      default: '',
    },

    /** Whether the associated switcher menu is currently open. */
    open: {
      type:    Boolean,
      default: false,
    },

    /** Show the trailing disclosure chevron. */
    showChevron: {
      type:    Boolean,
      default: true,
    },
  },
};
</script>

<template>
  <button
    type="button"
    class="ui-brand-button"
    :class="{ 'ui-brand-button--open': open }"
    :aria-expanded="showChevron ? (open ? 'true' : 'false') : undefined"
    :aria-haspopup="showChevron ? 'true' : undefined"
  >
    <span
      v-if="$slots.icon"
      class="ui-brand-button__icon"
    >
      <slot name="icon" />
    </span>
    <span class="ui-brand-button__label">
      <slot>{{ label }}</slot>
    </span>
    <i
      v-if="showChevron"
      class="icon ui-brand-button__chevron"
      :class="open ? 'icon-chevron-up' : 'icon-chevron-down'"
      aria-hidden="true"
    />
  </button>
</template>

<style lang="scss" scoped>
.ui-brand-button {
  display:         inline-flex;
  align-items:     center;
  gap:             8px;
  padding:         var(--dev-space-2) 8px;
  border:          0;
  border-radius:   var(--dev-r-ctl);
  background:      transparent;
  color:           var(--header-btn-text, var(--body-text));
  font:            inherit;
  text-decoration: none;
  cursor:          pointer;
  transition:      background 0.12s ease, color 0.12s ease;

  &:hover,
  &--open {
    background: var(--nav-hover, var(--accent-btn));
    color:      var(--body-text);
  }

  &:focus-visible {
    outline:        2px solid var(--dev-accent);
    outline-offset: 1px;
  }

  &__icon {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    flex:            0 0 auto;
    width:           24px;
    height:          24px;
    font-size:       24px;
    line-height:     1;

    :deep(svg) {
      width:          24px;
      height:         24px;
      display:        block;
      vertical-align: middle;
    }
  }

  &__label {
    font-size:      16px;
    font-weight:    600;
    line-height:    1.2;
    letter-spacing: 0.01em;
    white-space:    nowrap;
  }

  &__chevron {
    font-size: 12px;
    color:     var(--muted);
  }
}
</style>
