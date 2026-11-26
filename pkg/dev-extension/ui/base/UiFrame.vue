<script>
// General-purpose embedded iframe primitive (for sandboxed HTML, PDFs, and live previews).
export default {
  name: 'UiFrame',

  props: {
    src: {
      type:    String,
      default: '',
    },

    srcdoc: {
      type:    String,
      default: '',
    },

    title: {
      type:     String,
      required: true,
    },

    sandbox: {
      type:    String,
      default: null,
    },

    fill: {
      type:    Boolean,
      default: true,
    },
  },
};
</script>

<template>
  <iframe
    class="ui-frame"
    :class="{ 'ui-frame--fill': fill }"
    :src="src || undefined"
    :srcdoc="srcdoc || undefined"
    :title="title"
    :sandbox="sandbox !== null ? sandbox : undefined"
  />
</template>

<style lang="scss" scoped>
.ui-frame {
  display:       block;
  width:         100%;
  min-height:    320px;
  border:        1px solid var(--dev-card-border);
  border-radius: var(--dev-r-ctl);
  background:    var(--body-bg);

  &--fill {
    flex:   1 1 auto;
    height: 100%;
  }
}
</style>
