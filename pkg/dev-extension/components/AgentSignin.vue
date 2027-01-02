<script>
/**
 * "Sign in to Claude Code": the coding agent's sign-in, asked over the page the person is on (B4, 2026-12-01).
 *
 * Opened by every "Sign in" for Claude Code (the bell's item, Settings → Connections, the chat's own sign-in line)
 * and by every action that starts an agent while Claude Code is signed out, which carries on once this says it
 * is signed in. Antigravity's is the same sheet in its own words (2027-01-02), by `signinAsk.cli`. What it is and what it is for, then the CLI's own sign-in: its page to open, a masked box for the
 * code that page shows, and one button. The flow and its guard are agent-signin.ts's and agent-signin.mjs's;
 * this only draws `signinAsk`. The header's × is Not now.
 *
 * The page's link says when it was made, and the button's menu always offers Get a new link, whether or not a code
 * is typed (2026-12-01b, N4: the ▾ was disabled with Sign in, so a stale page had no way out but closing).
 *
 * On a new agent pod Claude Code may still be installing: the sheet says so and how far the download has got, and
 * the sign-in carries on by itself when it is done (lap 6 of the fresh-install test, T1).
 *
 * Before any of that, the person's own agent may still be starting, waiting for room or failed (multi-user phase 3,
 * design review 4.2): the sheet says so in the drawer's words, and offers Try again where a press helps.
 */
import {
  Row, Stack, UiField, UiIcon, UiLink, UiModal, UiProgressBar, UiResultLine, UiSecretInput, UiSpinner, UiSplitButton, UiStatusLine, UiText,
} from '../ui';
import { agentNow, agentPress, readAgent } from '../agent-now';
import { agentStartView } from '../agent-start.mjs';
import { subscribeNow } from '../now';
import { NarrowMixin } from '../design/narrow';
import {
  signinCopy, signinLinkAge, signinInstallLine, signinInstallShare,
} from '../agent-signin.mjs';
import {
  signinAsk, sendAgentSigninCode, restartAgentSignin, closeAgentSignin,
} from '../agent-signin';

