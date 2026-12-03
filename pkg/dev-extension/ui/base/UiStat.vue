<script>
/**
 * One number that makes a point, with what it counts under it: the `value` at the display size (26/32,
 * tabular figures), the `label` at 13/18, and an optional `detail` at 12/16 muted for where the number comes
 * from. `tone="accent"` draws the value in the accent. A row of them goes in a Grid; each is one group to a
 * screen reader, read value then label.
 */
export default {
  name: 'UiStat',

  props: {
    /** The number or short figure ("100%", "2", "4 to 1"). */
    value: {
      type:     [String, Number],
      required: true,
    },
    /** What the value counts, in a few words. */
    label: {
      type:     String,
      required: true,
    },
    /** Where the number comes from, or what it means, in one short line. */
    detail: {
      type:    String,
      default: '',
    },
    /** `accent` draws the value in the accent; `default` in the body text. */
    tone: {
      type:    String,
      default: 'accent',
      validator(v) {
        return ['accent', 'default'].includes(v);
      },
    },
  },
};
</script>

<template>
  <div
    class="ui-stat"
    :class="`ui-stat--${ tone }`"
    role="group"
  >
    <span class="ui-stat__value">{{ value }}</span>
    <span class="ui-stat__label">{{ label }}</span>
    <span
      v-if="detail"
      class="ui-stat__detail"
    >{{ detail }}</span>
  </div>
</template>

<style lang="scss" scoped>
.ui-stat {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-1);
  min-width:      0;
}

.ui-stat__value {
  color:                var(--body-text);
  font-size:            var(--dev-font-display, 26px);
  font-weight:          600;
  line-height:          var(--dev-font-display-lh, 32px);
  font-variant-numeric: tabular-nums;
  white-space:          nowrap;
}

.ui-stat--accent .ui-stat__value { color: var(--dev-accent); }

.ui-stat__label {
  color:       var(--body-text);
  font-size:   var(--dev-font-md);
  font-weight: 500;
  line-height: var(--dev-font-md-lh);
}

.ui-stat__detail {
  color:       var(--dev-text-secondary, var(--muted));
  font-size:   var(--dev-font-sm);
  line-height: var(--dev-font-sm-lh);
}

@media (max-width: 760px) {
  .ui-stat__value {
    font-size:   var(--dev-font-display-sm, 22px);
    line-height: var(--dev-font-display-sm-lh, 28px);
  }
}
</style>
