<script>
// The one field a secret is typed or pasted into: tokens, passwords, one-time and sign-in codes, an access
// key's secret half, a PEM block. Masked from the first character, and it stays so: no copy, no clear, no count, no
// placeholder, and the value only ever a DOM property. Only a `toggleable` one, in Settings, has an eye that shows it.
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

    /** Whether it has an eye that shows and hides what is in it, drawn while there is something in it. */
    toggleable: {
      type:    Boolean,
      default: false,
    },

    /** Whether the value is currently shown in plain text when `toggleable` is true. */
    shown: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:modelValue', 'enter', 'toggle'],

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

    /** Nothing leaves the field by the clipboard or by dragging unless it is toggled open to view. */
    refuse(event) {
      if (!this.toggleable || !this.shown) {
        event.preventDefault();
      }
    },
  },
};
</script>

<template>
  <div
    class="ui-secret-wrap"
    :class="{ 'ui-secret-wrap--toggleable': toggleable }"
  >
    <input
      :id="id || undefined"
      ref="input"
      class="ui-secret-input"
      :type="toggleable && shown ? 'text' : 'password'"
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
    <button
      v-if="toggleable && modelValue"
      type="button"
      class="ui-secret-toggle"
      :aria-label="shown ? `Hide ${ ariaLabel || 'secret' }` : `Show ${ ariaLabel || 'secret' }`"
      :aria-pressed="shown ? 'true' : 'false'"
      v-clean-tooltip="shown ? 'Hide' : 'Show'"
      :data-testid="`secret-toggle-${ connection }`"
      @click="$emit('toggle')"
    >
      <svg
        v-if="shown"
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.35"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M2 2l12 12M6.5 6.5a2.12 2.12 0 0 0 3 3M4.2 4.3C2.8 5.3 1.8 6.8 1.3 8c1.1 2.6 3.7 4.7 6.7 4.7 1.3 0 2.5-.4 3.6-1.1M8 3.3c3 0 5.6 2.1 6.7 4.7-.4 1-1.1 2-2 2.8" />
      </svg>
      <svg
        v-else
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.35"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M1.3 8c1.1-2.6 3.7-4.7 6.7-4.7s5.6 2.1 6.7 4.7c-1.1 2.6-3.7 4.7-6.7 4.7S2.4 10.6 1.3 8Z" />
        <circle
          cx="8"
          cy="8"
          r="2.2"
        />
      </svg>
    </button>
  </div>
</template>

<style lang="scss" scoped>
.ui-secret-wrap {
  position:    relative;
  display:     flex;
  align-items: center;
  width:       100%;

  &--toggleable .ui-secret-input {
    padding-right: 40px;
  }
}

.ui-secret-toggle {
  position:        absolute;
  top:             50%;
  right:           4px;
  transform:       translateY(-50%);
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  width:           30px;
  height:          30px;
  min-height:      0;
  padding:         0;
  margin:          0;
  border:          0;
  border-radius:   calc(var(--dev-r-ctl) - 2px);
  background:      transparent;
  color:           var(--muted);
  cursor:          pointer;
  transition:      background 0.12s ease, color 0.12s ease;

  &:hover {
    background: var(--dev-row-hover, var(--accent-btn));
    color:      var(--body-text);
  }
}

.ui-secret-input {
  width:          100%;
  height:         var(--dev-ctl-md, 38px);
  padding:        0 12px;
  // A control's boundary, 3:1 on what it sits on (WCAG 1.4.11), the same in every state: a refused value is
  // said by the line under the field, never by a red border.
  border:         1px solid var(--dev-control-border);
  border-radius:  var(--dev-r-ctl);
  background:     var(--input-bg, var(--body-bg));
  color:          var(--body-text);
  font-size:      13px;
  letter-spacing: 2px;
  box-sizing:     border-box;

  &[type="text"] {
    letter-spacing: normal;
    font-family:    var(--font-mono, monospace);
    font-size:      12px;
  }

  // Dev's one ring, and important for the same reason as UiInput's: Rancher's own input focus rule outranks a class.
  &:focus {
    outline:        var(--dev-focus-ring) !important;
    outline-offset: var(--dev-focus-offset) !important;
    border-color:   var(--dev-accent) !important;
  }

  &:read-only:not(:disabled) {
    border-color: var(--dev-card-border, var(--border));
    background:   color-mix(in srgb, var(--body-text) 3%, var(--input-bg, var(--body-bg)));
    color:        var(--dev-text-secondary, var(--body-text));
    cursor:       default;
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
