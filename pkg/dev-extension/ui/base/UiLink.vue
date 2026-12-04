<script>
// Router or external hyperlink primitive.
export default {
  name: 'UiLink',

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

    /**
     * A thumb's target on a phone: at 760px and under, 44 tall around its words, which stay centered in their line.
     * For a link that sits among 44px controls (a reviewer's name beside their Re-request), not for one in prose.
     */
    touch: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <router-link
    v-clean-tooltip="title || undefined"
    v-if="to"
    :to="to"
    class="ui-link"
    :class="[`ui-link--tone-${ tone }`, { 'ui-link--touch': touch }]"
  >
    <slot />
  </router-link>
  <a
    v-clean-tooltip="title || undefined"
    v-else
    :href="href"
    :target="external ? '_blank' : undefined"
    :rel="external ? 'noopener noreferrer' : undefined"
    class="ui-link"
    :class="[`ui-link--tone-${ tone }`, { 'ui-link--touch': touch }]"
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

@media (max-width: 760px) {
  .ui-link--touch {
    display:     inline-flex;
    align-items: center;
    min-height:  44px;
  }

  // The touch-target backstop (design/mobile.css) gives a link with a tooltip 44px of height. Where the link is a box,
  // as a flex item beside 44px buttons (a Tools card's image name beside "API"), its words stay in the middle of that
  // height rather than at its top, 13px above the title (lap 4's N2). A link in a sentence is no box, and is untouched.
  .ui-link { align-content: center; }
}
</style>
