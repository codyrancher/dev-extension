<script>
/**
 * A new conversation with its CLI's model, effort and mode chosen, rather than Settings' defaults
 * (launch-options.mjs). What the split button's "Choose model and effort…" opens, in the drawer and a
 * workspace's rail; the plain press and the CLI rows still start one on the defaults.
 *
 * It decides and says what it decided: the caller makes the conversation (createConversation, with
 * these as `cli`, `model`, `effort`, `mode`), so where it goes stays the caller's.
 */
import { RcButton } from '@components/RcButton';
import DevModal from './DevModal.vue';
import LaunchFields from './LaunchFields.vue';
import { CLI_CHOICES } from '../agent-clis.mjs';
import { readAgentDefaults, readAgentChoices } from '../launch-defaults';

export default {
  name: 'NewConversationModal',

  components: { RcButton, DevModal, LaunchFields },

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
  },

  emits: ['start', 'close'],

  data() {
    return {
      CLI_CHOICES,
      cli:      this.initialCli || 'claude',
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
      this.cli = defaults.cli;
    }
  },

  computed: {
    /** '' in each select is Settings' default, so say which one. */
    unset() {
      const d = this.defaults?.[this.cli] || {};
      const label = (key) => {
        const value = d[key];
        const model = key === 'model' && (this.choices?.[this.cli]?.models || []).find((m) => m.value === value);

        return `Default (${ (model && model.label) || value || `${ this.cliLabel }'s own` })`;
      };

      return { model: label('model'), effort: label('effort'), mode: label('mode') };
    },

    cliLabel() {
      return CLI_CHOICES.find((c) => c.id === this.cli)?.label || this.cli;
    },
  },

  methods: {
    pickCli(id) {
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
  <DevModal
    title="New conversation"
    size="medium"
    @close="$emit('close')"
  >
    <div class="dev-newconv">
      <div
        class="dev-newconv__clis"
        role="radiogroup"
        aria-label="CLI"
      >
        <label
          v-for="choice in CLI_CHOICES"
          :key="choice.id"
          class="dev-newconv__cli"
        >
          <input
            type="radio"
            name="dev-newconv-cli"
            :checked="cli === choice.id"
            :data-testid="`newconv-cli-${ choice.id }`"
            @change="pickCli(choice.id)"
          >
          {{ choice.label }}
        </label>
      </div>
      <LaunchFields
        :key="cli"
        v-model:value="launch"
        :cli="cli"
        :choices="choices ? choices[cli] : null"
        :unset="unset"
      />
      <p class="dev-newconv__note">
        Each is the CLI's flag every time this conversation's pane starts. The chat's model menu changes the running session.
      </p>
    </div>
    <template #footer>
      <RcButton
        primary
        :disabled="busy"
        data-testid="newconv-start"
        @click="start"
      >
        {{ busy ? 'Starting…' : 'Start' }}
      </RcButton>
      <RcButton
        variant="secondary"
        @click="$emit('close')"
      >
        Cancel
      </RcButton>
    </template>
  </DevModal>
</template>

<style lang="scss" scoped>
  .dev-newconv {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-4, 16px);

    &__clis {
      display: flex;
      gap:     var(--dev-space-4, 16px);
    }

    &__cli {
      display:     flex;
      align-items: center;
      gap:         6px;
      cursor:      pointer;
    }

    &__note {
      margin: 0;
      color:  var(--muted);
    }
  }
</style>
