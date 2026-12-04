<script>
// Two-column master/detail split layout with fixed sidebar width and flexible main area.
import { SPACE, spaceVar } from '../tokens';

export default {
  name: 'SplitLayout',

  props: {
    sideWidth: {
      type:    String,
      default: '280px',
    },

    gap: {
      type:      [String, Number],
      default:   5,
      validator: (v) => SPACE.includes(Number(v)),
    },

    fill: {
      type:    Boolean,
      default: true,
    },

    /** `end` puts the side column on the right of the main one (a side card beside a panel); a phone stacks it under. */
    sideAt: {
      type:      String,
      default:   'start',
      validator: (v) => ['start', 'end'].includes(v),
    },
  },

  computed: {
    layoutStyle() {
      return {
        gridTemplateColumns: this.sideAt === 'end' ? `minmax(0, 1fr) ${ this.sideWidth }` : `${ this.sideWidth } minmax(0, 1fr)`,
        gap:                 spaceVar(this.gap),
      };
    },
  },
};
</script>

<template>
  <div
    class="ui-split"
    :class="{ 'ui-split--fill': fill, 'ui-split--end': sideAt === 'end' }"
    :style="layoutStyle"
  >
    <aside class="ui-split__side">
      <slot name="side" />
    </aside>
    <section class="ui-split__main">
      <slot />
    </section>
  </div>
</template>

<style lang="scss" scoped>
.ui-split {
  display:    grid;
  min-width:  0;
  min-height: 0;

  &--fill {
    flex:   1 1 auto;
    height: 100%;
  }

  &__side,
  &__main {
    display:        flex;
    flex-direction: column;
    min-width:      0;
    min-height:     0;
    overflow:       hidden;
  }
}

.ui-split--end > .ui-split__side { order: 2; }

@media (max-width: 760px) {
  .ui-split {
    grid-template-columns: minmax(0, 1fr) !important;

    &--fill {
      height: auto;
      flex:   0 0 auto;
    }

    &__side,
    &__main {
      overflow: visible;
    }
  }
}
</style>
