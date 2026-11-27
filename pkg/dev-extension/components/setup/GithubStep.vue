<script>
// Connect GitHub: paste a token, see what GitHub says about it, then save it. Nothing is saved until
// GitHub has answered for it (install-onboarding F14, AC 15 and 16): a refused token shows GitHub's
// reason, a token without `repo` cannot be saved, a missing `project` scope is named with a link that
// asks for it.
//
// And the one-queue-per-cluster rule (the person's decision; F38, AC 39): while each GitHub call
// cannot be traced to its person, a second saved token with nobody named as the default stops the My
// Work queue and every automation for everyone. So before a second token is saved, this says whose
// token runs the queue; an administrator chooses the default, anybody else is told to ask one, and
// nothing is saved until it is chosen.
//
// Drawn in the setup prompt (SetupPromptModal), on the setup page, in Quick Start's shell for
// ?setup=1, and in My Work's Get set up widget.
import {
  Box, Row, Stack, UiBanner, UiButton, UiField, UiIcon, UiInput, UiLink, UiText,
} from '../../ui';
import { saveSecrets } from '../../api';
import { checkGithubToken } from '../../github-token-check';
import { GITHUB_TOKEN_NEW_URL } from '../../github-token.mjs';
import { setupGithubWouldConflict } from '../../setup-status.mjs';
import {
  watchSetupStatus, refreshSetupStatus, setupHealth, setupStoreName, setupHoldsToken,
} from '../../setup-status';
import { setSecretOwner, readSecretOwnerState } from '../../secret-owner';
import { STORED_WHERE } from '../../secret-prompt';

