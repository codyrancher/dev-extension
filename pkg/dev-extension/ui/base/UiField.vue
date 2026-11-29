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
.ui-field {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-1);
  min-width:      0;

  &__label {
    font-size:   12px;
    font-weight: 600;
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
