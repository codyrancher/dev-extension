<script>
// A machine workspace's page (designs/machines/screens-s1.md, sections 8 to 10): its machine, its terminal tabs and
// + New, and nothing of a pod workspace's rail (spec W3). WorkspaceRail is a pod workspace's stages, pull request,
// review, preview, start and Members; none of them means anything for a folder on a machine, so this draws its own,
// smaller rail around the same strip (ConversationTabbed) instead, and a pod workspace's page is left as it was
// (designs/machines/handoffs/c1.md says why).
//
// A terminal tab is a record of dev-api's (GET /me/machine-workspaces/{name}), so a second browser sees the same tabs
// (T6), and a terminal reattaches to its tmux session on the machine after a reload (T2). A chat tab is a conversation
// whose id is the workspace's (`m-<name>-<n>`), as dev-api's conversations document lists it, and closes as a pod
// workspace's does: rested, kept, and opened again from the closed ones (C10). The machine's own fixes are its sheet's
// (MachineCard, mode="sheet"), which the page opens; the questions it asks are RemoveMachine's.
import { defineAsyncComponent } from 'vue';
import Tab from '@shell/components/Tabbed/Tab';
import {
  Box, Page, Row, Spacer, Stack, StickyBar, UiBanner, UiButton, UiDialog, UiDot, UiEmptyState, UiIcon,
  UiIconButton, UiInput, UiLoading, UiModal, UiSpinner, UiSplitButton, UiText,
} from '../ui';
import ConversationTabbed from '../components/tabbed/ConversationTabbed.vue';
import ConversationTab from '../components/tabbed/ConversationTab.vue';
import SMenu from '../components/ui/SMenu.vue';
import MachineTerminal from '../components/machines/MachineTerminal.vue';
import MachineChat from '../components/machines/MachineChat.vue';
import NewConversationModal from '../components/NewConversationModal.vue';
import MachineCard from '../components/machines/MachineCard.vue';
import RemoveMachine from '../components/machines/RemoveMachine.vue';
import ask from '../components/ask';
import { NarrowMixin } from '../design/narrow';
import { watch, nudge } from '../events';
import { readPrefs, onPrefs, patchPrefs } from '../prefs';
import { focusConversation } from '../chat-focus';
import { updateWords } from '../chat-state.mjs';
import { cliMark, machineNewChoices, machineNewFace } from '../agent-clis.mjs';
import {
  createConversation, machineConversationNames, onConversations, renameConversation, restConversation, whileHeld,
} from '../conversations';
import {
  closedOf, closedLine, closeQuestion, stopQuestion, unmarkMade,
} from '../conversation-close.mjs';
import {
  addMachineTerminal, checkMachine, machinesIn, readMachineWorkspace, removeMachineTerminal, renameMachineTerminal,
} from '../machines-api';
import { machineFolderShown, machineNewKeyUnread, machineStatus } from '../machine-words.mjs';
import {
  machineChatGeneration, machineChatUnnamed, machinePageActions, machinePageEmpty, machinePhoneBar, machineTabs, machineTerminalCloseQuestion,
  machineWorkspaceChats,
} from '../machine-workspace-page.mjs';
import { BLANK_CLUSTER, DEV_PRODUCT, WORKSPACES_ROUTE } from '../config/constants';
import { readKept, writeKept } from '../page-memory.mjs';

// How often the page reads its workspace again when dev-api's socket is not pushing it, for tabs opened, renamed or
// closed in another browser (T6): the hub's own cadence for the path, which pushes it at once on any machine write.
const READ_MS = 5_000;
// A refused terminal reads the machine again, at most this often, however many tabs were refused at once.
const REREAD_MS = 3_000;
// Only for a machine that is not set up, which a workspace's machine seldom is: loaded when it is.
const AddMachineSheet = defineAsyncComponent(() => import('../components/machines/AddMachineSheet.vue'));
const OpenFolderSheet = defineAsyncComponent(() => import('../components/machines/OpenFolderSheet.vue'));

