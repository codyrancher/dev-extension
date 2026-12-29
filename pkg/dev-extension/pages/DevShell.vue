<script>
// The Dev product's own page template: a bar of its own, the sidebar, and whatever page is open.
//
// Nothing of Rancher's chrome is in here. The product this extension puts in front of somebody
// is a workspace, a conversation and a pull request; Rancher's header, its app bar, its cluster
// switcher and its product rail are all about the other thing Rancher is for, and on a phone
// they are most of the screen before this product has drawn anything. So the only way back to
// Rancher is one entry in the menu at the top right, and everything else in the bar belongs to
// this product.
//
// What it keeps of the shell is the layout grid (`dashboard-root`, `dashboard-content`): the
// header area, the nav area and the window manager's row are Rancher's, so the terminal drawer
// resizes the page the way it does everywhere else. Under 760px the nav column collapses to
// nothing and the sidebar becomes a drawer over the page, which is the one shape that fits a
// phone: a list of workspaces and a pane are not two columns at 390px.
import WindowManager from '@shell/components/nav/WindowManager';
import ActionMenu from '@shell/components/ActionMenu';
import PromptRemove from '@shell/components/PromptRemove';
import ModalManager from '@shell/components/ModalManager';
import GrowlManager from '@shell/components/GrowlManager';
import DevSidebar from '../components/DevSidebar.vue';
import DevDestinations from '../components/DevDestinations.vue';
import UsageMeters from '../components/UsageMeters.vue';
import GlobalConversations from '../components/GlobalConversations.vue';
import MachineNotice from '../components/machines/MachineNotice.vue';
import { closeConversationModal } from '../components/ConversationModal.vue';
import { drawerHistory } from '../drawer-history.mjs';
import { dialogHistoryStart } from '../dialog-history.mjs';
import { readKept, writeKept } from '../page-memory.mjs';
import VpnLogin from '../components/VpnLogin.vue';
import GithubSignin from '../components/GithubSignin.vue';
import SessionSigninModal from '../components/SessionSigninModal.vue';
import { notifyGithubSigninDone } from '../github-signin';
import CreateWorkspaceModal from '../components/CreateWorkspaceModal.vue';
import ConnectSheet from '../components/connect/ConnectSheet.vue';
import AgentSignin from '../components/AgentSignin.vue';
import { signinAsk } from '../agent-signin';
import VersionSheets from '../components/version/VersionSheets.vue';
import RoomSheet from '../components/room/RoomSheet.vue';
import RoomSign from '../components/room/RoomSign.vue';
import InboxBell from '../components/InboxBell.vue';
import { openAssistant, toggleAgentPanel } from '../overlay';
import { followAssistant, assistantView } from '../assistant';
import { drawerLive } from '../drawer';
import ClusterSetup from '../components/setup/ClusterSetup.vue';
import AccessGate from '../components/AccessGate.vue';
import {
  askState, registerAskHost, ask as askFor, dailyCheck, suseLabShown,
} from '../connect';
import { settingsSource } from '../settings-source';
import { pageVisit } from '../visit-gate.mjs';
import { renewRancherToken } from '../workspace-service';
import { watchSetupStatus } from '../setup-status';
import { answeredState, loadAnswered, markAnswered, answeredStored } from '../answered';
import { askToPrompt, askId } from '../ask-prompt.mjs';
import {
  inboxState, liveDiffNow, inboxAsks, answerAsk, followBrowserSignin,
} from '../inbox';
import { hideLivePillWhileMounted } from '../live-pill';
import {
  duty, watchInterruptDuty, setInterruptDuty, DUTY_LOCAL_NOTE,
} from '../home/interrupt-duty';
import { NarrowMixin } from '../design/narrow';
import { CHANNEL, LIVE_NOTE_EVENT, liveNoteNow } from '../channel'; // ── theme ── the live note on "Dev Live"
import LiveMenu from '../components/LiveMenu.vue';
import HookFailureBar from '../components/HookFailureBar.vue';
import HooksSwitchRow from '../components/HooksSwitchRow.vue';
import WhatsNewSheet from '../components/tour/WhatsNewSheet.vue';
import { unplayedWhatsNew, whatsNewShown, workbenchMenuLabel } from '../whats-new.mjs';
import { playedTours, syncPlayedTours } from '../tour-play';
import { releaseNotice } from '../release-notice';
import { LIVE_FEED_EVERY_MS } from '../live-feed.mjs';
import LiveTourRow from '../components/LiveTourRow.vue';
import WorkbenchCards from '../components/assistant/WorkbenchCards.vue';
import { switcherPulses, SWITCHER_SEEN_MS } from '../live-differs.mjs';
import {
  AppShell, Box, ChatMark, Divider, Row, Spacer, Stack, UiBanner, UiBrandButton, UiButton, UiCode, UiIcon, UiIconButton, UiImage, UiLink, UiMenuItem, UiPopover, UiSwitch, UiBarPill, UiText, UiToast,
  closeDialogs, dismissLayers,
} from '../ui';
import { createWorkspaceAsk, closeCreateWorkspace } from '../create-workspace';
import { promptForSecret } from '../secret-prompt';
import { probeDevApiHealth, checkAccess, currentOwner, readMe, meNow, OUR_VERSION } from '../api';
import { accessLookDue, serviceAway } from '../service-away.mjs';
import { subscribeNow } from '../now';
import { notesKept } from '../strata/note-saving.mjs';
import { installState, markNoAccess } from '../install-state';
import { setupHeld, whenSetupReleased } from '../setup-hold.mjs';
import { whenAdminKnown } from '../install-gate';
import { removalState } from '../install-remove';
import { gateView } from '../gate-view.mjs';
import { watch as watchApi } from '../events';
import { VPN_PATH } from '../vpn';
import { socketsWork, rancherOwnAddress } from '../sockets';
import {
  DEV_PRODUCT, BLANK_CLUSTER, HOME_ROUTE,
} from '../config/constants';
import { resolveWorkbenchMenu } from '../hooks/nav-surface.mjs';
import { resolvePageOverride } from '../hooks/page-lookup.mjs';
import {
  hooksState, startHooksLoader, resolveActivePageHook, markHookFailuresSeen, toggleHooksInTab,
} from '../hooks/loader';
import { hooksSwitchView } from '../hooks/ui-state.mjs';

