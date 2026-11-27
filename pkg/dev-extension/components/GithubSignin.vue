<script>
/**
 * Signing the shared browser in to GitHub: who is waiting for it, and the sign-in itself.
 *
 * Evidence an agent puts on a pull request - a screenshot, a recording - is uploaded through the shared
 * GitHub browser, as the person, so a browser that has lost its session fails every upload into a
 * transcript nobody may be reading. dev-api writes down who found it signed out (an upload, or `tools
 * github`), and this is shown over every Dev page while something is waiting (DevShell), as VpnLogin is.
 *
 * The sign-in is made here (2026-11-19): the username and password, then the one-time code GitHub asks
 * for, which dev-api types into GitHub's own form in the shared browser (github-login.mjs). The password
 * is sent once and dropped from this form at once; dev-api keeps it no longer than typing it takes. What
 * goes wrong is GitHub's own words in the error under the form. Signed in, dev-api clears the asks and
 * this goes from every page; the shared browser stays the way round for an account only a security key
 * signs in.
 */
import {
  Box, Row, Stack, UiBanner, UiButton, UiField, UiHeading, UiInput, UiModal, UiSpinner, UiText,
} from '../ui';
import {
  githubSigninDismiss, githubSigninLogin, githubSigninOtp, githubSigninCancel, notifyGithubSigninDone, notifyGithubSigninCancelled
} from '../github-signin';
import { globalBrowserUrl } from '../api';
import { stamp } from '../automations';

/** How often a GitHub Mobile approval is asked after. */
const MOBILE_POLL_MS = 3000;

const CODE_LABEL = {
  app:    'Code from your authenticator app',
  sms:    'Code GitHub texted you',
  device: 'Code GitHub emailed you',
};

export default {
  name: 'GithubSignin',

  components: {
    Box, Row, Stack, UiBanner, UiButton, UiField, UiHeading, UiInput, UiModal, UiSpinner, UiText,
  },

  props: {
    /** dev-api's /github/signin answer. */
    status: {
      type:    Object,
      default: () => ({}),
    },
  },

  emits: ['close'],

  data() {
    return {
      /** `credentials`, then `code` or `mobile` while GitHub wants a second factor. */
      step:     'credentials',
      login:    '',
      password: '',
      code:     '',
      /** The sign-in dev-api is holding open for its code: `{ id, kind, number }`. */
      attempt:  null,
      busy:     false,
      error:    '',
      /** Signed in, as whom: the button says so for a moment before the prompt closes. */
      signedInAs: '',
      poll:     null,
      /** Closed: an approval asked after while it closed schedules nothing more. */
      gone:     false,
    };
  },

  computed: {
    asks() {
      return this.status?.asks || [];
    },

    codeLabel() {
      return CODE_LABEL[this.attempt?.kind] || 'One-time code';
    },

    canSubmit() {
      if (this.busy) {
        return false;
      }

      return this.step === 'code' ? !!this.code.trim() : this.step === 'credentials' && !!this.login.trim() && !!this.password;
    },
  },

  mounted() {
    this.focusFirst();
  },

  beforeUnmount() {
    this.gone = true;
    clearTimeout(this.poll);
  },

  methods: {
    stamp,

    /** The form's first field. Through a ref: the modal is teleported, so this component's own element holds none of it. */
    focusFirst() {
      this.$nextTick(() => (this.$refs.form?.$el || this.$refs.form)?.querySelector?.('input:not([disabled])')?.focus?.());
    },

    /** The shared browser, for a sign-in this cannot make (a security key); this stays up until it is signed in. */
    openBrowser() {
      window.open(globalBrowserUrl(), '_blank', 'noopener');
    },

    submit() {
      if (!this.canSubmit) {
        return;
      }

      return this.step === 'code' ? this.sendCode() : this.signIn();
    },

    async signIn() {
      const password = this.password;

      // Sent once and gone from the form whatever happens next.
      this.password = '';
      await this.run(() => githubSigninLogin(this.login.trim(), password));
    },

    async sendCode() {
      const code = this.code.trim();

      this.code = '';
      await this.run(() => githubSigninOtp(this.attempt?.id, code));
    },

    /** One step of the sign-in, and what GitHub said back. */
    async run(call) {
      this.busy = true;
      this.error = '';
      clearTimeout(this.poll);
      try {
        this.answer(await call());
      } catch (e) {
        this.answer({ state: 'error', error: e?.message || String(e) });
      } finally {
        this.busy = false;
      }
    },

    answer(step) {
      if (step?.state === 'done') {
        this.attempt = null;
        // Said on the button that did it, for a moment, rather than as a Rancher growl (the notification rules).
        this.signedInAs = step.user || 'you';
        notifyGithubSigninDone();
        setTimeout(() => this.$emit('close'), 1500);

        return;
      }
      if (step?.state === 'otp' || step?.state === 'mobile') {
        this.attempt = { id: step.id, kind: step.state === 'mobile' ? 'mobile' : step.kind, number: step.number || '' };
        this.step = step.state === 'mobile' ? 'mobile' : 'code';
        this.error = step.error || '';
        if (step.state === 'mobile' && !this.gone) {
          this.poll = setTimeout(() => this.run(() => githubSigninOtp(this.attempt?.id)), MOBILE_POLL_MS);
        }
        this.focusFirst();

        return;
      }
      // Over: GitHub's reason (or ours), and the form again from the start.
      this.attempt = null;
      this.step = 'credentials';
      this.error = step?.state === 'cancelled' ? '' : step?.error || 'The sign-in did not finish, and GitHub gave no reason.';
      this.focusFirst();
    },

    async startOver() {
      clearTimeout(this.poll);
      this.attempt = null;
      this.step = 'credentials';
      this.code = '';
      this.error = '';
      await githubSigninCancel().catch(() => {});
      this.focusFirst();
    },

    async notNow() {
      clearTimeout(this.poll);
      if (this.attempt) {
        await githubSigninCancel().catch(() => {});
      }
      if (this.asks.length) {
        await githubSigninDismiss().catch(() => {});
      }
      notifyGithubSigninCancelled();
      this.$emit('close');
    },
  },
};
</script>

