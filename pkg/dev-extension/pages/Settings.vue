<script>
// Settings: Connections first (onboarding P3: every credential seen, checked, replaced and removed in one
// place, with no field on the page; each is asked for when it is first needed, by the same sheet), then the
// cluster's defaults - which cloud credentials new Ranchers get, the CLI new conversations start with, the
// team - and what Dev is.
//
// The coding agent's sign-in is the conversation's to ask for, when its agent starts.
import AsyncButton from '@shell/components/AsyncButton';
import {
  setSecretKeys,
  listCloudCredentials, setCloudCredentialPropagate, OUR_VERSION, meNow, readMe,
} from '../api';
import { installState } from '../install-state';
import ConnectionsSection from '../components/connect/ConnectionsSection.vue';
import ConnectionRow from '../components/connect/ConnectionRow.vue';
import ClaudeConnection from '../components/connect/ClaudeConnection.vue';
import { watchSetupStatus, setupHealth } from '../setup-status';
import { askAgentSignin, agentSignedInAt } from '../agent-signin';
import { agentSigninRow, agySigninRow } from '../agent-signin.mjs';
import { openAgentPanel } from '../overlay';
import SkillsRow from '../components/connect/SkillsRow.vue';
import RemoveDevSection from '../components/setup/RemoveDevSection.vue';
import DevVersionSection from '../components/version/DevVersionSection.vue';
import PeopleSection from '../components/settings/PeopleSection.vue';
import HooksSettingsSection from '../components/settings/HooksSettingsSection.vue';
import { versionSheet } from '../release-updates';
import { readPrefs, patchPrefs } from '../prefs';
import { CLI_CHOICES } from '../agent-clis.mjs';
import { readTeam, setTeam } from '../automations';
import { readAgentDefaults, saveAgentDefaults, readAgentChoices } from '../launch-defaults';
import { devSettings } from '../dev-settings.mjs';
import { saveClusterSetting } from '../connect';
import LaunchFields from '../components/LaunchFields.vue';
import ArrayList from '@shell/components/form/ArrayList';
import GithubLoginInput from '../components/GithubLoginInput.vue';
import CloudCredentialInput from '../components/CloudCredentialInput.vue';
import FileExplorer from '../components/FileExplorer';
import {
  Page, Section, Stack, Row, Divider,
  UiLoading, UiBanner, UiText, UiLink, UiRadioGroup, UiSwitch, UiModal, UiList,
} from '../ui';

