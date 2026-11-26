<script>
// Settings: the one place a secret is set, generated from what declared it.
//
// Nothing here is written per key. The fields come from the declarations in templates.ts, global
// ones first and then one section per template, so adding a secret is a data change in the same
// way adding a template is. That is also what keeps this page and the sidecar cards agreeing
// about which keys exist.
//
// Three rules the store's shape imposes on this page:
//
//   - a stored value is not in the page until it is asked for. A field shows whether its key is
//     set, and the eye beside it fetches the value and shows it; pressing the eye again both
//     hides it and forgets it. So a page someone left open shows nothing to whoever walks past,
//     and the one thing a token is for - reading it, to paste it somewhere else - does not mean
//     clearing the key and finding it again elsewhere.
//   - saving writes only the fields that were touched, so opening this page and pressing Save
//     cannot blank a key nobody could see.
//   - the eye is a toggle on the box rather than a second copy of the value: once something has
//     been typed it is what the eye shows, because it is what Save will write.
//
// The claude login is on this page too, as an identity rather than a secret: who it is and
// whether it is still valid, never the token.
import AsyncButton from '@shell/components/AsyncButton';
import { LabeledInput } from '@components/Form/LabeledInput';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import {
  setSecretKeys, saveSecrets, secretValue,
  listCloudCredentials, setCloudCredentialPropagate, installProblems, OUR_VERSION, releasePin, pinnedInstalls,
} from '../api';
import { releasePinLine, releasePinStops } from '../release-pin.mjs';
import { whoami as askWhoami } from '../ui-aggregator';
import { GLOBAL_SECRETS, SECRET_GROUPS } from '../secrets';
import { readPrefs, patchPrefs } from '../prefs';
import { CLI_CHOICES } from '../agent-clis.mjs';
import { readTeam, setTeam } from '../automations';
import { readAgentDefaults, saveAgentDefaults, readAgentChoices } from '../launch-defaults';
import LaunchFields from '../components/LaunchFields.vue';
import ArrayList from '@shell/components/form/ArrayList';
import GithubLoginInput from '../components/GithubLoginInput.vue';
import CloudCredentialInput from '../components/CloudCredentialInput.vue';
import { DEV_PRODUCT, BLANK_CLUSTER, SKILLS_ROUTE } from '../config/constants';
import FileExplorer from '../components/FileExplorer';
import {
  Page, Section, Stack, Row, Grid, Box, Divider,
  UiLoading, UiBanner, UiButton, UiIconButton, UiText, UiLink, UiCode, UiCheckbox, UiRadioGroup, UiModal,
} from '../ui';

