<script>
// The Workspaces page: every workspace the person has, as a page of its own (the person, 2026-11-30: "remove the
// workspaces from the navigation, let's create a separate page for that"; 2026-12-05: "Different information is
// relevant since it's not in nav anymore").
//
// It is the inventory, not a queue: My Work's Next up ranks what to do and its Workspaces widget says where you were.
// Here each workspace is one row of the facts that matter across all of them: what it is about, its stage and the one
// next thing, whether its agent is working or asking, whether it holds memory on the node (running, resting or
// stopped), when it last moved and, quietly, what it has cost. What needs you is first; then agents at work; then
// what waits on somebody else. The stage, the tones and the rank are the nav's own (workspace-status.ts,
// stage-derive.mjs); the layout's rules are workspace-inventory.mjs.
import {
  Box, Page, Row, Stack, UiActionSheet, UiBanner, UiButton, UiChip, UiDialog, UiDot, UiEmptyState, UiHeading, UiInput,
  UiLink, UiRowTable, UiSkeleton, UiSplitButton, UiTabBar, UiText,
} from '../ui';
import ask from '../components/ask';
import MembersSheet from '../components/MembersSheet.vue';
import { headingPromptNow, refreshPromptFacts } from '../drawer-prompts';
import { promptAgentWith } from '../overlay';
import { NarrowMixin } from '../design/narrow';
import { subscribeNow } from '../now';
import {
  listAllWorkspaces, listWorkspacesAll, listSharedWorkspaces, markWorkspaceSeen,
  takeRegistrar, registrarState, deleteWorkspace, setWorkspaceRunning, meNow, readMe,
} from '../api';
import { installState } from '../install-state';
import { meRecordKeeps } from '../me-record.mjs';
import { listApps } from '../apps';
import { watch, nudge } from '../events';
import {
  machinesIn, machineWorkspacePath, machineConversationRoute, removeMachineWorkspace,
} from '../machines-api';
import { makePrompt } from '../make-prompts.mjs';
import { machineWorkspaceRemoveQuestion } from '../machine-words.mjs';
import { onConversations, restConversation } from '../conversations';
import {
  workspaceStatuses, knownStatus, statusLine, stageName, attentionTone, attentionReason, workspaceTitle, unread, loadSeen,
  agentLabel, agentOf, statusDoc,
} from '../workspace-status';
import { workspaceCostIn } from '../conversation-cost.mjs';
import { stopQuestion } from '../conversation-close.mjs';
import { ROLES, roleOf } from '../workspace-roles.mjs';
import { ago } from '../chat-state.mjs';
import { FIRST_RUN_EMPTY } from '../first-run-copy.mjs';
import {
  INVENTORY_GROUPS, RUN_STATES, wordsAfterStage, isWorkspaceRow, workspaceHits, inventoryGroup, runStateOf, runStateWhat,
  lastMovedAt, workRefs, inventoryOrder, inventoryActions, deleteQuestion, runSummary, machineWorkspaceRows,
} from '../workspace-inventory.mjs';
import { attentionRank } from '../stage-derive.mjs';
import {
  LEGACY_WORKSPACE_APPS, DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE, MY_WORK_ROUTE,
} from '../config/constants';

/** How often the list is read when there is no socket to hear it on, as the old table did. */
const REFRESH_MS = 5000;

/** How often "3m ago" is worked out again. */
const CLOCK_MS = 60_000;

/** How often the machines are read with no socket to hear them on, as the footer reads them. */
const MACHINES_MS = 15_000;

/** A workspace's status tone as the soft palette's tone (UiDot and UiText): one color for its disc and its stage. */
const TONE = {
  green: 'done', asking: 'asking', attention: 'attention', waiting: 'waiting', working: 'working', muted: 'muted',
};

/**
 * `?workspaces-preview=none` draws the page as a Rancher with no workspace has it, and `=loading` as it is before the
 * list has come, for captures; neither changes anything.
 */
const PREVIEW = typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('workspaces-preview') || '');

/**
 * How long the list waits for the workspaces' statuses and the agents' states, which decide each row's group, before it
 * is drawn without them: drawn sooner, the rows moved between groups as they landed (the person, 2026-12-06).
 */
const SETTLE_WAIT_MS = 4000;

