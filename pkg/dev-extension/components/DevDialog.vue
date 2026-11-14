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

export default {
  name: 'DevDialog',

  components: { DevModal, RcButton },

  props: {
    title:        { type: String, required: true },
    message:      { type: String, default: '' },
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
    placeholder:  { type: String, default: '' },
    value:        { type: String, default: '' },
    confirmLabel: { type: String, default: 'OK' },
    cancelLabel:  { type: String, default: 'Cancel' },
    /** A destructive confirmation: the confirm button is red. */
    danger:       { type: Boolean, default: false },
    /**
     * The answer is being acted on: the confirm button spins and neither button can be pressed
     * again. Set by ask.ts for a question asked with `work`, so a delete that takes a few seconds
     * is seen to be happening in the dialog that asked for it.
     */
    busy:         { type: Boolean, default: false },
  },

  emits: ['confirm', 'cancel'],

  data() {
    return { text: this.value };
  },

  mounted() {
    this.$nextTick(() => (this.$refs.box || this.$refs.ok)?.focus());
  },

  methods: {
    confirm() {
      if (this.busy) {
        return;
      }
      if (this.input && !this.optional && !this.text.trim()) {
        this.$refs.box?.focus();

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
      {{ message }}
    </p>
    <input
      v-if="input"
      ref="box"
      v-model="text"
      type="text"
      class="dev-dialog__input"
      :placeholder="placeholder"
      @keydown.enter.prevent="confirm"
    >
    <template #footer>
      <RcButton
        ref="ok"
        variant="primary"
        type="button"
        class="dev-dialog__ok"
        :class="{ 'dev-dialog__ok--danger': danger }"
        :disabled="busy"
        @click="confirm"
      >
        <i
          v-if="busy"
          class="icon icon-spinner icon-spin"
        />
        {{ confirmLabel }}
      </RcButton>
      <RcButton
        variant="secondary"
        type="button"
        :disabled="busy"
        @click="$emit('cancel')"
      >
        {{ cancelLabel }}
      </RcButton>
    </template>
  </DevModal>
</template>

<style lang="scss" scoped>
.dev-dialog {
  &__message { margin: 0; font-size: 13px; color: var(--muted); line-height: 1.5; }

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
 * Red, for a confirmation that destroys something. RcButton has no such variant, so its primary is
 * recoloured: from its own class down, which outranks the variant's scoped rules.
 */
.dev-dialog__ok--danger.rc-button,
.dev-dialog__ok--danger.rc-button:hover {
  background:   var(--error);
  border-color: var(--error);
  color:        var(--error-text, #fff);
}

.dev-dialog__ok--danger.rc-button:hover { filter: brightness(1.08); }
</style>
