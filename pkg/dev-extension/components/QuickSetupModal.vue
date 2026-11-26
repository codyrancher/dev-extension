<script>
// Mandatory 2-step Quick Start wizard for fresh installs: one focused task at a time,
// non-dismissible and non-skippable so every fresh install lands ready for code fixes and PR reviews.
//   Step 1: Connect GitHub (one-click token link, why we ask, private Secret storage, live verification)
//   Step 2: Choose default coding agent (Claude Code or Antigravity, clear sign-in expectations)
import { LabeledInput } from '@components/Form/LabeledInput';
import {
  Card, Divider, Grid, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiCode, UiHeading, UiIcon, UiLink, UiModal, UiText,
} from '../ui';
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
    Card, Divider, Grid, LabeledInput, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiCode, UiHeading, UiIcon, UiLink, UiModal, UiText,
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
  <UiModal
    title="Quick start"
    width="520px"
    :dismissible="false"
    :closable="false"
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
            :tone="step === s.id ? 'accent' : step > s.id ? 'done' : 'muted'"
            size="xs"
          >
            {{ step > s.id ? '✓' : s.id }}
          </UiBadge>
          <UiText
            size="sm"
            :weight="step === s.id ? 'semibold' : 'normal'"
            :tone="step >= s.id ? 'default' : 'muted'"
          >
            {{ s.label }}
          </UiText>
        </Row>
      </Row>
      <Divider />

      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />

      <!-- Step 1: GitHub -->
      <Stack
        v-if="step === 1"
        gap="3"
        data-testid="quick-setup-step-1"
      >
        <Row
          gap="2"
          align="center"
        >
          <UiHeading :level="3">
            Connect GitHub
          </UiHeading>
          <Spacer />
          <UiLink
            :href="tokenUrl"
            external
            data-testid="quick-setup-token-link"
          >
            Create token on GitHub <UiIcon
              name="icon-external-link"
              size="xs"
            />
          </UiLink>
        </Row>
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          Used to list your PRs and issues in My Work, clone repositories, and push fixes. Stored privately in your own Kubernetes Secret on this cluster (never shared with other users).
        </UiText>
        <LabeledInput
          v-model:value="ghToken"
          label="Personal access token"
          type="password"
          placeholder="Paste your ghp_… classic token"
          required
          data-testid="quick-setup-gh-token"
        />
        <UiText
          v-if="tokenTrimmed && !tokenLooksValid"
          as="p"
          size="sm"
          tone="error"
          data-testid="quick-setup-bad-token"
        >
          Paste the full personal access token (no spaces).
        </UiText>
        <UiText
          v-else
          as="p"
          size="sm"
          tone="muted"
        >
          The link pre-selects <UiCode>repo</UiCode> (code &amp; PRs), <UiCode>read:user</UiCode> (auto-detects your username), and <UiCode>read:project</UiCode> (project boards). Authorize SAML SSO on the token if your org requires it.
        </UiText>
      </Stack>

      <!-- Step 2: Default coding agent -->
      <Stack
        v-else
        gap="3"
        data-testid="quick-setup-step-2"
      >
        <UiHeading :level="3">
          Choose your default coding agent
        </UiHeading>
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          Sets which AI agent opens by default in new workspaces. You'll sign in with your own account on your first chat, and you can switch agents per conversation or change your default anytime in Settings.
        </UiText>
        <Grid
          cols="2"
          gap="2"
        >
          <Card
            v-for="c in cliChoices"
            :key="c.id"
            as="button"
            type="button"
            interactive
            :selected="cli === c.id"
            :data-testid="`quick-setup-cli-${ c.id }`"
            @click="cli = c.id"
          >
            <Stack gap="1">
              <UiText
                weight="semibold"
                :tone="cli === c.id ? 'accent' : 'default'"
              >
                {{ c.label }}
              </UiText>
              <UiText
                size="xs"
                tone="muted"
              >
                {{ c.id === 'agy' ? 'Uses your Google account' : 'Uses your Anthropic account' }}
              </UiText>
            </Stack>
          </Card>
        </Grid>
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          Nothing runs automatically when you finish — this saves your setup and loads your PRs and issues in My Work. Jira, Figma, Confluence, and VPN will only ask when you use them, and automations stay off until you turn them on.
        </UiText>
      </Stack>
    </Stack>

    <template #footer>
      <UiButton
        v-if="step === 1"
        variant="primary"
        size="small"
        :disabled="!canAdvanceStep1"
        data-testid="quick-setup-next"
        @click="nextStep"
      >
        Next
      </UiButton>
      <UiButton
        v-else
        variant="primary"
        size="small"
        :disabled="!canSave"
        data-testid="quick-setup-save"
        @click="save"
      >
        {{ saveStep || 'Finish & load My Work' }}
      </UiButton>
      <UiButton
        v-if="step > 1"
        variant="secondary"
        size="small"
        :disabled="saving"
        data-testid="quick-setup-back"
        @click="prevStep"
      >
        Back
      </UiButton>
    </template>
  </UiModal>
</template>