export default {
  name: 'GithubStep',

  components: {
    Box, Row, Stack, UiBanner, UiButton, UiField, UiIcon, UiInput, UiLink, UiText,
  },

  props: {
    /** Why it is being asked now, from the action that asked; '' for the setup page. */
    why: { type: String, default: '' },
  },

  emits: ['done'],

  data() {
    return {
      status:   null,
      token:    '',
      checking: false,
      verdict:  null,
      checked:  '',
      saving:   false,
      /** The Save token button says it is done for two seconds. */
      savedJustNow: false,
      choosing: false,
      error:    '',
      tokenUrl: GITHUB_TOKEN_NEW_URL,
      stored:   STORED_WHERE,
      /** An administrator's read of which stores hold a token (secret-owner.ts), for choosing the default. */
      owners:   null,
      stop:     null,
    };
  },

  computed: {
    step() {
      return (this.status?.steps || []).find((s) => s.id === 'github') || null;
    },

    connected() {
      return this.step?.state === 'done';
    },

    /** GitHub has answered for exactly what is in the box now. */
    verdictCurrent() {
      return !!this.verdict && this.checked === this.token.trim();
    },

    health() {
      // Read through the status so this recomputes when the health document moves.
      return this.status ? setupHealth() : null;
    },

    /** This person's store's name, once the status has read it. */
    setupStore() {
      return this.status ? setupStoreName() : '';
    },

    /** Saving would make a second store hold a token with nobody named for the queue. */
    conflict() {
      return setupGithubWouldConflict(this.health, this.status ? setupHoldsToken() : false);
    },

    /** Whose token runs the queue now, as its GitHub login. */
    queueLogin() {
      return this.status?.queueLogin || '';
    },

    /** The one store that holds a token today, which an administrator may keep as the default. */
    queueStore() {
      return this.owners?.holders?.length === 1 ? this.owners.holders[0] : '';
    },

    canSave() {
      return this.status?.canAct && this.verdictCurrent && !this.verdict.fatal && !this.conflict && !this.saving;
    },

    missingProjectUrl() {
      return this.verdict?.missing?.includes('project') ? this.tokenUrl : '';
    },
  },

  watch: {
    /** An administrator facing the conflict reads which store holds the token, to offer keeping it. */
    conflict(now) {
      if (now && this.status?.admin && !this.owners) {
        readSecretOwnerState().then((state) => {
          this.owners = state;
        }).catch(() => {});
      }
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
    onToken(value) {
      this.token = value;
      this.error = '';
    },

    async check() {
      const token = this.token.trim();

      if (!token || this.checking) {
        return;
      }
      this.checking = true;
      this.error = '';
      try {
        this.verdict = await checkGithubToken(token);
        this.checked = token;
      } finally {
        this.checking = false;
      }
    },

    /** An administrator names whose token answers calls nobody can place, which lets a second token be saved. */
    async chooseDefault(store) {
      this.choosing = true;
      this.error = '';
      try {
        await setSecretOwner(store);
        await refreshSetupStatus(true);
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.choosing = false;
      }
    },

    async save() {
      if (!this.canSave) {
        return;
      }
      this.saving = true;
      this.error = '';
      try {
        await saveSecrets({ GH_TOKEN: this.token.trim() });
        await refreshSetupStatus(true);
        this.token = '';
        this.savedJustNow = true;
        setTimeout(() => {
          this.savedJustNow = false;
        }, 2000);
        this.$emit('done');
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.saving = false;
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="setup-github-step"
  >
    <UiText
      v-if="why"
      as="p"
    >
      {{ why }}
    </UiText>
    <UiText
      as="p"
      size="sm"
      tone="muted"
    >
      Dev lists the pull requests and issues waiting on you with this token, and your agents clone and push with it. {{ stored }}
    </UiText>

    <!-- Connected with something to fix is a warning; connected and fine is a plain line, never a success banner. -->
    <UiBanner
      v-if="connected && step && step.label.startsWith('GitHub: ') && step.detail"
      color="warning"
      data-testid="setup-github-connected"
    >
      <UiText>Connected as {{ step.label.slice('GitHub: '.length) }}. {{ step.detail }} Paste a new token below to replace it.</UiText>
    </UiBanner>
    <UiText
      v-else-if="connected && step && step.label.startsWith('GitHub: ')"
      data-testid="setup-github-connected"
    >
      ✓ Connected as {{ step.label.slice('GitHub: '.length) }}. Paste a new token below to replace it.
    </UiText>
    <UiBanner
      v-else-if="step && step.state === 'failed'"
      color="error"
      :label="step.detail"
      data-testid="setup-github-failed"
    />

    <Row
      gap="2"
      align="end"
      wrap
    >
      <Stack fill>
        <UiField
          label="Personal access token (classic)"
          :error="verdictCurrent && verdict.fatal ? verdict.detail : ''"
        >
          <UiInput
            :model-value="token"
            type="password"
            placeholder="Paste your ghp_… token"
            aria-label="GitHub personal access token"
            data-testid="setup-github-token"
            @update:model-value="onToken"
          />
        </UiField>
      </Stack>
      <UiButton
        variant="secondary"
        :disabled="!token.trim() || checking"
        data-testid="setup-github-check"
        @click="check"
      >
        {{ checking ? 'Checking…' : 'Check with GitHub' }}
      </UiButton>
    </Row>
    <UiLink
      :href="tokenUrl"
      external
      data-testid="setup-github-token-link"
    >
      Create a token with repo, read:user and project <UiIcon
        name="icon-external-link"
        size="xs"
      />
    </UiLink>

    <!-- What GitHub said, in place as text: what to fix in it reads as attention, not as a colored banner. -->
    <Box
      v-if="verdictCurrent && !verdict.fatal"
      role="status"
      data-testid="setup-github-verdict"
    >
      <Stack gap="1">
        <UiText v-if="verdict.login">
          GitHub says this is <UiText weight="semibold">@{{ verdict.login }}</UiText><template v-if="verdict.scopes.length">, with {{ verdict.scopes.join(', ') }}</template>.
        </UiText>
        <UiText
          v-if="verdict.detail"
          tone="attention"
        >
          {{ verdict.detail }}
        </UiText>
        <Row
          v-if="missingProjectUrl || verdict.ssoUrl"
          gap="3"
          wrap
        >
          <UiLink
            v-if="missingProjectUrl"
            :href="missingProjectUrl"
            external
          >
            Create one with project
          </UiLink>
          <UiLink
            v-if="verdict.ssoUrl"
            :href="verdict.ssoUrl"
            external
          >
            Authorize it for SSO
          </UiLink>
        </Row>
      </Stack>
    </Box>
    <UiBanner
      v-if="verdictCurrent && verdict.state === 'unreachable'"
      color="warning"
      :label="verdict.detail"
    />

    <UiBanner
      v-if="conflict"
      color="warning"
      data-testid="setup-github-conflict"
    >
      <Stack gap="2">
        <UiText>
          Someone else's GitHub token<template v-if="queueLogin"> (@{{ queueLogin }})</template> already runs this Rancher's My Work queue and automations. Until each GitHub call can be traced to its person, which is coming, saving yours as well needs one token named as the default for work that is nobody's in particular. Without that, the queue stops for everyone.
        </UiText>
        <Row
          v-if="status && status.admin"
          gap="2"
          wrap
        >
          <UiButton
            size="small"
            :disabled="choosing || !queueStore"
            data-testid="setup-github-default-them"
            @click="chooseDefault(queueStore)"
          >
            Keep {{ queueLogin ? `@${ queueLogin }'s` : 'that' }} token as the default
          </UiButton>
          <UiButton
            size="small"
            :disabled="choosing || !setupStore"
            data-testid="setup-github-default-me"
            @click="chooseDefault(setupStore)"
          >
            Make me the default
          </UiButton>
        </Row>
        <UiText
          v-else
          weight="semibold"
        >
          Ask an administrator to choose the default first. Your token is not saved until then.
        </UiText>
      </Stack>
    </UiBanner>

    <UiText
      v-if="status && !status.canAct"
      size="sm"
      tone="muted"
    >
      Saving waits until Dev's services answer.
    </UiText>

    <Row justify="end">
      <UiButton
        variant="primary"
        :disabled="!canSave"
        :busy="saving"
        :done="savedJustNow"
        done-label="Saved"
        :aria-describedby="error ? 'setup-github-error' : undefined"
        data-testid="setup-github-save"
        @click="save"
      >
        {{ saving ? 'Saving…' : 'Save token' }}
      </UiButton>
    </Row>
    <!-- Save's error, under Save, until the next press (or a choice of default, which shares it). -->
    <UiText
      v-if="error"
      id="setup-github-error"
      size="sm"
      tone="error"
      role="alert"
    >
      {{ error }}
    </UiText>
  </Stack>
</template>