export default {
  name: 'MachineWorkspace',

  components: {
    AddMachineSheet, OpenFolderSheet, Box, ConversationTab, ConversationTabbed, MachineCard, MachineChat, MachineTerminal, NewConversationModal,
    Page, RemoveMachine, Row, SMenu, Spacer, Stack, StickyBar, Tab, UiBanner, UiButton, UiDialog, UiDot,
    UiEmptyState, UiIcon, UiIconButton, UiInput, UiLoading, UiModal, UiSpinner, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin, ask],

  data() {
    return {
      TAB_MENU:  [{ id: 'rename', label: 'Rename' }, { id: 'close', label: 'Close' }],
      // GET /me/machine-workspaces/{name}'s answer: the workspace, its machine as it is now, and its terminal tabs.
      doc:       null,
      loaded:    false,
      missing:   false,
      readError: '',
      // The person's machines whole (GET /me/machines), for the machine's sheet, its user and its newest state.
      machines:  [],
      // Whether the machines list came after the page's own read (machine).
      listLast:  false,
      shown:     '',
      // The link's tab once it has been shown, so a later read does not take the person back to it.
      focused:   '',
      // dev-api's conversations document as this tab last heard it, which says which chats the workspace has.
      heard:     null,
      // The agent pod's names for them (machineConversationNames), and the ids they were read for.
      names:     null,
      namedFor:  '',
      // Chats made here that the document does not carry yet, and titles given here that no read has carried yet.
      made:      [],
      retitled:  {},
      // The person's closed chats (`closedConversations`, id to when), and the CLI + New starts with (`cli`).
      closedMarks: {},
      defaultCli:  '',
      // A chat's PodTerminal is mounted from the first time it is shown, as the drawer's are, and stays.
      seen:      [],
      choosing:  false,
      stopping:  '',
      opening:   false,
      held:      '',
      renaming:  '',
      draft:     '',
      closing:   '',
      checking:  false,
      sheet:     false,
      adding:    false,
      /** Another folder of the machine is being opened, from its sheet. */
      creating:  false,
      // A phone's open tab, in its sheet (UiModal); the strip's tabs are rows there.
      phoneTab:  '',
      working:   '',
      said:      null,
      error:     '',
    };
  },

  computed: {
    name() {
      return String(this.$route?.params?.name || '');
    },

    workspace() {
      return this.doc?.workspace || null;
    },

    /**
     * The machine whole when the machines list has it, for its user and its sheet. Its state is whichever came last: the
     * page's own read (every few seconds, and again as soon as a terminal is refused) or the list, the record the footer
     * and the cards draw, which is told of a change as it happens. The read alone won, so the page said Connecting for
     * seconds beside a footer that said connected (W5).
     */
    machine() {
      const own = this.doc?.machine || null;
      const whole = own && this.machines.find((m) => m.id === own.id);

      if (!whole) {
        return own;
      }

      return { ...whole, ...own, ...(this.listLast && whole.state ? { state: whole.state, detail: whole.detail } : {}) };
    },

    terminals() {
      return this.doc?.terminals || [];
    },

    /** The workspace's chats, oldest first: the document's, then any made here that it does not carry yet; none ended. */
    chats() {
      return machineWorkspaceChats(this.heard, this.name, this.names, this.made).map((c) => (this.retitled[c.id] ? { ...c, title: this.retitled[c.id] } : c));
    },

    closedChats() {
      return closedOf(this.chats, this.closedMarks).closed;
    },

    /** The strip: terminals and the chats not closed, in the order they were opened. */
    tabs() {
      return machineTabs(this.terminals, closedOf(this.chats, this.closedMarks).open);
    },

    /** "2 closed conversations · Open", newest first, as a pod workspace's strip says them. */
    closedWords() {
      return closedLine(this.closedChats.length);
    },

    closedChoices() {
      return this.closedChats.map((c) => ({ id: c.id, label: `Open ${ c.title || 'Conversation' }` }));
    },

    newChoices() {
      return machineNewChoices(this.machine);
    },

    newFace() {
      return machineNewFace(this.machine, this.defaultCli);
    },

    /** The dialog's CLIs: + New's own rows for them, so one not found on the machine is disabled there too (N3). */
    newClis() {
      return this.newChoices.filter((r) => r.cli);
    },

    folder() {
      return machineFolderShown(this.workspace?.folder, this.machine);
    },

    status() {
      return machineStatus(this.machine);
    },

    /** One phrase, `Not answering: timed out`: the detail says why the word is so, so it reads as part of it. */
    stateWords() {
      const { word, detail } = this.status;

      return detail ? `${ word }: ${ detail.charAt(0).toLowerCase() }${ detail.slice(1) }` : word;
    },

    actions() {
      return machinePageActions(this.machine);
    },

    phoneBar() {
      return machinePhoneBar(this.machine, this.newChoices, this.newFace);
    },

    empty() {
      return machinePageEmpty(this.machine, this.folder);
    },

    /** Under "Nothing open yet": where to open one, or what is kept of the chats closed here. */
    emptyText() {
      const closed = this.closedChats.length;

      return closed ? `${ this.closedWords }. Everything said in ${ closed === 1 ? 'it' : 'them' } is kept.` : this.empty.text;
    },

    /** Its words while Check again runs, which only the machine line says (section 8). */
    signingIn() {
      const name = this.machine?.name || 'the machine';

      return this.machine?.user ? `Signing in to ${ name } as ${ this.machine.user }…` : `Signing in to ${ name }…`;
    },

    /** A link's `?open=conversation&focus=<id>` (machineConversationRoute): the tab it names, once the page has it. */
    focus() {
      return this.$route?.query?.open === 'conversation' ? String(this.$route.query.focus || '') : '';
    },

    phoneOpen() {
      return this.tabs.find((t) => t.key === this.phoneTab) || null;
    },
  },

  watch: {
    name() {
      this.doc = null;
      this.loaded = false;
      this.focused = '';
      this.shown = this.name ? readKept(`machine-tab.${ this.name }`) : '';
      this.read();
      this.watchDoc();
    },

    tabs(list, old) {
      if (this.focus && this.focus !== this.focused && list.some((t) => t.key === this.focus)) {
        this.focused = this.focus;
        this.open(this.focus);
      } else if (!list.some((t) => t.key === this.shown)) {
        // The shown tab was closed, here or in another browser: the one that took its place, as a browser's tabs do;
        // on initial load, restore the last-focused tab for this workspace if it still exists.
        const kept = this.name ? readKept(`machine-tab.${ this.name }`) : '';
        const at = (old || []).findIndex((t) => t.key === this.shown);
        const next = at >= 0
          ? list[Math.min(at, list.length - 1)]
          : (list.find((t) => t.key === kept) || list[0]);

        this.shown = next ? next.key : '';
      }
      if (this.phoneTab && !list.some((t) => t.key === this.phoneTab)) {
        this.phoneTab = '';
      }
    },

    shown(key) {
      if (key && this.name) {
        writeKept(`machine-tab.${ this.name }`, key);
      }
      this.see(key);
    },

    phoneTab(key) {
      this.see(key);
    },
  },

  created() {
    // Not reactive: each chat still without a name, by where its document row was last (unnamedMoved).
    this.moves = new Map();
    // Not reactive either: the machine state this page last asked the list to catch up with (listBehind).
    this.listAsked = '';
    this.shown = this.name ? readKept(`machine-tab.${ this.name }`) : '';
    this.read();
  },

  mounted() {
    this.stopMachines = watch('/me/machines', (doc) => {
      this.machines = machinesIn(doc);
      this.listLast = true;
    }, { every: 15_000 });
    this.stopChats = onConversations((answer) => {
      this.heard = answer;
      this.nameChats(this.unnamedMoved());
    });
    // The same preferences a pod workspace's strip reads, so + New and the closed chats mean the same thing here.
    readPrefs().then((prefs) => {
      this.defaultCli = prefs.cli || '';
      this.closedMarks = prefs.closedConversations || {};
    }).catch(() => undefined);
    this.stopPrefs = onPrefs((prefs) => {
      this.closedMarks = prefs?.closedConversations || {};
    });
    this.watchDoc();
  },

  beforeUnmount() {
    this.stopMachines?.();
    this.stopChats?.();
    this.stopPrefs?.();
    this.stopDoc?.();
  },

  methods: {
    /**
     * The workspace as dev-api pushes it (`/me/machine-workspaces/<name>` is one of the hub's paths), and this page's
     * own read where nothing pushes it. A path the hub cannot read (the workspace removed in another browser) is
     * polled with that read, which says why: gone, not yours, or not answering.
     */
    watchDoc() {
      this.stopDoc?.();
      const name = this.name;

      this.stopDoc = watch(`/me/machine-workspaces/${ encodeURIComponent(name) }`, (doc) => {
        if (name === this.name && doc?.workspace) {
          this.take(doc);
        }
      }, { every: READ_MS, read: () => this.read() });
    },

    take(doc) {
      this.doc = doc;
      this.listLast = false;
      this.missing = !doc?.workspace || !doc?.machine;
      this.readError = '';
      this.loaded = true;
      this.listBehind(doc?.machine);
    },

    /**
     * This page reads its machine every 5 s and the list (the footer, its cards, the Workspaces page) is read every 15:
     * a read here that says another state than the list holds has the list read now, so they all catch up with the page
     * at once rather than up to 15 s later, at an outage's edges (reviews/p1a-10043-designer.md, 1). Once for each
     * state read, so a list still behind is not asked again on every read.
     */
    listBehind(own) {
      const listed = own?.state && this.machines.find((m) => m.id === own.id);
      const behind = listed?.state && listed.state !== own.state ? `${ own.id }:${ own.state }` : '';

      if (behind && behind !== this.listAsked) {
        nudge('/me/machines', { force: true });
      }
      this.listAsked = behind;
    },

    async read() {
      const name = this.name;

      try {
        const doc = await readMachineWorkspace(name);

        if (name !== this.name) {
          return null;
        }
        this.take(doc);

        return doc;
      } catch (e) {
        if (name !== this.name) {
          return null;
        }
        if ([403, 404].includes(Number(e?.status))) {
          this.missing = true;
          this.doc = null;
        } else {
          // What was read stays on show: the terminals keep working while dev-api does not answer.
          this.readError = `Workbench could not read ${ name }. It tries again by itself.`;
        }
      } finally {
        this.loaded = true;
      }

      return null;
    },

    /** A terminal refused for the machine's sake: the machine the page holds is out of date, so read it again. */
    reread() {
      const now = Date.now();

      if (now - (this.rereadAt || 0) < REREAD_MS) {
        return;
      }
      this.rereadAt = now;
      this.read();
    },

    show(tab) {
      this.shown = tab;
      this.$nextTick(() => this.$refs.tabs?.select?.(tab));
    },

    /** On a phone in its sheet, else on show in the strip. */
    open(key) {
      if (this.narrow) {
        this.phoneTab = key;
      } else {
        this.show(key);
      }
    },

    see(key) {
      if (key && !this.seen.includes(key)) {
        this.seen = [...this.seen, key];
      }
    },

    /**
     * Whether a chat with no name of its own yet (machineChatUnnamed) has moved in the document since the last answer:
     * agents-api names a chat from its first prompt, so its names are worth reading again then, once per move, and not
     * once it has a name. A move rather than a state: a machine chat's row says `idle` from its SessionStart, before any
     * turn (`stops: 0`), and its first prompt moves it to `working`, its end back to `idle` with a stop. A chat made
     * here starts from nothing carried (`''`), and is followed until the document carries it, named or not: a read
     * made that soon can still be answered with the name of the ended chat whose id it was given.
     */
    unnamedMoved() {
      const rows = new Map((this.heard?.conversations || []).map((row) => [String(row?.id || ''), row]));
      const now = new Map();
      let moved = false;

      for (const chat of this.chats) {
        const own = rows.get(chat.id);
        // A made chat over an ended one's row (`over`): that row is not this chat's.
        const row = own && !(chat.over && machineChatGeneration(own) === chat.over) ? own : null;
        const at = row ? `${ row.state }|${ Number(row.stops) || 0 }` : '';

        if (!machineChatUnnamed(chat) && this.moves.get(chat.id) !== '') {
          continue;
        }
        moved = moved || (this.moves.has(chat.id) && this.moves.get(chat.id) !== at);
        now.set(chat.id, at);
      }
      this.moves = now;

      return moved;
    },

    /**
     * The chats' names, read again only when the document lists a chat that was not there at the last read, or when
     * asked (`again`), after one is made or renamed here. A read that fails keeps the names it had.
     */
    async nameChats(again = false) {
      const ids = this.chats.map((c) => c.id).join(',');

      if (!this.name || (!again && ids === this.namedFor)) {
        return;
      }
      this.namedFor = ids;
      const name = this.name;
      const names = await machineConversationNames(name);

      if (names && name === this.name) {
        this.names = names;
        // A title a read now carries is the record's again; one it does not is still this tab's to show.
        this.retitled = Object.fromEntries(Object.entries(this.retitled).filter(([id, title]) => names.get(id)?.title !== title));
      }
    },

    onTab({ tab }) {
      if (tab?.name) {
        this.shown = tab.name;
      }
    },

    goToWorkspaces() {
      this.$router.push({ name: WORKSPACES_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } });
    },

    /** + New's rows: a terminal, a chat with a CLI on Settings' defaults, or the dialog that chooses them. */
    pickNew(id) {
      if (id === 'terminal') {
        return this.newTerminal();
      }
      const row = this.newChoices.find((r) => r.id === id);

      // A CLI the check did not find is offered only to say so (N3), and is not started.
      if (!row || row.disabled) {
        return;
      }
      if (id === 'choose') {
        this.choosing = true;

        return;
      }

      return this.newChat(id);
    },

    /**
     * A chat on the machine, with one of + New's rows (`id`): made by dev-api with the workspace's name, so agents-api
     * starts it in the workspace's folder there, and shown. `launch` is the dialog's model, effort and mode.
     */
    async newChat(id, launch = {}) {
      const { cli, machineAgent } = this.newChoices.find((r) => r.id === id) || {};

      if (this.opening || !this.workspace || !cli) {
        return;
      }
      this.opening = true;
      this.held = '';
      try {
        // One that meets the hold on restarts waits for it, saying when beside + New (UP-4).
        const made = await whileHeld(() => createConversation({
          ...launch, machineWorkspace: this.workspace.name, machineAgent, cli, start: true,
        }), (held) => {
          this.held = held ? updateWords('start', held) : '';
        });

        this.held = '';
        this.choosing = false;
        this.unmarkMade(made.id);
        // A name held for its id is the ended chat's that had it before; this one is named from its first prompt.
        if (this.names?.has(made.id)) {
          this.names = new Map([...this.names].filter(([id]) => id !== made.id));
        }
        if (!this.moves.has(made.id)) {
          this.moves.set(made.id, '');
        }
        if (!this.chats.some((c) => c.id === made.id)) {
          // Nor is the ended chat's row its id may still have this one's (machineWorkspaceChats, `over`).
          const before = (this.heard?.conversations || []).find((row) => row?.id === made.id);

          this.made = [...this.made, {
            id: made.id, title: made.title || '', cli: made.cli || cli, ours: machineAgent === 'workbench', agent: '', alive: true, resting: false, born: Date.now(),
            over: before ? machineChatGeneration(before) : '',
          }];
        }
        this.open(made.id);
        focusConversation(made.id);
        this.nameChats(true);
      } catch (e) {
        this.held = '';
        this.error = e?.message || String(e);
      } finally {
        this.opening = false;
      }
    },

    /** + New: a terminal tab, opened whatever the machine's state, which its box then says (section 9). */
    async newTerminal() {
      if (this.opening || !this.workspace) {
        return;
      }
      this.opening = true;
      this.held = '';
      try {
        const terminal = await addMachineTerminal(this.workspace.name);

        if (terminal?.tab) {
          if (!this.terminals.some((t) => t.tab === terminal.tab)) {
            this.doc = { ...this.doc, terminals: [...this.terminals, terminal] };
          }
          if (this.narrow) {
            this.phoneTab = terminal.tab;
          } else {
            this.show(terminal.tab);
          }
        }
      } catch (e) {
        // At the cap, dev-api's own words: "40 terminals are open. Close one to open another."
        this.held = e?.message || String(e);
      } finally {
        this.opening = false;
      }
    },

    startRename(tab) {
      this.renaming = tab.key;
      this.draft = tab.title;
      this.$nextTick(() => {
        const input = this.$refs.renameInput;

        (Array.isArray(input) ? input[0] : input)?.focus?.();
      });
    },

    async saveRename(tab) {
      if (this.renaming !== tab.key) {
        return;
      }
      const title = this.draft.trim();

      this.renaming = '';
      if (!title || title === tab.title) {
        return;
      }
      if (tab.kind === 'chat') {
        return this.renameChat(tab.chat, title);
      }
      const terminal = tab.terminal;
      const was = terminal.title;

      this.retitle(terminal.tab, title);
      try {
        await renameMachineTerminal(this.workspace.name, terminal.tab, title);
      } catch (e) {
        this.retitle(terminal.tab, was);
        this.error = `${ was }: ${ e?.message || e }`;
      }
    },

    retitle(tab, title) {
      this.doc = { ...this.doc, terminals: this.terminals.map((t) => (t.tab === tab ? { ...t, title } : t)) };
    },

    /**
     * Close a tab: its tmux session ends. Asked first only when a program other than the shell runs in it (T5), which
     * the workspace is read again to know: what agents-api said at the last read may be from before it started.
     */
    async close(terminal) {
      if (this.closing) {
        return;
      }
      this.closing = terminal.tab;
      await this.read();
      const now = this.terminals.find((t) => t.tab === terminal.tab);

      this.closing = '';
      if (!now) {
        return;
      }
      const question = machineTerminalCloseQuestion(now);

      if (question && !(await this.askQuestion(question))) {
        return;
      }
      this.closing = terminal.tab;
      try {
        await removeMachineTerminal(this.workspace.name, terminal.tab);
        this.doc = { ...this.doc, terminals: this.terminals.filter((t) => t.tab !== terminal.tab) };
      } catch (e) {
        this.error = `${ terminal.title }: ${ e?.message || e }`;
      } finally {
        this.closing = '';
      }
    },

    /** A chat's new title, on show at once and put back if the rename is refused. */
    async renameChat(chat, title) {
      const was = this.retitled;

      this.retitled = { ...was, [chat.id]: title };
      try {
        await renameConversation('', chat.id, title);
        this.nameChats(true);
      } catch (e) {
        this.retitled = was;
        this.error = `${ chat.title || 'Conversation' }: ${ e?.message || e }`;
      }
    },

    /** Its CLI is running on the machine: listed alive, and not rested. */
    chatRunning(chat) {
      return Boolean(chat?.alive) && !chat?.resting;
    },

    /**
     * Close a chat from its tab: its CLI on the machine stops (rested, so everything said in it is kept, C10) and the tab
     * goes to the closed ones, asked first while it runs, as a pod workspace's does (conversation-close.mjs).
     */
    async closeChat(chat) {
      if (this.stopping) {
        return;
      }
      const running = this.chatRunning(chat);
      const question = closeQuestion(chat, { alive: running, agent: chat.agent });

      if (question && !(await this.askQuestion(question))) {
        return;
      }
      this.stopping = chat.id;
      const before = this.closedMarks;
      const at = new Date().toISOString();

      try {
        if (running) {
          await restConversation(chat.id);
        }
        this.closedMarks = { ...before, [chat.id]: at };
        await patchPrefs([{ op: 'set', path: `closedConversations.${ chat.id }`, value: at }]);
      } catch (e) {
        this.closedMarks = before;
        this.error = `${ chat.title || 'Conversation' }: ${ e?.message || e }`;
      } finally {
        this.stopping = '';
      }
    },

    /** "Stop the agent": its CLI on the machine stops and the tab stays; a message starts it again where it was. */
    async stopChat(chat) {
      if (this.stopping) {
        return;
      }
      const question = stopQuestion(chat, { agent: chat.agent });

      if (question && !(await this.askQuestion(question))) {
        return;
      }
      this.stopping = chat.id;
      try {
        await restConversation(chat.id);
      } catch (e) {
        this.error = `${ chat.title || 'Conversation' }: ${ e?.message || e }`;
      } finally {
        this.stopping = '';
      }
    },

    /**
     * A conversation just made under an id the person once closed (an ended one's, handed out again): its mark goes, here
     * and in their other tabs. A write that fails costs nothing: closedOf reads a mark from before it started as stale.
     */
    unmarkMade(id) {
      const unmarked = unmarkMade(this.closedMarks, id);

      if (unmarked) {
        this.closedMarks = unmarked.marks;
        patchPrefs(unmarked.ops).catch(() => undefined);
      }
    },

    /** A closed chat opened again: its tab back, and its history read from the machine when it shows (C10). */
    async reopenChat(id) {
      const before = this.closedMarks;
      const rest = { ...before };

      delete rest[id];
      this.closedMarks = rest;
      this.open(id);
      try {
        await patchPrefs([{ op: 'delete', path: `closedConversations.${ id }` }]);
      } catch (e) {
        this.closedMarks = before;
        this.error = e?.message || String(e);
      }
    },

    tabOf(key) {
      return this.tabs.find((t) => t.key === key) || null;
    },

    termOf(key) {
      return this.tabOf(key)?.terminal || null;
    },

    chatOf(key) {
      return this.tabOf(key)?.chat || null;
    },

    /** What the strip's "{n} more" menu says of a tab out of view (tab-scroll.mjs, moreTabs). */
    tabFacts(key) {
      const { kind, title, chat } = this.tabOf(key) || {};

      return kind === 'chat' ? { title, mark: cliMark(chat.cli || ''), asking: chat.agent === 'input' } : { title };
    },

    /** A phone's row for a tab: Open on its face, then the tab's own caret, with Stop while a chat's CLI runs. */
    phoneRows(tab) {
      const stop = tab.kind === 'chat' && this.chatRunning(tab.chat) ? [{ id: 'stop', label: 'Stop the agent' }] : [];

      return [{ id: 'open', label: tab.title }, ...stop, ...this.TAB_MENU];
    },

    onTabAction(tab, id) {
      if (id === 'rename') {
        this.startRename(tab);
      } else if (id === 'close') {
        if (tab.kind === 'chat') {
          this.closeChat(tab.chat);
        } else {
          this.close(tab.terminal);
        }
      } else if (id === 'stop') {
        this.stopChat(tab.chat);
      } else if (id === 'open') {
        this.phoneTab = tab.key;
      }
    },

    /** The phone's bar: one of + New's rows, or what the desktop's split button does. */
    pickPhone(id) {
      return this.newChoices.some((row) => row.id === id) ? this.pickNew(id) : this.act(id);
    },

    /** The page's split button, its caret, and a terminal box's button: machinePageActions' ids; a chat's `terminal` (C3). */
    async act(id) {
      if (id === 'terminal') {
        return this.newTerminal();
      }
      if (id === 'check') {
        return this.check();
      }
      if (id === 'remove') {
        return this.removeWorkspace();
      }
      if (['open', 'key', 'password', 'compare'].includes(id)) {
        if (this.machine?.state === 'new') {
          this.adding = true;
        } else {
          this.sheet = true;
        }
      }
    },

    async check() {
      if (this.checking || !this.machine) {
        return;
      }
      this.checking = true;
      try {
        await checkMachine(this.machine.id);
      } catch (e) {
        this.error = `${ this.machine.name }: ${ e?.message || e }`;
      } finally {
        this.checking = false;
        this.read();
      }
    },

    /** This page's workspace, or another of its machine's from the sheet: only this one's removal leaves the page. */
    async removeWorkspace(workspace = this.workspace) {
      try {
        if (await this.$refs.machineAsk?.removeWorkspace(workspace, this.machine) && workspace.name === this.workspace.name) {
          this.goToWorkspaces();
        }
      } catch (e) {
        this.error = `${ workspace.name }: ${ e?.message || e }`;
      }
    },

    /** The sheet's fixes that ask first (MachineCard, `act`), as the footer answers them (DevSidebar, machineAct). */
    async sheetAct(id, workspace = null) {
      const machine = this.machine;
      const asker = this.$refs.machineAsk;

      try {
        if (id === 'finish') {
          this.sheet = false;
          this.adding = true;
        } else if (id === 'open-folder') {
          this.sheet = false;
          this.creating = true;
        } else if (id === 'remove') {
          this.sheet = false;
          if (await asker?.removeMachine(machine)) {
            this.goToWorkspaces();
          }
        } else if (id === 'remove-workspace') {
          this.sheet = false;
          await this.removeWorkspace(workspace);
        } else if (id === 'trust') {
          await asker?.trust(machine);
        } else if (id === 'use-key') {
          this.working = 'use-key';
          const said = await asker?.useKey(machine);

          if (said) {
            this.said = said;
          }
        }
      } catch (e) {
        // A Trust refused while the new key is unread is the sheet's to say, as the footer's sheet says it.
        if (id === 'trust' && machineNewKeyUnread(machine)) {
          this.said = { tone: 'error', text: String(e?.message || e) };
        } else {
          this.error = `${ machine.name }: ${ e?.message || e }`;
        }
      } finally {
        this.working = '';
        this.read();
      }
    },
  },
};
</script>

