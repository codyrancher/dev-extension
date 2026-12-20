<script>
// Accessible square icon-only button, or a link drawn as one (`to` in the app, `href` out of it).
export default {
  name: 'UiIconButton',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    icon: {
      type:    String,
      default: '',
    },

    ariaLabel: {
      type:     String,
      required: true,
    },

    /**
     * Words after the glyph, at `size="bar"` on a desktop ("Ask Dev"); under 760px they are dropped and the control
     * is the glyph alone, named by `ariaLabel`.
     */
    label: {
      type:    String,
      default: '',
    },

    /** The hover text when it says more than the name (a keyboard chord); the name otherwise. */
    hint: {
      type:    String,
      default: '',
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

    /** `bar`: a control in a page's top bar, 34px on a desktop and a 44px touch target on a phone. */
    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['sm', 'md', 'lg', 'bar'].includes(v),
    },

    /** A small count on the button's corner, inside its target: '' or 0 draws none. Say the count in `ariaLabel` too. */
    badge: {
      type:    [String, Number],
      default: '',
    },

    /**
     * The badge's tone: `error` when something is broken, `attention` for something to do, `neutral` for news only.
     * Its text, not its color, is the count.
     */
    badgeTone: {
      type:      String,
      default:   'attention',
      validator: (v) => ['error', 'attention', 'accent', 'neutral'].includes(v),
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

    /**
     * Something not yet seen (the bell while a notification is unseen, nextup-cards-v3.md §4.3): the button breathes,
     * an accent tint and a 3px halo every 2.4s (`dev-unseen-bar`), and its glyph is in the accent, so the state is more
     * than a tint. Hovered or focused it rests in its normal state; under reduced motion it is a still tint with a 1px
     * accent edge. Say why in `ariaLabel`.
     */
    pulse: {
      type:    Boolean,
      default: false,
    },

    /**
     * At `size="bar"` a pulse is still, as the bar's buttons have no box, unless the button asks to breathe there as
     * the Workbench menu button (UiBrandButton) does: the bell, the Assistant and a phone's ☰, each while what it opens
     * holds something unseen (the person, 2026-12-20).
     */
    barPulse: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    tag() {
      return this.to ? 'router-link' : this.href ? 'a' : 'button';
    },
  },

  methods: {
    /**
     * The hover text, or none while what the button opens is open (`aria-expanded`): the bell's tooltip was drawn over
     * the first line of its own panel (the fresh-install test, L3). Read from the attributes on each render, which
     * `$attrs` is not reactive enough to cache.
     */
    tip() {
      const expanded = this.$attrs['aria-expanded'];

      return expanded === true || expanded === 'true' ? '' : (this.hint || this.title || this.ariaLabel);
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
    :class="[`ui-icon-btn--${ size }`, `ui-icon-btn--tone-${ tone }`, { 'ui-icon-btn--active': active, 'ui-icon-btn--bleed': bleed, 'ui-icon-btn--pulse': pulse, 'ui-icon-btn--bar-pulse': barPulse, 'ui-icon-btn--labeled': !!label }]"
    :aria-label="ariaLabel || (label ? undefined : title || undefined)"
    v-clean-tooltip="tip()"
    :disabled="tag === 'button' ? disabled : undefined"
  >
    <i
      v-if="icon"
      :class="`icon ${ icon }`"
    />
    <slot v-else />
    <span
      v-if="label"
      class="ui-icon-btn__label"
      aria-hidden="true"
    >{{ label }}</span>
    <span
      v-if="badge !== '' && badge !== 0"
      class="ui-icon-btn__badge"
      :class="`ui-icon-btn__badge--${ badgeTone }`"
      aria-hidden="true"
    >{{ badge }}</span>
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

  // ── workspace design ── 24, the smallest target WCAG 2.2 allows (2.5.8); it was 22.
  &--sm { width: 24px; height: 24px; font-size: 12px; .icon { font-size: 12px; } --ui-icon-btn-inset: 6px; }
  &--md { width: 28px; height: 28px; font-size: 14px; .icon { font-size: 14px; } --ui-icon-btn-inset: 7px; }
  &--lg { width: 34px; height: 34px; font-size: 16px; .icon { font-size: 16px; } --ui-icon-btn-inset: 9px; }
  &--bar { width: 34px; height: 34px; font-size: 18px; .icon { font-size: 18px; } --ui-icon-btn-inset: 8px; }

  @media (max-width: 760px) {
    &--bar { width: 44px; height: 44px; }
  }

  // A glyph and its words on a desktop (Ask Dev): matches the bell beside it, with no border or button box; hidden on a phone.
  &--labeled.ui-icon-btn--bar {
    width:   auto;
    height:  34px;
    padding: 0 10px;
    gap:     6px;
  }

  &__label {
    font-size:   var(--dev-font-md, 14px);
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
  }

  @media (max-width: 760px) {
    &--labeled.ui-icon-btn--bar { display: none; }
    &__label { display: none; }
  }

  position: relative;

  &__badge {
    position:      absolute;
    top:           1px;
    right:         1px;
    min-width:     16px;
    height:        16px;
    padding:       0 4px;
    border-radius: 8px;
    font-size:     var(--dev-font-xs);
    font-weight:   700;
    line-height:   var(--dev-font-xs-lh);
    text-align:    center;
    box-sizing:    border-box;
    pointer-events: none;

    &--error     { background: var(--dev-badge-error-bg); color: var(--dev-badge-error-text); }
    &--attention { background: var(--dev-badge-attention-bg); color: var(--dev-badge-attention-text); }
    &--accent    { background: var(--dev-accent); color: var(--dev-on-accent); }
    &--neutral   { background: var(--dev-badge-neutral-bg); color: var(--dev-badge-neutral-text); }
  }

  &--bleed:first-child { margin-left: calc(-1 * var(--ui-icon-btn-inset)); }
  &--bleed:last-child  { margin-right: calc(-1 * var(--ui-icon-btn-inset)); }

  &--tone-muted   { color: var(--muted); }
  &--tone-default { color: var(--body-text); }
  &--tone-accent  { color: var(--dev-accent); }
  &--tone-error   { color: var(--status-error); }

  &--active:not(.ui-icon-btn--bar) {
    color: var(--dev-accent);
  }

  // Nothing is drawn behind a bar button, except the breathing tint of a pulse it asks for (`barPulse`).
  &--bar:not(.ui-icon-btn--bar-pulse) {
    background: transparent !important;
  }

  &:hover:not(:disabled):not(.ui-icon-btn--bar),
  &:focus-visible:not(:disabled):not(.ui-icon-btn--bar) {
    background: var(--nav-hover, var(--accent-btn));
  }

  &--bar:hover:not(:disabled),
  &--bar:focus-visible:not(:disabled) {
    background: transparent;
  }

  &--tone-muted:hover:not(:disabled),
  &--tone-muted:focus-visible:not(:disabled) {
    color: var(--body-text);
  }

  &--active:not(.ui-icon-btn--bar):hover:not(:disabled) {
    color: var(--dev-accent);
  }

  &:disabled {
    opacity: 0.45;
    cursor:  not-allowed;
  }

  // Unseen: the accent glyph (5.15:1 or more in every frame) on the breathing tint; the badge is unchanged.
  &--pulse:not(:disabled) {
    color:     var(--dev-accent);
    animation: dev-unseen-bar 2.4s ease-in-out var(--dev-unseen-cycles);
  }

  &--bar.ui-icon-btn--pulse:not(:disabled):not(.ui-icon-btn--bar-pulse) {
    color:     var(--muted);
    animation: none;
  }

  // Hovered, focused or pressed open, it is the control in its normal state.
  &--pulse:hover:not(:disabled),
  &--pulse:focus-visible:not(:disabled),
  &--pulse[aria-expanded="true"] {
    animation: none;
  }

  &--pulse.ui-icon-btn--tone-muted:hover:not(:disabled),
  &--pulse.ui-icon-btn--tone-muted:focus-visible:not(:disabled) {
    color: var(--body-text);
  }
}

@media (prefers-reduced-motion: reduce) {
  // Still, and still visible: the 14% tint and a 1px accent edge inside the box, never mistaken for the focus ring.
  .ui-icon-btn--pulse:not(:disabled) {
    animation:        none;
    background-color: color-mix(in srgb, var(--dev-accent) 14%, transparent);
    box-shadow:       inset 0 0 0 1px var(--dev-accent);
  }

  .ui-icon-btn--pulse:hover:not(:disabled),
  .ui-icon-btn--pulse:focus-visible:not(:disabled) {
    background-color: var(--nav-hover, var(--accent-btn));
    box-shadow:       none;
  }
}
</style>
