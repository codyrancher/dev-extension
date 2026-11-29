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

    /**
     * Something not yet seen: the whole control breathes, an accent tint and a 3px halo, one cycle every 2.4s
     * (`dev-unseen-bar`, design/tokens.css), until the host says it is seen. No dot (the person, 2026-11-27: "I
     * still want this to pulse, I don't want to use the dot icon"). Hovered, focused or open it rests in its
     * normal state; under reduced motion it is a still tint with a 1px accent edge. Pair it with an accessible
     * label that says why; a pulse alone says nothing to a screen reader.
     */
    pulse: {
      type:    Boolean,
      default: false,
    },

    /**
     * The live build's look: the label in the live colour (`--dev-live`), for a switcher that names the live mode in
     * words ("Dev Live"). Never animated: a pulse is for drawing someone toward live, not for being on it.
     */
    live: {
      type:    Boolean,
      default: false,
    },

    /**
     * What the live build has to say, with `live` (channel.ts noteOnBadge): a newer build waiting, shown as "↻", or a
     * failed one, as "⚠" with the label in the error color. The note itself is the tooltip. A live tab never pulses.
     */
    liveNote: {
      type:    String,
      default: '',
    },
  },

  computed: {
    /** '', 'waiting' or 'failed': the live note's state, on a live switcher only. */
    liveState() {
      if (!this.live || !this.liveNote) {
        return '';
      }

      return /\bfailed\b/i.test(this.liveNote) ? 'failed' : 'waiting';
    },
  },
};
</script>

<template>
  <button
    type="button"
    class="ui-brand-button"
    :class="{ 'ui-brand-button--open': open, 'ui-brand-button--pulse': pulse && !live, 'ui-brand-button--live': live, 'ui-brand-button--waiting': liveState === 'waiting', 'ui-brand-button--failed': liveState === 'failed' }"
    v-clean-tooltip="liveState ? liveNote : undefined"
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
      <span
        v-if="liveState"
        class="ui-brand-button__state"
        aria-hidden="true"
      >{{ liveState === 'failed' ? '⚠' : '↻' }}</span>
      <span
        v-if="liveState"
        class="ui-brand-button__sr"
      >{{ liveNote }}</span>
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
  // ── workspace design ── a bar control's height (34, as the bell beside it; 44 on a phone), not the
  // 40px floor Rancher gives every button.
  min-height:      34px;
  height:          34px;
  padding:         0 8px;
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

  &--live &__label {
    color: var(--dev-live);
  }

  // A failed live build: the label says so in the error color, with "⚠"; no pill, no fill.
  &--failed &__label {
    color: var(--status-error);
  }

  &__state {
    margin-left: var(--dev-space-2);
  }

  // The note, for a screen reader: the glyph alone says nothing.
  &__sr {
    position:    absolute;
    width:       1px;
    height:      1px;
    overflow:    hidden;
    clip:        rect(0 0 0 0);
    white-space: nowrap;
  }

  // Something not yet seen (nextup-cards-v3.md §4.2): the control itself breathes, never a dot. The mark and the
  // label keep their own colors and are never dimmed, so the label is 9.95:1 or more in every frame.
  &--pulse {
    animation: dev-unseen-bar 2.4s ease-in-out var(--dev-unseen-cycles);
  }

  // Hovered, focused or open, it is a control in its normal state, so it still reads as one.
  &--pulse:hover,
  &--pulse:focus-visible,
  &--pulse.ui-brand-button--open {
    animation: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  // Still, and still visible: the 14% tint with a 1px accent edge inside the box (7.91:1 dark, 6.76:1 light), which
  // does not read as the 2px focus ring outside it.
  .ui-brand-button--pulse {
    animation:        none;
    background-color: color-mix(in srgb, var(--dev-accent) 14%, transparent);
    box-shadow:       inset 0 0 0 1px var(--dev-accent);
  }

  .ui-brand-button--pulse:hover,
  .ui-brand-button--pulse:focus-visible,
  .ui-brand-button--pulse.ui-brand-button--open {
    background-color: var(--nav-hover, var(--accent-btn));
    box-shadow:       none;
  }
}

/* ── workspace design ── a bar control on a phone is a finger's height. */
@media (max-width: 760px) {
  .ui-brand-button {
    min-height: 44px;
    height:     44px;
  }
}
</style>
