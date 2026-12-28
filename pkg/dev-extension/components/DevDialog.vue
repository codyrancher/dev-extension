<script>
// A small dialog of this product's own: a question, an optional answer box, two buttons.
//
// The browser's prompt() and confirm() ask the same things in the browser's chrome, which
// looks like nothing else on the page and cannot be styled. This is a DevModal - the one
// dialog - with the question in it: Escape, the veil, focus and the phone's full screen are
// that component's. What is here is the question, the box, and Enter. The buttons are Rancher's
// own, as every other dialog's are.
import { RcButton } from '@components/RcButton';
import DevModal from './DevModal.vue';
import UiField from '../ui/base/UiField.vue';

/**
 * `text` as pieces, each of `whole`'s words a piece of its own (`whole: true`) where it stands as a word, not inside a
 * longer one; the longest first, so a name that holds another (`m-dev-2`, `m-dev`) stays one piece.
 */
function wholePieces(text, whole) {
  const words = (whole || []).map((w) => String(w || '')).filter(Boolean).sort((a, b) => b.length - a.length);

  if (!words.length) {
    return [{ text, whole: false }];
  }
  const pattern = new RegExp(`(?<![\\w-])(${ words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') })(?![\\w-])`);

  // split's capturing group puts each word found at an odd index.
  return String(text).split(pattern).map((piece, i) => ({ text: piece, whole: i % 2 === 1 }));
}

export default {
  name: 'DevDialog',

  components: { DevModal, RcButton, UiField },

  props: {
    title:        { type: String, required: true },
    message:      { type: String, default: '' },
    /** A second paragraph under the message, for what the person has to do themselves afterwards (removing a machine). */
    note:         { type: String, default: '' },
    /**
     * Words in the message and the note that must not break where they hold a hyphen: a machine's name, a key's
     * comment. Each moves to the next line whole; one wider than the dialog still breaks, as the message's last resort.
     */
    whole:        { type: Array, default: () => [] },
    /** Ask for text: the box, its placeholder and its starting value. */
    input:        { type: Boolean, default: false },
    /**
     * Whether the box may be left empty.
     *
     * Off by default, because the first thing a box is usually for is a name, and confirming a
     * rename with nothing in it is a mistake rather than a choice. On, an empty box is an
     * answer: the review's own body is the case - most reviews say nothing above their line
     * comments, and refusing to submit until something is typed turns an optional sentence
     * into a required one. Without this the confirm silently refocused the box and the dialog
     * could not be got past at all.
     */
    optional:     { type: Boolean, default: false },
    /** Optional label wrapping the text input in UiField (G4). */
    inputLabel:   { type: String, default: '' },
    placeholder:  { type: String, default: '' },
    value:        { type: String, default: '' },
    confirmLabel: { type: String, default: 'OK' },
    /** A destructive confirmation: the confirm button is red. */
    danger:       { type: Boolean, default: false },
    /**
     * The answer is being acted on: the confirm button spins and neither button can be pressed
     * again. Set by ask.ts for a question asked with `work`, so a delete that takes a few seconds
     * is seen to be happening in the dialog that asked for it.
     */
    busy:         { type: Boolean, default: false },
    /** Why the last confirm did not work: the dialog is still up, and confirming tries again (ask.ts, `failed`). */
    error:        { type: String, default: '' },
  },

  emits: ['confirm', 'cancel'],

  data() {
    return { text: this.value };
  },

  computed: {
    confirmDisabled() {
      return this.busy || (this.input && !this.optional && !this.text.trim());
    },
  },

  watch: {
    // The button was disabled while the work ran, which drops its focus: it takes it back to be pressed again.
    busy(now) {
      if (!now && this.error) {
        this.$nextTick(() => this.$refs.ok?.focus());
      }
    },
  },

  mounted() {
    this.$nextTick(() => (this.$refs.box || this.$refs.ok)?.focus());
  },

  methods: {
    piecesOf(text) {
      return wholePieces(text, this.whole);
    },

    confirm() {
      if (this.confirmDisabled) {
        if (this.input && !this.optional && !this.text.trim()) {
          this.$refs.box?.focus();
        }

        return;
      }
      this.$emit('confirm', this.text.trim());
    },
  },
};
</script>

