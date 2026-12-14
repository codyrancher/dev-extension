<script>
// An on/off switch: a button with the `switch` role, its label, and "On" or "Off" in words beside the track, so
// colour is never the only signal. Space and Enter toggle it, as a button does. It emits the new value and holds
// no state of its own: the caller's store decides what it shows, and may say "Saving…" through `busy`.
export default {
  name: 'UiSwitch',

  props: {
    modelValue: {
      type:    Boolean,
      default: false,
    },

    /** What it switches, read with its state: "Interrupt duty". */
    label: {
      type:    String,
      default: '',
    },

    /** While the change is being saved: the switch shows it and takes no second press. */
    busy: {
      type:    Boolean,
      default: false,
    },

    disabled: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:modelValue'],

  methods: {
    toggle() {
      if (!this.disabled && !this.busy) {
        this.$emit('update:modelValue', !this.modelValue);
      }
    },

    focus() {
      (this.$refs.btn || this.$el)?.focus?.();
    },
  },
};
</script>

<template>
  <div
    v-if="$slots.action"
    class="ui-switch-row"
    :class="{ 'ui-switch--on': modelValue, 'ui-switch--busy': busy }"
  >
    <button
      ref="btn"
      type="button"
      role="switch"
      class="ui-switch ui-switch--split"
      :aria-checked="modelValue ? 'true' : 'false'"
      :aria-busy="busy ? 'true' : undefined"
      :disabled="disabled"
      @click="toggle"
    >
      <span class="ui-switch__label">
        {{ label }}
        <slot name="indicator" />
      </span>
    </button>
    <span class="ui-switch__action">
      <slot name="action" />
    </span>
    <button
      type="button"
      class="ui-switch__control"
      aria-hidden="true"
      tabindex="-1"
      :disabled="disabled"
      @click="toggle"
    >
      <span class="ui-switch__track">
        <span class="ui-switch__thumb" />
      </span>
      <span class="ui-switch__state">{{ busy ? 'Saving…' : (modelValue ? 'On' : 'Off') }}</span>
    </button>
  </div>
  <button
    v-else
    ref="btn"
    type="button"
    role="switch"
    class="ui-switch"
    :class="{ 'ui-switch--on': modelValue, 'ui-switch--busy': busy }"
    :aria-checked="modelValue ? 'true' : 'false'"
    :aria-busy="busy ? 'true' : undefined"
    :disabled="disabled"
    @click="toggle"
  >
    <span class="ui-switch__label">
      {{ label }}
      <slot name="indicator" />
    </span>
    <span
      class="ui-switch__track"
      aria-hidden="true"
    >
      <span class="ui-switch__thumb" />
    </span>
    <span class="ui-switch__state">{{ busy ? 'Saving…' : (modelValue ? 'On' : 'Off') }}</span>
  </button>
</template>

<style lang="scss" scoped>
.ui-switch-row {
  display:       flex;
  align-items:   center;
  gap:           8px;
  width:         100%;
  min-height:    30px;
  border-radius: var(--dev-r-xs);
  color:         var(--body-text);
  font:          inherit;
  font-size:     13px;

  @media (hover: hover) {
    &:has(.ui-switch--split:hover, .ui-switch__control:hover) {
      background: var(--nav-hover, var(--accent-btn));
    }
  }
}

.ui-switch {
  display:       flex;
  align-items:   center;
  gap:           8px;
  width:         100%;
  min-height:    30px;
  padding:       5px var(--dev-space-4);
  border:        0;
  border-radius: var(--dev-r-xs);
  background:    transparent;
  color:         var(--body-text);
  font:          inherit;
  font-size:     13px;
  text-align:    left;
  cursor:        pointer;

  &--split {
    flex:          0 0 auto;
    width:         auto;
    min-width:     0;
    padding-right: 0;

    &:hover:not(:disabled) {
      background: transparent;
    }
  }

  &__action {
    flex:        0 0 auto;
    display:     inline-flex;
    align-items: center;
    white-space: nowrap;
  }

  &__control {
    margin-left: auto;
    flex:        0 0 auto;
    display:     inline-flex;
    align-items: center;
    gap:         8px;
    min-height:  30px;
    padding:     5px var(--dev-space-4) 5px 0;
    border:      0;
    background:  transparent;
    color:       inherit;
    font:        inherit;
    cursor:      pointer;

    &:disabled {
      opacity: 0.5;
      cursor:  default;
    }
  }

  &:hover:not(:disabled) {
    background: var(--nav-hover, var(--accent-btn));
  }

  &:focus-visible {
    outline:        2px solid var(--dev-accent);
    outline-offset: -2px;
  }

  &:disabled {
    opacity: 0.5;
    cursor:  default;
  }

  &__label {
    flex:        1 1 auto;
    display:     inline-flex;
    align-items: center;
    gap:         var(--dev-space-3);
    min-width:   0;
  }

  &__track {
    position:      relative;
    flex:          0 0 auto;
    width:         28px;
    height:        16px;
    border-radius: 8px;
    border:        1px solid var(--muted);
    box-sizing:    border-box;
    transition:    background 0.12s ease, border-color 0.12s ease;
  }

  &__thumb {
    position:      absolute;
    top:           2px;
    left:          2px;
    width:         10px;
    height:        10px;
    border-radius: 50%;
    background:    var(--muted);
    transition:    left 0.12s ease, background 0.12s ease;
  }

  &--on &__track {
    background:   var(--dev-accent);
    border-color: var(--dev-accent);
  }

  &--on &__thumb {
    left:       14px;
    background: var(--dev-on-accent);
  }

  &__state {
    min-width:   30px;
    font-weight: 600;
    text-align:  right;
  }

  @media (prefers-reduced-motion: reduce) {
    &__track,
    &__thumb {
      transition: none;
    }
  }
}
</style>
