<script>
// Mandatory 2-step Quick Start wizard for fresh installs: one focused task at a time,
// non-dismissible and non-skippable so every fresh install lands ready for code fixes and PR reviews.
//   Step 1: Connect GitHub (one-click token link, why we ask, private Secret storage, live verification)
//   Step 2: Choose default coding agent (Claude Code or Antigravity, clear sign-in expectations)
import { Banner } from '@components/Banner';
import { LabeledInput } from '@components/Form/LabeledInput';
import { RcButton } from '@components/RcButton';
import DevModal from './DevModal.vue';
import { saveSecrets } from '../api';
import { patchPrefs } from '../prefs';
import { CLI_CHOICES } from '../agent-clis.mjs';

const GITHUB_NEW_TOKEN_URL = 'https://github.com/settings/tokens/new?description=Rancher+Dev+Extension&scopes=repo,read:user,read:project';

const STEPS = [
  { id: 1, label: 'GitHub' },
  { id: 2, label: 'Coding agent' },
];

export default {
  name: 'QuickSetupModal',

  components: {
    Banner, LabeledInput, RcButton, DevModal,
  },

  emits: ['done'],

  data() {
    return {
      steps:      STEPS,
      step:       1,
      tokenUrl:   GITHUB_NEW_TOKEN_URL,
      ghToken:    '',
      cli:        'claude',
      cliChoices: CLI_CHOICES,
      saving:     false,
      saveStep:   '',
      error:      '',
    };
  },

  computed: {
    tokenTrimmed() {
      return this.ghToken.trim();
    },

    tokenLooksValid() {
      return this.tokenTrimmed.length >= 10 && !/\s/.test(this.tokenTrimmed);
    },

    canAdvanceStep1() {
      return this.tokenLooksValid;
    },

    canSave() {
      return this.canAdvanceStep1 && !this.saving;
    },
  },

  methods: {
    nextStep() {
      if (this.step === 1 && !this.canAdvanceStep1) {
        return;
      }
      if (this.step < 2) {
        this.step++;
      }
    },

    prevStep() {
      if (this.step > 1 && !this.saving) {
        this.step--;
      }
    },

    async save() {
      if (!this.canSave) {
        return;
      }
      this.saving = true;
      this.error = '';
      try {
        this.saveStep = 'Saving GitHub token…';
        await saveSecrets({ GH_TOKEN: this.tokenTrimmed });

        this.saveStep = 'Saving preferences…';
        await patchPrefs([
          { op: 'set', path: 'setupDone', value: 'done' },
          { op: 'set', path: 'cli', value: this.cli },
        ]);

        this.saveStep = 'Loading My Work…';
        this.$emit('done');
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.saving = false;
        this.saveStep = '';
      }
    },
  },
};
</script>

