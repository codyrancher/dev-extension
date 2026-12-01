<script>
// Form field wrapper: label, required mark, control slot, hint, and validation error.
export default {
  name: 'UiField',

  props: {
    label: {
      type:    String,
      default: '',
    },

    hint: {
      type:    String,
      default: '',
    },

    error: {
      type:    String,
      default: '',
    },

    tooltip: {
      type:    String,
      default: '',
    },

    required: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <div class="ui-field">
    <label
      v-if="label"
      class="ui-field__label"
      v-clean-tooltip="tooltip || undefined"
    >
      {{ label }}
      <span
        v-if="required"
        class="ui-field__req"
        aria-hidden="true"
      >*</span>
    </label>
    <slot />
    <p
      v-if="error"
      class="ui-field__error"
      role="alert"
    >
      {{ error }}
    </p>
    <p
      v-else-if="hint"
      class="ui-field__hint"
    >
      {{ hint }}
    </p>
  </div>
</template>

<style lang="scss" scoped>
// The gap clears a focused control's ring (2px wide, 2px out from its border), and the label's line box holds its own
// descenders: at 2px with Rancher's tight label line, the ring was drawn over "ghp_"'s underscore (the fresh-install
// test, L2).
.ui-field {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-3);
  min-width:      0;

  &__label {
    font-size:   12px;
    font-weight: 600;
    line-height: 1.4;
    color:       var(--input-label, var(--muted));
    margin:      0;
  }

  &__req { color: var(--status-error); }

  &__hint {
    margin:    0;
    font-size: 12px;
    color:     var(--muted);
  }

  &__error {
    margin:    0;
    font-size: 12px;
    color:     var(--status-error);
  }
}
</style>
