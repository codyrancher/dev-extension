<script>
// What a leased workspace has attached, and the two buttons that change it.
//
// A leased (`lte-`) workspace holds the work and runs nothing: a dev server, a storybook, a
// Rancher and a browser are attached while the work needs them and released when it does not.
// This is that list, and it is a component of its own because both views onto a workspace need
// it - the stage rail, which only exists for a workspace named after an issue or a pull request,
// and the tabbed view, which is what everything else gets.
//
// Every button here is one call to dev-api, which is also what the agent's `tools` command
// calls. So a dev server attached from a conversation appears on this list, and one released
// here is gone for the agent too; there is no second path that can drift.
import {
  workspaceTools, startTool, stopTool, renewTool, toolHref, toolState, TOOLS, TOOLS_SHOWN
} from '../tools';
import { DEFAULT_LEASE_MINUTES } from '../config/constants';
import DevModal from './DevModal';
import Facts from './ui/Facts.vue';
import Section from '../design/Section.vue';
import Card from '../design/Card.vue';
import Stack from '../design/Stack.vue';
import {
  previewState, shareWorkspace, rebuildPreview, removePreview, retargetPreview, preferredShareHost, agentShares,
} from '../previews';
import { listRanchers } from '../ranchers';
import { devServerState, stopDevServer, startDevServer } from '../workspace-tools';
import { watch } from '../events';
import { isAdminUser } from '@shell/store/type-map';
import { startLiveSlot } from '../live-feed';
import { liveTabUrl } from '../channel';
import { LIVE_PLUGIN_REPOS } from '../live-plugin.mjs';
import { LIVE_TOOL_KIND } from '../live-tool.mjs';
import { identitySameRepo } from '../workspace-identity.mjs';

