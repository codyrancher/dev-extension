<script>
// Flexible or token-sized spacer inside a Row or Stack.
import { SPACE, spaceVar } from '../tokens';

export default {
  name: 'UiSpacer',

  props: {
    size: {
      type:      [String, Number],
      default:   0,
      validator: (v) => Number(v) === 0 || SPACE.includes(Number(v)),
    },
  },

  computed: {
    spacerStyle() {
      if (Number(this.size) > 0) {
        const s = spaceVar(this.size);

        return { flex: `0 0 ${ s }`, width: s, height: s };
      }

      return { flex: '1 1 auto' };
    },
  },
};
</script>

<template>
  <span
    class="ui-spacer"
    aria-hidden="true"
    :style="spacerStyle"
  />
</template>

<style lang="scss" scoped>
.ui-spacer {
  display: block;
}
</style>