export default {
  name: 'DevSettings',

  components: {
    AsyncButton, FileExplorer, ArrayList, GithubLoginInput, CloudCredentialInput, LaunchFields, ConnectionsSection, ConnectionRow, ClaudeConnection, SkillsRow, RemoveDevSection, DevVersionSection, PeopleSection, HooksSettingsSection,
    Page, Section, Stack, Row, Divider,
    UiLoading, UiBanner, UiText, UiLink, UiRadioGroup, UiSwitch, UiModal, UiList,
  },

  async fetch() {
    await this.refresh();
  },

  data() {
    return {
      /** Which CLI new conversations are held with. '' reads as claude. */
      cli:               '',
      /** New conversation runtime: '' or 'structured' (default) vs 'tmux' (legacy PTY). */
      chatAdapter:       '',
      chatAdapterSaving: false,
      /** What each CLI starts with when a conversation's creator does not say (launch-options.mjs), and what each offers. */
      launch:       { claude: { model: '', effort: '', mode: '' }, agy: { model: '', effort: '', mode: '' } },
      launchChoices: null,
      launchSaving:  '',
      /** The cards that fold, shut until opened: what is in them is changed rarely. */
      showCreds:     false,
      showCli:       false,
      showAdminOrgs: false,
      showHooks:     false,
      install:      installState,
      me:           meNow,
      /** dev-api's health as setup-status last heard it: Claude Code's sign-in, which the Agent CLI card says (2026-12-01b, N8). */
      agentHealth:  null,
      /** Whether the person has an agent of their own (setup-status.ts `agentOwn`): the Agent CLI section is drawn only when true. */
      agentOwn:     null,
      /** The team, one login a row as edited, and as dev-api has it. */
      teamRows:     [],
      teamSaved:    [],
      /** dev-api could not be asked, so the card says that rather than showing nobody. */
      teamUnread:   false,
      /** The same of the cloud credentials, which is not having none. */
      credsUnread:  false,
      /**
       * The Team card, open. Shut like the other cards that hold a list, and open when this page
       * was reached for it - the Automations page's "Edit in Settings" links to #team.
       */
      // The route's hash on a link from inside the dashboard; the window's on a page loaded at #team.
      showTeam:     this.$route?.hash === '#team' || (typeof window !== 'undefined' && window.location.hash === '#team'),
      /** The filesystem explorer, which is a dialog rather than a section: it wants the room. */
      showFiles:    false,
      keys:     [],
      // The managing Rancher's cloud credentials, and which are set to propagate to new
      // provisioned instances. `credsSaved` is the on-disk state, to know what a Save changed.
      credentials:        [],
      credsSaved:         [],
      propagatedCredRows: [],
      // GitHub organization IDs whose members are administrators of every newly provisioned Rancher instance (dev-system/dev-settings).
      adminOrgRows:       [],
      adminOrgsSaved:     [],
      error:    '',
      /** Which Save the error is from (a section's id, `creds`, `team`), so it shows under that button; '' for none. */
      errorAt:  '',
      highlighted: '',
      highlightTimer: null,
    };
  },

  watch: {
    '$route.hash'() {
      this.applyFocusTarget();
    },
    // A page loaded at #dev-version (Reload page, an inbox action from another tab) is scrolled there once the page
    // is drawn: the call refresh() makes runs while the loading state still stands in for it, and found nothing.
    '$fetchState.pending'(pending) {
      if (!pending) {
        this.$nextTick(() => this.applyFocusTarget());
      }
    },
    '$route.query.focus'() {
      this.applyFocusTarget();
    },
  },

  beforeUnmount() {
    clearTimeout(this.highlightTimer);
    this.stopAgentHealth?.();
  },

  computed: {
    /** This release, as the ConfigMaps it writes are stamped. */
    version: () => OUR_VERSION,

    /** Whether the viewer is a Rancher administrator (installState.admin). */
    isAdmin() {
      return this.install.admin === true;
    },

    /** Summary line on the collapsed Instance admin organizations section. */
    adminOrgsMeta() {
      if (!this.adminOrgsSaved.length) {
        return 'None set: creator only';
      }

      return `${ this.adminOrgsSaved.length } organization${ this.adminOrgsSaved.length === 1 ? '' : 's' }`;
    },

    /** The CLIs to choose between; a module constant is not visible to the template. */
    CLI_CHOICES: () => CLI_CHOICES,

    /** The CLI new conversations run with, as the shut Agent CLI card names it, and when Claude Code needs signing in. */
    cliLabel() {
      const label = CLI_CHOICES.find((c) => c.id === (this.cli || 'claude'))?.label || this.cli;

      const agy = this.cli === 'agy';

      if ((agy ? this.agyRow : this.agentRow).state === 'signed-out') {
        return `${ label } · Not signed in`;
      }

      return agy && this.agentRow.state === 'signed-out' ? `${ label } · Claude Code is not signed in` : label;
    },

    /** Claude Code's sign-in, as the Agent CLI card's first row (ConnectionRow's shape). */
    agentRow() {
      return agentSigninRow(this.agentHealth, { cli: this.cli || 'claude', signedInAt: agentSignedInAt() });
    },

    /** Antigravity's, the row under it. */
    agyRow() {
      return agySigninRow(this.agentHealth, { cli: this.cli || 'claude', agySignedInAt: agentSignedInAt('agy') });
    },

    /** The Rancher card's line. */
    credsMeta() {
      return this.credsUnread ? 'Your cloud credentials could not be read. Reload the page to try again.' : `${ this.credsSaved.filter((c) => c.propagate).length } of ${ this.credentials.length } of your cloud credentials go into your new Ranchers`;
    },

    /** Who the team is, as the shut Team card says it. */
    teamMeta() {
      if (this.teamUnread) {
        return 'The in-cluster API could not be asked for the team.';
      }
      if (!this.teamSaved.length) {
        return 'None set: everyone';
      }

      return `${ this.teamSaved.length } ${ this.teamSaved.length === 1 ? 'person' : 'people' }`;
    },


  },

  mounted() {
    this.stopAgentHealth = watchSetupStatus((status) => {
      this.agentHealth = setupHealth();
      this.agentOwn = status.agentOwn;
    });
  },

  methods: {
    /** The Agent CLI card's rows: Sign in opens `cli`'s sheet, Open the agent the drawer. */
    async pickAgent(id, cli = 'claude') {
      if (id === 'signin') {
        await askAgentSignin(null, { cli });
      } else if (id === 'open') {
        openAgentPanel();
      }
    },

    /** Hold new conversations with this CLI from now on. */
    /**
     * The default CLI: dev-api's, which a skill or a script starting a conversation without one gets, and
     * the person's preference, which the + buttons read. Both, so the two cannot disagree.
     */
    async setCli(id) {
      this.cli = id;
      saveAgentDefaults({ cli: id }).catch((e) => {
        this.error = e.message || String(e);
      });
      await patchPrefs([{ op: 'set', path: 'cli', value: id }]).catch((e) => {
        this.error = e.message || String(e);
      });
    },

    async setChatAdapter(on) {
      const before = this.chatAdapter;
      const next = on ? 'structured' : 'tmux';

      this.chatAdapter = next;
      this.chatAdapterSaving = true;
      try {
        await patchPrefs([{ op: 'set', path: 'chatAdapter', value: next }]);
      } catch (e) {
        this.chatAdapter = before;
        this.error = e.message || String(e);
      } finally {
        this.chatAdapterSaving = false;
      }
    },

    /** One CLI's model, effort and mode, saved as they are picked. */
    async setLaunch(cli, value) {
      const before = this.launch[cli];

      this.launch = { ...this.launch, [cli]: value };
      this.launchSaving = cli;
      try {
        const kept = await saveAgentDefaults({ [cli]: value });

        this.launch = { claude: kept.claude, agy: kept.agy };
      } catch (e) {
        this.launch = { ...this.launch, [cli]: before };
        this.error = e.message || String(e);
      } finally {
        this.launchSaving = '';
      }
    },

    /** What '' is in Settings: the CLI's own setting, its settings file. */
    launchUnset(cli) {
      const own = `${ cli === 'agy' ? 'Antigravity' : 'Claude Code' }'s own`;

      return { model: own, effort: own, mode: cli === 'agy' ? 'auto (its own)' : 'Skip permissions (its own)' };
    },

    /** The rows, the way dev-api keeps them: no blanks, no @, no repeats whatever the case, in order. */
    teamList() {
      const seen = new Set();

      return this.teamRows.map((l) => String(l || '').trim().replace(/^@/, '')).filter((l) => {
        const key = l.toLowerCase();

        if (!l || seen.has(key)) {
          return false;
        }
        seen.add(key);

        return true;
      }).sort((a, b) => a.localeCompare(b));
    },

    teamChanged() {
      return this.teamList().join(' ').toLowerCase() !== this.teamSaved.join(' ').toLowerCase();
    },

    async saveTeam(done) {
      this.error = '';
      this.errorAt = '';

      try {
        this.teamSaved = await setTeam(this.teamList());
        this.teamRows = [...this.teamSaved];
        this.teamUnread = false;
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        this.errorAt = 'team';
        done(false);
      }
    },

    /**
     * Expand, scroll to, and highlight a section or specific secret setting referenced by
     * `#<target>` or `?focus=<target>` (for example `#GH_TOKEN`, `#tokens`, `#team`, `#cli`).
     */
    async applyFocusTarget() {
      const raw = String(
        this.$route?.query?.focus
        || this.$route?.hash
        || (typeof window !== 'undefined' ? window.location.hash : '')
        || ''
      ).replace(/^#/, '').trim();

      if (!raw) {
        return;
      }

      // A credential's key (`#GH_TOKEN`) or the old `#tokens` is the Connections section now.
      const secretMatch = /^[A-Z][A-Z0-9_]+$/.test(raw) || raw.toLowerCase() === 'tokens';
      let domId = '';
      let highlightKey = '';

      if (secretMatch) {
        domId = 'connections';
        highlightKey = 'connections';
      } else {
        const lower = raw.toLowerCase();
        const sectionMap = {
          connections:         { id: 'connections' },
          rancher:             { id: 'rancher', open: () => { this.showCreds = true; } },
          creds:               { id: 'cloud-credentials', open: () => { this.showCreds = true; } },
          credentials:         { id: 'cloud-credentials', open: () => { this.showCreds = true; } },
          'cloud-credentials': { id: 'cloud-credentials', open: () => { this.showCreds = true; } },
          defaults:            { id: 'instance-admins', open: () => { this.showAdminOrgs = true; } },
          hooks:               { id: 'hooks', open: () => { this.showHooks = true; } },
          'instance-admins':   { id: 'instance-admins', open: () => { this.showAdminOrgs = true; } },
          cli:                 { id: 'cli', open: () => { this.showCli = true; } },
          'agent-cli':         { id: 'cli', open: () => { this.showCli = true; } },
          // How new conversations connect, inside Agent CLI: the Coding agent row's Edit (connections.mjs).
          'claude-connection': { id: 'claude-connection', highlight: 'cli', open: () => { this.showCli = true; } },
          team:                { id: 'team', open: () => { this.showTeam = true; } },
          skills:              { id: 'skills' },
          files:               { id: 'files' },
          about:               { id: 'about' },
          'dev-version':       { id: 'dev-version' },
          'dev-version-history': { id: 'dev-version', open: () => { versionSheet.historyOpen = true; } },
        };
        const hit = sectionMap[lower];

        if (!hit) {
          return;
        }
        hit.open?.();
        domId = hit.id;
        highlightKey = hit.highlight || hit.id;
      }

      this.highlighted = highlightKey;
      clearTimeout(this.highlightTimer);
      this.highlightTimer = setTimeout(() => {
        if (this.highlighted === highlightKey) {
          this.highlighted = '';
        }
      }, 4000);

      // A target inside a section (how new conversations connect, in Agent CLI) is drawn only once the section opens,
      // which on a fresh load is after this: so wait for it, up to three seconds, rather than scroll to nothing.
      let el = null;

      for (let i = 0; i < 30 && !el; i++) {
        await this.$nextTick();
        el = this.$el?.querySelector?.(`[id="${ domId }"]`);
        if (!el) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }

      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        this.holdInView(el);
      }
    },

    /**
     * Keep `el` in view while the sections above it fill in (Connections reads each account after the page is drawn,
     * which moved Dev version out of sight: P5's pass, Reload page). Until the person scrolls, presses or types, or
     * for ten seconds.
     */
    holdInView(el) {
      if (typeof ResizeObserver === 'undefined' || !this.$el?.nodeType || this.$el.nodeType !== 1) {
        return;
      }
      const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
      const observer = new ResizeObserver(() => {
        const top = el.isConnected ? el.getBoundingClientRect().top : 0;

        if (top < 0 || top > window.innerHeight * 0.6) {
          el.scrollIntoView({ block: 'center' });
        }
      });
      const stop = () => {
        observer.disconnect();
        events.forEach((name) => window.removeEventListener(name, stop, true));
      };

      // Every box from the target up to the page: the page keeps its height while its body scrolls, so watching it alone
      // missed Connections filling in above, and a target reached from Setup ended below the fold (2026-12-15).
      for (let node = el.parentElement; node; node = node.parentElement) {
        observer.observe(node);
        if (node === this.$el) {
          break;
        }
      }
      events.forEach((name) => window.addEventListener(name, stop, true));
      setTimeout(stop, 10_000);
    },

    async refresh() {
      const [keys, prefs, creds, team] = await Promise.all([
        setSecretKeys().catch(() => []),
        readPrefs().catch(() => ({})),
        listCloudCredentials().catch(() => null),
        readTeam().catch(() => null),
        readMe().catch(() => null),
      ]);

      readAgentDefaults().then((d) => {
        this.launch = { claude: d.claude, agy: d.agy };
        if (d.cli && !this.cli) {
          this.cli = d.cli;
        }
      });
      readAgentChoices().then((c) => {
        this.launchChoices = c;
      });

      this.teamUnread = !team;
      this.teamSaved = team || [];
      this.teamRows = [...this.teamSaved];

      this.keys = keys;
      this.$nextTick(() => this.applyFocusTarget());
      this.cli = prefs.cli || '';
      this.chatAdapter = prefs.chatAdapter || '';
      const credentials = creds || [];

      this.credsUnread = !creds;
      this.credentials = credentials.map((cred) => ({ ...cred }));
      this.credsSaved = credentials.map((cred) => ({ ...cred }));
      this.propagatedCredRows = credentials.filter((cred) => cred.propagate).map((cred) => cred.id);
      const orgs = devSettings().instanceAdminOrgs || [];

      this.adminOrgsSaved = [...orgs];
      this.adminOrgRows = [...orgs];
    },

    /** Unique valid numeric GitHub organization IDs from the ArrayList rows. */
    selectedAdminOrgs() {
      return [...new Set(this.adminOrgRows.map((id) => String(id || '').trim()).filter((id) => /^\d{1,12}$/.test(id)))];
    },

    adminOrgsChanged() {
      return this.selectedAdminOrgs().join(',') !== this.adminOrgsSaved.join(',');
    },

    async saveAdminOrgs(done) {
      this.error = '';
      this.errorAt = '';

      try {
        const next = this.selectedAdminOrgs();

        await saveClusterSetting('instanceAdminOrgs', next.join(','));
        this.adminOrgsSaved = [...next];
        this.adminOrgRows = [...next];
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        this.errorAt = 'admin-orgs';
        done(false);
      }
    },

    /** Unique selected credential ids from the ArrayList rows. */
    selectedCredIds() {
      const valid = new Set(this.credentials.map((c) => c.id));

      return [...new Set(this.propagatedCredRows.filter((id) => valid.has(id)))].sort();
    },

    /** Whether the chosen default credentials differ from what is stored. */
    credsChanged() {
      const saved = this.credsSaved.filter((c) => c.propagate).map((c) => c.id).sort();

      return this.selectedCredIds().join(',') !== saved.join(',');
    },

    /** Write only the credentials whose default status changed, so this touches nothing else. */
    async saveCreds(done) {
      this.error = '';
      this.errorAt = '';

      const nextSet = new Set(this.selectedCredIds());
      const was = Object.fromEntries(this.credsSaved.map((cred) => [cred.id, !!cred.propagate]));
      const changed = this.credentials.filter((cred) => !!was[cred.id] !== nextSet.has(cred.id));

      try {
        for (const cred of changed) {
          await setCloudCredentialPropagate(cred.id, nextSet.has(cred.id));
        }
        this.credentials = this.credentials.map((cred) => ({ ...cred, propagate: nextSet.has(cred.id) }));
        this.credsSaved = this.credentials.map((cred) => ({ ...cred }));
        this.propagatedCredRows = this.selectedCredIds();
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        this.errorAt = 'creds';
        done(false);
      }
    },
  },
};
</script>

