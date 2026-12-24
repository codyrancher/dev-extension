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
//
// On the desktop that strip is one item at the footer's right end (the person, 2026-12-20: "collapse this into a
// tooltip"), its list the shared browser, the Ranchers, any setup stuck on its Rancher token (footer-status.mjs), and the
// person's machines with Add a machine under them (designs/machines/screens-s1.md, section 2).
import { defineAsyncComponent } from 'vue';
import { everyWhileShown } from '../read-pacing.mjs';
import { formatElapsedMinutes } from '../time-format.mjs';
import {
  listAllWorkspaces, takeRegistrar, listClusters, readableBytes, refreshWorkspaceApis,
  runHousekeepingFallback,
} from '../api';
import {
  listApps, reconcileUnrendered, releaseTerminating, ensureDefaultApp, RANCHER_SHARE_APP
} from '../apps';
import {
  LABEL_CLUSTER, APP_INSTANCE, DEV_PRODUCT, BLANK_CLUSTER, TOOLS_ROUTE
} from '../config/constants';
import { readPrefs } from '../prefs';
import {
  listRanchers, setDefaultRancher, deleteRancherInstance, ensureRancherHosts, RANCHER_STEPS
} from '../ranchers';
import { watchSetups, handRancherToken } from '../workspace-service';
import {
  footerStatus, nextStuckAt, stuckSetups, tokenWaits, unseenProblems
} from '../footer-status.mjs';
import { whenAdminKnown } from '../install-gate';
import { workspaceStatuses } from '../workspace-status';
import { ensureCertControllers } from '../certs';
import DevDestinations from './DevDestinations.vue';
import UsageMeters from './UsageMeters.vue';
import DevDialog from './DevDialog.vue';
import { DEFAULT_RANCHER_VERSION } from '../apps-rancher';
import HoverCard from './HoverCard.vue';
import MachineCard from './machines/MachineCard.vue';
import RemoveMachine from './machines/RemoveMachine.vue';
import RancherAccess from './rancher/RancherAccess.vue';
import hoverCard from './hover-card';
import RancherPicker from './RancherPicker.vue';
import { NarrowMixin } from '../design/narrow';
import { headingPromptNow, refreshPromptFacts } from '../drawer-prompts';
import { promptAgentWith } from '../overlay';
import {
  Box, Divider, Spacer, Stack, UiBanner, UiCopyText, UiDot, UiIcon, UiIconButton, UiLink, UiNavItem, UiPopover, UiProgressBar, UiSpinner, UiText
} from '../ui';
import { watch, nudge } from '../events';
import { machinesIn } from '../machines-api';
import { machineNewKeyUnread } from '../machine-words.mjs';
import { requireSetup } from '../setup-status';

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
  return formatElapsedMinutes(ms);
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
    workspaces: [], clusters: [], apps: [], ranchers: [], defaultRancher: '',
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

/*
 * The footer's problems the person has opened its list on (footer-status.mjs's `problemKey`), for this page load: the
 * item's disc pulses until the list has been opened since a problem appeared, however often the footer is redrawn.
 */
let seenProblems = '';

// A workspace's own page in its large dialog, for a setup the footer says is stuck; loaded only when one is opened.
const WorkspaceModal = defineAsyncComponent(() => import('./WorkspaceModal.vue'));

// Add a machine, loaded when it is first opened.
const AddMachineSheet = defineAsyncComponent(() => import('./machines/AddMachineSheet.vue'));
// Create a workspace on one, in a folder of it.
const OpenFolderSheet = defineAsyncComponent(() => import('./machines/OpenFolderSheet.vue'));

/** How often the machines are read with no socket to hear them on: well inside M11's 30 s (dev-api's hub reads them every 15). */
const MACHINES_MS = 15_000;

