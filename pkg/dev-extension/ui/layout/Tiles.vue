<script>
// A wrapping run of Tiles, full width or half: two halves in a row share it, and a half with no partner
// grows to the whole row, so a layout of mixed sizes never leaves a hole. One keyed list, so items keep
// their identity (and their focus) when they are reordered or resized.
import { SPACE, spaceVar } from '../tokens';

export default {
  name: 'UiTiles',

  props: {
    gap: {
      type:      [String, Number],
      default:   4,
      validator: (v) => SPACE.includes(Number(v)),
    },
  },

  computed: {
    tilesStyle() {
      return { '--ui-tiles-gap': spaceVar(this.gap) };
    },
  },
};
</script>

<template>
  <div
    class="ui-tiles"
    :style="tilesStyle"
  >
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.ui-tiles {
  display:     flex;
  flex-wrap:   wrap;
  align-items: flex-start;
  gap:         var(--ui-tiles-gap);
  min-width:   0;
}
</style>
