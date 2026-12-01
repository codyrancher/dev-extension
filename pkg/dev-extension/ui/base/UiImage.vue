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

  data() {
    return { failed: false };
  },

  watch: {
    src() {
      this.failed = false;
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
  <!-- An image that does not load (a bot's avatar GitHub has none for) is a quiet box its size, never a broken icon. -->
  <span
    v-if="failed"
    class="ui-image ui-image--failed"
    :class="`ui-image--radius-${ radius }`"
    :style="imgStyle"
    role="img"
    :aria-label="alt || undefined"
    :aria-hidden="alt ? undefined : 'true'"
  />
  <img
    v-else
    :src="src"
    :alt="alt"
    class="ui-image"
    :class="`ui-image--radius-${ radius }`"
    :style="imgStyle"
    @error="failed = true"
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

  &--failed { display: inline-block; background: var(--sortable-table-header-bg); }
}
</style>
