<script>
// General-purpose image primitive with object-fit, sizing, and token radius.
export default {
  name: 'UiImage',

  props: {
    src: {
      type:     String,
      required: true,
    },

    alt: {
      type:    String,
      default: '',
    },

    fit: {
      type:      String,
      default:   'contain',
      validator: (v) => ['contain', 'cover', 'fill', 'scale-down'].includes(v),
    },

    width: {
      type:    String,
      default: '',
    },

    height: {
      type:    String,
      default: '',
    },

    radius: {
      type:      String,
      default:   'xs',
      validator: (v) => ['none', 'xs', 'ctl', 'card'].includes(v),
    },
  },

  computed: {
    imgStyle() {
      const style = { objectFit: this.fit };

      if (this.width) {
        style.width = this.width;
      }
      if (this.height) {
        style.height = this.height;
      }

      return style;
    },
  },
};
</script>

<template>
  <img
    :src="src"
    :alt="alt"
    class="ui-image"
    :class="`ui-image--radius-${ radius }`"
    :style="imgStyle"
  >
</template>

<style lang="scss" scoped>
.ui-image {
  display:   block;
  max-width: 100%;

  &--radius-none { border-radius: 0; }
  &--radius-xs   { border-radius: var(--dev-r-xs); }
  &--radius-ctl  { border-radius: var(--dev-r-ctl); }
  &--radius-card { border-radius: var(--dev-card-radius); }
}
</style>