export default {
  name: 'DevSettings',

  components: {
    AsyncButton, LabeledInput, LabeledSelect, FileExplorer, ArrayList, GithubLoginInput, CloudCredentialInput, LaunchFields,
    Page, Section, Stack, Row, Grid, Box, Divider,
    UiLoading, UiBanner, UiButton, UiIconButton, UiText, UiLink, UiCode, UiCheckbox, UiRadioGroup, UiModal,
  },

  async fetch() {
    await this.refresh();
  },

  data() {
    return {
      /*
       * What the install could not create, read once when this page opens.
       *
       * Not reactive, and it does not need to be: the install runs on page load, well before
       * anybody navigates here, so by the time this is read it has finished trying.
       */
      installTrouble: installProblems(),
      /** Which CLI new conversations are held with. '' reads as claude. */
      cli:          '',
      /** What each CLI starts with when a conversation's creator does not say (launch-options.mjs), and what each offers. */
      launch:       { claude: { model: '', effort: '', mode: '' }, agy: { model: '', effort: '', mode: '' } },
      launchChoices: null,
      launchSaving:  '',
      /** The cards that fold, shut until opened: what is in them is changed rarely. */
      showTokens:   this.$route?.hash === '#tokens' || (typeof window !== 'undefined' && window.location.hash === '#tokens'),
      showCreds:    false,
      showCli:      false,
      /** The team, one login a row as edited, and as dev-api has it. */
      teamRows:     [],
      teamSaved:    [],
      /** dev-api could not be asked, so the card says that rather than showing nobody. */
      teamUnread:   false,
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
      addingCred:         false,
      savingNewCred: false,
      newCredError: '',
      newCred:      {
        provider:        'aws',
        name:            '',
        propagate:       true,
        accessKey:       '',
        secretKey:       '',
        defaultRegion:   'us-west-2',
        token:           '',
        clientId:        '',
        clientSecret:    '',
        subscriptionId:  '',
        authEncodedJson: '',
        kubeconfig:      '',
      },
      credProviders: [
        { label: 'Amazon EC2 (AWS)', value: 'aws' },
        { label: 'DigitalOcean', value: 'digitalocean' },
        { label: 'Linode', value: 'linode' },
        { label: 'Azure', value: 'azure' },
        { label: 'Google (GCP)', value: 'google' },
        { label: 'Harvester', value: 'harvester' },
      ],
      // Key to the string typed into its field. A key that is not in here was not touched, and
      // is not written on Save. An empty field is never in here: clearing is what Clear is for.
      edits:    {},
      // Key to the stored value, for the keys whose eye has been pressed. Fetched then, not on
      // load, and dropped again when the eye closes.
      revealed: {},
      // Key to whether its box is showing plain text. Separate from `revealed` because a key
      // being typed into has nothing to fetch and still has something to show.
      shown:    {},
      error:    '',
      saved:    false,
      /**
       * Who the cluster says this person is, from ui-aggregator-api's whoami (step C1), or why it
       * could not be read. Read once when the page opens, after it has drawn: nothing else on the
       * page waits for it.
       */
      whoami:      null,
      whoamiError: '',
      /**
       * The release pin as this page load read it (api.ts releasePin, one read a load), and the installers it kept from
       * writing. Asked when the page opens; the install asked first, on load, so this is its answer, not a second read.
       */
      pin:         null,
      pinSkipped:  [],
      highlighted: '',
      highlightTimer: null,
    };
  },

  watch: {
    '$route.hash'() {
      this.applyFocusTarget();
    },
    '$route.query.focus'() {
      this.applyFocusTarget();
    },
  },

  beforeUnmount() {
    clearTimeout(this.highlightTimer);
  },

  computed: {
    /** This release, as the ConfigMaps it writes are stamped. */
    version: () => OUR_VERSION,

    /** What the pin means for this tab, in a sentence (release-pin.mjs). */
    pinLine() {
      return releasePinLine(this.pin, OUR_VERSION);
    },

    /** Whether the pin names another release, so this tab's installers wrote nothing. */
    pinStops() {
      return releasePinStops(this.pin, OUR_VERSION);
    },

    /** `loading`, `ok` or `error`: what the About card's whoami line is showing, for a check to read. */
    whoamiState() {
      if (this.whoami) {
        return 'ok';
      }

      return this.whoamiError ? 'error' : 'loading';
    },

    whoamiText() {
      if (this.whoami) {
        const groups = this.whoami.groups.length ? ` (${ this.whoami.groups.join(', ') })` : '';

        return `The cluster knows you as ${ this.whoami.username }${ groups }.`;
      }

      return this.whoamiError ? `ui-aggregator-api could not say who you are: ${ this.whoamiError }` : 'Asking the cluster who you are...';
    },

    /** The CLIs to choose between; a module constant is not visible to the template. */
    CLI_CHOICES: () => CLI_CHOICES,

    /** Where the Skills page is - a link here now, rather than its own shortcut in the rail. */
    skillsTo() {
      return { name: SKILLS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

    /** The CLI new conversations run with, as the shut Agent CLI card names it. */
    cliLabel() {
      return CLI_CHOICES.find((c) => c.id === (this.cli || 'claude'))?.label || this.cli;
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

    /**
     * The sections. One, now that templates are Apps Plus apps and carry their own values: the
     * global secrets, with a heading per group.
     */
    sections() {
      const secrets = GLOBAL_SECRETS.map((secret) => this.field(secret, secret.key));

      return [
        {
          id:     'tokens',
          title:  'Tokens',
          secrets,
          // A heading per group, in the order secrets.ts declares them, and only for the groups
          // that have a field: a heading over nothing reads as something having failed to load.
          groups: SECRET_GROUPS
            .map((group) => ({ ...group, secrets: secrets.filter((secret) => (secret.group || SECRET_GROUPS[0].id) === group.id) }))
            .filter((group) => group.secrets.length),
        },
      ];
    },
    writes() {
      return { ...this.edits };
    },

  },

  mounted() {
    this.readWhoami();
    this.readPin();
  },

  methods: {
    /** The release pin this load read; it never fails, an unreadable pin is a state of its own. */
    async readPin() {
      this.pin = await releasePin();
      this.pinSkipped = pinnedInstalls();
    },

    /** Ask ui-aggregator-api who the cluster says this is; a failure is said, never thrown. */
    async readWhoami() {
      try {
        this.whoami = await askWhoami();
        this.whoamiError = '';
      } catch (e) {
        this.whoami = null;
        this.whoamiError = e.message || String(e);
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

    /** How many of a section's keys have a value, which is the card's summary line. */
    configured(section) {
      return section.secrets.filter((secret) => secret.set).length;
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

      try {
        this.teamSaved = await setTeam(this.teamList());
        this.teamRows = [...this.teamSaved];
        this.teamUnread = false;
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    field(secret, key) {
      return {
        ...secret,
        storeKey: key,
        set:      this.keys.includes(key),
      };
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

      const secretMatch = this.sections
        .flatMap((s) => s.secrets)
        .find((s) => s.storeKey.toLowerCase() === raw.toLowerCase());

      let domId = '';
      let highlightKey = '';

      if (secretMatch) {
        this.showTokens = true;
        domId = `setting-${ secretMatch.storeKey }`;
        highlightKey = secretMatch.storeKey;
      } else {
        const lower = raw.toLowerCase();
        const sectionMap = {
          tokens:              { id: 'tokens', open: () => { this.showTokens = true; } },
          rancher:             { id: 'rancher', open: () => { this.showCreds = true; } },
          creds:               { id: 'cloud-credentials', open: () => { this.showCreds = true; } },
          credentials:         { id: 'cloud-credentials', open: () => { this.showCreds = true; } },
          'cloud-credentials': { id: 'cloud-credentials', open: () => { this.showCreds = true; } },
          cli:                 { id: 'cli', open: () => { this.showCli = true; } },
          'agent-cli':         { id: 'cli', open: () => { this.showCli = true; } },
          team:                { id: 'team', open: () => { this.showTeam = true; } },
          skills:              { id: 'skills' },
          files:               { id: 'files' },
          about:               { id: 'about' },
        };
        const hit = sectionMap[lower];

        if (!hit) {
          return;
        }
        hit.open?.();
        domId = hit.id;
        highlightKey = hit.id;
      }

      this.highlighted = highlightKey;
      clearTimeout(this.highlightTimer);
      this.highlightTimer = setTimeout(() => {
        if (this.highlighted === highlightKey) {
          this.highlighted = '';
        }
      }, 4000);

      await this.$nextTick();
      const el = this.$el?.querySelector?.(`[id="${ domId }"]`);

      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (secretMatch) {
          const input = el.querySelector('input, textarea');

          input?.focus?.({ preventScroll: true });
        }
      }
    },

    async refresh() {
      const [keys, prefs, credentials, team] = await Promise.all([
        setSecretKeys().catch(() => []),
        readPrefs().catch(() => ({})),
        listCloudCredentials().catch(() => []),
        readTeam().catch(() => null),
      ]);

      readAgentDefaults().then((d) => {
        this.launch = { claude: d.claude, agy: d.agy };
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
      this.credentials = credentials.map((cred) => ({ ...cred }));
      this.credsSaved = credentials.map((cred) => ({ ...cred }));
      this.propagatedCredRows = credentials.filter((cred) => cred.propagate).map((cred) => cred.id);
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
      this.saved = false;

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
        this.saved = true;
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    resetNewCred() {
      this.newCredError = '';
      this.newCred = {
        provider:        'aws',
        name:            '',
        propagate:       true,
        accessKey:       '',
        secretKey:       '',
        defaultRegion:   'us-west-2',
        token:           '',
        clientId:        '',
        clientSecret:    '',
        subscriptionId:  '',
        authEncodedJson: '',
        kubeconfig:      '',
      };
    },

    canCreateCred() {
      const c = this.newCred;

      if (!c.name.trim()) {
        return false;
      }
      if (c.provider === 'aws') {
        return !!(c.accessKey.trim() && c.secretKey.trim());
      }
      if (c.provider === 'digitalocean' || c.provider === 'linode') {
        return !!c.token.trim();
      }
      if (c.provider === 'azure') {
        return !!(c.clientId.trim() && c.clientSecret.trim() && c.subscriptionId.trim());
      }
      if (c.provider === 'google') {
        return !!c.authEncodedJson.trim();
      }
      if (c.provider === 'harvester') {
        return !!c.kubeconfig.trim();
      }

      return false;
    },

    async createCloudCred() {
      if (!this.canCreateCred() || this.savingNewCred) {
        return;
      }
      const c = this.newCred;
      const body = { type: 'cloudCredential', name: c.name.trim() };

      if (c.provider === 'aws') {
        body.amazonec2credentialConfig = {
          accessKey:     c.accessKey.trim(),
          secretKey:     c.secretKey.trim(),
          defaultRegion: c.defaultRegion.trim() || 'us-west-2',
        };
      } else if (c.provider === 'digitalocean') {
        body.digitaloceancredentialConfig = { accessToken: c.token.trim() };
      } else if (c.provider === 'linode') {
        body.linodecredentialConfig = { token: c.token.trim() };
      } else if (c.provider === 'azure') {
        body.azurecredentialConfig = {
          clientId:       c.clientId.trim(),
          clientSecret:   c.clientSecret.trim(),
          subscriptionId: c.subscriptionId.trim(),
        };
      } else if (c.provider === 'google') {
        body.googlecredentialConfig = { authEncodedJson: c.authEncodedJson.trim() };
      } else if (c.provider === 'harvester') {
        body.harvestercredentialConfig = { kubeconfigContent: c.kubeconfig.trim() };
      }

      this.savingNewCred = true;
      this.newCredError = '';
      try {
        const model = await this.$store.dispatch('rancher/create', body);
        const saved = await model.save();
        const rawId = String(saved?.id || model?.id || '');
        const secretId = rawId.includes(':') ? rawId.split(':').pop() : rawId;

        if (c.propagate && secretId) {
          await setCloudCredentialPropagate(secretId, true).catch(() => {});
        }
        const credentials = await listCloudCredentials().catch(() => []);

        this.credentials = credentials.map((cred) => ({ ...cred }));
        this.credsSaved = credentials.map((cred) => ({ ...cred }));
        this.propagatedCredRows = credentials.filter((cred) => cred.propagate).map((cred) => cred.id);
        this.addingCred = false;
        this.resetNewCred();
      } catch (e) {
        this.newCredError = e?.message || String(e);
      } finally {
        this.savingNewCred = false;
      }
    },

    /**
     * What an empty box shows.
     *
     * A key that is set shows a row of dots, which is what a filled password field looks like
     * everywhere else: the box is empty because the value is not in the page until the eye
     * fetches it, and a sentence saying so read as a field nobody had filled in. What it is and
     * how to replace it are on the line under the field, where the key and its state are.
     */
    placeholder(secret) {
      if (secret.set) {
        return '••••••••••••';
      }

      return secret.generated ? 'Generated when it is first needed' : 'Not set';
    },

    /**
     * What is in the box: what was typed, or the value the eye fetched, or nothing.
     *
     * A key whose eye is shut shows its placeholder rather than a row of dots standing in for a
     * value the page has not got. Typing wins over both, because it is what Save will write.
     */
    fieldValue(secret) {
      return this.edits[secret.storeKey] ?? (this.shown[secret.storeKey] ? this.revealed[secret.storeKey] ?? '' : '');
    },

    /** Whether there is anything to look at: a stored value, or something typed. */
    canReveal(secret) {
      return secret.set || !!this.edits[secret.storeKey];
    },

    /**
     * The eye.
     *
     * Opening it fetches the stored value, unless something has been typed - then the box
     * already holds what matters and there is nothing to fetch. Shutting it forgets the value
     * again, so a page left open on this tab is not a page holding a token.
     */
    async toggleShow(secret) {
      const key = secret.storeKey;

      if (this.shown[key]) {
        this.hide(secret);

        return;
      }

      this.error = '';

      try {
        if (!(key in this.edits)) {
          this.revealed = { ...this.revealed, [key]: await secretValue(key) };
        }
        this.shown = { ...this.shown, [key]: true };
      } catch (e) {
        this.error = e.message || String(e);
      }
    },

    hide(secret) {
      const revealed = { ...this.revealed };
      const shown = { ...this.shown };

      delete revealed[secret.storeKey];
      delete shown[secret.storeKey];
      this.revealed = revealed;
      this.shown = shown;
    },

    /**
     * Something was typed.
     *
     * An empty field is never a change, whatever it was a moment ago. Typing a character into a
     * field whose key is set and deleting it again used to leave an empty edit behind, and an
     * empty value is a deliberate clear, so one stray keystroke and a Save destroyed a token
     * nobody could see. Clearing has a button of its own; the field only ever sets a value.
     */
    edit(secret, value) {
      const edits = { ...this.edits };

      if (value === '') {
        delete edits[secret.storeKey];
      } else {
        edits[secret.storeKey] = value;
      }

      this.edits = edits;
    },

    /** Whether anything in one card was typed into, which is what its Save asks. */
    changedIn(section) {
      return section.secrets.some((secret) => secret.storeKey in this.edits);
    },

    /**
     * Save one card's keys, and only that card's.
     *
     * Each card has its own button, inside its own accordion, because that is where the fields
     * are: a single Save at the foot of the page is a button a long way from what it acts on, and
     * one that quietly writes the other cards' edits too. The store is still one Secret, so this
     * is a narrower write rather than a different one.
     */
    async save(section, done) {
      this.error = '';
      this.saved = false;

      const keys = section.secrets.map((secret) => secret.storeKey);
      const writes = Object.fromEntries(Object.entries(this.writes).filter(([key]) => keys.includes(key)));

      try {
        await saveSecrets(writes);

        // Only this card's, so an edit sitting in another card is not lost by saving this one.
        this.edits = Object.fromEntries(Object.entries(this.edits).filter(([key]) => !keys.includes(key)));
        this.revealed = {};
        this.shown = {};
        await this.refresh();
        this.saved = true;
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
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
    lede="Integrations, credentials, team members, and workspace defaults."
  >
    <Stack gap="5">
      <!--
        What the install could not create.

        Everything this extension needs is made on every dashboard load, quietly, because it runs
        for every user including ones who may create none of it - so a failure cannot be a toast.
        Quiet is right; invisible is not: a cluster can be missing its API with nothing anywhere
        saying so, and the symptom is a workspace that waits forever on a service that was never
        created. This is where somebody looking for the reason would look.
      -->
      <UiBanner
        v-if="installTrouble.length"
        color="warning"
      >
        <Stack gap="2">
          <UiText as="p">
            Some of what this extension installs could not be created on this cluster. Workspaces
            and the queue need these; the most likely reason is that your account cannot create
            them.
          </UiText>
          <Stack gap="1">
            <Row
              v-for="problem in installTrouble"
              :key="problem.what"
              gap="2"
              align="baseline"
              wrap
            >
              <UiCode>{{ problem.what }}</UiCode>
              <UiText>&mdash; {{ problem.why }}</UiText>
            </Row>
          </Stack>
        </Stack>
      </UiBanner>

      <!--
        The release pin (live dev Phase 5a). While it names another release this tab's installers write nothing, and
        this is where the install step says so, beside what it could not create: a person who pinned a release, or
        who wonders why a release did not take, looks here.
      -->
      <UiBanner
        v-if="pinStops"
        color="warning"
        data-testid="settings-pin-banner"
      >
        <Stack gap="2">
          <UiText as="p">
            {{ pinLine }}
          </UiText>
          <Stack
            v-if="pinSkipped.length"
            gap="1"
          >
            <Row
              v-for="what in pinSkipped"
              :key="what"
              gap="2"
            >
              <UiCode>{{ what }}</UiCode>
            </Row>
          </Stack>
        </Stack>
      </UiBanner>

      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />
      <UiBanner
        v-else-if="saved"
        color="success"
        label="Saved."
      />

      <!--
        A card per section, the shape the harness's own settings page has: a mark, a name, and a
        summary of how many of its keys are set that opens the fields when you press it. A page of
        forty fields is one nobody reads; a card saying "5 of 7 keys configured" answers the usual
        question without being opened at all.
      -->
      <Section
        v-for="section in sections"
        :id="section.id"
        :key="section.id"
        boxed
        collapsible
        :open="section.id === 'tokens' ? showTokens : null"
        :tone="highlighted === section.id ? 'accent' : 'plain'"
        :title="section.title"
        icon="icon-gear"
        :meta="`${ configured(section) } of ${ section.secrets.length } keys configured`"
        @update:open="(v) => { if (section.id === 'tokens') showTokens = v; }"
      >
        <!--
          A heading per group, because these are not all the same kind of thing: the tokens that
          reach a service as you, and the ones that get a share a certificate. One Save writes
          them all, so they are headings in this card rather than cards of their own.
        -->
        <template
          v-for="(group, gIdx) in section.groups"
          :key="group.id"
        >
          <Divider v-if="gIdx > 0" />
          <Section
            variant="label"
            level="4"
            :title="group.title"
            :meta="group.help"
          >
            <Box
              v-for="secret in group.secrets"
              :id="`setting-${ secret.storeKey }`"
              :key="secret.storeKey"
              :pad="highlighted === secret.storeKey ? 3 : 0"
              :tone="highlighted === secret.storeKey ? 'raised' : 'transparent'"
              :bordered="highlighted === secret.storeKey"
              radius="card"
            >
              <Stack gap="2">
                <!--
                  Bound through a handler rather than with v-model, so a key is in `edits` only
                  because something was typed into it. With v-model an input that emitted once on
                  mount would put every key in there as an empty string, and an empty string is a
                  deliberate clear.
                -->
                <LabeledInput
                  :type="secret.multiline ? (shown[secret.storeKey] ? 'multiline' : 'multiline-password') : (shown[secret.storeKey] ? 'text' : 'password')"
                  :value="fieldValue(secret)"
                  :label="secret.label"
                  :placeholder="placeholder(secret)"
                  @update:value="(value) => edit(secret, value)"
                >
                  <!--
                    The eye, where Rancher's own Password component puts it: in the field's suffix,
                    flipping the input between password and text. A button rather than the link that
                    used to be here, so it keeps the suffix's width whatever state it is in and the
                    fields below it do not shift when one is opened.
                  -->
                  <template
                    v-if="canReveal(secret)"
                    #suffix
                  >
                    <UiIconButton
                      :icon="shown[secret.storeKey] ? 'icon-hide' : 'icon-show'"
                      :aria-label="shown[secret.storeKey] ? `Hide ${ secret.label }` : `Show ${ secret.label }`"
                      size="lg"
                      @click.prevent.stop="toggleShow(secret)"
                    />
                  </template>
                </LabeledInput>
                <Row
                  gap="4"
                  align="baseline"
                  wrap
                >
                  <UiText
                    size="sm"
                    tone="muted"
                    mono
                  >
                    {{ secret.storeKey }}
                  </UiText>
                  <UiText
                    size="sm"
                    :tone="secret.set ? 'done' : 'muted'"
                  >
                    {{ secret.set ? 'Set' : 'Not set' }}
                  </UiText>
                  <UiText
                    v-if="secret.required && !secret.set"
                    size="sm"
                    tone="attention"
                  >
                    Required
                  </UiText>
                  <UiText
                    v-if="secret.generated"
                    size="sm"
                    tone="muted"
                  >
                    Generated
                  </UiText>
                </Row>
              </Stack>
            </Box>
          </Section>
        </template>

        <Row>
          <AsyncButton
            mode="apply"
            action-label="Save keys"
            :disabled="!changedIn(section)"
            @click="(done) => save(section, done)"
          />
        </Row>
      </Section>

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
        :meta="`${ credsSaved.filter((c) => c.propagate).length } of ${ credentials.length } cloud credentials copied by default`"
        head-testid="settings-creds-toggle"
      >
        <Section
          id="cloud-credentials"
          variant="label"
          level="4"
          title="Cloud credentials"
          meta="Select cloud credentials to copy into newly provisioned Rancher instances by default, or create a new one."
        >
          <template #actions>
            <UiLink href="/dashboard/c/_/manager/cloudCredential">
              Open in Rancher
            </UiLink>
            <UiButton
              variant="secondary"
              size="small"
              data-testid="settings-add-cred-toggle"
              @click="resetNewCred(); addingCred = true"
            >
              Create cloud credential
            </UiButton>
          </template>

          <UiText
            v-if="!credentials.length"
            as="p"
            size="sm"
            tone="muted"
          >
            No cloud credentials on this Rancher yet. Click <UiText weight="bold">Create cloud credential</UiText> to define one.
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
            <Row>
              <AsyncButton
                mode="apply"
                action-label="Save defaults"
                :disabled="!credsChanged()"
                @click="saveCreds"
              />
            </Row>
          </template>
        </Section>
      </Section>

      <!--
        Which CLI a conversation is held with. A preference rather than a per-conversation choice:
        a pane is its CLI for as long as it lives, so this decides what the next one opens with.
      -->
      <Section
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
        <UiRadioGroup
          :model-value="cli || 'claude'"
          :options="CLI_CHOICES.map((c) => ({ value: c.id, label: c.label }))"
          @update:model-value="setCli"
        />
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
        <Row>
          <AsyncButton
            mode="apply"
            action-label="Save team"
            :disabled="!teamChanged()"
            @click="saveTeam"
          />
        </Row>
      </Section>

      <!-- Skills lives here rather than as a rail shortcut of its own: it is something you set up,
           like the secrets, not somewhere you go often. -->
      <Section
        boxed
        title="Skills"
        icon="icon-file"
        :to="skillsTo"
        id="skills"
        :tone="highlighted === 'skills' ? 'accent' : 'plain'"
        data-testid="settings-skills"
      />

      <!--
        The disk itself.

        Everything else on this page is a setting; this is a window onto what those settings
        produced. It is here because the questions it answers are this page's questions - where
        did the space go, is that tool one install or seven, did the artifacts survive the
        workspace - and because there was nowhere in the product to simply look.

        A dialog, not a card: a directory listing wants the width of the window, and this is
        something you open, read and shut rather than something the page should always be showing.
      -->
      <Section
        boxed
        go
        title="Filesystem"
        icon="icon-folder"
        id="files"
        :tone="highlighted === 'files' ? 'accent' : 'plain'"
        data-testid="settings-files"
        @go="showFiles = true"
      />

      <!--
        This release, its pin, and who the cluster says you are. The last line is ui-aggregator-api's whoami
        (step C1), read through Rancher's proxy and the apiserver's aggregation layer, so it names the
        identity the aggregator will act as when it starts making changes for you. Last, and plain:
        it is something to check, not something to set.
      -->
      <Section
        id="about"
        boxed
        :tone="highlighted === 'about' ? 'accent' : 'plain'"
        title="About"
        icon="icon-info"
        data-testid="settings-about"
      >
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          Dev extension {{ version }}
        </UiText>
        <UiText
          as="p"
          size="sm"
          tone="muted"
          data-testid="settings-pin"
          :data-state="pin ? pin.state : 'loading'"
          :data-pin="pin ? pin.pin : ''"
        >
          {{ pinLine }}
        </UiText>
        <UiText
          as="p"
          size="sm"
          tone="muted"
          data-testid="settings-whoami"
          :data-state="whoamiState"
          :data-username="whoami ? whoami.username : ''"
        >
          {{ whoamiText }}
        </UiText>
      </Section>
    </Stack>

    <UiModal
      v-if="addingCred"
      title="Create cloud credential"
      width="560px"
      @close="addingCred = false; resetNewCred()"
    >
      <Stack
        gap="3"
        data-testid="settings-new-cred-form"
      >
        <UiBanner
          v-if="newCredError"
          color="error"
          :label="newCredError"
        />

        <Grid
          min-col-width="220px"
          gap="3"
          align="start"
        >
          <LabeledSelect
            v-model:value="newCred.provider"
            label="Provider"
            :options="credProviders"
            data-testid="settings-new-cred-provider"
          />
          <LabeledInput
            v-model:value="newCred.name"
            label="Name"
            placeholder="e.g. aws-dev"
            required
            data-testid="settings-new-cred-name"
          />
        </Grid>

        <template v-if="newCred.provider === 'aws'">
          <Grid
            min-col-width="220px"
            gap="3"
            align="start"
          >
            <LabeledInput
              v-model:value="newCred.accessKey"
              label="Access key"
              required
            />
            <LabeledInput
              v-model:value="newCred.secretKey"
              type="password"
              label="Secret key"
              required
            />
          </Grid>
          <LabeledInput
            v-model:value="newCred.defaultRegion"
            label="Default region"
            placeholder="us-west-2"
          />
        </template>

        <template v-else-if="newCred.provider === 'digitalocean' || newCred.provider === 'linode'">
          <LabeledInput
            v-model:value="newCred.token"
            type="password"
            :label="newCred.provider === 'digitalocean' ? 'Access token' : 'Personal access token'"
            required
          />
        </template>

        <template v-else-if="newCred.provider === 'azure'">
          <Grid
            min-col-width="220px"
            gap="3"
            align="start"
          >
            <LabeledInput
              v-model:value="newCred.clientId"
              label="Client ID"
              required
            />
            <LabeledInput
              v-model:value="newCred.clientSecret"
              type="password"
              label="Client secret"
              required
            />
          </Grid>
          <LabeledInput
            v-model:value="newCred.subscriptionId"
            label="Subscription ID"
            required
          />
        </template>

        <template v-else-if="newCred.provider === 'google'">
          <LabeledInput
            v-model:value="newCred.authEncodedJson"
            type="multiline"
            label="Service account JSON"
            required
          />
        </template>

        <template v-else-if="newCred.provider === 'harvester'">
          <LabeledInput
            v-model:value="newCred.kubeconfig"
            type="multiline"
            label="Kubeconfig content"
            required
          />
        </template>

        <UiCheckbox
          v-model="newCred.propagate"
          label="Copy into new Rancher instances by default"
        />
      </Stack>
      <template #footer>
        <UiButton
          variant="primary"
          size="small"
          :disabled="!canCreateCred() || savingNewCred"
          data-testid="settings-new-cred-save"
          @click="createCloudCred"
        >
          {{ savingNewCred ? 'Creating…' : 'Create credential' }}
        </UiButton>
        <UiButton
          variant="secondary"
          size="small"
          :disabled="savingNewCred"
          @click="addingCred = false; resetNewCred()"
        >
          Cancel
        </UiButton>
      </template>
    </UiModal>

    <UiModal
      v-if="showFiles"
      size="large"
      title="Filesystem"
      @close="showFiles = false"
    >
      <FileExplorer @close="showFiles = false" />
    </UiModal>
  </Page>
</template>
