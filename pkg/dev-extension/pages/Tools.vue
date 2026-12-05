<script>
/**
 * The tools, as a product rather than as four buttons on a workspace.
 *
 * A workspace page answers "what has this work attached". This answers the questions that are
 * about the tools themselves: what they are, whether two pieces of work can share one, how many
 * are running and on whose work, when each lease runs out, and how to talk to one.
 *
 * It reads `allTools()`, which is the same dev-api call the workspace page and the agent's
 * `tools` command use - so what this shows and what an agent sees cannot drift apart.
 *
 * Editing a tool is editing its Apps Plus App, and this links there rather than growing a second
 * editor: the templates are the tool, and two places to change them is the one arrangement
 * guaranteed to disagree.
 */
import LabeledSelect from '@shell/components/form/LabeledSelect';
import {
  Box, Page, Row, Section, Spacer, Stack, UiBadge, UiBanner, UiButton, UiCode, UiDot, UiFacts, UiIconButton, UiLink, UiSpinner, UiTable, UiText
} from '../ui';
import { inject } from 'vue';
import {
  TOOLS, TOOL_ORDER, WORKSPACE_TOOL, toolHref
} from '../tools';
import { DEV_SOURCES, restSources } from '../ioc';
import { TOOL_APPS } from '../config/constants';
import { APP, PRODUCT_NAME, BLANK_CLUSTER } from '../config/types';
import { toolDefinitions } from '../lte';
import { toolLimit } from '../tool-limits.mjs';
import { ago } from '../workspace-rail';
import { listRanchers } from '../ranchers';
import { globalBrowserUrl, devFetch, DEV_API } from '../api';
import { ask as askConnect } from '../connect';
import { browserSessionLine, browserSessionPreview, BROWSER_SESSION_PATH } from '../browser-session.mjs';
import VpnLogin from '../components/VpnLogin.vue';
import SharedBrowserState from '../components/setup/SharedBrowserState.vue';
import { sharedBrowserRow } from '../install-state';
import {
  installBrowserComing, installBrowserPhase, installBrowserArrived, installBrowserReading, INSTALL_BROWSER_ASK_EVERY_MS,
} from '../install-messages.mjs';
import { BROWSER_CONTEXTS_PATH, browserContextClose, browserTabClose } from '../browser-contexts';
import { watch as watchApi, nudge } from '../events';
import {
  VPN_PATH, vpnLogout, vpnPhaseWord
} from '../vpn';
import {
  readRancherMaster, installRancherMaster, removeRancherMaster, moveRancherMaster, controlRancherMaster, masterCommitUrl, RANCHER_MASTER_OPENAPI
} from '../rancher-master';

/** A tool's leases, one row per workspace holding one. The last column is the per-workspace tools' only. */
/** The shared browser's contexts: a workspace's own, the tabs in it, and when it was last driven. */
const CONTEXT_HEADERS = [
  { name: 'workspace', label: 'Workspace', value: 'workspace' },
  { name: 'tabs', label: 'Tabs', value: 'count' },
  { name: 'used', label: 'Last used', value: 'used' },
  {
    name: 'actions', label: '', align: 'right', width: 90
  },
];

const LEASE_HEADERS = [
  { name: 'workspace', label: 'Workspace', value: 'workspace' },
  { name: 'where', label: 'Where', value: 'namespace' },
  { name: 'lease', label: 'Lease', value: 'expires' },
  { name: 'state', label: 'State', value: 'detail' },
  {
    name: 'actions', label: '', align: 'right', width: 150
  },
];

