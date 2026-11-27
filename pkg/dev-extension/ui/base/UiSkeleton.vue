<script>
// A placeholder bar where text will be, while it is read: the row keeps its shape, so nothing jumps
// when the answer lands. Purely visual, so it is hidden from assistive technology; the region it sits
// in says it is busy.
export default {
  name: 'UiSkeleton',

  props: {
    /** Any CSS width: `60%`, `8em`. */
    width: {
      type:    String,
      default: '100%',
    },

    /** `text` is a line of body text; `control` is a button's height. */
    size: {
      type:      String,
      default:   'text',
      validator: (v) => ['text', 'meta', 'control'].includes(v),
    },
  },
};
</script>

<template>
  <span
    class="ui-skeleton"
    :class="`ui-skeleton--${ size }`"
    :style="{ width }"
    aria-hidden="true"
  />
</template>

<style lang="scss" scoped>
.ui-skeleton {
  display:       inline-block;
  max-width:     100%;
  border-radius: var(--dev-r-ctl, 4px);
  background:    var(--dev-card-border, var(--border));
  animation:     ui-skeleton-pulse 1.4s ease-in-out infinite;

  &--text { height: 14px; }
  &--meta { height: 10px; }
  &--control { height: 32px; }
}

@keyframes ui-skeleton-pulse {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .ui-skeleton { animation: none; }
}
</style>
