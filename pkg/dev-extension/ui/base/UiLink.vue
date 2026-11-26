<script>
// Router or external hyperlink primitive.
export default {
  name: 'UiLink',

  props: {
    to: {
      type:    [String, Object],
      default: null,
    },

    href: {
      type:    String,
      default: '',
    },

    external: {
      type:    Boolean,
      default: false,
    },

    tone: {
      type:      String,
      default:   'accent',
      validator: (v) => ['accent', 'default', 'muted'].includes(v),
    },
  },
};
</script>

<template>
  <router-link
    v-if="to"
    :to="to"
    class="ui-link"
    :class="`ui-link--tone-${ tone }`"
  >
    <slot />
  </router-link>
  <a
    v-else
    :href="href"
    :target="external ? '_blank' : undefined"
    :rel="external ? 'noopener noreferrer' : undefined"
    class="ui-link"
    :class="`ui-link--tone-${ tone }`"
  >
    <slot />
  </a>
</template>

<style lang="scss" scoped>
.ui-link {
  text-decoration: none;
  cursor:          pointer;

  &:hover,
  &:focus-visible { text-decoration: underline; }

  &--tone-accent  { color: var(--dev-accent); }
  &--tone-default { color: var(--body-text); }
  &--tone-muted   { color: var(--muted); }
}
</style>
