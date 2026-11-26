<script>
// Uniform icon glyph wrapper.
import { TONES } from '../tokens';

export default {
  name: 'UiIcon',

  props: {
    name: {
      type:     String,
      required: true,
    },

    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['xs', 'sm', 'md', 'lg'].includes(v),
    },

    tone: {
      type:      String,
      default:   'default',
      validator: (v) => TONES.includes(v),
    },

    spin: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <i
    class="icon ui-icon"
    :class="[name, `ui-icon--size-${ size }`, `ui-icon--tone-${ tone }`, { 'icon-spin': spin }]"
    aria-hidden="true"
  />
</template>

<style lang="scss" scoped>
.ui-icon {
  margin:      0;
  line-height: 1;
  flex:        0 0 auto;

  &--size-xs { font-size: 11px; }
  &--size-sm { font-size: 13px; }
  &--size-md { font-size: 15px; }
  &--size-lg { font-size: 18px; }

  &--tone-default   { color: currentColor; }
  &--tone-muted     { color: var(--muted); }
  &--tone-accent    { color: var(--dev-accent); }
  &--tone-done      { color: var(--status-done); }
  &--tone-working   { color: var(--status-working); }
  &--tone-attention { color: var(--status-attention); }
  &--tone-asking    { color: var(--status-asking); }
  &--tone-waiting   { color: var(--status-waiting); }
  &--tone-error     { color: var(--status-error); }
}
</style>
