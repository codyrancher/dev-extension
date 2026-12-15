<script>
// Things in a column, one gap apart.
//
// The point is not that `display: flex; flex-direction: column` is hard to write. It is that
// writing it in thirty components means choosing the gap thirty times, and the gap is the thing
// that was never the same twice. Here it is a token name, so the only gaps that exist are the
// ones on the scale.
//
// `grow` is the other half of the same problem: a flex child's default is to shrink, which is
// what squeezed a fixed-height row down to its content twice in this codebase before anyone
// noticed. A Stack says which of its children takes the leftover room, and the rest keep the
// size they asked for.
import { SPACE, spaceVar } from '../tokens';

export default {
  name: 'Stack',

  props: {
    /** A step on the space scale: 1 (hairline) to 6 (between blocks). */
    gap: {
      type:      [String, Number],
      default:   4,
      validator: (value) => SPACE.includes(Number(value)),
    },

    /** Fill the parent rather than being as tall as the contents. */
    fill: {
      type:    Boolean,
      default: false,
    },

    align: {
      type:      String,
      default:   'stretch',
      validator: (value) => ['stretch', 'start', 'center', 'end'].includes(value),
    },

    justify: {
      type:      String,
      default:   'start',
      validator: (value) => ['start', 'center', 'end', 'between'].includes(value),
    },
  },

  computed: {
    style() {
      const justify = {
        start: 'flex-start', center: 'center', end: 'flex-end', between: 'space-between',
      }[this.justify];

      return { gap: spaceVar(this.gap), alignItems: this.align, justifyContent: justify };
    },
  },
};
</script>

<template>
  <div
    class="stack"
    :class="{ 'stack--fill': fill }"
    :style="style"
  >
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.stack {
  display:        flex;
  flex-direction: column;

  // Only a Stack that fills may be shorter than its contents, because only a filling Stack has
  // something inside it that scrolls: without `min-height: 0` its children could push it past
  // its parent instead of scrolling inside it. Every other Stack keeps the default and is as
  // tall as what it holds. Given `min-height: 0` too, a Stack in a column of bounded height (a
  // dialog's body, a pane) was squeezed below its contents, and what did not fit drew over the
  // Stacks after it: that is how a pull request's description came to sit on its comments.
  &--fill {
    flex:       1 1 auto;
    min-height: 0;
  }
}
</style>