<template>
  <UiLoading v-if="!loaded" />
  <!-- The page a pod workspace shows for one that isn't here or isn't yours: the same words for both, and here for a
       machine that has gone with its workspaces too. -->
  <Box
    v-else-if="missing || !workspace"
    pad="5"
    fill
  >
    <UiEmptyState
      icon="icon-folder"
      title="You can't open this workspace"
      description="It isn't here, or it isn't yours."
      fill
      data-testid="workspace-cant-open"
    >
      <template #actions>
        <UiSplitButton
          variant="primary"
          :options="[{ id: 'workspaces', label: 'Go to your workspaces', icon: 'icon-folder' }]"
          label="Go to your workspaces"
          testid="workspace-cant-open-go"
          @pick="goToWorkspaces"
        >
          Go to your workspaces
        </UiSplitButton>
      </template>
    </UiEmptyState>
  </Box>
  <!-- A pod workspace's frame (designs/machines/screens-s1.md, section 8): the page's inset at both sizes, the machine's
       line under the title, and what acts on it beside them on a desktop. -->
  <Page
    v-else
    :title="workspace.name"
    fill
    data-testid="machine-workspace"
  >
    <template #lede>
      <Row
        gap="2"
        align="center"
        wrap
        data-testid="machine-workspace-line"
      >
        <UiSpinner
          v-if="checking || status.glyph === 'spinner'"
          size="sm"
          :tone="checking ? 'waiting' : status.tone"
        />
        <UiDot
          v-else
          :tone="status.tone"
        />
        <UiText>{{ machine.name }}</UiText>
        <UiText
          v-if="checking"
          tone="waiting"
        >
          {{ signingIn }}
        </UiText>
        <UiText
          v-else-if="status.word"
          :tone="status.tone"
        >
          {{ stateWords }}
        </UiText>
        <UiText tone="muted">
          {{ folder }}
        </UiText>
      </Row>
    </template>
    <template
      v-if="!narrow"
      #actions
    >
      <UiSplitButton
        :variant="actions.fix ? 'primary' : 'secondary'"
        :options="[actions.face]"
        :menu="actions.caret"
        :label="actions.face.label"
        :busy="checking && actions.face.id === 'check'"
        testid="machine-workspace-action"
        :more-label="`More for ${ workspace.name }`"
        :menu-title="workspace.name"
        @pick="act"
      >
        {{ actions.face.label }}
      </UiSplitButton>
    </template>
    <Stack
      gap="3"
      fill
    >
      <UiBanner
        v-if="readError"
        color="error"
        :label="readError"
      />
      <UiBanner
        v-if="error"
        color="error"
        :label="error"
        closable
        @close="error = ''"
      />

      <!--
        A phone with nothing open: the same words as 1440, with the bar at the foot to act on them; closed chats keep
        their own row (designs/machines/screens-s1.md, section 8, W3).
      -->
      <UiEmptyState
        v-if="narrow && !tabs.length"
        icon="icon-terminal"
        :title="empty.title"
        :description="emptyText"
        data-testid="machine-workspace-empty-phone"
      />
      <!-- A phone: the tabs are rows, each opening its terminal or chat in a sheet, as a pod workspace's conversations are. -->
      <Stack
        v-if="narrow"
        gap="3"
        role="list"
        aria-label="Terminals and chats"
      >
        <Row
          v-for="tab in tabs"
          :key="tab.key"
          gap="2"
          align="center"
          role="listitem"
        >
          <template v-if="renaming === tab.key">
            <UiInput
              ref="renameInput"
              v-model="draft"
              type="text"
              :aria-label="`Rename ${ tab.title }`"
              @keyup.enter="saveRename(tab)"
              @keyup.esc="renaming = ''"
            />
            <UiButton
              variant="secondary"
              @click="saveRename(tab)"
            >
              Save
            </UiButton>
          </template>
          <UiSplitButton
            v-else
            variant="secondary"
            block
            :label="tab.title"
            testid="machine-terminal-row-phone"
            :options="phoneRows(tab)"
            :disabled="closing === tab.key || stopping === tab.key"
            value="open"
            @pick="(id) => onTabAction(tab, id)"
          >
            <Row
              gap="2"
              align="center"
              fill
            >
              <UiIcon
                :name="tab.kind === 'chat' ? 'icon-ai' : 'icon-terminal'"
                size="sm"
              />
              <UiText truncate>
                {{ tab.title }}
              </UiText>
              <Spacer />
              <UiIcon
                :name="closing === tab.key || stopping === tab.key ? 'icon-spinner' : 'icon-chevron-right'"
                :spin="closing === tab.key || stopping === tab.key"
                size="sm"
                tone="muted"
              />
            </Row>
          </UiSplitButton>
        </Row>
        <UiSplitButton
          v-if="closedChats.length"
          variant="secondary"
          block
          :label="`${ closedWords }: open the newest`"
          testid="machine-chat-closed-phone"
          :options="closedChoices"
          :value="closedChoices[0].id"
          @pick="reopenChat"
        >
          {{ closedWords }} · Open
        </UiSplitButton>
        <UiText
          v-if="held"
          size="sm"
          tone="muted"
          data-testid="rail-start-held-phone"
        >
          {{ held }}
        </UiText>
      </Stack>

      <Box
        v-else
        as="section"
        fill
        bordered
        radius="ctl"
        tone="raised"
        clip
        min-height="320px"
        :aria-label="`Terminals and chats on ${ machine.name }`"
      >
        <ConversationTabbed
          ref="tabs"
          flat
          :default-tab="shown"
          :tab-facts="tabFacts"
          @changed="onTab"
        >
          <template #tab-header="{ tab }">
            <!-- A chat's tab is a pod workspace's: its CLI's mark, its dot, its title renamed in place, and its menu. -->
            <ConversationTab
              v-if="chatOf(tab.name)"
              :conversation="chatOf(tab.name)"
              :agent="chatOf(tab.name).agent"
              :cli="chatOf(tab.name).cli"
              :cli-on="chatOf(tab.name).ours ? '' : machine.name"
              :active="tab.active"
              :busy="stopping === tab.name"
              :actions="chatRunning(chatOf(tab.name)) ? ['stop'] : []"
              keeps-on-close
              data-testid="machine-chat-tab"
              :data-tab="tab.name"
              @rename="renameChat(chatOf(tab.name), $event)"
              @stop="stopChat(chatOf(tab.name))"
              @close="closeChat(chatOf(tab.name))"
            />
            <Row
              v-else-if="termOf(tab.name)"
              gap="2"
              align="center"
              data-testid="machine-terminal-tab"
              :data-tab="tab.name"
            >
              <UiInput
                v-if="renaming === tab.name"
                ref="renameInput"
                v-model="draft"
                type="text"
                :aria-label="`Rename ${ termOf(tab.name).title }`"
                @click.stop
                @mousedown.stop
                @keydown.enter.stop.prevent="saveRename(tabOf(tab.name))"
                @keydown.esc.stop.prevent="renaming = ''"
                @keydown.stop
                @focusout="saveRename(tabOf(tab.name))"
              />
              <template v-else>
                <UiIcon
                  name="icon-terminal"
                  size="sm"
                />
                <UiText
                  size="md"
                  truncate
                  :title="termOf(tab.name).title"
                >
                  {{ termOf(tab.name).title }}
                </UiText>
                <SMenu
                  :items="TAB_MENU"
                  @select="(id) => onTabAction(tabOf(tab.name), id)"
                >
                  <template #toggle="{ open, toggle }">
                    <UiIconButton
                      :icon="closing === tab.name ? 'icon-spinner icon-spin' : 'icon-chevron-down'"
                      :aria-label="`Actions for ${ termOf(tab.name).title }`"
                      size="sm"
                      :disabled="closing === tab.name"
                      data-testid="machine-terminal-tab-menu"
                      :aria-expanded="open ? 'true' : 'false'"
                      aria-haspopup="menu"
                      @click.stop.prevent="toggle"
                      @mousedown.stop
                    />
                  </template>
                </SMenu>
              </template>
            </Row>
          </template>
          <template #tab-row-extras>
            <Box>
              <UiSplitButton
                label="New"
                testid="machine-terminal-new"
                :options="newChoices"
                :value="newFace"
                :disabled="opening"
                @pick="pickNew"
              >
                <UiSpinner
                  v-if="opening"
                  size="sm"
                />
                <UiIcon
                  v-else
                  name="icon-plus"
                  size="sm"
                />
                <UiText size="md">
                  New
                </UiText>
              </UiSplitButton>
            </Box>
            <UiText
              v-if="held"
              size="sm"
              tone="muted"
              truncate
              data-testid="rail-start-held"
            >
              {{ held }}
            </UiText>
            <!-- The chats closed from their tab: kept, and opened again from here, the newest first (C10). -->
            <Box v-if="closedChats.length && tabs.length">
              <UiSplitButton
                :label="`${ closedWords }: open the newest`"
                testid="machine-chat-closed"
                :value="closedChoices[0].id"
                :options="closedChoices"
                @pick="reopenChat"
              >
                <UiText
                  size="md"
                  tone="secondary"
                >
                  {{ closedWords }} · Open
                </UiText>
              </UiSplitButton>
            </Box>
          </template>
          <Tab
            v-for="(tab, i) in tabs"
            :key="tab.key"
            :name="tab.key"
            :label="tab.title"
            :weight="tabs.length - i"
          >
            <!-- Every tab's terminal stays attached while another is on show, as a browser's tabs do; a chat from the
                 first time it is shown. -->
            <MachineTerminal
              v-if="tab.kind === 'terminal'"
              :workspace="workspace.name"
              :tab="tab.key"
              :machine="machine"
              @fix="act"
              @refused="reread"
            />
            <MachineChat
              v-else-if="seen.includes(tab.key)"
              :chat="tab.chat"
              :machine="machine"
              @fix="act"
            />
          </Tab>
        </ConversationTabbed>
        <UiEmptyState
          v-if="!tabs.length"
          icon="icon-terminal"
          :title="empty.title"
          :description="emptyText"
          fill
          data-testid="machine-workspace-empty"
        >
          <template
            v-if="closedChats.length"
            #actions
          >
            <UiSplitButton
              variant="primary"
              label="Open"
              testid="machine-chat-reopen"
              :value="closedChoices[0].id"
              :options="closedChoices"
              @pick="reopenChat"
            >
              Open
            </UiSplitButton>
          </template>
        </UiEmptyState>
      </Box>

      <!-- Takes the room the rows leave, so the bar is at the foot of the screen, as a phone's actions are. -->
      <Spacer v-if="narrow" />
      <StickyBar
        v-if="narrow"
        edge="bottom"
        role="group"
        :aria-label="`Actions for ${ workspace.name }`"
      >
        <UiSplitButton
          variant="primary"
          block
          :options="[phoneBar.face]"
          :menu="phoneBar.menu"
          :label="phoneBar.face.label"
          :busy="opening || (checking && phoneBar.face.id === 'check')"
          :more-label="`More for ${ workspace.name }`"
          :menu-title="workspace.name"
          testid="machine-workspace-action-phone"
          @pick="pickPhone"
        >
          {{ phoneBar.face.label }}
        </UiSplitButton>
      </StickyBar>

      <UiModal
        v-if="narrow && phoneOpen"
        :title="phoneOpen.title"
        size="large"
        fill
        @close="phoneTab = ''"
      >
        <MachineTerminal
          v-if="phoneOpen.kind === 'terminal'"
          :workspace="workspace.name"
          :tab="phoneOpen.key"
          :machine="machine"
          @fix="act"
          @refused="reread"
        />
        <MachineChat
          v-else
          :chat="phoneOpen.chat"
          :machine="machine"
          @fix="act"
        />
      </UiModal>
      <NewConversationModal
        v-if="choosing"
        :initial-cli="newFace"
        :clis="newClis"
        :busy="opening"
        :held="held"
        @start="(asked) => newChat(asked.cli, asked)"
        @close="choosing = false"
      />

      <RemoveMachine
        ref="machineAsk"
        @changed="read"
      />
      <UiDialog
        v-if="asking"
        v-bind="asking.question"
        data-testid="machine-workspace-dialog"
        @confirm="asking.answer(true)"
        @cancel="asking.answer(false)"
      />
      <MachineCard
        v-if="sheet && machine && machine.user"
        mode="sheet"
        :machine="machine"
        :working="working"
        :said="said"
        @act="sheetAct"
        @changed="read"
        @close="sheet = false"
      />
      <AddMachineSheet
        v-if="adding && machine"
        :machine="machine"
        :machines="machines"
        @changed="read"
        @connected="adding = false"
        @close="adding = false"
      />
      <OpenFolderSheet
        v-if="creating && machine"
        :machine="machine"
        :machines="machines"
        @changed="read"
        @close="creating = false"
      />
    </Stack>
  </Page>
</template>
