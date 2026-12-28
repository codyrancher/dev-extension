<script>
// Inline loading spinner with optional caption.
import { TONES } from '../tokens';

export default {
  name: 'UiSpinner',

  props: {
    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['sm', 'md', 'lg'].includes(v),
    },

    /** The tone of the words beside it, as UiText takes it: a mark and its label have one color. */
    tone: {
      type:      String,
      default:   'muted',
      validator: (v) => TONES.includes(v),
    },

    label: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <span
    class="ui-spinner"
    :class="[`ui-spinner--${ size }`, `ui-spinner--tone-${ tone }`]"
    role="status"
  >
    <i
      class="icon icon-spinner icon-spin"
      aria-hidden="true"
    />
    <span v-if="label">{{ label }}</span>
  </span>
</template>

<style lang="scss" scoped>
.ui-spinner {
  display:     inline-flex;
  align-items: center;
  gap:         var(--dev-space-2);

  .icon { margin: 0; }

  &--sm { font-size: 12px; .icon { font-size: 12px; } }
  &--md { font-size: 13px; .icon { font-size: 14px; } }
  &--lg { font-size: 14px; .icon { font-size: 18px; } }

  // UiText's colors, one for one.
  &--tone-default   { color: inherit; }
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
  &--tone-idle      { color: var(--status-idle); }
}
</style>
