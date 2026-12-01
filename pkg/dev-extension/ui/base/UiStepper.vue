<script>
// Horizontal progress stepper with numbered/checked circular nodes, connecting lines,
// active/done/repeated/selected states, optional round badge, and per-step action slot.
//
// ── workspace design (2026-11-27) ── `tight` is one 36px line: each node beside its label, the lines
// between them, the `after` slot inline after the label. The current step is said by its node and a
// 600 label, never by an underline, which is a link's. Below 760px the stepper is one 44px line,
// "Stage 5 of 7 · Feedback ▾", that opens the vertical list (the phone's first screen is the stage and
// its next action, not seven rows of steps).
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

    /** One 36px line (`--dev-stepper-row`): nodes beside their labels (the workspace page's stepper). */
    tight: {
      type:    Boolean,
      default: false,
    },

    /** What a step is called in the phone's summary line ("Stage 5 of 7 · Feedback"). */
    noun: {
      type:    String,
      default: 'Step',
    },
  },

  emits: ['select'],

  data() {
    return { open: false };
  },

  computed: {
    /** The step that is now, and its place in the list, for the phone's summary line. */
    now() {
      const index = this.steps.findIndex((step) => step.state === 'active');

      return index >= 0 ? { index, step: this.steps[index] } : null;
    },

    summary() {
      return this.now ? `${ this.noun } ${ this.now.index + 1 } of ${ this.steps.length }` : `${ this.steps.length } ${ this.noun.toLowerCase() }s`;
    },
  },
};
</script>

<template>
  <div
    class="ui-stepper-frame"
    :class="{ 'ui-stepper-frame--open': open }"
  >
    <button
      type="button"
      class="ui-stepper__summary"
      :aria-expanded="open ? 'true' : 'false'"
      @click="open = !open"
    >
      <span class="ui-stepper__summary-count">{{ summary }}</span>
      <template v-if="now">
        <span
          class="ui-stepper__summary-sep"
          aria-hidden="true"
        >·</span>
        <span class="ui-stepper__summary-label">{{ now.step.label }}</span>
      </template>
      <i
        class="icon ui-stepper__summary-caret"
        :class="open ? 'icon-chevron-up' : 'icon-chevron-down'"
        aria-hidden="true"
      />
    </button>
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
          v-clean-tooltip="step.title || undefined"
          :aria-current="step.state === 'active' ? 'step' : undefined"
          @click="$emit('select', { step, index })"
        >
          <!--
            In a tight stepper the number and the label are the dot's and the button's own words, not
            spans of their own: the row's text then starts on the column's edge, the one rail it shares
            with the title and the actions under it.
          -->
          <span class="ui-stepper__dot">
            <i
              v-if="step.state === 'done' || step.state === 'repeated'"
              class="icon icon-checkmark"
            />
            <template v-else-if="tight">{{ index + 1 }}</template>
            <span v-else>{{ index + 1 }}</span>
          </span>
          <template v-if="tight">{{ step.label }}</template>
          <span
            v-else
            class="ui-stepper__label"
          >{{ step.label }}</span>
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
  </div>
</template>

<style lang="scss" scoped>
.ui-stepper-frame {
  min-width: 0;
}

/* The phone's one line; a desktop never draws it. */
.ui-stepper__summary {
  display: none;
}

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

  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: var(--dev-focus-offset);
    border-radius:  var(--dev-r-ctl);
  }
}

.ui-stepper__dot {
  display:         flex;
  align-items:     center;
  justify-content: center;
  flex:            0 0 auto;
  width:           26px;
  height:          26px;
  border-radius:   50%;
  border:          2px solid var(--border);
  background:      var(--body-bg);
  font-size:       var(--dev-font-sm);
  font-weight:     700;

  .icon { font-size: var(--dev-font-sm); }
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
  font-size:   var(--dev-font-sm);
  line-height: var(--dev-font-sm-lh);
  text-align:  center;
}

.ui-stepper__step--done .ui-stepper__label { color: var(--input-label, var(--body-text)); }
.ui-stepper__step--active .ui-stepper__label { color: var(--body-text); font-weight: 600; }

/*
 * A step being looked at that is not the current one: its node takes the accent ring and its label the
 * body color. No underline anywhere: an underline is a link's, and the current step read as one.
 */
.ui-stepper__step--selected:not(.ui-stepper__step--active) {
  .ui-stepper__label { color: var(--body-text); font-weight: 600; }
  .ui-stepper__dot { box-shadow: 0 0 0 2px var(--body-bg), 0 0 0 4px var(--dev-accent); }
}

.ui-stepper__step--done .ui-stepper__btn:hover:not(:disabled) .ui-stepper__label { color: var(--body-text); }