export default {
  name: 'DevWorkspacesPage',

  components: {
    Box, MembersSheet, Page, Row, Stack, UiActionSheet, UiBanner, UiButton, UiChip, UiDialog, UiDot, UiEmptyState, UiHeading, UiInput,
    UiLink, UiRowTable, UiSkeleton, UiSplitButton, UiTabBar, UiText,
  },

  mixins: [ask, NarrowMixin],

  data() {
    return {
      workspaces:       registrarState.list?.workspaces || [],
      sharedWorkspaces: [],
      sharedLoaded:     false,
      allWorkspaces:    [],
      allLoaded:        false,
      scope:            'mine',
      membersOpen:      false,
      /** Create workspace is opening its agent: the button spins and takes no second press. */
      creating:         false,
      install:          installState,
      listed:       !!registrarState.list,
      apps:         [],
      appsRead:     false,
      /** dev-api's `/conversations` as last heard: which agents are alive, when each last moved, what each cost. */
      heard:        null,
      seenLoaded:   false,
      search:       '',
      /** `running`: only what holds memory now; `role`: one part you play ('' for every one). */
      only:         { running: false, role: '' },
      /** Workspace name -> the action in flight on it, so its button spins and cannot be pressed twice. */
      busy:         {},
      /** Names whose delete was asked for, drawn as deleting until the list drops them. */
      deleting:     {},
      error:        '',
      /** The workspace whose actions are open as a phone's sheet, or ''. */
      sheetFor:     '',
      now:          Date.now(),
      /** SETTLE_WAIT_MS has passed: draw the rows with what there is. */
      waited:       false,
      /** The person's machines (GET /me/machines), whose workspaces are rows of Mine and who Create workspace offers. */
      machines:     [],
      /** Machine workspace names whose remove was asked for, drawn as going until the list drops them. */
      machineRemoving: {},
    };
  },

  computed: {
    isAdmin() {
      return this.install.admin === true;
    },

    hasUnseenShared() {
      return this.sharedWorkspaces.some((w) => w && w.seen === false);
    },

    /** Scope tabs: Mine, Shared with me (when any shared workspaces exist, pulsing via G1 while unseen), and All (admins). */
    scopeTabs() {
      const tabs = [
        { id: 'mine', label: 'Mine', count: this.mineRows.length },
      ];

      if (this.sharedRows.length > 0) {
        tabs.push({
          id:    'shared',
          label: 'Shared with me',
          count: this.sharedRows.length,
          pulse: this.hasUnseenShared && this.scope !== 'shared',
        });
      }
      if (this.isAdmin) {
        tabs.push({ id: 'all', label: 'All', count: this.allLoaded ? this.allRows.length : this.mineRows.length });
      }

      return tabs;
    },

    /**
     * Until the list, the apps, and what groups each row (dev-api's statuses and the agents' states) are in, the page
     * draws its skeleton: its rows, its lede and its chips are then drawn once, in their groups.
     */
    loading() {
      const grouped = (!!statusDoc.at || statusDoc.failed) && !!this.heard;

      return PREVIEW === 'loading' || !this.listed || !this.appsRead || (!grouped && !this.waited && this.workspaces.length > 0);
    },

    mineRows() {
      if (PREVIEW === 'none') {
        return [];
      }
      const apps = new Map(this.apps.map((app) => [app.id, app]));
      const conversations = this.heard ? (this.heard.conversations || []) : null;

      return [
        ...this.workspaces
          .filter((workspace) => meRecordKeeps(meNow.record, workspace.owner, this.install?.admin !== false) && isWorkspaceRow(workspace, apps, LEGACY_WORKSPACE_APPS))
          .map((workspace) => this.rowOf(workspace, conversations, false)),
        ...this.machineRows,
      ];
    },

    /** The machine workspaces, in Mine only: no one else's machine is on this page (R1); grouped by their chats (C11). */
    machineRows() {
      const conversations = this.heard ? (this.heard.conversations || []) : [];

      return machineWorkspaceRows(this.machines, { removing: this.machineRemoving, conversations }).map((row) => ({
        ...row,
        signal:  this.agentSignal(row.agent),
        moved:   row.movedAt ? ago(new Date(Math.min(row.movedAt, this.now)).toISOString()) : '',
        movedOn: row.movedAt ? new Date(row.movedAt).toLocaleString() : '',
        // At the chat that asks, as a pod workspace's row lands on a waiting one.
        to:      machineConversationRoute(row.asking) || machineWorkspacePath(row.name),
      }));
    },

    /**
     * Create workspace's caret, once the person has a machine: one row per machine, each prompting for a workspace on
     * it; one not connected is drawn and refused, as the agent's route would refuse it (409).
     */
    createMenu() {
      if (!this.machines.length) {
        return [];
      }

      return [
        { id: 'on-a-machine', caption: 'On a machine' },
        ...this.machines.map((machine) => ({
          id:          `machine:${ machine.id }`,
          label:       `Create a workspace on ${ machine.name }`,
          disabled:    machine.state !== 'connected',
          description: machine.state === 'connected' ? '' : `${ machine.name } is not connected`,
        })),
      ];
    },

    allRows() {
      if (PREVIEW === 'none') {
        return [];
      }
      const apps = new Map(this.apps.map((app) => [app.id, app]));
      const conversations = this.heard ? (this.heard.conversations || []) : null;
      const source = this.allLoaded ? this.allWorkspaces : this.workspaces;

      return source
        .filter((workspace) => isWorkspaceRow(workspace, apps, LEGACY_WORKSPACE_APPS))
        .map((workspace) => this.rowOf(workspace, conversations, true));
    },

    sharedRows() {
      if (PREVIEW === 'none') {
        return [];
      }
      const apps = new Map(this.apps.map((app) => [app.id, app]));
      const conversations = this.heard ? (this.heard.conversations || []) : null;

      return this.sharedWorkspaces
        .filter((workspace) => isWorkspaceRow(workspace, apps, LEGACY_WORKSPACE_APPS))
        .map((workspace) => this.rowOf(workspace, conversations, false, true));
    },

    /** Every workspace in the active scope (Mine, Shared with me, or All for administrators). */
    rows() {
      if (this.scope === 'shared') {
        return this.sharedRows;
      }

      return this.isAdmin && this.scope === 'all' ? this.allRows : this.mineRows;
    },

    /** What is shown: the search and the chips applied. */
    shown() {
      const q = this.search.trim().toLowerCase();

      return this.rows.filter((row) => {
        const hit = workspaceHits(row.workspace, row.status, this.search) ||
          (this.scope === 'all' && q && (
            String(row.ownerName || '').toLowerCase().includes(q) ||
            String(row.workspace.owner || '').toLowerCase().includes(q)
          ));

        return hit &&
          (!this.only.running || row.run.state === 'running') &&
          (!this.only.role || row.role === this.only.role);
      });
    },

    /** The groups that have rows: attention groups in Mine, owner groups in Shared with me and All. */
    groups() {
      if (this.scope === 'shared') {
        const byOwner = new Map();

        for (const row of this.shown) {
          const key = String(row.workspace.owner || row.ownerName || 'unknown');
          const displayOwner = String(row.workspace.ownerDisplayName || row.ownerName || row.workspace.owner || 'Unknown').trim() || 'Unknown';
          const roleWord = row.ownerRemoved
            ? 'no longer has access'
            : (row.shareRole === 'collaborator' ? 'Collaborator' : 'Viewer');

          if (!byOwner.has(key)) {
            byOwner.set(key, {
              id:      key,
              label:   `${ displayOwner } · ${ roleWord }`,
              sortKey: displayOwner.toLowerCase(),
              rows:    [],
            });
          }
          byOwner.get(key).rows.push(row);
        }

        return [...byOwner.values()]
          .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
          .map((g) => ({ ...g, rows: g.rows.sort(inventoryOrder) }));
      }
      if (this.isAdmin && this.scope === 'all') {
        const byOwner = new Map();

        for (const row of this.shown) {
          const key = row.isMine ? '__you__' : String(row.workspace.owner || row.ownerName || 'unknown');
          const displayOwner = String(row.workspace.ownerDisplayName || row.ownerName || row.workspace.owner || 'Unknown').trim() || 'Unknown';

          if (!byOwner.has(key)) {
            byOwner.set(key, {
              id:      key,
              label:   row.isMine ? 'You' : (row.ownerRemoved ? `${ displayOwner } · no longer has access` : displayOwner),
              isMine:  row.isMine,
              sortKey: row.isMine ? '' : displayOwner.toLowerCase(),
              rows:    [],
            });
          }
          byOwner.get(key).rows.push(row);
        }

        return [...byOwner.values()]
          .sort((a, b) => (a.isMine === b.isMine ? a.sortKey.localeCompare(b.sortKey) : (a.isMine ? -1 : 1)))
          .map((g) => ({ ...g, rows: g.rows.sort(inventoryOrder) }));
      }

      return INVENTORY_GROUPS
        .map((group) => ({ ...group, rows: this.shown.filter((row) => row.group === group.id).sort(inventoryOrder) }))
        .filter((group) => group.rows.length);
    },

    /** The line under the heading: how many there are and what they hold on the node. */
    lede() {
      if (this.loading || !this.rows.length) {
        return '';
      }
      if (this.scope === 'shared') {
        const running = this.rows.filter((row) => row.run.state === 'running').length;
        const base = `${ this.rows.length } shared with you`;

        return running ? `${ base } · ${ running } running` : base;
      }
      const count = `${ this.rows.length } workspace${ this.rows.length === 1 ? '' : 's' }`;
      const held = runSummary(this.rows.map((row) => row.run.state));

      if (this.isAdmin && this.scope === 'all') {
        const owners = new Set(this.rows.map((r) => (r.isMine ? '__you__' : String(r.workspace.owner || r.ownerName || '')))).size;
        const ofPeople = `${ count } of ${ owners } ${ owners === 1 ? 'person' : 'people' }`;

        return held ? `${ ofPeople } · ${ held }` : ofPeople;
      }

      return held ? `${ count } · ${ held }` : count;
    },

    runningCount() {
      return this.rows.filter((row) => row.run.state === 'running').length;
    },

    /** A chip per part you play in at least one workspace, when there is more than one. */
    roleChips() {
      const chips = ROLES.map((role) => ({ ...role, count: this.rows.filter((row) => row.role === role.id).length })).filter((role) => role.count);

      return chips.length > 1 ? chips : [];
    },

    columns() {
      return this.narrow ? ['minmax(0, 1fr)'] : ['minmax(0, 5fr)', 'minmax(0, 4fr)', '96px', '104px', '80px', 'auto'];
    },

    head() {
      return this.narrow ? [] : ['Workspace', 'Stage', 'State', 'Last moved', this.scope === 'shared' ? 'Your chats' : 'Chats', ''];
    },

    /** Placeholder rows while the list comes, the height of real ones. */
    placeholders() {
      return [1, 2, 3, 4, 5].map((n) => ({ key: `placeholder-${ n }` }));
    },

    /** What a workspace is and what makes one (onboarding N13), over the link to My Work, where one starts. */
    emptySentence() {
      return FIRST_RUN_EMPTY.workspaces;
    },

    myWorkLink() {
      return { name: MY_WORK_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

    sheetRow() {
      if (this.sheetFor === 'create') {
        // The phone's sheet names the group on its first row, as UiActionSheet draws a caption.
        const rows = this.createMenu.filter((item) => !item.caption);

        return { key: 'create', title: 'Create workspace', actions: rows.map((item, i) => (i ? item : { ...item, caption: 'On a machine' })) };
      }

      return this.sheetFor ? this.rows.find((row) => row.key === this.sheetFor) || null : null;
    },
  },

  watch: {
    scope(next) {
      if (next === 'all' && this.isAdmin) {
        this.readAll();
      }
      if (next === 'shared') {
        this.readShared();
      }
    },
  },

  mounted() {
    readMe().catch(() => null);
    if (this.$route?.query?.open === 'members') {
      this.membersOpen = true;
    }
    if (this.$route?.query?.tab === 'shared') {
      this.scope = 'shared';
    }
    this.stopHeard = onConversations((answer) => {
      this.heard = answer;
    });
    loadSeen().then(() => {
      this.seenLoaded = true;
    });
    // The list arrives on the event socket; with none, the same path is read every five seconds.
    this.stopRegistrar = watch('/registrar', (doc) => this.takeList(doc), { every: REFRESH_MS });
    this.stopMachines = watch('/me/machines', (doc) => this.takeMachines(doc), { every: MACHINES_MS });
    this.read();
    this.readShared();
    listApps(this.$store).then((apps) => {
      this.apps = apps;
    }).catch(() => {}).finally(() => {
      this.appsRead = true;
    });
    this.stopClock = subscribeNow(CLOCK_MS, (t) => {
      this.now = t;
    });
    this.settleTimer = setTimeout(() => {
      this.waited = true;
    }, SETTLE_WAIT_MS);
  },

  beforeUnmount() {
    clearTimeout(this.settleTimer);
    this.stopHeard?.();
    this.stopRegistrar?.();
    this.stopMachines?.();
    this.stopClock?.();
  },

  methods: {
    /** A /registrar frame: the rows, and their statuses asked for behind them. */
    takeList(doc) {
      const rows = takeRegistrar(doc);

      if (rows) {
        this.take(rows);
      }
    },

    /** A /me/machines frame: the machines, and a removed workspace that has left the list is no longer going. */
    takeMachines(doc) {
      this.machines = machinesIn(doc);
      const names = new Set(this.machines.flatMap((m) => (m.workspaces || []).map((w) => w.name)));

      this.machineRemoving = Object.fromEntries(Object.entries(this.machineRemoving).filter(([name]) => names.has(name)));
    },

    take(rows) {
      this.workspaces = rows;
      this.listed = true;
      workspaceStatuses(rows).catch(() => {});
      // Gone from the list: a delete that finished.
      this.deleting = Object.fromEntries(Object.entries(this.deleting).filter(([name]) => rows.some((w) => w.name === name)));
    },

    async read() {
      try {
        this.take(await listAllWorkspaces());
      } catch { /* the watch says so on its next frame */ }
      if (this.isAdmin && this.scope === 'all') {
        await this.readAll();
      }
    },

    async readAll() {
      try {
        const rows = await listWorkspacesAll();

        this.allWorkspaces = rows;
        this.allLoaded = true;
        workspaceStatuses(rows).catch(() => {});
      } catch { /* keep last known list */ }
    },

    async readShared() {
      try {
        const rows = await listSharedWorkspaces();

        this.sharedWorkspaces = rows;
        this.sharedLoaded = true;
        workspaceStatuses(rows).catch(() => {});
        if (this.scope === 'shared' && !rows.length) {
          this.scope = 'mine';
        } else if (this.scope === 'mine' && this.listed && !this.mineRows.length && rows.length && !this.$route?.query?.tab) {
          this.scope = 'shared';
        }
      } catch { /* keep last known list */ }
    },

    onMembersChanged() {
      this.readShared();
    },

    /**
     * Create workspace: a new conversation in the agent panel with the side menu's prompt for one in its box, unsent
     * (make-prompts.mjs, by way of the Workspaces heading's "prompting an agent", DevSidebar promptAgent). It names the
     * person's top assigned issue once My Work's data has been read, else the default repository.
     */
    async createWorkspace() {
      if (this.creating) {
        return;
      }
      this.creating = true;
      this.error = '';
      try {
        await refreshPromptFacts();
        await promptAgentWith(headingPromptNow('workspace').prompt, 'new-workspace', 'Prompting an agent starts your coding agent.');
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.creating = false;
      }
    },

    /** Create workspace's caret: a machine's row prompts for a workspace on it, the caret after the folder, unsent. */
    async createPicked(id) {
      const machine = this.machines.find((m) => `machine:${ m.id }` === id);

      if (id === 'create') {
        return this.createWorkspace();
      }
      if (!machine || machine.state !== 'connected' || this.creating) {
        return;
      }
      this.creating = true;
      this.error = '';
      try {
        await promptAgentWith(makePrompt('machine', { machine }).prompt, 'new-machine', 'Prompting an agent starts your coding agent.', { typing: true });
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.creating = false;
      }
    },

    /** Remove a machine workspace from its row, asked first: its terminals and chats stop, its folder stays (W6). */
    async removeMachineWorkspace(row) {
      this.error = '';
      try {
        const gone = await this.askQuestion({ ...machineWorkspaceRemoveQuestion(row.workspace, row.machine), work: () => removeMachineWorkspace(row.name) });

        if (gone) {
          this.machineRemoving = { ...this.machineRemoving, [row.name]: true };
          nudge('/me/machines', { force: true });
        }
      } catch (e) {
        this.error = `Could not remove ${ row.name }: ${ e?.message || e }`;
      }
    },

    /** A row's agent, said only when out of the ordinary: at work, or waiting on you. Idle is every other row. */
    agentSignal(agent) {
      return agent === 'working' || agent === 'input' ? { words: agentLabel(agent), tone: agent === 'input' ? 'asking' : 'working' } : null;
    },

    /** One workspace as a row: what it is about, what it needs, what it holds, when it moved, what it cost. */
    rowOf(workspace, conversations, inAllScope = false, inSharedScope = false) {
      const name = workspace.name;
      const status = knownStatus(name);
      const agent = status?.agent || agentOf(name);
      const title = workspaceTitle(workspace, workspace.title || status?.title || '');
      const ownerName = String(workspace.ownerDisplayName || workspace.ownerName || workspace.owner || 'Unknown').trim() || 'Unknown';
      const ownerFirst = ownerName.split(/\s+/)[0] || ownerName;
      const ownerRemoved = Boolean(workspace.ownerRemoved || workspace.ownerState === 'removed');
      const shareRole = inSharedScope
        ? (ownerRemoved ? 'viewer' : (workspace.shareRole || workspace.role || 'viewer'))
        : 'owner';
      const rawStage = status ? stageName(status) : '';
      const rawNext = status ? wordsAfterStage(statusLine(status), rawStage) : '';
      // F18.7: owner-named stage words when viewing another person's workspace.
      const ownWords = (s) => (inSharedScope || (inAllScope && !meRecordKeeps(meNow.record, workspace.owner, this.install?.admin !== false)))
        ? String(s || '').replace(/\bYour pass\b/g, `${ ownerFirst }'s pass`).replace(/\bYour review\b/g, `${ ownerFirst }'s review`)
        : String(s || '');
      const stage = ownWords(rawStage);
      const run = this.deleting[name] ? { state: 'removing', live: [] } : runStateOf(workspace, conversations);
      const movedAt = lastMovedAt(workspace, status, conversations);
      const cost = inSharedScope && typeof workspace.yourCost === 'number'
        ? { known: workspace.yourCost > 0, usd: workspace.yourCost }
        : (this.heard ? workspaceCostIn(this.heard, name) : null);
      const isMine = !inSharedScope && meRecordKeeps(meNow.record, workspace.owner, this.install?.admin !== false);
      // A workspace's lifecycle colors its disc where it is not up (stopped quiet, failing or going red); otherwise the
      // disc and the stage share what the work wants of you (attentionTone).
      const lifecycle = { stopped: 'muted', removing: 'error', error: 'error' }[run.state];
      const tone = lifecycle || (status ? TONE[attentionTone({ ...status, agent })] || 'muted' : (agent === 'working' ? 'working' : 'muted'));
      let actions = inventoryActions(run);

      if (inSharedScope) {
        if (shareRole === 'collaborator' && !ownerRemoved) {
          actions = [];
          if (run.live.length) {
            actions.push({
              id:          'rest',
              label:       'Stop your agent',
              description: 'Your conversation is kept and wakes when you open it',
            });
          }
          actions.push({
            id:    run.state === 'stopped' ? 'start' : 'stop',
            label: run.state === 'stopped' ? 'Start the workspace' : 'Stop the workspace',
          });
        } else {
          actions = [];
        }
      } else if (inAllScope && !isMine) {
        if (ownerRemoved) {
          actions = [];
        } else {
          actions = [
            { id: run.state === 'stopped' ? 'admin-start' : 'admin-stop', label: run.state === 'stopped' ? 'Start the workspace…' : 'Stop the workspace…' },
            { id: 'admin-div', divider: true },
            { id: 'admin-delete', label: 'Delete the workspace…', danger: true },
          ];
        }
      }

      return {
        key:          name,
        name,
        workspace,
        status,
        title,
        stage,
        isMine,
        inSharedScope,
        shareRole,
        ownerName,
        ownerRemoved,
        next:         ownWords(rawNext),
        tone,
        dotTitle:     lifecycle ? RUN_STATES[run.state].what : (status ? attentionReason({ ...status, agent }) : ''),
        signal:       this.agentSignal(agent),
        fresh:        inSharedScope ? workspace.seen === false : !!(this.seenLoaded && unread(name, status)),
        refs:         workRefs(status?.links),
        cluster:      workspace.cluster && workspace.cluster !== 'local' ? workspace.cluster : '',
        role:         roleOf(workspace),
        group:        inventoryGroup(status, agent),
        rank:         attentionRank(status ? { ...status, agent } : { agent }),
        run,
        runLabel:     RUN_STATES[run.state]?.label || '',
        runTone:      RUN_STATES[run.state]?.tone || 'muted',
        runWhat:      runStateWhat(run, workspace),
        movedAt,
        moved:        movedAt ? ago(new Date(Math.min(movedAt, this.now)).toISOString()) : '',
        movedOn:      movedAt ? new Date(movedAt).toLocaleString() : '',
        cost:         cost?.known ? `$${ cost.usd.toFixed(2) }` : '',
        actions,
        // A conversation that waits for the agent's restart: Open lands on its tab (design review of phase 3, 3.3).
        to:           {
          name: WORKSPACE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: name }, ...(run.waiting ? { query: { open: 'conversation', focus: run.waiting } } : {}),
        },
      };
    },

    /** The phone's quiet line: what it is about, whether it holds memory, when it moved; a machine's, where it is. */
    metaOf(row) {
      if (row.kind === 'machine') {
        return [row.where, row.moved].filter(Boolean).join(' · ');
      }

      return [row.refs[0]?.label, row.cluster, row.runLabel, row.moved].filter(Boolean).join(' · ');
    },

    open(row) {
      if (row?.inSharedScope && row.workspace?.seen === false) {
        row.workspace.seen = true;
        markWorkspaceSeen(row.name).catch(() => {});
      }
      this.$router.push(row.to);
    },

    toggleRole(id) {
      this.only = { ...this.only, role: this.only.role === id ? '' : id };
    },

    clear() {
      this.search = '';
      this.only = { running: false, role: '' };
    },

    pick(row, id) {
      this.sheetFor = '';
      if (row.key === 'create') {
        return this.createPicked(id);
      }
      if (id === 'open') {
        return this.open(row);
      }
      if (id === 'remove-machine-workspace') {
        return this.removeMachineWorkspace(row);
      }
      if (id === 'rest') {
        return this.rest(row);
      }
      if (id === 'stop' || id === 'start') {
        return this.run(row, () => setWorkspaceRunning(row.name, id === 'start'));
      }
      if (id === 'delete') {
        return this.remove(row);
      }
      if (id === 'admin-stop' || id === 'admin-start' || id === 'admin-delete') {
        return this.adminAct(row, id);
      }
    },

    /** Admin-with-reason action on another person's workspace (design.md §7.3, F18.6). */
    async adminAct(row, actionId) {
      const owner = String(row.workspace?.ownerDisplayName || row.ownerName || row.workspace?.owner || 'this person').trim() || 'this person';
      const first = owner.split(/\s+/)[0] || owner;

      this.error = '';
      try {
        if (actionId === 'admin-stop') {
          const reason = await this.askText({
            title:        `Stop ${ owner }'s workspace?`,
            message:      `${ row.title } stops; its conversations are kept and wake when ${ first } opens it. ${ first } sees that you stopped it, and why.`,
            input:        true,
            inputLabel:   'Why',
            placeholder:  `${ first } sees this`,
            confirmLabel: 'Stop it',
            work:         (r) => setWorkspaceRunning(row.name, false, undefined, r),
          });

          if (reason !== null) {
            await this.read();
          }
        } else if (actionId === 'admin-start') {
          const reason = await this.askText({
            title:        `Start ${ owner }'s workspace?`,
            message:      `${ row.title } starts again. ${ first } sees that you started it, and why.`,
            input:        true,
            inputLabel:   'Why',
            placeholder:  `${ first } sees this`,
            confirmLabel: 'Start it',
            work:         (r) => setWorkspaceRunning(row.name, true, undefined, r),
          });

          if (reason !== null) {
            await this.read();
          }
        } else if (actionId === 'admin-delete') {
          const reason = await this.askText({
            title:        `Delete ${ owner }'s workspace?`,
            message:      `${ row.title } is deleted; its pull request and ${ first }'s transcripts stay. ${ first } sees that you deleted it, and why.`,
            input:        true,
            inputLabel:   'Why',
            placeholder:  `${ first } sees this`,
            confirmLabel: 'Delete',
            danger:       true,
            work:         (r) => deleteWorkspace(this.$store, row.name, r),
          });

          if (reason !== null) {
            this.deleting = { ...this.deleting, [row.name]: true };
            await this.read();
          }
        }
      } catch (e) {
        this.error = `${ row.title }: ${ e?.message || e }`;
      }
    },

    async run(row, action) {
      this.error = '';
      this.busy = { ...this.busy, [row.name]: true };
      try {
        await action();
        await this.read();
      } catch (e) {
        this.error = `${ row.title }: ${ e?.message || e }`;
      } finally {
        this.busy = Object.fromEntries(Object.entries(this.busy).filter(([name]) => name !== row.name));
      }
    },

    /**
     * Stop the agent: every conversation of the workspace that is alive is rested, as a conversation tab's "Stop the
     * agent" rests one, and asked about first, as there, while one of them is in the middle of a turn.
     */
    async rest(row) {
      const live = (this.heard?.conversations || []).filter((c) => row.run.live.includes(c.id));
      const working = live.find((c) => c.state === 'working');
      const question = working ? stopQuestion(working, { agent: 'working' }) : null;

      if (question && !await this.askQuestion(question)) {
        return;
      }
      await this.run(row, async() => {
        for (const id of row.run.live) {
          await restConversation(id);
        }
      });
    },

    /** Delete, asked first as the workspace page asks, with the dialog up and spinning while it goes. */
    async remove(row) {
      this.error = '';
      try {
        const gone = await this.askQuestion({ ...deleteQuestion(row.name), work: () => deleteWorkspace(this.$store, row.name) });

        if (gone) {
          this.deleting = { ...this.deleting, [row.name]: true };
          await this.read();
        }
      } catch (e) {
        this.error = `Could not delete ${ row.name }: ${ e?.message || e }`;
      }
    },
  },
};
</script>

<template>
  <Page
    title="Workspaces"
    :lede="lede"
    phone-actions="foot"
  >
    <!--
      Create workspace, where Members was (the person, 2026-12-20: "it should be a create workspace button and it should
      just have the same pattern of opening an agent with a prefilled prompt"). A workspace's own members are its rail's.
    -->
    <template #actions>
      <!-- With a machine, the caret offers a workspace on each (designs/machines/screens-s1.md, section 7). -->
      <UiSplitButton
        v-if="createMenu.length"
        variant="primary"
        :options="[{ id: 'create', label: 'Create workspace' }]"
        value="create"
        :menu="createMenu"
        label="Create workspace"
        more-label="Create a workspace on a machine"
        :busy="creating"
        :block="narrow"
        :more-sheet="narrow"
        testid="dev-workspaces-create"
        @pick="createPicked"
        @more="sheetFor = 'create'"
      >
        Create workspace
      </UiSplitButton>
      <UiButton
        v-else
        variant="primary"
        :busy="creating"
        data-testid="dev-workspaces-create"
        @click="createWorkspace"
      >
        Create workspace
      </UiButton>
    </template>
    <!-- Its line held while the list comes, so the page under it does not move down when the count lands. -->
    <template
      v-if="loading"
      #lede
    >
      <UiSkeleton width="16em" />
    </template>
    <Stack gap="4">
      <UiTabBar
        v-if="scopeTabs.length > 1"
        v-model="scope"
        :tabs="scopeTabs"
        size="sm"
        aria-label="Whose workspaces"
        data-testid="dev-workspaces-scope"
      />
      <Row
        gap="3"
        align="center"
        wrap
      >
        <Box
          fill
          min-width="240px"
          max-width="480px"
        >
          <UiInput
            v-model="search"
            type="search"
            icon="icon-search"
            clearable
            :placeholder="scope === 'all' ? 'Find a workspace or person' : 'Find a workspace'"
            :aria-label="scope === 'all' ? 'Find a workspace by title, issue, PR number or owner' : 'Find a workspace by title, issue or PR number'"
            data-testid="dev-workspaces-search"
            @keydown.esc.prevent="search = ''"
          />
        </Box>
        <!-- The chips' place while the list comes: on a phone they are a line of their own under the search. -->
        <UiSkeleton
          v-if="loading"
          size="control"
          width="16em"
        />
        <Row
          v-else-if="runningCount || only.running || roleChips.length"
          gap="2"
          align="center"
          wrap
          data-testid="dev-workspaces-filters"
        >
          <UiChip
            v-if="runningCount || only.running"
            toggle
            :selected="only.running"
            title="Only the workspaces whose agent or dev server is holding memory on the node"
            data-testid="dev-workspaces-only-running"
            @click="only = { ...only, running: !only.running }"
          >
            Running
            <UiText
              tone="muted"
              tabular
            >
              {{ runningCount }}
            </UiText>
          </UiChip>
          <UiChip
            v-for="chip in roleChips"
            :key="chip.id"
            toggle
            :selected="only.role === chip.id"
            :data-testid="`dev-workspaces-only-${ chip.id }`"
            @click="toggleRole(chip.id)"
          >
            {{ chip.label }}
            <UiText
              tone="muted"
              tabular
            >
              {{ chip.count }}
            </UiText>
          </UiChip>
        </Row>
      </Row>

      <UiBanner
        v-if="error"
        color="error"
        closable
        :label="error"
        @close="error = ''"
      />

      <!-- Rows the shape of the real ones while the list comes, so nothing moves when it lands. -->
      <UiRowTable
        v-if="loading"
        :columns="columns"
        :head="head"
        :rows="placeholders"
        label="Workspaces, loading"
        data-testid="dev-workspaces-loading"
      >
        <template #cell="{ col }">
          <Stack
            v-if="col === 0"
            gap="1"
            fill
          >
            <UiSkeleton width="70%" />
            <UiSkeleton
              size="meta"
              width="40%"
            />
          </Stack>
          <UiSkeleton
            v-else-if="col === 1"
            width="80%"
          />
          <UiSkeleton
            v-else-if="col < 5"
            size="meta"
            width="56px"
          />
          <UiSkeleton
            v-else
            size="control"
            width="88px"
          />
        </template>
      </UiRowTable>

      <UiEmptyState
        v-else-if="!rows.length"
        icon="icon-folder"
        :title="scope === 'all' ? 'Nobody has a workspace yet' : 'No workspaces yet'"
        :description="scope === 'all' ? '' : emptySentence"
        data-testid="dev-workspaces-empty"
      >
        <template
          v-if="scope !== 'all'"
          #actions
        >
          <UiText>
            Start one from <UiLink
              :to="myWorkLink"
              data-testid="dev-workspaces-empty-my-work"
            >My Work</UiLink>.
          </UiText>
        </template>
      </UiEmptyState>

      <UiEmptyState
        v-else-if="!groups.length"
        icon="icon-search"
        :title="search.trim() ? (scope === 'all' ? `No workspace or person matches “${ search.trim() }”` : `No workspace matches “${ search.trim() }”`) : 'No workspace matches these filters'"
        data-testid="dev-workspaces-no-matches"
      >
        <template #actions>
          <UiButton
            variant="secondary"
            size="small"
            data-testid="dev-workspaces-clear"
            @click="clear"
          >
            Show every workspace
          </UiButton>
        </template>
      </UiEmptyState>

      <Stack
        v-else
        gap="6"
      >
        <Stack
          v-for="(group, i) in groups"
          :key="group.id"
          gap="2"
          :data-testid="`dev-workspaces-group-${ group.id }`"
        >
          <Row
            gap="2"
            align="baseline"
          >
            <UiHeading
              :level="2"
              tone="muted"
            >
              {{ group.label }}
            </UiHeading>
            <UiText
              size="sm"
              tone="muted"
              tabular
            >
              {{ group.rows.length }}
            </UiText>
          </Row>
          <UiRowTable
            :columns="columns"
            :head="i === 0 ? head : []"
            :rows="group.rows"
            :label="group.label"
            press
            @press="open"
          >
            <template #cell="{ row, col }">
              <!-- What it is about: the whole title, and the issue or PR it came from. The cell's whole width, so a phone's
                   Open sits at the row's end whatever the title's length. -->
              <Row
                v-if="col === 0"
                gap="3"
                align="baseline"
                fill
              >
                <UiDot
                  size="md"
                  :tone="row.tone"
                  :pulse="row.run.state === 'removing' || row.signal?.tone === 'working'"
                  :title="row.dotTitle"
                />
                <Stack
                  gap="1"
                  fill
                >
                  <UiLink
                    :to="row.to"
                    tone="default"
                    :data-testid="`dev-workspaces-row-${ row.name }`"
                  >
                    <UiText
                      size="lg"
                      weight="medium"
                    >
                      {{ row.title }}
                    </UiText>
                  </UiLink>
                  <UiText
                    v-if="row.fresh"
                    sr-only
                  >
                    Something new you have not seen.
                  </UiText>
                  <!-- A phone: the stage and the next thing, then one quiet line with the actions at its end. -->
                  <template v-if="narrow">
                    <UiText
                      v-if="row.phoneState"
                      size="sm"
                      :tone="row.phoneState.tone"
                      :title="row.phoneState.title"
                    >
                      {{ row.phoneState.word }}
                    </UiText>
                    <Row
                      v-if="row.stage || row.signal"
                      gap="1"
                      wrap
                    >
                      <UiText
                        v-if="row.stage"
                        size="sm"
                        weight="medium"
                        :tone="row.tone"
                      >
                        {{ row.stage }}
                      </UiText>
                      <UiText
                        v-if="row.next"
                        size="sm"
                        tone="secondary"
                      >
                        · {{ row.next }}
                      </UiText>
                      <UiText
                        v-if="row.signal"
                        size="sm"
                        :tone="row.signal.tone"
                      >
                        · {{ row.signal.words }}
                      </UiText>
                    </Row>
                    <Row
                      gap="2"
                      align="center"
                      justify="between"
                    >
                      <UiText
                        size="xs"
                        tone="muted"
                      >
                        {{ metaOf(row) }}
                      </UiText>
                      <UiSplitButton
                        variant="secondary"
                        small
                        fit
                        more-sheet
                        :options="[{ id: 'open', label: 'Open' }]"
                        value="open"
                        :menu="row.actions"
                        :label="`Open ${ row.title }`"
                        :more-label="`More for ${ row.title }`"
                        :busy="!!busy[row.name]"
                        :pulse="row.fresh"
                        :testid="`dev-workspaces-actions-${ row.name }`"
                        @pick="(id) => pick(row, id)"
                        @more="sheetFor = row.key"
                      >
                        Open
                      </UiSplitButton>
                    </Row>
                  </template>
                  <!-- A machine workspace: its machine and its folder. -->
                  <UiText
                    v-else-if="row.where"
                    size="xs"
                    tone="muted"
                    :data-testid="`dev-workspaces-where-${ row.name }`"
                  >
                    {{ row.where }}
                  </UiText>
                  <Row
                    v-else-if="row.refs.length || row.cluster"
                    gap="2"
                    wrap
                  >
                    <UiText
                      v-for="ref in row.refs"
                      :key="ref.url"
                      size="xs"
                    >
                      <UiLink
                        :href="ref.url"
                        external
                        tone="muted"
                      >
                        {{ ref.label }}
                      </UiLink>
                    </UiText>
                    <UiText
                      v-if="row.cluster"
                      size="xs"
                      tone="muted"
                    >
                      {{ row.cluster }}
                    </UiText>
                  </Row>
                </Stack>
              </Row>

              <!-- Its stage, in the color its disc is, and the one next thing; then only what is out of the ordinary. -->
              <Stack
                v-else-if="col === 1"
                gap="1"
              >
                <Row
                  v-if="row.stage"
                  gap="1"
                  wrap
                >
                  <UiText
                    weight="medium"
                    :tone="row.tone"
                  >
                    {{ row.stage }}
                  </UiText>
                  <UiText
                    v-if="row.next"
                    tone="secondary"
                  >
                    · {{ row.next }}
                  </UiText>
                </Row>
                <UiText
                  v-if="row.signal"
                  size="sm"
                  :tone="row.signal.tone"
                >
                  {{ row.signal.words }}
                </UiText>
              </Stack>

              <UiText
                v-else-if="col === 2"
                :tone="row.runTone"
                :title="row.runWhat"
                :data-testid="`dev-workspaces-run-${ row.name }`"
              >
                {{ row.runLabel }}
              </UiText>

              <UiText
                v-else-if="col === 3"
                tone="muted"
                tabular
                nowrap
                :title="row.movedOn ? `Last moved ${ row.movedOn }` : ''"
              >
                {{ row.moved }}
              </UiText>

              <UiText
                v-else-if="col === 4"
                size="sm"
                tone="muted"
                tabular
                :title="row.cost ? (scope === 'shared' ? 'What your own conversations in it have cost' : 'What its conversations have cost') : ''"
              >
                {{ row.cost }}
              </UiText>

              <UiSplitButton
                v-else
                variant="secondary"
                small
                :options="[{ id: 'open', label: 'Open' }]"
                value="open"
                :menu="row.actions"
                :label="`Open ${ row.title }`"
                :more-label="`More for ${ row.title }`"
                :busy="!!busy[row.name]"
                :pulse="row.fresh"
                :testid="`dev-workspaces-actions-${ row.name }`"
                @pick="(id) => pick(row, id)"
              >
                Open
              </UiSplitButton>
            </template>
          </UiRowTable>
        </Stack>
      </Stack>
    </Stack>

    <!-- A phone's caret: the same actions as a sheet from the bottom. -->
    <UiActionSheet
      v-if="sheetRow"
      :title="sheetRow.title"
      :items="sheetRow.actions"
      @pick="(id) => pick(sheetRow, id)"
      @close="sheetFor = ''"
    />

    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />

    <!-- The inbox's Open Members lands here (`?open=members`), for a member whose roles need a fix. -->
    <MembersSheet
      v-if="membersOpen"
      @close="membersOpen = false"
      @changed="onMembersChanged"
    />
  </Page>
</template>