export default {
  name: 'DevShell',

  components: {
    WindowManager, ActionMenu, PromptRemove, ModalManager, GrowlManager, DevSidebar, DevDestinations, UsageMeters, GlobalConversations, MachineNotice, VpnLogin, GithubSignin, SessionSigninModal, CreateWorkspaceModal, ConnectSheet, AgentSignin, VersionSheets, RoomSheet, RoomSign, InboxBell, ChatMark, ClusterSetup, AccessGate, LiveMenu, HookFailureBar, HooksSwitchRow, WhatsNewSheet, LiveTourRow, WorkbenchCards, AppShell, Box, Divider, Row, Spacer, Stack, UiBanner, UiBrandButton, UiButton, UiCode, UiIcon, UiIconButton, UiImage, UiLink, UiMenuItem, UiPopover, UiSwitch, UiBarPill, UiText, UiToast
  },

  mixins: [NarrowMixin],

  data() {
    return {
      drawer: false, menu: false, socketsBlocked: false, ownAddress: '', drawerLive,
      /** The no-access state's words, the panel's own (me-record.mjs), so the two cannot drift apart. */
      /** Workbench's service not answering ('restarting', then 'silent'), and a read of it asked for by hand. */
      away:           '',
      asking:         false,
      /** What's new (components/tour/WhatsNewSheet.vue): the tours of this version and, for an admin, of Live. */
      toursOpen: false,
      /** Status/error note emitted by the inlined LiveTourRow, shown beneath the Live switch. */
      liveTourNote:  null,
      /** The Rancher's tours (GET /tours) and the ones this browser has played: What's new pulses for one not played yet. */
      tours:          [],
      playedTours,
      /** The workbench mark (assets/workbench-mark.svg), the anvil and the horns in their two blues, for the switcher and its menu. */
      workbenchMark: require('../assets/workbench-mark.svg'),
      /** The one ask open over this page (connect.ts): GitHub, an integration, the first fix's confirmation. */
      connectAsk:     askState,
      /** Claude Code's sign-in, asked over this page (agent-signin.ts): by a Sign in, or by an action starting an agent. */
      signinAsk,
      stopSetupHost:  null,
      stopSetup:      null,
      /** The setup status, so the admin-only APIService banner can read the health document. */
      setup:          null,
      owner:          '',
      /** Whether this tab can be seen: an ask is prompted for in a tab the person is looking at. */
      visible:        typeof document === 'undefined' || document.visibilityState === 'visible',
      /** This person's remembered answers (answered.ts): what has been asked, dismissed or put off. */
      answered:       answeredState,
      /** The inbox (inbox.ts): its prompt requests, and whether live differs from stable. */
      inbox:          inboxState,
      /** This tab runs the live build: the switcher reads "Dev Live", and the floating pill is taken out. */
      liveTab:        CHANNEL === 'live',
      /**
       * The live difference the person has seen in the Dev menu (live-differs.mjs `fp`), kept in this browser under
       * `dev-switcher-seen.<owner>`: null until it is read, and the switcher does not pulse before then.
       */
      switcherSeen:   null,
      // ── theme ── a newer build waiting or a failed one, said on the "Dev Live" label (channel.ts noteOnBadge)
      liveNote:       liveNoteNow(),
      stopPill:       null,
      /** Interrupt duty, the person's Dev-wide state (home/interrupt-duty.ts): the menu sets it, the bar says it. */
      duty,
      dutyNote:       DUTY_LOCAL_NOTE,
      /**
       * Whether the SUSE lab connections are shown (Settings' switch, else whether one is connected): interrupt duty
       * only brings SUSE's Jira bugs into Next up, so its switch and its pill are drawn only then (the fresh-install
       * loop's P4: a new Rancher's menu offered a switch that changed nothing it could see).
       */
      labShown:       false,
      settings:       settingsSource,
      stopDuty:       null,
      /** The VPN and shared-browser sign-in prompts this tab claimed for the newest ask (one tab, once). */
      vpnOpen:        false,
      signinOpen:     false,
      install:        installState,
      removal:        removalState,
      healthTimer:    null,
      /**
       * The terminal drawer's conversations, open over the page (GlobalConversations).
       *
       * Not closed by any route change the way the drawer is: closing the list's own history entry
       * is a popstate, which vue-router reports as one, and that would close the list from under
       * the conversation that was open over it. A move to another page closes it (closeListOnNavigation).
       */
      // Open again after a reload of this tab, if it was open (page-memory.mjs).
      conversations: readKept('conversations-open', 'session') === '1',
      conversationsResume: false,
      /** dev-api's /vpn, watched on every page: whether something is waiting for a VPN login. */
      vpn:           null,
      /** dev-api's /github/signin, watched on every page: whether something is waiting for the shared browser's GitHub sign-in. */
      githubSignin:  null,
      stopVpn:       null,
      /** Create Workspace, opened from anywhere by openCreateWorkspace (create-workspace.ts). */
      createAsk:     createWorkspaceAsk,
      /** Reactive Live Hooks runtime state (hooks/loader.ts). */
      hooksState,
      stopHooks:          null,
      stopSetupHold:      null,
      hookPreviousTitle:  '',
      hookAppliedTitle:   '',
      stopHookTitleGuard: null,
      stopListOnMove:     null,
    };
  },

  computed: {
    /** The Assistant button's badge (assistant.ts, assistant-feed.mjs): red with an agent asking, amber with someone waiting. */
    assistantBadge() {
      return assistantView().badge;
    },

    /** The newest thing waiting for a VPN login, if the tunnel is down (administrators only until F22.4). */
    vpnLatestAsk() {
      if (this.install.admin !== true || this.vpn?.adminOnly) {
        return '';
      }
      const asks = this.vpn && this.vpn.phase !== 'connected' ? this.vpn.asks || [] : [];

      return asks.length ? asks[asks.length - 1].at : '';
    },

    /** The newest thing waiting for the shared browser to be signed in to GitHub, while it is not. */
    githubLatestAsk() {
      const asks = this.githubSignin && !this.githubSignin.signedIn ? this.githubSignin.asks || [] : [];

      return asks.length ? asks[asks.length - 1].at : '';
    },

    /** The VPN prompt: claimed by this tab for the newest ask, or asked for from the inbox. */
    vpnPrompt() {
      return this.vpnOpen || this.inbox.forced === 'vpn';
    },

    /** The shared browser's sign-in prompt, the same way. */
    githubPrompt() {
      return this.signinOpen || this.inbox.forced === 'github-signin';
    },

    /** Who is signed in, the way the shell's own header reads it. */
    principal() {
      return this.$store.getters['rancher/byId']('principal', this.$store.getters['auth/principalId']) || {};
    },

    /** This product's own home, for the wordmark to lead back to. */
    // ── My Work landing: pages/Home.vue decides where Dev opens ──
    homeTo() {
      return { name: HOME_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },
    // ── end My Work landing ──

    /**
     * Dev cannot be used on this page yet: an administrator has not said "Set up now", it is being set
     * up and its API does not answer, or (for anyone else) it is not set up, they have no access, or it
     * is down. ClusterSetup says which, instead of the page.
     */
    /**
     * Whether live has something the installed release does not, for an administrator (the Live section is
     * theirs, decision 5): from /live, which their tab follows anyway, against the release Rancher installed.
     */
    liveDiff() {
      return liveDiffNow();
    },

    /**
     * The slow pulse (nextup-cards-v3.md §4.2): in an admin's stable tab while live differs in a way the person has not
     * seen in the Dev menu, and the menu is closed. It stops in live tabs, where you already are, and never shows for
     * non-admins (F43, design §7.1).
     */
    pulse() {
      return this.install.admin === true && this.switcherSeen !== null && switcherPulses(this.liveDiff, { liveTab: this.liveTab, seenFp: this.switcherSeen, menuOpen: this.menu });
    },

    /**
     * The Workbench menu button pulses for any of three things not seen yet, each by its own rule: Live's above, What's
     * new's tour not played in this browser, in any tab, until it is played (whatsNewPulse), and a hook failing or a
     * load that hung, until the menu (a phone's drawer) is opened, since the bar has no hooks pill to say it (hooksRow).
     */
    brandPulse() {
      return this.pulse || this.whatsNewPulse || Boolean(this.hooksRow?.pulse);
    },

    /** The switcher's accessible name: what it is, which build, and why it pulses, saying every reason that applies. */
    switcherLabel() {
      const label = workbenchMenuLabel({ liveTab: this.liveTab, liveWhy: this.pulse ? this.liveDiff.why : '', whatsNew: this.whatsNewPulse });

      return this.hooksRow?.pulse ? `${ (label || 'Workbench menu').replace(/\.+$/, '') }. ${ this.hooksRow.why }` : label;
    },

    /** The installed version has a tour that plays in this tab (whats-new.mjs): What's new is in the menu only then (lap 6's T3). */
    whatsNewShown() {
      return whatsNewShown(this.tours, { installed: releaseNotice.installed || OUR_VERSION, channel: CHANNEL });
    },

    /** The installed version has a tour this browser has not played (whats-new.mjs): What's new pulses until it is. */
    whatsNewPulse() {
      return this.whatsNewShown && !!unplayedWhatsNew(this.tours, { installed: releaseNotice.installed || OUR_VERSION, played: this.playedTours.ids });
    },

    /** What's new's accessible name while it pulses, which says why; otherwise its own words. */
    whatsNewLabel() {
      return this.whatsNewPulse ? 'What\'s new. New: a tour of this version you have not played yet' : undefined;
    },

    switcherSeenKey() {
      return `dev-switcher-seen.${ this.owner || 'anyone' }`;
    },

    /** The ask to prompt for in this tab, if any (ask-prompt.mjs has the rules: once, one visible tab, not put off). */
    pendingAsk() {
      if (!this.answered.ready || !this.setup?.checked) {
        return null;
      }

      return askToPrompt(inboxAsks(), {
        visible: this.visible, steps: this.setup.steps, answered: (key) => !!this.answered.map[key],
      });
    },

    /** The newest VPN or sign-in ask this tab may prompt for: seen, and not prompted for in any tab before. */
    pendingVpn() {
      const at = this.vpnLatestAsk;

      return at && this.visible && this.answered.ready && !this.answered.map[`ask:vpn:${ at }`] ? at : '';
    },

    pendingSignin() {
      const at = this.githubLatestAsk;

      return at && this.visible && this.answered.ready && !this.answered.map[`ask:github-signin:${ at }`] ? at : '';
    },

    /**
     * What the gate draws in place of the pages, '' for none (gate-view.mjs, ClusterSetup's rule too). P2: while setup
     * this page started (or follows) is under way, its "Dev is installed." card until Continue, and a removal and its end
     * screen (install-remove.ts). Multi-user P2.13: while the person waits on Finish. R4-M1: no access, and a page that is
     * not an administrator's until dev-api says whether it may open Workbench.
     */
    gate() {
      return gateView({
        preview: this.setupPreview, noAccess: this.install.noAccess, phase: this.install.phase, admin: this.install.admin, checked: this.install.checked, readyCard: this.install.readyCard, setupStartedAt: this.install.setupStartedAt, setupDoneAt: this.install.setupDoneAt, removalActive: this.removal.active, removalDone: this.removal.done,
      });
    },

    /** The Assistant, or a phone's conversations, open beside a removal, whose first rows delete the agents it would ask. */
    assistantOverRemoval() {
      return this.removal.active && (this.drawerLive.open || this.conversations);
    },

    /** The gate holds the page exactly when it has something to draw, so it is never blank (N=21). */
    blockingSetup() {
      return this.gate !== '';
    },

    /** `?setup-gate=` draws the gate in one of its states for a visual check ('1' is the progress card), and changes nothing else. */
    setupPreview() {
      const asked = String(this.$route?.query?.['setup-gate'] || '');

      return asked === '1' ? 'progress' : asked;
    },

    host() {
      return window.location.host;
    },

    /** The Workbench menu entries for this person, resolved through the data-driven nav surface. */
    workbenchMenuEntries() {
      void this.hooksState.versionBump;

      return resolveWorkbenchMenu({
        admin:         this.install.admin === true,
        whatsNewShown: this.whatsNewShown,
        labShown:      this.labShown,
        loginName:     this.principal?.loginName || '',
      });
    },

    /** Whether the Live tour entry is enabled in the Workbench menu (inlined on the Live switch row). */
    liveTourInMenu() {
      return this.workbenchMenuEntries.some((entry) => entry.kind === 'tour');
    },

    /** The first footer-section menu entry id, so the Divider sits in the exact stock spot. */
    firstFooterMenuId() {
      const first = this.workbenchMenuEntries.find((entry) => entry.section === 'footer');

      return first ? first.id : '';
    },

    /** Active page hook match and failure/original status for the current route. */
    activePageHook() {
      return resolveActivePageHook(this.$route?.path || '');
    },

    /** Under the duty switch, read with it: that this browser's copy is what is on, and a failure to save it. */
    dutyDescription() {
      return [
        this.duty.local && { text: this.dutyNote, tone: 'muted' },
        this.duty.error && { text: this.duty.error, tone: 'error' },
      ].filter(Boolean);
    },

    /** The Hooks switch, under Live in the menu and in a phone's drawer (hooks/ui-state.mjs has its rules); null for none. */
    hooksRow() {
      return hooksSwitchView(this.hooksState, this.activePageHook.hook ? this.activePageHook : null, { admin: this.install.admin === true });
    },

    /** Active page-hook override for the current route, or null for the stock `<RouterView>`. */
    pageOverride() {
      void this.hooksState.versionBump;
      if (this.activePageHook.showingOriginal) {
        return null;
      }

      return resolvePageOverride(this.$route?.path || '');
    },

    /** Document title for an active custom page hook (`P-10`), empty for stock pages or when showing original. */
    activePageHookTitle() {
      if (!this.pageOverride) {
        return '';
      }
      const title = String(this.pageOverride.title || this.activePageHook?.hook?.title || '').trim();

      return title ? `${ title } · Workbench` : '';
    },
  },

  watch: {
    menu(open) {
      this.menuShown(open);
    },

    /** A phone's Workbench menu is in its drawer. */
    drawer(open) {
      this.drawerMoved(open);
      this.menuShown(open);
    },

    /** Closed as the removal starts, and again if its keys open it after (R19). */
    assistantOverRemoval: {
      immediate: true,
      handler(over) {
        if (!over) {
          return;
        }
        this.conversations = false;
        if (this.drawerLive.open) {
          toggleAgentPanel();
        }
      },
    },

    /** The cluster's settings read again with a change, which may be the SUSE lab switch. */
    'settings.version'() {
      this.readLab();
    },

    /** The conversation list, kept open across a reload of this tab (page-memory.mjs). */
    conversations(open) {
      writeKept('conversations-open', open ? '1' : '', 'session');
    },

    // A drawer that stayed open over the page it just opened would have to be closed by hand
    // every time, which is the whole of what makes a phone nav annoying. Ignore same-URL
    // popstate ticks (e.g. closing a ConversationModal's history entry as the drawer opens).
    $route(next, prev) {
      if (!prev || next?.fullPath !== prev?.fullPath) {
        this.drawer = false;
        this.menu = false;
      }
      this.checkQuickSetup();
      this.syncHookDocumentTitle(this.activePageHookTitle);
    },

    activePageHookTitle(next, prev) {
      this.syncHookDocumentTitle(next, prev);
    },

    /**
     * Something needed an integration this person has not connected: ask now, once, in one tab. The ask is
     * marked answered with this tab's token before the prompt opens, and the prompt opens only if this
     * tab's mark is still the one stored a moment later: of two tabs seen at once, the last to write wins.
     */
    async pendingAsk(ask) {
      if (!ask || this.connectAsk.open) {
        return;
      }
      if (await this.claim(`ask:${ askId(ask) }`)) {
        void answerAsk(ask.service, ask.reason);
      }
    },

    /** The VPN login asked for: prompted once, in one visible tab, the way an integration's ask is (pendingAsk). */
    async pendingVpn(at) {
      if (at && await this.claim(`ask:vpn:${ at }`)) {
        this.vpnOpen = true;
      }
    },

    async pendingSignin(at) {
      if (at && await this.claim(`ask:github-signin:${ at }`)) {
        this.signinOpen = true;
      }
    },
  },

  async mounted() {
    // A phone's history first, for everybody, before anything is awaited: ☰ is drawn, and pressed, before the answers
    // below come in (a page still loading on a slow phone). A nav opened before its history had started put no entry
    // in, so the Back that closed it left Workbench (2026-12-18), and a page that never got past them (not an
    // administrator) never started it at all. The dialogs count navigations from the start, and step off an entry a
    // reload came back on (dialog-history.mjs).
    this.startDrawerHistory();
    dialogHistoryStart(this.$router);
    // Someone who is not an administrator may have no road to Workbench (design review R4-M1): their page waits for
    // dev-api's answer (the gate's checking state) and, refused, starts nothing, so nothing is read after that answer.
    // An administrator's starts at once, as before.
    const admin = await whenAdminKnown().catch(() => true);

    if (!admin && !this.install.checked) {
      await probeDevApiHealth();
    }
    if (this.install.noAccess || this.unmounted) {
      return;
    }
    this.startForEveryone();
    if (admin) {
      this.startForAdministrator();
    }
    this.startOwn(admin);
    this.checkQuickSetup();
  },

  beforeUnmount() {
    // A mount still waiting on the access answer starts nothing once the page is gone.
    this.unmounted = true;
    clearTimeout(this.switcherSeenTimer);
    window.removeEventListener('storage', this.onSwitcherSeen);
    window.removeEventListener('dev:open-conversations', this.showConversations);
    this.stopSetupHost?.();
    this.stopDaily?.();
    this.stopSetup?.();
    this.stopPill?.();
    window.removeEventListener(LIVE_NOTE_EVENT, this.onLiveNote); // ── theme ──
    this.stopDuty?.();
    document.removeEventListener('visibilitychange', this.onVisibility);
    clearInterval(this.healthTimer);
    this.stopVpn?.();
    this.stopGithubSignin?.();
    this.stopTours?.();
    this.stopSetupHold?.();
    this.stopHooks?.();
    this.stopHookTitleGuard?.();
    this.stopHookTitleGuard = null;
    this.stopListOnMove?.();
    this.stopAway?.();
    if (typeof document !== 'undefined' && this.hookPreviousTitle && this.hookAppliedTitle && document.title === this.hookAppliedTitle) {
      document.title = this.hookPreviousTitle;
    }
    this.hookPreviousTitle = '';
    this.hookAppliedTitle = '';
    document.removeEventListener('keydown', this.onKey);
    this.stopDrawerHistory();
  },

  methods: {
    /**
     * What the pages need whoever is on them: somewhere for a sign-in or a credential asked for to be drawn (without it
     * every ask answers no, with nothing said), Escape, and the conversations list going as the page under it does.
     */
    startForEveryone() {
      this.stopSetupHost = registerAskHost();
      document.addEventListener('visibilitychange', this.onVisibility);
      document.addEventListener('keydown', this.onKey);
      window.addEventListener('dev:open-conversations', this.showConversations);
      this.stopListOnMove = this.closeListOnNavigation();
      this.stopAway = subscribeNow(5000, (now) => {
        this.away = serviceAway(now);
        this.lookAtAccess(now);
      });
      // A note's last words from a tab that closed before they were saved go from the next page, whichever it is.
      if (notesKept()) {
        import('../strata/stores').then(({ sendKept }) => sendKept()).catch(() => undefined);
      }
    },

    /** What only an administrator has: the Live build beside the release, and a page that waits on their own setup. */
    startForAdministrator() {
      if (this.liveTab) {
        this.stopPill = hideLivePillWhileMounted();
        // ── theme ── the live note follows the badge's
        this.onLiveNote = (e) => {
          this.liveNote = String(e?.detail || '');
        };
        window.addEventListener(LIVE_NOTE_EVENT, this.onLiveNote);
      }
      // Seen in another tab of this browser is seen here too.
      this.onSwitcherSeen = (event) => {
        if (event.key === `dev-extension.${ this.switcherSeenKey }`) {
          this.switcherSeen = readKept(this.switcherSeenKey);
        }
      };
      window.addEventListener('storage', this.onSwitcherSeen);
      let ticks = 0;

      this.healthTimer = setInterval(() => {
        ticks++;
        // A page told Dev is not answering asks every half minute rather than every five seconds: it lifts only
        // when an administrator fixes the services, which takes longer than that.
        const waitingOnAdmin = this.install.phase === 'needs-admin';

        // No access is an end (R4-M1): nothing is asked again.
        if (this.install.noAccess) {
          return;
        }

        // Do not probe dev-api while waiting for Cluster Setup consent or before setup services are ready.
        if (setupHeld() || this.install.phase === 'needs-consent') {
          return;
        }

        // And while a set-up cluster's dev-api has not answered this load (a slow link): the page draws from what it has,
        // and finds the service again within seconds of it answering.
        const unanswered = this.install.setUp && this.install.checked && !this.install.devApiReachable;

        if ((this.blockingSetup && (!waitingOnAdmin || ticks % 6 === 0)) || unanswered || this.install.phase === 'upgrading' || this.install.phase === 'degraded') {
          probeDevApiHealth();
        }
      }, 5000);
    },

    /**
     * What dev-api answers each person for themselves, on every page (V82): what waits on them, their agents' browser's
     * sign-in, their Assistant, hooks, tours and saved tokens. An administrator's page has the shared VPN too.
     */
    startOwn(admin) {
      // Hold dev-api pollers, hub watches, and hooks loader until Cluster Setup is ready so pre-setup and setup screens
      // do not fire 404/401/WS storms.
      this.stopSetupHold = whenSetupReleased(async() => {
        if (this.unmounted) {
          return;
        }
        // The Assistant's feed, for the header's badge on every Workbench page (spec step 2a).
        followAssistant();
        // The saved credentials checked once a day, on a person's visit (onboarding P3, section 7): never on an automated load.
        this.stopDaily = pageVisit().onVisit(() => {
          dailyCheck().catch(() => undefined);
          renewRancherToken().catch(() => undefined);
        });
        loadAnswered();
        void syncPlayedTours();
        this.stopDuty = watchInterruptDuty(() => undefined);
        this.readLab();
        this.startHooksForSession();
        this.stopSetup = watchSetupStatus((s) => {
          this.setup = s;
        });
        if (admin) {
          this.stopVpn = watchApi(VPN_PATH, (value) => {
            this.vpn = value || null;
          }, { every: 5000 });
        }
        this.stopTours = watchApi('/tours', (list) => {
          this.tours = Array.isArray(list) ? list : [];
        }, { every: LIVE_FEED_EVERY_MS });
        this.stopGithubSignin = followBrowserSignin((value) => {
          this.githubSignin = value || null;
          if (value?.signedIn) {
            notifyGithubSigninDone();
          }
        });
        // One probe, so a page whose websockets cannot connect says so once instead of leaving
        // every terminal dead and the console full of the same line. See sockets.ts.
        if (await socketsWork() === 'blocked') {
          this.socketsBlocked = true;
          this.ownAddress = await rancherOwnAddress(this.$store);
        }
        if (!this.unmounted && !this.install.checked) {
          await probeDevApiHealth();
        }
      });
    },

    /**
     * Access removed while the page is open: the gate says so in place of pages that are refused everything. Only the
     * person's own record saying it was removed does that, never a refusal by itself, which may be one route's.
     */
    async lookAtAccess(now) {
      if (this.install.noAccess || !this.visible || !accessLookDue(now)) {
        return;
      }
      const { allowed, removed } = await checkAccess();

      if (allowed === false && removed === true) {
        this.install.accessRemoved = true;
        markNoAccess();
      }
    },

    /** One read now; the line goes when it is answered. */
    async askAgain() {
      this.asking = true;
      await readMe(true).catch(() => null);
      this.away = serviceAway();
      this.asking = false;
    },

    /**
     * A move to another page closes the conversations list over this one (W1: an app link pressed in an answer), or the
     * person sees nothing change. Rancher's blank template keys its router-view on the path, so the page is drawn by a
     * new shell, which reads the list's kept mark as it is made: the mark goes here, as the move is made and before the
     * new shell is. A move that keeps the page (the list's own history entries going, a query) keeps the list. Its
     * conversation stays kept (`conversations-chat`), so the Assistant button opens it again where it was.
     */
    closeListOnNavigation() {
      return this.$router.afterEach((to, from, failure) => {
        if (!failure && to?.path !== from?.path) {
          writeKept('conversations-open', '', 'session');
          this.conversations = false;
        }
      });
    },

    /** The person's hooks, and what else is kept under their name; nobody's name (''), when it cannot be read. */
    startHooksForSession() {
      currentOwner().catch(() => '').then((owner) => {
        this.owner = owner;
        if (!this.unmounted && !this.stopHooks) {
          this.stopHooks = startHooksLoader({ owner, admin: this.install.admin === true });
        }
        this.switcherSeen = readKept(this.switcherSeenKey);
      });
      this.syncHookDocumentTitle(this.activePageHookTitle);
      if (!this.stopHookTitleGuard && typeof this.$router?.afterEach === 'function') {
        this.stopHookTitleGuard = this.$router.afterEach(() => {
          this.syncHookDocumentTitle(this.activePageHookTitle);
        });
      }
    },

    /** Ask Dev: on desktop toggles the agent panel; on mobile toggles conversations (resuming the last chat). */
    askDev() {
      if (this.narrow) {
        this.drawer = false;
        if (this.conversations) {
          this.conversations = false;
          this.conversationsResume = false;
        } else {
          this.conversationsResume = true;
          this.conversations = true;
        }

        return;
      }
      toggleAgentPanel();
    },

    closeCreate() {
      closeCreateWorkspace();
    },

    /**
     * Only what the address asks for. Nothing opens by itself on a first visit (the person's decision):
     * a credential is asked for when something that needs it is used (setup-status.ts, requireSetup), and
     * Settings → Connections is where the rest is. `?setup=1` opens the GitHub ask, which
     * e2e/specs/09-first-run.mjs renders, and `?prompt-secret=<id>` one connection's ask (its id only, never a value).
     */
    checkQuickSetup() {
      const q = this.$route?.query || {};

      if (q['prompt-secret']) {
        void promptForSecret(String(q['prompt-secret']));

        return;
      }
      if (q.setup === '1' && !this.connectAsk.open) {
        void askFor('github');
      }
    },

    /**
     * Claim an ask for this tab: marked answered with this tab's token, and this tab's only if its mark is still the
     * one stored a moment later. Of two tabs seen at once, the last to write wins, and no tab asks again after a reload.
     */
    async claim(key) {
      const mine = `${ Date.now() }-${ Math.random().toString(36).slice(2, 8) }`;

      markAnswered(key, mine);
      await new Promise((resolve) => setTimeout(resolve, 250));

      return answeredStored()[key]?.fp === mine;
    },

    closeVpn() {
      this.vpnOpen = false;
      if (this.inbox.forced === 'vpn') {
        this.inbox.forced = '';
      }
    },

    closeSignin() {
      this.signinOpen = false;
      if (this.inbox.forced === 'github-signin') {
        this.inbox.forced = '';
      }
    },

    /** The menu's switch: the one place interrupt duty is set. The menu stays open and focus stays on the switch. */
    async toggleDuty(on) {
      await setInterruptDuty(on).catch(() => undefined);
    },

    /** Whether the SUSE lab connections are shown, for interrupt duty's switch and pill. Reads only. */
    readLab() {
      suseLabShown().then((on) => {
        this.labShown = on;
      }).catch(() => undefined);
    },

    /**
     * The Workbench menu opened or shut, on either screen: open 800ms (the inbox's delay, so a stray press is not
     * "seen"), it has shown what its button pulsed for.
     */
    menuShown(open) {
      clearTimeout(this.switcherSeenTimer);
      if (!open) {
        return;
      }
      this.readLab();
      markHookFailuresSeen();
      this.switcherSeenTimer = this.liveTab ? null : setTimeout(() => {
        const fp = this.liveDiff.differs ? this.liveDiff.fp : '';

        if (fp && fp !== this.switcherSeen) {
          this.switcherSeen = fp;
          writeKept(this.switcherSeenKey, fp);
        }
      }, SWITCHER_SEEN_MS);
    },

    /** The Hooks row's failing hooks: Tools, at Hooks, where each one's failure is. */
    openHooksTools() {
      markHookFailuresSeen();
      this.$router?.push?.({ path: `/${ DEV_PRODUCT }/c/${ BLANK_CLUSTER }/tools`, hash: '#hooks' });
    },

    /** Keep `document.title` aligned with an active custom page hook (`P-10`), restoring when leaving. */
    syncHookDocumentTitle(nextTitle = this.activePageHookTitle) {
      if (typeof document === 'undefined' || this.unmounted) {
        return;
      }
      if (nextTitle) {
        if (!this.hookPreviousTitle) {
          const current = String(document.title || '').trim();

          this.hookPreviousTitle = current && current !== nextTitle && !current.endsWith(' · Workbench') ? current : 'Rancher';
        }
        this.hookAppliedTitle = nextTitle;
        document.title = nextTitle;
        this.$nextTick(() => {
          if (!this.unmounted && this.activePageHookTitle === nextTitle && document.title !== nextTitle) {
            document.title = nextTitle;
          }
        });
      } else if (this.hookPreviousTitle || this.hookAppliedTitle) {
        const restore = this.hookPreviousTitle || 'Rancher';
        const applied = this.hookAppliedTitle;

        this.hookPreviousTitle = '';
        this.hookAppliedTitle = '';
        if (applied && document.title === applied) {
          document.title = restore;
        }
      }
    },

    /** The bar's "On interrupt duty": open the menu with focus on its switch. */
    openDutyMenu() {
      this.menu = true;
      setTimeout(() => {
        const sw = Array.isArray(this.$refs.dutySwitch) ? this.$refs.dutySwitch[0] : this.$refs.dutySwitch;

        sw?.focus?.();
      }, 60);
    },

    onVisibility() {
      this.visible = document.visibilityState === 'visible';
    },

    /** The drawer goes as the list comes: it is a nav entry, and a nav entry leaves the drawer. */
    openConversations() {
      this.drawer = false;
      this.conversationsResume = false;
      this.conversations = true;
    },

    /** Asked for by the bell ("Read them"): where the conversations that ended with a share are listed, on either size. */
    showConversations() {
      if (this.narrow) {
        this.openConversations();
      } else {
        void openAssistant();
      }
    },

    /** The Hooks switch, in the menu or a phone's drawer: hooks on or off in this tab. */
    toggleHooks(on) {
      void toggleHooksInTab(Boolean(on)).catch(() => undefined);
    },

    /**
     * Toggle the mobile nav drawer. It opens on the press whatever is up, drawn over it (AppShell), because the nav shows
     * no matter what else is open (the person, 2026-12-17). Its history entry goes in first, on the press, before
     * anything else moves or is awaited (openDrawer): the nav is never up without it, so the Back that closes it never
     * leaves Workbench. Its entry waited before for what ☰ closes, and a Back in the meantime went past Workbench's first
     * entry onto the Rancher login page a sign-in leaves under it, which read as being logged out (2026-12-18, a slow
     * phone). What closes without asking goes after: menus and sheets at once, then the dialogs, the top one first, each
     * through its host (closeDialogs, why 'menu'). One that would ask, or will not close (something typed, a busy ask),
     * stays up under the nav as it was, and so does everything under it. Then any open conversation: the list, which
     * takes its conversation with it; only a page's conversation still up once they are gone is closed after; then the
     * dialogs that were under a conversation. None of them goes back through history: only the nav takes its entry
     * (historyEntryOnlyOwn), so theirs are left under it, and stepped off when Back lands there.
     */
    toggleDrawer() {
      if (this.drawer) {
        this.drawer = false;
        // Its entry too, now: ☰☰ in one task leaves the watcher nothing changed to see.
        this.drawerEntry?.closed();

        return;
      }
      if (this.drawerEntry?.opening) {
        this.drawerEntry.cancel();

        return;
      }
      this.openDrawer();
      dismissLayers();
      const closing = closeDialogs();

      this.drawerClosing = (async() => {
        if (closing && !await closing) {
          return;
        }
        if (this.conversations) {
          this.conversations = false;
          await this.$nextTick();
        }
        closeConversationModal();
        await this.$nextTick();
        // Dialogs that were under a conversation (opened before it) are on top now.
        await closeDialogs();
      })();
    },

    /**
     * The nav, with its entry: both now, in the press's own task, or both once a Back already on its way at the press has
     * landed (a layer closed just before), which would take an entry pushed before then (drawer-history.mjs).
     */
    openDrawer() {
      const show = () => {
        this.drawer = true;
      };

      if (this.drawerEntry) {
        this.drawerEntry.open(show);
      } else {
        show();
      }
    },

    /** The phone's drawer keeps an entry in history while it is up, so Back closes it (drawer-history.mjs). */
    startDrawerHistory() {
      this.drawerEntry = drawerHistory({
        shut:   () => {
          this.drawer = false;
        },
        narrow: () => this.narrow,
        router: this.$router,
      });
      window.addEventListener('popstate', this.drawerEntry.onPop);
      // A reload with the drawer up comes back on its entry: off it once the router is up, so Back leaves the page.
      Promise.resolve(this.$router?.isReady?.()).catch(() => undefined).then(() => setTimeout(() => this.drawerEntry?.stepOff(), 0));
    },

    stopDrawerHistory() {
      if (this.drawerEntry) {
        window.removeEventListener('popstate', this.drawerEntry.onPop);
        this.drawerEntry.off();
        this.drawerEntry = null;
      }
    },

    /** A page picked in the drawer: it closes, and its entry waits for that page from the press (drawer-history.mjs). */
    onNavigate() {
      this.drawerEntry?.routing();
      this.drawer = false;
    },

    /**
     * The drawer closed, any way: its history entry comes out with it, and so does a menu or sheet a row of it opened,
     * which would stay over the page with that row out of sight. Its entry went in as it opened (openDrawer).
     */
    drawerMoved(open) {
      if (!open) {
        this.drawerEntry?.closed();
        dismissLayers();
      }
    },

    /** Escape shuts the phone's drawer, or drops one still opening. The wordmark menu is a DevPopover, which shuts itself. */
    onKey(event) {
      if (event.key === 'Escape') {
        this.drawerEntry?.cancel();
        this.drawer = false;
      }
    },

    /**
     * Access gate poll succeeded: lift the gate, re-probe dev-api, and start what the mount left when it was refused. GET
     * /me is asked again first: the refusal the page's load was told is all the probe would read (V58). While it still
     * refuses, the gate stays, and asks again in its own time.
     */
    async onAccessGranted() {
      await readMe(true).catch(() => null);
      if (!meNow.record && !meNow.finish) {
        return;
      }
      this.install.noAccess = false;
      this.install.accessRemoved = false;
      probeDevApiHealth();
      if (!this.stopSetupHost) {
        this.startForEveryone();
        this.startOwn(this.install.admin === true);
      }
    },

    /** Back to Rancher: its home page, which is where its own nav starts. */
    toRancher() {
      window.location.href = '/dashboard/home';
    },
  },
};
</script>

<template>
  <AppShell
    :bare="blockingSetup"
    :drawer-open="drawer"
    @close-drawer="drawer = false"
  >
    <!-- A phone's Workbench menu: it breathes as the desktop's button does, for the same things (brandPulse). -->
    <template #mobile-toggle>
      <UiIconButton
        :icon="drawer ? 'icon-close' : 'icon-menu'"
        size="bar"
        :pulse="brandPulse && !drawer"
        :aria-label="brandPulse ? switcherLabel : 'Workbench\'s pages'"
        :aria-expanded="drawer ? 'true' : 'false'"
        data-testid="dev-drawer-toggle"
        data-dismisses-layers
        @click="toggleDrawer"
      />
    </template>

    <template #header>
      <Row
        gap="3"
        align="center"
        fill
      >
        <!--
          The wordmark is the menu.

          "Dev" with a chevron opens a dropdown, and the way back to Rancher lives in it - a
          product that has replaced Rancher's own top nav with its own has to give that back
          somewhere obvious, and the product's own name is where a person looks first. The
          previous control was a bare ... at the far right, which is where a person looks last.
        -->
        <Box ref="brandWrap">
          <!--
            "Dev Live" in a live tab, in the live colour, in place of the floating Live pill (the person,
            2026-11-27). The slow pulse is for Live in a stable tab while live differs, and for What's new in any tab
            while its tour is not played here.
          -->
          <UiBrandButton
            label="workbench"
            :parts="['work', 'bench']"
            sub="rancher dev"
            brand
            :live="liveTab"
            :live-note="liveNote"
            :open="!narrow && menu"
            :show-chevron="!narrow"
            :pulse="!narrow && brandPulse"
            :aria-label="switcherLabel"
            data-testid="dev-menu-toggle"
            @click="narrow ? $router.push(homeTo) : (menu = !menu)"
          >
            <template #icon>
              <UiImage
                :src="workbenchMark"
                alt=""
              />
            </template>
          </UiBrandButton>
          <UiPopover
            v-if="!narrow"
            align="start"
            data-testid="dev-menu"
            :open="menu"
            :anchor="$refs.brandWrap?.$el || $refs.brandWrap"
            @close="menu = false"
          >
            <Box
              pad="2"
              max-width="300px"
            >
              <Stack gap="1">
                <template
                  v-for="entry in workbenchMenuEntries"
                  :key="entry.id"
                >
                  <!--
                    Hooks, the last of the main section: under Live for an admin, and for everyone, since hooks are each
                    person's. It is not one of the menu's entries, so no menu hook can move or hide the switch that turns
                    hooks off.
                  -->
                  <template v-if="entry.id === firstFooterMenuId">
                    <HooksSwitchRow
                      v-if="hooksRow"
                      :row="hooksRow"
                      :busy="hooksState.switching"
                      data-testid="dev-menu-hooks"
                      @toggle="toggleHooks"
                      @open="menu = false; openHooksTools()"
                    />
                    <Divider />
                  </template>
                  <UiMenuItem
                    v-if="entry.kind === 'home'"
                    :to="homeTo"
                    @click="menu = false"
                  >
                    <template #icon>
                      <UiImage
                        :src="workbenchMark"
                        alt=""
                        width="18px"
                      />
                    </template>
                    {{ entry.label }}
                  </UiMenuItem>
                  <UiMenuItem
                    v-else-if="entry.kind === 'whats-new'"
                    data-testid="dev-menu-tours"
                    :pulse="whatsNewPulse"
                    :aria-label="whatsNewLabel"
                    @click="menu = false; toursOpen = true"
                  >
                    <template #icon>
                      <UiIcon
                        :name="entry.icon || 'icon-star'"
                        size="xs"
                        tone="muted"
                      />
                    </template>
                    {{ entry.label }}
                  </UiMenuItem>
                  <!--
                    Interrupt duty: the person's Dev-wide state, set here and nowhere else (home/interrupt-duty.ts). Only
                    while the SUSE lab connections are shown, since all it does is bring SUSE's Jira bugs into Next up.
                  -->
                  <template v-else-if="entry.kind === 'interrupt-duty'">
                    <UiSwitch
                      ref="dutySwitch"
                      :label="entry.label"
                      :model-value="duty.on"
                      :busy="duty.saving"
                      :description="dutyDescription"
                      data-testid="dev-menu-duty"
                      @update:model-value="toggleDuty"
                    />
                  </template>
                  <!--
                    Live toggle, for an admin: switches this tab between Stable and Live. Hidden for non-admins.
                  -->
                  <LiveMenu
                    v-else-if="entry.kind === 'live'"
                    :live-diff="liveDiff"
                    :tour-note="liveTourNote"
                    @close="menu = false"
                  >
                    <template
                      v-if="liveTourInMenu"
                      #tour
                    >
                      <LiveTourRow
                        inline
                        :live-diff="liveDiff"
                        @note="liveTourNote = $event"
                        @close="menu = false"
                      />
                    </template>
                  </LiveMenu>
                  <UiMenuItem
                    v-else-if="entry.kind === 'back-to-rancher'"
                    data-testid="dev-back-to-rancher"
                    @click="toRancher"
                  >
                    <template #icon>
                      <UiIcon
                        :name="entry.icon || 'icon-longhorn'"
                        size="md"
                        tone="muted"
                      />
                    </template>
                    {{ entry.label }}
                  </UiMenuItem>
                </template>
              </Stack>
            </Box>
          </UiPopover>
        </Box>
        <!--
          Dev's pages, after the switcher: the sidebar's icon row, moved up when the workspaces left the navigation for
          a page of their own (2026-11-30). A phone keeps them in the drawer.
        -->
        <DevDestinations
          v-if="!narrow"
          @conversations="openConversations"
        />
        <!-- While on interrupt duty, said between the switcher and the bell; it opens the menu at its switch. -->
        <UiBarPill
          v-if="duty.on && labShown"
          icon="icon-user-check"
          label="On interrupt duty"
          hint="Interrupt duty is on. Opens the Workbench menu to turn it off."
          data-testid="dev-duty-indicator"
          @click="openDutyMenu"
        />
        <Spacer />
        <!--
          Conversations / Assistant button next to the notifications bell on both desktop and mobile.
          Desktop toggles the agent panel; mobile opens directly into the last-used conversation (1 tap in, 1 tap out).
        -->
        <UiIconButton
          size="bar"
          :aria-label="narrow ? (conversations ? 'Close conversations' : 'Conversations') : (assistantBadge.count ? `Assistant: ${ assistantBadge.count } for you` : 'Assistant')"
          :tone="narrow && conversations ? 'accent' : 'muted'"
          :hint="narrow ? (conversations ? 'Close conversations' : 'Open conversations') : 'Toggle the Assistant (Ctrl+Shift+`): ask what to work on, or talk to your agent'"
          :badge="narrow ? '' : (assistantBadge.count || '')"
          :badge-tone="assistantBadge.tone"
          :pulse="!narrow && assistantBadge.pulse"
          aria-keyshortcuts="Control+Shift+Backquote"
          :aria-expanded="(narrow ? conversations : drawerLive.open) ? 'true' : 'false'"
          :active="narrow ? conversations : drawerLive.open"
          data-testid="dev-ask"
          @click="askDev"
        >
          <ChatMark />
        </UiIconButton>
        <!-- The inbox, the last control on the right (the notifications spec, B2). -->
        <InboxBell />
      </Row>
    </template>

    <!--
      A phone's drawer only: Dev's pages and the meters. A desktop has no column; its pages are in the header and the
      workspaces are a page (WorkspacesPage.vue), while a quiet copy below runs what the column ran on every page.
    -->
    <template
      v-if="narrow"
      #nav
    >
      <DevSidebar
        mode="drawer"
        @conversations="openConversations"
        @navigate="onNavigate"
      >
        <template #drawer-extra>
          <Box
            pad="2"
            pad-inline="1"
            :shrink="false"
            data-testid="dev-drawer-modes"
          >
            <Stack gap="1">
              <Divider />
              <template
                v-for="entry in workbenchMenuEntries"
                :key="`drawer-${ entry.id }`"
              >
                <!-- The menu's Hooks switch, the same row in the same place. -->
                <template v-if="entry.id === firstFooterMenuId">
                  <HooksSwitchRow
                    v-if="hooksRow"
                    :row="hooksRow"
                    :busy="hooksState.switching"
                    data-testid="dev-drawer-hooks"
                    @toggle="toggleHooks"
                    @open="drawer = false; openHooksTools()"
                  />
                  <Divider />
                </template>
                <UiMenuItem
                  v-if="entry.kind === 'whats-new'"
                  data-testid="dev-menu-tours"
                  :pulse="whatsNewPulse"
                  :aria-label="whatsNewLabel"
                  @click="drawer = false; toursOpen = true"
                >
                  <template #icon>
                    <UiIcon
                      :name="entry.icon || 'icon-star'"
                      size="xs"
                      tone="muted"
                    />
                  </template>
                  {{ entry.label }}
                </UiMenuItem>
                <template v-else-if="entry.kind === 'interrupt-duty'">
                  <UiSwitch
                    ref="dutySwitch"
                    :label="entry.label"
                    :model-value="duty.on"
                    :busy="duty.saving"
                    :description="dutyDescription"
                    data-testid="dev-menu-duty"
                    @update:model-value="toggleDuty"
                  />
                </template>
                <LiveMenu
                  v-else-if="entry.kind === 'live'"
                  :live-diff="liveDiff"
                  :tour-note="liveTourNote"
                  @close="drawer = false"
                >
                  <template
                    v-if="liveTourInMenu"
                    #tour
                  >
                    <LiveTourRow
                      inline
                      :live-diff="liveDiff"
                      @note="liveTourNote = $event"
                      @close="drawer = false"
                    />
                  </template>
                </LiveMenu>
                <UiMenuItem
                  v-else-if="entry.kind === 'back-to-rancher'"
                  data-testid="dev-back-to-rancher"
                  @click="toRancher"
                >
                  <template #icon>
                    <UiIcon
                      :name="entry.icon || 'icon-longhorn'"
                      size="md"
                      tone="muted"
                    />
                  </template>
                  {{ entry.label }}
                </UiMenuItem>
              </template>
            </Stack>
          </Box>
        </template>
      </DevSidebar>
    </template>

    <!-- Workbench's service not answering any page (service-away.mjs): said once, here, for all of them. -->
    <UiBanner
      v-if="away && !blockingSetup"
      color="warning"
      role="status"
      data-testid="dev-service-away"
    >
      <Row
        gap="3"
        align="center"
        wrap
      >
        <UiText>{{ away === 'silent' ? 'Workbench is not answering.' : 'Workbench is restarting. This page comes back by itself.' }}</UiText>
        <UiButton
          v-if="away === 'silent'"
          variant="secondary"
          size="small"
          :disabled="asking"
          @click="askAgain"
        >
          {{ asking ? 'Asking…' : 'Try again' }}
        </UiButton>
      </Row>
    </UiBanner>

    <UiBanner
      v-if="socketsBlocked"
      color="warning"
      closable
      data-testid="dev-sockets-blocked"
      @close="socketsBlocked = false"
    >
      <UiText>
        This browser will not open a websocket to <UiCode>{{ host }}</UiCode>, so terminals, chat
        and the conversation list cannot connect. It is almost always the certificate: a page
        served with one the browser does not trust can be clicked through, but a websocket to
        it cannot.
        <template v-if="ownAddress">
          Open this Rancher at <UiLink :href="ownAddress + '/dashboard/dev'">{{ ownAddress }}</UiLink> for anything interactive.
        </template>
      </UiText>
    </UiBanner>

    <HookFailureBar
      v-if="!blockingSetup && activePageHook.hook && (activePageHook.status || activePageHook.hook.adminDisabled || hooksState.adminOffBy)"
      :hook="activePageHook.hook"
      :status="activePageHook.status"
      :admin-off-by="hooksState.adminOffBy"
      :admin-off-reason="hooksState.adminOffReason"
    />

    <Stack
      v-if="blockingSetup"
      fill
      align="center"
    >
      <!-- Signed-in Rancher user without Workbench access or whose access was removed (design.md §6.5, F1.1, F1.3). -->
      <Box
        v-if="gate === 'no-access' || gate === 'access-removed'"
        pad="6"
        max-width="640px"
      >
        <AccessGate
          :removed="gate === 'access-removed' || Boolean(install.accessRemoved)"
          :group-name="install.accessGroup || ''"
          :no-poll="Boolean(setupPreview)"
          @granted="onAccessGranted"
        />
      </Box>
      <!-- Not an administrator, before dev-api has said whether they may open Workbench: the pages are not drawn on a guess. -->
      <Box
        v-else-if="gate === 'checking'"
        pad="6"
        max-width="640px"
      >
        <AccessGate
          checking
          no-poll
          data-testid="dev-gate-checking"
        />
      </Box>
      <Box
        v-else
        pad="6"
        max-width="640px"
      >
        <ClusterSetup :preview="setupPreview" />
      </Box>
    </Stack>
    <component
      :is="pageOverride.component"
      v-else-if="pageOverride && pageOverride.component"
      v-bind="pageOverride.props || {}"
    />
    <RouterView v-else />

    <!--
      The plans' weekly use and the node's memory and disk, along the foot of the page (the person, 2026-11-30): the
      sidebar's foot before the workspaces left it. A phone has them in the drawer.
    -->
    <template
      v-if="!narrow && !blockingSetup"
      #footer
    >
      <UsageMeters layout="footer" />
      <RoomSign bar />
      <Spacer />
      <!--
        One item for the shared browser and the Ranchers (the person, 2026-12-20), and the chores the sidebar did on
        every page: the picker, a setup's Rancher token, the reconciles.
      -->
      <DevSidebar mode="footer" />
    </template>

    <template #overlays>
      <WindowManager layout="default" />
      <ActionMenu />
      <PromptRemove />
      <ModalManager />
      <GrowlManager />
      <GlobalConversations
        v-if="conversations"
        :resume-last="conversationsResume"
        @close="conversations = false; conversationsResume = false"
      />
      <CreateWorkspaceModal
        v-if="createAsk.open"
        :key="createAsk.seq"
        :initial-name="createAsk.name"
        :initial-app="createAsk.app"
        @close="closeCreate"
      />
      <VpnLogin
        v-if="install.admin === true && vpnPrompt"
        :status="vpn"
        @close="closeVpn"
      />
      <GithubSignin
        v-if="githubPrompt && !vpnPrompt"
        :status="githubSignin"
        @close="closeSignin"
      />
      <SessionSigninModal
        v-if="inbox.sessionAskModal"
        :ask="inbox.sessionAskModal"
        @close="inbox.sessionAskModal = null"
      />
      <!-- The one ask (connect.ts): one credential, over the page the person is on, when something needs it. -->
      <ConnectSheet
        v-if="connectAsk.open && connectAsk.id"
        :key="`connect-${ connectAsk.seq }`"
        :connection="connectAsk.id"
        :options="connectAsk.opts"
      />
      <!-- Claude Code's own sign-in (agent-signin.ts): every Sign in for it, and every agent start while it is signed out. -->
      <AgentSignin
        v-if="signinAsk.open"
        :key="`agent-signin-${ signinAsk.seq }`"
      />
      <!-- The update road's sheets (onboarding P5): What changed, Go back, and the one confirmation. -->
      <VersionSheets />
      <!-- A busy or full Rancher (room.ts): it keeps the reading, and opens itself for a press that has to wait. -->
      <RoomSheet />
      <WhatsNewSheet
        v-if="toursOpen"
        @close="toursOpen = false"
      />
      <UiToast
        v-if="hooksState.toast"
        :key="hooksState.toast.id"
        placement="end"
        data-testid="dev-hooks-toast"
        @close="hooksState.toast = null"
      >
        {{ hooksState.toast.message }}
      </UiToast>
      <!-- Chats a machine removal could not end: here, so it outlives the page the removal took away. -->
      <MachineNotice />
      <!-- The Workbench's cards for the Assistant on every Dev page, drawing nothing (none while My Work draws its own). -->
      <WorkbenchCards />
    </template>
  </AppShell>
</template>