<template>
  <UiLoading v-if="$fetchState.pending" />
  <Page
    v-else
    title="Settings"
    lede="Your connections and defaults."
  >
    <Stack gap="5">
      <!--
        Nothing here announces anything (the notification rules): what the install could not create and the release
        pin are in the bell's inbox, the setup page is in the Dev menu, and each Save says its result on itself.
      -->
      <!-- An error with no button of its own: reading the page. A Save's error is under that Save. -->
      <UiBanner
        v-if="error && !errorAt"
        color="error"
        :label="error"
      />

      <!--
        Every credential, seen, checked, replaced and removed in one place (onboarding P3): no field here, every
        change through the same ask as the first time.
      -->
      <ConnectionsSection />

      <!--
        Rancher instance defaults: define Rancher cloud credentials and choose which ones are
        automatically copied into newly provisioned Rancher instances by default.
      -->
      <Section
        id="rancher"
        v-model:open="showCreds"
        boxed
        collapsible
        :tone="highlighted === 'rancher' ? 'accent' : 'plain'"
        title="Rancher"
        icon="icon-globe"
        :meta="credsMeta"
        head-testid="settings-creds-toggle"
      >
        <Section
          id="cloud-credentials"
          variant="label"
          level="4"
          title="Cloud credentials"
          meta="Choose which of your cloud credentials are copied into the Ranchers you create."
        >
          <template #actions>
            <UiLink href="/dashboard/c/_/manager/cloudCredential">
              Open in Rancher
            </UiLink>
          </template>

          <UiText
            v-if="!credentials.length"
            as="p"
            size="sm"
            tone="muted"
          >
            {{ credsUnread ? credsMeta : 'You have no cloud credentials on this Rancher yet. Workbench asks for one the first time you create a Rancher.' }}
          </UiText>
          <template v-else>
            <ArrayList
              v-model:value="propagatedCredRows"
              :protip="false"
              add-label="Add credential"
              remove-label="Remove"
              data-testid="settings-creds-list"
            >
              <template #value="{ row }">
                <CloudCredentialInput
                  v-model:value="row.value"
                  :options="credentials"
                  :exclude="propagatedCredRows"
                  aria-label="Cloud credential to copy by default"
                />
              </template>
            </ArrayList>
            <Stack gap="1">
              <Row>
                <AsyncButton
                  mode="apply"
                  action-label="Save defaults"
                  :disabled="!credsChanged()"
                  :aria-describedby="errorAt === 'creds' ? 'settings-error-creds' : undefined"
                  @click="saveCreds"
                />
              </Row>
              <UiText
                v-if="error && errorAt === 'creds'"
                id="settings-error-creds"
                size="sm"
                tone="error"
                role="alert"
              >
                {{ error }}
              </UiText>
            </Stack>
          </template>
        </Section>
      </Section>

      <!--
        Which CLI a conversation is held with. A preference rather than a per-conversation choice:
        a pane is its CLI for as long as it lives, so this decides what the next one opens with.
      -->
      <!-- Absent without an agent of one's own (design B3, multi-user P2.13), and until that is known (R2-S1). -->
      <Section
        v-if="agentOwn === true"
        id="cli"
        v-model:open="showCli"
        boxed
        collapsible
        :tone="highlighted === 'cli' ? 'accent' : 'plain'"
        title="Agent CLI"
        icon="icon-terminal"
        :meta="cliLabel"
        head-testid="settings-cli-toggle"
      >
        <!-- Whether each CLI is signed in, where a person looks for it (2026-12-01b, N8): every agent needs its own. -->
        <UiList label="Agent sign-ins">
          <ConnectionRow
            :row="agentRow"
            @pick="pickAgent"
          />
          <ConnectionRow
            :row="agyRow"
            @pick="(id) => pickAgent(id, 'agy')"
          />
        </UiList>
        <!--
          How new conversations connect: the Claude login or Claude Platform on AWS (claude-connection.mjs). This
          Rancher's, with one key for everyone, so an administrator's to set (GET and POST /claude/connection are `a`).
        -->
        <ClaudeConnection
          v-if="isAdmin"
          id="claude-connection"
        />
        <UiRadioGroup
          :model-value="cli || 'claude'"
          :options="CLI_CHOICES.map((c) => ({ value: c.id, label: c.label }))"
          @update:model-value="setCli"
        />
        <Stack gap="1">
          <UiSwitch
            :model-value="chatAdapter !== 'tmux'"
            :busy="chatAdapterSaving"
            label="Structured chat"
            data-testid="settings-structured-chat"
            @update:model-value="setChatAdapter"
          />
          <UiText
            size="sm"
            tone="muted"
          >
            New conversations stream directly from the agent instead of scraping a terminal. Turn off to use legacy tmux for new conversations; existing conversations keep their current mode.
          </UiText>
        </Stack>
        <!--
          What each CLI starts with when whoever makes a conversation does not say: the + buttons'
          plain press, and a skill or script calling POST /conversations without `model`, `effort`
          or `mode`. Each is the CLI's own flag every time the pane starts (launch-options.mjs).
        -->
        <Stack
          v-for="choice in CLI_CHOICES"
          :key="`launch-${ choice.id }`"
          gap="2"
        >
          <Row
            gap="2"
            align="baseline"
          >
            <UiText weight="semibold">
              {{ choice.label }} starts with
            </UiText>
            <UiText
              v-if="launchSaving === choice.id"
              size="sm"
              tone="muted"
            >
              Saving…
            </UiText>
          </Row>
          <LaunchFields
            :cli="choice.id"
            :value="launch[choice.id]"
            :choices="launchChoices ? launchChoices[choice.id] : null"
            :unset="launchUnset(choice.id)"
            @update:value="setLaunch(choice.id, $event)"
          />
        </Stack>
      </Section>

      <!--
        Whose work an automation starts an agent for. dev-api keeps it (PUT /automations/team) and
        hands it to every script run as $TEAM; the review and feedback scripts read it.
      -->
      <Section
        id="team"
        v-model:open="showTeam"
        boxed
        collapsible
        :tone="highlighted === 'team' ? 'accent' : 'plain'"
        title="Team"
        icon="icon-user"
        :meta="teamMeta"
        data-testid="settings-team"
        head-testid="settings-team-toggle"
      >
        <!-- One person a row; each row suggests the dashboard's collaborators, then all of GitHub. -->
        <ArrayList
          v-model:value="teamRows"
          :protip="false"
          add-label="Add someone"
          remove-label="Remove"
          data-testid="settings-team-list"
        >
          <template #value="{ row }">
            <GithubLoginInput
              v-model:value="row.value"
              :exclude="teamRows"
              aria-label="Teammate's GitHub login"
            />
          </template>
        </ArrayList>
        <Stack gap="1">
          <Row>
            <AsyncButton
              mode="apply"
              action-label="Save team"
              :disabled="!teamChanged()"
              :aria-describedby="errorAt === 'team' ? 'settings-error-team' : undefined"
              @click="saveTeam"
            />
          </Row>
          <UiText
            v-if="error && errorAt === 'team'"
            id="settings-error-team"
            size="sm"
            tone="error"
            role="alert"
          >
            {{ error }}
          </UiText>
        </Stack>
      </Section>

      <!-- Skills lives here rather than as a rail shortcut of its own: it is something you set up,
           like the secrets, not somewhere you go often. Onboarding P4: one row says where they come from and
           whether agents can use them, and Open skills is the page itself. -->
      <Section
        boxed
        title="Skills"
        icon="icon-file"
        id="skills"
        :tone="highlighted === 'skills' ? 'accent' : 'plain'"
        data-testid="settings-skills"
      >
        <SkillsRow />
      </Section>

      <!--
        For everyone on this Rancher: administrator-only cluster-wide settings (People, Hooks, Instance admin
        organizations, Filesystem). Omitted with its divider for everyone else.
      -->
      <Divider
        v-if="isAdmin"
        label="For everyone on this Rancher"
        data-testid="settings-everyone-divider"
      />

      <PeopleSection v-if="isAdmin" />

      <HooksSettingsSection
        v-if="isAdmin"
        v-model:open="showHooks"
        :tone="highlighted === 'hooks' ? 'accent' : 'plain'"
      />

      <Section
        v-if="isAdmin"
        id="instance-admins"
        v-model:open="showAdminOrgs"
        boxed
        collapsible
        :tone="highlighted === 'instance-admins' ? 'accent' : 'plain'"
        title="Instance admin organizations"
        icon="icon-gear"
        :meta="adminOrgsMeta"
        data-testid="settings-instance-admins"
        head-testid="settings-instance-admins-toggle"
      >
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          GitHub organization numeric IDs whose members can sign in as administrators on every newly provisioned Rancher instance and share host. When unset, only the creator can sign in.
        </UiText>
        <ArrayList
          v-model:value="adminOrgRows"
          :protip="false"
          add-label="Add organization ID"
          remove-label="Remove"
          value-placeholder="Numeric GitHub organization ID"
          data-testid="settings-admin-orgs-list"
        />
        <Stack gap="1">
          <Row>
            <AsyncButton
              mode="apply"
              action-label="Save organizations"
              :disabled="!adminOrgsChanged()"
              :aria-describedby="errorAt === 'admin-orgs' ? 'settings-error-admin-orgs' : undefined"
              @click="saveAdminOrgs"
            />
          </Row>
          <UiText
            v-if="error && errorAt === 'admin-orgs'"
            id="settings-error-admin-orgs"
            size="sm"
            tone="error"
            role="alert"
          >
            {{ error }}
          </UiText>
        </Stack>
      </Section>

      <Section
        v-if="isAdmin"
        boxed
        go
        title="Filesystem"
        icon="icon-folder"
        id="files"
        :tone="highlighted === 'files' ? 'accent' : 'plain'"
        data-testid="settings-files"
        @go="showFiles = true"
      />

      <Section
        id="about"
        boxed
        :tone="highlighted === 'about' || highlighted === 'dev-version' ? 'accent' : 'plain'"
        title="About"
        icon="icon-info"
        data-testid="settings-about"
      >
        <Stack gap="4">
          <!-- P5: Dev's version and its updates, for everyone; only administrators get its actions. -->
          <DevVersionSection />

          <!-- P2: removing Dev, for administrators only (components/setup/RemoveDevSection.vue). -->
          <RemoveDevSection />
        </Stack>
      </Section>
    </Stack>


    <UiModal
      v-if="isAdmin && showFiles"
      size="large"
      title="Filesystem"
      @close="showFiles = false"
    >
      <FileExplorer />
    </UiModal>
  </Page>
</template>