.ui-stepper__badge {
  padding:        1px 6px;
  border:         1px solid var(--status-attention);
  border-radius:  var(--r-md, var(--dev-r-ctl));
  color:          var(--status-attention);
  font-size:      var(--dev-font-xs);
  line-height:    var(--dev-font-xs-lh);
  font-weight:    700;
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

/* ── tight: one 36px line, each 24px node 8 from its label and a line to the next, 10 clear of both ── */
.ui-stepper--tight {
  align-items: center;
  min-height:  var(--dev-stepper-row);
  margin:      0;
  padding:     0;

  .ui-stepper__step {
    display:     flex;
    align-items: center;
    flex:        1 1 auto;
    height:      var(--dev-stepper-row);

    &::after {
      position:  static;
      flex:      1 1 auto;
      min-width: var(--dev-space-4);
      height:    2px;
      margin:    0 var(--dev-space-4);
    }

    &:last-child { flex: 0 0 auto; }
  }

  .ui-stepper__btn {
    flex-direction: row;
    flex:           0 0 auto;
    gap:            calc(var(--dev-space-2) * 2);
    width:          auto;
    height:         var(--dev-stepper-row);
    padding:        0;
    font-size:      var(--dev-font-sm);
    line-height:    var(--dev-font-sm-lh);
    white-space:    nowrap;
  }

  /* The label is the button's own text here, so its states are the button's. */
  .ui-stepper__step--done .ui-stepper__btn { color: var(--input-label, var(--body-text)); }
  .ui-stepper__step--active .ui-stepper__btn,
  .ui-stepper__step--selected .ui-stepper__btn { color: var(--body-text); font-weight: 600; }
  .ui-stepper__step--done .ui-stepper__btn:hover:not(:disabled) { color: var(--body-text); }

  .ui-stepper__dot {
    width:     var(--dev-stepper-dot);
    height:    var(--dev-stepper-dot);
    font-size: var(--dev-font-sm);

    .icon { font-size: var(--dev-font-sm); }
  }

  .ui-stepper__step--active .ui-stepper__dot { box-shadow: 0 0 0 3px color-mix(in srgb, var(--status-attention) 18%, transparent); }

  .ui-stepper__label {
    white-space: nowrap;
    text-align:  left;
  }

  /* The current step's own control (the stage pencil) sits right after its label, always shown. */
  .ui-stepper__after {
    position:    static;
    display:     inline-flex;
    align-items: center;
    margin-left: var(--dev-space-1);
    opacity:     1;
  }

  .ui-stepper__after:empty { display: none; }
}

@media (max-width: 760px) {
  /* One line, "Stage 5 of 7 · Feedback ▾", 44 tall; the list opens under it on demand. */
  .ui-stepper__summary {
    display:       flex;
    align-items:   center;
    gap:           var(--dev-space-3);
    width:         100%;
    min-height:    44px;
    padding:       0;
    border:        0;
    background:    transparent;
    color:         var(--muted);
    font-size:     var(--dev-font-base);
    line-height:   var(--dev-font-base-lh);
    text-align:    left;
    cursor:        pointer;

    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: var(--dev-focus-offset);
      border-radius:  var(--dev-r-ctl);
    }
  }

  .ui-stepper__summary-label {
    color:       var(--body-text);
    font-weight: 600;
    min-width:   0;
    overflow:    hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ui-stepper__summary-caret {
    margin-left: var(--dev-space-1);
    color:       var(--body-text);
  }

  .ui-stepper-frame:not(.ui-stepper-frame--open) > .ui-stepper {
    display: none;
  }

  .ui-stepper,
  .ui-stepper--tight {
    flex-direction: column;
    align-items:    stretch;
    gap:            0;
    margin:         0 0 var(--dev-space-2);
    padding:        0;
  }

  .ui-stepper__step,
  .ui-stepper--tight .ui-stepper__step {
    display:        flex;
    align-items:    center;
    flex:           0 0 auto;
    width:          100%;
    height:         auto;
    padding-bottom: 8px;

    &:last-child { padding-bottom: 0; flex: 0 0 auto; }

    &::after {
      position: absolute;
      top:      34px;
      bottom:   -2px;
      left:     12px;
      right:    auto;
      width:    2px;
      height:   auto;
      margin:   0;
      min-width: 0;
    }
  }

  .ui-stepper--tight .ui-stepper__step::after {
    top:  32px;
    left: 13px;
  }

  /* The phone's opened list keeps 0.3.863's 20px nodes: the roomier desktop line is not its business. */
  .ui-stepper--tight .ui-stepper__dot {
    width:     20px;
    height:    20px;
    font-size: var(--dev-font-xs);

    .icon { font-size: var(--dev-font-xs); }
  }

  .ui-stepper__btn,
  .ui-stepper--tight .ui-stepper__btn {
    flex-direction:  row;
    align-items:     center;
    justify-content: flex-start;
    flex:            1 1 auto;
    gap:             12px;
    width:           100%;
    height:          auto;
    min-height:      44px;
    text-align:      left;

    &:disabled {
      min-height: 36px !important;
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
