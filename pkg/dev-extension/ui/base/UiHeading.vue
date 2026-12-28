<script>
// Semantic heading h1-h6 with consistent type scale and tone.
//
// `focusTarget`: the heading a panel or dialog puts focus on when it opens, so a screen reader starts there. Focus put
// there by a script draws a ring only when the caller says the person came by keyboard (`focus({ ring: true })`), never
// on the browser's guess: after a mouse press the guess can still draw one.
export default {
  name: 'UiHeading',

  props: {
    level: {
      type:      [Number, String],
      default:   2,
      validator: (v) => [1, 2, 3, 4, 5, 6].includes(Number(v)),
    },

    tone: {
      type:      String,
      default:   'default',
      validator: (v) => ['default', 'muted', 'accent'].includes(v),
    },

    focusTarget: {
      type:    Boolean,
      default: false,
    },
  },

  data() {
    return { ring: false };
  },

  computed: {
    tag() {
      return `h${ Number(this.level) }`;
    },
  },

  methods: {
    /** Focus it; `ring` when the person got here by keyboard. Answers whether it now has focus. */
    focus({ ring = false } = {}) {
      this.ring = ring;
      this.$el?.focus?.({ preventScroll: true });

      return document.activeElement === this.$el;
    },
  },
};
</script>

<template>
  <component
    :is="tag"
    class="ui-heading"
    :class="[`ui-heading--h${ level }`, `ui-heading--tone-${ tone }`, { 'ui-heading--target': focusTarget, 'ui-heading--ring': focusTarget && ring }]"
    :tabindex="focusTarget ? -1 : undefined"
    @blur="ring = false"
  >
    <slot />
  </component>
</template>

<style lang="scss" scoped>
.ui-heading {
  margin:      0;
  font-weight: 600;
  line-height: 1.3;

  &--h1 { font-size: 20px; }
  &--h2 { font-size: 16px; }
  &--h3 { font-size: var(--dev-h3); line-height: var(--dev-h3-lh); }
  &--h4 { font-size: 13px; }
  &--h5 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
  &--h6 { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; }

  &--tone-default { color: var(--body-text); }
  &--tone-muted   { color: var(--muted); }
  &--tone-accent  { color: var(--dev-accent); }

  // As GitHub draws code in a title: a little smaller than its words, whatever their size.
  :deep(.ui-code--inline) { font-size: .85em; }

  &--target:focus,
  &--target:focus-visible { outline: none; }

  &--ring:focus,
  &--ring:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: var(--dev-focus-offset);
    border-radius:  var(--dev-r-xs);
  }
}
</style>
