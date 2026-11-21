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
import { Banner } from '@components/Banner';
import Page from '../design/Page.vue';
import Section from '../design/Section.vue';
import Stack from '../design/Stack.vue';
import DevTable from '../components/ui/DevTable.vue';
import Facts from '../components/ui/Facts.vue';
import { RcButton } from '@components/RcButton';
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
import { globalBrowserUrl } from '../api';
import VpnLogin from '../components/VpnLogin.vue';
import { BROWSER_CONTEXTS_PATH, browserContextClose, browserTabClose } from '../browser-contexts';
import { watch as watchApi } from '../events';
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
    Banner, RcButton, Page, Section, Stack, DevTable, Facts, VpnLogin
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
      /** The shared browser's contexts, watched: dev-api's /browser/contexts. */
      browserContexts:     null,
      stopBrowserContexts: null,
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

  mounted() {
    this.refresh();
    this.stopVpn = watchApi(VPN_PATH, (value) => {
      this.vpn = value || null;
    }, { every: 5000 });
    this.stopBrowserContexts = watchApi(BROWSER_CONTEXTS_PATH, (value) => {
      this.browserContexts = value || null;
    }, { every: 15000 });
  },

  beforeUnmount() {
    clearTimeout(this.masterTimer);
    this.stopVpn?.();
    this.stopBrowserContexts?.();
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
      const b = this.browserContexts;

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
        return `Not set up: ${ v.missing.join(', ') } go in Settings → VPN.`;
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

    /** The sidebar's Ranchers that are up with a public node: what it can be put in front of. */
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
    lede="What can be attached to a piece of work, and what is attached now."
  >
    <template #actions>
      <RcButton
        variant="link"
        size="small"
        :disabled="loading"
        @click="refresh"
      >
        Refresh
      </RcButton>
    </template>

    <Banner
      v-if="error"
      color="warning"
    >
      {{ error }}
    </Banner>

    <div
      v-if="loading && !running.length"
      class="dev-tools__loading"
    >
      <i class="icon icon-spinner icon-spin" />
      <span>Reading what is running&hellip;</span>
    </div>

    <!--
      The shared VPN into the ECM lab. Not one of the leased tools: one connection for everybody,
      logged into by the person once a day, and asked for by a workspace with `tools vpn`.
    -->
    <Stack gap="4">
      <Section
        boxed
        title="VPN"
        icon="icon-lock"
        data-testid="tools-vpn"
      >
        <template #badges>
          <span
            class="dev-tools__tenancy"
            title="One connection, and one login a day, for every workspace"
          >shared</span>
          <span
            v-if="vpn"
            class="dev-tools__state"
            :class="{ 'dev-tools__state--ok': vpn.phase === 'connected', 'dev-tools__state--held': vpn.phase !== 'connected' && (vpn.asks || []).length }"
            data-testid="tools-vpn-state"
          >{{ vpnPhaseWord(vpn.phase) }}</span>
        </template>
        <template #actions>
          <RcButton
            v-if="vpn && vpn.phase === 'connected'"
            variant="link"
            size="small"
            @click="logoutVpn"
          >
            Log out
          </RcButton>
          <RcButton
            v-else
            variant="link"
            size="small"
            data-testid="tools-vpn-login"
            @click="vpnLoginOpen = true"
          >
            Log in
          </RcButton>
        </template>
        <p class="dev-tools__what">
          SUSE's InfraVPN on the node's network: its routes (10.0.0.0/8, the ECM lab's Harvesters among them) are every pod's, so workspaces, the browsers and dev servers reach them with nothing to set up. It ends a session after a day; something asking for it while it is down puts a login prompt on every page. From a workspace: <code>tools vpn</code>.
        </p>
        <p
          class="dev-tools__what"
          data-testid="tools-vpn-facts"
        >
          {{ vpnFacts() }}
        </p>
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
          <span
            v-if="!tool.multitenant"
            class="dev-tools__tenancy"
            :title="tool.sharing"
          >shared</span>
          <span
            v-if="tool.limit"
            class="dev-tools__tenancy dev-tools__limit"
            :class="{ 'dev-tools__limit--full': tool.inUse >= tool.limit }"
            :title="`At most ${ tool.limit } workspaces can hold one at a time. Another start is refused until one is stopped or its lease ends.`"
            data-testid="dev-tools-limit"
          >{{ tool.inUse }} of {{ tool.limit }} in use</span>
          <span
            v-if="tool.kind === 'rancher-master' && masterState.label"
            class="dev-tools__state"
            :class="`dev-tools__state--${ masterState.tone }`"
          >{{ masterState.label }}</span>
        </template>
        <template #actions>
          <RcButton
            v-if="tool.openapi"
            variant="link"
            size="small"
            @click="spec = spec === tool.kind ? '' : tool.kind"
          >
            {{ spec === tool.kind ? 'Hide the API' : 'API' }}
          </RcButton>
          <a
            v-if="tool.app"
            :href="appHref(tool.app)"
            class="dev-tools__app"
            :title="`Edit ${ tool.app } - the templates are the tool`"
          >{{ tool.app }}</a>
        </template>

        <p class="dev-tools__what">{{ tool.what }}</p>

        <!--
          The one thing a person does to the shared browser. It holds the github.com session evidence
          is uploaded through, so a review that will not submit because GitHub's uploader never
          appeared is where this is needed. On Settings until 0.3.710; a tool's card is where it is.
        -->
        <div
          v-if="tool.kind === 'browser'"
          class="dev-tools__browser"
        >
          <p class="dev-tools__what">
            Signed in to GitHub as you: evidence attached to a review - a screenshot, a recording - is uploaded through its session. When an agent finds it signed out, every Dev page asks you for your GitHub sign-in and makes it for you; open it here only for a sign-in that needs a security key.
          </p>
          <RcButton
            variant="secondary"
            size="small"
            data-testid="tools-open-github-browser"
            @click="openGithubBrowser"
          >
            Open the GitHub browser
          </RcButton>
          <!--
            A context per workspace (2026-11-19): every workspace drives its own, so its tabs are its own and
            closing the context closes them all. Idle ones close by themselves; these are the hands-on way.
          -->
          <p class="dev-tools__what">
            A workspace's context holds its own tabs and Rancher logins. One nothing has used for {{ Math.round((browserContexts && browserContexts.idleMs || 7200000) / 3600000) }} hours closes by itself, tabs and all.
          </p>
          <Banner
            v-if="browserContexts && !browserContexts.reachable"
            color="warning"
          >
            {{ browserContexts.detail }}
          </Banner>
          <DevTable
            class="dev-tools__contexts"
            :headers="contextHeaders"
            :rows="contextRows()"
            :empty="browserContexts ? 'No workspace is using the browser.' : 'Reading the browser…'"
            data-testid="tools-browser-contexts"
          >
            <template #cell:workspace="{ row }">
              <span
                v-if="row.workspace"
                class="dev-tools__ws"
              >{{ row.workspace }}<span
                v-if="row.agent"
                class="text-muted"
              > · {{ row.agent }}</span></span>
              <span
                v-else
                class="text-muted"
              >{{ row.label }}</span>
            </template>
            <template #cell:tabs="{ row }">
              <span
                v-if="!row.tabs.length"
                class="text-muted"
              >none open</span>
              <ul
                v-else
                class="dev-tools__tabs"
              >
                <li
                  v-for="tab in row.tabs"
                  :key="tab.id"
                >
                  <span
                    class="dev-tools__tab"
                    :title="tab.url"
                  >{{ tab.title || tab.url || 'a blank tab' }}</span>
                  <button
                    v-if="!row.keepOne || row.tabs.length > 1"
                    type="button"
                    class="dev-tools__tab-close"
                    :aria-label="`Close ${ tab.title || 'the tab' }`"
                    :disabled="busy === `tab/${ tab.id }`"
                    @click="closeTab(tab)"
                  >
                    <i class="icon icon-close" />
                  </button>
                </li>
              </ul>
            </template>
            <template #cell:used="{ row }">
              <span
                v-if="row.used"
                :title="closesAt(row)"
              >{{ ago(row.used) }}</span>
              <span
                v-else
                class="text-muted"
              >&mdash;</span>
            </template>
            <template #cell:actions="{ row }">
              <RcButton
                v-if="row.workspace"
                variant="link"
                size="small"
                :disabled="busy === `context/${ row.contextKey }`"
                @click="closeContext(row)"
              >
                Close
              </RcButton>
            </template>
          </DevTable>
        </div>

        <!-- The OpenAPI, as written on the App. See toolMeta in lte.ts. -->
        <pre
          v-if="spec === tool.kind"
          class="dev-tools__spec"
        >{{ tool.openapi }}</pre>

        <!--
          rancher-master: one for everybody, so not a table of workspaces. What it serves, and the
          three things a person does to it - hold it, move it back, let it follow master again.
        -->
        <div
          v-if="tool.kind === 'rancher-master'"
          class="dev-tools__master"
        >
          <Banner
            v-if="masterError"
            color="error"
          >
            {{ masterError }}
          </Banner>

          <template v-if="master && master.installed">
            <!--
              Three facts, a label each: where to open it, what it serves, and what it is in front
              of. master's own head is only news when it is ahead of what is served, so it is a
              clause on Serving rather than a row of its own.
            -->
            <Facts
              boxed
              class="dev-tools__master-facts"
            >
              <dt>Link</dt>
              <dd>
                <a
                  :href="master.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="dev-tools__master-url"
                >{{ master.url }}</a>
              </dd>

              <dt>Serving</dt>
              <dd v-if="!master.status">
                <span class="text-muted">{{ master.detail }}</span>
              </dd>
              <dd v-else-if="!master.status.current">
                <span class="text-muted">nothing yet: the first build is being fetched</span>
              </dd>
              <dd v-else>
                <a
                  :href="masterCommitUrl(master.status.current)"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="dev-tools__sha"
                >{{ master.status.current }}</a>
                <span class="dev-tools__msg">{{ masterServing ? masterServing.message : '' }}</span>
                <span
                  v-if="masterBehind"
                  class="text-muted"
                >· master is at
                  <a
                    :href="masterCommitUrl(master.status.head)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="dev-tools__sha"
                  >{{ master.status.head.slice(0, 7) }}</a>{{ master.status.paused || master.status.pin ? '' : ', its build lands about 15 minutes after the push' }}</span>
              </dd>

              <dt>Backend</dt>
              <dd v-if="!moving">
                <a
                  v-if="master.rancherUrl"
                  :href="master.rancherUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                >{{ master.rancher }}</a>
                <span v-else>{{ master.rancher }}</span>
                <RcButton
                  variant="link"
                  size="small"
                  :disabled="!!busy"
                  @click="startMove"
                >
                  Change
                </RcButton>
              </dd>
              <dd
                v-else
                class="dev-tools__move"
              >
                <template v-if="moveChoices.length">
                  <select
                    v-model="moveTo"
                    aria-label="The Rancher to put master in front of instead"
                    :disabled="!!busy"
                  >
                    <option
                      v-for="r in moveChoices"
                      :key="r.name"
                      :value="r.name"
                    >{{ r.name }}</option>
                  </select>
                  <RcButton
                    size="small"
                    variant="primary"
                    :disabled="!!busy || !moveTo"
                    @click="moveMaster"
                  >
                    <i
                      v-if="busy === 'master/move'"
                      class="icon icon-spinner icon-spin"
                    />
                    Move it there
                  </RcButton>
                </template>
                <span
                  v-else
                  class="text-muted"
                >No other Rancher in the sidebar is up with a public node.</span>
                <RcButton
                  variant="link"
                  size="small"
                  :disabled="!!busy"
                  @click="moving = false"
                >
                  Cancel
                </RcButton>
                <span
                  v-if="moveChoices.length"
                  class="dev-tools__move-note text-muted"
                >It is reinstalled on that Rancher's cluster, so the link changes, kept builds stay behind and it goes back to following master.</span>
              </dd>
            </Facts>

            <p
              v-if="master.status && master.status.error"
              class="dev-tools__master-error"
            >{{ master.status.error }}</p>

            <!--
              The one thing the old banner was for, said when it is true: a hold is everybody's.
            -->
            <p
              v-if="master.status && (master.status.paused || master.status.pin)"
              class="dev-tools__held"
            >
              Held for every workspace. Put it back to following master when you are done.
            </p>

            <div
              v-if="master.status"
              class="dev-tools__master-actions"
            >
              <RcButton
                v-if="master.status.paused || master.status.pin"
                size="small"
                variant="secondary"
                :disabled="!!busy"
                @click="followMaster"
              >
                {{ master.status.pin ? 'Follow master again' : 'Resume updates' }}
              </RcButton>
              <RcButton
                v-if="!master.status.paused"
                size="small"
                variant="secondary"
                :disabled="!!busy"
                @click="pauseMaster"
              >
                Pause updates
              </RcButton>

              <!-- Only once there is something to go back to: one kept build is the one served. -->
              <span
                v-if="(master.status.builds || []).length > 1"
                class="dev-tools__master-back"
              >
                <select
                  v-model="back"
                  aria-label="An earlier build to serve"
                  title="Only builds this tool has fetched: master's build is published at one address and replaced by each push, so the history starts when it was installed."
                  :disabled="!!busy"
                >
                  <option
                    v-for="b in master.status.builds"
                    :key="b.sha"
                    :value="b.sha"
                  >{{ buildLabel(b) }}{{ b.sha === master.status.current ? ' · serving' : '' }}</option>
                </select>
                <RcButton
                  size="small"
                  variant="secondary"
                  :disabled="!!busy || !back || back === master.status.current"
                  @click="serveBuild"
                >
                  Serve this build
                </RcButton>
              </span>

              <span class="dev-tools__checked text-muted">
                Checked {{ master.status.checked ? ago(master.status.checked) : '' }} · {{ (master.status.builds || []).length }} {{ (master.status.builds || []).length === 1 ? 'build' : 'builds' }} kept
              </span>

              <RcButton
                variant="link"
                size="small"
                class="dev-tools__master-remove"
                :disabled="!!busy"
                @click="removeMaster"
              >
                Remove
              </RcButton>
            </div>
          </template>

          <template v-else-if="master">
            <p class="text-muted dev-tools__none">
              Not installed. It goes in front of a Rancher of the sidebar's, which needs a public node for the link to open from anywhere.
            </p>
            <div
              v-if="ranchers.length"
              class="dev-tools__master-actions"
            >
              <select
                v-model="pick"
                aria-label="The Rancher to put master in front of"
              >
                <option
                  v-for="r in ranchers"
                  :key="r.name"
                  :value="r.name"
                >{{ r.name }}</option>
              </select>
              <RcButton
                size="small"
                :disabled="!!busy || !pick"
                @click="installMaster"
              >
                Install
              </RcButton>
            </div>
            <p
              v-else
              class="text-muted dev-tools__none"
            >No Rancher in the sidebar is up with a public node. Make one there first.</p>
          </template>

          <p
            v-if="masterNote"
            class="text-muted dev-tools__none"
          >{{ masterNote }}</p>
        </div>

        <!-- The shared Chromium is always up and has no rows to show; saying "none running" of it is wrong. -->
        <p
          v-else-if="!tool.instances.length && tool.multitenant"
          class="dev-tools__none"
        >None running &middot; <code>tools start {{ tool.kind }}</code></p>

        <DevTable
          v-else-if="tool.instances.length"
          class="dev-tools__leases"
          :headers="tool.headers"
          :rows="tool.instances"
        >
          <template #cell:workspace="{ row }">
            <span class="dev-tools__ws">{{ row.workspace }}</span>
          </template>
          <template #cell:where="{ row }">
            <a
              v-if="toolHref(row)"
              :href="toolHref(row)"
              target="_blank"
              rel="noopener noreferrer"
            >open</a>
            <code
              v-if="row.namespace"
              class="dev-tools__ns"
            >{{ row.namespace }}</code>
          </template>
          <template #cell:lease="{ row }">
            <span
              v-if="row.expires"
              :title="row.expires"
            >{{ ago(row.expires) }}</span>
            <span
              v-else
              class="text-muted"
            >&mdash;</span>
          </template>
          <template #cell:state="{ row }">
            <span v-if="row.removing">removing</span>
            <span v-else-if="row.ready">ready</span>
            <span v-else>{{ row.detail || 'starting' }}</span>
          </template>
          <!--
            A shared tool has no lease of its own and nothing to stop: a shared instance gets no
            buttons, and a tool that is only ever shared gets no column (see `headers`).
          -->
          <template #cell:actions="{ row }">
            <div
              v-if="!row.shared"
              class="dev-tools__row-actions"
            >
              <RcButton
                variant="link"
                size="small"
                :disabled="busy === row.workspace + '/' + row.kind"
                @click="renew(row)"
              >
                Renew
              </RcButton>
              <RcButton
                variant="link"
                size="small"
                :disabled="busy === row.workspace + '/' + row.kind"
                @click="stop(row)"
              >
                Stop
              </RcButton>
            </div>
          </template>
        </DevTable>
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
          <RcButton
            variant="link"
            size="small"
            @click="spec = spec === 'workspace' ? '' : 'workspace'"
          >
            {{ spec === 'workspace' ? 'Hide the API' : 'API' }}
          </RcButton>
        </template>

        <p class="dev-tools__what">{{ WORKSPACE_TOOL.what }}</p>

        <pre
          v-if="spec === 'workspace'"
          class="dev-tools__spec"
        >{{ WORKSPACE_TOOL.openapi }}</pre>
      </Section>
    </Stack>
  </Page>
</template>

<style lang="scss" scoped>
.dev-tools__loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px 0;
  color: var(--muted);
}

/* A fact about the tool, not a warning: amber is kept for a shared tool somebody is holding
   (rancher-master's state pill), which is the moment sharing costs anybody anything. */
.dev-tools__tenancy {
  padding:       0 8px;
  border:        1px solid var(--border);
  border-radius: var(--r-md);
  color:         var(--muted);
  font-size:     11px;
  line-height:   18px;
  cursor:        help;
}

.dev-tools__limit--full {
  border-color: var(--warning);
  color:        var(--warning);
}

.dev-tools__app { font-family: monospace; font-size: 12px; }

.dev-tools__what { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.45; }

.dev-tools__none { margin: 0; color: var(--muted); font-size: 12px; }

.dev-tools__spec {
  margin: 0;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: var(--dev-r-ctl);
  background: var(--default);
  font-size: 11px;
  overflow: auto;
  max-height: 260px;
}

.dev-tools__ws { font-weight: 600; }

.dev-tools__ns { margin-left: 8px; color: var(--muted); }

.dev-tools__master {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-4);
  font-size:      13px;

  > * { margin: 0; }
}

