<script>
// Status indicator dot on canonical status tokens.
import { TONES } from '../tokens';

export default {
  name: 'UiDot',

  props: {
    tone: {
      type:      String,
      default:   'muted',
      validator: (v) => TONES.includes(v),
    },

    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['sm', 'md', 'lg'].includes(v),
    },

    pulse: {
      type:    Boolean,
      default: false,
    },

    /** Optional custom CSS background color (e.g. user-chosen label color). */
    color: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <span
    class="ui-dot"
    :class="[`ui-dot--tone-${ tone }`, `ui-dot--size-${ size }`, { 'ui-dot--pulse': pulse }]"
    :style="color ? { background: color } : undefined"
    aria-hidden="true"
  />
</template>

<style lang="scss" scoped>
.ui-dot {
  display:       inline-block;
  flex:          0 0 auto;
  border-radius: 50%;

  &--size-sm { width: 6px;  height: 6px; }
  &--size-md { width: 8px;  height: 8px; }
  &--size-lg { width: 10px; height: 10px; }

  &--tone-default   { background: var(--body-text); }
  &--tone-muted     { background: var(--status-idle); }
  &--tone-accent    { background: var(--dev-accent); }
  &--tone-done      { background: var(--status-done); }
  &--tone-working   { background: var(--status-working); }
  &--tone-attention { background: var(--status-attention); }
  &--tone-asking    { background: var(--status-asking); }
  &--tone-waiting   { background: var(--status-waiting); }
  &--tone-error     { background: var(--status-error); }

  &--pulse {
    animation: ui-dot-pulse 1.4s ease-in-out infinite;
  }
}

@keyframes ui-dot-pulse {
  0%, 100% { opacity: 1; }
  50%      { opacity: 0.35; }
}
</style>