export default {
  name: 'WorkspaceTools',

  components: {
    DevModal, Facts, Section, Card, Stack
  },

  props: {
    /** The workspace's name. */
    workspace: {
      type:     String,
      required: true,
    },

    /**
     * Whether this workspace's stage has nothing to serve - a fix waiting on a reviewer, or one
     * already merged. The dev server is released once when it becomes true, because a webpack
     * compiling for somebody who is not coming back is the most expensive idle thing on the
     * node. Never against a person who has just attached one: see `kept` below.
     */
    idleStage: {
      type:    Boolean,
      default: false,
    },

    /**
     * Whether this workspace runs a dev server of its own, which is to say it is not leased.
     *
     * An all-in-one workspace HAS no tools to attach: the pod either runs webpack or does not,
     * and `$WS/bin/dev-server` is what decides. Its start and stop were two buttons in the
     * stage's "Your call" row instead - the most expensive thing on the node, about two
     * gigabytes while it compiles, under a heading about deciding what happens to the PR. It is
     * a tool. It belongs here, at every stage, which is what this prop is for.
     */
    server: {
      type:    Boolean,
      default: false,
    },

    /**
     * The repository the workspace is a checkout of. A checkout of this extension's own repository is where the
     * live slot is started (docs/live-dev/plan.md, Phase 3), so its strip carries one more entry, the live build.
     */
    repo: {
      type:    String,
      default: '',
    },
  },

  emits: ['notice', 'error'],

  data() {
    return {
      tools:    [],
      busy:     '',
      /** This workspace's own dev server, when it has one. See the `server` prop. */
      own:      { running: false, paused: false },
      /** Whether this visit has already released the dev server for a stage that cannot use it. */
      released: false,
      stopTools: null,
      /*
       * The static sites this workspace shares, beside the tools rather than on a tab of their own.
       *
       * A share is not a leased tool - it is an Installation that outlives the lease and has a
       * public address - but it answers the same question the tools row answers, "what can
       * this workspace give me". Two kinds are built here, the dashboard and its Storybook, each
       * an Installation of the dashboard-preview App; an agent can make more (agentMade).
       */
      shares:   { dashboard: null, storybook: null },
      /** Which Rancher a share talks to; the starred one unless somebody picks another. */
      ranchers: [],
      /** Shares an agent made with the rancher-share App; see agentShares. */
      agentMade: [],
      shareBusy: '',
      /** The share kind whose Rancher is being chosen, '' when nothing is being chosen. */
      picking:   '',
      /**
       * Which entry is open for managing, as `share:dashboard` or `tool:storybook`; '' for none.
       *
       * The strip used to carry every action on every row - built, Open, the Rancher it talks
       * to, Rebuild, Point at…, Release, times two shares and two tools - which is seventeen
       * controls on a bar whose whole job is to be glanceable, wrapping onto a second line. The
       * bar says what there IS now; what can be done about one of them is a press away.
       */
      open:      '',
      /** The live slot's record (dev-api's GET /live), for a checkout of this extension; null elsewhere. */
      live:      null,
      stopLive:  null,
    };
  },

  computed: {
    /**
     * Every kind, running or not, in the order they are offered.
     *
     * All four are listed whether or not they are attached, because the list's job is as much to
     * say what *can* be attached as what is: the agent knows the four, and the person looking at
     * the page should not have to.
     */
    /**
     * The sites this panel builds - the branch's Rancher dashboard and its Storybook, each an
     * Installation of the dashboard-preview App - with what each is doing now. A share an agent
     * made is listed beside them (agentMade), not folded into one of these: it is a different App
     * under its own name, managed where it was made.
     */
    shareRows() {
      return [
        { kind: 'dashboard', label: 'Rancher dashboard', icon: 'icon-longhorn', what: 'This branch\'s dashboard, built and served on a public address' },
        { kind: 'storybook', label: 'Storybook', icon: 'icon-folder', what: 'This branch\'s Storybook, built and served on a public address' },
      ].map((row) => {
        const state = this.shares[row.kind];
        // Whether a share EXISTS, which is not the same as whether it is serving yet. The buttons
        // key off this - offering "Build" for one that exists would try to create a second
        // Installation under a name that is derived and therefore taken.
        const up = !!state?.exists;
        const status = up ? (state.state || 'building') : 'absent';

        return {
          ...row,
          state,
          up,
          status,
          statusText: { absent: 'not shared', building: 'building', serving: 'serving', failed: 'failed' }[status] || status,
          // Where to go, when there is somewhere: the public name first, else the proxied url.
          href:       state?.host ? `https://${ state.host }` : (state?.url || ''),
          where:      state?.rancherUrl || '',
          whereName:  (this.ranchers.find((r) => r.url === state?.rancherUrl) || {}).name || '',
        };
      });
    },

    /**
     * The one entry the bar shows for all of them: "Static site share", and how many are up.
     *
     * It was two chips, "Rancher share" and "Storybook share", each with its own view - and blind
     * to an agent's, which it tried to fold into whichever chip its name suggested. One entry that
     * opens the list of everything this workspace is sharing says it in one place.
     */
    sharesEntry() {
      const shared = this.shareRows.filter((row) => row.up).length + this.agentMade.length;
      const building = this.shareRows.some((row) => row.status === 'building');

      return {
        id:     'shares',
        kind:   'shares',
        label:  'Static site share',
        icon:   'icon-globe',
        what:   'Static builds of this branch - its dashboard and its Storybook, and any an agent made - served on public addresses.',
        up:     shared > 0,
        state:  building ? 'building' : shared ? `${ shared } shared` : 'none shared',
        shares: true,
      };
    },

    rows() {
      return TOOLS_SHOWN.map((kind) => {
        const tool = this.tools.find((t) => t.kind === kind) || { kind, workspace: this.workspace, running: false };

        return {
          ...TOOLS[kind], kind, tool, state: toolState(tool), href: toolHref(tool),
        };
      });
    },

    /**
     * The bar: one entry per thing, shares and tools alike, each saying what it is and whether
     * it is up. Nothing else - every action is in the entry's own view.
     *
     * One list rather than two loops because they read as one row and should wrap as one: a
     * strip of four with the shares at the front is what a person scans, and two sibling loops
     * with different markup was how the shares came to carry five controls and the tools three.
     */
    /**
     * The workspace's own dev server as a chip, for a workspace that is not leased.
     *
     * First in the row, because for such a workspace it is the only one of these that is the
     * workspace itself rather than something hung off it.
     */
    selfRows() {
      if (!this.server) {
        return [];
      }

      return [{
        id:    'self:dev-server',
        kind:  'dev-server',
        label: TOOLS['dev-server'].label,
        icon:  TOOLS['dev-server'].icon,
        what:  TOOLS['dev-server'].what,
        up:    this.own.running,
        // Stopped on purpose and not running at all are different things to a person deciding
        // whether to press Start: one of them means somebody meant it.
        state: this.own.running ? 'running' : (this.own.paused ? 'stopped' : 'not running'),
        self:  true,
      }];
    },

    /**
     * Whether this workspace can hold the live slot: a checkout of this extension's repository, looked at by an
     * admin (decision 5: the live build is the owner's, and only an admin's tabs are offered it).
     */
    liveHere() {
      return LIVE_PLUGIN_REPOS.some((repo) => identitySameRepo(repo, this.repo)) && isAdminUser(this.$store.getters);
    },

    /**
     * The live build, as an entry of the strip: whether this workspace holds the slot, another does, or nobody,
     * and what its build is doing. One for the whole cluster (decision 8), so the entry says who has it.
     */
    liveEntry() {
      const record = this.live || {};
      const bound = record.bound || null;
      const mine = !!bound && bound.workspace === this.workspace;
      const build = record.build || {};
      let state = 'not running';

      if (bound && !mine) {
        state = `held by ${ bound.workspace }`;
      } else if (mine) {
        state = build.serving ? `${ record.state } · serving #${ build.serving }` : (record.state || 'starting');
      }

      return {
        id:    'live',
        kind:  LIVE_TOOL_KIND,
        label: 'Live build',
        icon:  'icon-refresh',
        what:  'This checkout\'s pkg/dev-extension, built on every save and loaded by any tab you switch to live. One for the whole cluster.',
        up:    mine,
        state,
        live:  { record, bound, mine, build, other: !!bound && !mine },
      };
    },

    entries() {
      return [
        ...this.selfRows,
        this.sharesEntry,
        // Leased tools only. An all-in-one workspace has none to attach, and listing them as
        // "not attached" would offer something it cannot do.
        ...(this.server ? [] : this.rows).map((row) => ({
          id: `tool:${ row.kind }`, kind: row.kind, label: row.label, icon: row.icon, what: row.what, up: !!row.tool.running, state: row.state, tool: row,
        })),
        ...(this.liveHere && !this.server ? [this.liveEntry] : []),
      ];
    },

    /** The entry whose view is open, or null. */
    opened() {
      return this.entries.find((entry) => entry.id === this.open) || null;
    },
  },

  watch: {
    idleStage() {
      this.releaseForStage();
    },

    /**
     * The live slot, only where it can be started: pushed by every build status and every move of the tool. A
     * watch rather than a look at mount, because whether this person is an admin is known only once the shell's
     * schemas have arrived.
     */
    liveHere: {
      immediate: true,
      handler(here) {
        if (here && !this.stopLive) {
          this.stopLive = watch('/live', (record) => {
            this.live = record || null;
          }, { every: 30000 });
        }
      },
    },
  },

  async fetch() {
    await Promise.all([this.read(), this.readShares(), this.readOwn()]);
  },

  mounted() {
    /*
     * A tool that was just attached is still starting, and its lease is counting down while
     * nobody is pressing anything, so the list refreshes itself.
     *
     * The tools come off dev-api's event socket, so the strip redraws when one actually
     * changes state rather than every twenty seconds for ever; with no socket the watch falls
     * back to the same twenty-second fetch. The shares and the lease are read on the same
     * beat, because the thing that changes them is the thing that changed the tools.
     *
     * The dev server is not. It is the workspace with no tools to change, so on that page this
     * only ever fires for the first answer, right after `fetch` read the server. Reading it here
     * was the second pgrep of every load, and no later one came to justify it.
     */
    this.stopTools = watch(`/tools/${ this.workspace }`, (answer) => {
      this.tools = answer?.tools || [];
      this.releaseForStage().catch(() => {});
      this.readShares().catch(() => {});
    }, { every: 20000 });
  },

  beforeUnmount() {
    this.stopTools?.();
    this.stopLive?.();
  },

  methods: {
    /**
     * Start this workspace's own dev server if it is stopped, else stop it.
     *
     * The page that owns the workspace polls its state, so the chip's words follow from that
     * read rather than from anything guessed here; all this does is ask and say so.
     */
    async toggleSelf() {
      const start = !this.own.running;

      this.busy = 'self';
      try {
        await (start ? startDevServer(this.workspace) : stopDevServer(this.workspace));
        if (start) {
          // Remembered for this browser, under the key the rail's automatic stop reads: a stage
          // that releases the server on sight must not undo a start somebody just asked for,
          // which is what used to make this feel like a fight. See WorkspaceRail's stopForStage.
          try {
            sessionStorage.setItem(`dev-extension.dev-server-kept.${ this.workspace }`, '1');
          } catch { /* a browser without storage just gets the stop again */ }
        }
        // Said now rather than waited for: `bin/dev-server start` returns before webpack has
        // compiled. The chip is corrected when this page is next opened.
        this.own = { running: start, paused: !start };
        this.$emit('notice', start
          ? 'Starting the dev server - it is ready to open once it says Running.'
          : 'Stopping the dev server.');
        this.open = '';
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.busy = '';
      }
    },

    /** This workspace's own dev server, as the pod has it. Only asked when it has one. */
    async readOwn() {
      if (!this.server) {
        return;
      }
      this.own = await devServerState(this.workspace).catch(() => this.own);
    },

    /** What each share is, now. A failed read leaves what is on screen alone. */
    async readShares() {
      for (const kind of ['dashboard', 'storybook']) {
        const state = await previewState(this.$store, this.workspace, 'local', kind).catch(() => null);

        if (state) {
          this.shares = { ...this.shares, [kind]: state };
        }
      }
      // The other kind of share, which this panel used to be blind to.
      this.agentMade = await agentShares(this.$store, this.workspace).catch(() => []);
      if (!this.ranchers.length) {
        this.ranchers = (await listRanchers(this.$store).catch(() => []))
          .filter((r) => r.url && (r.kind === 'host' || r.phase === 'ready'));
      }
    },

    /**
     * Build it and serve it.
     *
     * The host is the starred Rancher's node when there is one, and this cluster otherwise -
     * `preferredShareHost` already decides that, and deciding it again here would be a second
     * opinion to keep in step. Which RANCHER the build talks to is a separate choice and is
     * the select beside the row.
     */
    async share(kind, target = '') {
      this.shareBusy = kind;
      try {
        const host = await preferredShareHost(this.$store);

        await shareWorkspace(this.$store, this.workspace, kind, target, 'local', host);
        this.$emit('notice', `The ${ kind } share is building. The link appears here when it is up.`);
        await this.readShares();
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.shareBusy = '';
      }
    },

    /** Build it again from the branch as it is now. */
    async rebuild(kind) {
      this.shareBusy = kind;
      try {
        /*
         * The cluster the share is actually ON, not `local`.
         *
         * rebuildPreview deletes the share's pods to make it build again, and it looks for
         * them on the cluster it is given. Hardcoding `local` meant that for every share with
         * a public sslip address - which is exactly the ones hosted on a Rancher instance's
         * node - it listed pods on the wrong cluster, found none, deleted nothing, and the
         * panel said "the share is rebuilding" while nothing happened. `shareWorkspace` has
         * always used `state.hostedOn || host.id`; this did not.
         */
        await rebuildPreview(this.workspace, this.shares[kind]?.hostedOn || 'local', kind);
        this.$emit('notice', `The ${ kind } share is rebuilding from the branch as it is now.`);
        await this.readShares();
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.shareBusy = '';
      }
    },

    /**
     * A Rancher was picked: share it, or point an existing share at it.
     *
     * One handler for both, because from here they are the same act - "serve this branch,
     * talking to that Rancher" - and which code path it takes is just whether a build exists.
     */
    /**
     * Open one entry's view. The shares are read again as their list opens, so it says what is
     * being shared now - and the Ranchers with them, which only a share's choices need.
     */
    openEntry(entry) {
      this.open = entry.id;
      this.picking = '';
      if (entry.shares) {
        this.readShares().catch(() => {});
      }
    },

    closeEntry() {
      this.open = '';
      this.picking = '';
    },

    /** The lease a tool is attached for, said in the Renew button rather than left to be guessed. */
    leaseMinutes() {
      return DEFAULT_LEASE_MINUTES;
    },

    async chose(url) {
      const kind = this.picking;

      this.picking = '';
      if (!kind || !url) {
        return;
      }
      /*
       * `exists`, not the object.
       *
       * previewState answers with a FULL PreviewState whose `exists` is false when there is no
       * share - name, kind, empty url, `state: 'absent'` - so `this.shares[kind]` is truthy the
       * moment the panel has polled once. Branching on the object meant every press took the
       * retarget path and nothing was ever created: the modal closed, the row stayed "not
       * built", and no share appeared.
       */
      if (this.shares[kind]?.exists) {
        await this.retarget(kind, url);
      } else {
        await this.share(kind, url);
      }
    },

    /** Point the built share at another Rancher. A build is routed, so this rebuilds it. */
    async retarget(kind, url) {
      if (!url) {
        return;
      }
      this.shareBusy = kind;
      try {
        await retargetPreview(this.$store, this.workspace, kind, url);
        this.$emit('notice', `The ${ kind } share now talks to ${ url }; it is rebuilding for it.`);
        await this.readShares();
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.shareBusy = '';
      }
    },

    async unshare(kind) {
      this.shareBusy = kind;
      try {
        await removePreview(this.$store, this.workspace, kind);
        this.shares = { ...this.shares, [kind]: null };
        this.$emit('notice', `The ${ kind === 'storybook' ? 'Storybook' : 'dashboard' } site is taken down.`);
        // The list stays open: it holds the other sites, and this one's Build button.
        await this.readShares();
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.shareBusy = '';
      }
    },

    async read() {
      if (!this.workspace) {
        return;
      }
      this.tools = await workspaceTools(this.workspace).catch(() => []);
      await this.releaseForStage();
    },

    /**
     * Attach one, or renew the lease on one that is already up.
     *
     * The lease is the point of the arrangement: a tool nobody releases goes by itself, so the
     * cost of forgetting is the rest of an hour and a half rather than the rest of the week.
     */
    async attach(kind) {
      this.busy = kind;
      try {
        const tool = await startTool(this.workspace, kind, DEFAULT_LEASE_MINUTES);

        this.replace(tool);
        this.$emit('notice', kind === 'browser'
          ? 'The browser tool is attached: a window and a session of its own on the shared browser.'
          : `The ${ TOOLS[kind].label.toLowerCase() } is starting, and is leased for ${ DEFAULT_LEASE_MINUTES } minutes.`);
        // It takes a moment to have a pod; read it back so the row stops saying "starting" by
        // itself rather than on the next visit.
        setTimeout(() => this.read().catch(() => {}), 4000);
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.busy = '';
      }
    },

    /** Give it back. Everything it was holding goes with its namespace. */
    async release(kind) {
      this.busy = kind;
      try {
        await stopTool(this.workspace, kind);
        this.replace({ kind, workspace: this.workspace, running: false });
        this.$emit('notice', `The ${ TOOLS[kind].label.toLowerCase() } is released.`);
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.busy = '';
      }
    },

    /** Another lease's worth, for work that is not finished. */
    async extend(kind) {
      this.busy = kind;
      try {
        this.replace(await renewTool(this.workspace, kind, DEFAULT_LEASE_MINUTES));
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.busy = '';
      }
    },

    replace(tool) {
      this.tools = [...this.tools.filter((t) => t.kind !== tool.kind), tool];
    },

    /**
     * Start the live slot on this workspace (decision A): the tool through ui-aggregator-api, then this tab creates
     * the live UIPlugin, as you, once the first build is served (live-feed.ts).
     */
    async startLive() {
      this.busy = LIVE_TOOL_KIND;
      try {
        await startLiveSlot(this.workspace);
        this.$emit('notice', `The live build is starting: the first build takes a minute or two. Every tab loads it once it is served; Open live tab switches one.`);
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.busy = '';
      }
    },

    /** Stop it: the tool goes, and dev-api deletes the live UIPlugin with it, so every tab is back to stable alone. */
    async stopLiveSlot() {
      this.busy = LIVE_TOOL_KIND;
      try {
        await stopTool(this.workspace, LIVE_TOOL_KIND);
        this.$emit('notice', 'The live build is stopped. Live tabs go back to stable on their next load.');
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.busy = '';
      }
    },

    /** Another lease's worth for the slot. A visible live tab renews it by itself. */
    async renewLive() {
      this.busy = LIVE_TOOL_KIND;
      try {
        await renewTool(this.workspace, LIVE_TOOL_KIND, DEFAULT_LEASE_MINUTES);
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.busy = '';
      }
    },

    /** This page in a new tab that runs the live build (the pill's Open live tab, from here). */
    openLiveTab() {
      window.open(liveTabUrl(), '_blank', 'noopener');
    },

    /** Release the dev server for a stage that cannot use it, once per visit. */
    async releaseForStage() {
      const server = this.tools.find((tool) => tool.kind === 'dev-server');
      let kept = false;

      try {
        kept = !!sessionStorage.getItem(`dev-extension.dev-server-kept.${ this.workspace }`);
      } catch { /* no storage: the release applies, which is the cheaper default */ }

      if (kept || this.released || !this.idleStage || !server?.running) {
        return;
      }
      this.released = true;
      try {
        await stopTool(this.workspace, 'dev-server');
        this.replace({ kind: 'dev-server', workspace: this.workspace, running: false });
        this.$emit('notice', 'The dev server is released while this waits on a reviewer; attach it again when you need it.');
      } catch (e) {
        console.debug(`[tools] releasing the dev server: ${ e?.message || e }`); // eslint-disable-line no-console
      }
    },
  },
};
</script>

