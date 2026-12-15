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
  Box, Row, Stack, UiBanner, UiField, UiHeading, UiInput, UiModal, UiSecretInput, UiSpinner, UiSplitButton, UiText,
} from '../ui';
import {
  githubSigninDismiss, githubSigninLogin, githubSigninOtp, githubSigninCancel, notifyGithubSigninDone, notifyGithubSigninCancelled
} from '../github-signin';
import { globalBrowserUrl, devFetch, DEV_API, meNow } from '../api';
import { meRecordAdopted } from '../me-record.mjs';
import { stamp } from '../automations';
import { CONNECTIONS } from '../connections.mjs';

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
    Box, Row, Stack, UiBanner, UiField, UiHeading, UiInput, UiModal, UiSecretInput, UiSpinner, UiSplitButton, UiText,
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
      /** What the session is for: the GitHub browser session's own sentence, as its ask and Settings say it. */
      use:    CONNECTIONS.browser.why,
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
      /** Non-adopted person's browser pod scaling 0→1 via POST /me/browser/start (F21, design review note #3). */
      browserStarting:   false,
      browserDesktopUrl: '',
      browserPoll:       null,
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

    /**
     * The one button, as every sheet has it (the person, 2026-11-30): Sign in, Verify for the second factor, or Start
     * over while GitHub Mobile is asked; the other way on is in its caret, and the header's × is Not now.
     */
    face() {
      if (this.step === 'mobile') {
        return { id: 'over', label: 'Start over' };
      }
      if (this.step === 'code') {
        return { id: 'submit', label: this.busy ? 'Checking…' : 'Verify' };
      }

      return { id: 'submit', label: this.busy ? 'Signing in…' : 'Sign in' };
    },

    caret() {
      return this.step === 'credentials' ? [{ id: 'open', label: 'Open the GitHub browser' }] : (this.step === 'code' ? [{ id: 'over', label: 'Start over' }] : []);
    },

    canSubmit() {
      if (this.busy || this.browserStarting) {
        return false;
      }

      return this.step === 'code' ? !!this.code.trim() : this.step === 'credentials' && !!this.login.trim() && !!this.password;
    },
  },

  mounted() {
    this.ensureBrowserReady();
    this.focusFirst();
  },

  beforeUnmount() {
    this.gone = true;
    clearTimeout(this.poll);
    clearTimeout(this.browserPoll);
  },

  methods: {
    stamp,

    /** For a non-adopted person whose dev-u-<id>/browser scales 0→1, start it and show the starting spinner until ready. */
    async ensureBrowserReady() {
      if (meRecordAdopted(meNow.record, meNow.known) === true) {
        return;
      }
      try {
        const current = await devFetch(`${ DEV_API }/me/browser`);

        if (this.gone) {
          return;
        }
        if (current?.desktopUrl) {
          this.browserDesktopUrl = current.desktopUrl;
        }
        if (current?.adopted || current?.state === 'running' || current?.ready) {
          this.browserStarting = false;

          return;
        }
        this.browserStarting = true;
        const started = await devFetch(`${ DEV_API }/me/browser/start`, { method: 'POST', body: '{}' });

        if (this.gone) {
          return;
        }
        if (started?.desktopUrl) {
          this.browserDesktopUrl = started.desktopUrl;
        }
        if (started?.state === 'running' || started?.ready) {
          this.browserStarting = false;
          this.focusFirst();

          return;
        }
        this.pollBrowserReady();
      } catch (e) {
        if (!this.gone) {
          this.browserStarting = false;
          this.error = e?.message || String(e);
        }
      }
    },

    pollBrowserReady() {
      clearTimeout(this.browserPoll);
      if (this.gone || !this.browserStarting) {
        return;
      }
      this.browserPoll = setTimeout(async() => {
        try {
          const next = await devFetch(`${ DEV_API }/me/browser`);

          if (this.gone) {
            return;
          }
          if (next?.desktopUrl) {
            this.browserDesktopUrl = next.desktopUrl;
          }
          if (next?.adopted || next?.state === 'running' || next?.ready) {
            this.browserStarting = false;
            this.focusFirst();

            return;
          }
        } catch {
          // Keep polling while the pod comes up.
        }
        this.pollBrowserReady();
      }, MOBILE_POLL_MS);
    },

    /** The form's first field. Through a ref: the modal is teleported, so this component's own element holds none of it. */
    focusFirst() {
      this.$nextTick(() => (this.$refs.form?.$el || this.$refs.form)?.querySelector?.('input:not([disabled])')?.focus?.());
    },

    /** The person's browser desktop, for a sign-in this cannot make (a security key); this stays up until it is signed in. */
    openBrowser() {
      window.open(this.browserDesktopUrl || globalBrowserUrl(), '_blank', 'noopener');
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
    width="sm"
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
      <Stack gap="1">
        <UiText as="p">
          Your agents' browser is signed out of GitHub.
        </UiText>
        <UiText
          as="p"
          tone="secondary"
        >
          {{ use }}
        </UiText>
      </Stack>

      <Stack
        v-if="browserStarting"
        gap="2"
        data-testid="github-signin-starting"
      >
        <UiSpinner
          size="sm"
          label="Starting your agents' browser…"
        />
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          This takes about a minute.
        </UiText>
      </Stack>

      <Box
        v-else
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
              <UiSecretInput
                v-model="password"
                connection="browser"
                aria-label="Password"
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
              <UiSecretInput
                v-model="code"
                connection="browser"
                aria-label="Two-factor code"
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
          :disabled="face.id === 'submit' && (!canSubmit || !!signedInAs)"
          :busy="busy && face.id === 'submit'"
          :done="!!signedInAs"
          :done-label="`Signed in as ${ signedInAs }`"
          more-label="More ways to sign in"
          testid="github-signin-submit"
          @pick="(id) => id === 'open' ? openBrowser() : (id === 'over' ? startOver() : submit())"
        >
          {{ face.label }}
        </UiSplitButton>
      </Row>
    </template>
  </UiModal>
</template>
