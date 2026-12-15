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
  workspaceTools, startTool, stopTool, renewTool, adminStopUserTool, isUserToolKind, toolHref, toolLogsHref, toolState, TOOLS, TOOLS_SHOWN
} from '../tools';
import { DEV_PRODUCT, BLANK_CLUSTER, DEFAULT_LEASE_MINUTES } from '../config/constants';
import { promptAgentWith } from '../overlay';
import { hookPromptHelp } from '../hooks/prompt-help.mjs';
import {
  Box, Card, Row, Stack, UiBadge, UiButton, UiCopyButton, UiDialog, UiEmptyState, UiFacts, UiIcon, UiLink, UiLinkAction, UiList, UiListRow, UiModal, UiSplitButton, UiText,
} from '../ui';
import { previewState, agentShares } from '../previews';
import {
  STATIC_SHARE_COPY, SHARE_PROMPTS, sharePromptSent, staticSites,
} from '../static-shares.mjs';
import { devServerState, stopDevServer, startDevServer } from '../workspace-tools';
import { watch } from '../events';
import { isAdminUser } from '@shell/store/type-map';
import { liveTabUrl } from '../channel';
import { livePluginRepos } from '../live-plugin.mjs';
import { settingsSource } from '../settings-source';
import { LIVE_TOOL_KIND } from '../live-tool.mjs';
import { identitySameRepo } from '../workspace-identity.mjs';

