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
import DevModal from './DevModal.vue';
import { LabeledInput } from '@components/Form/LabeledInput';
import { Banner } from '@components/Banner';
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
    DevModal, LabeledInput, Banner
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
      this.$nextTick(() => this.$refs.form?.querySelector?.('input:not([disabled])')?.focus?.());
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
        this.$store.dispatch('growl/success', { title: 'Signed in to GitHub', message: `The shared browser is signed in as ${ step.user || 'you' }, for every workspace.` }, { root: true });
        notifyGithubSigninDone();
        this.$emit('close');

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
  <DevModal
    title="Sign in to GitHub"
    size="medium"
    data-testid="github-signin"
    @close="notNow"
  >
    <div class="github-signin">
      <p
        v-if="asks.length"
        class="github-signin__asks"
      >
        Waiting for it:
        <span
          v-for="ask in asks"
          :key="ask.who"
          class="github-signin__ask"
        >
          <strong>{{ ask.who }}</strong> <span class="text-muted">{{ stamp(ask.at) }}</span><template v-if="ask.reason"> - {{ ask.reason }}</template>
        </span>
      </p>
      <p class="text-muted">
        The shared browser is signed out of GitHub, so the screenshots and recordings agents put on pull
        requests cannot be uploaded. Sign in here and it is signed in for every workspace. Your password is
        typed into GitHub's sign-in form and not kept.
      </p>

      <!--
        Named for what they are, so a password manager offers the GitHub login it holds: LabeledInput turns its
        own input's autocomplete off, so each field is an input of ours in its `field` slot, with the label and
        frame still LabeledInput's (its label points at the id given).
      -->
      <form
        ref="form"
        name="github-signin"
        autocomplete="on"
        class="github-signin__form"
        @submit.prevent="submit"
        @keydown.enter.prevent="submit"
      >
        <template v-if="step === 'credentials'">
          <LabeledInput
            id="github-username"
            :value="login"
            label="GitHub username or email"
            :disabled="busy"
          >
            <template #field>
              <input
                id="github-username"
                v-model="login"
                name="github-username"
                type="text"
                autocomplete="username"
                autocapitalize="off"
                spellcheck="false"
                :disabled="busy"
                data-testid="github-signin-login"
              >
            </template>
          </LabeledInput>
          <LabeledInput
            id="github-password"
            :value="password"
            label="GitHub password"
            :disabled="busy"
          >
            <template #field>
              <input
                id="github-password"
                v-model="password"
                name="github-password"
                type="password"
                autocomplete="current-password"
                :disabled="busy"
                data-testid="github-signin-password"
              >
            </template>
          </LabeledInput>
        </template>
        <template v-else-if="step === 'code'">
          <p>
            GitHub wants a second step for <strong>{{ login }}</strong>.
            <template v-if="attempt && attempt.kind === 'device'">
              It does not know this browser, so it emailed you a verification code.
            </template>
          </p>
          <LabeledInput
            id="github-otp"
            :value="code"
            :label="codeLabel"
            :disabled="busy"
          >
            <template #field>
              <input
                id="github-otp"
                v-model="code"
                name="github-otp"
                type="text"
                inputmode="numeric"
                autocomplete="one-time-code"
                placeholder="123456"
                :disabled="busy"
                data-testid="github-signin-code"
              >
            </template>
          </LabeledInput>
        </template>
        <div
          v-else-if="step === 'mobile'"
          class="github-signin__mobile"
          data-testid="github-signin-mobile"
        >
          <p>Open GitHub Mobile and approve the sign-in for <strong>{{ login }}</strong>.</p>
          <p
            v-if="attempt && attempt.number"
            class="github-signin__number"
          >
            {{ attempt.number }}
          </p>
          <p class="text-muted">
            <i class="icon icon-spinner icon-spin" /> Waiting for the approval…
          </p>
        </div>
      </form>

      <Banner
        v-if="error"
        color="error"
        :label="error"
        data-testid="github-signin-error"
      />
    </div>
    <template #footer>
      <button
        v-if="step !== 'mobile'"
        type="button"
        class="btn role-primary"
        :disabled="!canSubmit"
        data-testid="github-signin-submit"
        @click="submit"
      >
        <i
          v-if="busy"
          class="icon icon-spinner icon-spin"
        />
        {{ busy ? (step === 'code' ? 'Checking…' : 'Signing in…') : (step === 'code' ? 'Verify' : 'Sign in') }}
      </button>
      <button
        v-if="step !== 'credentials'"
        type="button"
        class="btn role-secondary"
        :disabled="busy && step !== 'mobile'"
        data-testid="github-signin-over"
        @click="startOver"
      >
        Start over
      </button>
      <button
        v-else
        type="button"
        class="btn role-secondary github-signin__open"
        :disabled="busy"
        data-testid="github-signin-open"
        @click="openBrowser"
      >
        Open the GitHub browser
      </button>
      <button
        type="button"
        class="btn role-secondary"
        :disabled="busy && step !== 'mobile'"
        data-testid="github-signin-later"
        @click="notNow"
      >
        Not now
      </button>
    </template>
  </DevModal>
</template>

<style lang="scss" scoped>
.github-signin {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-4, 12px);

  p { margin: 0; }

  &__asks {
    display:        flex;
    flex-direction: column;
    gap:            2px;
  }

  &__form {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-3, 8px);

    // LabeledInput lights its frame from its own input's focus; these inputs are ours.
    :deep(.labeled-input:focus-within) { border-color: var(--outline); }
  }

  &__mobile {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-3, 8px);
  }

  &__number {
    font-size:   32px;
    font-weight: 600;
    line-height: 1.2;
  }
}

@media (max-width: 760px) {
  .github-signin__open { display: none !important; }
}
</style>
