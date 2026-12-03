<script>
/**
 * A vertical run of steps on one rail, in order: an ordered list whose items are UiTimelineSteps. The rail is
 * drawn by the steps themselves (a 2px line from each node down to the next), so a step left out of the list
 * leaves no gap. `ariaLabel` names the list for a screen reader ("How a fix is made").
 */
export default {
  name: 'UiTimeline',

  props: {
    ariaLabel: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <ol
    class="ui-timeline"
    :aria-label="ariaLabel || undefined"
  >
    <slot />
  </ol>
</template>

<style lang="scss" scoped>
.ui-timeline {
  display:        flex;
  flex-direction: column;
  min-width:      0;
  margin:         0;
  padding:        0;
  list-style:     none;
}
</style>
