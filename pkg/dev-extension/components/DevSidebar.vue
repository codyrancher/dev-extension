<script>
// The product's navigation: templates as sections, workspaces as rows.
//
// It is not Rancher's product nav, because that nav cannot draw these rows: it builds each
// entry's label itself through `escapeHtml` and its entries have no icon field, so a state dot
// is impossible, and it has no per-row slot, so a delete control is impossible. Both are on
// every row of the thing this is a port of.
//
// The rows themselves are DevList, which is also the conversation list inside a workspace. What
// is left here is what is particular to the nav: which sections there are, what a row links to,
// and the strip of everything that is not a workspace along the foot.
import { everyWhileShown } from '../read-pacing.mjs';
import {
  listAllWorkspaces, takeRegistrar, registrarAsOf, registrarWhy, deleteWorkspace, listClusters, readableBytes, refreshWorkspaceApis,
  runHousekeepingFallback
} from '../api';
import {
  listApps, reconcileUnrendered, releaseTerminating, ensureDefaultApp, workspaceInstance, RANCHER_SHARE_APP
} from '../apps';
import { ROLES, roleOf } from '../workspace-roles.mjs';
import { identityOf } from '../workspace-identity.mjs';
import { openCreateWorkspace } from '../create-workspace';
import {
  LEGACY_WORKSPACE_APPS, LABEL_CLUSTER, APP_INSTANCE
} from '../config/constants';
import { readPrefs } from '../prefs';
import {
  listRanchers, setDefaultRancher, createRancherInstance, deleteRancherInstance, nextRancherName, rancherAddress, ensureRancherHosts, RANCHER_STEPS,
  RANCHER_REGISTRIES, rancherVersionsFor
} from '../ranchers';
import { watchSetups, handRancherToken } from '../workspace-service';
import {
  workspaceStatuses, agentLabel, statusLine, stageName, attentionTone, attentionReason, workspaceTitle, knownStatus, unread, loadSeen, attentionRank
} from '../workspace-status';
import { ensureCertControllers } from '../certs';
import DevList from './DevList.vue';
import ToolMark from './ToolMark.vue';
import StrataMark from './StrataMark.vue';
import ChatMark from './ChatMark.vue';
import DevDialog from './DevDialog.vue';
import DevModal from './DevModal.vue';
import { readKept, writeKept } from '../page-memory.mjs';
import { DEFAULT_RANCHER_VERSION } from '../apps-rancher';
import NavRow from './NavRow.vue';
import NavHead from './NavHead.vue';
import HoverCard from './HoverCard.vue';
import hoverCard from './hover-card';
import RancherPicker from './RancherPicker.vue';
import ClaudeLogo from './ClaudeLogo.vue';
import { isAdminUser } from '@shell/store/type-map';
import Stack from '../design/Stack.vue';
// `this.narrow`: how long a row's label may be is a decision, not a style. See rowLabel.
import { NarrowMixin } from '../design/narrow';
import Row from '../design/Row.vue';
import { note } from '../dev-log.mjs';
import { watch } from '../events';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE, WORKSPACES_ROUTE,
  MY_WORK_ROUTE, TOOLS_ROUTE, SETTINGS_ROUTE, AGENTS_ROUTE, STRATA_ROUTE
} from '../config/constants';

const REFRESH_MS = 5000;

/*
 * How often the column reads everything regardless.
 *
 * The workspace list arrives on the event socket, so the five-second timer that used to drive
 * this whole refresh is gone. What is left on a clock is the rest of what the column draws -
 * the clusters, the Apps, the Ranchers, the preferences - which are read through the user's own
 * session from the Rancher store and are not the socket's to push. A minute is the right
 * cadence for a list of Apps; five seconds never was.
 */
const SWEEP_MS = 60_000;



/** The node's IP out of `<name>.dev-extension.<ip>.sslip.io`, or ''. */
function nodeIpOf(url) {
  return (url.match(/\.(\d+\.\d+\.\d+\.\d+)\.sslip\.io/) || [])[1] || '';
}

/** "4m", "1h 12m": how long a new Rancher has been on its way. */
function elapsed(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));

  return minutes < 60 ? `${ minutes }m` : `${ Math.floor(minutes / 60) }h ${ minutes % 60 }m`;
}


// The sidebar is rebuilt on every navigation, because the router-view above it is keyed on the
// path. Without this the list blinks empty and fills in again on every click, which is the
// difference between a sidebar and a page element that happens to be on the left.
// What the sidebar last knew, kept across its own remounts.
//
// The shell keys its router-view on the path, so every navigation - one workspace to the next -
// unmounts this product's page template and this sidebar with it. Fetching everything again
// on each mount drew an empty column for a second on every click; drawn from here instead, the
// column comes back exactly as it was and the refresh that follows changes what changed.
/**
 * What the nav last showed, so that opening it shows something.
 *
 * Two levels. In one page load this is a module object, and moving between Rancher's pages
 * redraws the column from it without a request - that part is old. What is new is the second
 * level: it is also written to localStorage, so a cold load draws the same column before the
 * first read comes back, instead of an empty nav that fills in over a second or two while five
 * calls go out (every workspace, every cluster, every App, the preferences, every Rancher).
 *
 * This is all our own: Installations, AppInstances, clusters and Ranchers out of our own
 * cluster, not somebody else's API we have to be polite to. So the rule is the one the statuses
 * already follow (see workspace-status.ts) - show what was last true, ask behind it, and write
 * the answer back. A row for a workspace somebody deleted in another browser survives until the
 * first refresh lands, which is the same trade the statuses make and the same seconds either
 * way.
 *
 * Guarded at every turn: a browser with storage off gets exactly what it got before any of this
 * existed, which is an empty nav and a wait.
 */
const CACHE_KEY = 'dev-extension.nav';

function hydrateCache() {
  const empty = {
    workspaces: [], clusters: [], apps: [], ranchers: [], defaultRancher: '', scroll: 0,
  };

  try {
    const stored = JSON.parse(window.localStorage.getItem(CACHE_KEY) || '{}');

    return {
      ...empty,
      workspaces: Array.isArray(stored.workspaces) ? stored.workspaces : [],
      clusters:   Array.isArray(stored.clusters) ? stored.clusters : [],
      apps:       Array.isArray(stored.apps) ? stored.apps : [],
      ranchers:   Array.isArray(stored.ranchers) ? stored.ranchers : [],
      defaultRancher: typeof stored.defaultRancher === 'string' ? stored.defaultRancher : '',
    };
  } catch {
    return empty;
  }
}

const cache = hydrateCache();

/**
 * The column as it now is, kept for the next cold load.
 *
 * `scroll` is left out on purpose: where this browser had scrolled to is worth keeping for a
 * navigation and not for a page load, where the column has been rebuilt under it anyway. A
 * quota error is nothing to report - the nav works, it just starts empty next time.
 */
function rememberCache() {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify({
      workspaces: cache.workspaces,
      clusters:   cache.clusters,
      apps:       cache.apps,
      ranchers:   cache.ranchers,
      defaultRancher: cache.defaultRancher,
    }));
  } catch { /* storage off or full: the nav is live either way */ }
}
// Whether this page load has already asked for the default App; see refresh().
let seeded = false;

