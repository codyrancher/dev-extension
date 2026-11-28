<script>
// One item of Tiles. `half` shares a row with the next half when there is room for both at 420px or
// more; anything narrower, and every phone, gets the whole row.
export default {
  name: 'UiTile',

  props: {
    size: {
      type:      String,
      default:   'full',
      validator: (v) => ['full', 'half'].includes(v),
    },
  },
};
</script>

<template>
  <div
    class="ui-tile"
    :class="`ui-tile--${ size }`"
  >
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.ui-tile {
  min-width:  0;
  box-sizing: border-box;

  /* A widget that draws nothing takes no room and no frame: no empty strip, no gap. */
  &:empty,
  &:has(> :only-child:empty) {
    display: none;
  }


  &--full {
    flex: 1 1 100%;
  }

  &--half {
    flex:      1 1 calc(50% - var(--ui-tiles-gap, 0px) / 2);
    min-width: min(100%, 420px);
  }
}

@media (max-width: 760px) {
  .ui-tile--half {
    flex-basis: 100%;
  }
}
</style>
