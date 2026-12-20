<script>
// Accessible radio button group on the token spacing scale: the theme's color, and a 44px row per choice on a phone.
export default {
  name: 'UiRadioGroup',

  props: {
    modelValue: {
      type:    String,
      default: '',
    },

    /**
     * Array of `{ value: string, label: string, description?: string, disabled?: boolean }`. `description` is a muted
     * second line under the label, in the same row and the same press (Add a machine's sign-in choice).
     */
    options: {
      type:     Array,
      required: true,
    },

    direction: {
      type:      String,
      default:   'column',
      validator: (v) => ['column', 'row'].includes(v),
    },
  },

  emits: ['update:modelValue'],
};
</script>

<template>
  <div
    class="ui-radio-group"
    :class="`ui-radio-group--${ direction }`"
    role="radiogroup"
  >
    <label
      v-for="opt in options"
      :key="opt.value"
      class="ui-radio-group__option"
      :class="{ 'ui-radio-group__option--disabled': opt.disabled, 'ui-radio-group__option--described': !!opt.description }"
    >
      <input
        type="radio"
        class="ui-radio-group__input"
        :value="opt.value"
        :checked="modelValue === opt.value"
        :disabled="!!opt.disabled"
        @change="$emit('update:modelValue', opt.value)"
      >
      <span
        v-if="opt.description"
        class="ui-radio-group__words"
      >
        <span>{{ opt.label }}</span>
        <span class="ui-radio-group__description">{{ opt.description }}</span>
      </span>
      <span v-else>{{ opt.label }}</span>
    </label>
  </div>
</template>

<style lang="scss" scoped>
.ui-radio-group {
  display: flex;
  gap:     var(--dev-space-2);

  &--column { flex-direction: column; }
  &--row    { flex-direction: row; flex-wrap: wrap; gap: var(--dev-space-4); }

  // A row of choices is a row of controls: each one a 28px target, not the 15px of its text.
  &--row &__option { min-height: var(--dev-control-sm); }

  &__option {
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
  }

  // A choice with a description: the radio beside the label's line, the description under the label.
  &__option--described { align-items: flex-start; }

  &__option--described &__input { margin-top: 1px; }

  &__words {
    display:        flex;
    flex-direction: column;
    gap:            2px;
  }

  &__description {
    font-size: 12px;
    color:     var(--muted);
  }

  // The theme's color, not the browser's blue, and the ring the other inputs show for the keyboard (the designer's
  // captures review, S1).
  &__input {
    margin:       0;
    flex:         0 0 auto;
    width:        16px;
    height:       16px;
    accent-color: var(--primary);
    cursor:       inherit;

    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: var(--dev-focus-offset);
    }
  }

  // A tap target on a phone: each choice is a 44px row, as buttons are there, with nothing between the rows to miss.
  @media (max-width: 760px) {
    &--column { gap: 0; }

    &__option,
    &--row &__option { min-height: 44px; }

    // Two lines are taller than 44px already; the padding keeps them off the next choice's.
    &__option--described { padding: var(--dev-space-1) 0; }
  }
}
</style>
