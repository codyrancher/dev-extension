<script>
// Inline loading spinner with optional caption.
export default {
  name: 'UiSpinner',

  props: {
    size: {
      type:      String,
      default:   'md',
      validator: (v) => ['sm', 'md', 'lg'].includes(v),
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
    :class="`ui-spinner--${ size }`"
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
  color:       var(--muted);

  .icon { margin: 0; }

  &--sm { font-size: 12px; .icon { font-size: 12px; } }
  &--md { font-size: 13px; .icon { font-size: 14px; } }
  &--lg { font-size: 14px; .icon { font-size: 18px; } }
}
</style>
