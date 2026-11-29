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
import GlobalConversations from '../components/GlobalConversations.vue';
import { readKept, writeKept } from '../page-memory.mjs';
import ClaudeLogo from '../components/ClaudeLogo.vue';
import FocusMark from '../components/FocusMark.vue';
import VpnLogin from '../components/VpnLogin.vue';
import GithubSignin from '../components/GithubSignin.vue';
import { GITHUB_SIGNIN_PATH, notifyGithubSigninDone } from '../github-signin';
import CreateWorkspaceModal from '../components/CreateWorkspaceModal.vue';
import ConnectSheet from '../components/connect/ConnectSheet.vue';
import VersionSheets from '../components/version/VersionSheets.vue';
import InboxBell from '../components/InboxBell.vue';
import ChatMark from '../components/ChatMark.vue';
import { toggleAgentPanel } from '../overlay';
import { drawerLive } from '../drawer';
import ClusterSetup from '../components/setup/ClusterSetup.vue';
import {
  askState, registerAskHost, ask as askFor, dailyCheck,
} from '../connect';
import { pageVisit } from '../visit-gate.mjs';
import { watchSetupStatus } from '../setup-status';
import { answeredState, loadAnswered, markAnswered, answeredStored } from '../answered';
import { askToPrompt, askId } from '../ask-prompt.mjs';
import {
  inboxState, liveDiffNow, inboxAsks,
} from '../inbox';
import { hideLivePillWhileMounted } from '../live-pill';
import { duty, watchInterruptDuty, setInterruptDuty, DUTY_LOCAL_NOTE } from '../home/interrupt-duty';
import { isNarrow, onNarrowChange } from '../design/narrow';
import { CHANNEL, LIVE_NOTE_EVENT, liveNoteNow } from '../channel'; // ── theme ── the live note on "Dev Live"
import LiveMenu from '../components/LiveMenu.vue';
import { switcherPulses, SWITCHER_SEEN_MS } from '../live-differs.mjs';
import {
  AppShell, Box, Divider, Row, Spacer, Stack, UiBanner, UiBrandButton, UiCode, UiIcon, UiIconButton, UiLink, UiMenuItem, UiPopover, UiSwitch, UiBarPill, UiText
} from '../ui';
import { createWorkspaceAsk, closeCreateWorkspace } from '../create-workspace';
import { promptForSecret } from '../secret-prompt';
import { probeDevApiHealth, currentOwner } from '../api';
import { installState } from '../install-state';
import { removalState } from '../install-remove';
import { watch as watchApi } from '../events';
import { VPN_PATH } from '../vpn';
import { socketsWork, rancherOwnAddress } from '../sockets';
import {
  DEV_PRODUCT, BLANK_CLUSTER, FOCUS_ROUTE, HOME_ROUTE
} from '../config/constants';

