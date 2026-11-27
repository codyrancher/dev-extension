<script>
// The coding agent: which CLI your conversations start with, the model and effort new conversations
// start with, and whether that CLI is signed in (install-onboarding F16, F19, AC 17).
//
// Said plainly, because it was not: the CLI's login is one login for everybody on this Rancher, and
// signing it in signs it in for all of them. Per-person logins are coming (phase 2). The CLI is your
// own choice (prefs.cli); the model and effort are this Rancher's defaults for everyone's new
// conversations and automations, so only an administrator changes them here.
//
// Whether the CLI is signed in comes from dev-api's plan-usage read, which runs at most every five
// minutes, so a sign-in just made can take that long to show. Continue is not held back on it: the
// work waits at the sign-in prompt in its conversation, which is where the person would sign in anyway.
import {
  Card, Grid, Row, Stack, UiBadge, UiBanner, UiButton, UiText,
} from '../../ui';
import LaunchFields from '../LaunchFields.vue';
import { CLI_CHOICES } from '../../agent-clis.mjs';
import { patchPrefs, readPrefs } from '../../prefs';
import { readAgentDefaults, saveAgentDefaults, readAgentChoices } from '../../launch-defaults';
import { watchSetupStatus, setupHealth, refreshSetupStatus } from '../../setup-status';
import { openAgentPanel } from '../../overlay';

const NAMES = { claude: 'Claude', agy: 'Antigravity' };

