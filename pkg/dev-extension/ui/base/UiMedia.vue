<script>
// General-purpose HTML5 video/audio media player primitive.
export default {
  name: 'UiMedia',

  props: {
    kind: {
      type:      String,
      default:   'video',
      validator: (v) => ['video', 'audio'].includes(v),
    },

    src: {
      type:     String,
      required: true,
    },

    controls: {
      type:    Boolean,
      default: true,
    },

    muted: {
      type:    Boolean,
      default: false,
    },

    playsinline: {
      type:    Boolean,
      default: true,
    },

    preload: {
      type:    String,
      default: 'metadata',
    },
  },
};
</script>

<template>
  <video
    v-if="kind === 'video'"
    class="ui-media ui-media--video"
    :src="src"
    :controls="controls"
    :muted="muted"
    :playsinline="playsinline"
    :preload="preload"
  />
  <audio
    v-else
    class="ui-media ui-media--audio"
    :src="src"
    :controls="controls"
    :preload="preload"
  />
</template>

<style lang="scss" scoped>
.ui-media {
  display:       block;
  max-width:     100%;
  border-radius: var(--dev-r-ctl);

  &--video { width: 100%; max-height: 70vh; background: var(--body-bg); }
  &--audio { width: 100%; }
}
</style>