export default {
  name: 'DevSidebar',

  components: {
    AddMachineSheet, OpenFolderSheet, Box, Divider, DevDestinations, UsageMeters, Spacer, Stack, DevDialog, RancherPicker, HoverCard, MachineCard, RancherAccess, RemoveMachine, UiBanner, UiCopyText, UiDot, UiIcon, UiIconButton, UiLink, UiNavItem, UiPopover, UiProgressBar, UiSpinner, UiText, WorkspaceModal
  },

  mixins: [hoverCard, NarrowMixin],

  props: {
    /**
     * Where it is drawn:
     *
     * - `drawer`: the phone's drawer: Dev's pages and the meters, and the chores.
     * - `footer`: the desktop footer's status item, its list on hover or focus (the shared browser, each Rancher with
     *   its card, a stuck setup), and the chores.
     */
    mode: {
      type:      String,
      default:   'footer',
      validator: (v) => ['drawer', 'footer'].includes(v),
    },
  },

  /**
   * `conversations`: the phone's way to the terminal drawer's conversations was pressed. The
   * shell owns the drawer this sits in, so it closes that and opens the list (GlobalConversations).
   */
  emits: ['conversations', 'navigate'],

  data() {
    return {
      workspaces:   cache.workspaces,
      clusters:     cache.clusters,
      ranchers:     cache.ranchers,
      defaultRancher: cache.defaultRancher,
      /** The Rancher a delete is being confirmed for, or null. */
      deletingRancher: null,
      /** The shares hosted on it, by name, so the confirmation can say what else goes. */
      deletingShares:  [],
      /** Rancher id -> true for the moment after its address was copied. */
      copied:          {},
      apps:         cache.apps,
      error:        '',
      refreshTimer: null,
      // The event socket's unwatch for the workspace registrar.
      stopRegistrar: null,
      /** GET /system/health, for the shared browser's row: an administrator's read, so null for anyone else. */
      health:       null,
      admin:        false,
      /** The setups waiting on a Rancher token, by workspace: since when this page saw each, and whether its hand-off failed. */
      waits:        {},
      /** The clock the waits are judged by, moved on when the next one is due (armStuckClock). */
      now:          Date.now(),
      /** The footer's list is open, and the problems it was last opened on. */
      listOpen:     false,
      seen:         seenProblems,
      /** What the polite live region last said: a problem's words, once. */
      announced:    '',
      /** The stuck setup whose workspace is open in its dialog, `{ name, title }`, or null. */
      openSetup:    null,
      /** The person's machines (GET /me/machines), in the order they were added; the footer's alone reads them. */
      machines:     [],
      /** The machine whose sheet is open (its new password), by id, or ''. */
      machineSheet: '',
      /** Add a machine is open: `{ machine }`, the one to finish adding or null for a new one; or null when shut. */
      addingMachine: null,
      /** The machine a folder is being opened on, or null. */
      folderMachine: null,
      /** Machine id -> what runs on it from here (`use-key`), and what it came to, for its card. */
      machineWorking: {},
      machineSaid:    {},
      /** Machine id -> why a Trust was refused (its new key not read): the sheet's error line while that holds. */
      machineRefused: {},
    };
  },

  computed: {
    /** The footer's item and list, or null while nothing is known (footer-status.mjs). */
    status() {
      return footerStatus({
        machines:      this.machines,
        ranchers:      this.rancherRows,
        health:        this.health,
        admin:         this.admin,
        stuck:         stuckSetups(this.waits, this.now),
        // The list always holds this Rancher's own cluster: without it, the list was never read.
        clustersKnown: this.clusters.some((cluster) => cluster.id === 'local'),
        steps:         RANCHER_STEPS.length,
      });
    },

    problemKey() {
      return this.status?.problemKey || '';
    },

    /** The list's rows above the machines', and the machines' (after a rule, with Add a machine under them). */
    statusRows() {
      return (this.status?.rows || []).filter((row) => row.kind !== 'machine');
    },

    machineRows() {
      return (this.status?.rows || []).filter((row) => row.kind === 'machine');
    },

    sheetMachine() {
      return this.machines.find((m) => m.id === this.machineSheet) || null;
    },

    /** The sheet's error line for a refused Trust, gone once a check has read the new key. */
    sheetRefused() {
      const machine = this.sheetMachine;
      const text = machine && machineNewKeyUnread(machine) ? this.machineRefused[machine.id] : '';

      return text ? { tone: 'error', text } : null;
    },

    /** A problem the list has not been opened on since it appeared: the disc pulses (UiDot's own) until it is. */
    pulsing() {
      return unseenProblems(this.problemKey, this.seen);
    },

    toolsTo() {
      return { name: TOOLS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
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

  watch: {
    problemKey(now, before) {
      if (this.listOpen) {
        this.markSeen();
      }
      // Said once when a problem appears, never on a read that changed nothing (reviews/footer-status-design.md).
      if (unseenProblems(now, before)) {
        this.announce(this.status.words);
      }
    },
  },

  async fetch() {
    await this.refresh();
  },

  mounted() {
    this.stopRegistrar = watch('/registrar', (doc) => this.takeList(doc), { every: REFRESH_MS });
    /*
     * Workspace setups. dev-api makes workspaces and starts their conversations itself; the one
     * thing it cannot do is mint a Rancher token, which takes a signed-in session. A setup that
     * needs one waits (`needs: 'rancher-token'`), and the one page that claims the mint mints it
     * one and hands it over (step 11: one token per wait, however many tabs) - which is all a page
     * does for a workspace's setup now.
     */
    this.stopSetups = watchSetups((setups) => {
      // Which waits are this page's to report once they outlast its hand-off (footer-status.mjs, TOKEN_GRACE_MS).
      this.waits = tokenWaits(this.waits, setups, Date.now());
      for (const setup of setups.filter((s) => s.state === 'waiting' && s.needs === 'rancher-token')) {
        handRancherToken(setup.name).catch(() => this.tokenFailed(setup.name));
      }
      this.armStuckClock();
    });
    // Only while the tab is seen: a background tab's sweep is for no one (everyWhileShown).
    this.refreshTimer = everyWhileShown(() => this.refresh(), SWEEP_MS);
    // The shared browser is the cluster's, and GET /system/health an administrator's read (multi-user decision 17): the
    // footer's row for it is drawn once the shell says this is an administrator. One read in dev-api for every watcher.
    if (this.mode === 'footer') {
      whenAdminKnown().then((admin) => {
        if (!admin || this.gone) {
          return;
        }
        this.admin = true;
        this.stopHealth = watch('/system/health', (seen) => {
          this.health = seen || null;
        }, { every: 30000 });
      }).catch(() => undefined);
      // The person's own machines, on the hub's topic (M11): a state agents-api noticed reaches the row unasked.
      this.stopMachines = watch('/me/machines', (doc) => {
        this.machines = machinesIn(doc);
      }, { every: MACHINES_MS });
    }
  },

  beforeUnmount() {
    this.gone = true;
    this.stopRegistrar?.();
    this.stopSetups?.();
    this.refreshTimer?.();
    this.stopHealth?.();
    this.stopMachines?.();
    clearTimeout(this.stuckTimer);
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
     * The card off a Rancher's row in the footer's list, to the list's left as a cascading menu's.
     *
     * The lines are the address and whatever is tight about the cluster's room; the meters and
     * the actions are the card's slots (see the markup). Every row gets one, including a
     * Rancher still being made - its card is where its actions are.
     */
    rancherCard(rancher) {
      // The address is the card's link (its body slot); a Rancher with none yet says where it is instead.
      const lines = [rancher.url ? '' : rancher.detail, rancher.room?.summary].filter(Boolean);

      return {
        title: rancher.name, label: rancher.name, lines, side: 'left',
      };
    },

    /** The list opened or closed: opened, what is up in it is seen, and the disc stops pulsing. */
    statusToggled(open) {
      this.listOpen = open;
      if (open) {
        this.markSeen();
      }
    },

    markSeen() {
      seenProblems = this.problemKey;
      this.seen = seenProblems;
    },

    /** The live region says the words, emptied first so the same words said again are heard again. */
    announce(words) {
      this.announced = '';
      this.$nextTick(() => {
        this.announced = words || '';
      });
    },

    /** A row was chosen: the list goes, so the page it opens is not under it. */
    chose() {
      this.$refs.statusList?.dismiss?.('chose');
    },

    /** A stuck setup's row: its workspace in its large dialog, which opens at the setup the rail is on. */
    openStuck(row) {
      this.chose();
      this.openSetup = { name: row.workspace, title: row.name };
    },

    /** This page's hand-off of a Rancher token failed: the footer says the setup is stuck now rather than in a minute. */
    tokenFailed(name) {
      if (this.waits[name]) {
        this.waits = { ...this.waits, [name]: { ...this.waits[name], failed: true } };
      }
    },

    /** The clock moved on to now, and again when the next wait outlasts the grace (footer-status.mjs). */
    armStuckClock() {
      clearTimeout(this.stuckTimer);
      this.now = Date.now();
      const at = nextStuckAt(this.waits);

      if (at !== null && at > this.now) {
        this.stuckTimer = setTimeout(() => this.armStuckClock(), at - this.now);
      }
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
      // ── onboarding: AWS / GitHub OAuth for a Rancher, then the coding agent via promptAgentWith ──
      if (item?.kind === 'rancher' && !await requireSetup(['aws', 'rancher-oauth'], 'Creating a Rancher provisions an EC2 instance in your AWS account.')) {
        return;
      }
      // ── end onboarding ──
      try {
        await promptAgentWith(item.make.prompt, `new-${ item.kind }`, 'Prompting an agent starts your coding agent.');
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },

    /** Something was written to a machine: the list is read again now, not at the next poll. */
    machinesChanged() {
      nudge('/me/machines', { force: true });
    },

    /** Add a machine: a new one, or `machine` (not set up) at the step it stopped at. The list goes. */
    openAddMachine(machine = null) {
      this.chose();
      this.addingMachine = { machine };
    },

    /** Create a workspace on `machine`, in a folder of it: from its card, or from the end of Add a machine. */
    openFolder(machine) {
      this.chose();
      this.addingMachine = null;
      this.folderMachine = machine;
    },

    /**
     * A machine card's fix that the card cannot run itself (MachineCard.vue, `act`): a sheet, or a question, which are
     * drawn here because a card goes when the pointer leaves it.
     */
    async machineAct(machine, id, workspace = null) {
      if (id === 'finish') {
        return this.openAddMachine(machine);
      }
      if (id === 'open-folder') {
        return this.openFolder(machine);
      }
      // Both open the machine sheet: the password is typed there, and the keys are whole there to compare.
      if (id === 'password' || id === 'compare') {
        this.chose();
        this.machineSheet = machine.id;

        return;
      }
      const ask = this.$refs.machineAsk;

      this.chose();
      try {
        if (id === 'remove') {
          await ask?.removeMachine(machine);
        } else if (id === 'remove-workspace') {
          await ask?.removeWorkspace(workspace, machine);
        } else if (id === 'trust') {
          try {
            await ask?.trust(machine);
          } catch (e) {
            // A key not read yet: said on the sheet the Trust came from, not in the page's error.
            if (!machineNewKeyUnread(machine)) {
              throw e;
            }
            this.machineRefused = { ...this.machineRefused, [machine.id]: e?.message || String(e) };
          }
        } else if (id === 'use-key') {
          this.machineWorking = { ...this.machineWorking, [machine.id]: 'use-key' };
          const said = await ask?.useKey(machine);

          if (said) {
            this.machineSaid = { ...this.machineSaid, [machine.id]: said };
          }
        }
      } catch (e) {
        this.error = `${ machine.name }: ${ e?.message || e }`;
      } finally {
        this.machineWorking = Object.fromEntries(Object.entries(this.machineWorking).filter(([key]) => key !== machine.id));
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
  },
};
</script>

<template>
  <Box
    :as="mode === 'footer' ? 'section' : 'nav'"
    :aria-label="mode === 'footer' ? (status ? status.group : 'Ranchers and machines') : undefined"
    :fill="mode === 'drawer'"
    :compact="narrow && mode !== 'drawer'"
    :scroll="mode === 'drawer' ? 'y' : 'none'"
  >
    <RancherPicker />
    <DevDestinations
      v-if="mode === 'drawer'"
      layout="list"
      :workspaces="true"
      @conversations="$emit('conversations')"
      @navigate="$emit('navigate')"
    />

    <!--
      The footer's one item (the person, 2026-12-20: "collapse this into a tooltip"): the first of its states that
      applies, and above it the list of the shared browser, each Rancher with its card to the left, any stuck setup, and
      after a rule the person's machines, each with its card, then Add a machine.
    -->
    <UiPopover
      v-if="mode === 'footer' && status"
      ref="statusList"
      hover
      side="above"
      align="end"
      role="group"
      :aria-label="status.group"
      data-testid="dev-footer-status-list"
      @toggle="statusToggled"
    >
      <template #trigger="{ attrs }">
        <UiNavItem
          v-bind="attrs"
          bar
          as="button"
          name-max="240px"
          :aria-label="status.label"
          :data-state="status.state"
          data-testid="dev-footer-status"
        >
          <template #glyph>
            <UiSpinner
              v-if="status.glyph === 'spinner'"
              size="sm"
            />
            <UiDot
              v-else
              :tone="status.tone"
              :pulse="pulsing"
            />
          </template>
          <template #name>
            <UiText
              size="sm"
              :tone="status.tone"
            >
              {{ status.words }}
            </UiText>
          </template>
        </UiNavItem>
      </template>
      <Box
        pad="1"
        min-width="260px"
        max-width="420px"
      >
        <Stack gap="1">
          <template
            v-for="row in statusRows"
            :key="row.id"
          >
            <template v-if="row.kind === 'browser'">
              <UiNavItem
                :to="toolsTo"
                :aria-label="row.label"
                :data-state="row.level"
                data-testid="dev-footer-row-browser"
                @click="chose"
              >
                <template #glyph>
                  <UiDot :tone="row.tone" />
                </template>
                <template #name>
                  {{ row.name }}
                </template>
                <template
                  v-if="row.detail"
                  #detail
                >
                  {{ row.detail }}
                </template>
                <template
                  v-if="row.word"
                  #trail
                >
                  <UiText
                    size="sm"
                    :tone="row.tone"
                  >
                    {{ row.word }}
                  </UiText>
                </template>
              </UiNavItem>
              <Divider v-if="statusRows.length > 1" />
            </template>
            <!-- Its card (memory, disk, address, copy, delete, access) to the list's left; Enter or ArrowLeft goes into it. -->
            <HoverCard
              v-else-if="row.kind === 'rancher'"
              hover="cascade"
              :card="rancherCard(row.rancher)"
            >
              <template #trigger="{ attrs }">
                <UiNavItem
                  v-bind="attrs"
                  as="button"
                  :aria-label="row.label"
                  :data-rancher="row.rancher.id"
                  :data-state="row.level"
                >
                  <template #glyph>
                    <UiSpinner
                      v-if="row.glyph === 'spinner'"
                      size="sm"
                    />
                    <UiDot
                      v-else
                      :tone="row.tone"
                    />
                  </template>
                  <template #name>
                    {{ row.name }}
                  </template>
                  <template
                    v-if="row.detail"
                    #detail
                  >
                    {{ row.detail }}
                  </template>
                  <template
                    v-if="row.word"
                    #trail
                  >
                    <UiText
                      size="sm"
                      :tone="row.tone"
                    >
                      {{ row.word }}
                    </UiText>
                  </template>
                </UiNavItem>
              </template>
              <template
                v-if="row.rancher.room || row.rancher.url"
                #body
              >
                <Stack gap="1">
                  <template v-if="row.rancher.room">
                    <UiProgressBar
                      label="MEM"
                      :value="Math.max(0, (row.rancher.room.memoryTotal || 0) - (row.rancher.room.memoryFree || 0))"
                      :max="row.rancher.room.memoryTotal || 100"
                      :value-text="amount(row.rancher.room.memoryFree, row.rancher.room.memoryTotal)"
                      value-width="96px"
                    />
                    <UiProgressBar
                      label="DISK"
                      :value="Math.max(0, (row.rancher.room.diskTotal || 0) - (row.rancher.room.diskFree || 0))"
                      :max="row.rancher.room.diskTotal || 100"
                      :value-text="amount(row.rancher.room.diskFree, row.rancher.room.diskTotal)"
                      value-width="96px"
                    />
                  </template>
                  <UiText
                    v-if="row.rancher.url"
                    size="sm"
                    truncate
                  >
                    <UiLink
                      :href="row.rancher.url"
                      external
                      data-testid="dev-rancher-url"
                    >
                      {{ row.rancher.url }}
                    </UiLink>
                  </UiText>
                  <!-- Signing in to a Rancher Dev made: its own admin password, copied, never drawn (P2's design section 3). -->
                  <RancherAccess
                    v-if="row.rancher.kind === 'instance' && row.rancher.phase === 'ready'"
                    :key="row.rancher.id"
                    :rancher="row.rancher"
                  />
                </Stack>
              </template>
              <template #actions>
                <UiIconButton
                  v-if="row.rancher.url"
                  :icon="copied[row.rancher.id] ? 'icon-checkmark' : 'icon-copy'"
                  :aria-label="copied[row.rancher.id] ? 'Copied' : 'Copy the address'"
                  size="sm"
                  bleed
                  data-testid="dev-rancher-copy"
                  @click="copyRancher(row.rancher)"
                />
                <UiIconButton
                  v-if="row.rancher.kind !== 'host' && row.rancher.phase !== 'removing'"
                  icon="icon-delete"
                  aria-label="Delete this Rancher, with its cluster and node"
                  tone="error"
                  size="sm"
                  bleed
                  data-testid="dev-rancher-delete"
                  @click="askDeleteRancher(row.rancher)"
                />
              </template>
            </HoverCard>
            <UiNavItem
              v-else
              as="button"
              :aria-label="row.label"
              :data-state="row.level"
              :data-setup="row.workspace"
              @click="openStuck(row)"
            >
              <template #glyph>
                <UiDot :tone="row.tone" />
              </template>
              <template #name>
                {{ row.name }}
              </template>
              <template #trail>
                <UiText
                  size="sm"
                  :tone="row.tone"
                >
                  {{ row.word }}
                </UiText>
              </template>
            </UiNavItem>
          </template>
          <Divider />
          <!-- Each machine with its card to the list's left, as a Rancher's; its fixes that ask first are drawn below. -->
          <MachineCard
            v-for="row in machineRows"
            :key="row.id"
            :machine="row.machine"
            :working="machineWorking[row.machine.id] || ''"
            :said="machineSaid[row.machine.id] || null"
            @act="(id, workspace) => machineAct(row.machine, id, workspace)"
            @changed="machinesChanged"
            @chose="chose"
          >
            <template #trigger="{ attrs }">
              <UiNavItem
                v-bind="attrs"
                as="button"
                :aria-label="row.label"
                :data-machine="row.machine.id"
                :data-state="row.level"
              >
                <template #glyph>
                  <UiSpinner
                    v-if="row.glyph === 'spinner'"
                    size="sm"
                  />
                  <UiDot
                    v-else
                    :tone="row.tone"
                  />
                </template>
                <template #name>
                  {{ row.name }}
                </template>
                <template
                  v-if="row.detail"
                  #detail
                >
                  {{ row.detail }}
                </template>
                <template
                  v-if="row.word"
                  #trail
                >
                  <UiText
                    size="sm"
                    :tone="row.tone"
                  >
                    {{ row.word }}
                  </UiText>
                </template>
              </UiNavItem>
            </template>
          </MachineCard>
          <UiNavItem
            as="button"
            aria-label="Add a machine"
            data-testid="dev-footer-add-machine"
            @click="openAddMachine()"
          >
            <template #glyph>
              <UiIcon
                name="icon-plus"
                size="sm"
                tone="muted"
              />
            </template>
            <template #name>
              Add a machine
            </template>
          </UiNavItem>
        </Stack>
      </Box>
    </UiPopover>
    <!-- Said once when the item's state becomes a problem: the disc alone says nothing to a screen reader. -->
    <UiText
      v-if="mode === 'footer'"
      sr-only
      role="status"
      data-testid="dev-footer-status-said"
    >
      {{ announced }}
    </UiText>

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

    <WorkspaceModal
      v-if="openSetup"
      :name="openSetup.name"
      :title="openSetup.title"
      @close="openSetup = null"
    />

    <template v-if="mode === 'footer'">
      <!-- A machine's fixes, outside the list: a card or the list would take a dialog or a sheet with it as it went. -->
      <RemoveMachine
        ref="machineAsk"
        @changed="machinesChanged"
      />
      <MachineCard
        v-if="sheetMachine"
        mode="sheet"
        :machine="sheetMachine"
        :said="sheetRefused"
        @act="(id, workspace) => machineAct(sheetMachine, id, workspace)"
        @changed="machinesChanged"
        @close="machineSheet = ''"
      />
      <AddMachineSheet
        v-if="addingMachine"
        :machine="addingMachine.machine"
        :machines="machines"
        @changed="machinesChanged"
        @create="openFolder"
        @close="addingMachine = null"
      />
      <OpenFolderSheet
        v-if="folderMachine"
        :machine="folderMachine"
        :machines="machines"
        @changed="machinesChanged"
        @close="folderMachine = null"
      />
    </template>

    <template v-if="mode === 'drawer'">
      <!-- A phone's drawer keeps the mode options and meters at its foot, however few pages are above them (the person, 2026-12-07). -->
      <Spacer />
      <slot name="drawer-extra" />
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

