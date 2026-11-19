<script>
/**
 * Signing the shared browser in to GitHub: who is waiting for it, and the way to it.
 *
 * Evidence an agent puts on a pull request - a screenshot, a recording - is uploaded through the shared
 * GitHub browser, as the person, so a browser that has lost its session fails every upload into a
 * transcript nobody may be reading. dev-api writes down who found it signed out (an upload, or `tools
 * github`), and this is shown over every Dev page while something is waiting (DevShell), as VpnLogin is.
 * It goes by itself once the browser is signed in: dev-api clears the asks when it sees the session.
 */
import DevModal from './DevModal.vue';
import { githubSigninDismiss } from '../github-signin';
import { globalBrowserUrl } from '../api';
import { stamp } from '../automations';

export default {
  name: 'GithubSignin',

  components: { DevModal },

  props: {
    /** dev-api's /github/signin answer. */
    status: {
      type:    Object,
      default: () => ({}),
    },
  },

  emits: ['close'],

  computed: {
    asks() {
      return this.status?.asks || [];
    },
  },

  methods: {
    stamp,

    /** The shared browser, where GitHub is signed in to; this stays up until it is. */
    openBrowser() {
      window.open(globalBrowserUrl(), '_blank', 'noopener');
    },

    async notNow() {
      if (this.asks.length) {
        await githubSigninDismiss().catch(() => {});
      }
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
        requests cannot be uploaded. Open it, sign in to GitHub, and this goes by itself.
      </p>
    </div>
    <template #footer>
      <button
        type="button"
        class="btn role-primary"
        data-testid="github-signin-open"
        @click="openBrowser"
      >
        Open the GitHub browser
      </button>
      <button
        type="button"
        class="btn role-secondary"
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
}
</style>
