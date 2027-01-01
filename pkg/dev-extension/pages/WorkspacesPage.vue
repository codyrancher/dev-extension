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
// stage-derive.mjs); the layout's rules are workspace-inventory.mjs. One that waits in line for room on this Rancher
// (designs/capacity) is in a group of its own, and `?room-preview=line-13` draws thirteen that are not there.
import {
  Page, Row, Spacer, Stack, UiBanner, UiButton, UiDialog, UiDot, UiEmptyState, UiHeading,
  UiIcon, UiLink, UiLinkAction, UiRowTable, UiSkeleton, UiSplitButton, UiTabBar, UiText,
} from '../ui';
import ask from '../components/ask';
import RoomAction from '../components/room/RoomAction.vue';
import MembersSheet from '../components/MembersSheet.vue';
import OpenFolderSheet from '../components/machines/OpenFolderSheet.vue';
import TitleWords from '../components/TitleWords.vue';
import WorkspacesFilterBar from '../components/WorkspacesFilterBar.vue';
import { CREATE_WORKSPACE_PROMPT } from '../make-prompts.mjs';
import { promptAgentWith } from '../overlay';
import { NarrowMixin } from '../design/narrow';
import { subscribeNow } from '../now';
import { everyWhileShown } from '../read-pacing.mjs';
import {
  listAllWorkspaces, listWorkspacesAll, listSharedWorkspaces,
  takeRegistrar, registrarState, deleteWorkspace, meNow, readMe,
} from '../api';
import { canMakeRoom, openRoom, pause, room, ROOM_PREVIEW, startAnswered, watchRoom, workspaceLine } from '../room';
import {
  ROOM_PAUSE, ROOM_TAKEN_OUT, ROOM_UNPAUSE, roomEntryAction, roomInLine, roomPlaceHint, roomRefused,
} from '../room-words.mjs';
import { identityQuoted } from '../workspace-identity.mjs';
import { startWorkspaceVia } from '../workspace-service';
import { installState } from '../install-state';
import { meRecordKeeps } from '../me-record.mjs';
import { listApps } from '../apps';
import { watch, nudge } from '../events';
import {
  machinesIn, machineWorkspacePath, machineConversationRoute, removeMachineWorkspace,
} from '../machines-api';
import { machineWorkspaceRemoveQuestion } from '../machine-words.mjs';
import { showMachineNotice } from '../machine-notice.mjs';
import { onConversations, restConversation } from '../conversations';
import { conversationsOfAll } from '../conversation-person.mjs';
import {
  workspaceStatuses, knownStatus, statusLine, stageName, attentionTone, attentionReason, workspaceTitle, unread, loadSeen,
  agentLabel, agentOf, statusDoc,
} from '../workspace-status';
import { workspaceCostIn } from '../conversation-cost.mjs';
import { stopQuestion } from '../conversation-close.mjs';
import { roleOf } from '../workspace-roles.mjs';
import { ago } from '../chat-state.mjs';
import { FIRST_RUN_EMPTY } from '../first-run-copy.mjs';
import {
  INVENTORY_GROUPS, PINNED_GROUP, RUN_STATES, wordsAfterStage, isWorkspaceRow, inventoryGroup, partitionPinned, runStateOf, runStateWhat,
  lastMovedAt, workRefs, inventoryOrder, inventoryActions, deleteQuestion, runSummary, machineWorkspaceRows,
} from '../workspace-inventory.mjs';
import { readPrefs, onPrefs, patchPrefs } from '../prefs';
import { readKept, writeKept } from '../page-memory.mjs';
import { questionCheckingHolds } from '../workspace-holds.mjs';
import { parseWorkspaceFilter, workspaceFilterMatches, workspaceRepoOf } from '../workspace-filter.mjs';
import { attentionRank } from '../stage-derive.mjs';
import {
  LEGACY_WORKSPACE_APPS, DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE, WORKSPACES_ROUTE, MY_WORK_ROUTE,
} from '../config/constants';

/** How often the list is read when there is no socket to hear it on, as the old table did. */
const REFRESH_MS = 5000;

/** How often "3m ago" is worked out again. */
const CLOCK_MS = 60_000;

/** How often the machines are read with no socket to hear them on, as the footer reads them. */
const MACHINES_MS = 15_000;

/** In line on a phone: this many, then a press for the rest, since each is a card with a button as wide as the page. */
const LINE_ROWS = 3;

/** How often Shared with me and All are read while on show: the socket carries the person's own list only. */
const SCOPE_MS = 15_000;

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

const PINNED_STORAGE_KEY = 'pinned-workspaces';

