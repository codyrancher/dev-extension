<script>
// The panel the global chord opens: several conversations with the agent pod, as tabs.
//
// Inside a tab is PodTerminal, pointed at one conversation in the agent pod.
//
// Two things about the conversations, and they pull in opposite directions on purpose:
//
//   - Which conversations exist, and what they are called, come from the pod. tmux and a
//     directory under /workspace/sessions are where a conversation actually is, so that is what
//     is asked (see agent.ts), which is what makes a second browser tab, a reload and a
//     colleague's session all show the same list with the same names.
//   - Whether this panel is open, where it sits and how big it is come from localStorage. That
//     is one person in front of one browser, and putting it in the pod would mean docking the
//     panel left here docked it left on somebody else's screen. See agent-drawer.ts.
//
// ---------------------------------------------------------------------------
// The conversations are a tab row, not a dropdown.
//
// One tab per conversation, click to switch, drag to rearrange - the whole set visible at a
// glance and in whatever order suits, which is what a person wants when they are moving between
// two or three of them. Each tab carries its own controls rather than one shared set acting on
// "the active one": a rename pencil and a close, both appearing on hover (and on keyboard focus,
// so they are reachable without a mouse) in reserved trailing space so a tab does not change
// width as the pointer crosses it. So closing the third conversation does not mean selecting it
// first.
//
// Written out here rather than imported from Rancher's `@shell/components/Tabbed`: that component
// renders a label as escaped text with no slot, so per-tab controls cannot be added to it, and
// it has no notion of a rename box in place of a label. It is a plain flex row instead - no
// `useHash` (a conversation id in the URL would land in Rancher's history), no side-tab mode,
// no extension tabs. The active tab is marked with a background and an underline; the row scrolls
// sideways when there are more tabs than fit, and the new-conversation button rides at its end.
// Dragging one along the row reorders it, and that order is this browser's - see drawer.ts.
// ---------------------------------------------------------------------------
// Whose the agent is (multi-user P2.7, design B3, design review R2-B2): the panel is today's only for the person whose
// record names the agent pod (GET /me's `agentPod`). Anyone else gets the Assistant tab with one line, the options
// menu and ×, and mints nothing; with no record naming the agent, a waiting line with Finish the update.
// `?drawer-preview=waiting` draws the waiting line and reads nothing.
// ---------------------------------------------------------------------------
import PodTerminal from './PodTerminal';
import ConversationModal from './ConversationModal.vue';
import ConversationViewSwitch from './ConversationViewSwitch.vue';
import { CONVERSATION_HEAD, createConversationHead } from '../conversation-head';
import { CLI_CHOICES, NEW_CONVERSATION_CHOICES, cliMark } from '../agent-clis.mjs';
import NewConversationModal from './NewConversationModal.vue';
import ConnectSheet from './connect/ConnectSheet.vue';
import { askState, askHosted } from '../connect';
import { focusConversation } from '../chat-focus';
import { readTabOrder, writeTabOrder, orderedBy } from '../tab-order.mjs';
import Tab from '@shell/components/Tabbed/Tab';
import ConversationTabbed from './tabbed/ConversationTabbed.vue';
import ConversationTab from './tabbed/ConversationTab.vue';
import { readPrefs, onPrefs } from '../prefs';
import {
  Box, DockPanel, Row, Spacer, Stack, UiBadge, UiBanner, UiHeading, UiIcon, UiIconButton, UiLinkAction, UiNoticeRow, UiSplitButton as SplitButton, UiStatusLine, UiText,
} from '../ui';
import SetupAction from './setup/SetupAction.vue';
import { meNow, readMe } from '../api';
import { installState } from '../install-state';
import { meRecordPanel, meRecordPanelCopy, ME_RECORD_PANEL_PREVIEWS } from '../me-record.mjs';
import { writeDraft } from '../page-memory.mjs';
import AssistantComposer from './assistant/AssistantComposer.vue';
import AssistantFeed from './assistant/AssistantFeed.vue';
import WorkbenchCards from './assistant/WorkbenchCards.vue';
import AssistantFeedSources from './assistant/AssistantFeedSources.vue';
import {
  assistantFeed, assistantView, followAssistant, markAssistantSeen, dismissAssistant, assistantSources, setFeedMode,
} from '../assistant';
import { workspaceRoute } from '../home/run-action';
import { machineConversationRoute } from '../machines-api';
import {
  createConversation, onConversations, heardConversations, conversationsHeard, conversationClisIn, sendToPane, whileHeld,
} from '../conversations';
import { updateWords } from '../chat-state.mjs';
import { assistantLive, workbenchSnapshot, rememberAsk } from '../assistant';
import { askContext, askTitle, depthLaunch } from '../assistant-prompts.mjs';
import { NarrowMixin } from '../design/narrow';
import { panelPrompts } from '../drawer-prompts';
import { agentCredentialGone } from '../credential';
import {
  agentSessions, panelSessions, startAgentSession, renameAgentSession, endAgentSession, forkAgentSession,
} from '../agent';
// The label an unnamed tab gets. An id may now carry where it came from, so "everything after
// `agent-`" is no longer the ordinal and would have put the whole id on the tab.
import { conversationLabel } from '../conversation-id.mjs';
import { endedConversations } from '../conversation-ended.mjs';
import { ensureAgentCredential } from '../credential';
import { requireSetup, watchSetupStatus, setupHealth } from '../setup-status';
import { askAgentSignin, agentSignedInAt } from '../agent-signin';
import { signinNeeded, signinDrawer } from '../agent-signin.mjs';
import {
  agentNow, readAgent, agentPress, agentWake, whenAgentUp,
} from '../agent-now';
import { agentStartView, agentStartBody, AGENT_START_COMPOSER, AGENT_LIST_UNREAD } from '../agent-start.mjs';
import { note as devNote } from '../dev-log.mjs';
import AgentStateBody from './agent/AgentStateBody.vue';
import EndedConversations from './agent/EndedConversations.vue';
import { dashboardApp } from '../dashboard-app';
import {
  DEV_PRODUCT, BLANK_CLUSTER, SETTINGS_ROUTE, AGENTS_ROUTE,
} from '../config/constants';
import {
  readDrawerState, writeDrawerState, arrange, PLACEMENTS, DEFAULT_PLACEMENT, MIN_SIZE, VIEWPORT_MARGIN, drawerLive,
} from '../drawer';

/**
 * The Assistant's tab (spec step 1, 2026-12-02): pinned first, never a conversation - where the person asks what to
 * work on. Its name is no conversation id (those are agent-<n> or agent_<where>-<n>), so it cannot meet one.
 */
const ASSISTANT_TAB = 'assistant';

/** The id of the one stylesheet this panel reserves the dashboard's room with. */
const RESERVATION_ID = 'mc-agent-reservation';

/**
 * `?drawer-preview=empty` draws the panel, when it comes back open, as a new Rancher has it: no conversations, and Claude
 * Code the CLI they start with (with `cli-preview=signed-out`, as a signed-out Rancher draws it). It reads no
 * conversations and mints nothing.
 */
const DRAWER_PREVIEW = typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('drawer-preview') || '');

/**
 * How often the tabs re-read what their conversations are doing, for the status dots.
 *
 * The state lives in the pod - a tmux session and a transcript's mtime, neither reachable from
 * the browser - so it is re-asked rather than pushed. Slow enough not to hammer the exec
 * subresource with a panel sitting open, quick enough that a dot flipping to "working" or
 * "waiting" is seen while it still matters. In step with the Dev extension's sidebar tick.
 */
const STATES_POLL_MS = 12_000;

/**
 * The stylesheet holding the reservation, made on first use.
 *
 * One element for the life of the page rather than a rule rewritten into an existing sheet:
 * setting `textContent` on it is a single assignment the browser reparses, so there is no rule
 * index to keep and nothing to clean up but the element itself.
 */
function reservationSheet() {
  const existing = document.getElementById(RESERVATION_ID);

  if (existing) {
    return existing;
  }

  const sheet = document.createElement('style');

  sheet.id = RESERVATION_ID;
  document.head.appendChild(sheet);

  return sheet;
}

/** What a press says when Workbench's API did not answer who the person is, rather than doing nothing. */
const NO_ANSWER = { tone: 'warn', line: 'Workbench\'s API is not answering, so the Assistant can\'t open yet.', fix: 'It may still be starting. Try again in a moment.' };

