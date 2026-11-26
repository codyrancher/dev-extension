<script>
// Content that stays at the top of its scroller while what it heads scrolls past under it.
//
// A file's header in a long diff, a section's title in a long list: the thing that says what you
// are reading should still be there when you are half way down it. It has a background of its
// own, so what scrolls under it does not show through, and a hairline under it when `rule` is set.
export default {
  name: 'Sticky',

  props: {
    /** The surface behind it, as Box's tones. */
    tone: {
      type:      String,
      default:   'surface',
      validator: (v) => ['surface', 'raised', 'sunk'].includes(v),
    },

    /** A hairline under it. */
    rule: {
      type:    Boolean,
      default: false,
    },

    /** Rounded top corners, to sit inside a card with a radius. */
    rounded: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <div
    class="ui-sticky"
    :class="[`ui-sticky--${ tone }`, { 'ui-sticky--rule': rule, 'ui-sticky--rounded': rounded }]"
  >
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.ui-sticky {
  position: sticky;
  top:      0;
  z-index:  2;

  &--surface { background: var(--body-bg); }
  // Opaque versions of Box's tones: a translucent header lets the code under it show through.
  &--raised  { background: color-mix(in srgb, var(--body-text) 4%, var(--body-bg)); }
  &--sunk    { background: var(--sortable-table-header-bg, var(--body-bg)); }

  &--rule { border-bottom: 1px solid var(--border); }

  &--rounded { border-radius: var(--dev-card-radius) var(--dev-card-radius) 0 0; }
}
</style>
