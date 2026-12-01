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
  listAllWorkspaces, takeRegistrar, deleteWorkspace, listClusters, readableBytes, refreshWorkspaceApis,
  runHousekeepingFallback
} from '../api';
import {
  listApps, reconcileUnrendered, releaseTerminating, ensureDefaultApp, workspaceInstance, RANCHER_SHARE_APP
} from '../apps';
import { ROLES, roleOf } from '../workspace-roles.mjs';
import { identityOf } from '../workspace-identity.mjs';
import {
  LEGACY_WORKSPACE_APPS, LABEL_CLUSTER, APP_INSTANCE, MY_WORK_ROUTE
} from '../config/constants';
import { FIRST_RUN_EMPTY } from '../first-run-copy.mjs';
import { readPrefs } from '../prefs';
import {
  listRanchers, setDefaultRancher, deleteRancherInstance, ensureRancherHosts, RANCHER_STEPS
} from '../ranchers';
import { watchSetups, handRancherToken } from '../workspace-service';
import {
  workspaceStatuses, agentLabel, statusLine, stageName, attentionTone, attentionReason, workspaceTitle, knownStatus, unread, loadSeen, attentionRank
} from '../workspace-status';
import { ensureCertControllers } from '../certs';
import DevList from './DevList.vue';
import DevDestinations from './DevDestinations.vue';
import UsageMeters from './UsageMeters.vue';
import DevDialog from './DevDialog.vue';
import { DEFAULT_RANCHER_VERSION } from '../apps-rancher';
import NavRow from './NavRow.vue';
import NavHead from './NavHead.vue';
import HoverCard from './HoverCard.vue';
import RancherAccess from './rancher/RancherAccess.vue';
import hoverCard from './hover-card';
import RancherPicker from './RancherPicker.vue';
import { NarrowMixin } from '../design/narrow';
import { headingPromptNow, refreshPromptFacts } from '../drawer-prompts';
import { onConversations } from '../conversations';
import { workspaceCostIn } from '../conversation-cost.mjs';
import { startAgentConversationWith } from '../overlay';
import {
  Box, Divider, Row, Stack, UiBanner, UiCopyText, UiDot, UiIcon, UiIconButton, UiInput, UiLink, UiNavItem, UiProgressBar, UiSpinner, UiText
} from '../ui';
import { note } from '../dev-log.mjs';
import { watch } from '../events';
import { requireSetup } from '../setup-status';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE, WORKSPACES_ROUTE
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

/** What a row says after its stage, the status line's own copy of the stage taken off the front so it is said once. */
function wordsAfterStage(words, stage) {
  return stage && words.startsWith(stage) ? words.slice(stage.length).replace(/^ · /, '') : words;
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

/** `?workspaces-preview=none` draws the list as a Rancher with no workspace has it, for captures; it changes nothing. */
const WORKSPACES_PREVIEW = typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('workspaces-preview') || '');