<template>
  <!-- One of the workspace page's strips: the caption, then a chip per thing. See WorkspaceRail. -->
  <Section
    boxed
    inline
    variant="label"
    tone="raised"
    title="Tools"
    class="workspace-tools"
  >
    <!--
      One chip per thing: what it is, and whether it is up. Everything that can be DONE to one
      is behind the chip, in its own view - see `open`.
    -->
    <div class="workspace-tools__rows">
      <button
        v-for="entry in entries"
        :key="entry.id"
        type="button"
        class="workspace-tools__chip"
        :class="{ 'workspace-tools__chip--up': entry.up }"
        :title="entry.what"
        @click="openEntry(entry)"
      >
        <i
          class="icon workspace-tools__icon"
          :class="entry.icon"
        />
        <span class="workspace-tools__name">{{ entry.label }}</span>
        <span class="workspace-tools__state">{{ entry.state }}</span>
        <i
          v-if="busy === entry.kind || (entry.shares ? !!shareBusy : shareBusy === entry.kind)"
          class="icon icon-spinner icon-spin"
        />
      </button>
    </div>

    <!--
      One thing, and what can be done to it. The actions are full buttons here rather than the
      bar's small links: there is room for them, and a Release that takes a public address down
      should not be the same weight as a label.
    -->
    <DevModal
      v-if="opened"
      :title="opened.label"
      @close="closeEntry"
    >
      <!-- Picking the Rancher is a step inside this view, not a second window over it. -->
      <div
        v-if="picking"
        class="workspace-tools__panel"
      >
        <p class="workspace-tools__what">Which Rancher should this build talk to?</p>
        <p
          v-if="!ranchers.length"
          class="workspace-tools__empty"
        >
          No Rancher is ready to point at. This Rancher is always an option once the page has
          read it; an instance appears here when it is up.
        </p>
        <Stack
          v-else
          gap="3"
        >
          <Card
            v-for="r in ranchers"
            :key="r.id"
            as="button"
            type="button"
            interactive
            tone="raised"
            gap="1"
            :disabled="!!shareBusy"
            @click="chose(r.url)"
          >
            <span class="workspace-tools__choice-name">{{ r.name }}</span>
            <span class="workspace-tools__choice-url">{{ r.url }}</span>
          </Card>
        </Stack>
        <div class="workspace-tools__actions">
          <button
            type="button"
            class="btn role-secondary btn-sm"
            @click="picking = ''"
          >
            Cancel
          </button>
        </div>
      </div>

      <!--
        Every static site this workspace shares, one row each: what it is, whether it is up, where
        it is and what it talks to, and what can be done to it. The two this panel builds can be
        built, rebuilt, pointed at another Rancher and released here; an agent's is listed with
        its address and managed where it was made.
      -->
      <div
        v-else-if="opened.shares"
        class="workspace-tools__panel"
      >
        <p class="workspace-tools__what">{{ opened.what }}</p>
        <Stack gap="4">
          <Section
            v-for="site in shareRows"
            :key="site.kind"
            boxed
            level="4"
            :icon="site.icon"
            :title="site.label"
            :data-testid="`static-site-${ site.kind }`"
          >
            <template #actions>
              <span
                class="workspace-tools__site-state"
                :class="`workspace-tools__site-state--${ site.status }`"
              >{{ site.statusText }}</span>
            </template>
            <Facts
              v-if="site.up"
            >
              <template v-if="site.href">
                <dt>Address</dt>
                <dd>
                  <a
                    :href="site.href"
                    target="_blank"
                    rel="noopener noreferrer"
                  >{{ site.href }}</a>
                </dd>
              </template>
              <dt>Talks to</dt>
              <dd>{{ site.whereName || site.where || 'nothing yet' }}</dd>
              <template v-if="site.status === 'failed' && site.state?.detail">
                <dt>Why</dt>
                <dd>{{ site.state.detail }}</dd>
              </template>
            </Facts>
            <p
              v-else
              class="workspace-tools__what"
            >
              {{ site.what }}.
            </p>
            <div class="workspace-tools__actions">
              <template v-if="site.up">
                <a
                  v-if="site.href"
                  :href="site.href"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="btn role-primary btn-sm"
                >Open</a>
                <button
                  type="button"
                  class="btn role-secondary btn-sm"
                  :disabled="!!shareBusy"
                  title="Build it again from the branch as it is now."
                  @click="rebuild(site.kind)"
                >
                  {{ shareBusy === site.kind ? 'Working…' : 'Rebuild' }}
                </button>
                <button
                  type="button"
                  class="btn role-secondary btn-sm"
                  :disabled="!!shareBusy"
                  title="Point it at another Rancher. A build is routed for its target, so this rebuilds it."
                  @click="picking = site.kind"
                >
                  Point at another Rancher
                </button>
                <button
                  type="button"
                  class="btn role-secondary btn-sm workspace-tools__danger"
                  :disabled="!!shareBusy"
                  title="Take this site down."
                  @click="unshare(site.kind)"
                >
                  Release
                </button>
              </template>
              <button
                v-else
                type="button"
                class="btn role-primary btn-sm"
                :disabled="!!shareBusy"
                @click="picking = site.kind"
              >
                {{ shareBusy === site.kind ? 'Building…' : 'Build and share' }}
              </button>
            </div>
          </Section>
          <Section
            v-for="a in agentMade"
            :key="a.name"
            boxed
            level="4"
            icon="icon-globe"
            :title="a.suffix || a.name"
            data-testid="static-site-agent"
          >
            <template #actions>
              <span class="workspace-tools__site-state">made by the agent</span>
            </template>
            <Facts>
              <dt>Address</dt>
              <dd>
                <a
                  v-if="a.url"
                  :href="a.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >{{ a.url }}</a>
                <span v-else>no public name yet</span>
              </dd>
            </Facts>
            <p class="workspace-tools__what">
              Built with the rancher-share skill and managed where it was made: ask the agent to
              rebuild it or take it down.
            </p>
            <div
              v-if="a.url"
              class="workspace-tools__actions"
            >
              <a
                :href="a.url"
                target="_blank"
                rel="noopener noreferrer"
                class="btn role-primary btn-sm"
              >Open</a>
            </div>
          </Section>
        </Stack>
      </div>

      <!-- The workspace's own dev server: the one thing that can be done to it. -->
      <div
        v-else-if="opened.self"
        class="workspace-tools__panel"
      >
        <p class="workspace-tools__what">{{ opened.what }}</p>
        <Facts>
          <dt>State</dt>
          <dd>{{ opened.state }}</dd>
        </Facts>
        <div class="workspace-tools__actions">
          <button
            type="button"
            class="btn btn-sm"
            :class="opened.up ? 'role-secondary workspace-tools__danger' : 'role-primary'"
            :disabled="busy === 'self'"
            :title="opened.up
              ? 'Stop this workspace\'s dev server and keep it stopped, freeing about 2 GB.'
              : 'Let this workspace run its dev server again. It takes a minute or two to compile.'"
            @click="toggleSelf"
          >
            {{ busy === 'self' ? 'Working…' : opened.up ? 'Stop the dev server' : 'Start the dev server' }}
          </button>
        </div>
      </div>

      <!--
        The live build (live dev, Phase 3): who holds the one slot, what its build is doing, and Start, Stop,
        Renew and Open live tab. Start and Stop are the tool routes; the live UIPlugin follows them.
      -->
      <div
        v-else-if="opened.live"
        class="workspace-tools__panel"
        data-testid="live-slot"
      >
        <p class="workspace-tools__what">{{ opened.what }}</p>
        <Facts>
          <dt>State</dt>
          <dd data-testid="live-slot-state">{{ opened.state }}</dd>
          <template v-if="opened.live.mine && opened.live.build.build">
            <dt>Newest build</dt>
            <dd>#{{ opened.live.build.build }} {{ opened.live.build.state }}<template v-if="opened.live.build.ms"> in {{ (opened.live.build.ms / 1000).toFixed(1) }} s</template></dd>
          </template>
          <template v-if="opened.live.mine && (opened.live.build.errors || []).length">
            <dt>First error</dt>
            <dd class="workspace-tools__live-error">{{ opened.live.build.errors[0].file ? `${ opened.live.build.errors[0].file }: ` : '' }}{{ opened.live.build.errors[0].message }}</dd>
          </template>
          <template v-if="opened.live.bound && opened.live.bound.expires">
            <dt>Lease ends</dt>
            <dd>{{ new Date(opened.live.bound.expires).toLocaleTimeString() }}</dd>
          </template>
        </Facts>
        <div class="workspace-tools__actions">
          <template v-if="opened.live.mine">
            <button
              v-if="opened.live.build.serving"
              type="button"
              class="btn role-primary btn-sm"
              data-testid="live-slot-open"
              @click="openLiveTab"
            >
              Open live tab
            </button>
            <button
              type="button"
              class="btn role-secondary btn-sm"
              :disabled="!!busy"
              :title="`Another ${ leaseMinutes() } minutes. A live tab you are looking at renews it by itself.`"
              @click="renewLive"
            >
              Renew the lease
            </button>
            <button
              type="button"
              class="btn role-secondary btn-sm workspace-tools__danger"
              :disabled="!!busy"
              title="Stop the live build. The live UIPlugin goes with it, and every tab is back to the released bundle alone."
              data-testid="live-slot-stop"
              @click="stopLiveSlot"
            >
              Stop
            </button>
          </template>
          <button
            v-else-if="!opened.live.other"
            type="button"
            class="btn role-primary btn-sm"
            :disabled="!!busy"
            data-testid="live-slot-start"
            @click="startLive"
          >
            {{ busy === opened.kind ? 'Starting…' : 'Start the live build' }}
          </button>
        </div>
      </div>

      <!-- A leased tool: whether it is attached, and the lease. -->
      <div
        v-else-if="opened.tool"
        class="workspace-tools__panel"
      >
        <p class="workspace-tools__what">{{ opened.what }}</p>
        <Facts>
          <dt>State</dt>
          <dd>{{ opened.tool.state }}</dd>
          <template v-if="opened.tool.href && opened.tool.tool.ready">
            <dt>Address</dt>
            <dd>
              <a
                :href="opened.tool.href"
                target="_blank"
                rel="noopener noreferrer"
              >{{ opened.tool.href }}</a>
            </dd>
          </template>
        </Facts>
        <div class="workspace-tools__actions">
          <a
            v-if="opened.tool.href && opened.tool.tool.ready"
            :href="opened.tool.href"
            target="_blank"
            rel="noopener noreferrer"
            class="btn role-primary btn-sm"
          >Open</a>
          <!--
            The shared browser has nothing to attach or release: it is one Chromium for every
            workspace, and it costs nothing when nobody is driving it.
          -->
          <template v-if="opened.tool.tool.running && !opened.tool.tool.shared">
            <button
              type="button"
              class="btn role-secondary btn-sm"
              :disabled="!!busy"
              :title="`Another ${ leaseMinutes() } minutes, for work that is not finished.`"
              @click="extend(opened.kind)"
            >
              Renew the lease
            </button>
            <button
              type="button"
              class="btn role-secondary btn-sm workspace-tools__danger"
              :disabled="!!busy"
              title="Give it back now. Everything it was holding goes with it."
              @click="release(opened.kind)"
            >
              Release
            </button>
          </template>
          <button
            v-else-if="!opened.tool.tool.running"
            type="button"
            class="btn role-primary btn-sm"
            :disabled="!!busy"
            @click="attach(opened.kind)"
          >
            {{ busy === opened.kind ? 'Attaching…' : 'Attach' }}
          </button>
        </div>
      </div>
    </DevModal>
  </Section>