/* Where it stands, as a pill: green while it follows master, amber while somebody holds it. */
.dev-tools__browser {
  display:        flex;
  flex-direction: column;
  align-items:    flex-start;
  gap:            var(--dev-space-3);
}

.dev-tools__contexts { align-self: stretch; }

.dev-tools__tabs {
  display:        flex;
  flex-direction: column;
  gap:            2px;
  margin:         0;
  padding:        0;
  list-style:     none;

  li {
    display:     flex;
    align-items: center;
    gap:         6px;
    min-width:   0;
  }
}

.dev-tools__tab {
  overflow:      hidden;
  text-overflow: ellipsis;
  white-space:   nowrap;
  max-width:     420px;
}

.dev-tools__tab-close {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  flex:            0 0 auto;
  width:           20px;
  height:          20px;
  padding:         0;
  border:          0;
  border-radius:   var(--r-sm);
  background:      transparent;
  color:           var(--muted);
  cursor:          pointer;

  &:hover, &:focus-visible { color: var(--body-text); background: var(--default); }
  &:disabled { opacity: 0.5; cursor: default; }
  .icon { font-size: 12px; }
}

.dev-tools__state {
  display:       inline-flex;
  align-items:   center;
  gap:           6px;
  padding:       0 8px;
  border-radius: var(--r-md);
  font-size:     11px;
  line-height:   18px;
  background:    var(--default);
  color:         var(--muted);

  &::before {
    content:       '';
    width:         6px;
    height:        6px;
    border-radius: 50%;
    background:    currentColor;
  }
}

