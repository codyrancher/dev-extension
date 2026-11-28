<script>
// The one line under a field that says what happened to it: checking, accepted, or why not, in one
// sentence and its fix. A polite live region with its height kept while empty, so a screen reader hears
// "Checking…" and then the outcome, and the form under it does not jump when the sentence arrives.
//
// The words carry the meaning and a leading glyph repeats it; the tone only supports them. No banner, no
// toast, no colored box: a result is text where the person is looking.
const GLYPHS = {
  done: 'icon-checkmark', error: 'icon-warning', attention: 'icon-info',
};

export default {
  name: 'UiResultLine',

  props: {
    /** `secondary` (checking, or a note), `done`, `attention` or `error`. */
    tone: {
      type:      String,
      default:   'secondary',
      validator: (v) => ['secondary', 'done', 'attention', 'error'].includes(v),
    },

    /** A check is running: a spinner leads the sentence. */
    busy: {
      type:    Boolean,
      default: false,
    },

    /** For `aria-describedby` on the field it is about. */
    id: {
      type:    String,
      default: '',
    },
  },

  computed: {
    glyph() {
      return this.busy ? 'icon-spinner icon-spin' : (GLYPHS[this.tone] || '');
    },

    filled() {
      return !!this.$slots.default || this.busy;
    },
  },
};
</script>

<template>
  <p
    :id="id || undefined"
    class="ui-result-line"
    :class="`ui-result-line--${ tone }`"
    role="status"
    aria-live="polite"
    data-result-line
  >
    <i
      v-if="filled && glyph"
      :class="`icon ${ glyph } ui-result-line__glyph`"
      aria-hidden="true"
    />
    <span class="ui-result-line__text">
      <slot />
    </span>
  </p>
</template>

<style lang="scss" scoped>
.ui-result-line {
  display:     flex;
  align-items: flex-start;
  gap:         6px;
  min-height:  20px;
  margin:      0;
  font-size:   13px;
  line-height: 20px;

  &__glyph {
    flex:        0 0 auto;
    margin-top:  3px;
    font-size:   13px;
    line-height: 1;
  }

  &__text {
    min-width:     0;
    overflow-wrap: anywhere;
  }

  &--secondary { color: var(--dev-text-secondary); }
  &--done      { color: var(--status-done); }
  &--attention { color: var(--status-attention); }
  &--error     { color: var(--status-error); }
}
</style>