function readLocalPins() {
  try {
    const parsed = JSON.parse(readKept(PINNED_STORAGE_KEY) || '[]');

    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeLocalPins(list) {
  try {
    writeKept(PINNED_STORAGE_KEY, JSON.stringify(list));
  } catch { /* private window */ }
}

/**
 * A row's split button: Open, and `actions` behind its caret. On a row the viewer cannot open, the first of `actions` is
 * its face instead, and there is no button when there is none. `Pin to top` / `Unpin` is placed first in `menu`.
 */
function rowButton(actions, opens = true, pinned = false) {
  const [face, ...rest] = opens ? [{ id: 'open', face: 'Open' }, ...actions] : actions;

  if (!face) {
    return null;
  }
  const cleaned = rest.filter((row, i) => i || !row.divider);
  const pinRow = { id: pinned ? 'unpin' : 'pin', label: pinned ? 'Unpin' : 'Pin to top', icon: 'icon-pin' };

  return {
    options: [{ id: face.id, label: face.face }],
    verb:    face.face.replace('…', ''),
    variant: face.danger ? 'danger' : 'secondary',
    menu:    cleaned.length ? [pinRow, { id: 'pin-divider', divider: true }, ...cleaned] : [pinRow],
  };
}

export default {
  name: 'DevWorkspacesPage',

  components: {
    MembersSheet, OpenFolderSheet, Page, RoomAction, Row, Spacer, Stack, TitleWords, UiBanner, UiButton, UiDialog, UiDot, UiEmptyState, UiHeading,
    UiIcon, UiLink, UiLinkAction, UiRowTable, UiSkeleton, UiSplitButton, UiTabBar, UiText, WorkspacesFilterBar,
  },

  mixins: [ask, NarrowMixin],

  data() {
    return {
      workspaces:       registrarState.list?.workspaces || [],
      sharedWorkspaces: [],
      allWorkspaces:    [],
      allLoaded:        false,
      scope:            'mine',
      /** The tab was gone to, by the person or by where the page put them: it doesn't move by itself again. */
      scopeSettled:     false,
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
      /** Workspace name -> the action in flight on it, so its button spins and cannot be pressed twice. */
      busy:         {},
      /** Names whose delete was asked for, each with the list ('mine' or 'all') it is drawn as deleting in until that list drops it. */
      deleting:     {},
      error:        '',
      now:          Date.now(),
      /** SETTLE_WAIT_MS has passed: draw the rows with what there is. */
      waited:       false,
      /** The person's machines (GET /me/machines), whose workspaces are rows of Mine and who Create workspace offers. */
      machines:     [],
      /** The machine a workspace is being created on, or null. */
      folderMachine: null,
      /** Machine workspace names whose remove was asked for, drawn as going until the list drops them. */
      machineRemoving: {},
      /** Every waiting workspace is drawn on a phone, not only the first few. */
      lineAll:      false,
      /** Pinned workspace keys (`<name>` or `machine:<name>`), synced via prefs with localStorage fallback. */
      pinned:       readLocalPins(),
      /** Server has confirmed it stores pinnedWorkspaces; stops older dev-api [] rollbacks from wiping local pins. */
      serverPins:   false,
      /** Sequence number for in-flight togglePin calls so an older rejection never clobbers a newer click. */
      pinSeq:       0,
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

    appsById() {
      return new Map(this.apps.map((app) => [app.id, app]));
    },

    /** Every conversation, other people's in the workspaces they share too, or null while dev-api has not said. */
    conversations() {
      return this.heard ? conversationsOfAll(this.heard) : null;
    },

    mineRows() {
      if (PREVIEW === 'none') {
        return [];
      }

      return [
        ...this.workspaces
          .filter((workspace) => meRecordKeeps(meNow.record, workspace.owner, this.install?.admin !== false) && isWorkspaceRow(workspace, this.appsById, LEGACY_WORKSPACE_APPS))
          .concat(this.previewRows)
          .map((workspace) => this.rowOf(workspace, this.conversations, false)),
        ...this.machineRows,
      ];
    },

    /** `?room-preview=`'s waiting workspaces, which no list has. */
    previewRows() {
      return ROOM_PREVIEW ? (room.capacity?.line || []).filter((line) => line.kind === 'workspace').map((line) => ({
        name: line.workspace, title: line.what, state: 'stopped', createdAt: line.since, owner: meNow.record?.owner || '', line,
      })) : [];
    },

    pinnedSet() {
      return new Set(this.pinned);
    },

    /** The machine workspaces, in Mine only: no one else's machine is on this page (R1); grouped by their chats (C11). */
    machineRows() {
      return machineWorkspaceRows(this.machines, { removing: this.machineRemoving, conversations: this.conversations || [] }).map((row) => {
        const pinned = this.pinnedSet.has(row.key);

        return {
          ...row,
          pinned,
          opens:   true,
          button:  rowButton(row.actions, true, pinned),
          signal:  this.agentSignal(row.agent),
          moved:   row.movedAt ? ago(new Date(Math.min(row.movedAt, this.now)).toISOString()) : '',
          movedOn: row.movedAt ? new Date(row.movedAt).toLocaleString() : '',
          // At the chat that asks, as a pod workspace's row lands on a waiting one.
          to:      machineConversationRoute(row.asking) || machineWorkspacePath(row.name),
        };
      });
    },

    /**
     * Create workspace's caret, once the person has a machine: one row per machine, each making one on it; one not
     * connected is drawn and refused, as dev-api would refuse it (409).
     */
    createMenu() {
      if (!this.machines.length) {
        return [];
      }

      return [
        { id: 'on-a-machine', caption: 'On a machine' },
        ...this.machines.map((machine) => ({
          id:          `machine:${ machine.id }`,
          label:       machine.name,
          disabled:    machine.state !== 'connected',
          description: machine.state === 'connected' ? '' : `${ machine.name } is not connected`,
        })),
      ];
    },

    allRows() {
      if (PREVIEW === 'none') {
        return [];
      }
      const source = this.allLoaded ? this.withState(this.allWorkspaces) : this.workspaces;

      return source
        .filter((workspace) => isWorkspaceRow(workspace, this.appsById, LEGACY_WORKSPACE_APPS))
        .map((workspace) => this.rowOf(workspace, this.conversations, true));
    },

    sharedRows() {
      if (PREVIEW === 'none') {
        return [];
      }

      return this.withState(this.sharedWorkspaces)
        .filter((workspace) => isWorkspaceRow(workspace, this.appsById, LEGACY_WORKSPACE_APPS))
        .map((workspace) => this.rowOf(workspace, this.conversations, false, true));
    },

    /** Every workspace in the active scope (Mine, Shared with me, or All for administrators). */
    rows() {
      if (this.scope === 'shared') {
        return this.sharedRows;
      }

      return this.isAdmin && this.scope === 'all' ? this.allRows : this.mineRows;
    },

    parsedFilter() {
      return parseWorkspaceFilter(this.search);
    },

    /** What is shown: the filter string (free text plus `repo:`, `role:`, `state:` terms) applied. */
    shown() {
      return this.rows.filter((row) => workspaceFilterMatches(row, this.parsedFilter, { scope: this.scope }));
    },

    /** The groups that have rows: Pinned first when non-empty, then attention groups in Mine or owner groups in Shared/All. */
    groups() {
      const { pinned, rest } = partitionPinned(this.shown, this.pinnedSet);
      const base = (this.scope === 'shared' || (this.isAdmin && this.scope === 'all'))
        ? this.ownerGroups(rest)
        : INVENTORY_GROUPS
          .map((group) => ({ ...group, rows: rest.filter((row) => row.group === group.id).sort(group.id === 'in-line' ? (a, b) => a.line.place - b.line.place : inventoryOrder) }))
          .filter((group) => group.rows.length);

      return pinned.length ? [{ ...PINNED_GROUP, rows: pinned }, ...base] : base;
    },

    /** Make room, over what waits in line: every row there has only the way out of it. */
    makesRoom() {
      return canMakeRoom();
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
      const unmade = this.rows.filter((row) => row.unmade).length;
      const held = [runSummary(this.rows.map((row) => (row.unmade ? '' : row.run.state))), unmade ? `${ unmade } not made` : ''].filter(Boolean).join(' · ');

      if (this.isAdmin && this.scope === 'all') {
        const owners = new Set(this.rows.map((r) => (r.isMine ? '__you__' : String(r.workspace.owner || r.ownerName || '')))).size;
        const ofPeople = `${ count } of ${ owners } ${ owners === 1 ? 'person' : 'people' }`;

        return held ? `${ ofPeople } · ${ held }` : ofPeople;
      }

      return held ? `${ count } · ${ held }` : count;
    },

    /** Each group is a table of its own, so no width is left to what is in one. The last has room for "Take it out" (168px) and the row's edge. */
    columns() {
      return this.narrow ? ['minmax(0, 1fr)'] : ['minmax(0, 5fr)', 'minmax(0, 4fr)', '96px', '104px', '80px', '180px'];
    },

    head() {
      return this.narrow ? [] : ['Workspace', 'Stage', 'State', 'Last moved', this.scope === 'shared' ? 'Your cost' : 'Cost', ''];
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

  },

  watch: {
    scope() {
      this.scopeSettled = true;
      this.readScope();
      if (this.scope !== 'shared') {
        this.dropLink('tab');
      }
    },

    /** The bell's Open Members, pressed while this is the page on show. */
    '$route.query'() {
      if (this.$route.name === WORKSPACES_ROUTE) {
        this.takeLink();
      }
    },
  },

  mounted() {
    readMe().catch(() => null);
    this.takeLink();
    this.stopRoom = watchRoom();
    this.stopHeard = onConversations((answer) => {
      this.heard = answer;
    });
    this.stopPrefs = onPrefs((prefs) => this.applyPrefsPins(prefs));
    readPrefs().then((prefs) => this.applyPrefsPins(prefs)).catch(() => {});
    loadSeen().then(() => {
      this.seenLoaded = true;
    });
    // The list arrives on the event socket; with none, the same path is read every five seconds.
    this.stopRegistrar = watch('/registrar', (doc) => this.takeList(doc), { every: REFRESH_MS });
    this.stopMachines = watch('/me/machines', (doc) => this.takeMachines(doc), { every: MACHINES_MS });
    this.stopScope = everyWhileShown(() => this.readScope(), SCOPE_MS);
    this.read();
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
    this.stopRoom?.();
    this.stopHeard?.();
    this.stopPrefs?.();
    this.stopRegistrar?.();
    this.stopScope?.();
    this.stopMachines?.();
    this.stopClock?.();
  },

  methods: {
    openRoom,
    quoted: identityQuoted,

    /** What the address asks for: Members (`?open=members`), or Shared with me (`?tab=shared`). */
    takeLink() {
      const { open, tab } = this.$route?.query || {};

      if (open === 'members') {
        this.membersOpen = true;
      }
      if (tab === 'shared') {
        this.scope = 'shared';
      }
    },

    closeMembers() {
      this.membersOpen = false;
      this.dropLink('open');
    },

    /** What a link asked for goes off the address with what it showed, so that the bell's next press is a link again. */
    dropLink(name) {
      const { [name]: asked, ...query } = this.$route?.query || {};

      if (asked) {
        this.$router.replace({ query, hash: this.$route.hash }).catch(() => {});
      }
    },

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
      this.dropDeleted('mine', rows);
    },

    /** Gone from the list it was deleted from: a delete that finished. */
    dropDeleted(list, rows) {
      this.deleting = Object.fromEntries(Object.entries(this.deleting).filter(([name, from]) => from !== list || rows.some((w) => w.name === name)));
    },

    async read() {
      try {
        this.take(await listAllWorkspaces());
      } catch { /* the watch says so on its next frame */ }
      await this.readScope();
    },

    /** What the scope on show lists beside the person's own, and always what is shared with them: its tab comes with the first. */
    async readScope() {
      await Promise.all([this.scope === 'all' && this.isAdmin ? this.readAll() : null, this.readShared()]);
    },

    async readAll() {
      try {
        const rows = await listWorkspacesAll();

        this.allWorkspaces = rows;
        this.allLoaded = true;
        this.dropDeleted('all', rows);
        workspaceStatuses(rows).catch(() => {});
      } catch { /* keep last known list */ }
    },

    async readShared() {
      try {
        const rows = await listSharedWorkspaces();

        this.sharedWorkspaces = rows;
        workspaceStatuses(rows).catch(() => {});
        if (this.scope === 'shared' && !rows.length) {
          this.scope = 'mine';
        } else if (this.scope === 'mine' && !this.scopeSettled && this.listed && !this.mineRows.length && rows.length && !this.$route?.query?.tab) {
          // Somebody with none of their own lands on what they have. Once a tab was gone to, it is theirs to change.
          this.scope = 'shared';
        }
      } catch { /* keep last known list */ }
    },

    onMembersChanged() {
      this.readShared();
    },

    /**
     * Create workspace: a new conversation in the agent panel with "Create a workspace to fix " in its box, unsent, the
     * cursor after it for the person to type the issue, on a phone too (`typing`; make-prompts.mjs,
     * CREATE_WORKSPACE_PROMPT). It names no issue itself, as the person asked.
     */
    async createWorkspace() {
      if (this.creating) {
        return;
      }
      this.creating = true;
      this.error = '';
      try {
        await promptAgentWith(CREATE_WORKSPACE_PROMPT, 'new-workspace', 'Prompting an agent starts your coding agent.', { typing: true });
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.creating = false;
      }
    },

    /** A workspace was made on a machine: the list is read again now, not at the next poll. */
    machinesChanged() {
      nudge('/me/machines', { force: true });
    },

    /** Create workspace's caret: a machine's row asks which folder of it becomes the workspace. */
    createPicked(id) {
      const machine = this.machines.find((m) => `machine:${ m.id }` === id);

      if (id === 'create') {
        return this.createWorkspace();
      }
      if (machine?.state === 'connected') {
        this.folderMachine = machine;
      }
    },

    /**
     * Remove a machine workspace from its row, asked first: its terminals and chats stop, its folder stays (W6). Chats
     * it could not end go to the shell's notice.
     */
    async removeMachineWorkspace(row) {
      this.error = '';
      try {
        let answer = null;
        const gone = await this.askQuestion({
          ...machineWorkspaceRemoveQuestion(row.workspace, row.machine),
          work: async() => {
            answer = await removeMachineWorkspace(row.name);
          },
        });

        if (gone) {
          showMachineNotice(answer);
          this.machineRemoving = { ...this.machineRemoving, [row.name]: true };
          nudge('/me/machines', { force: true });
        }
      } catch (e) {
        this.error = `Could not remove ${ row.name }: ${ e?.message || e }`;
      }
    },

    /**
     * A scope's own list says whose a workspace is and nothing of how it is: that is in `/registrar`, which has every
     * workspace an administrator may see, or that is shared with the person, and is pushed as one is paused or started.
     */
    withState(list) {
      const held = new Map(this.workspaces.map((workspace) => [workspace.name, workspace]));

      return list.map((workspace) => ({ ...held.get(workspace.name), ...workspace }));
    },

    /** The rows on show under who owns them, the person's own first; what they are to the person where the scope is shared. */
    ownerGroups(source = this.shown) {
      const groups = new Map();

      for (const row of source) {
        const id = row.isMine ? '__you__' : String(row.workspace.owner || row.ownerName);

        if (!groups.has(id)) {
          const role = this.scope === 'shared' ? (row.shareRole === 'collaborator' ? 'Collaborator' : 'Viewer') : '';

          groups.set(id, {
            id, name: row.isMine ? '' : row.ownerName.toLowerCase(), label: row.isMine ? 'You' : [row.ownerName, row.ownerRemoved ? 'no longer has access' : role].filter(Boolean).join(' · '), rows: [],
          });
        }
        groups.get(id).rows.push(row);
      }

      return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)).map((g) => ({ ...g, rows: g.rows.sort(inventoryOrder) }));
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
      const line = this.deleting[name] ? null : workspaceLine(name, workspace.line);
      // Taken out of line before it was made: there is nothing to pause or start, and its page has Make it now.
      const unmade = !this.deleting[name] && !line && workspace.takenOut === true;
      const run = this.deleting[name] ? { state: 'removing', live: [] } : runStateOf({ ...workspace, line, ...(unmade ? { state: 'stopped' } : {}) }, conversations);
      // One in line last moved when it was asked for.
      const movedAt = line ? Date.parse(line.since) || 0 : lastMovedAt(workspace, status, conversations);
      const cost = inSharedScope && typeof workspace.yourCost === 'number'
        ? { known: workspace.yourCost > 0, usd: workspace.yourCost }
        : (this.heard ? workspaceCostIn(this.heard, name) : null);
      const isMine = !inSharedScope && meRecordKeeps(meNow.record, workspace.owner, this.install?.admin !== false);
      // Its page refuses everybody but its owner and the people it is shared with (WorkspaceDetail notYours).
      const opens = isMine || inSharedScope || this.sharedWorkspaces.some((shared) => shared.name === name);
      // A workspace's lifecycle colors its disc where it is not up (stopped quiet, failing or going red); otherwise the
      // disc and the stage share what the work wants of you (attentionTone).
      const starts = isMine || (inSharedScope && shareRole === 'collaborator' && !ownerRemoved);
      const lifecycle = { stopped: 'muted', removing: 'error', error: 'error', 'in-line': 'waiting' }[run.state];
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
          actions.push(run.state === 'stopped' ? ROOM_UNPAUSE : ROOM_PAUSE);
        } else {
          actions = [];
        }
      } else if (inAllScope && !isMine) {
        if (ownerRemoved || run.state === 'removing') {
          actions = [];
        } else {
          actions = [
            run.state === 'stopped' ? { id: 'admin-start', label: `${ ROOM_UNPAUSE.label }…`, face: 'Start…' } : { id: 'pause', label: `${ ROOM_PAUSE.label }…`, face: 'Pause…' },
            { id: 'admin-div', divider: true },
            { id: 'admin-delete', label: 'Delete the workspace…', face: 'Delete…', danger: true },
          ];
        }
      }
      if (unmade) {
        actions = actions.filter((action) => action.danger);
      }

      const pinned = this.pinnedSet.has(name);

      return {
        key:          name,
        name,
        pinned,
        workspace,
        status,
        title,
        line,
        unmade,
        stage:        line || unmade ? '' : stage,
        isMine,
        inSharedScope,
        shareRole,
        ownerName,
        ownerRemoved,
        next:         line || unmade ? '' : ownWords(rawNext),
        tone,
        dotTitle:     lifecycle ? (unmade && ROOM_TAKEN_OUT) || runStateWhat(run, workspace, { starts }) : (status ? attentionReason({ ...status, agent }) : ''),
        signal:       line ? null : this.agentSignal(agent),
        fresh:        inSharedScope ? workspace.seen === false : opens && !!(this.seenLoaded && unread(name, status)),
        refs:         workRefs(status?.links),
        repo:         workspaceRepoOf(workspace, status),
        cluster:      workspace.cluster && workspace.cluster !== 'local' ? workspace.cluster : '',
        role:         roleOf(workspace),
        group:        line ? 'in-line' : inventoryGroup(status, agent),
        rank:         attentionRank({ ...status, agent, line }),
        run,
        runLabel:     (line && roomInLine(line)) || (unmade && 'Not made') || RUN_STATES[run.state]?.label || '',
        runTone:      RUN_STATES[run.state]?.tone || 'muted',
        runWhat:      (line && roomPlaceHint(room.capacity)) || (unmade && 'It was taken out of line before it was made.') || runStateWhat(run, workspace, { starts }),
        movedAt,
        moved:        movedAt ? ago(new Date(Math.min(movedAt, this.now)).toISOString()) : '',
        movedOn:      movedAt ? new Date(movedAt).toLocaleString() : '',
        cost:         cost?.known && !line ? `$${ cost.usd.toFixed(2) }` : '',
        opens,
        still:        !opens,
        button:       rowButton(actions, opens, pinned),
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
      if (!row.opens) {
        return;
      }
      this.$router.push(row.to);
    },

    clear() {
      this.search = '';
    },

    applyPrefsPins(prefs) {
      if (!Array.isArray(prefs?.pinnedWorkspaces)) {
        return;
      }
      if (prefs.pinnedWorkspaces.length > 0) {
        this.serverPins = true;
        this.pinned = [...prefs.pinnedWorkspaces];
        writeLocalPins(this.pinned);
      } else if (this.serverPins) {
        this.pinned = [];
        writeLocalPins([]);
      }
    },

    togglePin(row) {
      const key = row?.key || row?.name;

      if (!key) {
        return;
      }
      const was = this.pinnedSet.has(key);
      const next = was ? this.pinned.filter((k) => k !== key) : [...this.pinned, key];
      const seq = ++this.pinSeq;

      this.pinned = next;
      writeLocalPins(next);
      patchPrefs([{ op: was ? 'remove' : 'add', path: 'pinnedWorkspaces', value: key }])
        .then(() => {
          this.serverPins = true;
        })
        .catch(() => {
          if (this.pinSeq === seq) {
            this.pinned = next;
            writeLocalPins(next);
          }
        });
    },

    pick(row, id) {
      if (id === 'pin' || id === 'unpin') {
        return this.togglePin(row);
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
      if (id === ROOM_PAUSE.id) {
        return this.pauseRow(row);
      }
      if (id === ROOM_UNPAUSE.id) {
        return this.run(row, async() => startAnswered(await startWorkspaceVia(row.name, 'wait')));
      }
      if (id === 'delete') {
        return this.remove(row);
      }
      if (id === 'admin-start' || id === 'admin-delete') {
        return this.adminAct(row, id);
      }
    },

    /** Admin-with-reason action on another person's workspace (design.md §7.3, F18.6). */
    async adminAct(row, actionId) {
      const owner = row.ownerName;
      const first = owner.split(/\s+/)[0] || owner;
      const question = {
        'admin-start': {
          title:        `Start ${ owner }'s workspace?`,
          message:      `${ identityQuoted(row.title) } starts again. ${ first } sees that you started it, and why.`,
          confirmLabel: 'Start it',
          work:         async(r) => startAnswered(await startWorkspaceVia(row.name, 'wait', r)),
        },
        'admin-delete': {
          title:        `Delete ${ owner }'s workspace?`,
          message:      `${ identityQuoted(row.title) } is deleted; its pull request and ${ first }'s transcripts stay. ${ first } sees that you deleted it, and why.`,
          confirmLabel: 'Delete',
          danger:       true,
          work:         (r) => deleteWorkspace(this.$store, row.name, r),
        },
      }[actionId];

      this.error = '';
      try {
        const reason = await this.askText({
          ...(actionId === 'admin-delete' ? this.checked(row, question) : question), input: true, inputLabel: 'Why', placeholder: `${ first } sees this`,
        });

        if (reason === null) {
          return;
        }
        if (actionId === 'admin-delete') {
          this.deleting = { ...this.deleting, [row.name]: 'all' };
        }
        await this.read();
      } catch (e) {
        this.error = `${ identityQuoted(row.title) }: ${ e?.message || e }`;
      }
    },

    /** Do something with a row's workspace; `said` words why it did not happen. */
    async run(row, action, said = (why) => `${ identityQuoted(row.title) }: ${ why }`) {
      this.error = '';
      this.busy = { ...this.busy, [row.name]: true };
      try {
        await action();
        await this.read();
      } catch (e) {
        this.error = said(e?.message || String(e));
      } finally {
        this.busy = Object.fromEntries(Object.entries(this.busy).filter(([name]) => name !== row.name));
      }
    },

    /** Pause it, asked first when something of it would be lost, and with a reason when it is somebody else's. */
    pauseRow(row) {
      const target = {
        workspace: row.name, what: row.title, mine: row.isMine, owner: row.ownerName.split(/\s+/)[0], needsReason: !row.isMine && !row.inSharedScope,
      };

      return this.run(row, () => pause(target, (question) => this.askText(question)), (why) => roomRefused(why, { named: identityQuoted(row.title) }));
    },

    /** The rows of a group that are drawn: on a phone only the first few in line, until all are asked for. */
    drawn(group) {
      return this.narrow && group.id === 'in-line' && !this.lineAll ? group.rows.slice(0, LINE_ROWS) : group.rows;
    },

    /** Whether a row's button is what can be done about its place in line, rather than Open. */
    waits(row) {
      return !!row.line && !!roomEntryAction(row.line);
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

    /** `question`, which deletes `row`'s workspace, with what that holds and GitHub does not: read while it is up. */
    checked(row, question) {
      // One that was never made holds nothing.
      return row.unmade ? question : questionCheckingHolds(question, async() => {
        const { workspaceHolds } = await import('../workspace-tools');

        return workspaceHolds(row.name, { repo: row.repo, pr: row.status?.pr });
      });
    },

    /** Delete, asked first as the workspace page asks, with the dialog up and spinning while it goes. */
    async remove(row) {
      this.error = '';
      try {
        const gone = await this.askQuestion({ ...this.checked(row, deleteQuestion(row.title)), work: () => deleteWorkspace(this.$store, row.name) });

        if (gone) {
          this.deleting = { ...this.deleting, [row.name]: 'mine' };
          await this.read();
        }
      } catch (e) {
        this.error = `Could not delete ${ identityQuoted(row.title) }: ${ e?.message || e }`;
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
      just have the same pattern of opening an agent with a prefilled prompt"). Members is in the caret of the stage
      button on a workspace's page, for its owner (WorkspaceRail `canShare`).
    -->
    <template #actions>
      <!-- With a machine, the caret makes one on each (designs/machines/screens-s1.md, section 7). -->
      <UiSplitButton
        v-if="createMenu.length"
        variant="primary"
        :options="[{ id: 'create', label: 'Create workspace' }]"
        value="create"
        :menu="createMenu"
        label="Create workspace"
        more-label="Create workspace on a machine"
        :busy="creating"
        :block="narrow"
        testid="dev-workspaces-create"
        @pick="createPicked"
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
      <WorkspacesFilterBar
        v-model="search"
        :rows="rows"
        :scope="scope"
        :loading="loading"
      />
      <Row
        v-if="!loading && search.trim() && rows.length"
        gap="2"
        align="center"
        wrap
        data-testid="dev-workspaces-filter-line"
      >
        <UiText
          size="xs"
          tone="muted"
          role="status"
        >
          Showing {{ shown.length }} of {{ rows.length }} workspace{{ rows.length === 1 ? '' : 's' }}
        </UiText>
        <UiLinkAction
          data-testid="dev-workspaces-filter-clear"
          @click="clear"
        >
          Clear
        </UiLinkAction>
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
            align="center"
          >
            <UiIcon
              v-if="group.id === 'pinned'"
              name="icon-pin"
              size="sm"
              tone="accent"
            />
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
            <template v-if="group.id === 'in-line' && makesRoom && !narrow">
              <Spacer />
              <UiButton
                variant="secondary"
                size="small"
                data-testid="dev-workspaces-make-room"
                @click="openRoom"
              >
                Make room
              </UiButton>
            </template>
          </Row>
          <UiButton
            v-if="group.id === 'in-line' && makesRoom && narrow"
            variant="secondary"
            block
            data-testid="dev-workspaces-make-room"
            @click="openRoom"
          >
            Make room
          </UiButton>
          <UiRowTable
            :columns="columns"
            :head="i === 0 ? head : []"
            :rows="drawn(group)"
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
                  <!-- By its key, not its name: a machine workspace may share a pod workspace's name, and its key is
                       `machine:<name>` (workspace-inventory.mjs), so a pod row's ids stay what they were. -->
                  <UiLink
                    v-if="row.opens"
                    :to="row.to"
                    tone="default"
                    :data-testid="`dev-workspaces-row-${ row.key }`"
                  >
                    <UiText
                      size="lg"
                      weight="medium"
                    >
                      <TitleWords :text="row.title" />
                    </UiText>
                  </UiLink>
                  <UiText
                    v-else
                    size="lg"
                    weight="medium"
                    :data-testid="`dev-workspaces-row-${ row.key }`"
                  >
                    <TitleWords :text="row.title" />
                  </UiText>
                  <UiText
                    v-if="row.fresh"
                    sr-only
                  >
                    Something new you have not seen.
                  </UiText>
                  <!-- A phone: the stage and the next thing, one quiet line, then the actions as wide as the row. -->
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
                    <UiText
                      size="xs"
                      tone="muted"
                    >
                      {{ metaOf(row) }}
                    </UiText>
                    <RoomAction
                      v-if="waits(row)"
                      :line="row.line"
                      @done="read"
                      @failed="error = $event"
                    />
                    <UiSplitButton
                      v-else-if="row.button"
                      :variant="row.button.variant"
                      block
                      :options="row.button.options"
                      :menu="row.button.menu"
                      :label="`${ row.button.verb } ${ row.title }`"
                      :more-label="`More for ${ quoted(row.title) }`"
                      :menu-title="row.title"
                      :busy="!!busy[row.name]"
                      :pulse="row.fresh"
                      :testid="`dev-workspaces-actions-${ row.key }`"
                      @pick="(id) => pick(row, id)"
                    >
                      {{ row.button.options[0].label }}
                    </UiSplitButton>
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
                :data-testid="`dev-workspaces-run-${ row.key }`"
              >
                {{ row.runLabel }}
              </UiText>

              <UiText
                v-else-if="col === 3"
                tone="muted"
                tabular
                nowrap
                :title="row.movedOn ? `${ row.line ? 'In line since' : 'Last moved' } ${ row.movedOn }` : ''"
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

              <RoomAction
                v-else-if="waits(row)"
                :line="row.line"
                @done="read"
                @failed="error = $event"
              />
              <UiSplitButton
                v-else-if="row.button"
                :variant="row.button.variant"
                small
                :options="row.button.options"
                :menu="row.button.menu"
                :label="`${ row.button.verb } ${ row.title }`"
                :more-label="`More for ${ quoted(row.title) }`"
                :menu-title="row.title"
                :busy="!!busy[row.name]"
                :pulse="row.fresh"
                :testid="`dev-workspaces-actions-${ row.key }`"
                @pick="(id) => pick(row, id)"
              >
                {{ row.button.options[0].label }}
              </UiSplitButton>
            </template>
          </UiRowTable>
          <Row v-if="drawn(group).length < group.rows.length">
            <UiLinkAction
              data-testid="dev-workspaces-line-more"
              @click="lineAll = true"
            >
              Show {{ group.rows.length - drawn(group).length }} more
            </UiLinkAction>
          </Row>
        </Stack>
      </Stack>
    </Stack>

    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />

    <OpenFolderSheet
      v-if="folderMachine"
      :machine="folderMachine"
      :machines="machines"
      @changed="machinesChanged"
      @close="folderMachine = null"
    />

    <!-- The inbox's Open Members lands here (`?open=members`), for a member whose roles need a fix. -->
    <MembersSheet
      v-if="membersOpen"
      @close="closeMembers"
      @changed="onMembersChanged"
    />
  </Page>
</template>
