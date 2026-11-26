<script>
// Horizontal progress stepper with numbered/checked circular nodes, connecting lines,
// active/done/repeated/selected states, optional round badge, and per-step corner action slot.
export default {
  name: 'UiStepper',

  props: {
    /**
     * Ordered steps: `{ key, label, state?: 'done' | 'active' | 'upcoming' | 'repeated', selected?: boolean, badge?: string, title?: string }`.
     */
    steps: {
      type:     Array,
      required: true,
    },

    /** Whether steps can be clicked. */
    interactive: {
      type:    Boolean,
      default: false,
    },

    /** Compact density for embedded table rows. */
    tight: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['select'],
};
</script>

<template>
  <ol
    class="ui-stepper"
    :class="{ 'ui-stepper--tight': tight }"
  >
    <li
      v-for="(step, index) in steps"
      :key="step.key"
      class="ui-stepper__step"
      :class="{
        'ui-stepper__step--done':     step.state === 'done',
        'ui-stepper__step--active':   step.state === 'active',
        'ui-stepper__step--upcoming': !step.state || step.state === 'upcoming',
        'ui-stepper__step--repeated': step.state === 'repeated',
        'ui-stepper__step--selected': !!step.selected,
      }"
    >
      <button
        type="button"
        class="ui-stepper__btn"
        :data-step="step.key"
        :disabled="!interactive"
        :title="step.title || undefined"
        @click="$emit('select', { step, index })"
      >
        <span class="ui-stepper__dot">
          <i
            v-if="step.state === 'done' || step.state === 'repeated'"
            class="icon icon-checkmark"
          />
          <span v-else>{{ index + 1 }}</span>
        </span>
        <span class="ui-stepper__label">{{ step.label }}</span>
        <span
          v-if="step.badge"
          class="ui-stepper__badge"
        >{{ step.badge }}</span>
      </button>
      <span
        v-if="$slots.after"
        class="ui-stepper__after"
      >
        <slot
          name="after"
          :step="step"
          :index="index"
        />
      </span>
    </li>
  </ol>
</template>

<style lang="scss" scoped>
.ui-stepper {
  display:    flex;
  list-style: none;
  margin:     var(--dev-space-2) 0 var(--dev-space-1);
  padding:    0 var(--dev-space-2);
  min-width:  0;
}

.ui-stepper__step {
  flex:     1 1 0;
  min-width: 0;
  position: relative;

  &::after {
    content:    '';
    position:   absolute;
    top:        13px;
    left:       50%;
    right:      -50%;
    height:     2px;
    background: var(--border);
  }

  &:last-child::after { display: none; }
  &--done::after { background: var(--dev-accent); }
}

.ui-stepper__btn {
  position:       relative;
  z-index:        1;
  display:        flex;
  flex-direction: column;
  align-items:    center;
  gap:            var(--dev-space-3);
  width:          100%;
  min-height:     0;
  padding:        0;
  border:         0;
  background:     transparent;
  color:          var(--muted);
  font:           inherit;
  line-height:    1.3;
  cursor:         pointer;

  &:disabled { cursor: default; }
}

.ui-stepper__dot {
  display:         flex;
  align-items:     center;
  justify-content: center;
  width:           26px;
  height:          26px;
  border-radius:   50%;
  border:          2px solid var(--border);
  background:      var(--body-bg);
  font-size:       12px;
  font-weight:     700;

  .icon { font-size: 12px; }
}

.ui-stepper__step--done .ui-stepper__dot {
  background:   var(--dev-accent);
  border-color: var(--dev-accent);
  color:        var(--dev-on-accent);
}

.ui-stepper__step--active .ui-stepper__dot {
  border-color: var(--status-attention);
  color:        var(--status-attention);
  box-shadow:   0 0 0 4px color-mix(in srgb, var(--status-attention) 18%, transparent);
}

.ui-stepper__step--repeated .ui-stepper__dot {
  border-style: dashed;
  opacity:      0.85;
}

.ui-stepper__label {
  font-size:   12px;
  line-height: 1.3;
  text-align:  center;
}

.ui-stepper__step--done .ui-stepper__label { color: var(--input-label, var(--body-text)); }
.ui-stepper__step--active .ui-stepper__label { color: var(--body-text); font-weight: 700; }
.ui-stepper__step--selected .ui-stepper__label { color: var(--body-text); text-decoration: underline; text-underline-offset: 3px; }
.ui-stepper__step--done .ui-stepper__btn:hover:not(:disabled) .ui-stepper__label { color: var(--body-text); }

.ui-stepper__badge {
  padding:        1px 6px;
  border:         1px solid var(--status-attention);
  border-radius:  var(--r-md, var(--dev-r-ctl));
  color:          var(--status-attention);
  font-size:      10px;
  font-weight:    700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  white-space:    nowrap;
}

.ui-stepper__after {
  position:   absolute;
  top:        -8px;
  left:       calc(50% + 10px);
  z-index:    2;
  opacity:    0;
  transition: opacity 0.12s ease;

  &:focus-within { opacity: 1; }
}

.ui-stepper__step:hover .ui-stepper__after,
.ui-stepper__after:has([aria-expanded='true']) {
  opacity: 1;
}

.ui-stepper--tight {
  margin:  var(--dev-space-1) 0;
  padding: 0;

  .ui-stepper__dot { width: 20px; height: 20px; font-size: 11px; }
  .ui-stepper__step::after { top: 10px; }
  .ui-stepper__btn { gap: var(--dev-space-2); }
  .ui-stepper__label { font-size: 11px; }
}

@media (max-width: 760px) {
  .ui-stepper {
    flex-direction: column;
    align-items:    stretch;
    gap:            0;
    padding:        0;
  }

  .ui-stepper__step {
    display:        flex;
    align-items:    center;
    flex:           0 0 auto;
    width:          100%;
    padding-bottom: 8px;

    &:last-child { padding-bottom: 0; }

    &::after {
      top:    34px;
      bottom: -2px;
      left:   12px;
      right:  auto;
      width:  2px;
      height: auto;
    }
  }

  .ui-stepper--tight .ui-stepper__step::after {
    top:  22px;
    left: 9px;
  }

  .ui-stepper__btn {
    flex-direction:  row;
    align-items:     center;
    justify-content: flex-start;
    gap:             12px;
    width:           100%;
    min-height:      36px;
    text-align:      left;

    &:disabled {
      min-height: 30px !important;
    }
  }

  .ui-stepper__label {
    text-align: left;
  }

  .ui-stepper__after {
    position:    static;
    opacity:     1;
    margin-left: auto;
  }
}
</style>
