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
  listAllWorkspaces, takeRegistrar, listClusters, readableBytes, refreshWorkspaceApis,
  runHousekeepingFallback,
} from '../api';
import {
  listApps, reconcileUnrendered, releaseTerminating, ensureDefaultApp, RANCHER_SHARE_APP
} from '../apps';
import {
  LABEL_CLUSTER, APP_INSTANCE
} from '../config/constants';
import { readPrefs } from '../prefs';
import {
  listRanchers, setDefaultRancher, deleteRancherInstance, ensureRancherHosts, RANCHER_STEPS
} from '../ranchers';
import { watchSetups, handRancherToken } from '../workspace-service';
import { workspaceStatuses } from '../workspace-status';
import { ensureCertControllers } from '../certs';
import DevDestinations from './DevDestinations.vue';
import UsageMeters from './UsageMeters.vue';
import DevDialog from './DevDialog.vue';
import { DEFAULT_RANCHER_VERSION } from '../apps-rancher';
import HoverCard from './HoverCard.vue';
import RancherAccess from './rancher/RancherAccess.vue';
import hoverCard from './hover-card';
import RancherPicker from './RancherPicker.vue';
import { NarrowMixin } from '../design/narrow';
import { headingPromptNow, refreshPromptFacts } from '../drawer-prompts';
import { startAgentConversationWith } from '../overlay';
import {
  Box, Divider, Row, Spacer, Stack, UiBanner, UiCopyText, UiDot, UiIcon, UiIconButton, UiLink, UiNavItem, UiProgressBar, UiSpinner, UiText
} from '../ui';
import { watch } from '../events';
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

export default {
  name: 'DevSidebar',

  components: {
    Box, Divider, DevDestinations, UsageMeters, Spacer, Stack, Row, DevDialog, RancherPicker, HoverCard, RancherAccess, UiBanner, UiCopyText, UiDot, UiIcon, UiIconButton, UiLink, UiNavItem, UiProgressBar, UiSpinner, UiText
  },

  mixins: [hoverCard, NarrowMixin],

  props: {
    /**
     * Where it is drawn:
     *
     * - `drawer`: the phone's drawer: Dev's pages and the meters, and the chores.
     * - `footer`: the desktop footer's Ranchers, each its health, name and address with its card on hover, and the
     *   chores.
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
  emits: ['conversations'],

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
    };
  },

  computed: {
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
    this.stopRegistrar = watch('/registrar', (doc) => this.takeList(doc), { every: REFRESH_MS });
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
  },

  beforeUnmount() {
    this.stopRegistrar?.();
    this.stopSetups?.();
    this.refreshTimer?.();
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
  },
};
</script>

<template>
  <Box
    :as="mode === 'footer' ? 'section' : 'nav'"
    :aria-label="mode === 'footer' ? 'Ranchers' : undefined"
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
    />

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

    <template v-if="mode === 'drawer'">
      <!-- A phone's drawer keeps the meters at its foot, however few pages are above them (the person, 2026-12-07). -->
      <Spacer />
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