<template>
  <DevModal
    :title="title"
    @close="$emit('cancel')"
  >
    <p
      v-if="message"
      class="dev-dialog__message"
    >
      <template
        v-for="(piece, i) in piecesOf(message)"
        :key="i"
      >
        <span
          v-if="piece.whole"
          class="dev-dialog__whole"
        >{{ piece.text }}</span>
        <template v-else>{{ piece.text }}</template>
      </template>
    </p>
    <p
      v-if="note"
      class="dev-dialog__message"
      data-testid="dev-dialog-note"
    >
      <template
        v-for="(piece, i) in piecesOf(note)"
        :key="i"
      >
        <span
          v-if="piece.whole"
          class="dev-dialog__whole"
        >{{ piece.text }}</span>
        <template v-else>{{ piece.text }}</template>
      </template>
    </p>
    <UiField
      v-if="input"
      :label="inputLabel"
      :required="Boolean(inputLabel) && !optional"
    >
      <input
        ref="box"
        v-model="text"
        type="text"
        class="dev-dialog__input"
        :placeholder="placeholder"
        @keydown.enter.prevent="confirm"
      >
    </UiField>
    <p
      v-if="error"
      class="dev-dialog__error"
      role="alert"
      data-testid="dev-dialog-error"
    >
      {{ error }}
    </p>
    <template #footer>
      <RcButton
        ref="ok"
        variant="primary"
        type="button"
        class="dev-dialog__ok"
        :class="{ 'dev-dialog__ok--danger': danger }"
        :disabled="confirmDisabled"
        @click="confirm"
      >
        <i
          v-if="busy"
          class="icon icon-spinner icon-spin"
        />
        {{ confirmLabel }}
      </RcButton>
    </template>
  </DevModal>
</template>

<style lang="scss" scoped>
.dev-dialog {
  // Anywhere: a long name or path in a message breaks inside the dialog rather than running past its edge.
  &__message { margin: 0; font-size: 13px; color: var(--muted); line-height: 1.5; overflow-wrap: anywhere; }

  &__error { margin: 0; font-size: 13px; color: var(--status-error); line-height: 1.5; overflow-wrap: anywhere; }

  // One box: it goes to the next line whole rather than breaking at its hyphen, and breaks inside only when it is
  // wider than the dialog (nowrap would run it past the edge instead).
  &__whole { display: inline-block; }

  &__input {
    width:         100%;
    height:        36px;
    padding:       0 10px;
    font-size:     13px;
    font-family:   monospace;
    background:    var(--body-bg);
    color:         var(--body-text);
    border:        1px solid var(--border);
    border-radius: var(--r-sm);

    &:focus { outline: none; border-color: var(--dev-accent); }
  }
}

/*
 * A confirmation that destroys something, drawn as the library draws a danger button (UiButton `danger`): never filled,
 * the error color's label and border on the dialog's own surface, 4.5:1 or more in both themes, and an error tint under
 * a pointer and while focused. RcButton has no such variant, and its primary has no border of its own to color, so
 * the border is drawn here, as the secondary's (solid 1px). Its primary is redrawn from its own class down, which
 * outranks the variant's scoped rules; focused as well, because the dialog focuses this button when it opens and the
 * variant's :focus rule outranks a plain one. The focus ring stays the variant's.
 */
.dev-dialog__ok--danger.rc-button,
.dev-dialog__ok--danger.rc-button:hover,
.dev-dialog__ok--danger.rc-button:focus,
.dev-dialog__ok--danger.rc-button.focused,
.dev-dialog__ok--danger.rc-button._hover {
  background: transparent;
  border:     solid 1px var(--status-error, var(--error));
  color:      var(--status-error, var(--error));
}

.dev-dialog__ok--danger.rc-button:hover,
.dev-dialog__ok--danger.rc-button:focus,
.dev-dialog__ok--danger.rc-button.focused,
.dev-dialog__ok--danger.rc-button._hover {
  background: color-mix(in srgb, var(--status-error, var(--error)) 10%, transparent);
}

@media (max-width: 760px) {
  .dev-dialog__ok.rc-button {
    width:           100%;
    justify-content: center;
  }
}
</style>
