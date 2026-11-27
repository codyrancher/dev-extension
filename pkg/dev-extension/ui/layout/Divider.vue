<script>
// Hairline divider on the token border color.
import { SPACE, spaceVar } from '../tokens';

export default {
  name: 'UiDivider',

  props: {
    orientation: {
      type:      String,
      default:   'horizontal',
      validator: (v) => ['horizontal', 'vertical'].includes(v),
    },

    space: {
      type:      [String, Number],
      default:   0,
      validator: (v) => Number(v) === 0 || SPACE.includes(Number(v)),
    },

    /** `accent`: a rule that marks a place (a conversation's "New" divider), in the accent. */
    tone: {
      type:      String,
      default:   'default',
      validator: (v) => ['default', 'accent'].includes(v),
    },
  },

  computed: {
    dividerStyle() {
      if (!Number(this.space)) {
        return {};
      }
      const s = spaceVar(this.space);

      return this.orientation === 'vertical'
        ? { marginLeft: s, marginRight: s }
        : { marginTop: s, marginBottom: s };
    },
  },
};
</script>

<template>
  <hr
    class="ui-divider"
    :class="[`ui-divider--${ orientation }`, `ui-divider--tone-${ tone }`]"
    :style="dividerStyle"
  >
</template>

<style lang="scss" scoped>
.ui-divider {
  border:     none;
  margin:     0;
  flex:       0 0 auto;
  background: var(--dev-card-border);

  &--horizontal {
    width:  100%;
    height: 1px;
  }

  &--vertical {
    width:      1px;
    min-height: 16px;
    align-self: stretch;
  }

  &--tone-accent {
    background: var(--dev-accent);
  }
}
</style>