export default {
  name: 'DevTools',

  components: {
    Box, LabeledSelect, Page, Row, Section, Spacer, Stack, UiBadge, UiBanner, UiButton, UiCode, UiDot, UiFacts, UiIconButton, UiLink, UiSpinner, UiTable, UiText, VpnLogin, SharedBrowserState
  },

  /**
   * Where this page's data comes from, asked for rather than imported.
   *
   * `restSources()` as the default is the whole of it: with no provider above it, this page
   * talks to dev-api exactly as it did when it imported the functions. With one, it talks to
   * whatever the host gave it - a fixture, a second Rancher - without a line changing here.
   * See ioc.ts.
   */
  setup() {
    return { sources: inject(DEV_SOURCES, restSources()) };
  },

  data() {
    return {
      /** The shared VPN, watched: dev-api's /vpn. */
      vpn:          null,
      vpnLoginOpen: false,
      stopVpn:      null,
      /** The shared browser's contexts, watched: dev-api's /browser/contexts, and when the answer arrived. */
      browserContexts:     null,
      browserContextsAt:   0,
      stopBrowserContexts: null,
      /** Its github.com session, watched: dev-api's /github/signin, which Settings' row reads too (W5). */
      browserSession:      null,
      browserSessionAt:    0,
      stopBrowserSession:  null,
      /** When this page saw setup's row say the browser is there (lap 5's R2): nothing read before it is drawn. */
      browserUpAt:         0,
      /** The clock its reads are judged on, and the timer that moves it and reads again while it is starting. */
      browserNow:          Date.now(),
      browserTimer:        null,
      contextHeaders:      CONTEXT_HEADERS,
      running:  [],
      loading:  true,
      error:    '',
      /** Which tool's OpenAPI is open. */
      spec:     '',
      busy:     '',
      /*
       * rancher-master, which is not a row per workspace like the rest: one Installation, read
       * from dev-api, with what a person can do to it - install it on a Rancher, hold it, move it
       * back, let it follow master again. `pick` is the Rancher chosen to install on and `back`
       * the kept build chosen to go back to.
       */
      master:       null,
      masterError:  '',
      ranchers:     [],
      pick:         '',
      back:         '',
      /** Said after a change, until the pod has had its 15 seconds to act on it. */
      masterNote:   '',
      /** Choosing a different Rancher to put it in front of, and which. */
      moving:       false,
      moveTo:       '',
    };
  },

  computed: {
    /** The browser card's line for its github.com session, and whether to offer Sign in (browser-session.mjs). */
    sessionLine() {
      return browserSessionLine(['up', 'down'].includes(this.sessionReading) ? this.browserSession : null);
    },

    /** Where setup's row has the browser: `downloading`, `coming` or `there` (install-messages.mjs). */
    browserPhase() {
      return installBrowserPhase(sharedBrowserRow());
    },

    /** What may be said from each read of the browser beside its row: coming, reading, starting, up or down. */
    contextsReading() {
      return installBrowserReading(sharedBrowserRow(), { value: this.browserContexts, at: this.browserContextsAt }, { upAt: this.browserUpAt, now: this.browserNow });
    },

    sessionReading() {
      return installBrowserReading(sharedBrowserRow(), { value: this.browserSession, at: this.browserSessionAt }, { upAt: this.browserUpAt, now: this.browserNow });
    },

    /** Its row is Ready and it has not answered yet: said as starting, not as "not answering" beside Sign in (lap 5's R2). */
    browserStarting() {
      return this.contextsReading === 'starting' || this.sessionReading === 'starting';
    },

    /**
     * The shared browser is still downloading, starting or failed (setup's own row), or not answering yet since it came
     * up: SharedBrowserState says so, and the card does not also say "not answering", or offer a sign-in, a browser to
     * open or its contexts, before it is there (lap 3b's P4).
     */
    browserComing() {
      return installBrowserComing(sharedBrowserRow()) || this.browserStarting;
    },

    /** The contexts read since the browser came up, or null: a read from before says nothing about it now. */
    browserContextsShown() {
      return ['up', 'down'].includes(this.contextsReading) ? this.browserContexts : null;
    },

    /** It has had its time to start and still does not answer: the one "not answering" the card says. */
    browserDown() {
      return this.contextsReading === 'down';
    },

    /**
     * Where it stands, in one phrase and a tone: the header's pill. Held and paused are the two
     * a person did and has to undo, so they are the ones drawn as a warning.
     */
    masterState() {
      const m = this.master;

      if (!m) {
        return { label: '', tone: '' };
      }
      if (!m.installed) {
        return { label: 'Not installed', tone: 'off' };
      }
      if (!m.status) {
        return { label: 'Starting', tone: 'off' };
      }
      if (m.status.pin) {
        return { label: `Held on ${ m.status.pin }`, tone: 'held' };
      }
      if (m.status.paused) {
        return { label: 'Updates paused', tone: 'held' };
      }

      return { label: 'Following master', tone: 'ok' };
    },

    /** The served build's own entry, for its message. */
    masterServing() {
      const st = this.master?.status;

      return (st?.builds || []).find((b) => b.sha === st.current) || null;
    },

    /** Whether master has moved past what is served, which is the one thing worth saying about master. */
    masterBehind() {
      const st = this.master?.status;

      return !!(st?.head && st.current && !st.head.startsWith(st.current));
    },

    /** The Ranchers it could move to: every one it could be installed on, less the one it is on. */
    moveChoices() {
      return this.ranchers.filter((r) => r.name !== this.master?.rancher);
    },

    WORKSPACE_TOOL() {
      return WORKSPACE_TOOL;
    },

    /**
     * Every tool kind, with what is running of it.
     *
     * The list is the kinds rather than the instances, because a tool with nothing running is
     * still a tool - and a page that only showed the running ones would be a page that is empty
     * exactly when somebody is looking for what they could start.
     */
    tools() {
      const defs = Object.fromEntries(toolDefinitions().map((def) => [def.kind, def]));

      return TOOL_ORDER.map((kind) => {
        const meta = TOOLS[kind];
        const instances = this.running
          .filter((tool) => tool.kind === kind && tool.running)
          .map((inst) => ({ ...inst, key: `${ inst.workspace }/${ inst.kind }` }));

        return {
          kind,
          label:       meta.label,
          icon:        meta.icon,
          what:        meta.what,
          multitenant: meta.multitenant,
          sharing:     meta.sharing || '',
          app:         TOOL_APPS[kind] || '',
          openapi:     defs[kind]?.openapi || (kind === 'rancher-master' ? RANCHER_MASTER_OPENAPI : ''),
          instances,
          headers:     meta.multitenant ? LEASE_HEADERS : LEASE_HEADERS.slice(0, -1),
          // The ceiling dev-api holds starts to, and how much of it is taken: a stop in progress
          // has already given its place back.
          limit:       toolLimit(kind),
          inUse:       instances.filter((inst) => !inst.removing).length,
        };
      });
    },
  },

  watch: {
    /**
     * The browser arriving (lap 5's R2): its row stopped downloading, or says it is there. What was read of it before
     * stays in the watch, and the hub sends a path again only when its answer changes, so both are read now, forced so
     * that an answer the same as before still arrives, and stamped after this moment.
     */
    browserPhase(next, prev) {
      if (!installBrowserArrived(prev, next)) {
        return;
      }
      this.browserNow = Date.now();
      if (next === 'there') {
        this.browserUpAt = this.browserNow;
      }
      nudge(BROWSER_CONTEXTS_PATH, { force: true });
      nudge(BROWSER_SESSION_PATH, { force: true });
    },

    /** While it starts, read it every few seconds, so the card turns as soon as it answers, or says it does not. */
    browserStarting(on) {
      clearInterval(this.browserTimer);
      this.browserTimer = on ? setInterval(() => {
        this.browserNow = Date.now();
        nudge(BROWSER_CONTEXTS_PATH);
        nudge(BROWSER_SESSION_PATH);
      }, INSTALL_BROWSER_ASK_EVERY_MS) : null;
    },
  },

  mounted() {
    this.refresh();
    this.stopVpn = watchApi(VPN_PATH, (value) => {
      this.vpn = value || null;
    }, { every: 5000 });
    this.stopBrowserContexts = watchApi(BROWSER_CONTEXTS_PATH, (value) => {
      this.browserContexts = value || null;
      this.browserContextsAt = this.browserNow = Date.now();
    }, { every: 15000 });
    this.stopBrowserSession = watchApi(BROWSER_SESSION_PATH, (value) => {
      this.browserSession = browserSessionPreview(window.location.search, value || null);
      this.browserSessionAt = this.browserNow = Date.now();
    }, { every: 30000 });
  },

  beforeUnmount() {
    clearTimeout(this.masterTimer);
    clearInterval(this.browserTimer);
    this.stopVpn?.();
    this.stopBrowserContexts?.();
    this.stopBrowserSession?.();
  },

  methods: {
    ago,
    toolHref,
    vpnPhaseWord,

    /**
     * The browser's rows: each workspace's context, then any context nobody filed (a script's own, a sign-in
     * being made), then the default context's tabs - the GitHub session's home, and whatever was opened
     * outside a workspace. The last tab there cannot be closed: it is the browser's window.
     */
    contextRows() {
      const b = this.browserContextsShown;

      if (!b) {
        return [];
      }

      return [
        ...(b.contexts || []).map((c) => ({ ...c, key: `ws/${ c.key || c.workspace }`, contextKey: c.key || c.workspace, count: c.tabs.length })),
        ...(b.others || []).filter((o) => o.tabs.length).map((o) => ({
          key: `ctx/${ o.id }`, label: 'A script\'s own context', tabs: o.tabs, count: o.tabs.length,
        })),
        ...((b.shared || []).length ? [{
          key: 'shared', label: 'Not in a workspace', tabs: b.shared, count: b.shared.length, keepOne: true,
        }] : []),
      ];
    },

    /** When a context closes by itself, as a time of day. */
    closesAt(row) {
      return row.closes ? `Closes by itself at ${ new Date(row.closes).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) } if nothing uses it` : '';
    },

    async closeContext(row) {
      this.busy = `context/${ row.contextKey }`;
      this.error = '';
      try {
        await browserContextClose(row.contextKey);
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.busy = '';
      }
    },

    async closeTab(tab) {
      this.busy = `tab/${ tab.id }`;
      this.error = '';
      try {
        await browserTabClose(tab.id);
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.busy = '';
      }
    },

    /** Whether there is a VPN to speak of: anything of a profile saved, or something asking for one. */
    vpnKnown() {
      const v = this.vpn;

      if (!v) {
        return false;
      }
      const none = ['VPN_REMOTE', 'VPN_USERNAME', 'VPN_PASSWORD'].every((k) => (v.missing || []).includes(k));

      return !(v.configured === false && none && !(v.asks || []).length);
    },

    /** One line on where the VPN stands: since when it is up, or who is waiting, or what it last said. */
    vpnFacts() {
      const v = this.vpn;

      if (!v) {
        return 'Reading where it stands…';
      }
      if (v.phase === 'connected') {
        return `Up since ${ ago(v.since) }${ v.address ? `, at ${ v.address }` : '' }. Workspaces reach the lab through it.`;
      }
      if (v.asks?.length) {
        return `Waiting for a login: ${ v.asks.map((a) => `${ a.who } asked ${ ago(a.at) }`).join('; ') }.`;
      }
      if (v.configured === false && v.missing?.length) {
        return 'Not connected yet. Connect a VPN when something needs it.';
      }

      return v.note || '';
    },

    /**
     * The shared Chromium, in a tab of its own: it holds a real GitHub session, and signing in is
     * something a person does in a browser chrome they recognise.
     */
    openGithubBrowser() {
      window.open(globalBrowserUrl(), '_blank', 'noopener');
    },

    /** Sign in: the same ask as Settings' row and every page's, which makes the session in the shared browser. */
    async signInBrowser() {
      if (await askConnect('browser')) {
        const askedAt = Date.now();
        const session = await devFetch(`${ DEV_API }${ BROWSER_SESSION_PATH }`).catch(() => null);

        if (session) {
          this.browserSession = session;
          this.browserSessionAt = askedAt;
        }
      }
    },

    async logoutVpn() {
      this.error = '';
      try {
        await vpnLogout();
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },

    /**
     * The Apps Plus App behind a tool, where its templates are edited.
     *
     * A link to that page rather than an editor here: the templates *are* the tool, and two
     * places to change them is the one arrangement guaranteed to disagree.
     */
    appHref(app) {
      return `/dashboard/c/${ BLANK_CLUSTER }/${ PRODUCT_NAME }/${ APP }/${ app }`;
    },

    async refresh() {
      this.error = '';
      this.loading = true;
      this.readMaster();

      try {
        this.running = await this.sources.allTools();
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loading = false;
      }
    },

    masterCommitUrl,

    /** rancher-master's state, and the Ranchers it could go on when it is on none. */
    async readMaster() {
      try {
        this.master = await readRancherMaster();
        this.masterError = '';
        const builds = this.master?.status?.builds || [];

        if (!builds.some((b) => b.sha === this.back)) {
          this.back = (builds.find((b) => b.sha !== this.master.status.current) || builds[0] || {}).sha || '';
        }
        if (!this.master.installed && !this.ranchers.length) {
          await this.readRanchers();
        }
      } catch (e) {
        this.masterError = e.message || String(e);
      }
    },

    /** The Ranchers Apps Plus made that are up with a public node (EC2 ones have no cluster here): what it can be put in front of. */
    async readRanchers() {
      this.ranchers = (await listRanchers(this.$store).catch(() => []))
        .filter((r) => r.kind === 'instance' && r.phase === 'ready' && r.clusterId && r.nodeIp);
      this.pick = this.pick || this.ranchers[0]?.name || '';
    },

    /** Open the backend picker, with the list read fresh: a Rancher made since the page loaded counts. */
    async startMove() {
      this.moving = true;
      await this.readRanchers();
      this.moveTo = this.moveChoices.some((r) => r.name === this.moveTo) ? this.moveTo : (this.moveChoices[0]?.name || '');
    },

    moveMaster() {
      const rancher = this.ranchers.find((r) => r.name === this.moveTo);

      if (!rancher) {
        return;
      }

      return this.masterDo('move', async() => {
        await moveRancherMaster(this.$store, rancher, (step) => {
          this.masterNote = `${ step }\u2026`;
        });
        this.moving = false;
      }, `Moved in front of ${ rancher.name }. Its first build is fetched as the pod starts, which takes a minute or two; the link has changed with it.`);
    },

    async masterDo(what, fn, note = '') {
      this.busy = `master/${ what }`;
      this.masterError = '';
      try {
        await fn();
        this.masterNote = note;
        await this.readMaster();
        if (note) {
          // The pod reads its control every 15 seconds; look again once it has.
          clearTimeout(this.masterTimer);
          this.masterTimer = setTimeout(() => {
            this.masterNote = '';
            this.readMaster();
          }, 17000);
        }
      } catch (e) {
        this.masterError = e.message || String(e);
      } finally {
        this.busy = '';
      }
    },

    installMaster() {
      const rancher = this.ranchers.find((r) => r.name === this.pick);

      return this.masterDo('install', () => installRancherMaster(this.$store, rancher), 'Installing. Its first build is fetched as the pod starts, which takes a minute or two.');
    },

    removeMaster() {
      return this.masterDo('remove', () => removeRancherMaster());
    },

    /** Hold it where it is: no more fetching, and whatever is served stays. */
    pauseMaster() {
      return this.masterDo('pause', () => controlRancherMaster(this.master.cluster, { paused: true, pin: this.master.status?.pin || '' }), 'Pausing: takes effect within 15 seconds.');
    },

    /** Back to following master: the newest kept build, and fetching each new one. */
    followMaster() {
      return this.masterDo('follow', () => controlRancherMaster(this.master.cluster, { paused: false, pin: '' }), 'Following master again: the newest build is served within 15 seconds.');
    },

    /**
     * Serve a kept build. Fetching goes on - a held build is still a reason to have the next one
     * ready - unless updates were already paused, which stays as it was.
     */
    serveBuild() {
      return this.masterDo('back', () => controlRancherMaster(this.master.cluster, { paused: !!this.master.status?.paused, pin: this.back }), `Serving ${ this.back } within 15 seconds.`);
    },

    buildLabel(b) {
      const when = b.date ? ago(b.date) : (b.fetched ? `fetched ${ ago(b.fetched) }` : '');

      return `${ b.sha }${ b.message ? ` — ${ b.message.slice(0, 70) }` : '' }${ when ? ` (${ when })` : '' }`;
    },

    async renew(tool) {
      this.busy = `${ tool.workspace }/${ tool.kind }`;

      try {
        await this.sources.renewTool(tool.workspace, tool.kind);
        await this.refresh();
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.busy = '';
      }
    },

    async stop(tool) {
      this.busy = `${ tool.workspace }/${ tool.kind }`;

      try {
        await this.sources.stopTool(tool.workspace, tool.kind);
        await this.refresh();
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.busy = '';
      }
    },
  },
};
</script>

<template>
  <Page
    title="Tools"
    lede="Shared services and on-demand tools available to workspaces."
  >
    <template #actions>
      <UiButton
        variant="link"
        size="small"
        :disabled="loading"
        @click="refresh"
      >
        Refresh
      </UiButton>
    </template>

    <UiBanner
      v-if="error"
      color="warning"
    >
      {{ error }}
    </UiBanner>

    <Box
      v-if="loading && !running.length"
      pad="5"
    >
      <UiSpinner label="Reading what is running…" />
    </Box>

    <!--
      The shared VPN into a lab. Not one of the leased tools: one connection for everybody,
      logged into by the person once a day, and asked for by a workspace with `tools vpn`.
    -->
    <!-- Not drawn before a VPN profile exists (onboarding P3, 3.9): a person who never connected one never reads the word. -->
    <Stack gap="4">
      <Section
        v-if="vpnKnown()"
        boxed
        title="VPN"
        icon="icon-lock"
        data-testid="tools-vpn"
      >
        <template #badges>
          <UiBadge
            tone="muted"
            title="One connection, and one login a day, for every workspace"
          >
            shared
          </UiBadge>
          <UiBadge
            v-if="vpn"
            :tone="vpn.phase === 'connected' ? 'done' : ((vpn.asks || []).length ? 'attention' : 'muted')"
            data-testid="tools-vpn-state"
          >
            <UiDot
              :tone="vpn.phase === 'connected' ? 'done' : ((vpn.asks || []).length ? 'attention' : 'muted')"
              size="sm"
            />
            {{ vpnPhaseWord(vpn.phase) }}
          </UiBadge>
        </template>
        <template #actions>
          <UiButton
            v-if="vpn && vpn.phase === 'connected'"
            variant="link"
            size="small"
            @click="logoutVpn"
          >
            Log out
          </UiButton>
          <UiButton
            v-else
            variant="link"
            size="small"
            data-testid="tools-vpn-login"
            @click="vpnLoginOpen = true"
          >
            Log in
          </UiButton>
        </template>
        <UiText
          as="p"
          tone="muted"
        >
          Your VPN profile on the node's network: the routes its server pushes are every pod's, so workspaces, the browsers and dev servers reach the lab with nothing to set up. It ends a session after a day; something asking for it while it is down puts a login prompt on every page. From a workspace: <UiCode>tools vpn</UiCode>.
        </UiText>
        <UiText
          as="p"
          tone="muted"
          data-testid="tools-vpn-facts"
        >
          {{ vpnFacts() }}
        </UiText>
      </Section>
      <VpnLogin
        v-if="vpnLoginOpen"
        :status="vpn || {}"
        @close="vpnLoginOpen = false"
      />

      <!--
        Name, then what is unusual about it, then the two ways to read further on the right. Per
        workspace is what every tool but two is, so only "shared" is said; what sharing costs is
        its tooltip, and for rancher-master the held note below says it when it is true.
      -->
      <Section
        v-for="tool in tools"
        :key="tool.kind"
        boxed
        :title="tool.label"
        :icon="tool.icon"
      >
        <template #badges>
          <UiBadge
            v-if="!tool.multitenant"
            tone="muted"
            :title="tool.sharing"
          >
            shared
          </UiBadge>
          <UiBadge
            v-if="tool.limit"
            :tone="tool.inUse >= tool.limit ? 'attention' : 'muted'"
            :title="`At most ${ tool.limit } workspaces can hold one at a time. Another start is refused until one is stopped or its lease ends.`"
            data-testid="dev-tools-limit"
          >
            {{ tool.inUse }} of {{ tool.limit }} in use
          </UiBadge>
          <UiBadge
            v-if="tool.kind === 'rancher-master' && masterState.label"
            :tone="masterState.tone === 'ok' ? 'done' : masterState.tone === 'held' ? 'attention' : 'muted'"
          >
            <UiDot
              :tone="masterState.tone === 'ok' ? 'done' : masterState.tone === 'held' ? 'attention' : 'muted'"
              size="sm"
            />
            {{ masterState.label }}
          </UiBadge>
        </template>
        <template #actions>
          <UiButton
            v-if="tool.openapi"
            variant="link"
            size="small"
            @click="spec = spec === tool.kind ? '' : tool.kind"
          >
            {{ spec === tool.kind ? 'Hide the API' : 'API' }}
          </UiButton>
          <UiLink
            v-if="tool.app"
            :href="appHref(tool.app)"
            :title="`Edit ${ tool.app } - the templates are the tool`"
          >
            <UiText
              size="sm"
              mono
            >
              {{ tool.app }}
            </UiText>
          </UiLink>
        </template>

        <UiText
          as="p"
          tone="muted"
        >
          {{ tool.what }}
        </UiText>

        <!--
          The one thing a person does to the shared browser. It holds the github.com session evidence
          is uploaded through, so a review that will not submit because GitHub's uploader never
          appeared is where this is needed. On Settings until 0.3.710; a tool's card is where it is.
        -->
        <Stack
          v-if="tool.kind === 'browser'"
          gap="3"
        >
          <!-- P2's A3: a shared browser that did not start during setup is said here, with Retry. -->
          <SharedBrowserState :starting="browserStarting" />
          <!-- The session as Settings says it: dev-api's /github/signin, read and watched here too (W5). -->
          <UiText
            v-if="sessionLine.text && !browserComing"
            as="p"
            tone="muted"
            data-testid="tools-github-session"
          >
            {{ sessionLine.text }}
          </UiText>
          <Row
            v-if="!browserComing"
            gap="2"
          >
            <UiButton
              v-if="sessionLine.state === 'signed-out'"
              variant="primary"
              size="small"
              data-testid="tools-github-sign-in"
              @click="signInBrowser"
            >
              Sign in
            </UiButton>
            <UiButton
              variant="secondary"
              size="small"
              data-testid="tools-open-github-browser"
              @click="openGithubBrowser"
            >
              Open the GitHub browser
            </UiButton>
          </Row>
          <!--
            A context per workspace (2026-11-19): every workspace drives its own, so its tabs are its own and
            closing the context closes them all. Idle ones close by themselves; these are the hands-on way.
          -->
          <UiText
            v-if="!browserComing"
            as="p"
            tone="muted"
          >
            A workspace's context holds its own tabs and Rancher logins. One nothing has used for {{ Math.round((browserContexts && browserContexts.idleMs || 7200000) / 3600000) }} hours closes by itself, tabs and all.
          </UiText>
          <UiBanner
            v-if="browserDown"
            color="warning"
          >
            {{ browserContexts.detail }}
          </UiBanner>
          <UiTable
            v-if="!browserComing"
            :headers="contextHeaders"
            :rows="contextRows()"
            :empty="browserContextsShown ? 'No workspace is using the browser.' : 'Reading the browser…'"
            data-testid="tools-browser-contexts"
          >
            <template #cell:workspace="{ row }">
              <UiText
                v-if="row.workspace"
                weight="semibold"
              >
                {{ row.workspace }}<UiText
                  v-if="row.agent"
                  tone="muted"
                  weight="normal"
                >
                  &nbsp;&middot;&nbsp;{{ row.agent }}
                </UiText>
              </UiText>
              <UiText
                v-else
                tone="muted"
              >
                {{ row.label }}
              </UiText>
            </template>
            <template #cell:tabs="{ row }">
              <UiText
                v-if="!row.tabs.length"
                tone="muted"
              >
                none open
              </UiText>
              <Stack
                v-else
                gap="1"
              >
                <Row
                  v-for="tab in row.tabs"
                  :key="tab.id"
                  gap="2"
                  align="center"
                >
                  <UiText
                    truncate
                    :title="tab.url"
                  >
                    {{ tab.title || tab.url || 'a blank tab' }}
                  </UiText>
                  <UiIconButton
                    v-if="!row.keepOne || row.tabs.length > 1"
                    icon="icon-close"
                    size="sm"
                    :aria-label="`Close ${ tab.title || 'the tab' }`"
                    :disabled="busy === `tab/${ tab.id }`"
                    @click="closeTab(tab)"
                  />
                </Row>
              </Stack>
            </template>
            <template #cell:used="{ row }">
              <UiText
                v-if="row.used"
                :title="closesAt(row)"
              >
                {{ ago(row.used) }}
              </UiText>
              <UiText
                v-else
                tone="muted"
              >
                &mdash;
              </UiText>
            </template>
            <template #cell:actions="{ row }">
              <UiButton
                v-if="row.workspace"
                variant="link"
                size="small"
                :disabled="busy === `context/${ row.contextKey }`"
                @click="closeContext(row)"
              >
                Close
              </UiButton>
            </template>
          </UiTable>
        </Stack>

        <!-- The OpenAPI, as written on the App. See toolMeta in lte.ts. -->
        <UiCode
          v-if="spec === tool.kind"
          block
        >
          {{ tool.openapi }}
        </UiCode>

        <!--
          rancher-master: one for everybody, so not a table of workspaces. What it serves, and the
          three things a person does to it - hold it, move it back, let it follow master again.
        -->
        <Stack
          v-if="tool.kind === 'rancher-master'"
          gap="4"
        >
          <UiBanner
            v-if="masterError"
            color="error"
          >
            {{ masterError }}
          </UiBanner>

          <template v-if="master && master.installed">
            <!--
              Three facts, a label each: where to open it, what it serves, and what it is in front
              of. master's own head is only news when it is ahead of what is served, so it is a
              clause on Serving rather than a row of its own.
            -->
            <UiFacts
              boxed
              :rows="[{ k: 'Link' }, { k: 'Serving' }, { k: 'Backend' }]"
            >
              <template #value:Link>
                <UiLink
                  :href="master.url"
                  external
                >
                  {{ master.url }}
                </UiLink>
              </template>

              <template #value:Serving>
                <UiText
                  v-if="!master.status"
                  tone="muted"
                >
                  {{ master.detail }}
                </UiText>
                <UiText
                  v-else-if="!master.status.current"
                  tone="muted"
                >
                  nothing yet: the first build is being fetched
                </UiText>
                <Row
                  v-else
                  gap="2"
                  wrap
                  align="center"
                >
                  <UiLink
                    :href="masterCommitUrl(master.status.current)"
                    external
                  >
                    <UiText
                      size="sm"
                      mono
                    >
                      {{ master.status.current }}
                    </UiText>
                  </UiLink>
                  <UiText>{{ masterServing ? masterServing.message : '' }}</UiText>
                  <UiText
                    v-if="masterBehind"
                    tone="muted"
                  >
                    &middot; master is at
                    <UiLink
                      :href="masterCommitUrl(master.status.head)"
                      external
                    >
                      <UiText
                        size="sm"
                        mono
                      >
                        {{ master.status.head.slice(0, 7) }}
                      </UiText>
                    </UiLink>{{ master.status.paused || master.status.pin ? '' : ', its build lands about 15 minutes after the push' }}
                  </UiText>
                </Row>
              </template>

              <template #value:Backend>
                <Row
                  v-if="!moving"
                  gap="2"
                  wrap
                  align="center"
                >
                  <UiLink
                    v-if="master.rancherUrl"
                    :href="master.rancherUrl"
                    external
                  >
                    {{ master.rancher }}
                  </UiLink>
                  <UiText v-else>
                    {{ master.rancher }}
                  </UiText>
                  <UiButton
                    variant="link"
                    size="small"
                    :disabled="!!busy"
                    @click="startMove"
                  >
                    Change
                  </UiButton>
                </Row>
                <Stack
                  v-else
                  gap="2"
                >
                  <Row
                    gap="2"
                    wrap
                    align="center"
                  >
                    <template v-if="moveChoices.length">
                      <LabeledSelect
                        v-model:value="moveTo"
                        label="The Rancher to put master in front of instead"
                        :options="moveChoices.map((r) => r.name)"
                        :clearable="false"
                        :disabled="!!busy"
                      />
                      <UiButton
                        size="small"
                        variant="primary"
                        :disabled="!!busy || !moveTo"
                        @click="moveMaster"
                      >
                        <UiSpinner
                          v-if="busy === 'master/move'"
                          size="sm"
                        />
                        Move it there
                      </UiButton>
                    </template>
                    <UiText
                      v-else
                      tone="muted"
                    >
                      No other Rancher that Apps Plus made is up with a public node.
                    </UiText>
                    <UiButton
                      variant="link"
                      size="small"
                      :disabled="!!busy"
                      @click="moving = false"
                    >
                      Cancel
                    </UiButton>
                  </Row>
                  <UiText
                    v-if="moveChoices.length"
                    size="sm"
                    tone="muted"
                  >
                    It is reinstalled on that Rancher's cluster, so the link changes, kept builds stay behind and it goes back to following master.
                  </UiText>
                </Stack>
              </template>
            </UiFacts>

            <UiText
              v-if="master.status && master.status.error"
              as="p"
              tone="error"
            >
              {{ master.status.error }}
            </UiText>

            <!--
              The one thing the old banner was for, said when it is true: a hold is everybody's.
            -->
            <UiBanner
              v-if="master.status && (master.status.paused || master.status.pin)"
              color="warning"
              label="Held for every workspace. Put it back to following master when you are done."
            />

            <Row
              v-if="master.status"
              gap="2"
              wrap
              align="center"
            >
              <UiButton
                v-if="master.status.paused || master.status.pin"
                size="small"
                variant="secondary"
                :disabled="!!busy"
                @click="followMaster"
              >
                {{ master.status.pin ? 'Follow master again' : 'Resume updates' }}
              </UiButton>
              <UiButton
                v-if="!master.status.paused"
                size="small"
                variant="secondary"
                :disabled="!!busy"
                @click="pauseMaster"
              >
                Pause updates
              </UiButton>

              <!-- Only once there is something to go back to: one kept build is the one served. -->
              <Row
                v-if="(master.status.builds || []).length > 1"
                gap="2"
                wrap
                align="center"
              >
                <LabeledSelect
                  v-model:value="back"
                  label="An earlier build to serve"
                  :options="(master.status.builds || []).map((b) => ({ value: b.sha, label: `${ buildLabel(b) }${ b.sha === master.status.current ? ' · serving' : '' }` }))"
                  option-label="label"
                  option-key="value"
                  :reduce="(entry) => entry.value"
                  :clearable="false"
                  :disabled="!!busy"
                />
                <UiButton
                  size="small"
                  variant="secondary"
                  :disabled="!!busy || !back || back === master.status.current"
                  @click="serveBuild"
                >
                  Serve this build
                </UiButton>
              </Row>

              <UiText
                size="sm"
                tone="muted"
              >
                Checked {{ master.status.checked ? ago(master.status.checked) : '' }} &middot; {{ (master.status.builds || []).length }} {{ (master.status.builds || []).length === 1 ? 'build' : 'builds' }} kept
              </UiText>

              <Spacer />

              <UiButton
                variant="link"
                size="small"
                :disabled="!!busy"
                @click="removeMaster"
              >
                Remove
              </UiButton>
            </Row>
          </template>

          <template v-else-if="master">
            <UiText
              as="p"
              size="sm"
              tone="muted"
            >
              Not installed. It runs in front of a Rancher that Apps Plus made, one with a public node, so its link opens from anywhere.
            </UiText>
            <Row
              v-if="ranchers.length"
              gap="2"
              wrap
              align="center"
            >
              <LabeledSelect
                v-model:value="pick"
                label="The Rancher to put master in front of"
                :options="ranchers.map((r) => r.name)"
                :clearable="false"
              />
              <UiButton
                size="small"
                variant="primary"
                :disabled="!!busy || !pick"
                @click="installMaster"
              >
                Install
              </UiButton>
            </Row>
            <UiText
              v-else
              as="p"
              size="sm"
              tone="muted"
            >
              None is up yet. Make one in Apps Plus from its rancher-single App, then pick it here.
            </UiText>
          </template>

          <UiText
            v-if="masterNote"
            as="p"
            size="sm"
            tone="muted"
          >
            {{ masterNote }}
          </UiText>
        </Stack>

        <!-- The shared Chromium is always up and has no rows to show; saying "none running" of it is wrong. -->
        <UiText
          v-else-if="!tool.instances.length && tool.multitenant"
          as="p"
          size="sm"
          tone="muted"
        >
          None running &middot; <UiCode>tools start {{ tool.kind }}</UiCode>
        </UiText>

        <UiTable
          v-else-if="tool.instances.length"
          :headers="tool.headers"
          :rows="tool.instances"
        >
          <template #cell:workspace="{ row }">
            <UiText weight="semibold">
              {{ row.workspace }}
            </UiText>
          </template>
          <template #cell:where="{ row }">
            <Row
              gap="2"
              align="center"
              wrap
            >
              <UiLink
                v-if="toolHref(row)"
                :href="toolHref(row)"
                external
              >
                open
              </UiLink>
              <UiCode v-if="row.namespace">
                {{ row.namespace }}
              </UiCode>
            </Row>
          </template>
          <template #cell:lease="{ row }">
            <UiText
              v-if="row.expires"
              :title="row.expires"
            >
              {{ ago(row.expires) }}
            </UiText>
            <UiText
              v-else
              tone="muted"
            >
              &mdash;
            </UiText>
          </template>
          <template #cell:state="{ row }">
            <UiText v-if="row.removing">
              removing
            </UiText>
            <UiText v-else-if="row.ready">
              ready
            </UiText>
            <UiText v-else>
              {{ row.detail || 'starting' }}
            </UiText>
          </template>
          <!--
            A shared tool has no lease of its own and nothing to stop: a shared instance gets no
            buttons, and a tool that is only ever shared gets no column (see `headers`).
          -->
          <template #cell:actions="{ row }">
            <Row
              v-if="!row.shared"
              gap="2"
              justify="end"
            >
              <UiButton
                variant="link"
                size="small"
                :disabled="busy === row.workspace + '/' + row.kind"
                @click="renew(row)"
              >
                Renew
              </UiButton>
              <UiButton
                variant="link"
                size="small"
                :disabled="busy === row.workspace + '/' + row.kind"
                @click="stop(row)"
              >
                Stop
              </UiButton>
            </Row>
          </template>
        </UiTable>
      </Section>

      <!--
        The workspace, which is what the tools above attach to rather than one of them.
        Listed here because it is now as disposable as they are - an agent can take one and give
        it back - and because somebody reading this page to find out what can be asked for should
        not have to know that one of the answers lives somewhere else.
      -->
      <Section
        boxed
        :title="WORKSPACE_TOOL.label"
        icon="icon-folder"
      >
        <template #actions>
          <UiButton
            variant="link"
            size="small"
            @click="spec = spec === 'workspace' ? '' : 'workspace'"
          >
            {{ spec === 'workspace' ? 'Hide the API' : 'API' }}
          </UiButton>
        </template>

        <UiText
          as="p"
          tone="muted"
        >
          {{ WORKSPACE_TOOL.what }}
        </UiText>

        <UiCode
          v-if="spec === 'workspace'"
          block
        >
          {{ WORKSPACE_TOOL.openapi }}
        </UiCode>
      </Section>
    </Stack>
  </Page>
</template>