</template>

<style lang="scss" scoped>
/*
 * Everything in the dialogs is styled at the TOP LEVEL rather than inside `.workspace-tools`.
 *
 * DevModal teleports its content to <body>, so the dialog is not a descendant of this
 * component's root element: a selector nested under `.workspace-tools` compiles to
 * `.workspace-tools .workspace-tools__choice-name` and matches nothing once the node has moved.
 * Scoping still works - Vue puts the scope attribute on the teleported nodes too - it is only
 * the ancestor that is gone.
 *
 * This was unstyled on first ship, and what that looks like is the name and the address run
 * together into "This Rancherhttps://rancher.ourhome.dev" with a list bullet beside it.
 */
.workspace-tools__choice-name {
  font-weight: 600;
  font-size:   14px;
}

.workspace-tools__choice-url {
  color:       var(--muted);
  font-size:   12px;
  font-family: monospace;
  word-break:  break-all;
}

.workspace-tools__empty {
  margin:    0;
  color:     var(--muted);
  font-size: 13px;
}

.workspace-tools {
  // The things, beside the caption: they wrap rather than scroll, so a narrow window gets two
  // lines and not a clipped fourth tool.
  &__rows {
    display:   flex;
    flex-wrap: wrap;
    gap:       4px 8px;
    min-width: 0;
  }

  /*
   * One thing, as a chip you can press.
   *
   * It is a button because the whole of it is: the bar says what there is and the press says
   * "tell me about this one". The row it replaces carried its own actions as small links - up
   * to five on a share - so pressing anywhere between them did nothing and a bar of four things
   * was seventeen controls wrapping onto a second line.
   */
  &__chip {
    display:       flex;
    align-items:   center;
    gap:           8px;
    min-height:    0;
    padding:       4px 10px;
    border:        1px solid transparent;
    border-radius: var(--r-sm);
    background:    transparent;
    color:         var(--input-label);
    font-size:     12px;
    // Its own, not Rancher's 40px button line-height, which made each chip a 50px slab.
    line-height:   1.3;
    text-align:    left;
    cursor:        pointer;

    &:hover,
    &:focus-visible {
      border-color: var(--border);
      background:   var(--box-bg);
      color:        var(--body-text);
    }

    // Up is the state worth reading off the bar at a glance, because it is the one that is
    // costing something - a node's cores, or a public address.
    &--up {
      color: var(--body-text);

      .workspace-tools__name { font-weight: 600; }
    }
  }

  &__icon {
    font-size:  14px;
    width:      16px;
    text-align: center;
  }

  &__state {
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
    opacity:       .8;
  }
}