export default {
  name: 'AgentStep',

  components: {
    Card, Grid, LaunchFields, Row, Stack, UiBadge, UiBanner, UiButton, UiText,
  },

  props: {
    why: { type: String, default: '' },
  },

  emits: ['done'],

  data() {
    return {
      status:   null,
      choices:  CLI_CHOICES,
      cli:      '',
      launch:   { claude: { model: '', effort: '', mode: '' }, agy: { model: '', effort: '', mode: '' } },
      launchChoices: null,
      saved:    null,
      saving:   false,
      error:    '',
      stop:     null,
    };
  },

  computed: {
    admin() {
      return !!this.status?.admin;
    },

    /** The chosen CLI's sign-in, from the health document: signed-in, signed-out, not-installed or unknown. */
    signin() {
      const health = this.status ? setupHealth() : null;

      return health?.cli?.[this.cli || 'claude'] || null;
    },

    name() {
      return NAMES[this.cli || 'claude'];
    },

    launchUnset() {
      const own = `${ this.cli === 'agy' ? 'Antigravity' : 'Claude Code' }'s own`;

      return { model: own, effort: own, mode: this.cli === 'agy' ? 'auto (its own)' : 'Skip permissions (its own)' };
    },

    canSave() {
      return !!this.cli && !!this.status?.canAct && !this.saving;
    },
  },

  async mounted() {
    this.stop = watchSetupStatus((s) => {
      this.status = s;
    });
    const [defaults, offered] = await Promise.all([readAgentDefaults().catch(() => null), readAgentChoices().catch(() => null)]);

    if (defaults) {
      this.launch = { claude: { ...defaults.claude }, agy: { ...defaults.agy } };
      this.saved = JSON.stringify(this.launch);
    }
    this.launchChoices = offered;
    // What this person chose before, else what this Rancher's conversations start with.
    this.cli = await readPrefs().then((p) => p.cli || defaults?.cli || 'claude').catch(() => 'claude');
  },

  beforeUnmount() {
    this.stop?.();
  },

  methods: {
    setLaunch(cli, value) {
      this.launch = { ...this.launch, [cli]: value };
    },

    /** Open a conversation in the drawer, where the CLI shows its own sign-in. */
    signIn() {
      openAgentPanel();
    },

    async save() {
      if (!this.canSave) {
        return;
      }
      this.saving = true;
      this.error = '';
      try {
        await patchPrefs([{ op: 'set', path: 'cli', value: this.cli }]);
        if (this.admin && JSON.stringify(this.launch) !== this.saved) {
          await saveAgentDefaults({ claude: this.launch.claude, agy: this.launch.agy });
          this.saved = JSON.stringify(this.launch);
        }
        await refreshSetupStatus(true);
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
    data-testid="setup-agent-step"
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
      Your conversations start with this CLI. You can change it, and pick another for any one conversation, later.
    </UiText>
    <Grid
      cols="2"
      gap="2"
    >
      <Card
        v-for="c in choices"
        :key="c.id"
        as="button"
        type="button"
        interactive
        :selected="cli === c.id"
        :data-testid="`setup-agent-cli-${ c.id }`"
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
            {{ c.id === 'agy' ? 'Signs in with a Google account' : 'Signs in with an Anthropic account' }}
          </UiText>
        </Stack>
      </Card>
    </Grid>

    <Stack
      v-if="cli"
      gap="2"
    >
      <Row
        gap="2"
        align="center"
        wrap
      >
        <UiText weight="semibold">
          {{ name }} sign-in
        </UiText>
        <UiBadge
          v-if="signin && signin.state === 'signed-in'"
          tone="done"
          size="xs"
        >
          signed in{{ signin.plan ? ` · ${ signin.plan }` : '' }}
        </UiBadge>
        <UiText
          v-if="signin && signin.state === 'signed-in' && signin.account"
          size="sm"
          data-testid="setup-agent-account"
        >
          as {{ signin.account }}
        </UiText>
        <UiBadge
          v-else-if="signin && signin.state === 'signed-out'"
          tone="attention"
          size="xs"
        >
          signed out
        </UiBadge>
        <UiBadge
          v-else
          tone="muted"
          size="xs"
        >
          {{ signin && signin.state === 'not-installed' ? 'installs on first use' : 'not known yet' }}
        </UiBadge>
      </Row>
      <UiText
        size="sm"
        tone="muted"
        data-testid="setup-agent-shared"
      >
        This login is shared: one {{ name }} login serves everybody's conversations on this Rancher, and whoever signs it in signs it in for all. Per-person logins are coming.<template v-if="cli === 'agy'"> Antigravity does not say whose Google account it is.</template>
      </UiText>
      <UiBanner
        v-if="signin && signin.state === 'signed-out'"
        color="warning"
      >
        <Row
          gap="3"
          align="center"
          wrap
        >
          <UiText>{{ signin.detail }} New work waits at a sign-in prompt in its conversation until someone signs it in. A new sign-in can take up to five minutes to show here.</UiText>
          <UiButton
            v-if="admin"
            size="small"
            data-testid="setup-agent-signin"
            @click="signIn"
          >
            Sign in
          </UiButton>
          <UiText
            v-else
            weight="semibold"
          >
            Ask an administrator to sign it in.
          </UiText>
        </Row>
      </UiBanner>
      <UiText
        v-else-if="signin && signin.state === 'not-installed'"
        size="sm"
        tone="muted"
      >
        {{ signin.detail }} The first one takes about a minute longer.
      </UiText>
    </Stack>

    <Stack
      v-if="cli"
      gap="2"
    >
      <UiText weight="semibold">
        Model and effort
      </UiText>
      <UiText
        size="sm"
        tone="muted"
      >
        What new conversations and automations on this Rancher start with, for everyone. {{ admin ? 'As an administrator you can change them here or in Settings.' : 'An administrator sets these.' }}
      </UiText>
      <LaunchFields
        :cli="cli"
        :value="launch[cli]"
        :choices="launchChoices ? launchChoices[cli] : null"
        :unset="launchUnset"
        :disabled="!admin"
        @update:value="setLaunch(cli, $event)"
      />
    </Stack>

    <UiBanner
      v-if="error"
      color="error"
      :label="error"
    />
    <Row justify="end">
      <UiButton
        variant="primary"
        :disabled="!canSave"
        data-testid="setup-agent-save"
        @click="save"
      >
        {{ saving ? 'Saving…' : 'Save and continue' }}
      </UiButton>
    </Row>
  </Stack>
</template>