export default {
  name: 'AgentPanel',

  mixins: [NarrowMixin],

  components: {
    Box, DockPanel, Row, Spacer, Stack, UiBadge, UiBanner, UiHeading, UiIcon, UiIconButton, UiLinkAction, UiNoticeRow, UiStatusLine, UiText, SetupAction, AgentStateBody, EndedConversations, PodTerminal, SplitButton, Tab, ConversationTabbed, ConversationTab, NewConversationModal, ConnectSheet, AssistantComposer, AssistantFeed, AssistantFeedSources, WorkbenchCards, ConversationModal, ConversationViewSwitch,
  },

  /** The tab strip is the header its conversation's Terminal/Chat switch goes in (conversation-head.ts). */
  provide() {
    return { [CONVERSATION_HEAD]: this.tabHead };
  },

  data() {
    const stored = readDrawerState();

    return {
      connectAsk: askState,
      /** The person's own agent (multi-user phase 3): starting, restarting, waiting for room or failed. */
      agentNow,
      AGENT_START_COMPOSER,
      /** Which CLI the plain press makes, from the preference; '' reads as claude. */
      defaultCli: '',
      /** Whether readPrefs() has settled, so signedOut() does not default to claude before prefs load. */
      prefsLoaded: false,
      /** Quietly retrying the agent credential after a transient failure once session reads succeed. */
      retryingIdentity: false,
      /** The drawer's Rancher token ran out while it was open (sign-off F): said here once, never in the inbox. */
      tokenEnded: false,
      /** The new-conversation dialog, open (NewConversationModal). */
      choosing:   false,
      /** A start held for running replies: when it goes, beside the dialog's Start (UP-4). */
      startHeld:  '',
      /** CLI lookup from /conversations so structured chats show their logo even when /sessions omits it. */
      convClis:   {},
      /** The Feed list, open from the button on the Assistant's tab (AssistantFeedSources). */
      feedSourcesOpen: false,
      /** The tabs in the order they were dragged into, in this browser (tab-order.mjs). */
      tabOrder:   readTabOrder('agent-panel'),
      open:     false,
      /** [{ id, title, state }], as the pod reports them. `state` drives the tab's status dot. */
      sessions: [],
      /** What the empty panel offers (drawer-prompts.ts), built when it opens. */
      prompts:  [],
      /** dev-api's health as setup-status last heard it, for whether Claude Code is signed in (2026-12-01b, N5). */
      cliHealth:  null,
      /** GET /me, as every page reads it (api.ts), and whether this panel's ask of it has settled (meRecordPanel). */
      meNow,
      meTried:    false,
      /** A press met no answer from GET /me: the panel says so, until it answers or the person closes it. */
      unanswered: false,
      /** Whether this person may open Workbench at all (install-state.ts `noAccess`, design review R4-M1). */
      install:    installState,
      /** The conversations are being read and polled: only once the panel is the person's own (`whose.state`). */
      agentStarted: false,
      /** Whether the next start mints again: the panel opened by hand rather than coming back with the page. */
      remintOnStart: false,
      active:   '',
      /** The header the tab strip's conversation claims for its Terminal/Chat switch (conversation-head.ts). */
      tabHead:  createConversationHead(),
      /**
       * On a phone, the conversation open in the conversation dialog (ConversationModal), which every conversation opens
       * in there: a tab of this drawer, a new one, one a page asked for. The drawer under it stays on the Assistant.
       */
      phoneChat:      '',
      /** Those that ended with their share of a workspace (conversation-ended.mjs), and the one being read, by id. */
      ended:          [],
      reading:        '',
      /** The drawer was opened for that conversation alone (overlay.ts openAgentPanel): it goes again with the dialog. */
      phoneChatAlone: false,
      /** The interval re-reading the conversations' states while the panel is open, or null. */
      statesTimer: null,
      // Whether the tab remembered from the last visit has been restored yet. Until it has, it
      // outranks whatever this page load happened to select.
      restoredTab: false,
      // Which of them have ever been on top. A terminal is mounted on first visit and then kept
      // (an inactive panel is hidden with v-show), so coming back to a conversation is instant
      // and its scrollback is intact, while one nobody has opened here holds no socket at all.
      seen:          [],
      /**
       * The Assistant's messages that were unseen when it came in front (`<key>|<fp>`): marked New for as long as it
       * stays there, though their marks are kept as seen after 800ms (design round 1, 2026-12-02: a New gone before
       * anyone could read it said nothing).
       */
      freshKeys:     {},
      /** Conversations just started here that agents-api's cached listing may not have caught up with yet. */
      optimisticIds: [],
      loading:       false,
      /** The list was not answered: read again on the states' beat, until it is. */
      unread:        false,
      error:    '',
      /** The conversation being forked, by id, while its copy is being made. */
      forking:  '',
      /** The Rancher user the pod is currently acting as, or '' when it has no identity. */
      identity: '',
      /** The Assistant's ask on its way, and why the last could not be made. */
      assistantBusy:  false,
      assistantError: '',
      /** An ask made and not yet working (`{ id, text, cards, view, depth }`): said on the Assistant until it is. */
      pendingAsk:     null,
      assistantLive,
      assistantFeed,
      ASSISTANT_TAB,

      placement: stored.placement,
      geometry:  { ...stored.geometry },
      /** The conversation order this browser last had, by id. See drawer.ts `arrange`. */
      order:     stored.order,
      /** The drag in progress, or null. See onGrab. */
      drag:      null,
    };
  },

  computed: {
    /** What the panel says quietly, over whatever tab is open; the agent's own start line comes before the list it holds up. */
    quietLine() {
      if (this.tokenEnded) {
        return 'Reopen this panel to continue.';
      }

      return this.unread && !this.agentLine ? AGENT_LIST_UNREAD : '';
    },

    /** The CLIs to offer; a module constant is not visible to a template. */
    CLI_CHOICES:              () => CLI_CHOICES,

    /** The conversations in the strip's order: as dragged, then any it has not met, newest last. */
    orderedSessions() {
      return orderedBy(this.sessions, this.tabOrder);
    },
    NEW_CONVERSATION_CHOICES: () => NEW_CONVERSATION_CHOICES,

    /**
     * Whether to show any of this at all: GET /me answered a record, as overlay.ts asks before it builds the panel
     * (multi-user phase 3, design review 5.1). Everyone with a record has an agent of their own, in their own pod and
     * acting as their own account, Workbench's user role included; until phase 3 this was administrators only, which
     * left that person's drawer empty and their agent never started (D's N=43). Here as well as on the chord, because
     * Ask, the bell and the pages open the panel without asking.
     */
    mayOpen() {
      return !!this.meNow.record?.owner;
    },

    /**
     * A Rancher administrator, as the shell answered (installState, from install-gate.ts's whenAdminKnown): only for the
     * start line's quote of the pod's own words. Not isAdminUser here: the drawer comes back open before the shell's
     * schemas load, and asked then it throws, which left a restored panel's render blank (N=45's page rig).
     */
    admin() {
      return this.install.admin === true;
    },

    /**
     * Where the panel is, as inline style.
     *
     * Only the dimension that placement makes resizable is set here; the rest is CSS, so a
     * panel docked at the bottom cannot end up carrying a width from a session where it was
     * docked to a side.
     */
    frameStyle() {
      const { height, width } = this.geometry;

      return this.placement === 'bottom' ? { height: `${ height }px` } : { width: `${ width }px` };
    },

    /**
     * The room the dashboard gives up to this panel, as one CSS rule.
     *
     * `.dashboard-root` is the element Rancher sizes to the viewport, on every layout it has,
     * and everything else - the header, the nav, the scrolling main area - divides up what is
     * inside it. Padding it is therefore the whole reservation: the dashboard lays itself out
     * in what is left, keeps its own single scrollbar, and needs to know nothing about this.
     *
     * The obvious alternative was Rancher's own `--wm-height` / `--wm-vl-width` /
     * `--wm-vr-width`, which is how its window manager reserves space for a docked shell. Two
     * things rule it out. Only the default layout has a row for `--wm-height` at all -
     * `home.vue` and `plain.vue` size columns and stop - so a bottom panel would go on
     * overlaying the Home page, which is one of the pages the chord is offered on. And the
     * variables belong to the window manager: writing them would fight whatever it had docked
     * rather than sit beside it.
     */
    reservation() {
      if (!this.open) {
        return '';
      }

      const { height, width } = this.geometry;

      const side = {
        bottom: `padding-bottom: ${ height }px`,
        left:   `padding-left: ${ width }px`,
        right:  `padding-right: ${ width }px`,
      }[this.placement];

      // A phone draws any placement as a sheet across the bottom, 85dvh tall (DockPanel's own 760px query): the room
      // goes there too. 2026-12-02: docked right on a phone, the page was squeezed into what the panel's width left of
      // 400px (about 160px, a word a line) while the sheet covered the rest.
      return side ? `.dashboard-root { ${ side }; } @media (max-width: 760px) { .dashboard-root { padding-left: 0; padding-right: 0; padding-bottom: 85dvh; } }` : '';
    },

    /** Whether DevShell is not mounted on the current page, so this overlay hosts ConnectSheet itself. */
    ownConnectSheet() {
      return !askHosted();
    },

    /** Whose the agent is, for what this panel draws (me-record.mjs meRecordPanel): `own`, `other`, `waiting` or `unknown`. */
    whose() {
      return meRecordPanel({
        me: this.meNow.record, known: this.meNow.known, tried: this.meTried, finish: String(this.cliHealth?.update?.finish || this.meNow.finish || ''), preview: DRAWER_PREVIEW,
        noAccess: this.install.noAccess,
      });
    },

    /** Today's panel: the person's own agent. Until GET /me has settled nothing agent-only is drawn (design review R2-S1). */
    agentOwn() {
      return this.whose.state === 'own';
    },

    /**
     * The agent's start state at the top of the Assistant (design review of phase 3, 4.1 and 4.2), or null while it runs
     * or is unread: the pod's own words are an administrator's quote. Not for anyone else's panel.
     */
    agentLine() {
      return this.agentOwn ? agentStartView(this.agentNow.agent, { now: this.agentNow.now, admin: this.admin, pressed: this.agentNow.pressed }) : null;
    },

    /** Their agent is not theirs to open anymore: nothing here that starts something (Q24), and no sign-in to it. */
    refused() {
      return this.agentLine?.state === 'refused';
    },

    /** A conversation tab's body while the agent is not up (4.2, 3.4): drawer conversations are in no workspace. */
    agentBody() {
      return this.agentOwn ? agentStartBody(this.agentNow.agent, { now: this.agentNow.now, pressed: this.agentNow.pressed }) : null;
    },

    /** Design B3's line or R2-B2's waiting line, or null for today's panel. GET /me's 409 before Finish is an answer. */
    whoseCopy() {
      return this.unanswered && !this.meNow.finish ? NO_ANSWER : meRecordPanelCopy(this.whose);
    },

    /**
     * Someone with no road to Workbench (design review R4-M1, the panel's tab): the tab is "Workbench", with no count and
     * no options menu, and holds the gate's two lines. Only × is offered, since they are already on Rancher.
     */
    noAccess() {
      return this.whose.state === 'no-access';
    },

    /** The first tab's label: the Assistant's, or "Workbench" for someone with no access. */
    firstTabLabel() {
      return this.noAccess ? 'Workbench' : 'Assistant';
    },

    /** The words for it, in the name of the CLI this person's conversations run. */
    signinCopy() {
      return signinDrawer(this.defaultCli);
    },

    /** The CLI this person's conversations run is read signed out: the empty panel asks for the sign-in first. */
    signedOut() {
      if (!this.prefsLoaded && DRAWER_PREVIEW !== 'empty') {
        return false;
      }

      return signinNeeded(this.cliHealth, { cli: this.defaultCli || 'claude', signedInAt: agentSignedInAt(this.defaultCli) });
    },

    /** The Assistant's feed as drawn (assistant.ts, assistant-feed.mjs): its sections and the messages shown. */
    feedView() {
      return assistantView();
    },

    /** The conversation in the phone's dialog, as its tab has it. */
    /** The ended one being read, gone with its row: given the workspaces again, it is theirs to go on with. */
    readingSession() {
      return this.ended.find((s) => s.id === this.reading) || null;
    },

    phoneChatSession() {
      return this.phoneChat && this.agentOwn ? this.byId(this.phoneChat) : null;
    },

    /** The Assistant's tab on top of an open panel. */
    assistantInFront() {
      return this.open && this.active === ASSISTANT_TAB;
    },

    /** What the Assistant has in front of the person: its tab on top of an open panel, with messages to show. */
    feedSeen() {
      return this.open && this.active === ASSISTANT_TAB ? this.feedView.shown.filter((m) => m.unseen).map((m) => `${ m.key }|${ m.fp }`).join(',') : '';
    },

    /** The Automations page's address, for an automation's name in the feed (the dock is its own app: no router of its own). */
    automationsHref() {
      try {
        return dashboardApp()?.config?.globalProperties?.$router?.resolve({ name: AGENTS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } })?.href || '';
      } catch (e) {
        return '';
      }
    },

    /** The empty panel's starters less the one the Assistant asks itself. */
    otherPrompts() {
      return (this.prompts || []).filter((prompt) => !/^What should I work on/i.test(prompt));
    },

    /** The Feed list's sources, each with its mode (assistant.ts assistantSources). */
    feedSources() {
      return assistantSources();
    },

  },

  /**
   * Reopen as this browser left it.
   *
   * The panel is only built at all when the chord is pressed or when the overlay has already
   * read that it was open, so this runs once and does not have to guard against being early.
   */
  watch: {
    mayOpen(may) {
      if (may && this.unanswered) {
        this.setOpen(true);
      }
    },

    /** GET /me answering after the panel opened: the agent's half starts once it is the person's own, and stops if not. */
    agentOwn(own) {
      if (own) {
        this.startAgent();
      } else {
        // No conversation tab for anyone else: the list is only ever read for the agent's own person (startAgent).
        this.stopPolling();
        this.agentStarted = false;
        this.sessions = [];
      }
    },

    /** The feed in front of the person for a moment (as the inbox's 800ms): seen, so the badge stops pulsing for it. */
    feedSeen(now) {
      clearTimeout(this.seenTimer);
      if (now) {
        this.freshKeys = { ...this.freshKeys, ...Object.fromEntries(now.split(',').map((k) => [k, true])) };
        this.seenTimer = setTimeout(() => markAssistantSeen(this.feedView.shown), 800);
      }
    },

    /** The Assistant out of sight: what was new is seen. */
    assistantInFront(now) {
      if (!now) {
        this.freshKeys = {};
      }
    },

    // A stylesheet rather than an inline style on the element, because `.dashboard-root` is
    // rendered by whichever layout the current route asked for and is replaced when the route
    // moves between them. A rule survives that; a style attribute set on the old element does
    // not, and the panel would silently start overlaying again on the first navigation.
    reservation: {
      handler(now) {
        reservationSheet().textContent = now;
      },
      immediate: true,
    },
  },

  mounted() {
    // Which CLI this person holds conversations with, and where the agent panel opens (Settings -> Agent CLI, F25.4).
    const applyPrefs = (prefs) => {
      this.defaultCli = DRAWER_PREVIEW === 'empty' ? '' : prefs?.cli || '';
      if (prefs?.drawerPlacement && PLACEMENTS.includes(prefs.drawerPlacement) && prefs.drawerPlacement !== this.placement) {
        this.movePanel(prefs.drawerPlacement);
      }
    };

    readPrefs().then(applyPrefs).catch(() => undefined).finally(() => {
      this.prefsLoaded = true;
    });
    this.stopPrefs = onPrefs(applyPrefs);
    // The viewport this was stored against is not necessarily this one.
    this.clamp();
    window.addEventListener('resize', this.clamp);

    if (readDrawerState().open) {
      this.setOpen(true, { restored: true });
    }

  },

  beforeUnmount() {
    clearInterval(this.tokenTimer);
    clearTimeout(this.tokenFirst);
    // Rancher keeps rendering after this panel is gone, so anything it was told to reserve has
    // to be given back or the dashboard keeps a strip of empty space for ever.
    document.getElementById(RESERVATION_ID)?.remove();

    this.stopPolling();
    clearInterval(this.pendingTimer);
    clearTimeout(this.seenTimer);
    this.stopPendingWatch?.();
    this.endGrab();
    this.stopSignin?.();
    this.stopPrefs?.();
    window.removeEventListener('resize', this.clamp);
  },

  methods: {
    // -----------------------------------------------------------------------
    // Open, closed, and where
    // -----------------------------------------------------------------------

    /** What the chord and Workbench's Ask button do. */
    toggle() {
      this.setOpen(!this.open && !this.unanswered);
    },

    /**
     * The panel's own ×, at every width: a phone has neither the chord nor the header's Ask button, and the panel,
     * reopened by every reload, could not be put away there (the fresh-install loop's P1). Hides it; ends nothing.
     */
    hide() {
      this.setOpen(false);
    },

    /**
     * Half a minute after opening (the open mints one) and every five minutes after: is the token the drawer's agents
     * act with gone, its Secret missing or the token revoked or run out? Reopening mints another.
     */
    watchToken() {
      clearInterval(this.tokenTimer);
      clearTimeout(this.tokenFirst);
      const look = async() => {
        if (!this.open || this.tokenEnded) {
          clearInterval(this.tokenTimer);

          return;
        }
        if (await agentCredentialGone().catch(() => false)) {
          this.tokenEnded = true;
          clearInterval(this.tokenTimer);
        }
      };

      this.tokenFirst = setTimeout(look, 30_000);
      this.tokenTimer = setInterval(look, 5 * 60_000);
    },

    /** Opened before this page read GET /me (Ask, a page's link): asked now, and opened if it answers a record. */
    openOnRecord(open, { restored = false } = {}) {
      if (open && !this.meNow.known) {
        readMe().catch(() => undefined).then(() => {
          // Told that setup is not finished: the panel says so (whose), as it does for one it opened.
          this.meTried ||= !!this.meNow.finish;
          if (this.mayOpen) {
            this.setOpen(open, { restored });
          } else {
            this.unanswered = !this.meNow.known && !restored;
          }
        });
      }
    },

    /**
     * `restored` is the panel coming back open with the page, not somebody opening it: that
     * leaves the credential to ensureAgentCredential's half-hour rule rather than minting
     * again, or every page load with the drawer left open rotated the pod's token (credential.ts).
     */
    setOpen(open, { restored = false } = {}) {
      this.unanswered = false;
      if (!this.mayOpen) {
        this.openOnRecord(open, { restored });

        return;
      }
      const wasOpen = this.open;

      this.open = open;
      drawerLive.open = open;
      // A phone opens the drawer on the Assistant: a conversation comes up in its dialog only when one is asked for.
      if (open && !wasOpen && this.narrow) {
        this.active = ASSISTANT_TAB;
      }
      if (!open) {
        this.phoneChat = '';
        this.phoneChatAlone = false;
      }
      this.remember();

      if (open) {
        if (wasOpen) {
          return;
        }
        // The waiting line's previews draw from the URL alone: nothing is read or followed (design review R4-B1). Nor for
        // someone with no road to Workbench, who gets the gate's words (design review R4-M1).
        if (ME_RECORD_PANEL_PREVIEWS.includes(DRAWER_PREVIEW) || this.whose.state === 'no-access') {
          return;
        }
        followAssistant();
        panelPrompts().then((prompts) => {
          this.prompts = prompts;
        });
        this.followSignin();
        readMe().catch(() => undefined).finally(() => {
          this.meTried = true;
        });
        if (DRAWER_PREVIEW === 'empty') {
          return;
        }
        this.tokenEnded = false;
        this.remintOnStart = !restored;
        this.startAgent();
      } else {
        this.stopPolling();
        this.agentStarted = false;
      }
    },

    /**
     * Read the conversations, mint the agent's credential and poll, once the agent is the person's own (P2.7): for
     * anyone else the panel mints nothing and reads no conversation. Called on opening and when GET /me answers.
     */
    startAgent() {
      if (!this.open || this.agentStarted || !this.agentOwn || DRAWER_PREVIEW === 'empty') {
        return;
      }
      // Its start state, and a stopped agent started (review 5.2); an agent preview reads nothing else.
      agentWake().catch(() => undefined);
      if (this.agentNow.preview) {
        return;
      }
      this.agentStarted = true;
      // Opened by hand mints again; a panel that came back open with the page leaves it to the half-hour rule.
      this.refresh({ remint: this.remintOnStart });
      this.remintOnStart = false;
      this.startPolling();
      this.watchToken();
    },

    /** "Try again" on the agent's start line or a conversation's body; "Restart now" and its caret are the rail's. */
    agentPick(row) {
      if (row?.id === 'start' || row?.id === 'restart') {
        agentPress(row.id).then(() => readAgent(true)).catch(() => undefined);
      }
    },

    remember() {
      // Never write an empty tab over a remembered one. Opening the panel remembers before it
      // refreshes, and on a fresh page load there is no active tab yet - so the id from the last
      // visit was erased a moment before the code that restores it went looking for it.
      const stored = readDrawerState();

      // The arrangement is the tab row itself, which is what keeps it pruned: a conversation
      // that has ended is not in the row, so it is not written back. Guarded like `active` and
      // for the same reason - the panel remembers before it refreshes, and an empty row at that
      // moment means "not read yet", not "no order".
      this.order = this.sessions.length ? this.sessions.map((session) => session.id) : stored.order;

      writeDrawerState({
        open:      this.open,
        // Nor the tab the strip took for itself while the remembered one waits for the list (onTabChanged).
        active:    (this.restoredTab && this.active) || stored.active || this.active,
        placement: this.placement,
        geometry:  this.geometry,
        order:     this.order,
      });
    },

    /** A source's mode chosen on a row's menu (`row`, its key) or in the Feed list ('' for its default), saved as the person's. */
    onFeedMode({ key, mode, row = '' }) {
      setFeedMode(key, mode, row);
    },

    /**
     * Take a side, or come off the edges altogether.
     *
     * The geometry is clamped on arrival rather than on the way out, because the viewport a
     * width was stored against is not the one it is being restored into: a panel sized on a
     * large monitor would otherwise open on a laptop covering the page and its own controls.
     */
    movePanel(placement) {
      this.placement = PLACEMENTS.includes(placement) ? placement : DEFAULT_PLACEMENT;
      this.clamp();
      this.remember();
      // xterm measures the box it is in, and the box has just changed size.
      this.$nextTick(() => window.dispatchEvent(new Event('resize')));
    },

    clamp() {
      const maxHeight = Math.max(MIN_SIZE, window.innerHeight - VIEWPORT_MARGIN);
      const maxWidth = Math.max(MIN_SIZE, window.innerWidth - VIEWPORT_MARGIN);
      const fit = (value, max) => Math.min(Math.max(value, MIN_SIZE), max);

      this.geometry = {
        height: fit(this.geometry.height, maxHeight),
        width:  fit(this.geometry.width, maxWidth),
      };
    },

    // -----------------------------------------------------------------------
    // Dragging: one implementation, four edges
    // -----------------------------------------------------------------------

    /**
     * Start a drag of one of the panel's edges.
     *
     * `what` is the edge being pulled. Every placement has exactly one thing that resizes - the
     * height when docked at the bottom, the width when docked to a side - so there is no
     * placement that renders and cannot be resized, which was the thing to avoid.
     *
     * Listeners go on the window rather than the handle: the pointer leaves a four-pixel grip
     * immediately and a drag that stopped tracking there would be a panel that resizes for one
     * pixel and then stops.
     */
    onGrab(what, event) {
      event.preventDefault();

      this.drag = {
        what,
        startX:   event.clientX,
        startY:   event.clientY,
        geometry: { ...this.geometry },
      };

      window.addEventListener('mousemove', this.onDrag);
      window.addEventListener('mouseup', this.endGrab);
    },

    onDrag(event) {
      if (!this.drag) {
        return;
      }

      const { what, startX, startY, geometry } = this.drag;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      const next = { ...geometry };

      // Which way the number moves depends on which edge is being pulled: dragging the top edge
      // of a bottom-docked panel upwards is a negative dy and a taller panel.
      if (what === 'n') {
        next.height = geometry.height - dy;
      }

      if (what === 'w') {
        next.width = geometry.width - dx;
      }

      if (what === 'e') {
        next.width = geometry.width + dx;
      }

      this.geometry = next;
      this.clamp();
    },

    endGrab() {
      if (!this.drag) {
        return;
      }

      this.drag = null;
      window.removeEventListener('mousemove', this.onDrag);
      window.removeEventListener('mouseup', this.endGrab);
      this.remember();
      window.dispatchEvent(new Event('resize'));
    },

    // -----------------------------------------------------------------------
    // The conversations
    // -----------------------------------------------------------------------

    /**
     * Ask the pod what conversations there are, and settle on one to show.
     *
     * The stored tab is a preference rather than state: it may have been ended from another
     * browser since it was written, so it is used only when the pod still reports it, and the
     * first conversation is the fallback rather than a blank pane.
     */
    async refresh({ remint = true } = {}) {
      this.loading = true;
      if (!this.unread) {
        this.error = '';
      }

      try {
        // Before the conversations, because starting a pane is what reads it: the pod writes
        // this person's kubeconfig on the way up, and a pane that got there first would be the
        // one running as nobody. It is not fatal - an agent with no Rancher identity can still
        // hold a conversation, and saying so beats refusing to open the panel - so the failure
        // is reported and the tabs load anyway.
        const [, fetched] = await Promise.all([
          ensureAgentCredential({ force: remint }).then((id) => {
            this.identity = id;
          }).catch((e) => {
            this.error = `The agent has no Rancher identity: ${ e?.message || e }`;
            this.identity = '';
          }),
          whenAgentUp(panelSessions, { again: false }),
        ]);
        const have = new Set(fetched.map((s) => s.id));

        this.optimisticIds = (this.optimisticIds || []).filter((id) => !have.has(id));
        const kept = this.sessions.filter((s) => this.optimisticIds.includes(s.id) && !have.has(s.id));

        this.sessions = [...arrange(fetched, this.order), ...kept];
        this.unread = false;
        this.recoverIdentity();
      } catch (e) {
        // A list that could not be read is not a pod with no conversations: the tabs stay as they
        // were, and the panel says so (quietLine) until it is read.
        this.unread = true;
        devNote('drawer', 'the conversations could not be read', e);

        return;
      } finally {
        this.loading = false;
      }

      // None is an answer, not a gap to fill: a drawer that started a conversation whenever it had
      // none brought one back the moment the last was closed, and again on every reopen. It says
      // so instead, under the + that starts one.
      if (!this.sessions.length) {
        this.select(ASSISTANT_TAB);

        return;
      }

      // The remembered tab wins until it has been honoured once. Preferring `this.active`
      // first meant an early refresh - one that ran before the session list arrived, so nothing
      // matched and the first tab was chosen - then wrote that choice back over the remembered
      // one, and a reload always came back on the first conversation.
      const stored = readDrawerState().active;

      // Somebody already at work on the Assistant, in the minute a stopped agent takes, is not taken from it.
      this.restoredTab ||= !!this.active && !!this.$refs.tabs?.$el?.contains?.(document.activeElement);
      const order = this.restoredTab ? [this.active, stored] : [stored, this.active];
      const wanted = order.find((id) => id && (id === ASSISTANT_TAB || this.sessions.some((session) => session.id === id)));

      if (wanted) {
        this.restoredTab = true;
      }

      // A phone: the drawer stays on the Assistant, rather than putting a remembered conversation's dialog up by itself.
      if (this.narrow) {
        if (!this.phoneChat) {
          this.select(ASSISTANT_TAB);
        }

        return;
      }
      this.select(wanted || this.sessions[0].id);
    },

    /**
     * Keep the status dots live while the panel is open.
     *
     * Only the dots, not the tab set: adding and removing tabs is what refresh, startNew and
     * closeSession do, and doing it from a background tick would tear a terminal down under
     * somebody mid-conversation. So this re-reads the states and writes them onto the tabs that
     * are already there, leaving `active`, `seen` and the mounted terminals untouched.
     */
    startPolling() {
      this.stopPolling();
      this.statesTimer = setInterval(() => this.pollStates(), STATES_POLL_MS);
      this.stopEnded = onConversations((answer) => {
        this.ended = endedConversations(answer);
        this.convClis = Object.fromEntries(conversationClisIn(answer) || []);
      });
    },

    stopPolling() {
      if (this.statesTimer) {
        clearInterval(this.statesTimer);
        this.statesTimer = null;
      }
      this.stopEnded?.();
      this.stopEnded = null;
      this.reading = '';
    },

    async pollStates() {
      // A refresh is already reading the same thing; let it, rather than racing it. And a tab nobody can see reads
      // nothing (the refactor's rule 8): its dots are a few seconds stale when it is looked at again, which the next
      // beat mends.
      if (!this.open || this.loading || document.visibilityState === 'hidden') {
        return;
      }
      if (this.unread) {
        await this.refresh({ remint: false });

        return;
      }

      let fresh;

      try {
        fresh = await agentSessions();
      } catch {
        return; // The next tick asks again; a missed poll is a dot a few seconds stale.
      }

      const states = new Map(fresh.map((session) => [session.id, session]));

      this.sessions = this.sessions.map((session) => {
        const now = states.get(session.id);

        // A conversation the pod no longer reports has ended elsewhere; its dot goes quiet until
        // the next full refresh drops the tab. No state at all is dev-api not having said, and the
        // dot keeps what it had rather than going quiet over an agent that may be working.
        return now ? { ...session, title: now.title, state: now.state ?? session.state, cli: now.cli || session.cli } : { ...session, state: 'none' };
      });
      this.recoverIdentity();
    },

    /** Retry the agent credential quietly once session reads succeed so a transient mobile error does not stick. */
    recoverIdentity() {
      if (this.retryingIdentity || !this.error.startsWith('The agent has no Rancher identity:')) {
        return;
      }
      this.retryingIdentity = true;
      ensureAgentCredential({ force: false }).then((id) => {
        this.identity = id;
        if (this.error.startsWith('The agent has no Rancher identity:')) {
          this.error = '';
        }
      }).catch(() => {}).finally(() => {
        this.retryingIdentity = false;
      });
    },

    /** A conversation's tab, kept through a re-read until agents-api's cached listing has caught up with it. */
    addTab(id, { title = '', cli = '' } = {}) {
      if (!this.optimisticIds.includes(id)) {
        this.optimisticIds = [...this.optimisticIds, id];
      }
      if (!this.byId(id)) {
        this.sessions = [...this.sessions, {
          id, title: title || conversationLabel(id), state: 'none', cli: cli === 'claude' ? '' : cli,
        }];
      }
    },

    /** Show one conversation, mounting its terminal the first time. */
    select(id) {
      if (!id) {
        return;
      }
      this.restoredTab = true;
      if (id === ASSISTANT_TAB) {
        this.active = id;
        this.remember();

        return;
      }
      this.addTab(id, { cli: this.defaultCli });
      this.active = id;

      if (!this.seen.includes(id)) {
        this.seen = [...this.seen, id];
      }
      // A phone: in the conversation dialog, over the drawer.
      if (this.narrow) {
        this.phoneChat = id;
      }

      this.remember();
    },

    /**
     * A conversation a page asked for (overlay.ts openAgentPanel, startAgentConversationWith): `wasOpen` whether the
     * drawer was open before, so on a phone the drawer goes again with the dialog when it was opened for this alone;
     * `typing` when its box holds words for the person to finish (chat-focus.ts).
     */
    openAsked(id, { wasOpen = true, focus = false, typing = false } = {}) {
      if (this.narrow) {
        this.phoneChatAlone = !wasOpen;
      }
      if (focus) {
        this.show(id, { typing });
      } else {
        this.select(id);
      }
    },

    /** The phone's conversation dialog went (back, ×, Escape, or another conversation took its place). */
    closePhoneChat() {
      const alone = this.phoneChatAlone;

      this.phoneChat = '';
      this.phoneChatAlone = false;
      if (alone) {
        this.setOpen(false);

        return;
      }
      this.select(ASSISTANT_TAB);
      this.$nextTick(() => this.$refs.tabs?.select?.(ASSISTANT_TAB));
    },

    /**
     * A new conversation, held with the CLI that was asked for.
     *
     * The id is carried on the tab, so the pane below is opened with it; after that the pane
     * itself remembers - shell.sh writes the CLI into the pane's record and reads it back when
     * nobody says, which is what makes a conversation reopened next week still its own CLI.
     */
    async startNew(cli = '', launch = {}) {
      if (cli === 'choose') {
        this.choosing = true;

        return;
      }
      // A start held for running replies is still going (UP-4): a second press makes no second conversation.
      if (this.startHeld) {
        return;
      }
      this.error = '';
      const picked = typeof cli === 'string' ? cli : '';

      // ── onboarding: the coding agent, asked for here if it is not set up (on a Dev page; elsewhere it goes ahead) ──
      if (!await requireSetup(['agent'], 'A new conversation starts with your coding agent.', { cli: picked })) {
        return;
      }
      // ── end onboarding ──

      try {
        // The CLI goes in when it is made, so Settings' model, effort and mode for that CLI are this one's.
        // Made once the agent's pod answers (agentUp): while it starts, its start state is drawn here and the press waits.
        // One that meets the hold on restarts waits for it, saying when beside Start (UP-4).
        const id = await whileHeld(() => startAgentSession('panel', '', { ...launch, cli: picked }), (held) => {
          this.startHeld = held ? updateWords('start', held) : '';
        });

        this.addTab(id, { cli });
        this.choosing = false;
        this.show(id);
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },

    /** Hear whether Claude Code is signed in, from the panel's first opening on: the setup status's health read. */
    followSignin() {
      if (this.stopSignin) {
        return;
      }
      this.stopSignin = watchSetupStatus(() => {
        this.cliHealth = setupHealth();
      });
    },

    /** The empty panel's Sign in: the sheet, on a Workbench page; anywhere else, Settings' row for it, which opens it. */
    async signIn() {
      if (askHosted()) {
        await askAgentSignin(null, { cli: this.defaultCli });

        return;
      }
      dashboardApp()?.config?.globalProperties?.$router?.push({
        name: SETTINGS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, hash: '#connections/agent',
      }).catch(() => {});
    },

    /**
     * A prompt from the empty panel (onboarding P4, R16): a new conversation with it in the box, unsent, so the
     * person changes it or sends it. The same as "+", with a draft.
     */
    async pickPrompt(prompt) {
      this.error = '';
      if (!await requireSetup(['agent'], 'A new conversation starts with your coding agent.')) {
        return;
      }
      try {
        const id = await startAgentSession('panel', 'first-prompt');

        writeDraft(id, prompt);
        this.addTab(id);
        this.show(id);
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },

    /**
     * The dock open on the Assistant's tab (the Workbench's Suggested work, overlay.ts openAssistant): `intent` picks
     * what the person wants, '' keeps their last.
     */
    showAssistant(intent = '') {
      this.setOpen(true);
      assistantLive.intent = intent;
      assistantLive.opened += 1;
      assistantLive.wantsOptions = true;
      this.show(ASSISTANT_TAB);
    },

    /**
     * An ask (AssistantComposer): a conversation with Claude Code, whose hook is what hands the agent its staged
     * context - the answer's shape and the Workbench as the person sees it (assistant-prompts.mjs askContext) - and
     * the ask sent as its first message, in one call to dev-api (POST /conversations stages, then queues, then starts
     * the pane). The person pressed Ask, so it is sent; a tab of its own, as any conversation here.
     */
    async askAssistant(ask) {
      this.assistantError = '';
      // Always Claude Code's, below, whatever the person's default is.
      if (!await requireSetup(['agent', 'github'], 'Suggested work is picked from your pull requests and issues on GitHub.', { cli: 'claude' })) {
        return;
      }
      this.assistantBusy = true;
      try {
        const snapshot = workbenchSnapshot(ask.scope);
        const made = await createConversation({
          by: 'panel', from: 'assistant', cli: 'claude', ...depthLaunch(ask.depth), title: askTitle(ask), context: askContext({ snapshot: snapshot?.text || '' }), prompt: ask.text, start: true,
        });

        rememberAsk(ask);
        this.$refs.assistant?.reload?.();
        this.addTab(made.id, { title: made.title || askTitle(ask) });
        // Said on the Assistant while its pane starts - a blank "Reading this conversation…" for half a minute was the
        // design review's fourth point - and opened once the agent is working on it.
        this.pendingAsk = {
          id: made.id, text: ask.text, cards: snapshot?.count || 0, view: ask.scope === 'view' ? (snapshot?.view || '') : '', depth: ask.depth || '', at: Date.now(),
        };
        this.watchPending(made.id);
      } catch (e) {
        this.assistantError = e?.message || String(e);
      } finally {
        this.assistantBusy = false;
      }
    },

    /**
     * The ask's conversation, followed in dev-api's document (pushed on the page's socket, read again every few
     * seconds when it is not) until its agent has answered: seen working and stopped again. Then
     * its tab opens with the answer in it, if the person is still on the Assistant - opening it as soon as the pane
     * started showed "Reading this conversation…" for half a minute (the design review's second round). Two minutes
     * at most, then it opens anyway.
     */
    watchPending(id) {
      clearInterval(this.pendingTimer);
      this.stopPendingWatch?.();
      const began = Date.now();
      let worked = false;
      const look = (answer) => {
        const row = ((answer?.conversations || [])).find((c) => String(c?.id) === id);

        const waited = Date.now() - began;

        worked = worked || row?.state === 'working';
        // Stopped after working, or quiet past the start with no working seen between two reads: answered.
        if ((worked && ['idle', 'input'].includes(row?.state)) || (waited > 15_000 && row?.state === 'idle') || waited > 120_000) {
          this.openPending();
        }
      };

      this.stopPendingWatch = onConversations(look);
      this.pendingTimer = setInterval(() => {
        heardConversations().then(look).catch(() => look(null));
      }, 3_000);
    },

    /**
     * A feed message's button (assistant-feed.mjs actionsOf): its pull request on GitHub, its conversation - in its
     * workspace's page, or a tab here for a drawer's - or the Automations page. Nothing starts: these only open.
     */
    actOn({ message, action }) {
      const router = dashboardApp()?.config?.globalProperties?.$router;

      if (action?.id === 'open-url' && message?.url) {
        window.open(message.url, '_blank', 'noopener');
      } else if (action?.id === 'open-conversation' && message?.conversation) {
        // A machine workspace's chat is answered on its machine workspace's page, at its tab (spec C11): the drawer
        // does not hold it. Read from the id, so the feed's other Open buttons, which pass only an id, go there too.
        const onMachine = machineConversationRoute(message.conversation);

        if (onMachine) {
          router?.push(onMachine).catch(() => {});
        } else if (message.workspace) {
          router?.push(workspaceRoute(message.workspace, { open: 'conversation', focus: message.conversation })).catch(() => {});
        } else {
          this.show(message.conversation);
        }
      } else if (action?.id === 'automations') {
        router?.push({ name: AGENTS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } }).catch(() => {});
      } else if (action?.id === 'open-runs' && action.automation) {
        // A source with nothing on GitHub (a cost update) opens its automation's runs (quiet-runs spec v2, 5).
        router?.push({ name: AGENTS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, query: { runs: action.automation } }).catch(() => {});
      }
    },

    dismissMessage(message) {
      dismissAssistant(message);
    },

    /** A pick's button: the Workbench card's own (assistant.ts WorkbenchCard) on every page, else the pick on GitHub. */
    pickButton(ref) {
      return assistantLive.card ? assistantLive.card(ref) : null;
    },

    /** A pick pressed (after its own confirm, for a start): the card's press, exactly as on the card; else GitHub. */
    onPick({ pick }) {
      const card = this.pickButton(pick.ref);

      if (card?.label) {
        card.press();
      } else if (pick.url) {
        window.open(pick.url, '_blank', 'noopener');
      }
    },

    /** Open workspace on an Assistant card: the board's own row, pressed as on its card (assistant-cards-brief spec v1, 2). */
    onOpenWorkspace({ pick }) {
      this.pickButton(pick.ref)?.openWorkspace?.press();
    },

    /** Ask about this: the ask's own conversation, its box holding the pick, for the person to finish and send. */
    onAskAbout({ message, pick }) {
      if (message?.conversation) {
        writeDraft(message.conversation, `About ${ pick.ref } (${ pick.title }): `);
        this.show(message.conversation);
      }
    },

    /** A follow-up chip: asked in the ask's own conversation, which then posts its new picks over these. */
    async onFollowup({ message, text }) {
      if (!message?.conversation) {
        return;
      }
      try {
        await sendToPane(message.conversation, text);
        this.show(message.conversation);
      } catch (e) {
        this.assistantError = e?.message || String(e);
      }
    },

    /** The ask's conversation opened: its tab, unless the person went elsewhere meanwhile. */
    openPending() {
      const asked = this.pendingAsk;

      clearInterval(this.pendingTimer);
      this.stopPendingWatch?.();
      this.stopPendingWatch = null;
      this.pendingAsk = null;
      // Its picks came as cards (step 2b): they are the answer, here on the Assistant; else the chat, as before.
      const picked = asked && assistantFeed.messages.some((m) => m.kind === 'suggestion' && m.conversation === asked.id);

      if (asked && !picked && this.active === ASSISTANT_TAB) {
        this.show(asked.id);
      } else if (picked) {
        // The ask folds to its line, and the picks come into view under it.
        this.$refs.assistant?.fold?.();
        this.$nextTick(() => this.$el?.querySelector?.('[data-testid="assistant-feed-suggested"]')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }));
      }
    },

    /**
     * A conversation just opened, on its tab with the cursor in its box (chat-focus.ts). The strip has to be
     * told: it takes its default tab only when none is active, so `select` alone left a new tab behind the old.
     * On the next tick, when the new tab is one the strip has heard of.
     */
    show(id, { typing = false } = {}) {
      this.select(id);
      this.$nextTick(() => this.$refs.tabs?.select?.(id));
      focusConversation(id, { typing });
    },

    /**
     * Fork one conversation from its tab's menu: a second tab with this one's turns behind it.
     *
     * The copy is selected the moment it exists, because that is the point of it - the original
     * keeps its tab untouched, and the one in front of you is the one to take somewhere else.
     * Nothing is sent into it: it comes up at a prompt with the history above it.
     *
     * Re-read from the pod rather than appended to the list by hand, the way `startNew` does:
     * the fork's title is the pod's (`forkTitle`, applied there), and this is a tab whose name
     * is the one thing about it worth reading.
     */
    async forkSession(id) {
      const source = this.byId(id);

      if (!source || this.forking) {
        return;
      }

      this.forking = id;
      this.error = '';

      try {
        // Not gated on setup: a fork continues a conversation whose CLI already ran (see WorkspaceRail's fork).
        const forked = await forkAgentSession(source);

        // Keep the half-hour credential rule: forking inside an already-open panel must not force a fresh token mint.
        await this.refresh({ remint: false });
        this.show(forked);
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.forking = '';
      }
    },

    /**
     * End one conversation: the tab, the tmux session and the transcript.
     *
     * Every route in comes here - the close control on the tab, and a middle click on it -
     * because they are the same act. The chord and the panel's own × are not: they hide the
     * panel and end nothing.
     */
    async closeSession(id) {
      if (!id) {
        return;
      }

      this.optimisticIds = (this.optimisticIds || []).filter((item) => item !== id);
      this.sessions = this.sessions.filter((session) => session.id !== id);
      this.seen = this.seen.filter((name) => name !== id);

      if (this.active === id) {
        this.active = this.sessions[0]?.id || '';
        this.remember();
      }

      try {
        await endAgentSession(id);
      } catch (e) {
        this.error = e?.message || String(e);
      }
    },

    // -----------------------------------------------------------------------
    // Naming
    // -----------------------------------------------------------------------

    /**
     * A conversation by id, for the tab header to draw.
     *
     * The strip knows a tab by its name, which is the conversation's id; everything the header
     * shows - the title, the dot, the CLI - is on the session.
     */
    byId(id) {
      return this.sessions.find((entry) => entry.id === id) || null;
    },

    cliOf(s) {
      return s?.cli || this.convClis[s?.id] || conversationClisIn(conversationsHeard?.answer)?.get?.(s?.id) || '';
    },

    /** What the strip's "{n} more" menu says of a tab out of view (tab-scroll.mjs moreTabs). */
    tabFacts(name) {
      if (name === ASSISTANT_TAB) {
        return { title: this.firstTabLabel, note: this.noAccess ? '' : String(this.feedView.badge.count || '') };
      }
      const s = this.byId(name);

      return s ? { title: s.title, mark: cliMark(this.cliOf(s)), asking: s.state === 'input' } : null;
    },

    /** The strip dragged into a new order: drawn in it, and kept in this browser. */
    reorderTabs(dragged) {
      // The Assistant stays first: only the conversations' order is kept.
      const order = (dragged || []).filter((id) => id !== ASSISTANT_TAB);

      this.tabOrder = order;
      writeTabOrder('agent-panel', order);
    },

    /**
     * A tab became the active one: pressed, or the strip's own choice. Until the list is read the Assistant is the only
     * tab, so the strip opens that, which is no choice of the person's: kept as one, every reload left the chat it was in.
     */
    onTabChanged({ tab }) {
      if (!tab?.name) {
        return;
      }
      if (this.restoredTab) {
        this.select(tab.name);
      } else {
        this.active = tab.name;
      }
    },

    /**
     * A conversation renamed from its tab.
     *
     * Shown at once, and put back if the pod refuses it. Nothing is read again for it: the listing just after a rename
     * can still be the one from before, and taking it whole closed the tab of a conversation started a moment ago.
     */
    async renameTo(id, title) {
      const was = this.byId(id)?.title;
      const wanted = (title || '').trim();
      const say = (name) => {
        this.sessions = this.sessions.map((session) => (session.id === id ? { ...session, title: name } : session));
      };

      if (was === undefined || !wanted || wanted === was) {
        return;
      }
      say(wanted);
      try {
        await renameAgentSession(id, wanted);
      } catch (e) {
        say(was);
        this.error = e?.message || String(e);
      }
    },
  },
};
</script>

