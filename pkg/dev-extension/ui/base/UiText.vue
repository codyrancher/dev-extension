<script>
// Typography primitive on the shared color and size tokens.
import { TONES } from '../tokens';

export default {
  name: 'UiText',

  props: {
    as: {
      type:      String,
      default:   'span',
      validator: (v) => ['span', 'p', 'div', 'label', 'strong', 'em', 'small'].includes(v),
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
  },
};
</script>

<template>
  <component
    :is="as"
    class="ui-text"
    :class="[
      `ui-text--size-${ size }`,
      `ui-text--weight-${ weight }`,
      `ui-text--tone-${ tone }`,
      { 'ui-text--mono': mono, 'ui-text--truncate': truncate, 'ui-text--nowrap': nowrap, 'ui-text--uppercase': uppercase, 'ui-text--sr-only': srOnly },
    ]"
  >
    <slot />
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

  &--tone-default   { color: var(--body-text); }
  &--tone-muted     { color: var(--muted); }
  &--tone-accent    { color: var(--dev-accent); }
  &--tone-done      { color: var(--status-done); }
  &--tone-working   { color: var(--status-working); }
  &--tone-attention { color: var(--status-attention); }
  &--tone-asking    { color: var(--status-asking); }
  &--tone-waiting   { color: var(--status-waiting); }
  &--tone-error     { color: var(--status-error); }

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

  &--uppercase {
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
}
</style>
