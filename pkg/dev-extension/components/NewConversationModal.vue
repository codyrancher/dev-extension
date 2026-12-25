<script>
/**
 * A new conversation with its CLI's model, effort and mode chosen, rather than Settings' defaults
 * (launch-options.mjs). What the split button's "Choose model and effort…" opens, in the drawer and a
 * workspace's rail; the plain press and the CLI rows still start one on the defaults.
 *
 * It decides and says what it decided: the caller makes the conversation (createConversation, with
 * these as `cli`, `model`, `effort`, `mode`), so where it goes stays the caller's.
 */
import {
  Row, Stack, UiButton, UiChip, UiModal, UiText,
} from '../ui';
import LaunchFields from './LaunchFields.vue';
import { CLI_CHOICES } from '../agent-clis.mjs';
import { readAgentDefaults, readAgentChoices } from '../launch-defaults';

export default {
  name: 'NewConversationModal',

  components: {
    LaunchFields, Row, Stack, UiButton, UiChip, UiModal, UiText,
  },

  props: {
    /** The CLI to start on: the one the split button showed. */
    initialCli: {
      type:    String,
      default: '',
    },
    busy: {
      type:    Boolean,
      default: false,
    },
    /** A start that met the hold on restarts: when it will go, said beside the busy Start until it does (UP-4). */
    held: {
      type:    String,
      default: '',
    },
    /**
     * The CLIs to choose from, as CLI_CHOICES has them. One with `disabled` is shown, not chosen, and its `description`
     * says why: a machine workspace's are its check's (machineNewChoices), so one not found there is "Not found on
     * <machine>" (machines spec N3). None given is every CLI, as anywhere the agent pod runs them. One whose id is not
     * its CLI's (the machine's own Claude, beside Workbench's) says which in `cli`.
     */
    clis: {
      type:    Array,
      default: null,
    },
  },

  emits: ['start', 'close'],

  data() {
    return {
      cli:      this.offer(this.initialCli || 'claude'),
      defaults: null,
      choices:  null,
      launch:   { model: '', effort: '', mode: '' },
    };
  },

  async mounted() {
    const [defaults, choices] = await Promise.all([readAgentDefaults(), readAgentChoices()]);

    this.defaults = defaults;
    this.choices = choices;
    if (!this.initialCli && defaults.cli) {
      this.cli = this.offer(defaults.cli);
    }
  },

  computed: {
    /** '' in each select is Settings' default, so say which one. */
    unset() {
      const d = this.defaults?.[this.runs] || {};
      const label = (key) => {
        const value = d[key];
        const model = key === 'model' && (this.choices?.[this.runs]?.models || []).find((m) => m.value === value);

        return `Default (${ (model && model.label) || value || `${ this.cliLabel }'s own` })`;
      };

      return { model: label('model'), effort: label('effort'), mode: label('mode') };
    },

    /** The CLI the choice runs. */
    runs() {
      return this.cliChoices.find((c) => c.id === this.cli)?.cli || this.cli;
    },

    cliLabel() {
      return CLI_CHOICES.find((c) => c.id === this.runs)?.label || this.runs;
    },

    cliChoices() {
      return this.clis || CLI_CHOICES;
    },

    /** Each CLI that is shown and not offered, with why: "Antigravity: Not found on home". */
    unoffered() {
      return this.cliChoices.filter((c) => c.disabled && c.description).map((c) => `${ c.label }: ${ c.description }`);
    },
  },

  methods: {
    /** `id` if it is offered, else the first that is, else '' (nothing to start, so Start is off). */
    offer(id) {
      const list = (this.clis || CLI_CHOICES).filter((c) => !c.disabled);

      return list.some((c) => c.id === id) ? id : (list[0]?.id || '');
    },

    pickCli(id) {
      if (this.offer(id) !== id) {
        return;
      }
      // Another CLI's models, efforts and modes are not this one's.
      this.cli = id;
      this.launch = { model: '', effort: '', mode: '' };
    },

    start() {
      const asked = Object.fromEntries(Object.entries(this.launch).filter(([, v]) => v));

      this.$emit('start', { cli: this.cli, ...asked });
    },
  },
};
</script>

<template>
  <UiModal
    title="New conversation"
    size="medium"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Row
        gap="2"
        wrap
        role="radiogroup"
        aria-label="CLI"
      >
        <UiChip
          v-for="choice in cliChoices"
          :key="choice.id"
          role="radio"
          :aria-checked="cli === choice.id"
          :selected="cli === choice.id"
          :disabled="!!choice.disabled"
          :data-testid="`newconv-cli-${ choice.id }`"
          @click="pickCli(choice.id)"
        >
          {{ choice.label }}
        </UiChip>
      </Row>
      <UiText
        v-for="why in unoffered"
        :key="why"
        as="p"
        size="sm"
        tone="muted"
        data-testid="newconv-cli-why"
      >
        {{ why }}
      </UiText>
      <LaunchFields
        v-if="cli"
        :key="cli"
        v-model:value="launch"
        :cli="runs"
        :choices="choices ? choices[runs] : null"
        :unset="unset"
      />
      <UiText
        as="p"
        size="sm"
        tone="muted"
      >
        Each is the CLI's flag every time this conversation's pane starts. The chat's model menu changes the running session.
      </UiText>
    </Stack>
    <template #footer>
      <UiText
        v-if="held"
        size="sm"
        tone="muted"
        data-testid="newconv-held"
      >
        {{ held }}
      </UiText>
      <UiButton
        variant="primary"
        :disabled="busy || !cli"
        data-testid="newconv-start"
        @click="start"
      >
        {{ busy ? 'Starting…' : 'Start' }}
      </UiButton>
      <UiButton
        variant="secondary"
        @click="$emit('close')"
      >
        Cancel
      </UiButton>
    </template>
  </UiModal>
</template>