<template>
  <!--
    The record check again, and not only on the chord (mayOpen): someone GET /me answers no record who
    reached this some other way gets nothing rendered. See overlay.ts for what this gate is.
  -->
  <DockPanel
    v-if="(open && mayOpen) || unanswered"
    :placement="placement"
    :size="placement === 'bottom' ? geometry.height : geometry.width"
    :dragging="!!drag"
    @grab="onGrab"
  >
    <ConversationTabbed
      ref="tabs"
      flat
      :default-tab="active"
      :tab-facts="tabFacts"
      reorderable
      @changed="onTabChanged"
      @reorder="reorderTabs"
    >
      <template #tab-header="{ tab }">
        <Row
          v-if="tab.name === ASSISTANT_TAB"
          gap="2"
          align="center"
        >
          <UiText
            size="sm"
            weight="semibold"
            data-testid="assistant-tab"
          >
            {{ firstTabLabel }}
          </UiText>
          <UiBadge
            v-if="feedView.badge.count && !noAccess"
            size="xs"
            :tone="feedView.badge.tone === 'neutral' ? 'default' : feedView.badge.tone"
            data-testid="assistant-tab-count"
          >
            {{ feedView.badge.count }}
          </UiBadge>
        </Row>
        <ConversationTab
          v-else-if="byId(tab.name)"
          :conversation="byId(tab.name)"
          :agent="byId(tab.name).state || 'none'"
          :cli="cliOf(byId(tab.name))"
          :active="tab.active"
          :busy="forking === tab.name"
          :actions="['fork']"
          @rename="renameTo(tab.name, $event)"
          @fork="forkSession(tab.name)"
          @close="closeSession(tab.name)"
        />
      </template>
      <template #tab-row-extras>
        <!-- New conversation and the Terminal/Chat switch are the agent's own: absent for anyone else (design B3) and on mobile where global conversations live in their own overlay. -->
        <Box v-if="agentOwn && !narrow && !refused">
          <SplitButton
            label="New conversation"
            :value="defaultCli"
            :options="NEW_CONVERSATION_CHOICES"
            :disabled="!!startHeld"
            @pick="startNew"
          >
            <UiIcon
              name="icon-plus"
              size="sm"
            />
          </SplitButton>
        </Box>
        <!-- A start held for running replies, from the + as from the dialog: when it goes (UP-4). -->
        <UiText
          v-if="agentOwn && !narrow && startHeld"
          size="sm"
          tone="muted"
          truncate
          data-testid="agent-start-held"
        >
          {{ startHeld }}
        </UiText>
        <Spacer />
        <Row
          gap="2"
          align="center"
        >
          <UiText
            v-if="loading && agentOwn && !unread && !agentLine"
            size="sm"
            tone="muted"
          >
            Reading your conversations…
          </UiText>
          <!-- The open conversation's Terminal/Chat switch (its pane claimed tabHead); none on the Assistant's tab. -->
          <ConversationViewSwitch
            :head="tabHead"
            :session="active"
          />
          <!-- The Feed list, how each source shows in the Assistant: on its tab, since the header has no menu any more. -->
          <UiIconButton
            v-if="assistantInFront"
            icon="icon-gear"
            size="bar"
            aria-label="Feed: how each source shows in the Assistant"
            hint="Feed: how each source shows in the Assistant"
            data-testid="agent-panel-feed"
            @click="feedSourcesOpen = true"
          />

          <UiIconButton
            icon="icon-close"
            size="bar"
            aria-label="Close the agent panel"
            hint="Close the agent panel (Ctrl+Shift+`). Your conversations keep running."
            data-testid="agent-panel-close"
            @click="hide"
          />
        </Row>
      </template>
      <!-- The Assistant, pinned first: where the person asks what to work on (spec step 1). -->
      <Tab
        :name="ASSISTANT_TAB"
        :label="firstTabLabel"
        :weight="orderedSessions.length + 1"
      >
        <!--
          One scroller for the whole tab: the tab panel is a flex column that hides its overflow (for a terminal), so the
          feed and the ask, taller together than the dock, overlapped rather than scrolled.
        -->
        <!--
          Someone else's agent, or none named yet (design B3, design review R2-B2): one line, and for the waiting line
          its one press, Finish the update. Nothing else of the Assistant is drawn.
        -->
        <Box
          v-if="whoseCopy"
          pad="4"
          data-testid="agent-panel-whose"
          :data-state="whose.state"
        >
          <Stack gap="3">
            <UiStatusLine
              :state="whoseCopy.tone"
              strong
            >
              {{ whoseCopy.line }}
              <template #fix>
                {{ whoseCopy.fix }}
              </template>
            </UiStatusLine>
          </Stack>
        </Box>
        <Box
          v-else-if="agentOwn"
          fill
          scroll="y"
          data-testid="assistant-scroller"
        >
          <Box :shrink="false">
            <!--
              The agent starting, restarting, waiting for room or failed (design review of phase 3, 4.2): the line, and
              Try again where a press helps; an administrator also reads the pod's own words.
            -->
            <Box
              v-if="agentLine"
              pad="4"
              data-testid="agent-panel-start-state"
              :data-state="agentLine.state"
            >
              <Stack gap="3">
                <UiStatusLine
                  :state="agentLine.glyph"
                  :strong="['error', 'info'].includes(agentLine.glyph)"
                >
                  {{ agentLine.text }}
                  <template
                    v-if="agentLine.quote"
                    #quote
                  >
                    {{ agentLine.quote }}
                  </template>
                  <template
                    v-if="agentLine.fix"
                    #fix
                  >
                    {{ agentLine.fix }}
                  </template>
                </UiStatusLine>
                <SetupAction
                  v-if="agentLine.action"
                  bare
                  :face="agentLine.action"
                  :about="agentLine.text"
                  :busy="!!agentNow.pressing"
                  testid="agent-panel-try-again"
                  @pick="agentPick({ id: $event })"
                />
              </Stack>
            </Box>
            <!--
              Signed out, nothing can start: this line and its press stand in for everything here that starts something
              (R12). What the feed has to say stays.
            -->
            <Box
              v-if="signedOut && !refused"
              pad="4"
            >
              <Stack
                gap="3"
                data-testid="agent-panel-signin"
              >
                <UiText as="p">
                  {{ signinCopy.line }}
                </UiText>
                <SetupAction
                  bare
                  :face="{ id: 'sign-in', label: signinCopy.action }"
                  testid="agent-panel-signin-button"
                  @pick="signIn"
                />
              </Stack>
            </Box>
            <!--
              No composer while the agent failed: nothing sent could go anywhere (4.2). Signed out it is hidden and not
              taken away, so words typed as the sign-in ran out are there after it.
            -->
            <AssistantComposer
              v-if="!agentLine || agentLine.composer"
              v-show="!signedOut"
              ref="assistant"
              :view="assistantLive.view"
              :with-workbench="!!assistantLive.snapshot"
              :counts="assistantLive.counts"
              :intent="assistantLive.intent"
              :opened="assistantLive.opened"
              :busy="assistantBusy"
              :pending="pendingAsk"
              :error="assistantError"
              :quiet="feedView.shown.length > 0"
              :pressing="feedView.sections.some((s) => s.id === 'now')"
              @ask="askAssistant"
              @open-pending="openPending"
            />
            <Box
              v-if="agentLine && agentLine.composer && !signedOut"
              pad-inline="4"
            >
              <UiText
                as="p"
                size="sm"
                tone="muted"
                data-testid="agent-panel-composer-note"
              >
                {{ AGENT_START_COMPOSER }}
              </UiText>
            </Box>
            <!--
              What dev-api says to the person (spec step 2a), under the ask (design round 1, 2026-12-02: the ask was
              1,200px down a full feed, under Suggested work's own press): the most pressing first.
            -->
            <Box
              v-if="feedView.shown.length || feedView.waiting"
              pad-inline="4"
              data-testid="assistant-feed-box"
            >
              <AssistantFeed
                :sections="feedView.sections"
                :waiting="feedView.waiting"
                :now="assistantFeed.now"
                :pick-button="pickButton"
                :automations-href="automationsHref"
                :fresh="freshKeys"
                :mode-errors="assistantFeed.modeErrors"
                @act="actOn"
                @dismiss="dismissMessage"
                @pick="onPick"
                @open-workspace="onOpenWorkspace"
                @ask-about="onAskAbout"
                @followup="onFollowup"
                @mode="onFeedMode"
              />
            </Box>
            <!--
              The panel's other starters (onboarding P4, R16): a prompt that fills a new conversation's box without
              sending. "What should I work on first?" is the Assistant's own now, so it is not offered twice.
            -->
            <Box
              v-if="!signedOut && !refused"
              pad="4"
              data-testid="agent-panel-start"
            >
              <Stack gap="2">
                <UiHeading :level="3">
                  Other things to ask
                </UiHeading>
                <UiText
                  as="p"
                  size="sm"
                  tone="secondary"
                >
                  Pick a prompt to start a conversation with it, then change it or send it.
                </UiText>
                <Stack gap="1">
                  <UiLinkAction
                    v-for="prompt in otherPrompts"
                    :key="prompt"
                    data-testid="agent-panel-prompt"
                    @click="pickPrompt(prompt)"
                  >
                    {{ prompt }}
                  </UiLinkAction>
                </Stack>
              </Stack>
            </Box>
            <!-- What ended with their share of somebody's workspaces: read in a dialog, since a tab is one to go on with. -->
            <Box
              v-if="ended.length && !narrow && !refused"
              pad="4"
            >
              <EndedConversations
                :sessions="ended"
                @open="(s) => { reading = s.id; }"
              />
            </Box>
          </Box>
        </Box>
      </Tab>
      <template v-if="!narrow">
        <Tab
          v-for="(session, i) in orderedSessions"
          :key="session.id"
          :name="session.id"
          :label="session.title || 'Conversation'"
          :weight="orderedSessions.length - i"
        >
          <!--
            What went wrong, at the top of the conversation and closable: it was a red sentence wrapping
            over two lines in the tab bar, which holds tabs only (design consult, section 6, D4).
          -->
          <Box
            v-if="(error || quietLine) && session.id === active"
            gutter
            pad="1"
            compact
          >
            <!-- Said once, at the top of what the person is looking at (sign-off F, for the drawer's token). -->
            <UiNoticeRow
              v-if="quietLine"
              as="div"
              tone="muted"
              :message="quietLine"
              data-testid="agent-panel-quiet"
            />
            <UiBanner
              v-if="error"
              color="error"
              :label="error"
              closable
              data-testid="agent-panel-error"
              @close="error = ''"
            />
          </Box>
          <AgentStateBody
            v-if="agentBody"
            :body="agentBody"
            :busy="!!agentNow.pressing"
            @pick="agentPick"
          />
          <PodTerminal
            v-else-if="seen.includes(session.id) && !narrow"
            :session="session.id"
            :mode="session.cli || ''"
          />
        </Tab>
      </template>
    </ConversationTabbed>
    <!-- A phone: the conversation in the conversation dialog every conversation opens in, over the drawer. -->
    <ConversationModal
      v-if="narrow && phoneChatSession"
      :title="phoneChatSession.title || 'Conversation'"
      @close="closePhoneChat"
    >
      <Box
        v-if="error || quietLine"
        gutter
        pad="1"
        compact
      >
        <UiNoticeRow
          v-if="quietLine"
          as="div"
          tone="muted"
          :message="quietLine"
        />
        <UiBanner
          v-if="error"
          color="error"
          :label="error"
          closable
          @close="error = ''"
        />
      </Box>
      <AgentStateBody
        v-if="agentBody"
        :body="agentBody"
        :busy="!!agentNow.pressing"
        @pick="agentPick"
      />
      <PodTerminal
        v-else
        :key="phoneChatSession.id"
        :session="phoneChatSession.id"
        :mode="phoneChatSession.cli || ''"
      />
    </ConversationModal>
    <ConversationModal
      v-if="!narrow && readingSession"
      :title="readingSession.title"
      @close="reading = ''"
    >
      <AgentStateBody
        v-if="agentBody"
        :body="agentBody"
        :busy="!!agentNow.pressing"
        @pick="agentPick"
      />
      <PodTerminal
        v-else
        :key="readingSession.id"
        :session="readingSession.id"
        :mode="readingSession.cli"
      />
    </ConversationModal>
    <UiNoticeRow
      v-if="quietLine && !byId(active)"
      as="div"
      tone="muted"
      :message="quietLine"
      data-testid="agent-panel-quiet"
    />
    <UiBanner
      v-if="error && !byId(active)"
      color="error"
      :label="error"
      closable
      data-testid="agent-panel-error"
      @close="error = ''"
    />
    <AssistantFeedSources
      v-if="feedSourcesOpen"
      :sources="feedSources"
      :errors="assistantFeed.modeErrors"
      @mode="onFeedMode"
      @close="feedSourcesOpen = false"
    />
    <NewConversationModal
      v-if="choosing"
      :initial-cli="defaultCli"
      :busy="!!startHeld"
      :held="startHeld"
      @start="(asked) => startNew(asked.cli, asked)"
      @close="choosing = false"
    />
    <ConnectSheet
      v-if="ownConnectSheet && connectAsk.open && connectAsk.id"
      :key="`connect-${ connectAsk.seq }`"
      :connection="connectAsk.id"
      :options="connectAsk.opts"
    />
    <!-- The Workbench's cards for the Assistant while the dock is open on a page that has none (a Dev page's own runs). -->
    <WorkbenchCards />
  </DockPanel>
</template>

