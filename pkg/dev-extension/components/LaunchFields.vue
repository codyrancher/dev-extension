<script>
/**
 * What one CLI starts with: its model, effort and mode, as three selects (launch-options.mjs).
 *
 * Settings' defaults and the new-conversation dialog draw the same three, from the same lists - what
 * the CLI in the agent pod says it offers (GET /agent-defaults/choices). '' is the first choice of
 * each, and what it means is the caller's to say (`unset`): in Settings it is the CLI's own setting,
 * in the dialog it is Settings' default. A value the list does not have is kept and shown, so a
 * default set before a CLI dropped a model still reads as what it is.
 */
import LabeledSelect from '@shell/components/form/LabeledSelect';

export default {
  name: 'LaunchFields',

  components: { LabeledSelect },

  props: {
    /** `claude` or `agy`. */
    cli: {
      type:     String,
      required: true,
    },
    /** `{ model, effort, mode }`, '' for unset. */
    value: {
      type:     Object,
      required: true,
    },
    /** That CLI's `{ models: [{ value, label, efforts }], efforts, modes }`; null while being read. */
    choices: {
      type:    Object,
      default: null,
    },
    /** The words for '' in each select: `{ model, effort, mode }`. */
    unset: {
      type:    Object,
      default: () => ({}),
    },
    disabled: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:value'],

  computed: {
    models() {
      return this.choices?.models || [];
    },

    modelOptions() {
      const listed = this.models.map((m) => ({ value: m.value, label: m.label }));
      const kept = this.value.model && !listed.some((m) => m.value === this.value.model) ? [{ value: this.value.model, label: this.value.model }] : [];

      return [{ value: '', label: this.unset.model || 'Default' }, ...listed, ...kept];
    },

    /** A model's own efforts where it says (agy's families), else what the CLI takes. */
    effortOptions() {
      const model = this.models.find((m) => m.value === this.value.model);
      const all = this.cli === 'agy' && !model ? [...new Set(this.models.flatMap((m) => m.efforts || []))] : [];
      const efforts = model?.efforts?.length ? model.efforts : (all.length ? all : this.choices?.efforts || []);

      return [{ value: '', label: this.unset.effort || 'Default' }, ...efforts.map((e) => ({ value: e, label: e }))];
    },

    modeOptions() {
      return [{ value: '', label: this.unset.mode || 'Default' }, ...(this.choices?.modes || []).map((m) => ({ value: m, label: m }))];
    },
  },

  methods: {
    set(key, v) {
      const next = { ...this.value, [key]: v || '' };

      // A model that has its own efforts and not this one: the effort would be ignored by the CLI.
      if (key === 'model' && next.effort) {
        const efforts = this.models.find((m) => m.value === next.model)?.efforts;

        if (efforts?.length && !efforts.includes(next.effort)) {
          next.effort = '';
        }
      }
      this.$emit('update:value', next);
    },
  },
};
</script>

<template>
  <div class="dev-launch">
    <LabeledSelect
      :value="value.model"
      label="Model"
      :options="modelOptions"
      option-label="label"
      option-key="value"
      :reduce="(o) => o.value"
      :clearable="false"
      :searchable="true"
      :disabled="disabled"
      :data-testid="`launch-${ cli }-model`"
      @update:value="set('model', $event)"
    />
    <LabeledSelect
      :value="value.effort"
      label="Effort"
      :options="effortOptions"
      option-label="label"
      option-key="value"
      :reduce="(o) => o.value"
      :clearable="false"
      :disabled="disabled"
      :data-testid="`launch-${ cli }-effort`"
      @update:value="set('effort', $event)"
    />
    <LabeledSelect
      :value="value.mode"
      label="Mode"
      :options="modeOptions"
      option-label="label"
      option-key="value"
      :reduce="(o) => o.value"
      :clearable="false"
      :disabled="disabled"
      :data-testid="`launch-${ cli }-mode`"
      @update:value="set('mode', $event)"
    />
  </div>
</template>

<style lang="scss" scoped>
  .dev-launch {
    display:               grid;
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr);
    gap:                   var(--dev-space-3, 12px);

    @media (max-width: 700px) {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