export default {
  name: 'DevSidebar',

  components: {
    Box, Divider, DevList, DevDestinations, UsageMeters, Stack, Row, DevDialog, RancherPicker, NavRow, NavHead, HoverCard, RancherAccess, UiBanner, UiCopyText, UiDot, UiIcon, UiIconButton, UiInput, UiLink, UiNavItem, UiProgressBar, UiSpinner, UiText
  },

  mixins: [hoverCard, NarrowMixin],

  props: {
    /**
     * Where it is drawn (2026-11-30: the workspaces left the desktop's navigation for a page of their own, for now).
     *
     * - `nav`: the column it always was: Dev's pages, the workspaces, the Ranchers and the meters.
     * - `page`: the Workspaces page: the search and the workspaces as full-width rows (the Ranchers are the footer's),
     *   and none of the chores below, which the shell's own copy runs.
     * - `quiet`: draws nothing but the Rancher picker, and does the chores: the shell keeps one mounted on a desktop,
     *   because the picker, a setup's Rancher token and the reconciles have to run on every page of the product.
     * - `drawer`: the phone's drawer: Dev's pages and the meters, and the chores.
     * - `footer`: the desktop footer's Ranchers, each its health, name and address with its card on hover, and the
     *   chores (the shell's copy on a desktop, `quiet` drawn).
     */
    mode: {
      type:      String,
      default:   'nav',
      validator: (v) => ['nav', 'page', 'quiet', 'drawer', 'footer'].includes(v),
    },
  },

  /**
   * `conversations`: the phone's way to the terminal drawer's conversations was pressed. The
   * shell owns the drawer this sits in, so it closes that and opens the list (GlobalConversations).
   */
  emits: ['conversations'],

  data() {
    return {
      /** dev-api's `/conversations` as last heard, for what each workspace's conversations cost (its card). */
      heard:        null,
      /** Whether the record of what has been seen has been read; until then nothing is new. */
      seenLoaded:   false,
      workspaces:   cache.workspaces,
      clusters:     cache.clusters,
      ranchers:     cache.ranchers,
      defaultRancher: cache.defaultRancher,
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
      // The event socket's unwatch for the workspace registrar.
      stopRegistrar: null,
    };
  },

  computed: {
    /**
     * The Workspaces page with none yet says how to get one (2026-12-01b, N13): My Work's sentence, and My Work, where a
     * fix or a review starts. The column keeps its "None yet".
     */
    pageEmpty() {
      return this.mode === 'page' && !this.search.trim() ? FIRST_RUN_EMPTY.workspaces : '';
    },

    myWorkLink() {
      return { name: MY_WORK_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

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

    /** The column it always was: a desktop's `nav`, which fills and scrolls its own height. */
    column() {
      return this.mode === 'nav' && !this.narrow;
    },

    /** Whether the workspaces and the Ranchers are drawn: the column, and the Workspaces page. */
    lists() {
      return this.mode === 'nav' || this.mode === 'page';
    },

    /** Whether this copy does the chores; the Workspaces page's leaves them to the shell's. */
    chores() {
      return this.mode !== 'page';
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
      const mine = WORKSPACES_PREVIEW === 'none' ? [] : this.workspaces.filter((workspace) => {
        const app = known.get(workspace.app);

        return (LEGACY_WORKSPACE_APPS.includes(workspace.app) || !app || app.workspace) && this.hits(workspace);
      });
      const groups = this.rolesIn(mine);

      // While something is typed, a heading with nothing under it is noise - it says a part you
      // play rather than a result. With the box empty the headings stand whatever is in them,
      // because then they are the shape of the list rather than an answer to a question.
      return this.search.trim() ? groups.filter((group) => group.rows.length) : groups;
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
    // What each workspace's conversations have cost, for its card.
    this.stopHeard = onConversations((answer) => {
      this.heard = answer;
    });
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
    /*
     * Workspace setups. dev-api makes workspaces and starts their conversations itself; the one
     * thing it cannot do is mint a Rancher token, which takes a signed-in session. A setup that
     * needs one waits (`needs: 'rancher-token'`), and the one page that claims the mint mints it
     * one and hands it over (step 11: one token per wait, however many tabs) - which is all a page
     * does for a workspace's setup now.
     */
    this.stopSetups = this.chores ? watchSetups((setups) => {
      for (const setup of setups.filter((s) => s.state === 'waiting' && s.needs === 'rancher-token')) {
        handRancherToken(setup.name).catch(() => {});
      }
    }) : null;
    // Only while the tab is seen: a background tab's sweep is for no one (everyWhileShown).
    this.refreshTimer = everyWhileShown(() => this.refresh(), SWEEP_MS);
    // Where the column was scrolled to, back where it was.
    if (cache.scroll && this.$refs.scroll) {
      this.$refs.scroll.scrollTop = cache.scroll;
    }
  },

  beforeUnmount() {
    this.stopHeard?.();
    this.stopRegistrar?.();
    this.stopSetups?.();
    this.refreshTimer?.();
    cache.scroll = this.$refs.scroll?.scrollTop || 0;
  },

  methods: {
    /** A /registrar frame: the rows, and what is drawn from them. */
    takeList(doc) {
      const rows = takeRegistrar(doc);

      if (!rows) {
        return;
      }
      this.workspaces = rows;
      cache.workspaces = rows;
      rememberCache();
      workspaceStatuses(rows).catch(() => {});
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

        this.workspaces = workspaces;
        // Cheap on every poll: it returns what was last read and refreshes behind the row.
        // The reads behind the rows - the agents, and any status that is due - which write into the
        // store the rows are drawn from (`statuses` below). Nothing is copied back.
        workspaceStatuses(workspaces).catch(() => {});
        this.clusters = clusters;
        this.ranchers = ranchers;
        // Not from the Workspaces page's copy, which only reads: the shell's copy does these.
        if (this.chores) {
          // Every cluster that serves a share on a public name keeps a certificate controller, so
          // a share made by anything at all is certified without being told to be. Once per
          // cluster per page load; see certs.ts.
          ensureCertControllers(ranchers.filter((r) => r.kind === 'instance' && r.phase === 'ready' && r.clusterId).map((r) => r.clusterId)).catch(() => {});
          // And a Rancher that is up learns its own public name, which is the one thing its
          // Ingress could not be given when it was made. See ranchers.ts.
          ensureRancherHosts(this.$store, ranchers).catch(() => {});
        }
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
        if (!this.chores) {
          return;
        }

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
      // The address is the card's link (its body slot); a Rancher with none yet says where it is instead.
      const lines = [rancher.url ? '' : rancher.detail, rancher.room?.summary].filter(Boolean);

      // In the footer the card goes up from the row: beside it, it ran off the bottom of the window.
      this.openCard(rancher, event, { title: rancher.name, lines, side: this.mode === 'footer' ? 'above' : 'right' });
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

    /**
     * Open a heading's card: the prompt that makes one of what the section lists, where its `+` was
     * (make-prompts.mjs). On focus as well as hover, so the suggestion is not the pointer's alone.
     */
    showMakePrompt(kind, event) {
      const made = headingPromptNow(kind, DEFAULT_RANCHER_VERSION);

      this.openCard({ id: `make:${ kind }`, kind, make: made }, event, { label: `New ${ made.what }` });
      // The person's own top issue, read once My Work's data is in: the card names it rather than a literal (P4, R16).
      refreshPromptFacts().then(() => {
        if (this.card?.item?.id === `make:${ kind }`) {
          this.card.item.make = headingPromptNow(kind, DEFAULT_RANCHER_VERSION);
        }
      });
    },

    /** "prompting an agent": a new conversation in the panel with the card's prompt in its box, ready to send. */
    async promptAgent(item) {
      this.dropCard();
      // ── onboarding: the coding agent (and AWS / GitHub OAuth for a Rancher), asked for here if not set up ──
      if (item?.kind === 'rancher' && !await requireSetup(['aws', 'rancher-oauth'], 'Creating a Rancher provisions an EC2 instance in your AWS account.')) {
        return;
      }
      if (!await requireSetup(['agent'], 'Prompting an agent starts your coding agent.')) {
        return;
      }
      // ── end onboarding ──
      try {
        await startAgentConversationWith(item.make.prompt, `new-${ item.kind }`);
      } catch (e) {
        this.error = e?.message || String(e);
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
        // ── notifications: the browser refused the clipboard; said in the sidebar's own error line, not a growl ──
        this.error = `This browser would not copy the address. Copy it from here: ${ rancher.url }`;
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
        // ── notifications: no growl; the row already says "Removing, with its cluster and node" where it is ──
      } catch (e) {
        this.error = e.message || String(e);
        await this.refresh();
      }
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
        // What its conversations have cost: on the card rather than the workspace page, where it was clutter.
        const cost = this.heard ? workspaceCostIn(this.heard, workspace.name) : null;

        if (cost?.known) {
          lines.push(`Chats $${ cost.usd.toFixed(2) }`);
        }

        // The page's rows have the width for the whole title and for what the card says (DevList `wide`).
        const full = [workspaceTitle(workspace, title), workspace.cluster && workspace.cluster !== 'local' ? workspace.cluster : ''].filter(Boolean).join(' · ');

        return {
          key:    workspace.name,
          full,
          words:  wordsAfterStage(lines.join(' · '), status ? stageName(status) : ''),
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
          card:   { title: title || workspace.name, lines, links: status?.links || [] },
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
  <!-- `quiet` (the shell's copy on a desktop): the Rancher picker, which has to be mounted on every page, and nothing else. -->
  <RancherPicker v-if="mode === 'quiet'" />
  <Box
    v-else
    :as="mode === 'page' || mode === 'footer' ? 'section' : 'nav'"
    :aria-label="mode === 'page' ? 'Workspaces and Ranchers' : mode === 'footer' ? 'Ranchers' : undefined"
    :fill="column"
    :compact="narrow"
    :scroll="column ? 'y' : 'none'"
  >
    <!-- The column scrolls as a whole when it is shorter than its fixed parts (a short window, or the drawer open
         under it) rather than letting the workspace section collapse under the Ranchers heading. -->
    <!-- Registered by whichever copy the shell keeps; the Workspaces page's must not take it over and drop it. -->
    <RancherPicker v-if="mode !== 'page'" />
    <template v-if="(narrow && mode === 'nav') || mode === 'drawer'">
      <DevDestinations
        layout="list"
        :workspaces="mode === 'drawer'"
        @conversations="$emit('conversations')"
      />
      <Divider />
    </template>
    <!-- Never shorter than its search, its heading and about two rows of the list. -->
    <Box
      v-if="lists"
      :fill="column"
      :min-height="column ? '150px' : ''"
    >
      <Stack
        gap="1"
        :fill="column"
      >
        <UiInput
          v-model="search"
          variant="flush"
          type="search"
          icon="icon-search"
          clearable
          placeholder="Find a workspace"
          aria-label="Find a workspace by title, issue or PR number"
          @keydown.esc.prevent="search = ''"
        />
        <NavHead
          label="Workspaces"
          icon="icon-folder"
          hint
          :open="card?.item?.id === 'make:workspace'"
          tabindex="0"
          data-testid="dev-workspaces-head"
          @mouseenter="showMakePrompt('workspace', $event)"
          @mouseleave="hideCard"
          @focus="showMakePrompt('workspace', $event)"
          @blur="hideCard"
        />
        <Box
          ref="scroll"
          :scroll="column ? 'y' : 'none'"
          :fill="column"
        >
          <UiText
            v-if="noMatches"
            as="p"
            size="sm"
            tone="muted"
          >
            No workspace matches “{{ search.trim() }}”.
          </UiText>

          <DevList
            headless
            :wide="mode === 'page'"
            :groups="roleGroups"
            :current="currentWorkspace"
            deletable
            @delete="remove"
          >
            <template
              v-if="pageEmpty"
              #empty
            >
              {{ pageEmpty }} Start one from <UiLink
                :to="myWorkLink"
                data-testid="dev-workspaces-empty-my-work"
              >My Work</UiLink>.
            </template>
          </DevList>
        </Box>
      </Stack>
    </Box>

    <Divider v-if="mode === 'nav'" />

    <!-- Not shrunk by a long workspace list: its rows are few, and squeezed they were cut in half. -->
    <Box
      v-if="mode === 'nav'"
      :shrink="false"
      data-testid="dev-ranchers"
    >
      <Stack gap="1">
        <NavHead
          label="Ranchers"
          icon="icon-globe"
          hint
          :open="card?.item?.id === 'make:rancher'"
          tabindex="0"
          data-testid="dev-ranchers-head"
          @mouseenter="showMakePrompt('rancher', $event)"
          @mouseleave="hideCard"
          @focus="showMakePrompt('rancher', $event)"
          @blur="hideCard"
        />
        <Box
          :scroll="column ? 'y' : 'none'"
          :max-height="column ? '180px' : ''"
        >
          <Stack gap="1">
          <NavRow
            v-for="rancher in rancherRows"
            :key="rancher.id"
            tall
            @mouseenter="showRancher(rancher, $event)"
            @mouseleave="hideCard"
          >
            <template #glyph>
              <UiDot
                v-if="rancher.room"
                :tone="rancher.room.health === 'error' ? 'error' : rancher.room.health === 'warn' ? 'attention' : 'done'"
                data-testid="dev-rancher-room"
              />
            </template>
            <template #name>
              {{ rancher.name }}
            </template>
            <template #detail>
              <UiText
                v-if="rancher.kind === 'host' || rancher.phase === 'ready'"
                size="xs"
                tone="muted"
                truncate
              >
                {{ rancher.where }}
              </UiText>
              <template v-else>
                <Row
                  gap="1"
                  align="center"
                  data-testid="dev-rancher-progress"
                >
                  <UiSpinner
                    v-if="rancher.phase !== 'error'"
                    size="sm"
                  />
                  <UiIcon
                    v-else
                    name="icon-warning"
                    size="xs"
                    tone="error"
                  />
                  <UiText
                    size="xs"
                    :tone="rancher.phase === 'error' ? 'error' : 'muted'"
                  >
                    {{ rancher.detail }}
                  </UiText>
                  <UiText
                    v-if="rancher.elapsed"
                    size="xs"
                    tone="muted"
                  >
                    {{ rancher.elapsed }}
                  </UiText>
                </Row>
                <Row
                  v-if="rancher.phase !== 'removing'"
                  gap="1"
                  align="center"
                >
                  <UiDot
                    v-for="n in 4"
                    :key="n"
                    size="xs"
                    :tone="n - 1 < rancher.step ? 'done' : n - 1 === rancher.step ? (rancher.phase === 'error' ? 'error' : 'working') : 'muted'"
                    :pulse="n - 1 === rancher.step && rancher.phase !== 'error'"
                  />
                </Row>
              </template>
            </template>
          </NavRow>
          </Stack>
        </Box>
      </Stack>
    </Box>

    <!-- The footer's Ranchers (the person, 2026-11-30): each its health and its name; its address and the rest are its card. -->
    <Row
      v-if="mode === 'footer' && rancherRows.length"
      gap="2"
      align="center"
      data-testid="dev-footer-ranchers"
    >
      <Box
        v-clean-tooltip="{ content: 'Ranchers', placement: 'top' }"
        role="img"
        aria-label="Ranchers"
      >
        <UiIcon
          name="icon-longhorn"
          size="xl"
          tone="muted"
        />
      </Box>
      <UiNavItem
        v-for="rancher in rancherRows"
        :key="rancher.id"
        bar
        as="div"
        tabindex="0"
        :data-rancher="rancher.id"
        @mouseenter="showRancher(rancher, $event)"
        @mouseleave="hideCard"
        @focus="showRancher(rancher, $event)"
        @blur="hideCard"
      >
        <template #glyph>
          <UiDot
            v-if="rancher.room"
            :tone="rancher.room.health === 'error' ? 'error' : rancher.room.health === 'warn' ? 'attention' : 'done'"
          />
          <UiSpinner
            v-else-if="rancher.phase !== 'error' && rancher.kind !== 'host'"
            size="sm"
          />
          <UiIcon
            v-else-if="rancher.phase === 'error'"
            name="icon-warning"
            size="xs"
            tone="error"
          />
        </template>
        <template #name>
          {{ rancher.name }}
        </template>
      </UiNavItem>
    </Row>

    <HoverCard
      v-if="card"
      :card="card"
      @keep="keepCard"
      @hide="hideCard"
      @drop="dropCard"
    >
      <template
        v-if="card.item.make"
        #body
      >
        <Stack gap="2">
          <UiText size="sm">
            To create a new {{ card.item.make.what }} you can try
            <UiLink
              href="#"
              data-testid="dev-make-prompt-agent"
              @click.prevent="promptAgent(card.item)"
            >
              prompting an agent
            </UiLink>
            with:
          </UiText>
          <UiCopyText
            :text="card.item.make.prompt"
            mono
            label="Copy the prompt"
            data-testid="dev-make-prompt"
          />
        </Stack>
      </template>
      <template
        v-else-if="card.item.room || card.item.url"
        #body
      >
        <Stack gap="1">
          <template v-if="card.item.room">
          <UiProgressBar
            label="MEM"
            :value="Math.max(0, (card.item.room.memoryTotal || 0) - (card.item.room.memoryFree || 0))"
            :max="card.item.room.memoryTotal || 100"
            :value-text="amount(card.item.room.memoryFree, card.item.room.memoryTotal)"
            value-width="96px"
          />
          <UiProgressBar
            label="DISK"
            :value="Math.max(0, (card.item.room.diskTotal || 0) - (card.item.room.diskFree || 0))"
            :max="card.item.room.diskTotal || 100"
            :value-text="amount(card.item.room.diskFree, card.item.room.diskTotal)"
            value-width="96px"
          />
          </template>
          <UiText
            v-if="card.item.url"
            size="sm"
            truncate
          >
            <UiLink
              :href="card.item.url"
              external
              data-testid="dev-rancher-url"
            >
              {{ card.item.url }}
            </UiLink>
          </UiText>
          <!-- Signing in to a Rancher Dev made: its own admin password, copied, never drawn (P2's design section 3). -->
          <RancherAccess
            v-if="card.item.kind === 'instance' && card.item.phase === 'ready'"
            :key="card.item.id"
            :rancher="card.item"
          />
        </Stack>
      </template>
      <template
        v-if="!card.item.make"
        #actions
      >
        <UiIconButton
          v-if="card.item.url"
          :icon="copied[card.item.id] ? 'icon-checkmark' : 'icon-copy'"
          :aria-label="copied[card.item.id] ? 'Copied' : 'Copy the address'"
          size="sm"
          bleed
          data-testid="dev-rancher-copy"
          @click="copyRancher(card.item)"
        />
        <UiIconButton
          v-if="card.item.kind !== 'host' && card.item.phase !== 'removing'"
          icon="icon-delete"
          aria-label="Delete this Rancher, with its cluster and node"
          tone="error"
          size="sm"
          bleed
          data-testid="dev-rancher-delete"
          @click="askDeleteRancher(card.item)"
        />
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

    <UiBanner
      v-if="error"
      color="error"
      :label="error"
    />

    <Divider v-if="column" />

    <Box
      v-if="column"
      pad="2"
      :shrink="false"
    >
      <Row
        gap="2"
        align="center"
        justify="center"
      >
        <DevDestinations
          :workspaces="false"
          @conversations="$emit('conversations')"
        />
      </Row>
    </Box>

    <template v-if="mode === 'nav' || mode === 'drawer'">
      <Divider />
      <Box
        gutter
        pad="2"
        :shrink="false"
      >
        <UsageMeters layout="stack" />
      </Box>
    </template>
  </Box>
</template>

