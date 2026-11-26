<script>
// Accessible square icon-only button, or a link drawn as one (`to` in the app, `href` out of it).
export default {
  name: 'UiIconButton',

  props: {
    icon: {
      type:    String,
      default: '',
    },

    ariaLabel: {
      type:     String,
      required: true,
    },

    to: {
      type:    [String, Object],
      default: null,
    },

    /** An address outside the app, opened in a new tab. */
    href: {
      type:    String,
      default: '',
    },

    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['sm', 'md', 'lg'].includes(v),
    },

    tone: {
      type:      String,
      default:   'muted',
      validator: (v) => ['muted', 'default', 'accent', 'error'].includes(v),
    },

    active: {
      type:    Boolean,
      default: false,
    },

    /**
     * At the end of a row of content: the first and last of a run of these reach past their box by
     * the glyph's inset, so the glyphs line up with the text above and below rather than sitting in.
     */
    bleed: {
      type:    Boolean,
      default: false,
    },

    disabled: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    tag() {
      return this.to ? 'router-link' : this.href ? 'a' : 'button';
    },
  },
};
</script>

<template>
  <component
    :is="tag"
    :to="to || undefined"
    :href="tag === 'a' ? href : undefined"
    :target="tag === 'a' ? '_blank' : undefined"
    :rel="tag === 'a' ? 'noopener noreferrer' : undefined"
    :type="tag === 'button' ? 'button' : undefined"
    class="ui-icon-btn"
    :class="[`ui-icon-btn--${ size }`, `ui-icon-btn--tone-${ tone }`, { 'ui-icon-btn--active': active, 'ui-icon-btn--bleed': bleed }]"
    :aria-label="ariaLabel"
    :title="ariaLabel"
    :disabled="tag === 'button' ? disabled : undefined"
  >
    <i
      v-if="icon"
      :class="`icon ${ icon }`"
    />
    <slot v-else />
  </component>
</template>

<style lang="scss" scoped>
.ui-icon-btn {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  min-height:      0;
  padding:         0;
  border:          none;
  border-radius:   var(--dev-r-ctl);
  background:      transparent;
  text-decoration: none;
  cursor:          pointer;
  flex:            0 0 auto;
  transition:      background 0.12s ease, color 0.12s ease;

  .icon { margin: 0; }
  :deep(svg) {
    width:   1em;
    height:  1em;
    display: block;
  }

  &--sm { width: 22px; height: 22px; font-size: 12px; .icon { font-size: 12px; } --ui-icon-btn-inset: 5px; }
  &--md { width: 28px; height: 28px; font-size: 14px; .icon { font-size: 14px; } --ui-icon-btn-inset: 7px; }
  &--lg { width: 34px; height: 34px; font-size: 16px; .icon { font-size: 16px; } --ui-icon-btn-inset: 9px; }

  &--bleed:first-child { margin-left: calc(-1 * var(--ui-icon-btn-inset)); }
  &--bleed:last-child  { margin-right: calc(-1 * var(--ui-icon-btn-inset)); }

  &--tone-muted   { color: var(--muted); }
  &--tone-default { color: var(--body-text); }
  &--tone-accent  { color: var(--dev-accent); }
  &--tone-error   { color: var(--status-error); }

  &--active {
    background: var(--nav-hover, var(--accent-btn));
    color:      var(--dev-accent);
  }

  &:hover:not(:disabled),
  &:focus-visible:not(:disabled) {
    background: var(--nav-hover, var(--accent-btn));
  }

  &--tone-muted:hover:not(:disabled),
  &--tone-muted:focus-visible:not(:disabled) {
    color: var(--body-text);
  }

  &--active:hover:not(:disabled) {
    color: var(--dev-accent);
  }

  &:disabled {
    opacity: 0.45;
    cursor:  not-allowed;
  }
}
</style>