.dev-tools__state--ok   { background: var(--success-banner-bg); color: var(--success); }
.dev-tools__state--held { background: var(--warning-banner-bg); color: var(--warning); }

/* A value here is a link with a button or a clause beside it, so each one lays out as a row. */
.dev-tools__master-facts dd {
  display:     flex;
  flex-wrap:   wrap;
  gap:         4px 8px;
  align-items: center;
}

.dev-tools__master-url { overflow-wrap: anywhere; }

.dev-tools__sha {
  font-family: monospace;
  font-size:   12px;
}

.dev-tools__msg { min-width: 0; }

.dev-tools__move {
  select { min-width: 0; max-width: 240px; }
}

.dev-tools__move-note { flex-basis: 100%; font-size: 12px; }

.dev-tools__master-error { color: var(--error); }

.dev-tools__held {
  padding:       6px 10px;
  border-left:   3px solid var(--warning);
  border-radius: var(--dev-r-ctl);
  background:    var(--warning-banner-bg);
  color:         var(--body-text);
}

.dev-tools__master-actions {
  display:     flex;
  flex-wrap:   wrap;
  gap:         8px;
  align-items: center;

  select { max-width: 100%; }
}

.dev-tools__master-back {
  display:     inline-flex;
  flex-wrap:   wrap;
  gap:         6px;
  align-items: center;
  min-width:   0;

  select { min-width: 0; max-width: 360px; }
}

