<script>
// Inline code span or scrollable monospace code block.
export default {
  name: 'UiCode',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    block: {
      type:    Boolean,
      default: false,
    },

    /** Wrap long lines inside a code block instead of scrolling horizontally. */
    wrap: {
      type:    Boolean,
      default: false,
    },

    /** Optional max-height constraint for scrollable code blocks (e.g. '260px'). */
    maxHeight: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <pre
    v-clean-tooltip="title || undefined"
    v-if="block"
    class="ui-code ui-code--block"
    :class="{ 'ui-code--wrap': wrap }"
    :style="maxHeight ? { maxHeight } : undefined"
  ><code><slot /></code></pre>
  <code
    v-clean-tooltip="title || undefined"
    v-else
    class="ui-code ui-code--inline"
  ><slot /></code>
</template>

<style lang="scss" scoped>
.ui-code {
  font-family:   var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size:     12px;
  border-radius: var(--dev-r-xs);
  background:    var(--sortable-table-header-bg);
  color:         var(--body-text);

  &--inline {
    padding: 1px 5px;
  }

  &--block {
    margin:      0;
    padding:     var(--dev-space-2) var(--dev-space-3);
    border:      1px solid var(--dev-card-border);
    overflow:    auto;
    line-height: 1.5;
  }

  &--wrap {
    white-space: pre-wrap;
    word-break:  break-word;
  }
}
</style>