export default {
  name: 'AgentSignin',

  components: {
    Row, Stack, UiField, UiIcon, UiLink, UiModal, UiProgressBar, UiResultLine, UiSecretInput, UiSpinner, UiSplitButton, UiStatusLine, UiText,
  },

  mixins: [NarrowMixin],

  data() {
    return {
      agentNow,
      ask:  signinAsk,
      copy: signinCopy(signinAsk.cli),
      code: '',
      ids:  { result: `agent-signin-result-${ signinAsk.seq }` },
      /** The clock the link's age is said by, moved every half minute while the sheet is open. */
      now:  Date.now(),
    };
  },

  computed: {
    /** The agent's start state, until the sign-in has a page to open: nothing of the sign-in moves before the agent is up. */
    agentLine() {
      return this.paging ? null : agentStartView(this.agentNow.agent, { now: this.agentNow.now, pressed: this.agentNow.pressed });
    },

    step() {
      return this.ask.step;
    },

    /** The sign-in page is up: its link and the box for its code are drawn. */
    paging() {
      return ['url', 'checking', 'refused'].includes(this.step) && !!this.ask.url;
    },

    /** "Link made 3 minutes ago." for a page this sheet started; a chat's own page has no time to say. */
    age() {
      return this.step === 'url' ? signinLinkAge(this.ask.at, this.now) : '';
    },

    /** The agent pod's install while the sheet waits for it: what it is doing, and how far the download has got. */
    install() {
      if (this.step !== 'installing') {
        return null;
      }
      const share = signinInstallShare(this.ask.tools);

      return { line: signinInstallLine(this.ask.tools, this.ask.cli), percent: share === null ? null : Math.round(share * 100) };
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
      case 'installing': return { tone: 'secondary', busy: true, text: this.copy.installing };
      case 'checking': return { tone: 'secondary', busy: true, text: this.copy.checking };
      case 'done': return { tone: 'done', busy: false, text: this.copy.done };
      case 'already': return { tone: 'done', busy: false, text: this.copy.already };
      case 'refused': return { tone: 'error', busy: false, text: this.copy.refused };
      case 'failed': return { tone: 'error', busy: false, text: [this.copy.failed, this.ask.error].filter(Boolean).join(' ') };
      case 'expired': return { tone: 'error', busy: false, text: this.copy.expired };
      default: return { tone: 'secondary', busy: false, text: '' };
      }
    },

    /** The one button: Sign in with the code, Sign in again when already signed in, Start over after a refusal, Try again after a failure. */
    face() {
      if (this.agentLine?.action) {
        return { id: 'agent-start', label: this.agentLine.action.label };
      }
      if (this.step === 'already') {
        return { id: 'force', label: this.copy.again };
      }
      if (this.step === 'refused') {
        return { id: 'over', label: 'Start over' };
      }
      if (this.step === 'failed') {
        return { id: 'over', label: 'Try again' };
      }
      if (this.step === 'expired') {
        return { id: 'over', label: this.copy.newLink };
      }

      return { id: 'send', label: this.step === 'checking' ? 'Checking…' : 'Sign in' };
    },

    caret() {
      return this.step === 'url' && !this.agentLine ? [{ id: 'over', label: this.copy.newLink }] : [];
    },

    disabled() {
      if (this.face.id === 'over' || this.face.id === 'force' || this.face.id === 'agent-start') {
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

  mounted() {
    readAgent().catch(() => undefined);
    this.stopClock = subscribeNow(30_000, (t) => {
      this.now = t;
    });
  },

  beforeUnmount() {
    this.stopClock?.();
  },

  methods: {
    pick(id) {
      if (id === 'agent-start') {
        agentPress('start').catch(() => undefined);

        return;
      }
      if (id === 'over') {
        this.code = '';
        restartAgentSignin();

        return;
      }
      if (id === 'force') {
        this.code = '';
        restartAgentSignin({ force: true });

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

      <!-- The agent first (review 4.2): starting or restarting, waiting for room, or failed. -->
      <Stack
        v-if="agentLine"
        gap="2"
        data-testid="agent-signin-agent"
        :data-state="agentLine.state"
      >
        <UiStatusLine
          v-if="['waiting', 'info'].includes(agentLine.glyph)"
          :state="agentLine.glyph"
        >
          {{ agentLine.text }}
          <template #fix>
            {{ agentLine.fix }}
          </template>
        </UiStatusLine>
        <UiResultLine
          v-else-if="agentLine.glyph === 'error'"
          tone="error"
        >
          {{ agentLine.text }}
        </UiResultLine>
        <template v-else>
          <Row
            gap="2"
            align="center"
          >
            <UiSpinner
              size="sm"
              :label="agentLine.text"
            />
          </Row>
          <UiText
            as="p"
            size="md"
            tone="secondary"
          >
            {{ agentLine.fix }} The sign-in carries on by itself.
          </UiText>
        </template>
      </Stack>
      <Stack
        v-else-if="paging"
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
          v-if="age || ask.note"
          as="p"
          size="sm"
          tone="muted"
          data-testid="agent-signin-age"
        >
          {{ [ask.note, age].filter(Boolean).join(' ') }}
        </UiText>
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
      <Stack
        v-else-if="install"
        gap="2"
        data-testid="agent-signin-install"
      >
        <UiText
          as="p"
          size="md"
          tone="secondary"
        >
          {{ install.line }}
        </UiText>
        <UiProgressBar
          v-if="install.percent !== null"
          :value="install.percent"
          :value-text="`${ install.percent }%`"
        />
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
        v-if="step !== 'starting' && !agentLine"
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
          :face-disabled="disabled && step !== 'checking'"
          :busy="step === 'checking' || (face.id === 'agent-start' && !!agentNow.pressing)"
          :done="step === 'done'"
          done-label="Signed in"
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
