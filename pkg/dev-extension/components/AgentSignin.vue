<script>
/**
 * "Sign in to Claude Code": the coding agent's sign-in, asked over the page the person is on (B4, 2026-12-01).
 *
 * Opened by every "Sign in" for Claude Code (the bell's item, Settings → Connections, the chat's own sign-in line)
 * and by every action that starts an agent while Claude Code is signed out, which carries on once this says it
 * is signed in. What it is and what it is for, then the CLI's own sign-in: its page to open, a masked box for the
 * code that page shows, and one button. The flow and its guard are agent-signin.ts's and agent-signin.mjs's;
 * this only draws `signinAsk`. The header's × is Not now.
 */
import {
  Row, Stack, UiField, UiIcon, UiLink, UiModal, UiResultLine, UiSecretInput, UiSpinner, UiSplitButton, UiText,
} from '../ui';
import { NarrowMixin } from '../design/narrow';
import { SIGNIN_COPY } from '../agent-signin.mjs';
import {
  signinAsk, sendAgentSigninCode, restartAgentSignin, closeAgentSignin,
} from '../agent-signin';

export default {
  name: 'AgentSignin',

  components: {
    Row, Stack, UiField, UiIcon, UiLink, UiModal, UiResultLine, UiSecretInput, UiSpinner, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin],

  data() {
    return {
      ask:  signinAsk,
      copy: SIGNIN_COPY,
      code: '',
      ids:  { result: `agent-signin-result-${ signinAsk.seq }` },
    };
  },

  computed: {
    step() {
      return this.ask.step;
    },

    /** The sign-in page is up: its link and the box for its code are drawn. */
    paging() {
      return ['url', 'checking', 'refused'].includes(this.step) && !!this.ask.url;
    },

    host() {
      try {
        return new URL(this.ask.url).host;
      } catch {
        return '';
      }
    },

    result() {
      switch (this.step) {
      case 'starting': return { tone: 'secondary', busy: true, text: this.copy.starting };
      case 'checking': return { tone: 'secondary', busy: true, text: this.copy.checking };
      case 'done': return { tone: 'done', busy: false, text: this.copy.done };
      case 'already': return { tone: 'done', busy: false, text: this.copy.already };
      case 'refused': return { tone: 'error', busy: false, text: this.copy.refused };
      case 'failed': return { tone: 'error', busy: false, text: [this.copy.failed, this.ask.error].filter(Boolean).join(' ') };
      default: return { tone: 'secondary', busy: false, text: '' };
      }
    },

    /** The one button: Sign in with the code, Start over after a refusal, Try again after a failure. */
    face() {
      if (this.step === 'refused') {
        return { id: 'over', label: 'Start over' };
      }
      if (this.step === 'failed') {
        return { id: 'over', label: 'Try again' };
      }

      return { id: 'send', label: this.step === 'checking' ? 'Checking…' : 'Sign in' };
    },

    caret() {
      return this.step === 'url' ? [{ id: 'over', label: 'Start over with a new sign-in page' }] : [];
    },

    disabled() {
      if (this.face.id === 'over') {
        return false;
      }

      return this.step !== 'url' || !this.code.trim();
    },
  },

  watch: {
    // A new sign-in page wants a new code: the old one is for the page that went.
    'ask.url'() {
      this.code = '';
    },
  },

  methods: {
    pick(id) {
      if (id === 'over') {
        this.code = '';
        restartAgentSignin();

        return;
      }
      this.send();
    },

    send() {
      if (this.disabled) {
        return;
      }
      const code = this.code;

      // Sent once and gone from the box whatever happens next.
      this.code = '';
      sendAgentSigninCode(code);
    },

    close() {
      closeAgentSignin(false);
    },
  },
};
</script>

<template>
  <UiModal
    :title="copy.title"
    width="sm"
    :dismissible="!code"
    testid="agent-signin"
    @close="close"
  >
    <Stack
      gap="5"
      data-testid="agent-signin-body"
      :data-step="step"
    >
      <Stack gap="3">
        <UiText as="p">
          {{ copy.what }}
        </UiText>
        <UiText
          as="p"
          size="md"
          tone="secondary"
        >
          {{ copy.why }}
        </UiText>
      </Stack>

      <Stack
        v-if="paging"
        gap="3"
      >
        <UiLink
          :href="ask.url"
          external
          :aria-label="host ? `${ copy.open } (opens ${ host } in a new tab)` : copy.open"
          data-testid="agent-signin-link"
        >
          {{ copy.open }} <UiIcon
            name="icon-external-link"
            size="xs"
          />
        </UiLink>
        <UiText
          as="p"
          size="md"
          tone="secondary"
        >
          {{ copy.approve }}
        </UiText>
        <UiField :label="copy.field">
          <UiSecretInput
            v-model="code"
            connection="agent"
            :aria-label="copy.field"
            :describedby="ids.result"
            :readonly="step === 'checking'"
            :disabled="step === 'refused'"
            data-testid="agent-signin-code"
            @enter="send"
          />
        </UiField>
      </Stack>
      <Row
        v-else-if="step === 'starting'"
        gap="2"
        align="center"
      >
        <UiSpinner
          size="sm"
          :label="copy.starting"
        />
      </Row>

      <UiResultLine
        v-if="step !== 'starting'"
        :id="ids.result"
        :tone="result.tone"
        :busy="result.busy"
        data-testid="agent-signin-result"
      >
        <template v-if="result.text">
          {{ result.text }}
        </template>
      </UiResultLine>
    </Stack>
    <template #footer>
      <Row
        justify="end"
        fill
      >
        <UiSplitButton
          variant="primary"
          :options="[face]"
          :value="face.id"
          :menu="caret"
          :label="face.label"
          :disabled="disabled && step !== 'checking'"
          :busy="step === 'checking'"
          :done="step === 'done' || step === 'already'"
          :done-label="step === 'already' ? 'Already signed in' : 'Signed in'"
          :block="narrow"
          :more-label="`More for ${ copy.title }`"
          testid="agent-signin-face"
          @pick="pick"
        >
          {{ face.label }}
        </UiSplitButton>
      </Row>
    </template>
  </UiModal>
</template>
