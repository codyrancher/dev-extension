<script>
// Typography primitive on the shared color and size tokens.
import { TONES } from '../tokens';

export default {
  name: 'UiText',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    as: {
      type:      String,
      default:   'span',
      validator: (v) => ['span', 'p', 'div', 'label', 'strong', 'em', 'small', 'li'].includes(v),
    },

    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['xs', 'sm', 'md', 'lg'].includes(v),
    },

    weight: {
      type:      String,
      default:   'normal',
      validator: (v) => ['normal', 'medium', 'semibold', 'bold'].includes(v),
    },

    tone: {
      type:      String,
      default:   'default',
      validator: (v) => TONES.includes(v),
    },

    mono: {
      type:    Boolean,
      default: false,
    },

    truncate: {
      type:    Boolean,
      default: false,
    },

    nowrap: {
      type:    Boolean,
      default: false,
    },

    uppercase: {
      type:    Boolean,
      default: false,
    },

    /** Read by a screen reader and not drawn: a status line nobody needs to see (a role="status" region, say). */
    srOnly: {
      type:    Boolean,
      default: false,
    },

    /** Figures of one width (a cost that changes every turn), in the UI face: the number does not jiggle as it changes. */
    tabular: {
      type:    Boolean,
      default: false,
    },

    /**
     * Words whose width this keeps however short the words shown are, on one line: a state word that changes
     * ("Working", then "Done") never moves what follows it. Drawn hidden under the words, and never read out.
     */
    reserve: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <component
    v-clean-tooltip="title || undefined"
    :is="as"
    class="ui-text"
    :class="[
      `ui-text--size-${ size }`,
      `ui-text--weight-${ weight }`,
      `ui-text--tone-${ tone }`,
      { 'ui-text--mono': mono, 'ui-text--truncate': truncate, 'ui-text--nowrap': nowrap, 'ui-text--uppercase': uppercase, 'ui-text--sr-only': srOnly, 'ui-text--tabular': tabular, 'ui-text--reserve': reserve },
    ]"
  >
    <template v-if="reserve">
      <span class="ui-text__shown"><slot /></span>
      <span
        class="ui-text__reserve"
        aria-hidden="true"
      >{{ reserve }}</span>
    </template>
    <slot v-else />
  </component>
</template>

<style lang="scss" scoped>
.ui-text {
  margin:      0;
  line-height: 1.45;

  &--sr-only {
    position:    absolute;
    width:       1px;
    height:      1px;
    margin:      -1px;
    padding:     0;
    overflow:    hidden;
    clip:        rect(0 0 0 0);
    white-space: nowrap;
    border:      0;
  }

  &--size-xs   { font-size: 11px; }
  &--size-sm   { font-size: 12px; }
  &--size-md   { font-size: 13px; }
  &--size-lg   { font-size: 15px; }

  &--weight-normal   { font-weight: 400; }
  &--weight-medium   { font-weight: 500; }
  &--weight-semibold { font-weight: 600; }
  &--weight-bold     { font-weight: 700; }

  // The text color of whatever it is in: a label inside a filled button takes the button's ink (2026-11-27,
  // "Ask for changes" was the page's text on the accent fill, 2.7:1 in light and 1.8:1 in dark). A page's own
  // text is `--body-text`, which is what it inherits on a page.
  &--tone-default   { color: inherit; }
  // A step quieter than the text: an excerpt, a description, an agent's last words.
  &--tone-secondary { color: var(--dev-text-secondary); }
  &--tone-muted     { color: var(--muted); }
  &--tone-accent    { color: var(--dev-accent); }
  &--tone-done      { color: var(--status-done); }
  &--tone-working   { color: var(--status-working); }
  &--tone-attention { color: var(--status-attention); }
  &--tone-asking    { color: var(--status-asking); }
  &--tone-waiting   { color: var(--status-waiting); }
  &--tone-error     { color: var(--status-error); }
  &--tone-info      { color: var(--status-info); }
  // A state that is settled and asks nothing: an automation's run that did not run.
  &--tone-idle      { color: var(--status-idle); }

  &--mono {
    font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
  }

  &--truncate {
    display:       block;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
    min-width:     0;
  }

  &--nowrap {
    white-space: nowrap;
    flex-shrink: 0;
  }

  &--tabular {
    font-variant-numeric: tabular-nums;
  }

  // The words and the reserved words in one grid cell: the cell is as wide as the wider of them, one line tall.
  &--reserve {
    display:     inline-grid;
    white-space: nowrap;
    flex-shrink: 0;
  }

  &__shown,
  &__reserve {
    grid-area: 1 / 1;
  }

  &__reserve {
    visibility: hidden;
  }

  &--uppercase {
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
}
</style>
