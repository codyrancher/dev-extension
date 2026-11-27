<script>
// Responsive CSS Grid container on the spacing token scale.
import { SPACE, spaceVar } from '../tokens';

export default {
  name: 'UiGrid',

  props: {
    /** Fixed column count (e.g. 2, 3) when `minColWidth` is not set. */
    cols: {
      type:    [Number, String],
      default: 0,
    },

    /** Responsive auto-fill minimum column width (e.g. '240px'). Overrides `cols`. */
    minColWidth: {
      type:    String,
      default: '',
    },

    /**
     * With `minColWidth`: at most this many columns, however wide, so the items grow instead (the person,
     * 2026-11-27: "no more than 3 per row"). 0 is no cap.
     */
    maxCols: {
      type:    Number,
      default: 0,
    },

    gap: {
      type:      [String, Number],
      default:   4,
      validator: (v) => SPACE.includes(Number(v)),
    },

    align: {
      type:      String,
      default:   'stretch',
      validator: (v) => ['stretch', 'start', 'center', 'end'].includes(v),
    },

    dimmed: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    gridStyle() {
      const style = {
        gap:        spaceVar(this.gap),
        alignItems: this.align === 'start' ? 'flex-start' : this.align === 'end' ? 'flex-end' : this.align,
      };

      if (this.minColWidth && this.maxCols > 0) {
        // A column is at least a 1/maxCols share of the row less the gaps, so no more than maxCols fit.
        style.gridTemplateColumns = `repeat(auto-fill, minmax(max(min(${ this.minColWidth }, 100%), calc((100% - ${ this.maxCols - 1 } * ${ spaceVar(this.gap) }) / ${ this.maxCols })), 1fr))`;
      } else if (this.minColWidth) {
        style.gridTemplateColumns = `repeat(auto-fill, minmax(${ this.minColWidth }, 1fr))`;
      } else if (Number(this.cols) > 0) {
        style.gridTemplateColumns = `repeat(${ Number(this.cols) }, minmax(0, 1fr))`;
      }

      return style;
    },
  },
};
</script>

<template>
  <div
    class="ui-grid"
    :class="{ 'ui-grid--dimmed': dimmed }"
    :style="gridStyle"
  >
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.ui-grid {
  display:    grid;
  min-width:  0;
  transition: opacity 0.15s ease;

  &--dimmed { opacity: 0.6; }
}

@media (max-width: 760px) {
  .ui-grid {
    grid-template-columns: minmax(0, 1fr) !important;
  }
}
</style>
