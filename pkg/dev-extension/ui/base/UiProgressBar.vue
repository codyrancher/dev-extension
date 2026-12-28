<script>
// Linear progress bar on the token accent/status palette.
export default {
  name: 'UiProgressBar',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    value: {
      type:    Number,
      default: 0,
    },

    max: {
      type:    Number,
      default: 100,
    },

    tone: {
      type:      String,
      default:   'accent',
      validator: (v) => ['accent', 'done', 'working', 'attention', 'error'].includes(v),
    },

    /** Optional fixed-width leading label for aligned stacked meters. */
    label: {
      type:    String,
      default: '',
    },

    /** Optional fixed-width trailing value text (tabular-nums). */
    valueText: {
      type:    String,
      default: '',
    },

    /** The label column's width, for a label longer than the default 32px holds (e.g. '72px'). */
    labelWidth: {
      type:    String,
      default: '',
    },

    /** The value column's width, for a value longer than the default 54px holds (e.g. '96px'). */
    valueWidth: {
      type:    String,
      default: '',
    },

    /** Optional compact 4px meter height. */
    compact: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    pct() {
      const m = this.max > 0 ? this.max : 100;

      return Math.max(0, Math.min(100, Math.round((this.value / m) * 100)));
    },
  },
};
</script>

<template>
  <div
    v-clean-tooltip="title || undefined"
    v-if="label || valueText"
    class="ui-progress-row"
  >
    <span
      v-if="label"
      class="ui-progress-row__label"
      :style="labelWidth ? { width: labelWidth } : undefined"
    >{{ label }}</span>
    <div
      class="ui-progress"
      :class="{ 'ui-progress--compact': compact }"
      role="progressbar"
      :aria-valuenow="value"
      :aria-valuemax="max"
    >
      <div
        class="ui-progress__fill"
        :class="`ui-progress__fill--${ tone }`"
        :style="{ width: `${ pct }%` }"
      />
    </div>
    <span
      v-if="valueText"
      class="ui-progress-row__value"
      :style="valueWidth ? { width: valueWidth } : undefined"
    >{{ valueText }}</span>
  </div>
  <div
    v-clean-tooltip="title || undefined"
    v-else
    class="ui-progress"
    :class="{ 'ui-progress--compact': compact }"
    role="progressbar"
    :aria-valuenow="value"
    :aria-valuemax="max"
  >
    <div
      class="ui-progress__fill"
      :class="`ui-progress__fill--${ tone }`"
      :style="{ width: `${ pct }%` }"
    />
  </div>
</template>

<style lang="scss" scoped>
.ui-progress-row {
  display:     flex;
  align-items: center;
  gap:         var(--dev-space-3);
  width:       100%;
  min-width:   0;

  &__label {
    width:          32px;
    flex-shrink:    0;
    font-size:      var(--dev-font-xs); // ── workspace design ── 11, the type floor; it was 10
    letter-spacing: 0.06em;
    color:          var(--muted);
    white-space:    nowrap;
  }

  &__value {
    width:                54px;
    flex-shrink:          0;
    text-align:           right;
    font-size:            var(--dev-font-xs);
    color:                var(--muted);
    font-variant-numeric: tabular-nums;
    white-space:          nowrap;
  }
}

.ui-progress {
  flex:          1 1 auto;
  min-width:     0;
  width:         100%;
  height:        5px;
  border-radius: 999px;
  background:    var(--disabled-bg, var(--sortable-table-header-bg));
  overflow:      hidden;

  &--compact {
    height:        4px;
    border-radius: 2px;
  }

  &__fill {
    height:        100%;
    border-radius: inherit;
    transition:    width 0.2s ease;

    &--accent    { background: var(--dev-accent); }
    &--done      { background: var(--status-done); }
    &--working   { background: var(--status-working); }
    &--attention { background: var(--status-attention); }
    &--error     { background: var(--status-error); }
  }
}
</style>