export default {
  name: 'DevShell',

  components: {
    WindowManager, ActionMenu, PromptRemove, ModalManager, GrowlManager, DevSidebar, GlobalConversations, ClaudeLogo, FocusMark, VpnLogin, GithubSignin, CreateWorkspaceModal, ConnectSheet, VersionSheets, InboxBell, ChatMark, ClusterSetup, LiveMenu, AppShell, Box, Divider, Row, Spacer, Stack, UiBanner, UiBrandButton, UiCode, UiIcon, UiIconButton, UiLink, UiMenuItem, UiPopover, UiSwitch, UiBarPill, UiText
  },

  data() {
    return {
      drawer: false, menu: false, socketsBlocked: false, ownAddress: '', drawerLive,
      /** The one ask open over this page (connect.ts): GitHub, an integration, the first fix's confirmation. */
      connectAsk:     askState,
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
      stopDuty:       null,
      narrow:         isNarrow(),
      stopNarrow:     null,
      /** The VPN and shared-browser sign-in prompts this tab claimed for the newest ask (one tab, once). */
      vpnOpen:        false,
      signinOpen:     false,
      install:        installState,
      removal:        removalState,
      healthTimer:    null,
      /**
       * The terminal drawer's conversations, open over the page (GlobalConversations).
       *
       * Not closed by a route change the way the drawer is: closing the list's own history entry
       * is a popstate, which vue-router reports as one, and that would close the list from under
       * the conversation that was open over it.
       */
      // Open again after a reload of this tab, if it was open (page-memory.mjs).
      conversations: readKept('conversations-open', 'session') === '1',
      /** dev-api's /vpn, watched on every page: whether something is waiting for a VPN login. */
      vpn:           null,
      /** dev-api's /github/signin, watched on every page: whether something is waiting for the shared browser's GitHub sign-in. */
      githubSignin:  null,
      stopVpn:       null,
      /** Create Workspace, opened from anywhere by openCreateWorkspace (create-workspace.ts). */
      createAsk:     createWorkspaceAsk,
    };
  },

  computed: {
    /** The newest thing waiting for a VPN login, if the tunnel is down. */
    vpnLatestAsk() {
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

    /**
     * Whether the page in this shell wants the whole window.
     *
     * One page does: the deck. It is a single card meant to be the only thing you are looking
     * at, and a sidebar of everything else beside it is the argument against reading it. So on
     * that route the bar and the nav go, and the page gets the window - its own header carries
     * the way back.
     */
    bare() {
      return this.$route.name === FOCUS_ROUTE;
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
     * The deck.
     *
     * It is in this menu rather than in the sidebar's icon row because of what it does: the
     * route takes the whole window, closing the nav it would have been launched from. A way out
     * of the chrome belongs beside the other one - the way back to Rancher - and not among the
     * pages that keep the chrome.
     */
    focusTo() {
      return { name: FOCUS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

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
     * The slow pulse (nextup-cards-v3.md §4.2): in a stable tab while live differs in a way the person has not seen in
     * the Dev menu, and the menu is closed. It stops in live tabs, where you already are.
     */
    pulse() {
      return this.switcherSeen !== null && switcherPulses(this.liveDiff, { liveTab: this.liveTab, seenFp: this.switcherSeen, menuOpen: this.menu });
    },

    /** The switcher's accessible name: what it is, which build, and why it pulses; once seen, its own name, "Dev". */
    switcherLabel() {
      if (this.liveTab) {
        return 'Dev menu, Live build';
      }

      return this.pulse ? `Dev menu. New: ${ this.liveDiff.why }` : undefined;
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

    blockingSetup() {
      // P2: also while setup this page started (or follows) is under way, its "Dev is installed." card until Continue,
      // and a removal and its end screen (install-remove.ts).
      return !!this.setupPreview || ['bootstrapping', 'needs-admin', 'no-access', 'needs-consent'].includes(this.install.phase)
        || this.install.readyCard || (!!this.install.setupStartedAt && !this.install.setupDoneAt) || this.removal.active || this.removal.done;
    },

    /** `?setup-gate=` draws the gate in one of its states for a visual check ('1' is the progress card), and changes nothing else. */
    setupPreview() {
      const asked = String(this.$route?.query?.['setup-gate'] || '');

      return asked === '1' ? 'progress' : asked;
    },

    host() {
      return window.location.host;
    },
  },

  watch: {
    /** Open 800ms (the inbox's delay, so a stray press is not "seen"), the Dev menu has shown what the switcher pulsed for. */
    menu(open) {
      clearTimeout(this.switcherSeenTimer);
      if (open && !this.liveTab) {
        this.switcherSeenTimer = setTimeout(() => {
          const fp = this.liveDiff.differs ? this.liveDiff.fp : '';

          if (this.menu && fp && fp !== this.switcherSeen) {
            this.switcherSeen = fp;
            writeKept(this.switcherSeenKey, fp);
          }
        }, SWITCHER_SEEN_MS);
      }
    },

    /** The conversation list, kept open across a reload of this tab (page-memory.mjs). */
    conversations(open) {
      writeKept('conversations-open', open ? '1' : '', 'session');
    },

    // A drawer that stayed open over the page it just opened would have to be closed by hand
    // every time, which is the whole of what makes a phone nav annoying.
    $route() {
      this.drawer = false;
      this.menu = false;
      this.checkQuickSetup();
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
        void promptForSecret(ask.service, ask.reason);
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
    this.stopSetupHost = registerAskHost();
    // The saved credentials checked once a day, on a person's visit (onboarding P3, section 7): never on an automated load.
    this.stopDaily = pageVisit().onVisit(() => {
      dailyCheck().catch(() => undefined);
    });
    loadAnswered();
    if (this.liveTab) {
      this.stopPill = hideLivePillWhileMounted();
      // ── theme ── the live note follows the badge's
      this.onLiveNote = (e) => {
        this.liveNote = String(e?.detail || '');
      };
      window.addEventListener(LIVE_NOTE_EVENT, this.onLiveNote);
    }
    this.stopDuty = watchInterruptDuty(() => undefined);
    this.stopNarrow = onNarrowChange((narrow) => {
      this.narrow = narrow;
    });
    currentOwner().then((owner) => {
      this.owner = owner;
    }).catch(() => {}).finally(() => {
      this.switcherSeen = readKept(this.switcherSeenKey);
    });
    // Seen in another tab of this browser is seen here too.
    this.onSwitcherSeen = (event) => {
      if (event.key === `dev-extension.${ this.switcherSeenKey }`) {
        this.switcherSeen = readKept(this.switcherSeenKey);
      }
    };
    window.addEventListener('storage', this.onSwitcherSeen);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.stopSetup = watchSetupStatus((s) => {
      this.setup = s;
    });
    this.stopVpn = watchApi(VPN_PATH, (value) => {
      this.vpn = value || null;
    }, { every: 5000 });
    this.stopGithubSignin = watchApi(GITHUB_SIGNIN_PATH, (value) => {
      this.githubSignin = value || null;
      if (value?.signedIn) {
        notifyGithubSigninDone();
      }
    }, { every: 30000 });
    document.addEventListener('keydown', this.onKey);
    // One probe, so a page whose websockets cannot connect says so once instead of leaving
    // every terminal dead and the console full of the same line. See sockets.ts.
    if (await socketsWork() === 'blocked') {
      this.socketsBlocked = true;
      this.ownAddress = await rancherOwnAddress(this.$store);
    }
    if (!this.install.checked) {
      await probeDevApiHealth();
    }
    let ticks = 0;

    this.healthTimer = setInterval(() => {
      ticks++;
      // Somebody told Dev is for administrators is asked about every half minute rather than every five
      // seconds: it lifts only if an administrator gives them rights by hand, which takes longer than that.
      const waitingOnAdmin = this.install.phase === 'needs-admin' || this.install.phase === 'no-access';

      if ((this.blockingSetup && (!waitingOnAdmin || ticks % 6 === 0)) || this.install.phase === 'upgrading' || this.install.phase === 'degraded') {
        probeDevApiHealth();
      }
    }, 5000);
    this.checkQuickSetup();
  },

  beforeUnmount() {
    clearTimeout(this.switcherSeenTimer);
    window.removeEventListener('storage', this.onSwitcherSeen);
    this.stopSetupHost?.();
    this.stopDaily?.();
    this.stopSetup?.();
    this.stopPill?.();
    window.removeEventListener(LIVE_NOTE_EVENT, this.onLiveNote); // ── theme ──
    this.stopDuty?.();
    this.stopNarrow?.();
    document.removeEventListener('visibilitychange', this.onVisibility);
    clearInterval(this.healthTimer);
    this.stopVpn?.();
    this.stopGithubSignin?.();
    document.removeEventListener('keydown', this.onKey);
  },

  methods: {
    /** Ask Dev: the agent panel opens (or closes), as the chord does. */
    askDev() {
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

    /** The bar's "On interrupt duty": open the menu with focus on its switch. */
    openDutyMenu() {
      this.menu = true;
      setTimeout(() => this.$refs.dutySwitch?.focus?.(), 60);
    },

    onVisibility() {
      this.visible = document.visibilityState === 'visible';
    },

    /** The drawer goes as the list comes: it is a nav entry, and a nav entry leaves the drawer. */
    openConversations() {
      this.drawer = false;
      this.conversations = true;
    },

    /** Escape shuts the phone's drawer. The wordmark menu is a DevPopover, which shuts itself. */
    onKey(event) {
      if (event.key === 'Escape') {
        this.drawer = false;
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
    :bare="bare || blockingSetup"
    :drawer-open="drawer"
    @close-drawer="drawer = false"
  >
    <template #mobile-toggle>
      <UiIconButton
        :icon="drawer ? 'icon-close' : 'icon-menu'"
        aria-label="Workspaces and settings"
        :aria-expanded="drawer ? 'true' : 'false'"
        data-testid="dev-drawer-toggle"
        @click="drawer = !drawer"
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
            2026-11-27). The slow pulse is the stable tab's alone, while live differs.
          -->
          <UiBrandButton
            :label="liveTab ? 'Dev Live' : 'Dev'"
            :live="liveTab"
            :live-note="liveNote"
            :open="menu"
            :pulse="pulse"
            :aria-label="switcherLabel"
            data-testid="dev-menu-toggle"
            @click="menu = !menu"
          >
            <template #icon>
              <ClaudeLogo />
            </template>
          </UiBrandButton>
          <UiPopover
            align="start"
            data-testid="dev-menu"
            :open="menu"
            :anchor="$refs.brandWrap?.$el || $refs.brandWrap"
            @close="menu = false"
          >
            <Box
              pad="2"
              max-width="280px"
            >
              <Stack gap="1">
                <UiMenuItem
                  :to="homeTo"
                  @click="menu = false"
                >
                  <template #icon>
                    <ClaudeLogo />
                  </template>
                  Dev
                </UiMenuItem>
                <UiMenuItem
                  :to="focusTo"
                  data-testid="dev-menu-focus"
                  @click="menu = false"
                >
                  <template #icon>
                    <FocusMark />
                  </template>
                  Focus
                </UiMenuItem>
                <!-- Interrupt duty: the person's Dev-wide state, set here and nowhere else (home/interrupt-duty.ts). -->
                <UiSwitch
                  ref="dutySwitch"
                  label="Interrupt duty"
                  :model-value="duty.on"
                  :busy="duty.saving"
                  data-testid="dev-menu-duty"
                  @update:model-value="toggleDuty"
                />
                <UiText
                  v-if="duty.local"
                  size="xs"
                  tone="muted"
                >
                  {{ dutyNote }}
                </UiText>
                <UiText
                  v-if="duty.error"
                  size="xs"
                  tone="error"
                  role="alert"
                >
                  {{ duty.error }}
                </UiText>
                <!--
                  Live dev, for an admin (decision 5): where the always-on build on lte-live stands, and switching this
                  tab to it. Nothing to start or stop. It draws nothing for anyone else; the Live badge is the way back.
                -->
                <LiveMenu
                  :live-diff="liveDiff"
                  @close="menu = false"
                />
                <Divider />
                <Box
                  v-if="principal && principal.loginName"
                  gutter
                  pad="1"
                >
                  <UiText
                    size="xs"
                    tone="muted"
                  >
                    {{ principal.loginName }}
                  </UiText>
                </Box>
                <UiMenuItem
                  data-testid="dev-back-to-rancher"
                  @click="toRancher"
                >
                  <template #icon>
                    <UiIcon
                      name="icon-chevron-left"
                      size="xs"
                      tone="muted"
                    />
                  </template>
                  Back to Rancher
                </UiMenuItem>
              </Stack>
            </Box>
          </UiPopover>
        </Box>
        <!-- While on interrupt duty, said between the switcher and the bell; it opens the menu at its switch. -->
        <UiBarPill
          v-if="duty.on"
          icon="icon-user-check"
          label="On interrupt duty"
          hint="Interrupt duty is on. Opens the Dev menu to turn it off."
          data-testid="dev-duty-indicator"
          @click="openDutyMenu"
        />
        <Spacer />
        <!--
          Ask Dev (onboarding P4, R15): the agent panel, which was only the chord. Words and glyph on a desktop, the
          glyph alone on a phone; the chord in its hover text. Immediately before the bell, which stays last.
        -->
        <UiIconButton
          size="bar"
          label="Ask Dev"
          aria-label="Ask Dev"
          hint="Ask Dev's agent · Ctrl+Shift+`"
          aria-keyshortcuts="Control+Shift+Backquote"
          :aria-expanded="drawerLive.open ? 'true' : 'false'"
          :active="drawerLive.open"
          data-testid="dev-ask"
          @click="askDev"
        >
          <ChatMark />
        </UiIconButton>
        <!-- The inbox, the last control on the right (the notifications spec, B2). -->
        <InboxBell />
      </Row>
    </template>

    <template #nav>
      <DevSidebar @conversations="openConversations" />
    </template>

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

    <Stack
      v-if="blockingSetup"
      fill
      align="center"
    >
      <Box
        pad="6"
        max-width="640px"
      >
        <ClusterSetup :preview="setupPreview" />
      </Box>
    </Stack>
    <RouterView v-else />

    <template #overlays>
      <WindowManager layout="default" />
      <ActionMenu />
      <PromptRemove />
      <ModalManager />
      <GrowlManager />
      <GlobalConversations
        v-if="conversations"
        @close="conversations = false"
      />
      <CreateWorkspaceModal
        v-if="createAsk.open"
        :key="createAsk.seq"
        :initial-name="createAsk.name"
        :initial-app="createAsk.app"
        @close="closeCreate"
      />
      <VpnLogin
        v-if="vpnPrompt"
        :status="vpn"
        @close="closeVpn"
      />
      <GithubSignin
        v-if="githubPrompt && !vpnPrompt"
        :status="githubSignin"
        @close="closeSignin"
      />
      <!-- The one ask (connect.ts): one credential, over the page the person is on, when something needs it. -->
      <ConnectSheet
        v-if="connectAsk.open && connectAsk.id"
        :key="`connect-${ connectAsk.seq }`"
        :connection="connectAsk.id"
        :options="connectAsk.opts"
      />
      <!-- The update road's sheets (onboarding P5): What changed, Go back, and the one confirmation. -->
      <VersionSheets />
    </template>
  </AppShell>
</template>
