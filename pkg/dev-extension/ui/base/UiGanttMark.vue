<script>
/**
 * One mark of a UiGantt, shared with UiGanttKey so the key draws exactly what the chart does: a `diamond` (a
 * milestone) or a `dot` (the end of a bar). `kind` is its state: `passed` filled in the text color, `upcoming`
 * hollow, `late` filled in the error color, `unknown` hollow and dashed in the muted color with a dot in its middle,
 * so at 10px it is not taken for an upcoming one. Decorative: the caller names it.
 */
export default {
  name: 'UiGanttMark',

  props: {
    kind: {
      type:      String,
      default:   'upcoming',
      validator: (v) => ['passed', 'upcoming', 'late', 'unknown'].includes(v),
    },
    shape: {
      type:      String,
      default:   'diamond',
      validator: (v) => ['diamond', 'dot'].includes(v),
    },
  },
};
</script>

<template>
  <span
    class="ui-gantt-mark"
    :class="[`ui-gantt-mark--${ shape }`, `ui-gantt-mark--${ kind }`]"
    aria-hidden="true"
  />
</template>

<style lang="scss" scoped>
.ui-gantt-mark {
  position:   relative;
  display:    inline-block;
  flex:       none;
  box-sizing: border-box;
  border:     1.5px solid var(--body-text);
  background: var(--body-bg);

  &--diamond {
    width:     10px;
    height:    10px;
    transform: rotate(45deg);
  }

  &--dot {
    width:         9px;
    height:        9px;
    border-radius: 50%;
  }

  &--passed { background: var(--body-text); }

  // The end of a bar is a filled dot whether or not its day has come, as the concept draws GA.
  &--dot.ui-gantt-mark--upcoming { background: var(--body-text); }

  &--late {
    border-color: var(--status-error);
    background:   var(--status-error);
  }

  &--unknown {
    border-style: dashed;
    border-color: var(--muted);

    &::after {
      position:      absolute;
      inset:         0;
      width:         3px;
      height:        3px;
      margin:        auto;
      border-radius: 50%;
      background:    var(--muted);
      content:       '';
    }
  }
}
</style>
