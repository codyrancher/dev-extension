<script>
// ── workspace design (2026-11-27) ── One link in a run of them: what opens a view over the page, or leaves
// for another site, said in accent text the same way every time. A view that opens over the page has no
// glyph; one that leaves has the external mark after it; a count or a state is a small badge after the
// label, so the link text itself is never colored as a status. 28px tall on a desktop, where a run of them
// wraps in a Row; below 760px each is a 44px row of the list with a trailing chevron (or the external mark).
import UiBadge from './UiBadge.vue';
import UiSpinner from './UiSpinner.vue';

export default {
  name: 'UiLinkAction',

  components: { UiBadge, UiSpinner },

  inheritAttrs: false,

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    /** An address that leaves Dev: drawn as a link with the external mark, opening a new tab. */
    href: {
      type:    String,
      default: '',
    },
    /** A count or a short state after the label ("2", "17 failing"); empty for none. */
    badge: {
      type:    [String, Number],
      default: '',
    },
    /** The badge's tone (UiBadge's). */
    badgeTone: {
      type:    String,
      default: 'default',
    },
    /** What the link started is running: a spinner after the label. */
    busy: {
      type:    Boolean,
      default: false,
    },
    disabled: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['click'],

  computed: {
    external() {
      return !!this.href;
    },

    hasBadge() {
      return this.badge !== '' && this.badge !== null && this.badge !== undefined;
    },
  },
};
</script>

<template>
  <a
    v-clean-tooltip="title || undefined"
    v-if="external"
    class="ui-link-action ui-link-action--external"
    :href="href"
    target="_blank"
    rel="noopener noreferrer"
    v-bind="$attrs"
  >
    <span class="ui-link-action__label"><slot /></span>
    <UiBadge
      v-if="hasBadge"
      size="sm"
      :tone="badgeTone"
    >{{ badge }}</UiBadge>
    <i
      class="icon icon-external-link ui-link-action__mark"
      aria-hidden="true"
    />
    <span class="ui-link-action__sr">(opens in a new tab)</span>
  </a>
  <button
    v-clean-tooltip="title || undefined"
    v-else
    type="button"
    class="ui-link-action"
    :disabled="disabled"
    :aria-busy="busy ? 'true' : undefined"
    v-bind="$attrs"
    @click="$emit('click', $event)"
  >
    <span class="ui-link-action__label"><slot /></span>
    <UiBadge
      v-if="hasBadge"
      size="sm"
      :tone="badgeTone"
    >{{ badge }}</UiBadge>
    <UiSpinner
      v-if="busy"
      size="sm"
    />
    <i
      class="icon icon-chevron-right ui-link-action__mark ui-link-action__mark--phone"
      aria-hidden="true"
    />
  </button>
</template>

<style lang="scss" scoped>
.ui-link-action {
  display:         inline-flex;
  align-items:     center;
  gap:             var(--dev-space-3);
  min-height:      var(--dev-control-sm);
  min-width:       24px;
  padding:         0 3px;
  margin:          0;
  border:          0;
  border-radius:   var(--dev-r-ctl);
  background:      transparent;
  color:           var(--link);
  font:            inherit;
  font-size:       var(--dev-font-md);
  line-height:     var(--dev-font-md-lh);
  text-decoration: none;
  white-space:     nowrap;
  cursor:          pointer;

  &:hover:not(:disabled) .ui-link-action__label { text-decoration: underline; text-underline-offset: 3px; }

  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: var(--dev-focus-offset);
  }

  &:disabled {
    opacity: 0.5;
    cursor:  default;
  }
}

.ui-link-action__mark {
  font-size: 12px;
  color:     var(--link);
}

/* A view over the page has no glyph on a desktop: the chevron is only the phone row's. */
.ui-link-action__mark--phone {
  display: none;
}

.ui-link-action__sr {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}

@media (max-width: 760px) {
  .ui-link-action {
    display:       flex;
    width:         100%;
    min-height:    44px;
    padding:       0 var(--dev-space-1);
    border-bottom: 1px solid var(--border);
    border-radius: 0;
    font-size:     var(--dev-font-base);
    line-height:   var(--dev-font-base-lh);
    white-space:   normal;
    text-align:    left;
  }

  .ui-link-action__label {
    flex:      0 1 auto;
    min-width: 0;
  }

  .ui-link-action__mark {
    margin-left: auto;
    font-size:   14px;
  }

  .ui-link-action__mark--phone {
    display: inline-block;
  }
}
</style>
