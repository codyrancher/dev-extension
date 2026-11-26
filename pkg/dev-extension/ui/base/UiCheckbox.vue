<script>
// Accessible checkbox with optional label.
export default {
  name: 'UiCheckbox',

  props: {
    modelValue: {
      type:    Boolean,
      default: false,
    },

    label: {
      type:    String,
      default: '',
    },

    disabled: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:modelValue'],
};
</script>

<template>
  <label
    class="ui-checkbox"
    :class="{ 'ui-checkbox--disabled': disabled }"
  >
    <input
      type="checkbox"
      class="ui-checkbox__input"
      :checked="modelValue"
      :disabled="disabled"
      @change="$emit('update:modelValue', $event.target.checked)"
    >
    <span
      v-if="label || $slots.default"
      class="ui-checkbox__label"
    >
      <slot>{{ label }}</slot>
    </span>
  </label>
</template>

<style lang="scss" scoped>
.ui-checkbox {
  display:     inline-flex;
  align-items: center;
  gap:         var(--dev-space-2);
  margin:      0;
  cursor:      pointer;
  font-size:   13px;
  color:       var(--body-text);

  &--disabled {
    opacity: 0.55;
    cursor:  not-allowed;
  }

  &__input {
    flex:   0 0 auto;
    margin: 0;
  }
}
</style>