.dev-tools__checked { font-size: 12px; }

.dev-tools__master-remove { margin-left: auto; }

.dev-tools__row-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
}

@media (max-width: 760px) {
  .dev-tools__tab {
    flex:      1 1 auto;
    min-width: 0;
    max-width: none;
  }

  /* Browser contexts table: td:nth-child(2) holds tabs with inline close buttons, not a row actions bar. */
  .dev-tools__contexts :deep(table.sortable-table tbody td:nth-child(1)) {
    flex:    1 1 100%;
    padding: 0 0 2px !important;
  }

  .dev-tools__contexts :deep(table.sortable-table tbody td:nth-child(2)) {
    flex:           1 1 100% !important;
    flex-direction: column;
    align-items:    stretch;
    gap:            4px;
    margin-top:     0;
    padding:        4px 0 !important;
    border-top:     0 !important;
  }

  .dev-tools__contexts :deep(table.sortable-table tbody td:nth-child(2))::before {
    content: attr(data-title) !important;
    flex:    0 0 auto !important;
  }

  .dev-tools__contexts :deep(table.sortable-table tbody td:nth-child(2) > .dev-tools__tabs) {
    display:        flex;
    flex-direction: column;
    flex-wrap:      nowrap;
    gap:            4px;
    width:          100%;
  }

  .dev-tools__contexts :deep(table.sortable-table tbody td:nth-child(2) .dev-tools__tab-close) {
    flex:       0 0 auto !important;
    width:      32px !important;
    height:     32px !important;
    min-width:  32px !important;
    min-height: 32px !important;
  }

  .dev-tools__contexts :deep(table.sortable-table tbody td:nth-child(3)) {
    flex: 1 1 100%;
  }

  .dev-tools__contexts :deep(table.sortable-table tbody td:nth-child(3))::before {
    content: attr(data-title) !important;
    flex:    0 0 auto !important;
  }

  /* Running tool leases table: keep Workspace on top, Where compact, and restore the Lease label. */
  .dev-tools__leases :deep(table.sortable-table tbody td:nth-child(1)) {
    flex:    1 1 100%;
    padding: 0 0 2px !important;
  }

  .dev-tools__leases :deep(table.sortable-table tbody td:nth-child(2)) {
    flex:        1 1 100%;
    flex-wrap:   wrap;
    align-items: center;
  }

  .dev-tools__leases :deep(table.sortable-table tbody td:nth-child(2) a) {
    min-height: 0 !important;
  }

  .dev-tools__leases :deep(table.sortable-table tbody td:nth-child(3)) {
    flex: 0 1 auto;
  }

  .dev-tools__leases :deep(table.sortable-table tbody td:nth-child(3))::before {
    content: attr(data-title) !important;
    flex:    0 0 auto !important;
  }

  .dev-tools__ns {
    margin-left:   0;
    overflow-wrap: anywhere;
  }

  .dev-tools__move select,
  .dev-tools__master-back select,
  .dev-tools__master-actions select {
    width:     100%;
    max-width: 100%;
  }

  .dev-tools__master-back {
    display: flex;
    width:   100%;
  }

  .dev-tools__master-remove {
    margin-left: 0;
  }

  .dev-tools__row-actions {
    justify-content: flex-start;
    flex-wrap:       wrap;
  }
}
</style>
