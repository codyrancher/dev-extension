<script>
// Semantic heading h1-h6 with consistent type scale and tone.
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
  },

  computed: {
    tag() {
      return `h${ Number(this.level) }`;
    },
  },
};
</script>

<template>
  <component
    :is="tag"
    class="ui-heading"
    :class="[`ui-heading--h${ level }`, `ui-heading--tone-${ tone }`]"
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
  &--h3 { font-size: 14px; }
  &--h4 { font-size: 13px; }
  &--h5 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
  &--h6 { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; }

  &--tone-default { color: var(--body-text); }
  &--tone-muted   { color: var(--muted); }
  &--tone-accent  { color: var(--dev-accent); }
}
</style>