export default {
  name: 'WorkspaceTools',

  components: {
    Box, Card, Row, Stack, UiBadge, UiButton, UiCopyButton, UiDialog, UiEmptyState, UiFacts, UiIcon, UiLink, UiLinkAction, UiList, UiListRow, UiModal, UiSplitButton, UiText,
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

    /** True when an administrator views another person's workspace: hides Open on tools/previews (S32 as D). */
    adminView: {
      type:    Boolean,
      default: false,
    },

    /** Caller's role on this workspace (`owner`, `collaborator`, `viewer`, `admin`). */
    role: {
      type:    String,
      default: 'owner',
    },

    /** Owner's display name for shared-workspace copy. */
    ownerDisplayName: {
      type:    String,
      default: '',
    },

    /** True when the owner's Workbench access has been removed (§8.4). */
    ownerRemoved: {
      type:    Boolean,
      default: false,
    },

    /**
     * The repository the workspace is a checkout of. The live build runs on a checkout of this extension's own
     * repository (lte-live, always on: agents/docs/live-dev/plan.md, "Always on"), and that workspace's strip carries one
     * more entry, the live build.
     */
    repo: {
      type:    String,
      default: '',
    },
  },

  emits: ['notice', 'error', 'prompt'],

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
       * this workspace give me". An agent makes them (agentMade); the dashboard and Storybook
       * Installations of the dashboard-preview App are read too, for a workspace that has one
       * from before the sheet stopped building them (static-shares.mjs).
       */
      shares:   { dashboard: null, storybook: null },
      /** Shares an agent made with the rancher-share App; see agentShares. */
      agentMade: [],
      /** Whether the shares have been read once, so an empty list is not offered prompts before it is known to be empty. */
      sharesRead: false,
      SHARE_PROMPTS,
      /**
       * Which entry is open for managing, as `share:dashboard` or `tool:storybook`; '' for none.
       *
       * The strip used to carry every action on every row - built, Open, the Rancher it talks
       * to, Rebuild, Point at…, Release, times two shares and two tools - which is seventeen
       * controls on a bar whose whole job is to be glanceable, wrapping onto a second line. The
       * bar says what there IS now; what can be done about one of them is a press away.
       */
      open:           '',
      /** Stacked Tools sheet (?open=tools, design.md §5.6, D14 (a)). */
      toolsSheetOpen: false,
      /** The live slot's record (dev-api's GET /live), for a checkout of this extension; null elsewhere. */
      live:            null,
      stopLive:        null,
      /** Admin stop-with-reason target for a running user tool (`T-9`, `design.md` §8.3). */
      adminStopTarget: null,
      adminStopping:   false,
    };
  },

  computed: {
    isViewer() {
      return this.role === 'viewer' || this.ownerRemoved;
    },

    isAdminOnly() {
      return this.adminView || this.role === 'admin';
    },

    ownerFirstName() {
      const s = String(this.ownerDisplayName || '').trim();

      return s ? s.split(/\s+/)[0] : 'the owner';
    },

    viewerToolsDescription() {
      if (this.ownerRemoved) {
        return `This workspace is read-only while ${ this.ownerFirstName } has no access.`;
      }

      return `Ask ${ this.ownerFirstName } to make you a collaborator if you need to open them.`;
    },

    userToolRows() {
      return (this.tools || []).filter((t) => t && (t.userTool || isUserToolKind(t.kind)));
    },

    runningUserTools() {
      return this.userToolRows.filter((t) => t.running);
    },

    visibleUserTools() {
      if (this.isAdminOnly || this.role === 'collaborator' || this.role === 'viewer') {
        return this.runningUserTools;
      }

      return this.userToolRows;
    },

    adminStopOwnerFirst() {
      const name = String(this.adminStopTarget?.ownerName || this.ownerDisplayName || '').trim();

      return name ? name.split(/\s+/)[0] : 'the owner';
    },

    runningToolsCount() {
      return (this.tools || []).filter((t) => t && (t.running || (t.state && t.state !== 'stopped'))).length;
    },

    startingTools() {
      return (this.tools || []).some((t) => t && ((t.running && !t.ready) || t.state === 'starting'));
    },

    /**
     * Designer Guardrail #1 (`D11`): Viewers on a shared workspace (when `!ownerRemoved`) can open
     * the Tools link to see and click Open on running `u-*` user tools, while stock tools stay hidden.
     */
    showToolsLink() {
      if (this.ownerRemoved) {
        return false;
      }
      if (this.role === 'viewer') {
        return this.runningUserTools.length > 0;
      }
      if (this.isAdminOnly) {
        return this.runningToolsCount > 0;
      }

      return true;
    },

    /**
     * Every kind, running or not, in the order they are offered.
     *
     * All four are listed whether or not they are attached, because the list's job is as much to
     * say what *can* be attached as what is: the agent knows the four, and the person looking at
     * the page should not have to.
     */
    /** Every share this workspace has, one row each, whoever made it (static-shares.mjs). */
    sites() {
      return staticSites({ shares: this.shares, agentMade: this.agentMade });
    },

    /**
     * The one entry the bar shows for all of them: "Static site share", and how many are up.
     *
     * It was two chips, "Rancher share" and "Storybook share", each with its own view - and blind
     * to an agent's, which it tried to fold into whichever chip its name suggested. One entry that
     * opens the list of everything this workspace is sharing says it in one place.
     */
    sharesEntry() {
      const shared = this.sites.length;
      const building = this.sites.some((site) => site.status === 'building');

      return {
        id:     'shares',
        kind:   'shares',
        label:  'Static site share',
        icon:   'icon-globe',
        what:   STATIC_SHARE_COPY.what,
        why:    STATIC_SHARE_COPY.why,
        up:     shared > 0,
        state:  building ? 'building' : shared ? `${ shared } shared` : 'none shared',
        // ── workspace design ── the link's badge: how many are shared, or that one is building; none says nothing.
        badge:    building ? 'building' : shared || '',
        building,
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
     * Whether this workspace could be the live build's: a checkout of this extension's repository, looked at by an
     * admin (decision 5: the live build is the owner's, and only an admin's tabs are offered it). Whether it IS is
     * /live's to say, which this follows only here.
     */
    liveHere() {
      return settingsSource.version >= 0 && livePluginRepos().some((repo) => identitySameRepo(repo, this.repo)) && isAdminUser(this.$store.getters);
    },

    /**
     * The live build, as an entry of the strip, on the one workspace it runs on: what its build is doing. It is
     * always on (the owner's word, 2026-11-16) - dev-api keeps it running - so there is nothing here to start, stop
     * or renew; only to look at, and to open a tab on.
     */
    liveEntry() {
      const record = this.live || {};
      const bound = record.bound || null;
      const build = record.build || {};

      if (!bound || bound.removing || bound.workspace !== this.workspace) {
        return null;
      }

      return {
        id:    'live',
        kind:  LIVE_TOOL_KIND,
        label: 'Live build',
        icon:  'icon-refresh',
        what:  'This checkout\'s pkg/dev-extension, built on every save and loaded by any tab you switch to live. Always running, one for the whole cluster.',
        up:    true,
        state: build.serving ? `${ record.state } · serving #${ build.serving }` : (record.state || 'starting'),
        live:  { record, bound, build },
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
        ...(this.liveHere && !this.server && this.liveEntry ? [this.liveEntry] : []),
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
     * The live build, only on a checkout that could be its: pushed by every build status and every move of the tool.
     * A watch rather than a look at mount, because whether this person is an admin is known only once the shell's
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

  watch: {
    '$route.query.open': {
      immediate: true,
      handler(val) {
        if (val === 'tools') {
          this.toolsSheetOpen = true;
        }
      },
    },
  },

  mounted() {
    if (this.$route?.query?.open === 'tools') {
      this.toolsSheetOpen = true;
    }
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
      this.sharesRead = true;
    },

    /** Open one entry's view. The shares are read again as their list opens, so it says what is being shared now. */
    openEntry(entry) {
      this.open = entry.id;
      if (entry.shares) {
        this.readShares().catch(() => {});
      }
    },

    closeEntry() {
      this.open = '';
    },

    /**
     * An example prompt pressed: into this workspace's conversation, sent by the rail (its sendPrompt, which asks for
     * the coding agent first and starts a conversation when there is none), as the pull request view's prompts are.
     * The sheet closes so the conversation it went to is what is in view.
     */
    sendPrompt(prompt) {
      this.$emit('prompt', sharePromptSent(prompt));
      this.closeEntry();
    },

    toolHref,
    toolState,

    memberToolOwner(ut) {
      return String(ut?.ownerName || this.ownerDisplayName || 'Owner');
    },

    memberToolTitle(ut) {
      const owner = this.memberToolOwner(ut);
      const label = String(ut?.label || ut?.kind || 'Tool');

      return `${ owner }'s ${ label }`;
    },

    ownerUserToolOptions(ut) {
      if (ut?.running) {
        return [
          { id: 'open', label: 'Open' },
          { id: 'renew', label: 'Add 90 minutes' },
          { id: 'logs', label: 'Logs' },
          { id: 'stop', label: 'Stop', divider: true },
        ];
      }

      return [
        { id: 'start', label: 'Start' },
        { id: 'edit', label: 'Edit' },
      ];
    },

    async onOwnerUserToolPick(ut, actionId) {
      if (!ut) {
        return;
      }
      if (actionId === 'open') {
        const href = toolHref(ut);

        if (href) {
          window.open(href, '_blank', 'noopener');
        }

        return;
      }
      if (actionId === 'logs') {
        window.open(toolLogsHref(this.workspace, ut.kind), '_blank', 'noopener');

        return;
      }
      if (actionId === 'edit') {
        const id = String(ut.hookId || String(ut.kind || '').replace(/^u-/, ''));
        const spec = hookPromptHelp({ kind: 'tool', mode: 'edit', hookId: id });

        this.toolsSheetOpen = false;
        await promptAgentWith(spec.prompt, `hooks-edit-${ id }`, 'Prompting an agent starts your coding agent.').catch(() => undefined);

        return;
      }
      if (actionId === 'start') {
        await this.attach(ut.kind);

        return;
      }
      if (actionId === 'renew') {
        await this.extend(ut.kind);

        return;
      }
      if (actionId === 'stop') {
        await this.release(ut.kind);
      }
    },

    openAdminStop(ut) {
      this.adminStopTarget = ut;
    },

    async confirmAdminStop(reason) {
      const target = this.adminStopTarget;
      const clean = String(reason || '').trim();

      if (!target || !clean || this.adminStopping) {
        return;
      }
      this.adminStopping = true;
      try {
        await adminStopUserTool(this.workspace, target.kind, clean);
        this.adminStopTarget = null;
        await this.read();
      } catch (e) {
        this.$emit('error', e);
      } finally {
        this.adminStopping = false;
      }
    },

    /** The lease a tool is attached for, said in the Renew button rather than left to be guessed. */
    leaseMinutes() {
      return DEFAULT_LEASE_MINUTES;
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
          : `The ${ (TOOLS[kind]?.label || kind).toLowerCase() } is starting, and is leased for ${ DEFAULT_LEASE_MINUTES } minutes.`);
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
        this.$emit('notice', `The ${ (TOOLS[kind]?.label || kind).toLowerCase() } is released.`);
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

    /** This page in a new tab that runs the live build (the Dev menu's Open a live tab, from here). */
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
      } catch (e) {
        console.debug(`[tools] releasing the dev server: ${ e?.message || e }`); // eslint-disable-line no-console
      }
    },

    liveFacts(live) {
      const rows = [{ k: 'State', v: this.opened?.state || '' }];

      if (live.build.build) {
        rows.push({
          k: 'Newest build',
          v: `#${ live.build.build } ${ live.build.state }${ live.build.ms ? ` in ${ (live.build.ms / 1000).toFixed(1) } s` : '' }`,
        });
      }
      if ((live.build.errors || []).length) {
        const err = live.build.errors[0];

        rows.push({
          k: 'First error', slot: 'firstError', v: `${ err.file ? `${ err.file }: ` : '' }${ err.message }`
        });
      }

      return rows;
    },

    toolFacts(toolRow) {
      const rows = [{ k: 'State', v: toolRow.state }];

      if (toolRow.href && toolRow.tool.ready) {
        rows.push({ k: 'Address', v: toolRow.href });
      }

      return rows;
    },
  },
};
</script>

<template>
  <!--
    The static site share, as one of the "For review" row's chips (2026-11-26). It was one entry of a
    Tools strip of its own, beside the dev server, Storybook and Rancher; the share is the one people
    used, and a reviewer's link belongs with the rest of what is for review. The component stays on
    the page for what it does unseen - the dev server released when the stage goes idle - and its
    view below still opens on the share list.
  -->
  <!-- ── workspace design ── one of the page's review links: no glyph (it opens over the page), the count as a badge. -->
  <!-- Under D14 (a) / S32 as B, Viewers see neither Static site nor Tools links in the bar. -->
  <UiLinkAction
    v-if="!isViewer && !isAdminOnly"
    :title="sharesEntry.what"
    :badge="sharesEntry.badge"
    :badge-tone="sharesEntry.building ? 'working' : 'default'"
    data-testid="dev-for-review-share"
    @click="openEntry(sharesEntry)"
  >
    Static site
  </UiLinkAction>
  <UiLinkAction
    v-if="showToolsLink"
    :badge="runningToolsCount ? String(runningToolsCount) : ''"
    :badge-tone="startingTools ? 'working' : 'default'"
    data-testid="dev-for-review-tools"
    @click="toolsSheetOpen = true"
  >
    Tools
  </UiLinkAction>

  <!-- Stacked Tools sheet (?open=tools, design.md §5.6, D14 (a) / S32 as B). -->
  <UiModal
    v-if="toolsSheetOpen"
    title="Tools"
    width="sm"
    data-testid="workspace-tools-sheet"
    @close="toolsSheetOpen = false"
  >
    <Stack
      v-if="isViewer"
      gap="4"
      data-testid="workspace-tools-viewer"
    >
      <Stack gap="2">
        <UiText as="p">
          The tools for this workspace.
        </UiText>
        <UiText
          as="p"
          tone="muted"
        >
          Only the owner and collaborators can open a workspace's pages.
        </UiText>
      </Stack>
      <UiEmptyState
        v-if="ownerRemoved || (role === 'viewer' && runningUserTools.length === 0)"
        title="Viewers can't open this workspace's tools"
        :description="viewerToolsDescription"
        data-testid="workspace-tools-viewer-empty"
      />
      <UiList
        v-else
        boxed
        label="Workspace tools"
        data-testid="workspace-tools-viewer-user-tools"
      >
        <UiListRow
          v-for="ut in runningUserTools"
          :key="ut.kind"
          :data-testid="`workspace-tools-user-row-${ ut.kind }`"
        >
          <template #title>
            {{ memberToolTitle(ut) }}
          </template>
          <template #meta>
            Running · {{ memberToolOwner(ut) }}'s tool
          </template>
          <template #actions>
            <UiLink
              v-if="toolHref(ut)"
              :href="toolHref(ut)"
              external
              :data-testid="`workspace-tools-user-open-${ ut.kind }`"
            >
              Open
            </UiLink>
          </template>
        </UiListRow>
      </UiList>
    </Stack>
    <Stack
      v-else
      gap="4"
    >
      <UiText as="p">
        The tools for this workspace.
      </UiText>
      <UiList
        v-if="(rows && rows.length) || visibleUserTools.length"
        boxed
        label="Workspace tools"
      >
        <UiListRow
          v-for="row in rows"
          :key="row.kind"
          :data-testid="`workspace-tools-row-${ row.kind }`"
        >
          <template #title>
            {{ row.label }}
          </template>
          <template #meta>
            {{ row.state }}
          </template>
          <template #actions>
            <Row
              gap="2"
              align="center"
            >
              <UiLink
                v-if="!isAdminOnly && row.href && row.tool && row.tool.ready"
                :href="row.href"
                external
              >
                Open
              </UiLink>
              <UiButton
                v-if="row.tool && row.tool.state !== 'stopped'"
                variant="secondary"
                size="small"
                :disabled="busy === row.kind"
                @click="stop(row.kind)"
              >
                {{ isAdminOnly ? 'Stop…' : 'Stop' }}
              </UiButton>
              <UiButton
                v-else-if="!isAdminOnly"
                variant="secondary"
                size="small"
                :disabled="busy === row.kind"
                @click="start(row.kind)"
              >
                Start
              </UiButton>
            </Row>
          </template>
        </UiListRow>

        <UiListRow
          v-for="ut in visibleUserTools"
          :key="ut.kind"
          :data-testid="`workspace-tools-user-row-${ ut.kind }`"
        >
          <template #title>
            {{ isAdminOnly || ut.memberOpenOnly || role === 'collaborator' ? memberToolTitle(ut) : (ut.label || ut.kind) }}
          </template>
          <template #meta>
            {{ isAdminOnly || ut.memberOpenOnly || role === 'collaborator'
              ? `Running · ${ memberToolOwner(ut) }'s tool`
              : (ut.running ? toolState(ut) : 'Your tool · not running') }}
          </template>
          <template #actions>
            <UiButton
              v-if="isAdminOnly"
              variant="secondary"
              size="small"
              :disabled="busy === ut.kind || adminStopping"
              :data-testid="`workspace-tools-admin-stop-${ ut.kind }`"
              @click="openAdminStop(ut)"
            >
              Stop {{ memberToolTitle(ut) }}…
            </UiButton>
            <UiLink
              v-else-if="ut.memberOpenOnly || role === 'collaborator'"
              :href="toolHref(ut)"
              external
              :data-testid="`workspace-tools-user-open-${ ut.kind }`"
            >
              Open
            </UiLink>
            <UiSplitButton
              v-else
              variant="secondary"
              small
              fit
              :options="ownerUserToolOptions(ut)"
              :disabled="busy === ut.kind"
              :label="ut.running ? 'Open' : 'Start'"
              :testid="`workspace-tools-user-action-${ ut.kind }`"
              @pick="(id) => onOwnerUserToolPick(ut, id)"
            >
              {{ ut.running ? 'Open' : 'Start' }}
            </UiSplitButton>
          </template>
        </UiListRow>
      </UiList>
    </Stack>
  </UiModal>

  <UiDialog
    v-if="adminStopTarget"
    :title="`Stop ${ memberToolTitle(adminStopTarget) }?`"
    :message="`The one running for ${ workspace } stops now, and ${ adminStopOwnerFirst } can start it again. ${ adminStopOwnerFirst } sees that you stopped it, and why.`"
    input
    input-label="Why"
    :placeholder="`${ adminStopOwnerFirst } sees this`"
    confirm-label="Stop it"
    danger
    :busy="adminStopping"
    @confirm="confirmAdminStop"
    @cancel="adminStopTarget = null"
  />

  <!--
    One thing, and what can be done to it. The actions are full buttons here rather than the
    bar's small links: there is room for them, and a Release that takes a public address down
    should not be the same weight as a label.
  -->
  <UiModal
    v-if="opened"
    :title="opened.label"
    @close="closeEntry"
  >
    <!--
      Every static site this workspace shares, one row each, whoever made it: its icon, its name and its link, which
      is how it opens, and a status word only while it is not serving. With none, two prompts that ask the agent for
      one, each sent to this workspace's conversation on a press, or copied.
    -->
    <Stack
      v-if="opened.shares"
      gap="4"
      data-testid="static-site-sheet"
    >
      <Stack gap="2">
        <UiText as="p">
          {{ opened.what }}
        </UiText>
        <UiText
          as="p"
          size="sm"
          tone="secondary"
        >
          {{ opened.why }}
        </UiText>
      </Stack>
      <UiList
        v-if="sites.length"
        boxed
        label="Shared sites"
      >
        <UiListRow
          v-for="site in sites"
          :key="site.key"
          :data-testid="site.testid"
        >
          <template #lead>
            <UiIcon :name="site.icon" />
          </template>
          <template #title>
            <Stack
              gap="1"
              align="start"
            >
              <Row
                gap="2"
                wrap
              >
                <UiText weight="semibold">
                  {{ site.title }}
                </UiText>
                <UiBadge
                  v-if="site.statusText"
                  :tone="site.statusTone"
                  :title="site.statusTitle"
                  size="xs"
                  data-testid="static-site-status"
                >
                  {{ site.statusText }}
                </UiBadge>
              </Row>
              <UiLink
                v-if="site.href"
                :href="site.href"
                external
                touch
                data-testid="static-site-link"
              >
                {{ site.href }}
              </UiLink>
              <UiText
                v-else
                size="sm"
                tone="muted"
              >
                no public name yet
              </UiText>
            </Stack>
          </template>
        </UiListRow>
      </UiList>
      <Stack
        v-else-if="sharesRead"
        gap="3"
        data-testid="static-site-empty"
      >
        <UiText
          as="p"
          weight="semibold"
        >
          Nothing is shared yet
        </UiText>
        <UiText
          as="p"
          size="sm"
          tone="secondary"
        >
          Ask the agent for one. A press sends the prompt to this workspace's conversation.
        </UiText>
        <Stack gap="2">
          <Row
            v-for="prompt in SHARE_PROMPTS"
            :key="prompt.id"
            gap="2"
            align="center"
          >
            <Box fill>
              <Card
                as="button"
                type="button"
                interactive
                tone="raised"
                gap="1"
                title="Send to this workspace's conversation"
                :data-prompt="prompt.id"
                data-testid="static-site-prompt"
                @click="sendPrompt(prompt)"
              >
                <UiText>{{ prompt.text }}</UiText>
              </Card>
            </Box>
            <UiCopyButton
              :text="prompt.text"
              label="Copy prompt"
              data-testid="static-site-prompt-copy"
            />
          </Row>
        </Stack>
      </Stack>
      <UiText
        v-else
        as="p"
        size="sm"
        tone="muted"
      >
        Reading…
      </UiText>
    </Stack>

    <!-- The workspace's own dev server: the one thing that can be done to it. -->
    <Stack
      v-else-if="opened.self"
      gap="4"
    >
      <UiText
        as="p"
        size="sm"
        tone="muted"
      >
        {{ opened.what }}
      </UiText>
      <UiFacts :rows="[{ k: 'State', v: opened.state }]" />
      <Row
        gap="2"
        wrap
      >
        <UiButton
          :variant="opened.up ? 'secondary' : 'primary'"
          size="small"
          :disabled="busy === 'self'"
          :title="opened.up
            ? 'Stop this workspace\'s dev server and keep it stopped, freeing about 2 GB.'
            : 'Let this workspace run its dev server again. It takes a minute or two to compile.'"
          @click="toggleSelf"
        >
          {{ busy === 'self' ? 'Working…' : opened.up ? 'Stop the dev server' : 'Start the dev server' }}
        </UiButton>
      </Row>
    </Stack>

    <!--
      The live build, on the workspace it runs on: what it is doing, and Open live tab. It is always on, so there is
      nothing to start, stop or renew.
    -->
    <Stack
      v-else-if="opened.live"
      gap="4"
      data-testid="live-slot"
    >
      <UiText
        as="p"
        size="sm"
        tone="muted"
      >
        {{ opened.what }}
      </UiText>
      <UiFacts :rows="liveFacts(opened.live)">
        <template #[`value:State`]="{ row }">
          <UiText data-testid="live-slot-state">
            {{ row.v }}
          </UiText>
        </template>
        <template #value:firstError="{ row }">
          <UiText
            size="sm"
            mono
          >
            {{ row.v }}
          </UiText>
        </template>
      </UiFacts>
      <Row
        gap="2"
        wrap
      >
        <UiButton
          v-if="opened.live.build.serving"
          variant="primary"
          size="small"
          data-testid="live-slot-open"
          @click="openLiveTab"
        >
          Open live tab
        </UiButton>
      </Row>
    </Stack>

    <!-- A leased tool: whether it is attached, and the lease. -->
    <Stack
      v-else-if="opened.tool"
      gap="4"
    >
      <UiText
        as="p"
        size="sm"
        tone="muted"
      >
        {{ opened.what }}
      </UiText>
      <UiFacts :rows="toolFacts(opened.tool)">
        <template #[`value:Address`]="{ row }">
          <UiLink
            :href="row.v"
            external
          >
            {{ row.v }}
          </UiLink>
        </template>
      </UiFacts>
      <Row
        gap="2"
        wrap
      >
        <UiLink
          v-if="!adminView && opened.tool.href && opened.tool.tool.ready"
          :href="opened.tool.href"
          external
        >
          <UiButton
            variant="primary"
            size="small"
          >
            Open
          </UiButton>
        </UiLink>
        <!--
          The shared browser has nothing to attach or release: it is one Chromium for every
          workspace, and it costs nothing when nobody is driving it.
        -->
        <template v-if="opened.tool.tool.running && !opened.tool.tool.shared">
          <UiButton
            v-if="!adminView"
            variant="secondary"
            size="small"
            :disabled="!!busy"
            :title="`Another ${ leaseMinutes() } minutes, for work that is not finished.`"
            @click="extend(opened.kind)"
          >
            Renew the lease
          </UiButton>
          <UiButton
            variant="secondary"
            size="small"
            :disabled="!!busy"
            title="Give it back now. Everything it was holding goes with it."
            @click="release(opened.kind)"
          >
            Release
          </UiButton>
        </template>
        <UiButton
          v-else-if="!opened.tool.tool.running"
          variant="primary"
          size="small"
          :disabled="!!busy"
          @click="attach(opened.kind)"
        >
          {{ busy === opened.kind ? 'Attaching…' : 'Attach' }}
        </UiButton>
      </Row>
    </Stack>
  </UiModal>
</template>
