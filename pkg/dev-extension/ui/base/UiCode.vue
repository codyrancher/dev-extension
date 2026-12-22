<script>
// Inline code span or scrollable monospace code block.
import UiCopyButton from './UiCopyButton.vue';

export default {
  name: 'UiCode',

  components: { UiCopyButton },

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

    /**
     * With `wrap`, for a block holding a key, a fingerprint or a token: it breaks anywhere and its lines come out even,
     * so a wrapped one never leaves a character or two on a line of their own, which reads as a different value.
     */
    balance: {
      type:    Boolean,
      default: false,
    },

    /** Optional max-height constraint for scrollable code blocks (e.g. '260px'). */
    maxHeight: {
      type:    String,
      default: '',
    },

    /**
     * A block's whole text, for a copy control in its corner (UiCopyButton): what is shown may be cut, this is what
     * is copied. '' draws no control.
     */
    copy: {
      type:    String,
      default: '',
    },

    /** The copy control's name, saying what it copies ("Copy output"). */
    copyLabel: {
      type:    String,
      default: 'Copy',
    },
  },
};
</script>

<template>
  <div
    v-if="block && copy"
    class="ui-code-copy"
    data-copy-block="code"
  >
    <UiCopyButton
      :text="copy"
      :label="copyLabel"
      :selects="() => $refs.pre"
      placement="corner"
      reveal
    />
    <pre
      ref="pre"
      v-clean-tooltip="title || undefined"
      class="ui-code ui-code--block"
      :class="{ 'ui-code--wrap': wrap, 'ui-code--balance': wrap && balance }"
      :style="maxHeight ? { maxHeight } : undefined"
    ><code><slot /></code></pre>
  </div>
  <pre
    v-clean-tooltip="title || undefined"
    v-else-if="block"
    class="ui-code ui-code--block"
    :class="{ 'ui-code--wrap': wrap, 'ui-code--balance': wrap && balance }"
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
    box-sizing:  border-box;
    width:       100%;
    margin:      0;
    padding:     var(--dev-space-2) var(--dev-space-3);
    border:      1px solid var(--dev-card-border);
    overflow:    auto;
    line-height: 1.5;

    // Reset Rancher's global `code` chip border/padding/fill so block code renders with one clean border at full width.
    > code {
      display:       block;
      margin:        0;
      padding:       0;
      border:        0;
      border-radius: 0;
      background:    none;
      font:          inherit;
      color:         inherit;
    }
  }

  &--wrap {
    white-space: pre-wrap;
    word-break:  break-word;
  }

  &--balance {
    word-break: break-all;
    text-wrap:  balance;
  }
}

// The block's box for its copy control: positioned, so the control keeps to the corner while the block scrolls. The
// block keeps the control's width free at its end, so no text is ever under it: a key line to copy has to be read whole.
// The control is 24 at 4 from the corner; 4 more keeps the text off it, and a one-line block is as tall as it.
.ui-code-copy {
  position:  relative;
  min-width: 0;

  > .ui-code--block {
    box-sizing:          border-box;
    min-height:          28px;
    padding-inline-end:  32px;
  }
}

// A phone's glyph is 28 at 5 from the corner, and always drawn: a one-line block is that tall, so the glyph stays on it.
@media (max-width: 760px) {
  .ui-code-copy > .ui-code--block { min-height: 34px; padding-inline-end: 40px; }
}
</style>