export default {
  name: 'DevSidebar',

  components: {
    DevList, Stack, Row, ClaudeLogo, ToolMark, StrataMark, ChatMark, DevDialog, DevModal, RancherPicker, NavRow, NavHead, HoverCard
  },

  mixins: [hoverCard, NarrowMixin],

  /**
   * `conversations`: the phone's way to the terminal drawer's conversations was pressed. The
   * shell owns the drawer this sits in, so it closes that and opens the list (GlobalConversations).
   */
  emits: ['conversations'],

  data() {
    return {
      /**
       * The cleanup of merged workspaces, open: which are picked, and how far the deleting has got. Null
       * while shut. `hidden` is the set of names the offer was put away for, kept in this browser.
       */
      cleanup:      null,
      cleanupHidden: readKept('merged-offer-hidden').split(',').filter(Boolean),
      /** Whether the record of what has been seen has been read; until then nothing is new. */
      seenLoaded:   false,
      workspaces:   cache.workspaces,
      clusters:     cache.clusters,
      ranchers:     cache.ranchers,
      defaultRancher: cache.defaultRancher,
      askingRancher: false,
      proposedRancher: '',
      /** What the new Rancher will run: a released tag, or whatever is typed. */
      rancherVersion:  DEFAULT_RANCHER_VERSION,
      /** Where its image comes from; see RANCHER_REGISTRIES. */
      rancherRegistry: 'community',
      /**
       * The versions offered for the build picked, read when the form opens and when the build
       * changes, kept per build. See rancherVersionsFor: the tags differ by registry.
       */
      rancherVersionLists: {},
      /** Whether that read is still going, so the field says so rather than looking empty. */
      readingReleases: false,
      /** The Clusters block is a header until it is opened; the choice is kept per browser. */
      /** The Rancher a delete is being confirmed for, or null. */
      deletingRancher: null,
      /** The shares hosted on it, by name, so the confirmation can say what else goes. */
      deletingShares:  [],
      /** Rancher id -> true for the moment after its address was copied. */
      copied:          {},
      apps:         cache.apps,
      error:        '',
      /** What each workspace needs and what its agent is doing, by name. See workspace-status.ts. */
      /** What is typed in the nav's search box; '' is every workspace. */
      search:       '',
      refreshTimer: null,
      /** When the workspace list was last known right, when that is not now; see registrarAsOf. */
      listAsOf:     '',
      /** Why dev-api's last read failed, for the warning's tooltip. */
      listWhy:      '',
      // The event socket's unwatch for the workspace registrar.
      stopRegistrar: null,
      stopStats:     null,
      /** `{ memTotal, memUsed, diskTotal, diskUsed, ok }`, seeded from localStorage cache so bars never pop. */
      stats:         (() => {
        try {
          return JSON.parse(localStorage.getItem('dev.systemStats') || 'null');
        } catch {
          return null;
        }
      })(),
      stopUsage:     null,
      /** dev-api's `/system/usage`: Claude and agy plan windows, seeded from localStorage cache. */
      usage:         (() => {
        try {
          return JSON.parse(localStorage.getItem('dev.planUsage') || 'null');
        } catch {
          return null;
        }
      })(),
      /**
       * The entries that are not workspaces, as an icon row at the foot.
       *
       * Icons rather than labelled rows because the column is about workspaces, and these are
       * the things that are not one. `list-flat` for My Work is the honest pick of what the
       * shell has: it is a list, and Rancher's `user` icon already means an account elsewhere
       * in the product, which My Work is not.
       *
       * My Work first, because it is the page somebody opens the product to look at. Terminal is
       * in the row rather than before it, and it is the one entry that is not a page: it opens
       * the drawer in place, which is why it carries an action instead of a route.
       */
      globals: [
        {
          label: 'My Work', icon: 'icon-list-flat', route: MY_WORK_ROUTE
        },
        // What can be attached to a piece of work, and what is attached now. A mark of its own,
        // because Rancher's font has no tool in it - see ToolMark.
        {
          label: 'Tools', mark: 'ToolMark', route: TOOLS_ROUTE
        },
        {
          label: 'Automations', logo: true, route: AGENTS_ROUTE
        },
        // Notes, and the labels on them and on their lines: Strata, brought in as a page.
        {
          label: 'Notes', mark: 'StrataMark', route: STRATA_ROUTE
        },
        /*
         * The terminal drawer's conversations, on a phone only.
         *
         * A laptop opens those with the chord, into AgentPanel, and has no use for a row here.
         * A phone has no chord, so this was the one set of conversations it could not reach.
         * The only entry that is not a page: it opens a dialog over this one, which is why it
         * carries an action instead of a route. Admin only, as the drawer is.
         */
        {
          label: 'Conversations', mark: 'ChatMark', action: 'conversations', phone: true, admin: true
        },
        // Last, and on the end of the row on purpose: it is the one entry you go to to change
        // something rather than to work, and that is where a settings control belongs.
        {
          label: 'Settings', icon: 'icon-gear', route: SETTINGS_ROUTE
        },
      ],
    };
  },

  watch: {
    /**
     * A version picked for one build is usually not a tag of another - Docker Hub's `head` is
     * not on stgregistry, and a staging head build is not on Docker Hub - so a change of build
     * moves the version to the new build's default unless it is on that build's list too.
     */
    async rancherRegistry(registry) {
      const list = await this.readVersions(registry);

      if (registry !== this.rancherRegistry || !list) {
        return;
      }
      if (!list.versions.some((v) => v.tag === this.rancherVersion)) {
        this.rancherVersion = list.default || list.versions[0]?.tag || '';
      }
    },
  },

  computed: {
    /**
     * Each workspace's status as the store holds it now (workspace-status.ts) - the same store the
     * workspace's own page reads, so the two never disagree and a change shows in both at once.
     */
    statuses() {
      const out = {};

      for (const workspace of this.workspaces) {
        const status = knownStatus(workspace?.name || '');

        if (status) {
          out[workspace.name] = status;
        }
      }

      return out;
    },

    /** The nav rows this person on this screen gets: see `globals` for the two that vary. */
    shownGlobals() {
      const admin = isAdminUser(this.$store.getters);

      return this.globals.filter((g) => (!g.phone || this.narrow) && (!g.admin || admin));
    },

    /** The versions offered for the build picked. */
    rancherVersionList() {
      return this.rancherVersionLists[this.rancherRegistry]?.versions || [];
    },

    /**
     * The two bars, as the harness drew them.
     *
     * Percentages are rounded the same way and the warn threshold is the same eighty, so a
     * machine that read as amber there reads as amber here. A total of zero means that source
     * could not be read - no `/proc`, or a mount that is not there - and the bar is dropped
     * rather than drawn at 0%, which would say "empty" about something unknown.
     */
    /**
     * The plan's weekly allowance, as a bar above the machine's two.
     *
     * The week across models - what `/usage` calls "Current week (all models)" - and only that on
     * the bar; the five-hour session and the per-model weeks, where the plan has them, are the
     * hover. Numbers dev-api could not refresh stay, and the hover says how old they are.
     */
    usageBars() {
      const out = [];
      const at = (iso, how) => {
        const when = iso ? new Date(iso) : null;

        return when && !Number.isNaN(when.getTime()) ? when.toLocaleString([], how) : '';
      };
      const claude = this.usage?.claude;

      if (claude?.week) {
        const week = claude.week;
        const resets = at(week.resetsAt, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
        const beside = [
          claude.session && `five-hour session ${ claude.session.percent }%`,
          claude.opus && `Opus week ${ claude.opus.percent }%`,
          claude.sonnet && `Sonnet week ${ claude.sonnet.percent }%`,
        ].filter(Boolean);
        const old = claude.staleSince ? ` · as of ${ at(claude.staleSince, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }, since ${ claude.error || 'it could not be read' }` : '';

        out.push({
          label:   'CLD',
          percent: week.percent,
          value:   `${ week.percent }% wk`,
          title:   `Claude${ claude.plan ? ` (${ claude.plan })` : '' }: ${ week.percent }% of this week's limit used${ resets ? `, resets ${ resets }` : '' }${ beside.length ? ` · ${ beside.join(' · ') }` : '' }${ old }`,
        });
      }
      const agy = this.usage?.agy;

      if (agy?.week) {
        const week = agy.week;
        const resets = at(week.resetsAt, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
        const beside = [
          agy.session && `five-hour session ${ agy.session.percent }%`,
          agy.claudeWeek && `Claude/GPT week ${ agy.claudeWeek.percent }%`,
        ].filter(Boolean);
        const old = agy.staleSince ? ` · as of ${ at(agy.staleSince, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }, since ${ agy.error || 'it could not be read' }` : '';

        out.push({
          label:   'AGY',
          percent: week.percent,
          value:   `${ week.percent }% wk`,
          title:   `Antigravity: ${ week.percent }% of this week's limit used (${ 100 - week.percent }% left)${ resets ? `, resets ${ resets }` : '' }${ beside.length ? ` · ${ beside.join(' · ') }` : '' }${ old }`,
        });
      }

      return out;
    },

    bars() {
      const of = (label, used, total) => (total > 0
        ? [{ label, used, total, percent: Math.round((used / total) * 100) }]
        : []);

      return [
        ...of('MEM', this.stats?.memUsed || 0, this.stats?.memTotal || 0),
        ...of('DISK', this.stats?.diskUsed || 0, this.stats?.diskTotal || 0),
      ];
    },

    /**
     * Every workspace, grouped by the part you play in it: `issue-*` is work you own and ship,
     * so you are the developer; `pr-*` is somebody else's change you are judging, so you are
     * the reviewer. The two ask different things of you at every stage, which is what the
     * rail's own stages differ by, and in one heap they were the heap a day has to be sorted
     * out of.
     *
     * It used to be one list per App with the roles repeated inside each - so a fix and a
     * review sat together only if they happened to be made of the same parts. But which App a
     * workspace came from answers a different question from the one the nav is for: what it is
     * made of, rather than what it wants from you. The kind is still on the row, where it
     * belongs, since a leased workspace wears `lte-` in its name.
     *
     * The role is read from the workspace's row - its role label, else what its Installation's
     * labels say it is for (step 17) - so no row waits on a GitHub read to know where it goes.
     */
    roleGroups() {
      const known = new Map(this.apps.map((app) => [app.id, app]));

      // Workspaces, not previews and not the other things Apps Plus installs: an App this
      // product calls a workspace app, one of the names it used to go by, or one whose App is
      // hidden in Settings or gone altogether (which is still a workspace, and still yours).
      const mine = this.workspaces.filter((workspace) => {
        const app = known.get(workspace.app);

        return (LEGACY_WORKSPACE_APPS.includes(workspace.app) || !app || app.workspace) && this.hits(workspace);
      });
      const groups = this.rolesIn(mine);

      // While something is typed, a heading with nothing under it is noise - it says a part you
      // play rather than a result. With the box empty the headings stand whatever is in them,
      // because then they are the shape of the list rather than an answer to a question.
      return this.search.trim() ? groups.filter((group) => group.rows.length) : groups;
    },

    /**
     * Workspaces whose pull request has merged or closed, offered for deleting (2026-11-20): it was done by
     * hand, three times in a day, by asking an agent to find them. Not one already being deleted.
     */
    mergedWorkspaces() {
      return this.workspaces
        .filter((workspace) => workspace.state !== 'removing' && this.statuses[workspace.name]?.stage === 'merged')
        .map((workspace) => {
          const status = this.statuses[workspace.name];

          return {
            name:   workspace.name,
            title:  workspaceTitle(workspace),
            kind:   status.kind === 'review' ? 'Review' : 'Developer',
            closed: status.stageLabel === 'Closed',
          };
        });
    },

    /** The offer, while any merged one is new since it was last put away. */
    mergedOffer() {
      const hidden = new Set(this.cleanupHidden);

      return this.mergedWorkspaces.some((w) => !hidden.has(w.name)) ? this.mergedWorkspaces : [];
    },

    /** Whether anything matched what is typed; the box says so rather than the list going blank. */
    noMatches() {
      return !!this.search.trim() && !this.roleGroups.some((group) => group.rows.length);
    },

    currentWorkspace() {
      return this.$route.params.workspace || '';
    },

    /**
     * The Ranchers a workspace can point at, with the starred one marked, and the room on the
     * cluster each of them runs on.
     *
     * The clusters used to be a list of their own under this one, which meant reading two
     * sections and joining them by eye to answer one question: has the Rancher I am about to
     * put a workspace on got room. A Rancher is the thing somebody thinks in, so the room is
     * on its row - one dot for the worse of memory and disk (roomHealth in api.ts already
     * decides which is worse), and both figures when the pointer is on it. A cluster that no
     * Rancher here runs on is not shown at all: it is not something this product puts anything
     * on.
     */
    rancherRows() {
      const now = Date.now();
      const byCluster = new Map(this.clusters.map((cluster) => [cluster.id, cluster]));

      return this.ranchers.map((rancher) => {
        const host = rancher.url.replace(/^https?:\/\//, '');
        // This Rancher is the local cluster; an instance is the cluster it provisioned, which
        // it only has once it is up.
        const cluster = byCluster.get(rancher.kind === 'host' ? 'local' : rancher.clusterId) || null;

        return {
          ...rancher,
          host,
          room:      cluster ? {
            health:  cluster.health || 'ok',
            issues:  cluster.issues || [],
            summary: (cluster.issues || []).join(' · '),
            ...cluster,
          } : null,
          elapsed:   rancher.since ? elapsed(now - Date.parse(rancher.since)) : '',
          // Not the whole address - it is long and the node's IP is the part that says anything;
          // the address itself is a copy away.
          where:     rancher.kind === 'host' ? host : rancher.phase === 'ready' ? `up · ${ nodeIpOf(rancher.url) || host }` : '',
          stepTitle: `${ rancher.step + 1 } of ${ RANCHER_STEPS.length }: ${ RANCHER_STEPS[rancher.step] || '' }`,
        };
      });
    },
  },

  async fetch() {
    await this.refresh();
  },

  mounted() {
    // What has been seen, so a row can say it has something new. See unread().
    loadSeen().then(() => {
      this.seenLoaded = true;
    });
    /*
     * The column redraws when the workspace registrar moves, not on a timer.
     *
     * dev-api writes that projection and now serves it, so this subscribes to the document the
     * sidebar has always read and refreshes on a change. With no socket the watch falls back to
     * fetching the same path on the same five seconds the timer used, and only wakes the column
     * when the answer is different - so the worst case is what this did before, and the usual
     * case is a quiet page making no requests at all.
     */
    // The frame is the list: taken as it is, with only what depends on the rows redrawn. It used to
    // run the whole sweep below - Ranchers, clusters, Apps, prefs, the reconcilers - on every frame,
    // to read the same list back through Steve.
    this.stopRegistrar = watch('/registrar', (doc) => this.takeList(doc), { every: REFRESH_MS });
    // On the hub like everything else here, so it costs one read in dev-api shared by every
    // tab rather than a timer per tab. Ten seconds is the floor dev-api reads it at; it is
    // pushed only when one of the numbers has actually moved.
    this.stopStats = watch('/system/stats', (seen) => {
      if (seen?.ok) {
        this.stats = seen;
        try {
          localStorage.setItem('dev.systemStats', JSON.stringify(seen));
        } catch {}
      }
    }, { every: 10000 });
    // The plan's usage, the same way. dev-api asks Anthropic at most every five minutes whatever
    // this asks, so the minute here is only how soon a new number is seen.
    this.stopUsage = watch('/system/usage', (seen) => {
      if (seen?.claude?.week || seen?.agy?.week) {
        const merged = {
          ...(this.usage || {}),
          ...(seen.claude?.week ? { claude: seen.claude } : {}),
          ...(seen.agy?.week ? { agy: seen.agy } : {}),
        };

        this.usage = merged;
        try {
          localStorage.setItem('dev.planUsage', JSON.stringify(merged));
        } catch {}
      }
    }, { every: 60000 });
    /*
     * Workspace setups. dev-api makes workspaces and starts their conversations itself; the one
     * thing it cannot do is mint a Rancher token, which takes a signed-in session. A setup that
     * needs one waits (`needs: 'rancher-token'`), and the one page that claims the mint mints it
     * one and hands it over (step 11: one token per wait, however many tabs) - which is all a page
     * does for a workspace's setup now.
     */
    this.stopSetups = watchSetups((setups) => {
      for (const setup of setups.filter((s) => s.state === 'waiting' && s.needs === 'rancher-token')) {
        handRancherToken(setup.name).catch(() => {});
      }
    });
    // Only while the tab is seen: a background tab's sweep is for no one (everyWhileShown).
    this.refreshTimer = everyWhileShown(() => this.refresh(), SWEEP_MS);
    // Where the column was scrolled to, back where it was.
    if (cache.scroll && this.$refs.scroll) {
      this.$refs.scroll.scrollTop = cache.scroll;
    }
  },

  beforeUnmount() {
    this.stopRegistrar?.();
    this.stopStats?.();
    this.stopUsage?.();
    this.stopSetups?.();
    this.refreshTimer?.();
    cache.scroll = this.$refs.scroll?.scrollTop || 0;
  },

  methods: {
    /** Bytes the way the harness wrote them, so the numbers read the same. */
    bytes(n) {
      if (n >= 1e9) {
        return `${ (n / 1e9).toFixed(1) } GB`;
      }
      if (n >= 1e6) {
        return `${ (n / 1e6).toFixed(0) } MB`;
      }

      return `${ (n / 1e3).toFixed(0) } KB`;
    },

    /** A /registrar frame: the rows, and what is drawn from them. */
    takeList(doc) {
      const rows = takeRegistrar(doc);

      if (!rows) {
        return;
      }
      this.workspaces = rows;
      this.listAsOf = registrarAsOf();
      this.listWhy = registrarWhy();
      cache.workspaces = rows;
      rememberCache();
      workspaceStatuses(rows).catch(() => {});
    },

    asOfTime(at) {
      const t = new Date(at);

      return Number.isFinite(t.getTime()) ? t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'a while ago';
    },

    async refresh() {
      try {
        const [workspaces, clusters, apps, prefs, ranchers] = await Promise.all([
          listAllWorkspaces(),
          listClusters().catch(() => this.clusters),
          listApps(this.$store).catch(() => this.apps),
          readPrefs().catch(() => ({ defaultRancher: '' })),
          listRanchers(this.$store).catch(() => this.ranchers),
        ]);

        // A Rancher pressed Create for a moment ago is a row already (makeRancher); the store's
        // list can lag the save by a poll or two, and the row must not blink out in between.
        for (const row of this.ranchers) {
          if (row.phase === 'created' && !ranchers.some((r) => r.id === row.id) && Date.now() - Date.parse(row.since) < 120000) {
            ranchers.push(row);
          }
        }

        this.workspaces = workspaces;
        this.listAsOf = registrarAsOf();
        this.listWhy = registrarWhy();
        // Cheap on every poll: it returns what was last read and refreshes behind the row.
        // The reads behind the rows - the agents, and any status that is due - which write into the
        // store the rows are drawn from (`statuses` below). Nothing is copied back.
        workspaceStatuses(workspaces).catch(() => {});
        this.clusters = clusters;
        this.ranchers = ranchers;
        // Every cluster that serves a share on a public name keeps a certificate controller, so
        // a share made by anything at all is certified without being told to be. Once per
        // cluster per page load; see certs.ts.
        ensureCertControllers(ranchers.filter((r) => r.kind === 'instance' && r.phase === 'ready' && r.clusterId).map((r) => r.clusterId)).catch(() => {});
        // And a Rancher that is up learns its own public name, which is the one thing its
        // Ingress could not be given when it was made. See ranchers.ts.
        ensureRancherHosts(this.$store, ranchers).catch(() => {});
        this.defaultRancher = prefs.defaultRancher || '';
        cache.ranchers = ranchers;
        cache.defaultRancher = this.defaultRancher;
        // Every App, for the seed check below and the sections.
        this.apps = apps;
        cache.workspaces = workspaces;
        cache.clusters = clusters;
        cache.apps = this.apps;
        // And kept for the next cold load, which is the whole point of writing it down.
        rememberCache();

        // A Rancher whose Bundle is missing or rendered from an App that has moved on: the one kind of
        // Installation this browser still renders (step 11; dev-api renders every workspace, and
        // stops the idle ones). See apps.ts.
        reconcileUnrendered(this.$store).catch(() => {});
        // And finish a Rancher's delete that was left half-done: see releaseTerminating. Without
        // this one whose teardown outlasted the delete's own loop stayed Terminating for ever, and
        // its row stayed in this list with pressing delete again doing nothing.
        releaseTerminating(this.$store).catch(() => {});
        // The node's tidying is dev-api's, on its own clock. This only notices a dev-api that is
        // not doing it, and does not open a socket on a refresh otherwise: see the function.
        runHousekeepingFallback(workspaces).catch(() => {});
        // And the API on any cluster other than this one that has a workspace on it: it is only
        // written when a workspace is created there, so without this a downstream cluster runs
        // whatever server it was first given. See refreshWorkspaceApis.
        refreshWorkspaceApis(workspaces.map((w) => w.cluster || 'local')).catch(() => {});

        // The App every Rancher gets. From here rather than only from the product's init,
        // because at init Apps Plus's own types are not in the store yet - its bundle loads
        // beside this one - and the sidebar is on every page of this product.
        // Once per page load whether or not one is missing: ensureDefaultApp also brings an App
        // whose definition moved on in this bundle up to date (see apps.ts).
        if (!seeded) {
          seeded = true;
          ensureDefaultApp(this.$store).catch(() => {
            seeded = false;
          });
        }
      } catch { /* the next poll will say if it is more than a blip */ }
    },

    /**
     * Whether a cluster is running out of room, which is what colours its name.
     *
     * The thresholds are what a workspace of this product actually needs rather than a round
     * number: a checkout, an install and a compile of rancher/dashboard want a few gigabytes of
     * each, and a cluster under that will take one and then fail in the middle of yarn.
     */


    /**
     * How much of a bar is lit: how much of the cluster is in use, as a share of its total.
     *
     * A resource meter fills as the cluster fills, so the bar is what is used, not what is left.
     * The data carries what is free; used is the rest. Each cluster is drawn against its own
     * total rather than against the largest cluster's: the tracks are one width, the fill is that
     * cluster's own utilisation, and the bar moves with the number beside it.
     */
    /**
     * Open the card for a Rancher row.
     *
     * The lines are the address and whatever is tight about the cluster's room; the meters and
     * the actions are the card's slots (see the markup). Every row gets one, including a
     * Rancher still being made - its card is where its actions are.
     */
    showRancher(rancher, event) {
      const lines = [rancher.url || rancher.detail].filter(Boolean);
      const links = [];

      if (rancher.room?.summary) {
        lines.push(rancher.room.summary);
      }

      /*
       * The one step this product cannot take for you, said where somebody will read it.
       *
       * An instance's GitHub login sends GitHub the host in the address bar - the dashboard
       * builds `redirect_uri` from `window.location.origin`, not from server-url - and GitHub
       * checks that against the callback URLs registered on the app. Until this instance's own
       * `/verify-auth` is on that list the login bounces, and an instance nobody can sign in to
       * is indistinguishable from a dead one: it answers, it serves its dashboard, its cluster
       * is healthy, and you cannot get in.
       *
       * Nothing can register it automatically - GitHub has no API for an OAuth app's callback
       * URLs - and the address carries the node's public IP, so it is a NEW URL every time an
       * instance is rebuilt, which is the moment somebody is least expecting to have to do
       * anything. It was written down only in the App's own 60-github-auth.yaml, which is to
       * say nowhere a person looks when they cannot sign in.
       */
      if (rancher.kind === 'instance' && rancher.phase === 'ready' && rancher.url) {
        lines.push(`Sign-in needs ${ rancher.url }/verify-auth on the GitHub app's callback list`);
        links.push({ url: 'https://github.com/settings/developers', label: 'GitHub app callbacks' });
      }

      this.openCard(rancher, event, { title: rancher.name, lines, links });
    },

    bar(free, total) {
      if (!total) {
        return '0%';
      }

      const used = Math.max(0, total - free);

      return `${ Math.max(1, Math.min(100, Math.round((used / total) * 100))) }%`;
    },

    /** "19 GiB / 62 GiB" used of total, or "unknown" when the total is not known. */
    amount(free, total) {
      return total ? `${ readableBytes(Math.max(0, total - free)) } / ${ readableBytes(total) }` : readableBytes(free);
    },

    /** A Rancher of your own, from the single-node App: named here, set up, then provisioned. */
    async newRancher() {
      this.proposedRancher = await nextRancherName(this.$store).catch(() => 'otter');
      this.rancherVersion = DEFAULT_RANCHER_VERSION;
      this.rancherRegistry = 'community';
      this.askingRancher = true;
      // After the form is up, not before: the versions are a convenience and the name is the
      // only thing needed to press Create, so nothing waits on GitHub to open.
      await this.readVersions('community');
    },

    /** One build's versions, once per page. */
    async readVersions(registry) {
      if (this.rancherVersionLists[registry]) {
        return this.rancherVersionLists[registry];
      }
      this.readingReleases = true;
      const list = await rancherVersionsFor(registry).catch(() => null);

      this.readingReleases = false;
      if (list?.versions?.length) {
        this.rancherVersionLists = { ...this.rancherVersionLists, [registry]: list };
      }

      return list;
    },

    /** The registries, for the form. A method because an imported array is not on the component. */
    registries() {
      return RANCHER_REGISTRIES;
    },

    async makeRancher() {
      const name = this.proposedRancher;

      this.askingRancher = false;
      // The row first, then the request: the save takes a moment and the Rancher ten minutes,
      // and somebody who pressed Create should see it moving now, not after the next poll.
      const placeholder = {
        id: `instance:${ name }`, name, url: '', kind: 'instance', phase: 'created', step: 0, detail: 'Creating the cluster', since: new Date().toISOString(),
      };

      if (!this.ranchers.some((r) => r.id === placeholder.id)) {
        this.ranchers = [...this.ranchers, placeholder];
        cache.ranchers = this.ranchers;
      }
      this.$store.dispatch('growl/success', {
        title: `Creating ${ name }`, message: 'One EC2 node, then Rancher on it: about ten minutes. Its progress is under Ranchers.', timeout: 6000,
      }, { root: true });
      try {
        await createRancherInstance(this.$store, name, undefined, { version: this.rancherVersion, registry: this.rancherRegistry });
        this.error = '';
        await this.refresh();
      } catch (e) {
        this.ranchers = this.ranchers.filter((r) => r.id !== placeholder.id);
        cache.ranchers = this.ranchers;
        this.error = e.message || String(e);
      }
    },

    /** The icon says it happened: a tick for a moment, where the copy icon was. */
    async copyRancher(rancher) {
      try {
        await navigator.clipboard.writeText(rancher.url);
        this.copied = { ...this.copied, [rancher.id]: true };
        setTimeout(() => {
          this.copied = { ...this.copied, [rancher.id]: false };
        }, 1500);
      } catch {
        this.$store.dispatch('growl/info', { title: rancher.url, message: 'Copy it from here.', timeout: 8000 }, { root: true });
      }
    },

    /**
     * Ask, and say what else is on it.
     *
     * Deleting an instance takes its cluster and node, and anything pinned to that cluster goes
     * with them - which, for a share, is not visible anywhere until long afterwards: the share's
     * Installation survives, still labelled with the dead cluster and still naming the dead
     * node's address, so its tab reads as a build in progress rather than as a thing that cannot
     * come back. Five shares were lost that way in one afternoon, and nothing had said they
     * would be. The count is looked up rather than remembered because a share can be made on an
     * instance at any time, by somebody else's agent, between this dialog's last open and this
     * one.
     */
    async askDeleteRancher(rancher) {
      this.deletingRancher = rancher;
      this.deletingShares = [];

      if (!rancher?.clusterId) {
        return;
      }
      const instances = await this.$store.dispatch('management/findAll', { type: APP_INSTANCE }).catch(() => []);

      // Still the same dialog? The pointer can have moved on and opened another one while this
      // was in flight, and the answer belongs to the Rancher that was asked about.
      if (this.deletingRancher?.id !== rancher.id) {
        return;
      }
      this.deletingShares = (instances || [])
        .filter((instance) => instance.spec?.app === RANCHER_SHARE_APP
          && instance.metadata?.labels?.[LABEL_CLUSTER] === rancher.clusterId
          && !instance.metadata?.deletionTimestamp)
        .map((instance) => instance.metadata?.name)
        .filter(Boolean);
    },

    /** What the delete takes with it, in the words of the dialog. */
    deleteRancherMessage() {
      const base = 'Its cluster and the EC2 node it runs on are deleted with it. Anything on it is gone; workspaces pointed at it lose their Rancher.';

      if (!this.deletingShares.length) {
        return base;
      }
      const count = this.deletingShares.length;

      return `${ base } ${ count } share${ count === 1 ? '' : 's' } ${ count === 1 ? 'is' : 'are' } hosted on it and cannot be moved - ${ this.deletingShares.join(', ') } - because the build each serves lives on this cluster. Share again from the workspace afterwards to rebuild them.`;
    },

    async deleteRancher() {
      const rancher = this.deletingRancher;

      this.deletingRancher = null;
      this.deletingShares = [];
      if (!rancher) {
        return;
      }
      // The row says so at once; the poll takes over as the instance's deletion timestamp lands.
      this.ranchers = this.ranchers.map((r) => (r.id === rancher.id ? {
        ...r, phase: 'removing', step: 0, url: '', detail: 'Removing, with its cluster and node', since: new Date().toISOString(),
      } : r));
      cache.ranchers = this.ranchers;
      try {
        await deleteRancherInstance(this.$store, rancher.name);
        if (this.defaultRancher && this.defaultRancher === rancher.url) {
          await setDefaultRancher('').catch(() => {});
          this.defaultRancher = '';
          cache.defaultRancher = '';
        }
        this.$store.dispatch('growl/success', { title: `Removing ${ rancher.name }`, message: 'Its cluster and EC2 node are being deleted with it.', timeout: 5000 }, { root: true });
      } catch (e) {
        this.error = e.message || String(e);
        await this.refresh();
      }
    },

    callbackHint(name) {
      return `${ rancherAddress(name, '<node ip>') }/verify-auth`;
    },

    // A method rather than the import in the template: an imported function is not on the
    // component, and a template that called it threw on every render, taking the sidebar with it.
    rancherHint(name) {
      return `One EC2 node running Rancher with GitHub login, provisioned through this Rancher. Once it is up, add ${ this.callbackHint(name) } to the GitHub app's callbacks.`;
    },


    /** Create Workspace, over this page. Which kind of workspace it is is chosen there. */
    openCreateWorkspace() {
      openCreateWorkspace();
    },

    /** A list's workspaces under the part you play in each: Developer, Reviewer, Other. */
    rolesIn(workspaces) {
      return ROLES.map((role) => ({ ...role, rows: this.rowsFor(workspaces.filter((workspace) => roleOf(workspace) === role.id)) }));
    },

    /**
     * Whether a workspace is one of the ones being looked for.
     *
     * What a person has to go on is what the row shows - the issue or PR title - and the number
     * they came from GitHub with. So: a plain substring against the title and the pod's name,
     * which covers both and covers a number typed inside a name like `lte-issue-19380`; and,
     * for a bare number, the issue or PR that number names, which is not always in the name -
     * a workspace called `issue-19380` has a PR and you may well be looking for it by PR.
     *
     * Deliberately not fuzzy. A nav of a dozen rows does not need ranking, and a match that
     * accepts letters in any order is a match you cannot predict.
     */
    hits(workspace) {
      const q = this.search.trim().toLowerCase();

      if (!q) {
        return true;
      }
      const status = this.statuses[workspace.name];
      const words = [workspace.name, workspace.title || '', status?.title || ''].join(' ').toLowerCase();

      if (words.includes(q)) {
        return true;
      }

      // `#1202` and `1202` are the same question.
      const digits = q.replace(/^#/, '');

      if (!/^\d+$/.test(digits)) {
        return false;
      }

      // What the workspace is for, as its row says (step 17), not what its name spells.
      const is = identityOf(workspace);

      return [
        is.issue,
        is.pr,
        status?.pr,
        status?.issue,
      ].filter(Boolean).map(String).some((n) => n.includes(digits));
    },

    /**
     * Whether a workspace's row says NEW: something on its pull request you have not seen, and it
     * is not the one open. The badge and the order inside a rank both read this.
     */
    isUnread(workspace) {
      return !!(this.seenLoaded && workspace.name !== this.$route?.params?.workspace && unread(workspace.name, this.statuses[workspace.name]));
    },

    /**
     * A workspace as a row: its name, its state, and the page it opens.
     *
     * Ordered by what each wants of me (attentionRank): an agent asking first, then work that is
     * mine to move on, then work waiting on somebody else, then work in motion or unclear, and
     * approved or done last. A row moves the moment its status changes, since the statuses are
     * the live store's. Inside a rank, the ones marked NEW first; then the list's own order - by
     * name - so rows do not shuffle.
     */
    rowsFor(workspaces) {
      const ranked = workspaces
        .map((workspace, at) => ({
          workspace, at, rank: attentionRank(this.statuses[workspace.name]), fresh: this.isUnread(workspace),
        }))
        // Inside a rank, the ones with something new on them first - what the NEW badge says.
        .sort((a, b) => a.rank - b.rank || Number(b.fresh) - Number(a.fresh) || a.at - b.at)
        .map(({ workspace }) => workspace);

      return ranked.map((workspace) => {
        const status = this.statuses[workspace.name];
        const title = workspace.title || status?.title || '';
        // The row says the stage, in the rail's own words for it, and nothing else. What that
        // stage is waiting on is a sentence rather than a column's width, so it waits - with
        // what the agent is doing - for the card under the pointer: "In review · agent idle".
        const lines = status ? [statusLine(status), agentLabel(status.agent)].filter(Boolean) : [];

        return {
          key:    workspace.name,
          // A workspace always ends up with a status line, so hold its space from the first
          // paint - the status arrives a moment after the row and must not shove the title down.
          reserveDetail: true,
          label:  this.rowLabel(workspace, title),
          title:  [workspace.name, title, workspace.cluster && workspace.cluster !== 'local' ? workspace.cluster : ''].filter(Boolean).join(' · '),
          state:  workspace.state,
          detail: status ? stageName(status) : '',
          // The row's colour says one thing: whether this workspace is waiting on me. See
          // attentionTone - the stage's words are beside it and the PR's checks are on the PR.
          tone:   status ? attentionTone(status) : undefined,
          // What that colour means, for the tooltip on the dot. See attentionReason.
          dotTitle: status ? attentionReason(status) : '',
          // Something on the pull request you have not seen - a reply, a comment, a review, a
          // push by somebody else - since you last spoke on it and last opened it. Whatever the
          // stage says: see unread() in workspace-status.ts. `seenLoaded` is read so the row is
          // worked out again once the record arrives.
          unread: this.isUnread(workspace),
          // The agent's state is carried by the row's status disc (its colour), not a glyph; the
          // words are on the card.
          agent:  status?.agent,
          agentTitle: agentLabel(status?.agent || 'none'),
          card:   { title: title ? `${ workspace.name } · ${ title }` : workspace.name, lines, links: status?.links || [] },
          to:     {
            name:   WORKSPACE_ROUTE,
            params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: workspace.name },
          },
        };
      });
    },

    /**
     * A workspace row's label: the issue or PR title it was started from, or - for a workspace
     * with no title yet - its `issue-`/`pr-` name. The cluster is appended only when it is not
     * the local one, which is where most workspaces are. The title is trimmed to a row's worth
     * rather than wrapped; the full name and title are on the row's hover card.
     */
    rowLabel(workspace, resolved = '') {
      // What to call this workspace is `workspaceTitle`'s rule, shared with the workspace page's
      // own heading so the row and the page it opens agree. All that is left here is what is
      // true of a row and not of a heading: it has one line, so a long title is trimmed to it
      // (the full one is on the hover card), and the cluster is appended when it is not the
      // local one, which is where most workspaces are.
      const full = workspaceTitle(workspace, resolved);
      /*
       * Two lines' worth on a phone, one on a laptop.
       *
       * The 42 is "a row's worth", and a row is one line in a 320px rail beside the page it
       * describes. As the whole screen the drawer is the primary navigation, and six of eight
       * names ended at the same width - which is not a choice between six things, it is a
       * choice between six prefixes.
       *
       * This is where the truncation lives, and that is worth saying because three separate
       * stylesheets tried to give these rows a second line and none of them could: the ellipsis
       * is a character in the string, put here, long before any CSS sees it. `scrollWidth`
       * equalled `clientWidth` the whole time - nothing was ever being clipped.
       */
      const cap = this.narrow ? 84 : 42;
      const parts = [full.length > cap ? `${ full.slice(0, cap).trimEnd() }…` : full];

      if (workspace.cluster && workspace.cluster !== 'local') {
        parts.push(workspace.cluster);
      }

      return parts.join(' · ');
    },

    globalTo(route) {
      return { name: route, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

    /** This entry's page, or one under it: Strata's note and label pages light Strata. */
    isGlobalActive(route) {
      const name = String(this.$route.name || '');

      return name === route || name.startsWith(`${ route }-`);
    },

    /**
     * Delete a workspace, and say out loud what happened either way.
     *
     * Every failure here used to land in `this.error`, which is a line at the bottom of a column
     * that scrolls - so a delete that threw looked exactly like a delete that did nothing, and
     * the only difference between them was somewhere nobody was looking. That is the state this
     * has been reported in repeatedly: the row does not go, and nothing on screen says why.
     *
     * So the failure is also written to the console with the name and the exception on it. It is
     * the one place a person can be asked to look that does not depend on this component
     * rendering the message where they happen to be.
     */
    /** The cleanup, every merged workspace picked to start with. */
    openCleanup() {
      this.cleanup = { picked: this.mergedWorkspaces.map((w) => w.name), busy: false, done: [], failed: {} };
    },

    toggleCleanup(name) {
      const picked = this.cleanup.picked;

      this.cleanup = { ...this.cleanup, picked: picked.includes(name) ? picked.filter((n) => n !== name) : [...picked, name] };
    },

    /** Put the offer away until another workspace merges. */
    hideMergedOffer() {
      this.cleanupHidden = this.mergedWorkspaces.map((w) => w.name);
      writeKept('merged-offer-hidden', this.cleanupHidden.join(','));
    },

    /** Delete the picked ones, one after another, saying which went and which did not. */
    async runCleanup() {
      const names = [...this.cleanup.picked];

      this.cleanup = { ...this.cleanup, busy: true, failed: {} };
      for (const name of names) {
        try {
          await deleteWorkspace(this.$store, name);
          this.cleanup = { ...this.cleanup, done: [...this.cleanup.done, name] };
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error(`[dev] deleting ${ name } failed`, e);
          this.cleanup = { ...this.cleanup, failed: { ...this.cleanup.failed, [name]: e?.message || String(e) } };
        }
      }
      await this.refresh().catch(() => {});
      const failed = Object.keys(this.cleanup.failed).length;

      if (!failed) {
        this.cleanup = null;
      } else {
        this.cleanup = { ...this.cleanup, busy: false, picked: names.filter((n) => this.cleanup.failed[n]) };
      }
    },

    async remove(name) {
      this.error = '';

      try {
        await deleteWorkspace(this.$store, name);
        await this.refresh();

        /*
         * Say so when the row is still there.
         *
         * `deleteWorkspace` resolving means the delete was accepted, not that the object has
         * gone - it has a finalizer on it and something has to tear down what it deployed
         * first. That is normal and is what the row's "deleting..." says. What is not normal is
         * the object still being here with no deletionTimestamp on it at all: that is a delete
         * that was accepted and did nothing, and until now it looked identical to a slow one.
         *
         * Checked after the refresh, so it is reading what the cluster just said rather than
         * what the page remembered.
         */
        if (this.workspaces.some((workspace) => workspace.name === name)) {
          const instance = await workspaceInstance(this.$store, name).catch(() => null);

          if (instance && !instance.metadata?.deletionTimestamp) {
            this.error = `${ name } was asked to delete and is still here, with nothing recorded against it. Its Installation may be owned by something else, or the delete may have been refused - the browser console will have the response.`;
          }
        }

        // Standing on a workspace that has just been deleted is standing on a page that is
        // about to say it does not exist.
        if (this.currentWorkspace === name) {
          this.$router.push({ name: WORKSPACES_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } });
        }
      } catch (e) {
        this.error = `Could not delete ${ name }: ${ e.message || e }`;
        // eslint-disable-next-line no-console
        note('dev', `deleting ${ name } failed`, e);
      }
    },
  },
};
</script>

<template>
  <nav class="dev-sidebar">
    <!-- Mounted once here so a workspace started anywhere can ask which Rancher to run on. Teleports
         to body, so its place in this tree does not matter. See ranchers.ts / RancherPicker. -->
    <RancherPicker />
    <!--
      The workspaces: the find box and the heading (with its +) stay put above the rows, which
      scroll on their own - so the scrollbar runs beside the rows and not beside the heading.
    -->
    <div class="dev-sidebar__workspaces">
      <!--
        Find one, by what the rows say or by the number you came from GitHub with.

        At the top because that is where a list is searched, and it filters only the workspaces
        - the Ranchers below are a handful of fixed things, not a list you lose something in.
        Typed, not pressed: there is no button, because the list is already narrowing.
      -->
      <div class="dev-sidebar__find">
        <input
          v-model="search"
          type="search"
          class="dev-sidebar__find-input"
          placeholder="Find a workspace"
          aria-label="Find a workspace by title, issue or PR number"
          @keydown.esc.prevent="search = ''"
        >
        <!--
          One trailing slot, and what is in it says what the box will do next: the magnifier
          while it is empty, the × once there is something to clear. Two glyphs at the right
          would be one more thing to aim at, and they would not both be true at once.
        -->
        <button
          v-if="search"
          type="button"
          class="dev-sidebar__find-clear"
          aria-label="Clear the search"
          @click="search = ''"
        >
          <i class="icon icon-close" />
        </button>
        <i
          v-else
          class="icon icon-search dev-sidebar__find-icon"
        />
      </div>
      <NavHead
        label="Workspaces"
        icon="icon-folder"
        create-label="New workspace"
        @create="openCreateWorkspace()"
      />
      <!--
        Merged workspaces, offered for deleting: one line while any is new since it was put away.
        The PR and the transcripts stay; the workspace is what goes.
      -->
      <div
        v-if="mergedOffer.length"
        class="dev-sidebar__merged"
        data-testid="dev-merged-offer"
      >
        <span>{{ mergedOffer.length }} merged</span>
        <button
          type="button"
          class="dev-sidebar__merged-go"
          data-testid="dev-merged-cleanup"
          @click="openCleanup"
        >
          Clean up…
        </button>
        <button
          type="button"
          class="dev-sidebar__merged-hide"
          aria-label="Hide until another merges"
          title="Hide until another merges"
          @click="hideMergedOffer"
        >
          <i class="icon icon-close" />
        </button>
      </div>
      <div
        ref="scroll"
        class="dev-sidebar__scroll"
      >
        <!-- The list is not current: dev-api did not answer, or has not looked in a while. -->
        <div
          v-if="listAsOf"
          class="dev-sidebar__find-none"
          data-testid="dev-sidebar-as-of"
          :title="listWhy ? `The last read of dev-api failed: ${ listWhy }` : ''"
        >
          As of {{ asOfTime(listAsOf) }}: dev-api is not answering, so this list may be behind.
        </div>
        <div
          v-if="noMatches"
          class="dev-sidebar__find-none"
        >
          No workspace matches “{{ search.trim() }}”.
        </div>

      <!--
        One list, with a heading for each part you play - Developer, Reviewer, Other - so the
        work you own and the work you are judging are not in one heap. The + makes a workspace,
        and which kind it is is chosen there rather than by which heading you pressed.
      -->
        <DevList
          class="dev-sidebar__app"
          headless
          :groups="roleGroups"
          :current="currentWorkspace"
          deletable
          @delete="remove"
        />
      </div>
    </div>
  <!--
    The clusters, once, with what is actually free on each right now: the question when making
    a workspace. Pinned under the lists rather than scrolling with them, so it is where it was
    the last time you looked however many workspaces there are.
  -->
    <!--
      The Ranchers a workspace can be pointed at, and which one new ones are pointed at: the
      starred one. This Rancher, then every Rancher this cluster runs (the rancher-ha App).
    -->
    <div
      class="dev-sidebar__ranchers"
      data-testid="dev-ranchers"
    >
      <NavHead
        class="dev-sidebar__ranchers-head"
        label="Ranchers"
        icon="icon-globe"
        create-label="A new Rancher: one EC2 node, GitHub login, an sslip address"
        @create="newRancher"
      />
      <div class="dev-sidebar__ranchers-list">
        <NavRow
          v-for="rancher in rancherRows"
          :key="rancher.id"
          tall
          class="dev-sidebar__rancher-row"
          @mouseenter="showRancher(rancher, $event)"
          @mouseleave="hideCard"
        >
          <!--
            The room on the cluster this Rancher runs on: one dot for the worse of memory and
            disk. No title attribute - the card says it, and a native tooltip over a card is two
            answers to one question.
          -->
          <template #glyph>
            <i
              v-if="rancher.room"
              class="dev-sidebar__dot"
              :class="`dev-sidebar__dot--${ rancher.room.health }`"
              data-testid="dev-rancher-room"
            />
          </template>
          <template #name>
            {{ rancher.name }}
          </template>
          <template #detail>
            <span
              v-if="rancher.kind === 'host' || rancher.phase === 'ready'"
              class="dev-sidebar__rancher-url"
            >{{ rancher.where }}</span>
            <template v-else>
              <span
                class="dev-sidebar__rancher-progress"
                :class="{ 'dev-sidebar__rancher-progress--error': rancher.phase === 'error' }"
                data-testid="dev-rancher-progress"
              >
                <i
                  v-if="rancher.phase !== 'error'"
                  class="icon icon-spinner icon-spin"
                />
                <i
                  v-else
                  class="icon icon-warning"
                />
                <span class="dev-sidebar__rancher-detail">{{ rancher.detail }}</span>
                <span
                  v-if="rancher.elapsed"
                  class="dev-sidebar__rancher-elapsed"
                >{{ rancher.elapsed }}</span>
              </span>
              <span
                v-if="rancher.phase !== 'removing'"
                class="dev-sidebar__steps"
              >
                <i
                  v-for="n in 4"
                  :key="n"
                  class="dev-sidebar__step"
                  :class="{
                    'dev-sidebar__step--done': n - 1 < rancher.step,
                    'dev-sidebar__step--now': n - 1 === rancher.step && rancher.phase !== 'error',
                    'dev-sidebar__step--error': n - 1 === rancher.step && rancher.phase === 'error',
                  }"
                />
              </span>
            </template>
          </template>
        </NavRow>
      </div>
    </div>
    <!--
      The card for whichever Rancher the pointer is on: the same card the workspace rows use
      (HoverCard), so both read the same. The row's actions are in it rather than on the row -
      a control that is only there while the pointer is on the row is a control you chase.
    -->
    <HoverCard
      v-if="card"
      :card="card"
      @keep="keepCard"
      @hide="hideCard"
      @drop="dropCard"
    >
      <template
        v-if="card.item.room"
        #body
      >
        <Stack gap="1">
          <Row
            class="dev-sidebar__meter"
            gap="3"
          >
            <span class="dev-sidebar__meter-label">MEM</span>
            <span class="dev-sidebar__meter-track"><span
              class="dev-sidebar__meter-fill"
              :style="{ width: bar(card.item.room.memoryFree, card.item.room.memoryTotal) }"
            /></span>
            <span class="dev-sidebar__meter-value">{{ amount(card.item.room.memoryFree, card.item.room.memoryTotal) }}</span>
          </Row>
          <Row
            class="dev-sidebar__meter"
            gap="3"
          >
            <span class="dev-sidebar__meter-label">DISK</span>
            <span class="dev-sidebar__meter-track"><span
              class="dev-sidebar__meter-fill"
              :style="{ width: bar(card.item.room.diskFree, card.item.room.diskTotal) }"
            /></span>
            <span class="dev-sidebar__meter-value">{{ amount(card.item.room.diskFree, card.item.room.diskTotal) }}</span>
          </Row>
        </Stack>
      </template>
      <template #actions>
        <button
          v-if="card.item.url"
          type="button"
          class="dev-sidebar__tool"
          :class="{ 'dev-sidebar__tool--done': copied[card.item.id] }"
          :title="copied[card.item.id] ? 'Copied' : 'Copy the address'"
          data-testid="dev-rancher-copy"
          @click="copyRancher(card.item)"
        >
          <i
            class="icon"
            :class="copied[card.item.id] ? 'icon-checkmark' : 'icon-copy'"
          />
        </button>
        <a
          v-if="card.item.url && card.item.kind !== 'host'"
          class="dev-sidebar__tool"
          :href="card.item.url"
          target="_blank"
          rel="noopener noreferrer"
          title="Open it"
        >
          <i class="icon icon-external-link" />
        </a>
        <button
          v-if="card.item.kind !== 'host' && card.item.phase !== 'removing'"
          type="button"
          class="dev-sidebar__tool dev-sidebar__tool--danger"
          title="Delete this Rancher, with its cluster and node"
          data-testid="dev-rancher-delete"
          @click="askDeleteRancher(card.item)"
        >
          <i class="icon icon-delete" />
        </button>
      </template>
    </HoverCard>
    <DevDialog
      v-if="deletingRancher"
      :title="`Delete the Rancher ${ deletingRancher.name }?`"
      :message="deleteRancherMessage()"
      confirm-label="Delete"
      :danger="true"
      @confirm="deleteRancher"
      @cancel="deletingRancher = null; deletingShares = []"
    />
    <!--
      Naming it was never the whole question. Which version it runs and whether it is Prime are
      decided once, at create: the image is baked into the instance's values and changing it
      afterwards is a re-provision, so a confirm dialog with nothing but Create was asking the
      easy half and defaulting the rest.
    -->
    <DevModal
      v-if="cleanup"
      size="medium"
      title="Delete merged workspaces"
      data-testid="dev-merged-modal"
      @close="cleanup.busy || (cleanup = null)"
    >
      <div class="dev-sidebar__cleanup">
        <p class="text-muted">
          Their pull requests are merged or closed. Deleting a workspace takes its pods, tools and tree; the PR and the
          conversations' transcripts stay.
        </p>
        <label
          v-for="w in mergedWorkspaces"
          :key="w.name"
          class="dev-sidebar__cleanup-row"
        >
          <input
            type="checkbox"
            :checked="cleanup.picked.includes(w.name)"
            :disabled="cleanup.busy"
            @change="toggleCleanup(w.name)"
          >
          <span class="dev-sidebar__cleanup-title">{{ w.title }}</span>
          <span class="text-muted dev-sidebar__cleanup-meta">{{ w.kind }} · {{ w.closed ? 'Closed' : 'Merged' }}</span>
          <i
            v-if="cleanup.done.includes(w.name)"
            class="icon icon-checkmark dev-sidebar__cleanup-done"
          />
          <span
            v-else-if="cleanup.failed[w.name]"
            class="dev-sidebar__cleanup-failed"
          >{{ cleanup.failed[w.name] }}</span>
        </label>
      </div>
      <template #footer>
        <button
          type="button"
          class="btn role-primary bg-error"
          data-testid="dev-merged-delete"
          :disabled="cleanup.busy || !cleanup.picked.length"
          @click="runCleanup"
        >
          <i
            v-if="cleanup.busy"
            class="icon icon-spinner icon-spin"
          />
          {{ cleanup.busy ? `Deleting ${ cleanup.done.length + 1 } of ${ cleanup.picked.length }…` : `Delete ${ cleanup.picked.length }` }}
        </button>
        <button
          type="button"
          class="btn role-secondary"
          :disabled="cleanup.busy"
          @click="cleanup = null"
        >
          Cancel
        </button>
      </template>
    </DevModal>
    <DevModal
      v-if="askingRancher"
      title="Create a Rancher"
      @close="askingRancher = false"
    >
      <form
        class="dev-sidebar__form"
        @submit.prevent="makeRancher"
      >
        <label class="dev-sidebar__field">
          <span class="dev-sidebar__field-label">Name</span>
          <input
            v-model="proposedRancher"
            class="dev-sidebar__input"
            type="text"
            autofocus
          >
          <span class="dev-sidebar__field-help">{{ rancherHint(proposedRancher) }}</span>
        </label>

        <fieldset class="dev-sidebar__field">
          <span class="dev-sidebar__field-label">Build</span>
          <label
            v-for="registry in registries()"
            :key="registry.id"
            class="dev-sidebar__radio"
          >
            <input
              v-model="rancherRegistry"
              type="radio"
              :value="registry.id"
            >
            <span>
              <span class="dev-sidebar__radio-label">{{ registry.label }}</span>
              <span class="dev-sidebar__field-help">{{ registry.help }}</span>
            </span>
          </label>
        </fieldset>

        <div class="dev-sidebar__field">
          <span class="dev-sidebar__field-label">Version</span>
          <!--
            A text field, because a floating tag and a build nobody released are all legitimate and
            a select would make the list the limit rather than the convenience. The list is the
            Build's own (see rancherVersionsFor), which is why Build comes first: Docker Hub's
            `head` is not a tag on the SUSE registries, and offering it there made Ranchers that
            never started. The list is DRAWN rather than hidden in a `<datalist>`: a datalist
            shows nothing until you have typed a letter that happens to match, so a field
            offering twenty-nine versions looked like a field offering one. The reviewers field
            had the same fault and lost its datalist for the same reason.
          -->
          <input
            v-model="rancherVersion"
            class="dev-sidebar__input"
            type="text"
            :placeholder="rancherVersionList[0]?.tag || ''"
          >
          <span class="dev-sidebar__field-help">
            {{ readingReleases ? 'Reading the versions…' : 'Any tag of the Rancher server image from this build\'s registry; these are the ones there are.' }}
          </span>
          <ul
            v-if="rancherVersionList.length"
            class="dev-sidebar__versions"
          >
            <li
              v-for="v in rancherVersionList"
              :key="v.tag"
            >
              <button
                type="button"
                class="dev-sidebar__version"
                :class="{ 'dev-sidebar__version--on': v.tag === rancherVersion }"
                @click="rancherVersion = v.tag"
              >
                <span class="dev-sidebar__version-tag">{{ v.tag }}</span>
                <span
                  v-if="v.note"
                  class="dev-sidebar__version-note"
                >{{ v.note }}</span>
              </button>
            </li>
          </ul>
        </div>


      </form>
      <!--
        Answer first in the markup, rightmost on the screen - the footer is `row-reverse`.
        Create is a `button` rather than the form's `submit` now that it sits outside the form,
        and calls the same handler; Enter in a field still submits, which is what the form is
        for.
      -->
      <template #footer>
        <button
          type="button"
          class="btn role-primary btn-sm"
          :disabled="!proposedRancher.trim()"
          @click="makeRancher"
        >
          Create
        </button>
        <button
          type="button"
          class="btn role-secondary btn-sm"
          @click="askingRancher = false"
        >
          Cancel
        </button>
      </template>
    </DevModal>
    <div
      v-if="error"
      class="dev-sidebar__error"
    >
      {{ error }}
    </div>

    <!-- The things that are not workspaces, out of the way of the things that are. -->
    <div class="dev-sidebar__globals">
      <template
        v-for="global in shownGlobals"
        :key="global.label"
      >
        <button
          v-if="global.action"
          type="button"
          :aria-label="global.label"
          :data-testid="`dev-nav-${ global.action }`"
          @click="$emit(global.action)"
        >
          <component
            :is="global.mark"
            v-if="global.mark"
            class="icon dev-sidebar__globals-mark"
          />
          <i
            v-else
            class="icon"
            :class="global.icon"
          />
          <span class="dev-sidebar__globals-label">{{ global.label }}</span>
        </button>
        <router-link
          v-else
          v-clean-tooltip="global.label"
          :to="globalTo(global.route)"
          :aria-label="global.label"
          :class="{ 'dev-sidebar__globals--current': isGlobalActive(global.route) }"
        >
          <ClaudeLogo
            v-if="global.logo"
            class="icon"
          />
          <!-- A drawing of this product's own, for the entries Rancher's icon font cannot name. -->
          <component
            :is="global.mark"
            v-else-if="global.mark"
            class="icon dev-sidebar__globals-mark"
          />
          <i
            v-else
            class="icon"
            :class="global.icon"
          />
          <!-- The label is the icon's tooltip on a laptop, and there are no tooltips on a
               phone: at drawer width these become a labelled list instead. -->
          <span class="dev-sidebar__globals-label">{{ global.label }}</span>
        </router-link>
      </template>
    </div>
    <!--
      What the machine has left.
      The same two bars the harness at code.ourhome.dev carried, in the same place: the foot of
      the column, where they are readable at a glance and in nobody's way. Hidden until the
      first answer arrives rather than drawn empty, because an empty bar reads as "nothing left".
    -->
    <div
      v-if="(stats && stats.ok) || usageBars.length"
      class="dev-sidebar__stats"
    >
      <!--
        The plan's weekly allowance first, above what the machine has left: the other thing that
        runs out. A percentage rather than bytes, and the reset in the hover. See usageBars.
      -->
      <div
        v-for="bar in usageBars"
        :key="bar.label"
        class="dev-sidebar__stat"
        :title="bar.title"
      >
        <span class="dev-sidebar__stat-label">{{ bar.label }}</span>
        <span
          class="dev-sidebar__stat-bar"
          role="progressbar"
          :aria-label="`${ bar.label } weekly usage`"
          :aria-valuenow="bar.percent"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuetext="bar.title"
        >
          <span
            class="dev-sidebar__stat-fill"
            :class="{ 'dev-sidebar__stat-fill--warn': bar.percent > 80 }"
            :style="{ width: `${ Math.min(100, bar.percent) }%` }"
          />
        </span>
        <span class="dev-sidebar__stat-value">{{ bar.value }}</span>
      </div>
      <div
        v-for="bar in (stats && stats.ok ? bars : [])"
        :key="bar.label"
        class="dev-sidebar__stat"
        :title="`${ bar.label }: ${ bytes(bar.used) } of ${ bytes(bar.total) } used (${ bar.percent }%)`"
      >
        <span class="dev-sidebar__stat-label">{{ bar.label }}</span>
        <span
          class="dev-sidebar__stat-bar"
          role="progressbar"
          :aria-label="`${ bar.label } used`"
          :aria-valuenow="bar.percent"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuetext="`${ bytes(bar.used) } of ${ bytes(bar.total) }, ${ bar.percent }%`"
        >
          <span
            class="dev-sidebar__stat-fill"
            :class="{ 'dev-sidebar__stat-fill--warn': bar.percent > 80 }"
            :style="{ width: `${ bar.percent }%` }"
          />
        </span>
        <span class="dev-sidebar__stat-value">{{ bytes(bar.used) }}</span>
      </div>
    </div>
  </nav>
</template>

<style lang="scss" scoped>
  // The narrow scrollbar the Focus view uses (design/focus.css): a column 250px wide has no room
  // for a full-width bar beside every row. Its color is design/scrollbars.css's: shown only while it scrolls.
  @mixin thin-scroll {
    scrollbar-width: thin;
  }

/*
 * The resource bars at the foot of the column.
 *
 * `margin-top: auto` is what pins them to the bottom however short the workspace list is. The
 * numbers are tabular so the two rows line up with each other instead of shuffling by a pixel
 * every time a digit changes - these update on a beat, and jitter at the edge of vision is the
 * whole reason a reading like this becomes annoying.
 */
.dev-sidebar__stats {
  margin-top:     auto;
  display:        flex;
  flex-direction: column;
  gap:            6px;
  padding:        var(--dev-space-4) var(--dev-nav-pad-r) var(--dev-space-4) var(--dev-nav-pad-l);
  border-top:     1px solid var(--border);
}

.dev-sidebar__stat {
  display:     flex;
  align-items: center;
  gap:         8px;
}

.dev-sidebar__stat-label {
  font-size:      10px;
  letter-spacing: 0.06em;
  color:          var(--muted);
  // Wide enough for CLD, AGY, MEM, DISK so all four bars start on the same vertical edge.
  width:          30px;
  flex-shrink:    0;
}

.dev-sidebar__stat-bar {
  flex:          1;
  height:        4px;
  min-width:     0;
  background:    var(--disabled-bg);
  border-radius: 2px;
  overflow:      hidden;
}

.dev-sidebar__stat-fill {
  display:       block;
  height:        100%;
  /*
   * The accent, which is what the meter in the hover card above already fills with.
   *
   * Not `--muted`: that is Rancher's `$disabled`, and the track behind it is `--disabled-bg`,
   * the same colour ten percent darker. A fill has to be visible against its own track, and
   * those two are the one pair in the palette that is not.
   *
   * It was `--muted-text`, which exists in neither Rancher's themes nor this extension's
   * tokens. An undefined custom property makes the whole declaration invalid, so the fill had
   * no background at all and the bar drew empty at every value - with the right number sitting
   * beside it, which is what made it look like a data problem rather than a colour one.
   */
  background:    var(--dev-accent);
  border-radius: 2px;
  // A second, not instant: a bar that jumps reads as a glitch, and nothing here is urgent.
  transition:    width 1s ease;
}

.dev-sidebar__stat-fill--warn { background: var(--error); }

.dev-sidebar__stat-value {
  font-size:            10px;
  color:                var(--muted);
  width:                52px;
  text-align:           right;
  flex-shrink:          0;
  font-variant-numeric: tabular-nums;
}

  // Rancher's own step, the same one DevList's metrics come from.
  // The product's left column, shared with the pages and the top bar. See DevList for why this
  // is not a number of its own.
  $rail: var(--dev-inset);
  // The scale, not a number of this file's own: this was 8px and the list beside it was 8px
  // for the same reason, which is what a scale is for.
  $gap: var(--dev-space-3);

  .dev-sidebar {
    display:        flex;
    flex-direction: column;
    height:         100%;
    min-height:     0;
    overflow:       hidden;
    border-right:   1px solid var(--nav-border, var(--border));
    background:     var(--nav-bg, var(--body-bg));

    // The find box and the heading on top, fixed; the rows under them scroll. See the template.
    &__workspaces {
      flex:           1 1 auto;
      display:        flex;
      flex-direction: column;
      min-height:     0;
    }

    &__scroll {
      flex:       1 1 auto;
      min-height: 0;
      overflow-y: auto;
      // Nothing here is meant to be scrolled sideways: a name too long for the column is
      // truncated, and a popover is sized to fit it.
      overflow-x: hidden;
      @include thin-scroll;
    }

    /*
     * The find box: a row of this column, not a control dropped on top of one.
     *
     * It had a box of its own - a border and a radius, inset by numbers that were nobody
     * else's - which made two frames inside one column and started the typing a few pixels
     * right of every name under it. So it takes the column's own grammar instead, the one
     * NavHead and NavRow are built on: the row height, the same left inset, and a leading
     * glyph slot exactly one inset wide with the same gap after it, which is the rule that
     * makes every name in the nav start at the same x. The search icon sits in that slot, so
     * what you type lines up with what it is filtering.
     *
     * No border. The column has a hairline under this row already and one line is enough to
     * say the box is not a workspace; the focus is said by the icon taking the accent and the
     * row lifting a shade, the way a row under the pointer does.
     */
    /*
     * The row is the field: edge to edge, with nothing beside it.
     *
     * The glyph used to hold a slot of its own on the LEFT, which cost the box the width of the
     * inset and read as an icon next to an input rather than as one control. It is the suffix
     * now - inside the box, at the far right - and the typing area is the whole column.
     *
     * Which leaves the inset to the input's own padding, so the placeholder and what is typed
     * still start where the workspace names below start. That alignment is the reason the glyph
     * was ever given a slot; moving it does not have to cost it.
     */
    &__find {
      display:       flex;
      align-items:   center;
      flex:          0 0 auto;
      gap:           var(--dev-nav-gap);
      min-height:    var(--dev-row);
      padding:       0 var(--dev-nav-pad-r) 0 var(--dev-nav-pad-l);
      border-bottom: 1px solid var(--border);

      &:focus-within {
        background: var(--dev-row-hover, var(--default-hover-bg, transparent));

        .dev-sidebar__find-icon { color: var(--dev-accent, var(--link)); }
      }
    }

    &__find-input {
      flex:        1 1 auto;
      min-width:   0;
      color:       var(--body-text);
      font-size:   13px;
      line-height: 16px;

      &::placeholder { color: var(--muted); }
      &:focus { outline: none; box-shadow: none; }

      // The browser's own clear control, which is a second × beside ours and does not match it.
      &::-webkit-search-cancel-button { appearance: none; }
    }

    /*
     * Flat, and written from the nav down so it stays that way.
     *
     * Rancher's global `input:not([type='checkbox']):not([type='radio'])` rule sets min-height,
     * padding, border, border-radius and background, which outranks a single class selector.
     * Qualifying with the sidebar class wins without `!important` so the field keeps the exact
     * row height and column inset of NavHead and NavRow below it.
     */
    & &__find-input {
      height:        var(--dev-row);
      min-height:    0;
      margin:        0;
      padding:       0;
      border:        none;
      border-radius: 0;
      background:    transparent;
      box-shadow:    none;
      box-sizing:    border-box;
    }

    /*
     * The trailing slot: 20px square at var(--dev-space-4) from the right edge so it lines up
     * with NavHead's 20px + button directly below it, and stays the same box when the × replaces
     * the magnifier.
     */
    &__find-icon,
    &__find-clear {
      display:         inline-flex;
      align-items:     center;
      justify-content: center;
      flex:            0 0 var(--dev-nav-action);
      width:           var(--dev-nav-action);
      height:          var(--dev-nav-action);
      min-height:      0;
      margin:          0;
      padding:         0;
      border:          none;
      background:      none;
      color:           var(--muted);
    }

    &__find-icon { font-size: 12px; }

    &__find-clear {
      border-radius: var(--dev-r-xs);
      cursor:        pointer;

      .icon { margin: 0; font-size: 11px; }
      &:hover { color: var(--body-text); background: var(--default-hover-bg, transparent); }
    }

    // The merged workspaces' offer: aligned with the text rail and with its dismiss × in the trailing rail.
    &__merged {
      display:     flex;
      align-items: center;
      gap:         var(--dev-space-2);
      padding:     var(--dev-space-1) var(--dev-nav-pad-r) var(--dev-space-1) calc(var(--dev-nav-pad-l) + var(--dev-row-glyph) + var(--dev-nav-gap));
      color:       var(--muted);
      font-size:   12px;
    }

    &__merged-go {
      padding:    0;
      border:     0;
      background: none;
      color:      var(--link);
      font-size:  12px;
      cursor:     pointer;

      &:hover, &:focus-visible { text-decoration: underline; }
    }

    &__merged-hide {
      display:         inline-flex;
      align-items:     center;
      justify-content: center;
      flex:            0 0 var(--dev-nav-action);
      width:           var(--dev-nav-action);
      height:          var(--dev-nav-action);
      min-height:      0;
      margin-left:     auto;
      padding:         0;
      border:          0;
      border-radius:   var(--r-sm);
      background:      none;
      color:           var(--muted);
      cursor:          pointer;

      .icon { margin: 0; font-size: 10px; }
      &:hover, &:focus-visible { color: var(--body-text); background: var(--default); }
    }

    // Aligned with the shared text rail so empty/stale notices sit right under the section labels.
    &__find-none {
      padding:   var(--dev-space-2) var(--dev-nav-pad-r) var(--dev-space-2) calc(var(--dev-nav-pad-l) + var(--dev-row-glyph) + var(--dev-nav-gap));
      color:     var(--muted);
      font-size: 12px;
    }

    // The template, above the clusters its workspaces are on. Same metrics as a DevList heading,
    // because it is the same kind of line one level up.
    // The heading itself is NavHead's. The rule above it is not: it is about this section
    // sitting under the list, which is something only this file knows.
    &__ranchers-head {
      border-top: 1px solid var(--nav-border, var(--border));
    }

    // The clusters under it, indented by one rail so the nesting is visible without a line.
    &__cluster {
      padding-left: $rail;
    }

    // The two bars in a Rancher's card: a label, a track, and the number, on one line each.
    &__meter { min-width: 230px; }


    /*
     * The pinned block under the scrolling list.
     *
     * `0 1 auto` rather than `0 0 auto`, and able to scroll itself. The root is
     * `overflow: hidden`, so a block that cannot shrink and does not fit is not scrolled to -
     * it is cut off, and there is no way to reach it.
     */
    &__ranchers {
      flex:           0 1 auto;
      display:        flex;
      flex-direction: column;
      min-height:     0;
      background:     var(--nav-bg, var(--body-bg));
    }

    // The rows under the Ranchers heading, which is fixed above them as the Workspaces one is.
    &__ranchers-list {
      flex:       0 1 auto;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
      @include thin-scroll;
    }

    // The row's box, its insets and its two lines are NavRow's (see NavRow.vue and the
    // --dev-row tokens): a Rancher row and a workspace row are the same row, which is the whole
    // point of that component. What is left here is what is particular to a Rancher.
    &__rancher-row {
      &:hover { background: var(--nav-hover, var(--accent-btn)); }
    }



    &__tool {
      display:         inline-flex;
      align-items:     center;
      justify-content: center;
      width:           20px;
      height:          20px;
      min-height:      0;
      padding:         0;
      border:          0;
      border-radius: var(--dev-r-ctl);
      background:      none;
      color:           var(--muted);
      font-size:       12px;
      line-height:     1;
      cursor:          pointer;
      text-decoration: none;

      &:hover { color: var(--link); background: var(--accent-btn); }
      &--danger:hover { color: var(--error); }
      &--done, &--done:hover { color: var(--success); }
    }

    &__rancher-name {
      font-size:      12px;
      font-weight:    600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    &__rancher-progress {
      display:     flex;
      align-items: center;
      gap:         4px;
      min-width:   0;
      font-size:   11px;
      color:       var(--muted);

      .icon { flex: 0 0 auto; font-size: 10px; }
      &--error { color: var(--error); }
    }

    &__rancher-detail {
      min-width:     0;
      overflow:      hidden;
      text-overflow: ellipsis;
      white-space:   nowrap;
    }

    &__rancher-elapsed {
      flex:        0 0 auto;
      font-family: monospace;
      opacity:     0.8;
    }

    &__steps {
      display:    flex;
      gap:        3px;
      margin-top: 3px;
    }

    &__step {
      display:       block;
      width:         14px;
      height:        3px;
      border-radius: var(--dev-r-xs);
      background:    var(--border);

      &--done { background: var(--success); }
      &--now { background: var(--primary); animation: dev-step-pulse 1.2s ease-in-out infinite; }
      &--error { background: var(--error); }
    }

    &__rancher-url {
      font-size:     11px;
      color:         var(--muted);
      font-family:   monospace;
      white-space:   nowrap;
      overflow:      hidden;
      text-overflow: ellipsis;
    }

    &__dot {
      display:       block;
      width:         8px;
      height:        8px;
      border-radius: 50%;
      background:    var(--status-done);

      &--warn { background: var(--status-input); }
      &--error { background: var(--status-error); }
    }

    &__cluster-issue {
      font-size:     11px;
      color:         var(--muted);
      white-space:   nowrap;
      overflow:      hidden;
      text-overflow: ellipsis;
      margin:        1px 0 3px;

      &--warn { color: var(--status-input); }
      &--error { color: var(--status-error); }
    }

    &__meter-label {
      flex:        0 0 34px;
      color:       var(--muted);
      font-family: monospace;
      font-size:   11px;
    }

    &__meter-track {
      flex:          1 1 auto;
      // A bar needs a length to mean anything: in the card the label and the figure took what
      // they needed and left the bar a sliver, which reads as a bar at nearly nothing whatever
      // the number beside it says.
      min-width:     90px;
      overflow:      hidden;
      height:        6px;
      border-radius: var(--dev-r-xs);
      background:    var(--border);
    }

    &__meter-fill {
      display:    block;
      height:     100%;
      background: var(--dev-accent);
      transition: width 0.6s ease;
    }

    &__meter-value {
      flex:        0 0 auto;
      min-width:   88px;
      text-align:  right;
      font-size:   11px;
      font-variant-numeric: tabular-nums;
    }

    /*
     * Where a failure is said, which has to be somewhere it is read.
     *
     * It was a line near the bottom of a column that clips its overflow, so on a phone it was
     * below the fold: `deleteWorkspace` refusing with "Nothing was deleted: this dashboard
     * cannot find an Installation called ... any more" looked exactly like a delete that did
     * nothing and said nothing. Sticky to the bottom of the sidebar so it is in view wherever
     * the list is scrolled to, and coloured like the error it is.
     */
    &__error {
      position:      sticky;
      bottom:        0;
      z-index:       2;
      padding:       $gap $rail;
      border-top:    1px solid var(--error);
      background:    var(--error-banner-bg, var(--nav-bg, var(--body-bg)));
      color:         var(--error);
      font-size:     12px;
    }

    // The sparkle is a drawing rather than a glyph, so it takes its size from here rather than
    // from the icon font.

    &__globals-mark { font-size: 17px; }

    &__globals-label { display: none; }

    &__globals {
      display:         flex;
      align-items:     center;
      justify-content: center;
      gap:             $gap;
      padding:         $gap;
      border-top:      1px solid var(--nav-border, var(--border));

      // One box for all four, so they read as a set: same size, same radius, same hover, and
      // the button reset so it cannot inherit a different weight from the user agent. The
      // min-height is part of that reset: a shell rule gives every BUTTON a 40px minimum, which
      // beats a height and left the Terminal button 28x40 in a row of 28x28 links.
      a,
      button {
        display:         flex;
        align-items:     center;
        justify-content: center;
        width:           28px;
        height:          28px;
        min-height:      28px;
        margin:          0;
        padding:         0;
        border:          none;
        border-radius:   var(--dev-r-ctl);
        background:      transparent;
        color:           var(--body-text);
        font:            inherit;
        line-height:     1;
        appearance:      none;
        cursor:          pointer;
        // These are icons, and the shell underlines every anchor on hover. An underline under a
        // glyph is a line under a picture.
        text-decoration: none;

        &:hover,
        &:focus {
          text-decoration: none;
        }

        .icon {
          font-size: 16px;
        }

        &:hover {
          background: var(--nav-hover, var(--accent-btn));
        }

        // Here rather than as &--current beside the block: that compiles to one class and loses
        // to `.dev-sidebar__globals a`'s transparent background, so no entry ever looked current.
        &.dev-sidebar__globals--current {
          background:  var(--nav-hover, var(--accent-btn));
          font-weight: 600;
        }
      }
    }
  }

@keyframes dev-step-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

/* ── Phones: the drawer.
   The links that are icons on a laptop are the product's whole navigation, and at the bottom
   of a drawer, unlabelled, they are neither. They go to the top with their names on. */
@media (max-width: 760px) {
  .dev-sidebar {
    /*
     * One scroll container, not three.
     *
     * On a laptop this is a column with a scrolling middle and a block pinned under it. In the
     * drawer there is not the height for that: the globals move to the top (`order: -1` below),
     * which leaves the last section as the last child of a box that hides its overflow, and it
     * was simply cut off the bottom - present, and unreachable. So the drawer scrolls as one
     * column and every section is reachable by scrolling to it.
     */
    overflow-y: auto;

    &__workspaces,
    &__scroll,
    &__ranchers,
    &__ranchers-list {
      flex:       0 0 auto;
      overflow-y: visible;
    }

    &__globals {
      order:          -1;
      display:        flex;
      flex-direction: column;
      align-items:    stretch;
      gap:            0;
      padding:        var(--dev-space-2) 0;
      border-top:     0;
      border-bottom:  1px solid var(--border);

      /*
       * The same column as everything below them.
       *
       * These had a 20px inset and a 10px gap against the section headings' 16px and 6px, so
       * the drawer had two left edges for its icons and two more for its text - four columns in
       * a panel 300px wide. The rail is where a row starts and the glyph slot is how far its
       * label is from that, so using both here is what makes a nav row and a workspace row line
       * up rather than nearly line up.
       */
      a,
      button {
        display:         flex;
        align-items:     center;
        justify-content: flex-start;
        gap:             var(--dev-nav-gap);
        width:           auto;
        // Not a fixed height: a thumb needs 44, and a label that wraps needs more than that.
        min-height:      48px;
        padding:         0 var(--dev-nav-pad-r) 0 var(--dev-nav-pad-l);
        border-radius:   0;
      }

      .icon, svg {
        flex:            0 0 var(--dev-row-glyph);
        width:           var(--dev-row-glyph);
        height:          var(--dev-row-glyph);
        // The shell puts 6px after an icon in a BUTTON, and Conversations is the one row that is
        // a button: its label sat 6px right of the five above it.
        margin:          0;
        font-size:       16px;
        display:         inline-flex;
        align-items:     center;
        justify-content: center;
      }
    }

    &__globals-label {
      display:   block;
      font-size: 13px;
    }

    // A row a thumb can hit, in the lists as well.
    &__row, &__rancher-row { padding-top: var(--dev-space-3); padding-bottom: var(--dev-space-3); }

  }
}

/*
 * The create form, at the TOP LEVEL rather than inside `.dev-sidebar`.
 *
 * DevModal teleports to <body>, so the dialog is not a descendant of this component's root
 * element and a selector nested under `.dev-sidebar` compiles to `.dev-sidebar .dev-sidebar__form`
 * and matches nothing. Scoping still applies - Vue puts the scope attribute on the teleported
 * nodes too - it is only the ancestor that is gone. The chooser in WorkspaceTools is written out
 * here for the same reason, and learned it the same way.
 */
.dev-sidebar__form {
  display:        flex;
  flex-direction: column;
  gap:            18px;
  min-width:      min(420px, 80vw);
}

/* The merged workspaces' cleanup, teleported like the form above: one row per workspace, a box to pick it. */
.dev-sidebar__cleanup {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-2);

  p { margin: 0 0 var(--dev-space-2); }
}

.dev-sidebar__cleanup-row {
  display:     flex;
  align-items: baseline;
  gap:         var(--dev-space-2);
  margin:      0;
  cursor:      pointer;

  input { flex: 0 0 auto; }
}

.dev-sidebar__cleanup-title {
  flex:          1 1 auto;
  overflow:      hidden;
  text-overflow: ellipsis;
  white-space:   nowrap;
  min-width:     0;
}

.dev-sidebar__cleanup-meta {
  flex:        0 0 auto;
  white-space: nowrap;
}

.dev-sidebar__cleanup-done { color: var(--success); }
.dev-sidebar__cleanup-failed { color: var(--error); font-size: 12px; }

.dev-sidebar__field {
  display:        flex;
  flex-direction: column;
  gap:            4px;
  margin:         0;
  padding:        0;
  border:         none;
}

.dev-sidebar__field-label {
  color:          var(--muted);
  font-size:      12px;
  font-weight:    600;
  letter-spacing: .04em;
  text-transform: uppercase;
}

.dev-sidebar__input {
  width:         100%;
  min-height:    0;
  padding:       6px 10px;
  border:        1px solid var(--border);
  border-radius: var(--r-sm);
  background:    var(--input-bg, var(--box-bg));
  color:         var(--body-text);
  font-size:     14px;
}

.dev-sidebar__field-help {
  color:     var(--muted);
  font-size: 12px;

  &--warn { color: var(--status-input); }
}

/*
 * The versions, as a list you can read. Scrolls at about six rows: the whole point is that the
 * choices are visible, and a list that pushes the Create button off the dialog has traded one
 * invisible thing for another.
 */
.dev-sidebar__versions {
  display:        flex;
  flex-direction: column;
  gap:            2px;
  max-height:     190px;
  margin:         4px 0 0;
  padding:        4px;
  border:         1px solid var(--border);
  border-radius:  var(--r-sm);
  background:     var(--box-bg);
  list-style:     none;
  overflow-y:     auto;
}

.dev-sidebar__version {
  display:       flex;
  align-items:   baseline;
  gap:           10px;
  width:         100%;
  min-height:    0;
  padding:       4px 8px;
  border:        none;
  border-radius: var(--r-sm);
  background:    transparent;
  color:         var(--body-text);
  font-size:     13px;
  text-align:    left;
  cursor:        pointer;

  &:hover { background: var(--dropdown-hover-bg, var(--default-hover-bg)); }

  &--on {
    background:  var(--dropdown-hover-bg, var(--default-hover-bg));
    font-weight: 600;
  }
}

.dev-sidebar__version-tag { font-family: var(--pr-mono, monospace); }

.dev-sidebar__version-note {
  color:     var(--muted);
  font-size: 11px;
}

.dev-sidebar__radio {
  display:     flex;
  align-items: flex-start;
  gap:         8px;
  margin:      0;
  font-weight: 400;

  input { margin-top: 3px; }

  span { display: block; }
}

.dev-sidebar__radio-label {
  color:     var(--body-text);
  font-size: 14px;
}

</style>
