<script>
// The one focused prompt requireSetup and the status chip open: just the step that is missing, over
// the page the person was on, with a way out. Finishing it answers true and the action carries on;
// Cancel answers false and nothing happens (setup-prompt.ts).
import { UiModal } from '../../ui';
import GithubStep from './GithubStep.vue';
import AgentStep from './AgentStep.vue';
import { closeSetupPrompt } from '../../setup-prompt';

const TITLES = { github: 'Connect GitHub', agent: 'Your coding agent' };

export default {
  name: 'SetupPromptModal',

  components: { UiModal, GithubStep, AgentStep },

  props: {
    step: { type: String, required: true },
    why:  { type: String, default: '' },
  },

  computed: {
    title() {
      return TITLES[this.step] || 'Set up';
    },
  },

  methods: {
    done() {
      closeSetupPrompt(true);
    },

    cancel() {
      closeSetupPrompt(false);
    },
  },
};
</script>

<template>
  <UiModal
    :title="title"
    :dismissible="false"
    testid="setup-prompt-modal"
    @close="cancel"
  >
    <GithubStep
      v-if="step === 'github'"
      :why="why"
      @done="done"
    />
    <AgentStep
      v-else
      :why="why"
      @done="done"
    />
  </UiModal>
</template>