<template>
  <UiModal
    title="Sign in to GitHub"
    size="medium"
    data-testid="github-signin"
    @close="notNow"
  >
    <Stack gap="4">
      <Stack
        v-if="asks.length"
        gap="1"
      >
        <UiText size="sm">
          Waiting for it:
        </UiText>
        <Row
          v-for="ask in asks"
          :key="ask.who"
          gap="2"
          wrap
        >
          <UiText weight="bold">
            {{ ask.who }}
          </UiText>
          <UiText tone="muted">
            {{ stamp(ask.at) }}
          </UiText>
          <UiText v-if="ask.reason">
            - {{ ask.reason }}
          </UiText>
        </Row>
      </Stack>
      <UiText
        as="p"
        tone="muted"
      >
        The shared browser is signed out of GitHub, so the screenshots and recordings agents put on pull
        requests cannot be uploaded. Sign in here and it is signed in for every workspace. Your password is
        typed into GitHub's sign-in form and not kept.
      </UiText>

      <Box
        ref="form"
        as="form"
        name="github-signin"
        autocomplete="on"
        @submit.prevent="submit"
        @keydown.enter.prevent="submit"
      >
        <Stack gap="3">
          <template v-if="step === 'credentials'">
            <UiField label="GitHub username or email">
              <UiInput
                v-model="login"
                name="github-username"
                type="text"
                autocomplete="username"
                :disabled="busy"
                data-testid="github-signin-login"
              />
            </UiField>
            <UiField label="GitHub password">
              <UiInput
                v-model="password"
                name="github-password"
                type="password"
                autocomplete="current-password"
                :disabled="busy"
                data-testid="github-signin-password"
              />
            </UiField>
          </template>
          <template v-else-if="step === 'code'">
            <UiText as="p">
              GitHub wants a second step for <UiText weight="bold">{{ login }}</UiText>.
              <template v-if="attempt && attempt.kind === 'device'">
                It does not know this browser, so it emailed you a verification code.
              </template>
            </UiText>
            <UiField :label="codeLabel">
              <UiInput
                v-model="code"
                name="github-otp"
                type="text"
                autocomplete="one-time-code"
                placeholder="123456"
                :disabled="busy"
                data-testid="github-signin-code"
              />
            </UiField>
          </template>
          <Stack
            v-else-if="step === 'mobile'"
            gap="3"
            data-testid="github-signin-mobile"
          >
            <UiText as="p">
              Open GitHub Mobile and approve the sign-in for <UiText weight="bold">{{ login }}</UiText>.
            </UiText>
            <UiHeading
              v-if="attempt && attempt.number"
              :level="2"
            >
              {{ attempt.number }}
            </UiHeading>
            <UiSpinner
              size="sm"
              label="Waiting for the approval…"
            />
          </Stack>
        </Stack>
      </Box>

      <UiBanner
        v-if="error"
        color="error"
        :label="error"
        data-testid="github-signin-error"
      />
      <!-- Approved in GitHub Mobile there is no submit button to say it on, so it is said here. -->
      <UiText
        v-if="signedInAs && step === 'mobile'"
        role="status"
      >
        Signed in as {{ signedInAs }}.
      </UiText>
    </Stack>
    <template #footer>
      <UiButton
        v-if="step !== 'mobile'"
        variant="primary"
        :disabled="!canSubmit || !!signedInAs"
        :busy="busy"
        :done="!!signedInAs"
        :done-label="`Signed in as ${ signedInAs }`"
        data-testid="github-signin-submit"
        @click="submit"
      >
        {{ busy ? (step === 'code' ? 'Checking…' : 'Signing in…') : (step === 'code' ? 'Verify' : 'Sign in') }}
      </UiButton>
      <UiButton
        v-if="step !== 'credentials'"
        variant="secondary"
        :disabled="busy && step !== 'mobile'"
        data-testid="github-signin-over"
        @click="startOver"
      >
        Start over
      </UiButton>
      <UiButton
        v-else
        variant="secondary"
        :disabled="busy"
        data-testid="github-signin-open"
        @click="openBrowser"
      >
        Open the GitHub browser
      </UiButton>
      <UiButton
        variant="secondary"
        :disabled="busy && step !== 'mobile'"
        data-testid="github-signin-later"
        @click="notNow"
      >
        Not now
      </UiButton>
    </template>
  </UiModal>
</template>
