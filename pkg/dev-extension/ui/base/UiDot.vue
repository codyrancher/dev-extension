<script>
// Status indicator dot on canonical status tokens.
import { TONES } from '../tokens';

export default {
  name: 'UiDot',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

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
    v-clean-tooltip="title || undefined"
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

  // The tone is the dot's color and its halo's (`currentColor`, see `--pulse`).
  &--tone-default   { background: var(--body-text);        color: var(--body-text); }
  &--tone-muted     { background: var(--status-idle);      color: var(--status-idle); }
  &--tone-accent    { background: var(--dev-accent);       color: var(--dev-accent); }
  &--tone-done      { background: var(--status-done);      color: var(--status-done); }
  &--tone-working   { background: var(--status-working);   color: var(--status-working); }
  &--tone-attention { background: var(--status-attention); color: var(--status-attention); }
  &--tone-asking    { background: var(--status-asking);    color: var(--status-asking); }
  &--tone-waiting   { background: var(--status-waiting);   color: var(--status-waiting); }
  &--tone-error     { background: var(--status-error);     color: var(--status-error); }
  &--tone-info      { background: var(--status-info);      color: var(--status-info); }
  &--tone-idle      { background: var(--status-idle);      color: var(--status-idle); }

  // Something running: the dot stays solid and a halo breathes around it (`dev-halo`, design/tokens.css).
  // It faded to 35% opacity before, which left a working dot at 1.7:1 on white, under the 3:1 a graphic needs.
  &--pulse {
    animation: dev-halo 1.4s ease-out infinite;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ui-dot--pulse {
    animation: none;
  }
}
</style>
