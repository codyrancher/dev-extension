<script>
// Text that copies itself when pressed: a prompt or a command meant to be pasted somewhere else.
// Set off as a quote - a bar down its left edge - rather than boxed, so it sits in a card without
// a box inside a box. Lit under the pointer so it reads as pressable, and says "Copied" after
// itself for a moment once it has been.
export default {
  name: 'UiCopyText',

  props: {
    /** What is shown and copied. */
    text: {
      type:     String,
      required: true,
    },

    /** In the monospace face, for something that is typed rather than read. */
    mono: {
      type:    Boolean,
      default: false,
    },

    /** What pressing it does, for a screen reader; the text itself follows it. */
    label: {
      type:    String,
      default: 'Copy',
    },
  },

  emits: ['copied'],

  data() {
    return { copied: false };
  },

  beforeUnmount() {
    clearTimeout(this.copiedTimer);
  },

  methods: {
    /** Copy the text; where the clipboard refuses, select it so Ctrl+C does. */
    async copy() {
      try {
        await navigator.clipboard.writeText(this.text);
        this.copied = true;
        clearTimeout(this.copiedTimer);
        this.copiedTimer = setTimeout(() => {
          this.copied = false;
        }, 1500);
        this.$emit('copied');
      } catch {
        const range = document.createRange();

        range.selectNodeContents(this.$refs.text);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
    },
  },
};
</script>

<template>
  <button
    type="button"
    class="ui-copy-text"
    :class="{ 'ui-copy-text--mono': mono }"
    :aria-label="`${ label }: ${ text }`"
    @click="copy"
  >
    <span
      ref="text"
      class="ui-copy-text__text"
    >{{ text }}</span>
    <span
      class="ui-copy-text__done"
      role="status"
    >{{ copied ? 'Copied' : '' }}</span>
  </button>
</template>

<style lang="scss" scoped>
.ui-copy-text {
  display:       block;
  width:         100%;
  margin:        0;
  padding:       2px 0 2px 10px;
  border:        none;
  // It is a button: its one edge is a control's, 3:1 on what it sits on (WCAG 1.4.11).
  border-left:   2px solid var(--dev-control-border);
  border-radius: 0;
  background:    transparent;
  color:         var(--body-text);
  font:          inherit;
  font-size:     13px;
  line-height:   1.45;
  text-align:    left;
  cursor:        pointer;

  &--mono {
    font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size:   12px;
  }

  &__text {
    white-space: pre-wrap;
    word-break:  break-word;
  }

  &__done {
    margin-left: var(--dev-space-2);
    font-family: inherit;
    font-size:   11px;
    color:       var(--muted);

    // Empty but there, so the live region is in place before it has anything to say.
    &:empty {
      margin-left: 0;
    }
  }

  &:hover {
    border-left-color: var(--dev-accent);
    color:             var(--dev-accent);
  }

  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: 2px;
  }
}
</style>