/*
 * One entry's view. At the TOP LEVEL for the reason the chooser above is - DevModal teleports
 * to <body>, so a selector nested under `.workspace-tools` compiles to
 * `.workspace-tools .workspace-tools__panel` and matches nothing once the node has moved.
 */
.workspace-tools__panel {
  display:        flex;
  flex-direction: column;
  gap:            16px;
  min-width:      min(460px, 80vw);
}

.workspace-tools__what {
  margin:    0;
  color:     var(--muted);
  font-size: 13px;
}

.workspace-tools__actions {
  display:   flex;
  flex-wrap: wrap;
  gap:       8px;
}

/* A static site's state, at the end of its title row. Top level, as above. */
.workspace-tools__site-state {
  padding:       1px 8px;
  border-radius: 10px;
  font-size:     11px;
  color:         var(--muted);
  border:        1px solid var(--border);

  &--serving {
    color:        var(--success);
    border-color: var(--success);
  }

  &--building {
    color:        var(--warning);
    border-color: var(--warning);
  }

  &--failed {
    color:        var(--error);
    border-color: var(--error);
  }
}

/* The build's first error: a compiler's message, kept to its lines. Top level, as above. */
.workspace-tools__live-error {
  font-family: monospace;
  font-size:   12px;
  white-space: pre-wrap;
  word-break:  break-word;
}

/* Taking a public address down is not the same weight as opening it. */
.workspace-tools__danger {
  color:        var(--error);
  border-color: var(--error);
}
</style>