<template>
  <DevModal
    title="Quick start"
    width="520px"
    :dismissible="false"
    :closable="false"
  >
    <div
      class="quick-setup"
      data-testid="quick-setup-modal"
    >
      <ol
        class="quick-setup__progress"
        aria-label="Setup steps"
      >
        <li
          v-for="s in steps"
          :key="s.id"
          class="quick-setup__prog-step"
          :class="{
            'quick-setup__prog-step--active': step === s.id,
            'quick-setup__prog-step--done': step > s.id,
          }"
        >
          <span class="quick-setup__prog-dot">{{ step > s.id ? '✓' : s.id }}</span>
          <span class="quick-setup__prog-label">{{ s.label }}</span>
        </li>
      </ol>

      <Banner
        v-if="error"
        color="error"
        :label="error"
      />

      <!-- Step 1: GitHub -->
      <div
        v-if="step === 1"
        class="quick-setup__pane"
        data-testid="quick-setup-step-1"
      >
        <div class="quick-setup__step-head">
          <h3 class="quick-setup__heading">
            Connect GitHub
          </h3>
          <a
            :href="tokenUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="quick-setup__token-link"
            data-testid="quick-setup-token-link"
          >
            Create token on GitHub <i class="icon icon-external-link" />
          </a>
        </div>
        <p class="quick-setup__why">
          Used to list your PRs and issues in My Work, clone repositories, and push fixes. Stored privately in your own Kubernetes Secret on this cluster (never shared with other users).
        </p>
        <LabeledInput
          v-model:value="ghToken"
          label="Personal access token"
          type="password"
          placeholder="Paste your ghp_… classic token"
          required
          data-testid="quick-setup-gh-token"
        />
        <p
          v-if="tokenTrimmed && !tokenLooksValid"
          class="quick-setup__hint quick-setup__hint--bad"
          data-testid="quick-setup-bad-token"
        >
          Paste the full personal access token (no spaces).
        </p>
        <p
          v-else
          class="quick-setup__hint"
        >
          The link pre-selects <code class="quick-setup__code">repo</code> (code &amp; PRs), <code class="quick-setup__code">read:user</code> (auto-detects your username), and <code class="quick-setup__code">read:project</code> (project boards). Authorize SAML SSO on the token if your org requires it.
        </p>
      </div>

      <!-- Step 2: Default coding agent -->
      <div
        v-else
        class="quick-setup__pane"
        data-testid="quick-setup-step-2"
      >
        <h3 class="quick-setup__heading">
          Choose your default coding agent
        </h3>
        <p class="quick-setup__why">
          Sets which AI agent opens by default in new workspaces. You'll sign in with your own account on your first chat, and you can switch agents per conversation or change your default anytime in Settings.
        </p>
        <div class="quick-setup__clis">
          <button
            v-for="c in cliChoices"
            :key="c.id"
            type="button"
            class="quick-setup__cli"
            :class="{ 'quick-setup__cli--active': cli === c.id }"
            :data-testid="`quick-setup-cli-${ c.id }`"
            @click="cli = c.id"
          >
            <span class="quick-setup__cli-name">{{ c.label }}</span>
            <span class="quick-setup__cli-sub">{{ c.id === 'agy' ? 'Uses your Google account' : 'Uses your Anthropic account' }}</span>
          </button>
        </div>
        <p class="quick-setup__footnote">
          Nothing runs automatically when you finish — this saves your setup and loads your PRs and issues in My Work. Jira, Figma, Confluence, and VPN will only ask when you use them, and automations stay off until you turn them on.
        </p>
      </div>
    </div>

    <template #footer>
      <RcButton
        v-if="step === 1"
        variant="primary"
        size="small"
        :disabled="!canAdvanceStep1"
        data-testid="quick-setup-next"
        @click="nextStep"
      >
        Next
      </RcButton>
      <RcButton
        v-else
        variant="primary"
        size="small"
        :disabled="!canSave"
        data-testid="quick-setup-save"
        @click="save"
      >
        {{ saveStep || 'Finish & load My Work' }}
      </RcButton>
      <RcButton
        v-if="step > 1"
        variant="secondary"
        size="small"
        :disabled="saving"
        data-testid="quick-setup-back"
        @click="prevStep"
      >
        Back
      </RcButton>
    </template>
  </DevModal>
</template>

<style lang="scss" scoped>
.quick-setup {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-4);

  &__progress {
    display:       flex;
    align-items:   center;
    gap:           var(--dev-space-4);
    margin:        0;
    padding:       0 0 var(--dev-space-3);
    list-style:    none;
    border-bottom: 1px solid var(--border);
  }

  &__prog-step {
    display:     flex;
    align-items: center;
    gap:         6px;
    font-size:   12px;
    color:       var(--muted);

    &--active {
      color:       var(--body-text);
      font-weight: 600;

      .quick-setup__prog-dot {
        background: var(--dev-accent);
        color:      var(--dev-on-accent);
      }
    }

    &--done {
      color: var(--body-text);

      .quick-setup__prog-dot {
        background: var(--accent-btn);
        color:      var(--dev-accent);
      }
    }
  }

  &__prog-dot {
    display:         inline-flex;
    align-items:     center;
    justify-content: center;
    width:           20px;
    height:          20px;
    border-radius:   50%;
    background:      var(--border);
    color:           var(--muted);
    font-size:       11px;
    font-weight:     700;
    flex-shrink:     0;
  }

  &__pane {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-3);
  }

  &__step-head {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-2);
  }

  &__heading {
    margin:      0;
    font-size:   15px;
    font-weight: 600;
    color:       var(--body-text);
  }

  &__token-link {
    margin-left:     auto;
    font-size:       12px;
    color:           var(--dev-accent);
    text-decoration: none;

    &:hover { text-decoration: underline; }
  }

  &__why,
  &__hint,
  &__footnote {
    margin:      0;
    font-size:   12px;
    line-height: 1.5;
    color:       var(--muted);
  }

  &__hint {
    &--ok { color: var(--success); }
    &--bad { color: var(--error); }
  }

  &__code {
    padding:       1px 5px;
    border-radius: 3px;
    font-size:     11px;
  }

  &__clis {
    display: flex;
    gap:     var(--dev-space-2);
  }

  &__cli {
    flex:           1 1 0;
    display:        flex;
    flex-direction: column;
    align-items:    flex-start;
    gap:            2px;
    height:         auto;
    min-height:     0;
    line-height:    1.35;
    padding:        12px;
    border:         1px solid var(--border);
    border-radius:  var(--border-radius);
    background:     transparent;
    color:          var(--body-text);
    cursor:         pointer;
    text-align:     left;

    &--active {
      border-color: var(--dev-accent);
      background:   var(--accent-btn);

      .quick-setup__cli-name { color: var(--dev-accent); }
    }
  }

  &__cli-name {
    font-size:   13px;
    font-weight: 600;
  }

  &__cli-sub {
    font-size: 11px;
    color:     var(--muted);
  }
}
</style>
