<script>
/**
 * A run of UiStats read together: up to `max` across (each at least 140px), two across on a phone (`phoneCols`, 3 for short figures), never one
 * per row (a Grid goes to one column there, which turns four numbers into a screen of them). A list to a screen
 * reader when `label` names it.
 */
export default {
  name: 'UiStatGroup',

  props: {
    /** The most across at full width. */
    max: {
      type:    Number,
      default: 4,
    },
    /** How many across on a phone: 2, or 3 for short figures. */
    phoneCols: {
      type:    Number,
      default: 2,
    },
    /** What the numbers are, for a screen reader. */
    label: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <div
    class="ui-stat-group"
    :style="{ '--ui-stat-group-max': max, '--ui-stat-group-phone': phoneCols }"
    :role="label ? 'group' : undefined"
    :aria-label="label || undefined"
  >
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.ui-stat-group {
  display:               grid;
  grid-template-columns: repeat(auto-fit, minmax(max(140px, calc((100% - (var(--ui-stat-group-max) - 1) * var(--dev-space-5)) / var(--ui-stat-group-max))), 1fr));
  gap:                   var(--dev-space-5);
  min-width:             0;
}

@media (max-width: 760px) {
  .ui-stat-group {
    grid-template-columns: repeat(var(--ui-stat-group-phone, 2), minmax(0, 1fr));
    gap:                   var(--dev-space-5) var(--dev-space-4);
  }
}
</style>
