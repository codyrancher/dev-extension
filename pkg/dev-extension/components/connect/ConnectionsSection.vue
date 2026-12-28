<script>
// Settings → Connections: the one place every credential is seen, checked, replaced and removed after it was
// first asked for (onboarding P3, section 4; the design's section 3). No field of any kind: every change goes
// through the same ask as the first time (connect.ts), and every row is drawn from the metadata kept beside
// the value, never from the value.
//
// Three groups, each left out when empty: "Yours" (in section 3's order, with "Not connected yet (N)" folded
// under it), "Shared on this Rancher", and "Made by Dev on your behalf" (the Rancher tokens Dev minted).
import {
  Stack, Row, Section, UiText, UiList, UiListRow, UiDisclosure, UiNoticeRow, UiSkeleton, UiSplitButton, UiSwitch,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import ConnectionRow from './ConnectionRow.vue';
import {
  connectionGroups, connectionRemoveText, connectionOf, connectionInlineFields, connectionSuseLabOn, CONNECTION_SUSE_LAB_COPY,
  CONNECTION_AGENT_EDIT_HASH, connectionAgentKey, connectionProblemText,
} from '../../connections.mjs';
import {
  ask, readConnectionStates, readMadeTokens, checkSaved, connectContext, onConnectionSaved, readConnectionSecret,
  readConnectionInlineInit, saveConnectionInline, saveClusterSetting,
} from '../../connect';
import { watchSetupStatus, setupHealth, refreshSetupStatus } from '../../setup-status';
import { devFetch, DEV_API } from '../../api';
import { BROWSER_SESSION_PATH, browserSessionPreview } from '../../browser-session.mjs';
import { retryClusterInstall, sharedBrowserRow } from '../../install-state';
import {
  installBrowserAccount, installBrowserPhase, installBrowserArrived, installBrowserReading, INSTALL_BROWSER_ASK_EVERY_MS,
} from '../../install-messages.mjs';
import { previewBrowserRow } from '../../install-previews.mjs';
import { vpnLogout } from '../../vpn';
import { homeRepo } from '../../home/home-data';
import { DEV_PRODUCT, BLANK_CLUSTER, SETTINGS_ROUTE } from '../../config/constants';
import { askAgentSignin } from '../../agent-signin';

/** The one muted line under the heading (the design's 3.1). */
const INTRO = 'The accounts your pages and agents use. Each is asked for when you first need it.';

export default {
  name: 'ConnectionsSection',

  components: {
    Stack, Row, Section, UiText, UiList, UiListRow, UiDisclosure, UiNoticeRow, UiSkeleton, UiSplitButton, UiSwitch, ConnectionRow,
  },

  mixins: [NarrowMixin],

  props: {
    /** Drawn inside another page's section (the setup page): no heading of its own. */
    bare: { type: Boolean, default: false },
  },

  data() {
    return {
      intro:    INTRO,
      states:   null,
      problem:  '',
      status:   null,
      ctx:      connectContext(),
      made:     [],
      foldOpen: false,
      busy:     '',
      done:     '',
      doneLabel: '',
      /** For the rest of the visit, where a removed row was: "Removed. Revoke it at GitHub to finish." */
      removed:  null,
      /** A row's own sentence after Check now failed: the status changes to Needs attention with it. */
      checked:  {},
      stops:    [],
      madeAll:  false,
      /** Checks passed in this visit (Check now), so a row is Connected at once: `{ <id>: { identity, checkedAt } }`. */
      passed:   {},
      /** Auto-checked once on mount for saved items that have never been checked yet. */
      autoChecked:  false,
      /** Active inline editing state per connection id (`{ <id>: true }`). */
      editing:      {},
      /** Inline editing field values per connection id (`{ <id>: { <key>: value } }`). */
      editValues:   {},
      /** Initial saved values per connection id (`{ <id>: { <key>: value } }`) for read-only display. */
      inlineInit:   {},
      /** Inline editing check/save outcomes per connection id (`{ <id>: { tone, sentence } }`). */
      editOutcome:  {},
      labCopy:      CONNECTION_SUSE_LAB_COPY,
      labError:     '',
      /** The clock the shared browser's "N min so far" counts on, while it is on its way. */
      now:          Date.now(),
      timer:        null,
      /** The shared browser's github.com session as last read, when it was asked for, and whether a read is out. */
      browserSignin:  null,
      browserAskedAt: 0,
      browserAsking:  false,
      /** When this page saw setup's row say the browser is there (lap 5's R2): a session read before it is no answer. */
      browserUpAt:    0,
      /** When this page opened: a session read that does not answer before setup's row is read is not yet a fault (lap 6's T2). */
      openedAt:       Date.now(),
    };
  },

  computed: {
    /**
     * The shared browser as Tools says it, from setup's own row (lap 4's N1): while it is downloading, starting or
     * failed, the GitHub browser session row says so in place of Sign in.
     */
    browserSetup() {
      return installBrowserAccount(sharedBrowserRow(), this.now, { tail: '', starting: this.browserStarting });
    },

    /** Where setup's row has the browser: `downloading`, `coming` or `there` (install-messages.mjs). */
    browserPhase() {
      return installBrowserPhase(sharedBrowserRow());
    },

    /** What the session read may say beside the row: coming, reading, starting, up or down. */
    browserReading() {
      return installBrowserReading(sharedBrowserRow(), { value: this.browserSignin, at: this.browserAskedAt }, { upAt: this.browserUpAt, openedAt: this.openedAt, now: this.now });
    },

    /**
     * The row is Ready, and the session was read before it was or the browser has not answered since: the row says
     * Starting rather than a Signed out read while the image downloaded (lap 5's R2). The same while setup's row is
     * still unread on a fresh load and the browser does not answer (lap 6's T2). Only once the row has been read.
     */
    browserStarting() {
      return !!this.states && ['reading', 'starting', 'checking'].includes(this.browserReading);
    },

    groups() {
      const states = { ...(this.states || {}) };

      for (const [id, sentence] of Object.entries(this.checked)) {
        if (states[id]) {
          states[id] = { ...states[id], problem: sentence };
        }
      }
      if (states.browser) {
        states.browser = { ...states.browser, setup: this.browserSetup };
      }

      // Without an agent of one's own (design B3), and until that is known, the agent-only rows are absent; the shared
      // browser and the VPN are the adopted agent's person's alone until phase 4 (decision 12).
      return connectionGroups(states, {
        admin: this.ctx.admin, settings: this.ctx.settings, lab: this.labOn, agentOwn: this.status ? this.status.agentOwn : null, adopted: this.status ? this.status.adopted : null,
      });
    },

    /**
     * "Show SUSE lab connections" (C7): the setting when it was set, else on exactly when one of them is connected, so
     * this Rancher's connections stay in sight and a new Rancher's Settings shows none of them.
     */
    labOn() {
      const connected = Object.entries(this.states || {}).filter(([, s]) => s?.set).map(([id]) => id);

      return connectionSuseLabOn(this.ctx.settings?.suseLab || '', connected);
    },

    loading() {
      return !this.states && !this.problem;
    },
  },

  watch: {
    /** The browser arriving (lap 5's R2): its session is read again now, and nothing read before it is drawn. */
    browserPhase(next, prev) {
      if (!installBrowserArrived(prev, next)) {
        return;
      }
      this.now = Date.now();
      if (next === 'there') {
        this.browserUpAt = this.now;
      }
      this.readBrowserSession();
    },
  },

  mounted() {
    // The facts the rows take from the page (GitHub's login and verdict, the agent's sign-in and how new conversations
    // connect, with that connection's check) arrive after the first read: read again whenever one of them changes.
    let facts = '';

    this.stops.push(watchSetupStatus((s) => {
      this.status = s;
      const claude = setupHealth()?.cli?.claude;
      const now = [s?.viewerLogin, (s?.steps || []).find((st) => st.id === 'github')?.state, claude?.state, connectionAgentKey(claude)].join('|');

      if (s?.checked && now !== facts) {
        facts = now;
        this.load();
      }
    }));
    this.stops.push(onConnectionSaved(() => this.load()));
    this.load();
    this.readMade();
    this.applyHash();
    this.timer = setInterval(() => {
      if (this.browserSetup.state) {
        this.now = Date.now();
      }
      // While it starts, its session is read again every few seconds, so the row turns as soon as it answers.
      if (this.browserStarting && this.now - this.browserAskedAt >= INSTALL_BROWSER_ASK_EVERY_MS) {
        this.readBrowserSession();
      }
    }, 1000);
  },

  beforeUnmount() {
    clearInterval(this.timer);
    for (const stop of this.stops) {
      stop?.();
    }
  },

  methods: {
    /** Read what is connected: key names, metadata and the facts the page already holds. Values stay in connect.ts. */
    async load() {
      this.ctx = connectContext();
      const github = (this.status?.steps || []).find((s) => s.id === 'github');
      const health = setupHealth();
      const askedAt = Date.now();
      const [signin, vpn, ghAuth, ghSecret] = await Promise.all([
        // The one answer Tools' Browser card is drawn from too (browser-session.mjs, W5), and its preview.
        devFetch(`${ DEV_API }${ BROWSER_SESSION_PATH }`).catch(() => null).then((answer) => browserSessionPreview(window.location.search, answer)),
        devFetch(`${ DEV_API }/vpn`).catch(() => null),
        devFetch('/v3/authconfigs/github').catch(() => null),
        devFetch('/v1/secrets/cattle-global-data/githubconfig-clientsecret').catch(() => null),
      ]);
      // A session that could not be read is said as before (Signed out), not as a browser still starting.
      this.browserSignin = signin || {};
      this.browserAskedAt = askedAt;
      const rancherOauthClientId = ghAuth?.enabled && ghAuth?.clientId ? String(ghAuth.clientId) : '';
      let rancherOauthSecretHint = '';

      if (ghSecret?.data?.clientsecret) {
        try {
          const decoded = atob(String(ghSecret.data.clientsecret)).trim();

          if (decoded.length > 8) {
            rancherOauthSecretHint = `••••${ decoded.slice(-4) }`;
          }
        } catch {}
      }

      try {
        const [states] = await Promise.all([
          readConnectionStates({
            githubLogin:          this.status?.viewerLogin || '',
            githubFailed:         github?.state === 'failed',
            agentClaude:          health?.cli?.claude || {},
            browserSignedIn:      !!signin?.signedIn,
            browserLogin:         String(signin?.login || ''),
            vpnConnected:         vpn?.phase === 'connected',
            rancherOauthClientId,
            rancherOauthSecretHint,
            passed:               this.passed,
          }),
          this.loadInlineDefaults(rancherOauthClientId),
        ]);

        this.states = states;
        this.problem = '';
        if (!this.autoChecked) {
          this.autoChecked = true;
          this.checkUnchecked();
        }
      } catch {
        this.problem = 'Could not read your connections. Try again.';
      }
    },

    /**
     * The shared browser's session alone, while it arrives: a change of who is signed in goes through load(), where
     * the rows are built; the same answer only moves the row from Starting to it.
     */
    async readBrowserSession() {
      if (this.browserAsking) {
        return;
      }
      this.browserAsking = true;
      const askedAt = Date.now();

      try {
        const signin = await devFetch(`${ DEV_API }${ BROWSER_SESSION_PATH }`).catch(() => null).then((answer) => browserSessionPreview(window.location.search, answer));
        const was = this.browserSignin || {};

        if (!!signin?.signedIn !== !!was.signedIn || String(signin?.login || '') !== String(was.login || '')) {
          await this.load();
        } else {
          this.browserSignin = signin || {};
          this.browserAskedAt = askedAt;
        }
      } finally {
        this.browserAsking = false;
        this.now = Date.now();
      }
    },

    /** Quietly check saved connections that have never been checked yet (such as a pre-existing AWS cloud credential or cluster address). */
    async checkUnchecked() {
      const states = this.states || {};
      const unchecked = ['aws'].filter((id) => states[id]?.set && !states[id]?.meta?.checkedAt && !states[id]?.problem);

      if (!unchecked.length) {
        return;
      }
      let changed = false;

      for (const id of unchecked) {
        const outcome = await checkSaved(id).catch(() => null);

        if (outcome && ['ok', 'missing-wanted', 'sso'].includes(outcome.state)) {
          this.passed = { ...this.passed, [id]: { identity: outcome.identity || '', checkedAt: new Date().toISOString() } };
          changed = true;
        }
      }
      if (changed) {
        await this.load();
      }
    },

    async readMade() {
      this.made = await readMadeTokens().catch(() => []);
    },

    /** More than five fold to "Show all N" (the design's 3.7). */
    madeShown() {
      return this.madeAll || this.made.length <= 5 ? this.made : this.made.slice(0, 5);
    },

    /** `#connections/<id>` opens the fold when the row is in it, and puts the row in view. */
    applyHash() {
      const hash = (this.$route?.hash || (typeof window !== 'undefined' ? window.location.hash : '') || '').replace(/^#/, '');
      const [section, id] = hash.split('/');

      if (section !== 'connections') {
        return;
      }
      if (id) {
        this.foldOpen = true;
      }
      this.$nextTick(() => {
        const el = id ? document.querySelector(`[data-connection="${ CSS.escape(id) }"]`) : this.$el;

        el?.scrollIntoView?.({ block: 'center' });
        el?.querySelector?.('button')?.focus?.({ preventScroll: true });
      });
    },

    async pick(id, action) {
      const def = connectionOf(id, this.ctx);
      const state = this.states?.[id] || {};

      if (action === 'connect') {
        if (id === 'agent') {
          // The CLI's own sign-in, in its sheet (agent-signin.ts), which starts it and takes the code.
          await askAgentSignin();

          return;
        }
        await ask(id);
      } else if (action === 'edit' || action === 'replace') {
        const fields = connectionInlineFields(id);

        if (fields.length) {
          await this.startInlineEdit(id);

          return;
        }
        if (id === 'agent') {
          // How new conversations connect, in Settings → Agent CLI (Settings.vue's focus target). From Settings itself
          // only the hash moves, so it is cleared first when it is already there, or pressing Edit again would do nothing.
          if (this.$route?.hash === CONNECTION_AGENT_EDIT_HASH) {
            await this.$router?.replace({ hash: '' }).catch(() => {});
          }
          await this.$router?.push({ name: SETTINGS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, hash: CONNECTION_AGENT_EDIT_HASH }).catch(() => {});

          return;
        }
        await ask(id, { mode: 'replace', current: String(state.meta?.identity || '') });
      } else if (action === 'remove' || action === 'signout') {
        if (await ask(id, { mode: 'remove' })) {
          const text = connectionRemoveText(id, this.ctx);

          this.removed = { id, text: text?.done || 'Removed.', url: text?.revoke?.url || '' };
          await refreshSetupStatus(true).catch(() => {});
        }
      } else if (action === 'check') {
        await this.check(id);
      } else if (action === 'open-provider') {
        window.open(def.base, '_blank', 'noopener');
      } else if (action === 'revoke-page') {
        const url = def?.revoke?.url || (def?.base ? def.createUrl : '');

        if (url) {
          window.open(url, '_blank', 'noopener');
        }
      } else if (action === 'author') {
        await ask('author', { mode: 'replace', repo: homeRepo() });
      } else if (action === 'switch') {
        this.$router?.push({ hash: '#cli' }).catch(() => {});
      } else if (action === 'logout') {
        await vpnLogout().catch(() => {});
      } else if (action === 'cert-email') {
        await ask('cert-email', { mode: 'replace', current: String(this.states?.['cert-email']?.meta?.identity || '') });
      } else if (action === 'retry-browser' && !previewBrowserRow(window.location.search)) {
        // Tools' own Retry the shared browser (SharedBrowserState.vue); a preview presses nothing.
        await retryClusterInstall();
      }
      await this.load();
    },

    async loadInlineDefaults(rancherOauthClientId = '') {
      const ids = ['github', 'jira', 'confluence', 'figma', 'rancher-oauth', 'registry', 'vpn', 'aws'];
      const entries = await Promise.all(ids.map(async(id) => [id, await readConnectionInlineInit(id).catch(() => ({}))]));
      const map = Object.fromEntries(entries);

      if (rancherOauthClientId && !map['rancher-oauth']?.GITHUB_OAUTH_CLIENT_ID) {
        map['rancher-oauth'] = { ...(map['rancher-oauth'] || {}), GITHUB_OAUTH_CLIENT_ID: rancherOauthClientId };
      }
      this.inlineInit = map;
    },

    async revealInlineField(id) {
      const init = await readConnectionInlineInit(id).catch(() => ({}));

      this.inlineInit = { ...this.inlineInit, [id]: init };
    },

    async startInlineEdit(id) {
      if (this.editing[id]) {
        this.cancelInlineEdit(id);

        return;
      }
      const init = await readConnectionInlineInit(id).catch(() => ({}));

      this.inlineInit = { ...this.inlineInit, [id]: init };
      this.editValues = { ...this.editValues, [id]: { ...init } };
      this.editOutcome = { ...this.editOutcome, [id]: null };
      this.editing = { ...this.editing, [id]: true };
    },

    updateInlineField(id, { key, value }) {
      const saved = this.inlineInit[id] || {};
      const values = { ...(this.editValues[id] || {}), [key]: value };

      // The date was the saved token's: another one does not end then.
      if (key === 'FIGMA_API_KEY' && value !== saved.FIGMA_API_KEY && values.FIGMA_EXPIRES === saved.FIGMA_EXPIRES) {
        values.FIGMA_EXPIRES = '';
      }
      this.editValues = { ...this.editValues, [id]: values };
      if (this.editOutcome[id]) {
        this.editOutcome = { ...this.editOutcome, [id]: null };
      }
    },

    cancelInlineEdit(id) {
      const nextEditing = { ...this.editing };
      const nextValues = { ...this.editValues };
      const nextOutcome = { ...this.editOutcome };

      delete nextEditing[id];
      delete nextValues[id];
      delete nextOutcome[id];
      this.editing = nextEditing;
      this.editValues = nextValues;
      this.editOutcome = nextOutcome;
    },

    async saveInlineEdit(id) {
      const state = this.states?.[id] || {};
      const currentLogin = String(state.meta?.identity || '').replace(/^@/, '');

      this.busy = id;
      this.editOutcome = { ...this.editOutcome, [id]: null };
      try {
        const outcome = await saveConnectionInline(id, this.editValues[id] || {}, currentLogin);

        if (outcome.state === 'ok' && (outcome.canSave || outcome.signedIn)) {
          this.cancelInlineEdit(id);
          this.checked = Object.fromEntries(Object.entries(this.checked).filter(([k]) => k !== id));
          this.passed = { ...this.passed, [id]: { identity: outcome.identity || '', checkedAt: new Date().toISOString() } };
          if (id === 'github') {
            await refreshSetupStatus(true).catch(() => {});
          }
          await this.load();
          if (outcome.copiesLeft) {
            this.states?.[id]?.extra.push(outcome.sentence);
          }
          this.done = id;
          this.doneLabel = 'Saved';
          setTimeout(() => {
            this.done = '';
          }, 1000);
        } else {
          this.editOutcome = { ...this.editOutcome, [id]: { tone: outcome.tone || 'error', sentence: outcome.sentence || 'Could not save.' } };
        }
      } finally {
        this.busy = '';
      }
    },

    /** Check now, in place: the face is busy, then says Connected for a second, or the row turns to Needs attention. */
    async check(id) {
      this.busy = id;
      try {
        const outcome = await checkSaved(id);

        // The agent's sign-in, the shared browser and the VPN are read live: checking them is reading them again.
        if (!outcome) {
          await this.load();

          return;
        }
        if (outcome.state === 'unreachable' || outcome.state === 'unsupported') {
          return;
        }
        if (['ok', 'missing-wanted', 'sso'].includes(outcome.state)) {
          this.checked = Object.fromEntries(Object.entries(this.checked).filter(([k]) => k !== id));
          this.passed = { ...this.passed, [id]: { identity: outcome.identity || '', checkedAt: new Date().toISOString() } };
          await this.load();
          this.done = id;
          this.doneLabel = 'Connected';
          setTimeout(() => {
            this.done = '';
          }, 1000);
        } else {
          this.checked = { ...this.checked, [id]: connectionProblemText(id, outcome.state) };
        }
      } finally {
        this.busy = '';
      }
    },

    /** The SUSE lab switch, pressed: kept in the cluster's settings for this Rancher (`suseLab`), as an administrator's choice. */
    async setLab(on) {
      this.busy = 'suse-lab';
      this.labError = '';
      try {
        await saveClusterSetting('suseLab', on ? 'on' : 'off');
        this.ctx = connectContext();
      } catch (e) {
        this.labError = `Could not save it: ${ e?.message || e }`;
      } finally {
        this.busy = '';
      }
    },

    /** Revoke one token Dev made, after the sheet says what loses its access. */
    async revoke(token) {
      if (await ask('made-token', { mode: 'remove', token: { id: token.id, name: token.name } })) {
        await this.readMade();
      }
    },

    openRevokePage() {
      if (this.removed?.url) {
        window.open(this.removed.url, '_blank', 'noopener');
      }
    },
  },
};
</script>

<template>
  <Section
    id="connections"
    :boxed="!bare"
    :title="bare ? '' : 'Connections'"
    :meta="bare ? '' : intro"
    data-testid="settings-connections"
  >
    <Stack gap="5">
      <UiNoticeRow
        v-if="removed"
        as="div"
        tone="muted"
        :message="removed.text"
        :action="removed.url ? 'Open the revoke page' : ''"
        data-testid="connections-removed"
        @action="openRevokePage"
      />

      <Stack
        v-if="loading"
        gap="3"
        aria-busy="true"
      >
        <UiSkeleton
          v-for="n in 3"
          :key="n"
          size="control"
          width="100%"
        />
      </Stack>
      <UiNoticeRow
        v-else-if="problem"
        as="div"
        tone="muted"
        :message="problem"
        action="Try again"
        @action="load"
      />

      <template v-else>
        <Stack
          v-if="bare && (groups.yours.length || groups.fold.length)"
          gap="2"
          data-testid="connections-yours"
        >
          <UiText
            size="sm"
            tone="muted"
            uppercase
          >
            Yours
          </UiText>
          <UiList
            v-if="groups.yours.length"
            boxed
            label="Your connections"
          >
            <ConnectionRow
              v-for="row in groups.yours"
              :key="row.id"
              :row="row"
              :busy="busy === row.id"
              :done="done === row.id"
              :done-label="doneLabel"
              :editing="!!editing[row.id]"
              :edit-values="editing[row.id] ? (editValues[row.id] || {}) : (inlineInit[row.id] || {})"
              :edit-outcome="editOutcome[row.id] || null"
              @pick="(action) => pick(row.id, action)"
              @reveal-field="revealInlineField(row.id)"
              @update-field="(payload) => updateInlineField(row.id, payload)"
              @save-inline="saveInlineEdit(row.id)"
              @cancel-inline="cancelInlineEdit(row.id)"
            />
          </UiList>
          <UiDisclosure
            v-if="groups.fold.length"
            :open="foldOpen"
            boxed
            data-testid="connections-fold"
            @update:open="(v) => { foldOpen = v; }"
          >
            <template #summary>
              Not connected yet ({{ groups.fold.length }})
            </template>
            <UiList label="Not connected yet">
              <ConnectionRow
                v-for="row in groups.fold"
                :key="row.id"
                :row="row"
                :busy="busy === row.id"
                @pick="(action) => pick(row.id, action)"
              />
            </UiList>
          </UiDisclosure>
        </Stack>

        <template v-else-if="!bare">
          <Stack
            v-for="group in groups.services"
            :key="group.id"
            gap="2"
            :data-testid="`connections-group-${ group.id }`"
          >
            <UiText
              size="sm"
              tone="muted"
              uppercase
            >
              {{ group.label }}
            </UiText>
            <UiList
              boxed
              :label="group.label"
            >
              <ConnectionRow
                v-for="row in group.rows"
                :key="row.id"
                :row="row"
                :busy="busy === row.id"
                :done="done === row.id"
                :done-label="doneLabel"
                :editing="!!editing[row.id]"
                :edit-values="editing[row.id] ? (editValues[row.id] || {}) : (inlineInit[row.id] || {})"
                :edit-outcome="editOutcome[row.id] || null"
                @pick="(action) => pick(row.id, action)"
                @reveal-field="revealInlineField(row.id)"
                @update-field="(payload) => updateInlineField(row.id, payload)"
                @save-inline="saveInlineEdit(row.id)"
                @cancel-inline="cancelInlineEdit(row.id)"
              />
            </UiList>
          </Stack>

          <UiDisclosure
            v-if="groups.fold.length"
            :open="foldOpen"
            boxed
            data-testid="connections-fold"
            @update:open="(v) => { foldOpen = v; }"
          >
            <template #summary>
              Not connected yet ({{ groups.fold.length }})
            </template>
            <UiList label="Not connected yet">
              <ConnectionRow
                v-for="row in groups.fold"
                :key="row.id"
                :row="row"
                :busy="busy === row.id"
                @pick="(action) => pick(row.id, action)"
              />
            </UiList>
          </UiDisclosure>

          <!-- C7: the SUSE lab group, shown and asked for only while this is on. -->
          <Stack
            gap="1"
            data-testid="connections-suse-lab"
          >
            <UiSwitch
              :model-value="labOn"
              :label="labCopy.label"
              :busy="busy === 'suse-lab'"
              data-testid="connections-suse-lab-switch"
              @update:model-value="setLab"
            />
            <UiText
              size="sm"
              tone="muted"
            >
              {{ labCopy.what }}
            </UiText>
            <UiText
              v-if="labError"
              size="sm"
              tone="error"
              role="alert"
            >
              {{ labError }}
            </UiText>
          </Stack>
        </template>

        <Stack
          v-if="false && !bare && made.length"
          gap="2"
          data-testid="connections-made"
        >
          <UiText
            size="sm"
            tone="muted"
            uppercase
          >
            Made by Workbench on your behalf
          </UiText>
          <UiList
            boxed
            label="Made by Workbench on your behalf"
          >
            <UiListRow
              v-for="token in madeShown()"
              :key="token.id"
              pad="4"
              :data-testid="`made-${ token.id }`"
            >
              <template #title>
                <Stack
                  v-if="narrow"
                  gap="1"
                >
                  <UiText weight="semibold">
                    {{ token.name }}
                  </UiText>
                  <UiText
                    size="md"
                    tone="secondary"
                  >
                    {{ token.endText }}
                  </UiText>
                </Stack>
                <Row
                  v-else
                  gap="3"
                  align="baseline"
                  wrap
                >
                  <UiText weight="semibold">
                    {{ token.name }}
                  </UiText>
                  <UiText
                    size="md"
                    tone="secondary"
                  >
                    {{ token.endText }}
                  </UiText>
                </Row>
              </template>
              <template #meta>
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ token.line.join(' · ') }}
                </UiText>
              </template>
              <template
                v-if="!narrow"
                #actions
              >
                <UiSplitButton
                  variant="danger"
                  :options="[{ id: 'revoke', label: 'Revoke' }]"
                  face-min="168px"
                  value="revoke"
                  :label="`Revoke: ${ token.name }`"
                  :busy="busy === token.id"
                  @pick="revoke(token)"
                >
                  Revoke
                </UiSplitButton>
              </template>
              <template
                v-else
                #detail
              >
                <UiSplitButton
                  variant="danger"
                  block
                  :options="[{ id: 'revoke', label: 'Revoke' }]"
                  value="revoke"
                  :label="`Revoke: ${ token.name }`"
                  :busy="busy === token.id"
                  @pick="revoke(token)"
                >
                  Revoke
                </UiSplitButton>
              </template>
            </UiListRow>
          </UiList>
          <UiDisclosure
            v-if="made.length > 5 && !madeAll"
            :open="false"
            boxed
            data-testid="connections-made-all"
            @update:open="madeAll = true"
          >
            <template #summary>
              Show all {{ made.length }}
            </template>
          </UiDisclosure>
        </Stack>
      </template>
    </Stack>
  </Section>
</template>
