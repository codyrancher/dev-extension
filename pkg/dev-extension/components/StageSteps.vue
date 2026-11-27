<script>
/**
 * The stage stepper: numbered dots, a tick for what is behind you, and the round when there has
 * been more than one.
 *
 * Lifted out of WorkspaceRail so the Issue tracker shows the same stages in the same shape
 * rather than a second stepper that looks like this one until somebody changes one of them.
 *
 * Presentational, and only that. It is told the steps, which one is current and which have been
 * through before; it holds no stage, reads no store and decides nothing. The rail's own
 * controls - setting a stage by hand, looking back at what a past stage left - stay in the rail
 * and arrive through the `after` slot, because they are things that page can do and this one
 * cannot.
 */
import { UiStepper } from '../ui';

export default {
  name: 'StageSteps',

  components: { UiStepper },

  props: {
    /** `[{ key, label }]`, in order. See stepsFor in workspace-rail.ts. */
    steps: {
      type:     Array,
      required: true,
    },
    /** Which step is now. -1 for work that has not started. */
    currentIndex: {
      type:    Number,
      default: -1,
    },
    /** Which pass this is; only drawn past the first. */
    round: {
      type:    Number,
      default: 1,
    },
    /** The step being looked at, if the page lets one be looked at. */
    shown: {
      type:    String,
      default: '',
    },
    /** Step keys that were done in an earlier round and are ahead again. */
    repeated: {
      type:    Array,
      default: () => [],
    },
    /** Whether a step can be pressed. A tracker lists stages; the rail navigates them. */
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

  emits: ['look'],

  computed: {
    stepperSteps() {
      return this.steps.map((step, index) => ({
        key:      step.key,
        // ── workspace design ── the round is part of the current step's name ("Your pass · round 5"),
        // not a badge under it that made one step 71px tall against the others' 48.
        label:    index === this.currentIndex && this.round > 1 ? `${ step.label } · round ${ this.round }` : step.label,
        state:    index < this.currentIndex ? 'done' : index === this.currentIndex ? 'active' : this.again(step, index) ? 'repeated' : 'upcoming',
        selected: !!this.shown && step.key === this.shown,
        badge:    '',
        title:    this.title(step, index),
      }));
    },
  },

  methods: {
    again(step, index) {
      return this.repeated.includes(step.key) && index > this.currentIndex;
    },

    done(step, index) {
      return index < this.currentIndex || this.again(step, index);
    },

    title(step, index) {
      if (index < this.currentIndex) {
        return `Look at what ${ step.label } left behind`;
      }
      if (index === this.currentIndex) {
        return this.round > 1 ? `Now, round ${ this.round }` : 'Now';
      }
      if (!this.interactive) {
        return this.again(step, index) ? `Done in round ${ this.round - 1 }; ahead of you again` : 'Not yet';
      }

      return this.again(step, index) ? `Done in round ${ this.round - 1 }, ahead again: look at it` : `Look ahead at ${ step.label }`;
    },
  },
};
</script>

<template>
  <UiStepper
    :steps="stepperSteps"
    :interactive="interactive"
    :tight="tight"
    noun="Stage"
    @select="$emit('look', { step: steps[$event.index], index: $event.index })"
  >
    <template
      v-if="$slots.after"
      #after="{ index }"
    >
      <slot
        name="after"
        :step="steps[index]"
        :index="index"
      />
    </template>
  </UiStepper>
</template>
