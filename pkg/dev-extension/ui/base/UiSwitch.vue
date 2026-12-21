<script>
// An on/off switch: a button with the `switch` role, its label, and "On" or "Off" in words beside the track, so
// colour is never the only signal. Space and Enter toggle it, as a button does. It emits the new value and holds
// no state of its own: the caller's store decides what it shows, and may say "Saving…" through `busy`.
import UiText from './UiText.vue';

// Each switch's description has an id of its own, so its aria-describedby cannot name another switch's.
let described = 0;

export default {
  name: 'UiSwitch',

  components: { UiText },

  // What the caller sets (a testid, a listener) lands on the switch itself, as it did before the description wrapped
  // it: the button, or the row a split switch is.
  inheritAttrs: false,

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

    /**
     * Why it is as it is, under the label at the label's inset and read with the switch through aria-describedby:
     * "This page is your hook." Words, or `{ text, tone }` in a text tone (muted when none); several lines are a list.
     * A line in the error tone is announced when it appears, as a failure to save is.
     */
    description: {
      type:    [String, Object, Array],
      default: '',
    },
  },

  emits: ['update:modelValue'],

  data() {
    return { descriptionId: `ui-switch-description-${ ++described }` };
  },

  computed: {
    lines() {
      return [].concat(this.description || []).map((line) => (typeof line === 'string' ? { text: line } : line || {}))
        .filter((line) => line.text).map((line) => ({ text: line.text, tone: line.tone || 'muted' }));
    },

    describedBy() {
      return this.lines.length ? this.descriptionId : undefined;
    },
  },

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
  <!-- Always drawn, so a description that appears (a failure to save) does not remake the switch under the focus. -->
  <div class="ui-switch-field">
    <div
      v-if="$slots.action"
      v-bind="$attrs"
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
        :aria-describedby="describedBy"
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
      v-bind="$attrs"
      type="button"
      role="switch"
      class="ui-switch"
      :class="{ 'ui-switch--on': modelValue, 'ui-switch--busy': busy }"
      :aria-checked="modelValue ? 'true' : 'false'"
      :aria-busy="busy ? 'true' : undefined"
      :aria-describedby="describedBy"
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
    <span
      v-if="lines.length"
      :id="descriptionId"
      class="ui-switch__description"
    >
      <UiText
        v-for="(line, i) in lines"
        :key="i"
        size="xs"
        :tone="line.tone"
        :role="line.tone === 'error' ? 'alert' : undefined"
      >
        {{ line.text }}
      </UiText>
    </span>
  </div>
</template>

<style lang="scss" scoped>
.ui-switch-field {
  display:        flex;
  flex-direction: column;
  width:          100%;
  min-width:      0;
}

// Under the label and at its inset, so it reads as the switch's own line rather than one beside it.
.ui-switch__description {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-1);
  padding:        0 var(--dev-space-4) var(--dev-space-2);
}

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
