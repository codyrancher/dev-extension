<script>
// The connect sheet: one credential, asked over the page the person is on, at the moment they pressed
// something that needs it (onboarding P3, the design's section 1). What it is, what it will be used for, exactly
// what to create, one masked field, one result line, and one button: Check and save, a split button only where
// there is a second action. The header's × is Not now. Nothing is saved until the provider accepted it; on success the identity line
// shows for a second, the sheet closes by itself, and the action that asked carries on (connect.ts, ask()).
//
// The same sheet, in other shapes: an ask in steps (the VPN, the github.com sign-in, GitHub's token then the
// commit author it gives, AWS's key then its network), the commit author and agent credit from Settings, and
// Remove. The words are connections.mjs's.
import {
  Stack, Row, Grid, Box, UiText, UiLink, UiIcon, UiCode, UiCopyText, UiDisclosure, UiField, UiInput, UiSecretInput, UiResultLine, UiSplitButton,
  UiActionSheet, UiRadioGroup, UiSkeleton, UiModal, UiCombobox, UiDialog,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import ask from '../ask';
import {
  connectionOf, connectionWrongKind, connectionEmptyLine, connectionHint, connectionRemoveText,
  connectionAuthorSentence, connectionAuthorWhy, connectionAuthorErrors, connectionOwnRepo, connectionSuccess, connectionFieldType, connectionDayTime, CONNECTIONS, CONNECTION_SECRET_KINDS,
  CONNECTION_ATTRIBUTION, CONNECTION_AWS_POLICY, CONNECTION_VPN_CODE, connectionAwsChoices,
  CONNECTION_AWS_REGIONS, connectionAwsRegionValid, connectionAwsReuseChoices, connectionRancherOauthOutcome, connectionCertEmailOutcome,
} from '../../connections.mjs';
import { ovpnParse, ovpnSummary, ovpnStoreValues, ovpnFirstHost } from '../../ovpn-profile.mjs';
import {
  askState, closeAsk, connectContext, checkGithub, checkFromCluster, saveConnection, removeConnection,
  authorNeed, confirmAuthor, signOutBrowser, checkAws, forgetAwsCredential, awsAskStart, checkAwsReuse,
} from '../../connect';
import { setSecretKeys, saveSecrets, readSecretStore } from '../../api';
import { githubSigninLogin, githubSigninOtp } from '../../github-signin';
import { startPersonBrowser } from '../../browser-start';
import { vpnLogin } from '../../vpn';
import { homeRepo } from '../../home/home-data';

/** How long the identity line shows before the sheet closes by itself (the design's 1.6). */
const SAVED_HOLD_MS = 1000;

/**
 * What a sheet whose ask is still open carries into the sheet drawn for it on the next page. Every page of Workbench
 * draws the shell again (the shell's blank template keys its router-view by path), so the sheet is drawn again too,
 * in the same render: a page picked under it (☰, then the nav) keeps what was typed. Not taken by then (Workbench
 * left), it is dropped. A check running is not carried; it is pressed again.
 */
const REDRAWN_KEEPS = ['step', 'githubCheck', 'values', 'outcome', 'hint', 'carried', 'profile', 'fileName', 'signin', 'author', 'attribution', 'aws', 'awsNetwork', 'awsReuse'];
let redrawn = null;

export default {
  name: 'ConnectSheet',

  components: {
    Stack, Row, Grid, Box, UiText, UiLink, UiIcon, UiCode, UiCopyText, UiDisclosure, UiField, UiInput, UiSecretInput, UiResultLine, UiSplitButton, UiActionSheet, UiRadioGroup, UiSkeleton, UiModal, UiCombobox, UiDialog,
  },

  mixins: [NarrowMixin, ask],

  props: {
    /** The connection (connections.mjs's id). */
    connection: { type: String, required: true },
    /** connect.ts's AskOptions. */
    options: { type: Object, default: () => ({}) },
  },

  data() {
    const ctx = connectContext();

    return {
      ctx,
      step:      0,
      /** GitHub: the token's passing check, which the author step saves with (its author, scopes, identity). */
      githubCheck: null,
      values:    {},
      outcome:   null,
      checking:  false,
      saved:     false,
      hint:      '',
      /** A step's own first line carried into the next: "Found Jira 9.12 at jira.example.com." */
      carried:   '',
      /** What the store held when the sheet opened: key names only. */
      keys:      null,
      /** The VPN profile chosen, parsed (never drawn), and its file's name. */
      profile:   null,
      fileName:  '',
      /** The github.com sign-in in progress (dev-api's id), and whether it waits for GitHub Mobile rather than a code. */
      signin:    { id: '', mobile: false },
      /** The browser that sign-in is typed into is still on its way up. */
      browserStarting: false,
      /** The first-fix confirmation. */
      author:    null,
      authorErr: { name: '', email: '' },
      attribution: '',
      /** The AWS key checked on step 1: its Rancher credential, region, account and networks (`checkAws`'s carry). */
      aws:        null,
      awsNetwork: 'default',
      /** Step 1's other choice: a credential Rancher already holds, by id ('' is a new key), and those it holds. */
      awsReuse:   '',
      awsHeld:    [],
      moreSheet: false,
      closed:    false,
      timer:     null,
      ids:       { result: `connect-result-${ askState.seq }`, why: `connect-why-${ askState.seq }` },
    };
  },

  computed: {
    mode() {
      return this.options?.mode || 'connect';
    },

    def() {
      return connectionOf(this.connection, this.ctx) || connectionOf('github', this.ctx);
    },


    removing() {
      return this.mode === 'remove';
    },

    authoring() {
      return this.connection === 'author';
    },

    /** A VPN whose profile and login are saved asks for the code alone ("Enter your VPN code"). */
    vpnCodeOnly() {
      return this.connection === 'vpn' && !!this.keys && ['VPN_REMOTE', 'VPN_USERNAME', 'VPN_PASSWORD'].every((k) => this.keys.includes(k)) && this.mode !== 'replace';
    },

    steps() {
      if (this.vpnCodeOnly) {
        return this.def.steps.filter((s) => s.id === 'code');
      }
      // GitHub's author step only the first time: a replaced token, or a person with an author saved, gives the token alone.
      if (this.connection === 'github' && (this.mode === 'replace' || (this.keys && ['GIT_NAME', 'GIT_EMAIL'].every((k) => this.keys.includes(k))))) {
        return this.def.steps.filter((s) => s.id !== 'author');
      }

      return this.def.steps || [];
    },

    /** GitHub's author step: where pull requests come from, for the login the token is for. */
    githubFork() {
      const login = String(this.githubCheck?.identity || '').replace(/^@/, '');
      const repo = String(this.options?.repo || homeRepo() || '');
      const repoName = repo.split('/')[1] || '';

      if (!login || !repoName) {
        return '';
      }

      return connectionOwnRepo(login, repo) ? `Your fixes are pushed to a branch of ${ repo }.` : `Pull requests come from your fork, ${ login }/${ repoName }.`;
    },

    current() {
      return this.steps[this.step] || { id: '', fields: [] };
    },

    /** The step's fields as drawn: AWS's key fields go while a credential Rancher already holds is chosen, and GitHub Mobile takes no code. */
    shownFields() {
      if (this.current.id === 'otp' && this.signin.mobile) {
        return [];
      }
      if (this.connection === 'aws' && this.current.id === 'key' && this.awsReuse) {
        return this.current.fields.filter((f) => f.kind === 'region');
      }

      return this.current.fields;
    },

    awsRegions: () => CONNECTION_AWS_REGIONS,

    awsReuseChoices() {
      return connectionAwsReuseChoices(this.awsHeld);
    },

    last() {
      return this.step >= this.steps.length - 1;
    },

    title() {
      if (this.removing) {
        return this.removeText?.title || '';
      }
      if (this.vpnCodeOnly) {
        return CONNECTION_VPN_CODE.title;
      }
      if (this.mode === 'replace' && this.def.noun === 'token') {
        return `Replace your ${ this.def.credential }`;
      }
      if (this.current.title) {
        return this.current.title;
      }

      return this.def.title;
    },

    subtitle() {
      return this.steps.length > 1 && !this.removing ? `Step ${ this.step + 1 } of ${ this.steps.length }` : '';
    },

    /** What is asked for, in one plain line. */
    what() {
      if (this.vpnCodeOnly) {
        return CONNECTION_VPN_CODE.what;
      }

      return this.current.what || this.def.what;
    },

    /** What it will be used for from now on. */
    why() {
      if (this.vpnCodeOnly) {
        return CONNECTION_VPN_CODE.why;
      }

      return this.current.why || this.def.why;
    },

    /** The create link and the scopes belong to the step that takes the token, never to a login step. */
    showCreate() {
      return !!this.def.create && ['token', 'code', 'profile', 'key'].includes(this.current.id) && !this.vpnCodeOnly;
    },

    createUrl() {
      if (this.connection === 'agent') {
        return this.options?.url || '';
      }

      return this.def.createUrl || '';
    },

    createLabel() {
      return this.connection === 'agent' ? 'Open the sign-in page' : this.def.create;
    },

    createName() {
      const host = (() => {
        try {
          return new URL(this.createUrl).host;
        } catch {
          return '';
        }
      })();

      return host ? `${ this.createLabel } (opens ${ host } in a new tab)` : this.createLabel;
    },

    /** Something was typed: a stray tap on the veil must not lose a paste. */
    typed() {
      return Object.values(this.values).some((v) => !!String(v || '').trim()) || !!this.profile;
    },

    removeText() {
      return this.removing ? connectionRemoveText(this.connection, this.ctx) : null;
    },

    resultTone() {
      if (this.checking) {
        return 'secondary';
      }

      return this.outcome?.tone || 'secondary';
    },

    resultText() {
      if (this.checking) {
        return this.checkingText;
      }

      return this.outcome?.sentence || '';
    },

    checkingText() {
      if (this.authoring) {
        return this.author && this.author.fork === false ? `Creating ${ this.author.login }/${ this.repoName } on GitHub…` : 'Saving…';
      }
      if (this.browserStarting) {
        return 'Starting your agents\' browser… This takes about a minute.';
      }

      return `Checking with ${ this.def.provider }…`;
    },

    repoName() {
      return String(this.options?.repo || '').split('/')[1] || this.options?.repo || '';
    },

    /** The face, for the state the sheet is in (the design's 1.3). */
    face() {
      if (this.removing) {
        return { id: 'remove', label: this.removeText?.face || 'Remove' };
      }
      if (this.authoring) {
        if (this.options?.mode === 'replace') {
          return { id: 'author', label: 'Save' };
        }
        if (this.author?.authorSaved && this.author?.attribution && this.author?.fork === false) {
          return { id: 'author', label: 'Create fork and start' };
        }

        return { id: 'author', label: 'Looks right, start' };
      }
      // A GitHub token missing only optional scopes: going on is the press, and the line says what will not work.
      // "Next" only checked it again, with "Continue anyway" hidden in its menu (the fresh-install test, C2).
      if (this.connection === 'github' && this.current.id === 'token' && this.outcome?.state === 'missing-wanted') {
        return { id: 'save-anyway', label: 'Continue without them' };
      }
      if (!this.last) {
        return { id: 'next', label: 'Next' };
      }
      if (this.outcome?.state === 'different-login') {
        return { id: 'save-as', label: `Save as @${ this.outcome.differentLogin }` };
      }
      // AWS's key was checked on step 1; its network step only saves the choice.
      if ((this.connection === 'aws' && this.current.id === 'network') || (this.connection === 'github' && this.current.id === 'author') || this.connection === 'rancher-oauth' || this.connection === 'cert-email') {
        return { id: 'save', label: 'Save' };
      }
      // A sign-in says Sign in, wherever it is asked (the VPN's code, the shared browser's GitHub session).
      if (this.vpnCodeOnly || this.connection === 'browser' || this.connection === 'vpn') {
        return { id: 'save', label: 'Sign in' };
      }

      return { id: 'save', label: 'Check and save' };
    },

    caret() {
      if (this.saved) {
        return [];
      }
      if (this.removing) {
        return [{ id: 'keep', label: 'Keep it' }];
      }
      const rows = [];

      if (this.outcome?.saveAnyway && this.last && this.face.id !== 'save-anyway') {
        rows.push({ id: 'save-anyway', label: 'Save anyway' });
      }
      if (this.connection === 'browser' && this.step === 0) {
        rows.push({ id: 'without', label: 'Post without recordings' });
      }
      if (this.current.optional) {
        rows.push({ id: 'skip', label: 'Skip' });
      }
      if (this.step > 0) {
        rows.push({ id: 'back', label: 'Back' });
      }

      return rows;
    },

    authorText() {
      if (!this.author) {
        return null;
      }

      return connectionAuthorSentence({
        name: this.values.GIT_NAME, email: this.values.GIT_EMAIL, login: this.author.login, repo: this.options?.repo || '',
      });
    },

    /** Why the sheet asks: a branch of the repository itself when it is the person's own, else their fork (P4, R19). */
    authorWhy() {
      return connectionAuthorWhy(!!this.authorText?.own);
    },

    /** The attribution choice: shown to a person with nothing saved, and always when opened from Connections (sign-off A). */
    showAttribution() {
      return !!this.author && (!this.author.attribution || this.options?.mode === 'replace');
    },

    attributionOptions: () => CONNECTION_ATTRIBUTION.options,
    awsChoices() {
      return connectionAwsChoices(this.aws?.vpcs || []);
    },
    attributionQuestion: () => CONNECTION_ATTRIBUTION.question,
    awsPolicy: () => CONNECTION_AWS_POLICY,
  },

  watch: {
    // Another credential, or a new key, is another question: the last one's answer goes.
    awsReuse() {
      if (!this.checking) {
        this.outcome = null;
      }
    },
  },

  created() {
    // The fields' elements, by key: not reactive, and this instance's own.
    this.fieldRefs = {};
    this.seq = askState.seq;
    // Only the sheet drawn for the same ask takes it, and only in memory; it is let go either way.
    const kept = redrawn?.seq === this.seq ? redrawn.data : null;

    redrawn = null;
    if (kept) {
      Object.assign(this, kept);
    }
  },

  async mounted() {
    // A capture's preview of a check's outcome (AskOptions.previewOutcome): only in a tab marked as automation.
    if (this.options?.previewOutcome && typeof window !== 'undefined' && window.__devAutomation) {
      this.outcome = this.options.previewOutcome;
    }
    this.keys = await setSecretKeys().catch(() => []);
    if (this.authoring) {
      await this.loadAuthor();
    }
    if (this.connection === 'rancher-oauth' && this.options?.current) {
      const cleanId = String(this.options.current).replace(/^Client ID\s+/i, '').trim();

      if (cleanId && !this.values.GITHUB_OAUTH_CLIENT_ID) {
        this.values = { ...this.values, GITHUB_OAUTH_CLIENT_ID: cleanId };
      }
    }
    if (this.connection === 'cert-email' && this.options?.current && !this.values.LETSENCRYPT_EMAIL) {
      this.values = { ...this.values, LETSENCRYPT_EMAIL: String(this.options.current).trim() };
    }
    if (this.connection === 'aws') {
      const start = await awsAskStart().catch(() => null);

      if (start && !this.closed) {
        this.awsHeld = start.credentials;
        if (!String(this.values.AWS_REGION || '').trim()) {
          this.values = { ...this.values, AWS_REGION: start.region };
        }
      }
    }
    if (this.options?.reason) {
      this.outcome = {
        tone: 'error', sentence: this.options.reason, link: { label: 'Create a new one.', href: 'create' },
      };
    }
    this.$nextTick(() => this.focusFirst());
  },

  beforeUnmount() {
    // Its ask still open: the page changed under it, and the next page's sheet takes this one's place.
    if (!this.closed && askState.open && askState.seq === this.seq) {
      const held = { seq: this.seq, data: Object.fromEntries(REDRAWN_KEEPS.map((key) => [key, this[key]])) };

      redrawn = held;
      setTimeout(() => {
        if (redrawn === held) {
          redrawn = null;
        }
      }, 0);
    }
    this.closed = true;
    clearTimeout(this.timer);
    // Nothing typed outlives the sheet's ask.
    this.values = {};
  },

  methods: {
    fieldType: connectionFieldType,

    secret(field) {
      return CONNECTION_SECRET_KINDS.includes(field.kind);
    },

    fieldId(field) {
      return `connect-field-${ field.key }-${ askState.seq }`;
    },

    setRef(field, el) {
      this.fieldRefs[field.key] = el;
    },

    focusFirst() {
      if (this.authoring || this.removing) {
        this.$refs.face?.$el?.querySelector?.('button')?.focus?.();

        return;
      }
      if (this.current.fields[0]?.kind === 'file') {
        const choose = Array.isArray(this.$refs.choose) ? this.$refs.choose[0] : this.$refs.choose;

        choose?.$el?.querySelector?.('button')?.focus?.();

        return;
      }
      // AWS starts on its key: the region is already chosen for the person.
      const first = this.current.fields.find((f) => f.kind !== 'region') || this.current.fields[0];

      this.fieldRefs[first?.key]?.focus?.();
    },

    focusField(key) {
      const el = this.fieldRefs[key || this.current.fields[0]?.key];

      el?.focus?.();

      return el;
    },

    onInput(field, value) {
      this.values = { ...this.values, [field.key]: value };
      // Editing after a failure clears the line, and Save anyway with it.
      if (this.outcome && !this.checking) {
        this.outcome = null;
      }
    },

    async loadAuthor() {
      const need = await authorNeed(this.options?.repo || '').catch(() => null);

      this.author = need || {
        ask: true, name: '', email: '', login: '', fork: null, attribution: '', authorSaved: false,
      };
      this.values = { GIT_NAME: this.author.name, GIT_EMAIL: this.author.email };
      this.attribution = this.author.attribution || CONNECTION_ATTRIBUTION.default;
    },

    /** The face and the caret's rows, one handler. */
    pick(id) {
      if (this.checking && id !== 'not-now') {
        return;
      }
      ({
        save:          () => this.check(),
        next:          () => this.next(),
        'save-anyway': () => (this.connection === 'github' && this.current.id === 'token' && !this.last ? this.toAuthor(this.outcome) : this.save(this.outcome)),
        'save-as':     () => this.save(this.outcome),
        back:          () => this.back(),
        skip:          () => this.skip(),
        'not-now':     () => this.notNow(),
        without:       () => this.notNow(),
        keep:          () => this.notNow(),
        remove:        () => this.remove(),
        author:        () => this.confirm(),
      }[id] || (() => {}))();
    },

    notNow() {
      this.closed = true;
      // A key AWS accepted but that was never saved does not stay behind as a credential; one Rancher already held does.
      if (this.aws?.credential && this.aws.made && !this.saved) {
        forgetAwsCredential(this.aws.credential);
      }
      closeAsk(this.saved);
    },

    /**
     * Step 1 with a credential Rancher already holds: EC2 is asked with it, in the region chosen, before anything
     * is kept (read only; nothing is made or deleted). A pass goes on to the network step as a new key's does.
     */
    async reuseAws(region) {
      this.checking = true;
      this.outcome = null;
      let outcome;

      try {
        outcome = await checkAwsReuse(this.awsReuse, region);
      } finally {
        this.checking = false;
      }
      if (this.closed) {
        return;
      }
      if (outcome.state === 'ok') {
        this.aws = { ...outcome.carry, identity: outcome.identity };
        this.awsNetwork = 'default';
        this.carried = outcome.sentence;
        this.advance();

        return;
      }
      this.outcome = outcome;
    },

    /** The AWS ask's last step: the network chosen by name, kept with the account's metadata; the key is Rancher's. */
    async saveAws() {
      const vpc = this.awsNetwork === 'default' ? null : (this.aws?.vpcs || []).find((v) => v.id === this.awsNetwork);

      this.checking = true;
      try {
        await saveConnection('aws', {
          AWS_NETWORK: JSON.stringify({
            credential: this.aws?.credential || '', region: this.aws?.region || '', vpc: vpc ? vpc.id : '', name: vpc ? vpc.name : '',
          }),
        }, { identity: this.aws?.identity || '', scopes: [] }, '');
      } catch {
        this.checking = false;
        this.fail('Workbench could not save it. Nothing was saved. Try again.', 'error');

        return;
      }
      this.checking = false;
      this.saved = true;
      this.timer = setTimeout(() => closeAsk(true), SAVED_HOLD_MS);
    },

    back() {
      if (this.step > 0) {
        // Nothing typed into a later secret field is kept.
        for (const field of this.current.fields) {
          if (this.secret(field)) {
            this.values = { ...this.values, [field.key]: '' };
          }
        }
        this.step--;
        this.outcome = null;
        this.$nextTick(() => this.focusFirst());
      }
    },

    skip() {
      for (const field of this.current.fields) {
        this.values = { ...this.values, [field.key]: '' };
      }
      this.advance();
    },

    /** GitHub's token passed (or Continue anyway): the author step, filled with what its account gives, still editable. */
    toAuthor(outcome, go = true) {
      this.githubCheck = outcome;
      this.values = { ...this.values, GIT_NAME: this.values.GIT_NAME || outcome?.author?.name || '', GIT_EMAIL: this.values.GIT_EMAIL || outcome?.author?.email || '' };
      if (go) {
        this.carried = '';
        this.advance();
      }
    },

    advance() {
      this.step++;
      this.outcome = null;
      this.$nextTick(() => this.focusFirst());
    },

    /** A step's fields are filled: the first empty one is named, and focus goes to it. */
    missing() {
      for (const field of this.shownFields) {
        if (!field.optional && (field.kind === 'file' ? !this.profile : !String(this.values[field.key] || '').trim())) {
          return field;
        }
      }

      return null;
    },

    fail(sentence, tone = 'attention') {
      this.outcome = {
        tone, sentence, link: null, canSave: false, saveAnyway: false,
      };
    },

    async next() {
      const empty = this.missing();

      if (empty && !this.current.optional) {
        this.fail(connectionEmptyLine(empty));
        this.focusField(empty.key);

        return;
      }
      if ((this.connection === 'browser' && this.current.id === 'login') || (this.connection === 'aws' && this.current.id === 'key') || (this.connection === 'github' && this.current.id === 'token')) {
        await this.check();

        return;
      }
      if (this.connection === 'vpn' && this.current.id === 'profile' && !ovpnSummary(this.profile).ok) {
        this.fail(ovpnSummary(this.profile).sentence, 'error');

        return;
      }
      this.advance();
    },

    /** Read the chosen profile in the browser: what it holds is named by count, never drawn. */
    async onFile(event) {
      const file = event?.target?.files?.[0];

      if (!file) {
        return;
      }
      const text = await file.text().catch(() => '');

      this.profile = ovpnParse(text);
      this.fileName = file.name;
      const summary = ovpnSummary(this.profile);

      this.outcome = {
        tone: summary.ok ? 'done' : 'error', sentence: summary.sentence, link: null, canSave: false, saveAnyway: false,
      };
      if (event?.target) {
        event.target.value = '';
      }
    },

    chooseFile() {
      // The input is drawn inside the step's field loop, so Vue keeps its ref as a list (as focusFirst reads choose).
      const input = Array.isArray(this.$refs.file) ? this.$refs.file[0] : this.$refs.file;

      input?.click?.();
    },

    /** Check what was typed with its provider; save when it passes. The value is never part of what is shown. */
    async check() {
      if (this.checking || this.saved) {
        return;
      }
      if (this.connection === 'aws' && this.current.id === 'network') {
        await this.saveAws();

        return;
      }
      if (this.connection === 'github' && this.current.id === 'author') {
        const errors = connectionAuthorErrors({ name: this.values.GIT_NAME, email: this.values.GIT_EMAIL });

        if (errors.name || errors.email) {
          this.fail(errors.name || errors.email);
          this.focusField(errors.name ? 'GIT_NAME' : 'GIT_EMAIL');

          return;
        }
        await this.save(this.githubCheck);

        return;
      }
      if (this.connection === 'aws' && this.current.id === 'key') {
        const region = String(this.values.AWS_REGION || '').trim();

        if (!connectionAwsRegionValid(region)) {
          this.fail('Choose a region, such as us-east-1.');

          return;
        }
        if (this.awsReuse) {
          await this.reuseAws(region);

          return;
        }
      }
      const empty = this.missing();

      if (empty) {
        this.fail(connectionEmptyLine(empty));
        this.focusField(empty.key);

        return;
      }
      const field = this.current.fields.find((f) => this.secret(f)) || this.current.fields[0];
      const value = String(this.values[field.key] || '').trim();
      const wrong = connectionWrongKind(this.connection, value);

      if (wrong) {
        this.fail(wrong);
        this.focusField(field.key);

        return;
      }
      this.checking = true;
      this.outcome = null;
      let outcome;

      try {
        outcome = await this.ask(field, value);
      } finally {
        this.checking = false;
      }
      // Not now during a check abandons it for good: an answer after the sheet closed saves nothing (sign-off 1).
      if (this.closed) {
        return;
      }
      if (!outcome) {
        this.fail('Workbench could not check it. Nothing was saved. Try again.', 'error');

        return;
      }
      this.outcome = outcome;
      if (outcome.state === 'ok' && outcome.advance) {
        // The step's own success stays in view as the next step's first line, once.
        this.carried = outcome.sentence;
        this.advance();

        return;
      }
      if (outcome.state === 'ok' && (outcome.canSave || outcome.signedIn)) {
        await this.save(outcome);

        return;
      }
      if (outcome.clearField) {
        this.values = { ...this.values, [field.key]: '' };
      }
      this.$nextTick(() => {
        const el = this.focusField(field.key);

        el?.select?.();
      });
    },

    /** The one call a step makes, by connection. Never throws: null when it could not be made. */
    async ask(field, value) {
      const id = this.connection;

      try {
        if (id === 'github') {
          const result = await checkGithub(value, this.mode === 'replace' ? this.currentLogin() : '');

          // The token passed and the author step follows: it opens with what the token's account gives.
          if (!this.last && result.state === 'ok' && result.canSave) {
            this.toAuthor(result, false);

            return { ...result, advance: true };
          }

          return result;
        }
        if (id === 'jira' || id === 'confluence' || id === 'figma') {
          return await checkFromCluster(id, { value, base: this.ctx.settings?.[this.def.setting] || '' });
        }
        if (id === 'registry') {
          return await checkFromCluster(id, { value, username: String(this.values.PRIME_REGISTRY_USER || '').trim() });
        }
        if (id === 'aws') {
          const result = await checkAws(String(this.values.AWS_ACCESS_KEY_ID || '').trim(), value, String(this.values.AWS_REGION || '').trim());

          if (result.state === 'ok') {
            this.aws = { ...result.carry, identity: result.identity };
            this.awsNetwork = 'default';

            return { ...result, advance: true };
          }

          return result;
        }
        if (id === 'agent') {
          if (!this.options?.submit) {
            return connectionCheckRefused('agent');
          }
          const answer = await this.options.submit(value);

          return answer?.state === 'ok' ? {
            state: 'ok', tone: 'done', canSave: false, signedIn: true, identity: answer.identity || '', sentence: answer.identity ? connectionSuccess('agent', { identity: answer.identity }) : 'Signed in to Claude Code.',
          } : connectionCheckRefused('agent');
        }
        if (id === 'browser') {
          return await this.signInStep(value);
        }
        if (id === 'vpn') {
          return await this.vpnStep(value);
        }
        if (id === 'rancher-oauth') {
          return connectionRancherOauthOutcome(String(this.values.GITHUB_OAUTH_CLIENT_ID || '').trim(), value);
        }
        if (id === 'cert-email') {
          return connectionCertEmailOutcome(value);
        }
      } catch {
        return null;
      }

      return null;
    },

    /** The login a replaced GitHub token was for, so a token for somebody else is said before it is saved. */
    currentLogin() {
      return String(this.options?.current || '');
    },

    /**
     * The github.com sign-in, through dev-api's form filler: the password and code are typed there and not kept. The
     * browser they are typed into is started first. What went wrong is said in the words it was answered with, since
     * only github.com can say a password is wrong.
     */
    async signInStep(value) {
      const username = String(this.values.GITHUB_USERNAME || '').trim();
      const second = this.current.id === 'otp';
      let step;

      try {
        if (!second) {
          const { why } = await startPersonBrowser({
            onWait: () => {
              this.browserStarting = true;
            },
            gone: () => this.closed,
          });

          if (why || this.closed) {
            return connectionNotSignedIn(why, 'attention');
          }
          this.browserStarting = false;
        }
        step = second ? await githubSigninOtp(this.signin.id, value) : await githubSigninLogin(username, value);
      } catch {
        return connectionNotSignedIn('Your agents\' browser did not answer, so you are not signed in yet. Try again.', 'attention');
      } finally {
        this.browserStarting = false;
      }
      if (step?.state === 'done') {
        this.values = {};

        return {
          state: 'ok', tone: 'done', canSave: false, signedIn: true, sentence: connectionSuccess('browser', { identity: step.user || username }),
        };
      }
      if (step?.state === 'otp' || step?.state === 'mobile') {
        const mobile = step.state === 'mobile';
        const approve = `Approve the sign-in in GitHub Mobile${ step.number ? `: ${ step.number }` : '' }, then press Sign in.`;

        this.signin = { id: step.id || '', mobile };
        // Asked on the second step already: that code was not taken, or the approval has not come.
        if (second) {
          return connectionNotSignedIn(mobile ? `Not approved yet. ${ approve }` : step.error || 'GitHub did not take that code.', mobile ? 'attention' : 'error');
        }
        this.values = { ...this.values, GITHUB_PASSWORD: '' };

        return { state: 'ok', advance: true, sentence: mobile ? approve : '' };
      }

      return connectionNotSignedIn(step?.error || 'The sign-in did not finish, and GitHub gave no reason.', 'error');
    },

    /** The VPN: the profile and login saved, then the code tried; a refusal puts back what was there. */
    async vpnStep(code) {
      // Unread, nothing could be put back after a refusal, so nothing is written.
      const before = await readSecretStore();
      const fresh = {
        ...(this.profile ? ovpnStoreValues(this.profile) : {}),
        ...(this.values.VPN_USERNAME ? { VPN_USERNAME: String(this.values.VPN_USERNAME).trim() } : {}),
        ...(this.values.VPN_PASSWORD ? { VPN_PASSWORD: this.values.VPN_PASSWORD } : {}),
        ...(this.values.VPN_PROBE ? { VPN_PROBE: String(this.values.VPN_PROBE).trim() } : {}),
      };

      if (Object.keys(fresh).length) {
        await saveSecrets(fresh);
      }
      const status = await vpnLogin(code).catch(() => null);
      const username = fresh.VPN_USERNAME || before.VPN_USERNAME || '';
      const server = this.profile ? ovpnFirstHost(this.profile) : String(before.VPN_REMOTE || '').split(':')[0];

      if (status?.phase === 'connected' || status?.phase === 'connecting' || status?.phase === 'challenge') {
        return {
          state: 'ok', tone: 'done', canSave: true, identity: username, keepStored: true, sentence: connectionSuccess('vpn', { identity: username, server }),
        };
      }
      // Refused: what this sheet wrote is taken back, so a profile and password that failed are not stored.
      if (Object.keys(fresh).length) {
        await saveSecrets(Object.fromEntries(Object.keys(fresh).map((k) => [k, before[k] || '']))).catch(() => {});
      }

      return connectionCheckRefused('vpn');
    },

    /** Save after an accepted check (or Save anyway), then show the hint for a second and close. */
    async save(outcome) {
      if (this.saved || this.closed) {
        return;
      }
      const id = this.connection;
      const secretField = this.steps.flatMap((s) => s.fields).find((f) => this.secret(f) && (CONNECTIONS[id].keys || []).includes(f.key));
      const values = {};

      for (const key of [...(CONNECTIONS[id].keys || []), ...(id === 'github' ? ['GIT_NAME', 'GIT_EMAIL'] : [])]) {
        if (this.values[key] !== undefined && String(this.values[key]).trim()) {
          values[key] = String(this.values[key]).trim();
        }
      }
      this.checking = true;
      try {
        if (!outcome.signedIn) {
          outcome.expiresAt ||= id === 'figma' ? connectionDayTime(this.values.FIGMA_EXPIRES) : '';
          await saveConnection(id, outcome.keepStored ? {} : values, outcome, secretField ? values[secretField.key] : 'x');
        }
      } catch {
        this.checking = false;
        this.fail('Workbench could not save it. Nothing was saved. Try again.', 'error');

        return;
      }
      this.checking = false;
      this.hint = connectionHint(CONNECTIONS[id].hint, secretField ? values[secretField.key] : '') || 'Saved';
      // The field goes, and with it every value: what remains is the hint (S-4).
      this.values = {};
      this.saved = true;
      this.outcome = { ...outcome, tone: outcome.copiesLeft ? 'attention' : 'done' };
      if (!outcome.copiesLeft) {
        this.timer = setTimeout(() => closeAsk(true), SAVED_HOLD_MS);
      }
    },

    async remove() {
      this.checking = true;
      try {
        await (this.connection === 'browser' ? signOutBrowser() : removeConnection(this.connection));
        this.saved = true;
        this.timer = setTimeout(() => closeAsk(true), 400);
      } catch {
        this.fail('Workbench could not remove it. Try again.', 'error');
      } finally {
        this.checking = false;
      }
    },


    /** The first fix's confirmation: author and choice saved, the fork made when there is none, then the fix starts. */
    async confirm() {
      if (!this.author || this.checking) {
        return;
      }
      this.authorErr = connectionAuthorErrors({ name: this.values.GIT_NAME, email: this.values.GIT_EMAIL });
      if (this.authorErr.name || this.authorErr.email) {
        this.$nextTick(() => this.$refs[this.authorErr.name ? 'authorName' : 'authorEmail']?.focus?.());

        return;
      }
      this.checking = true;
      const result = await confirmAuthor(this.options?.repo || '', {
        name: this.values.GIT_NAME, email: this.values.GIT_EMAIL, attribution: this.showAttribution ? this.attribution : '', createFork: this.author.fork === false,
      }).catch(() => ({ ok: false, reason: 'Workbench could not save it' }));

      this.checking = false;
      if (this.closed) {
        return;
      }
      if (!result.ok) {
        this.outcome = { tone: 'error', sentence: `GitHub did not create the fork: ${ result.reason }.` };

        return;
      }
      this.saved = true;
      this.timer = setTimeout(() => closeAsk(true), 300);
    },

    /**
     * The header's ×, Escape, the veil, and on a phone the back gesture and ☰ (why 'menu'). Back and Escape can come by
     * accident (a swipe while scrolling, a gesture while typing; in a workspace over the page, Back reaches the sheet as
     * Escape), and nothing typed is kept once the sheet closes, so while something is typed or being checked they ask
     * first. ☰ never asks: the sheet stays up under the nav, typing and all. × is a press meant to close, and closes, as
     * Not now does (the design review, 2026-12-17).
     */
    async onClose(why) {
      if (this.typed || this.checking) {
        if (why === 'menu') {
          return;
        }
        if ((why === 'back' || why === 'escape') && (this.asking || !await this.askQuestion({
          title: 'Discard what you typed?', message: 'It is not saved yet.', confirmLabel: 'Discard', danger: true, closeLabel: 'Keep editing',
        }))) {
          return;
        }
      }
      this.notNow();
    },

    onMore() {
      this.moreSheet = true;
    },
  },
};

/** A github.com sign-in that did not sign in, and why. What was typed stays, to try again with. */
function connectionNotSignedIn(sentence, tone) {
  return {
    state: tone === 'error' ? 'refused' : 'unreachable', tone, sentence, canSave: false, saveAnyway: false, link: null,
  };
}

/** The refusal of a step whose provider said no, in its fixed words (connections.mjs). */
function connectionCheckRefused(id) {
  const sentences = {
    agent: 'That code was not accepted. Codes are single use; open the sign-in page again.',
    vpn:   'The VPN rejected the username, password or code.',
  };

  return {
    state: 'refused', tone: 'error', sentence: sentences[id] || 'That was not accepted.', canSave: false, saveAnyway: false, link: null,
  };
}
</script>

<template>
  <UiModal
    :title="title"
    :subtitle="subtitle"
    width="sm"
    :dismissible="!typed && !checking"
    :testid="`connect-sheet-${ connection }`"
    @close="onClose"
  >
    <!-- Remove: what stops, the provider's revoke page, and that Dev cannot revoke it. -->
    <Stack
      v-if="removing && removeText"
      gap="3"
      data-testid="connect-remove"
    >
      <UiText as="p">
        {{ removeText.stops }}
      </UiText>
      <UiText
        v-if="removeText.revoke"
        as="p"
      >
        Workbench cannot revoke it for you: delete it at <UiLink
          :href="removeText.revoke.url"
          external
        >
          {{ removeText.revoke.label }}
        </UiLink> too.
      </UiText>
      <UiResultLine
        :id="ids.result"
        :tone="resultTone"
        :busy="checking"
      >
        <template v-if="resultText">
          {{ resultText }}
        </template>
      </UiResultLine>
    </Stack>

    <!-- Before your first fix: author, fork and agent credit, one screen, no secret. -->
    <Stack
      v-else-if="authoring"
      gap="5"
      data-testid="connect-author"
    >
      <UiText
        :id="ids.why"
        as="p"
      >
        {{ authorWhy }}
      </UiText>
      <Stack
        v-if="!author"
        gap="3"
      >
        <UiSkeleton size="control" />
        <UiSkeleton
          size="meta"
          width="70%"
        />
      </Stack>
      <template v-else>
        <Stack gap="3">
          <!-- What it confirms is always in view, as inputs: a sheet that asks "looks right" shows what it means. -->
          <Grid
            cols="2"
            gap="3"
          >
            <UiField
              label="Name"
              :error="authorErr.name"
            >
              <UiInput
                ref="authorName"
                :model-value="values.GIT_NAME || ''"
                aria-label="Name"
                autocomplete="off"
                @update:model-value="(v) => { values = { ...values, GIT_NAME: v }; authorErr = { ...authorErr, name: '' }; }"
              />
            </UiField>
            <UiField
              label="Email"
              :error="authorErr.email"
            >
              <UiInput
                ref="authorEmail"
                type="email"
                :model-value="values.GIT_EMAIL || ''"
                aria-label="Email"
                autocomplete="off"
                @update:model-value="(v) => { values = { ...values, GIT_EMAIL: v }; authorErr = { ...authorErr, email: '' }; }"
              />
            </UiField>
          </Grid>
          <UiText
            v-if="authorText && repoName"
            as="p"
            data-testid="connect-author-sentence"
          >
            {{ authorText.lead }}<UiText weight="semibold">{{ authorText.who }}</UiText>{{ authorText.mid }}<UiText weight="semibold">{{ authorText.fork }}</UiText>{{ authorText.tail }}
          </UiText>
          <UiText
            v-if="author.fork === false && authorText && !authorText.own"
            as="p"
            size="md"
            tone="secondary"
            data-testid="connect-author-fork"
          >
            {{ authorText.noFork }}
          </UiText>
          <UiResultLine
            :id="ids.result"
            :tone="resultTone"
            :busy="checking"
          >
            <template v-if="resultText">
              {{ resultText }}
            </template>
          </UiResultLine>
        </Stack>
        <Stack
          v-if="showAttribution"
          gap="2"
        >
          <UiText weight="semibold">
            {{ attributionQuestion }}
          </UiText>
          <UiRadioGroup
            v-model="attribution"
            :options="attributionOptions"
          />
        </Stack>
      </template>
    </Stack>

    <!-- A credential: what it is, what it will be used for, what to create, one field, its result. -->
    <Stack
      v-else
      gap="5"
      :data-testid="`connect-ask-${ connection }`"
    >
      <Stack gap="3">
        <UiText
          :id="ids.why"
          as="p"
        >
          {{ what }}
        </UiText>
        <UiText
          as="p"
          size="md"
          tone="secondary"
        >
          {{ why }}
        </UiText>
      </Stack>

      <Stack
        v-if="showCreate"
        gap="3"
      >
        <UiLink
          v-if="createUrl"
          :href="createUrl"
          external
          :aria-label="createName"
          data-testid="connect-create-link"
        >
          {{ createLabel }} <UiIcon
            name="icon-external-link"
            size="xs"
          />
        </UiLink>
        <UiText
          v-else-if="connection !== 'agent'"
          as="p"
        >
          {{ createLabel }}
        </UiText>
        <UiText
          v-if="connection === 'agent'"
          as="p"
          size="md"
          tone="secondary"
        >
          Approve, and copy the code it shows. A Claude subscription or a Console account works.
        </UiText>
        <Stack
          v-if="def.scopes"
          gap="2"
          data-testid="connect-scopes"
        >
          <Row
            v-for="scope in def.scopes"
            :key="scope.name"
            gap="3"
            align="baseline"
          >
            <UiCode>{{ scope.name }}</UiCode>
            <!-- Each scope marked, not only repo: a token missing an optional one is still accepted (C2). -->
            <UiText
              size="md"
              tone="secondary"
            >
              <UiText
                size="md"
                :weight="scope.required ? 'semibold' : undefined"
                :tone="scope.required ? undefined : 'muted'"
                data-testid="connect-scope-need"
              >{{ scope.required ? 'Required' : 'Optional' }}</UiText> · {{ scope.purpose }}
            </UiText>
          </Row>
        </Stack>
      </Stack>

      <!-- The policy, folded: pressed, it copies itself (the design's 1.9, "Copy policy"). -->
      <UiDisclosure
        v-if="connection === 'aws' && current.id === 'key' && !awsReuse"
        :open="false"
        data-testid="connect-aws-policy"
      >
        <template #summary>
          The permissions this key needs
        </template>
        <UiCopyText
          :text="awsPolicy"
          mono
          label="Copy policy"
        />
      </UiDisclosure>

      <Stack gap="3">
        <UiResultLine
          v-if="carried && step > 0"
          tone="done"
        >
          {{ carried }}
        </UiResultLine>
        <template
          v-for="field in shownFields"
          :key="field.key"
        >
          <!--
            AWS's region, started on the one this Rancher's AWS uses most; then, when Rancher already holds Amazon
            credentials, those by name to use again, none of them picked for the person.
          -->
          <template v-if="field.kind === 'region'">
            <UiField :label="field.label">
              <UiCombobox
                :model-value="values[field.key] || ''"
                :options="awsRegions"
                :aria-label="field.label"
                :disabled="checking"
                input-test-id="connect-aws-region"
                @update:model-value="(v) => onInput(field, v)"
              />
            </UiField>
            <Stack
              v-if="awsReuseChoices.length"
              gap="2"
              data-testid="connect-aws-reuse"
            >
              <UiText weight="semibold">
                Credential
              </UiText>
              <UiRadioGroup
                v-model="awsReuse"
                :options="awsReuseChoices"
              />
            </Stack>
          </template>
          <!-- AWS's network: the region's default preselected, or another by its name; no id is typed or shown. -->
          <Stack
            v-else-if="field.kind === 'choice'"
            gap="2"
            data-testid="connect-aws-network"
          >
            <UiText weight="semibold">
              {{ field.label }}
            </UiText>
            <UiRadioGroup
              v-model="awsNetwork"
              :options="awsChoices"
            />
          </Stack>
          <!-- The VPN profile: a file, read here and never drawn; its name and the counts are all that show. -->
          <Stack
            v-else-if="field.kind === 'file'"
            gap="2"
          >
            <UiText weight="semibold">
              {{ field.label }}
            </UiText>
            <Row
              gap="3"
              align="center"
              wrap
            >
              <UiSplitButton
                ref="choose"
                variant="secondary"
                :options="[{ id: 'choose', label: 'Choose your .ovpn file' }]"
                value="choose"
                label="Choose your .ovpn file"
                @pick="chooseFile"
              >
                Choose your .ovpn file
              </UiSplitButton>
              <UiText
                v-if="fileName"
                tone="secondary"
              >
                {{ fileName }}
              </UiText>
            </Row>
            <UiInput
              ref="file"
              type="file"
              hidden
              aria-label="Profile file"
              @change="onFile"
            />
          </Stack>
          <UiField
            v-else
            :label="field.label"
          >
            <!-- After an accepted check the field is gone; the hint takes its place (S-4). -->
            <Box
              v-if="saved && secret(field)"
              min-height="40px"
              center
            >
              <UiText data-testid="connect-hint">
                {{ hint }}
              </UiText>
            </Box>
            <UiSecretInput
              v-else-if="secret(field)"
              :id="fieldId(field)"
              :ref="(el) => setRef(field, el)"
              :model-value="values[field.key] || ''"
              :connection="connection"
              :aria-label="field.label"
              :describedby="`${ ids.why } ${ ids.result }`"
              :readonly="checking"
              @update:model-value="(v) => onInput(field, v)"
              @enter="pick(face.id)"
            />
            <UiInput
              v-else
              :ref="(el) => setRef(field, el)"
              :model-value="values[field.key] || ''"
              :type="fieldType(field)"
              :aria-label="field.label"
              autocomplete="off"
              :disabled="checking"
              @update:model-value="(v) => onInput(field, v)"
              @keydown.enter.prevent="pick(face.id)"
            />
          </UiField>
        </template>
        <UiText
          v-if="connection === 'github' && current.id === 'author' && githubFork"
          as="p"
          size="md"
          tone="secondary"
          data-testid="connect-github-fork"
        >
          {{ githubFork }}
        </UiText>
        <UiText
          v-if="mode === 'replace'"
          as="p"
          size="sm"
          tone="muted"
        >
          Your current {{ def.noun || 'token' }} stays in use until the new one passes.
        </UiText>
        <UiResultLine
          :id="ids.result"
          :tone="resultTone"
          :busy="checking"
        >
          <template v-if="resultText">
            {{ resultText }}
            <UiLink
              v-if="outcome && outcome.link && !checking"
              :href="outcome.link.href === 'github' || outcome.link.href === 'create' ? (createUrl || def.revoke && def.revoke.url) : outcome.link.href"
              external
            >
              {{ outcome.link.label }}
            </UiLink>
          </template>
        </UiResultLine>
      </Stack>

    </Stack>

    <template #footer>
      <Row
        justify="end"
        fill
      >
        <!-- Remove, Sign out and Revoke in the destructive color (the person, 2026-11-28); every other face primary. -->
        <UiSplitButton
          ref="face"
          :variant="removing ? 'danger' : 'primary'"
          :options="[face]"
          :value="face.id"
          :menu="caret"
          :label="face.label"
          :busy="checking"
          :done="saved"
          :done-label="removing ? 'Removed' : 'Saved'"
          :block="narrow"
          :more-sheet="narrow"
          :more-label="`More for ${ title }`"
          testid="connect-face"
          @pick="pick"
          @more="onMore"
        >
          {{ face.label }}
        </UiSplitButton>
      </Row>
    </template>

    <UiActionSheet
      v-if="moreSheet && caret.length"
      :title="title"
      :items="caret"
      @pick="(id) => { moreSheet = false; pick(id); }"
      @close="moreSheet = false"
    />
    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </UiModal>
</template>
