<script>
// Quick Start, for `?setup=1` only: the GitHub and coding-agent steps in one dialog, one at a time.
// Nothing opens it by itself any more (the person's decision): a credential is asked for when something
// that needs it is used (setup-status.ts, requireSetup), and the setup page has every step. It can be
// closed at any point, a step already done says so, and a token is checked with GitHub before it is
// saved: the steps are the same components the setup page and the just-in-time prompt draw.
import {
  Divider, Row, Spacer, Stack, UiBadge, UiButton, UiModal, UiText,
} from '../ui';
import GithubStep from './setup/GithubStep.vue';
import AgentStep from './setup/AgentStep.vue';
import { watchSetupStatus } from '../setup-status';

const STEPS = [
  { id: 1, key: 'github', label: 'GitHub' },
  { id: 2, key: 'agent', label: 'Coding agent' },
];

export default {
  name: 'QuickSetupModal',

  components: {
    Divider, Row, Spacer, Stack, UiBadge, UiButton, UiModal, UiText, GithubStep, AgentStep,
  },

  emits: ['done', 'close'],

  data() {
    return {
      steps: STEPS, step: 1, status: null, stop: null,
    };
  },

  computed: {
    stateOf() {
      return (key) => (this.status?.steps || []).find((s) => s.id === key)?.state || 'todo';
    },
  },

  mounted() {
    this.stop = watchSetupStatus((s) => {
      this.status = s;
    });
  },

  beforeUnmount() {
    this.stop?.();
  },

  methods: {
    next() {
      if (this.step < STEPS.length) {
        this.step++;
      } else {
        this.$emit('done');
      }
    },
  },
};
</script>

<template>
  <UiModal
    title="Quick start"
    :dismissible="false"
    testid="quick-setup-modal"
    @close="$emit('close')"
  >
    <Stack
      gap="4"
      data-testid="quick-setup-modal"
    >
      <Row
        gap="4"
        align="center"
        aria-label="Setup steps"
      >
        <Row
          v-for="s in steps"
          :key="s.id"
          gap="2"
          align="center"
        >
          <UiBadge
            :tone="stateOf(s.key) === 'done' ? 'done' : step === s.id ? 'accent' : 'muted'"
            size="xs"
          >
            {{ stateOf(s.key) === 'done' ? '✓' : s.id }}
          </UiBadge>
          <UiText
            size="sm"
            :weight="step === s.id ? 'semibold' : 'normal'"
          >
            {{ s.label }}
          </UiText>
        </Row>
      </Row>
      <Divider />
      <Stack
        v-if="step === 1"
        data-testid="quick-setup-step-1"
      >
        <GithubStep @done="next" />
      </Stack>
      <Stack
        v-else
        data-testid="quick-setup-step-2"
      >
        <AgentStep @done="next" />
      </Stack>
    </Stack>
    <template #footer>
      <UiButton
        v-if="step > 1"
        size="small"
        data-testid="quick-setup-back"
        @click="step--"
      >
        Back
      </UiButton>
      <Spacer />
      <UiButton
        size="small"
        variant="tertiary"
        data-testid="quick-setup-next"
        @click="next"
      >
        {{ step < steps.length ? (stateOf('github') === 'done' ? 'Next' : 'Skip for now') : 'Close' }}
      </UiButton>
    </template>
  </UiModal>
</template>
