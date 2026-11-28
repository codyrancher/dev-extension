<script>
// The one field a secret is typed or pasted into: tokens, passwords, one-time and sign-in codes, an access
// key's secret half, a PEM block. Masked from the first character, with nothing that could show it again: no
// reveal, no copy, no clear, no count, no placeholder, and the value only ever a DOM property.
//
// `type="password"`, not a text field masked by CSS. Chromium hands a text field's value to assistive
// technology whatever the CSS draws (measured 2026-11-28 with Accessibility.getFullAXTree: a marker typed
// into `-webkit-text-security: disc` came back as the node's value, and from a password field as bullets),
// so a screen reader in a recording would have read the token aloud. A multi-line field cannot be a
// password field, so there is none: a PEM block pasted here loses its line breaks, and the caller puts
// them back (ovpn-profile.mjs, ovpnPem).
//
// `data-secret` carries the connection's id, never the value, so a recording can box every one by selector
// and a test can find them all. The password managers' opt-outs keep their dropdowns away from it.
export default {
  name: 'UiSecretInput',

  inheritAttrs: false,

  props: {
    modelValue: {
      type:    String,
      default: '',
    },

    /** The field's accessible name when no `<label for>` names it. */
    ariaLabel: {
      type:    String,
      default: '',
    },

    /** What it is a secret of: the connection's id, written to `data-secret`. */
    connection: {
      type:    String,
      default: 'secret',
    },

    /** The id a `<label for>` points at. */
    id: {
      type:    String,
      default: '',
    },

    /** The ids of the lines that describe it (its result line, the storage line). */
    describedby: {
      type:    String,
      default: '',
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    /** Kept as typed and not editable while a check runs: still masked, still focusable. */
    readonly: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:modelValue', 'enter'],

  // The value is set as the element's property only, never bound: a bound `value` reached the DOM as an attribute in
  // this build (measured 2026-11-28, a marker typed into the field was found in `input[value]`), which a page dump,
  // a recording's DOM snapshot or an extension reading attributes would carry.
  watch: {
    modelValue(now) {
      const el = this.$refs.input;

      if (el && el.value !== (now || '')) {
        el.value = now || '';
      }
    },
  },

  mounted() {
    if (this.modelValue && this.$refs.input) {
      this.$refs.input.value = this.modelValue;
    }
  },

  methods: {
    focus() {
      this.$refs.input?.focus?.();
    },

    /** Select what is in it, so a paste replaces a value the provider refused. */
    select() {
      this.$refs.input?.select?.();
    },

    clear() {
      if (this.$refs.input) {
        this.$refs.input.value = '';
      }
      this.$emit('update:modelValue', '');
    },

    /** Nothing leaves the field by the clipboard or by dragging. */
    refuse(event) {
      event.preventDefault();
    },
  },
};
</script>

<template>
  <input
    :id="id || undefined"
    ref="input"
    class="ui-secret-input"
    type="password"
    name="dev-secret-field"
    :data-secret="connection"
    :aria-label="ariaLabel || undefined"
    :aria-describedby="describedby || undefined"
    :disabled="disabled"
    :readonly="readonly"
    autocomplete="off"
    autocorrect="off"
    autocapitalize="off"
    spellcheck="false"
    data-1p-ignore="true"
    data-lpignore="true"
    data-bwignore="true"
    data-form-type="other"
    @input="$emit('update:modelValue', $event.target.value)"
    @keydown.enter="$emit('enter')"
    @copy="refuse"
    @cut="refuse"
    @dragstart="refuse"
  >
</template>

<style lang="scss" scoped>
.ui-secret-input {
  width:          100%;
  height:         40px;
  padding:        0 12px;
  // A control's boundary, 3:1 on what it sits on (WCAG 1.4.11), the same in every state: a refused value is
  // said by the line under the field, never by a red border.
  border:         1px solid var(--dev-control-border);
  border-radius:  var(--dev-r-ctl);
  background:     var(--input-bg, var(--body-bg));
  color:          var(--body-text);
  font-size:      14px;
  letter-spacing: 2px;
  box-sizing:     border-box;

  // Dev's one ring, and important for the same reason as UiInput's: Rancher's own input focus rule outranks a class.
  &:focus {
    outline:        var(--dev-focus-ring) !important;
    outline-offset: var(--dev-focus-offset) !important;
    border-color:   var(--dev-accent) !important;
  }

  &:disabled {
    opacity: 0.55;
    cursor:  not-allowed;
  }

  &::-ms-reveal,
  &::-ms-clear {
    display: none;
  }

  // A phone: a 44px target, and 16px type so iOS does not zoom the page when the field takes focus.
  @media (max-width: 760px) {
    height:    44px;
    font-size: 16px;
  }
}
</style>
