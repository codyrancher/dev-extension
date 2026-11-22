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
import QuickSetupModal from '../components/QuickSetupModal.vue';
import SecretPromptModal from '../components/SecretPromptModal.vue';
import DevPopover from '../components/DevPopover.vue';
import LiveMenu from '../components/LiveMenu.vue';
import { createWorkspaceAsk, closeCreateWorkspace } from '../create-workspace';
import { secretPromptState, promptForSecret } from '../secret-prompt';
import { setSecretKeys, probeDevApiHealth } from '../api';
import { installState, retryClusterInstall } from '../install-state';
import { readPrefs } from '../prefs';
import { watch as watchApi } from '../events';
import { VPN_PATH } from '../vpn';
import { socketsWork, rancherOwnAddress } from '../sockets';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACES_ROUTE, FOCUS_ROUTE
} from '../config/constants';

export default {
  name: 'DevShell',

  components: {
    WindowManager, ActionMenu, PromptRemove, ModalManager, GrowlManager, DevSidebar, GlobalConversations, ClaudeLogo, FocusMark, VpnLogin, GithubSignin, CreateWorkspaceModal, QuickSetupModal, SecretPromptModal, DevPopover, LiveMenu
  },

  data() {
    return {
      drawer: false, menu: false, socketsBlocked: false, ownAddress: '',
      showQuickSetup: false,
      secretPrompt:   secretPromptState,
      install:        installState,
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
      /** The newest sign-in ask this page's prompt was closed on, so it comes back only for a newer one. */
      githubClosedOn: '',
      /** The newest ask the prompt was closed on: it stays down until a newer one comes. */
      vpnClosedOn:   '',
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

    /** The sign-in prompt, as the VPN's: something found the browser signed out, and it was not closed on that ask. */
    githubPrompt() {
      return !!this.githubLatestAsk && this.githubLatestAsk > this.githubClosedOn;
    },

    /** The login prompt: something asked for the VPN while it was down, and it was not closed on that ask. */
    vpnPrompt() {
      return !!this.vpnLatestAsk && this.vpnLatestAsk > this.vpnClosedOn;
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
    homeTo() {
      return { name: WORKSPACES_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
    },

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

    /** True when the cluster is on a cold fresh install and dev-api is not serving yet. */
    blockingSetup() {
      return this.$route?.query?.['setup-gate'] === '1' || this.install.phase === 'bootstrapping' || this.install.phase === 'needs-admin';
    },

    installReadyCount() {
      return this.install.steps.filter((s) => s.status === 'ready').length;
    },

    installProgressPct() {
      const total = this.install.steps.length || 1;

      return Math.round((this.installReadyCount / total) * 100);
    },

    installProblemsList() {
      return Object.entries(this.install.problems || {}).map(([what, why]) => ({ what, why }));
    },

    host() {
      return window.location.host;
    },
  },

  watch: {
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

    'install.devApiReachable'(ok) {
      if (ok) {
        this.checkQuickSetup();
      }
    },
  },

  async mounted() {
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
    this.healthTimer = setInterval(() => {
      if (this.blockingSetup || this.install.phase === 'upgrading' || this.install.phase === 'degraded') {
        probeDevApiHealth();
      }
    }, 5000);
    this.checkQuickSetup();
  },

  beforeUnmount() {
    clearInterval(this.healthTimer);
    this.stopVpn?.();
    this.stopGithubSignin?.();
    document.removeEventListener('keydown', this.onKey);
  },

  methods: {
    closeCreate() {
      closeCreateWorkspace();
    },

    async checkQuickSetup() {
      const q = this.$route?.query || {};

      if (q['prompt-secret']) {
        void promptForSecret(String(q['prompt-secret']));

        return;
      }
      if (q.setup === '1') {
        this.showQuickSetup = true;

        return;
      }
      // Never lock the user in Quick Start while cluster services are still bootstrapping or down.
      if (!this.install.devApiReachable) {
        return;
      }
      let keys = null;

      try {
        keys = await setSecretKeys();
      } catch {
        return;
      }
      const prefs = await readPrefs().catch(() => null);

      if (Array.isArray(keys) && !keys.includes('GH_TOKEN') && prefs && !prefs.setupDone) {
        this.showQuickSetup = true;
      }
    },

    async retrySetup() {
      await retryClusterInstall();
      await probeDevApiHealth();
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
  <div
    class="dashboard-root dev-root"
    :class="{ 'dev-root--bare': bare || blockingSetup }"
  >
    <div class="dashboard-content">
      <header
        v-if="!bare && !blockingSetup"
        class="dev-top"
      >
        <button
          type="button"
          class="dev-top__burger"
          :aria-expanded="drawer ? 'true' : 'false'"
          aria-label="Workspaces and settings"
          data-testid="dev-drawer-toggle"
          @click="drawer = !drawer"
        >
          <i :class="drawer ? 'icon icon-close' : 'icon icon-menu'" />
        </button>
        <!--
          The wordmark is the menu.
          
          "Dev" with a chevron opens a dropdown, and the way back to Rancher lives in it - a
          product that has replaced Rancher's own top nav with its own has to give that back
          somewhere obvious, and the product's own name is where a person looks first. The
          previous control was a bare ... at the far right, which is where a person looks last.
        -->
        <div
          ref="brandWrap"
          class="dev-top__brand-wrap"
        >
          <button
            type="button"
            class="dev-top__brand"
            :aria-expanded="menu ? 'true' : 'false'"
            aria-haspopup="true"
            data-testid="dev-menu-toggle"
            @click="menu = !menu"
          >
            <ClaudeLogo class="dev-top__logo" />
            <span class="dev-top__name">Dev</span>
            <i
              class="dev-top__brand-chevron"
              :class="menu ? 'icon icon-chevron-up' : 'icon icon-chevron-down'"
            />
          </button>
          <DevPopover
            align="start"
            data-testid="dev-menu"
            :open="menu"
            :anchor="$refs.brandWrap"
            @close="menu = false"
          >
            <div class="dev-top__menu">
              <router-link
                :to="homeTo"
                class="dev-top__item"
                @click="menu = false"
              >
                <ClaudeLogo class="dev-top__item-logo" /> Dev
              </router-link>
              <router-link
                :to="focusTo"
                class="dev-top__item"
                data-testid="dev-menu-focus"
                @click="menu = false"
              >
                <FocusMark class="dev-top__item-mark" /> Focus
              </router-link>
              <!--
                Live dev, for an admin (decision 5): where the always-on build on lte-live stands, and switching this
                tab to it. Nothing to start or stop. It draws nothing for anyone else; the Live badge is the way back.
              -->
              <LiveMenu @close="menu = false" />
              <span
                v-if="principal && principal.loginName"
                class="dev-top__who"
              >{{ principal.loginName }}</span>
              <button
                type="button"
                class="dev-top__item"
                data-testid="dev-back-to-rancher"
                @click="toRancher"
              >
                <i class="icon icon-chevron-left" /> Back to Rancher
              </button>
            </div>
          </DevPopover>
        </div>
        <div class="dev-top__spacer" />
      </header>

      <DevSidebar
        v-if="!bare && !blockingSetup"
        class="default-side-nav dev-nav"
        :class="{ 'dev-nav--open': drawer }"
        @conversations="openConversations"
      />
      <div
        v-if="drawer"
        class="dev-scrim"
        data-testid="dev-scrim"
        @click="drawer = false"
      />
      <main class="main-layout">
        <div
          v-if="socketsBlocked"
          class="dev-blocked"
          data-testid="dev-sockets-blocked"
        >
          <i class="icon icon-warning" />
          <span>
            This browser will not open a websocket to <code>{{ host }}</code>, so terminals, chat
            and the conversation list cannot connect. It is almost always the certificate: a page
            served with one the browser does not trust can be clicked through, but a websocket to
            it cannot.
            <template v-if="ownAddress">
              Open this Rancher at <a :href="ownAddress + '/dashboard/dev'">{{ ownAddress }}</a> for anything interactive.
            </template>
          </span>
          <button
            type="button"
            class="dev-blocked__close"
            aria-label="Dismiss"
            @click="socketsBlocked = false"
          >
            &times;
          </button>
        </div>
        <div
          v-if="!blockingSetup && (install.phase === 'upgrading' || install.phase === 'degraded')"
          class="dev-blocked dev-blocked--upgrade"
          data-testid="dev-upgrade-banner"
        >
          <i :class="install.phase === 'upgrading' ? 'icon icon-spinner icon-spin' : 'icon icon-warning'" />
          <span>
            <template v-if="install.phase === 'upgrading'">
              Updating cluster services… Some actions may pause briefly until rollout completes.
            </template>
            <template v-else>
              Some cluster services reported an issue ({{ installProblemsList.length }}).
              <template v-if="installProblemsList[0]">
                {{ installProblemsList[0].what }}: {{ installProblemsList[0].why }}
              </template>
            </template>
          </span>
          <button
            type="button"
            class="btn role-secondary btn-sm"
            :disabled="install.retrying"
            @click="retrySetup"
          >
            {{ install.retrying ? 'Retrying…' : 'Retry' }}
          </button>
        </div>

        <div
          v-if="blockingSetup"
          class="dev-bootstrap"
          data-testid="dev-bootstrap-gate"
        >
          <div class="dev-bootstrap__card">
            <h2>{{ install.phase === 'needs-admin' ? 'Waiting for cluster setup' : 'Setting up Dev Extension…' }}</h2>
            <p
              v-if="install.phase === 'needs-admin'"
              class="dev-bootstrap__lede"
            >
              A Rancher administrator needs to open the Dev Extension once to bootstrap its in-cluster services. This page will unlock automatically once setup completes.
            </p>
            <template v-else>
              <p class="dev-bootstrap__lede">
                Initializing in-cluster services before opening Quick Start. Nothing can fail while we wait for everything to become healthy.
              </p>
              <div class="dev-bootstrap__progress">
                <div class="dev-bootstrap__progress-meta">
                  <span>{{ installReadyCount }} of {{ install.steps.length }} ready</span>
                  <span>{{ installProgressPct }}%</span>
                </div>
                <div class="dev-bootstrap__bar">
                  <div
                    class="dev-bootstrap__bar-fill"
                    :style="{ width: `${ installProgressPct }%` }"
                  />
                </div>
              </div>
              <ul class="dev-bootstrap__steps">
                <li
                  v-for="s in install.steps"
                  :key="s.id"
                  class="dev-bootstrap__step"
                  :class="`dev-bootstrap__step--${ s.status }`"
                >
                  <span class="dev-bootstrap__dot">{{ s.status === 'ready' ? '✓' : s.status === 'failed' ? '!' : s.status === 'running' ? '…' : '·' }}</span>
                  <div class="dev-bootstrap__info">
                    <div class="dev-bootstrap__row">
                      <span class="dev-bootstrap__label">{{ s.label }}</span>
                      <a
                        v-if="s.href"
                        :href="s.href"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="dev-bootstrap__link"
                        :title="`Open ${ s.resourceLabel } in Rancher`"
                      >
                        {{ s.resourceLabel }} <i class="icon icon-external-link" />
                      </a>
                    </div>
                    <span
                      v-if="s.detail"
                      class="dev-bootstrap__detail"
                    >{{ s.detail }}</span>
                  </div>
                </li>
              </ul>
              <div class="dev-bootstrap__actions">
                <button
                  type="button"
                  class="btn role-secondary btn-sm"
                  :disabled="install.retrying"
                  @click="retrySetup"
                >
                  {{ install.retrying ? 'Retrying…' : 'Retry setup' }}
                </button>
              </div>
            </template>
          </div>
        </div>
        <router-view v-else />
      </main>
      <!--
        The terminal drawer. `default` rather than a layout of this template's own, because a
        tab declares which layouts it may appear in and every tab this product opens claims all
        of them (see terminals.ts).
      -->
      <WindowManager layout="default" />
      <ActionMenu />
      <PromptRemove />
      <ModalManager />
      <!--
        The growls: the shell's layout mounts this and this shell replaced that layout, so
        every "copied", "creating" and "sent" the pages dispatched went onto a stack nothing
        drew.
      -->
      <GrowlManager />
      <GlobalConversations
        v-if="conversations"
        @close="conversations = false"
      />
      <!-- A workspace or an agent asked for the VPN and it is down: the person's login, on any page. -->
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
        @close="vpnClosedOn = vpnLatestAsk"
      />
      <GithubSignin
        v-if="githubPrompt && !vpnPrompt"
        :status="githubSignin"
        @close="githubClosedOn = githubLatestAsk"
      />
      <QuickSetupModal
        v-if="showQuickSetup"
        @close="showQuickSetup = false"
        @done="showQuickSetup = false"
      />
      <SecretPromptModal
        v-if="secretPrompt.open"
        :key="secretPrompt.seq"
        :service-id="secretPrompt.serviceId"
        :reason="secretPrompt.reason"
      />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.dev-top {
  // Above the scrim: with the drawer open the bar is still the way to close it, and the menu
  // beside it still opens. A scrim that covered the bar made both unclickable.
  position:      relative;
  z-index:       100;
  display:       flex;
  align-items:   center;
  gap:           var(--dev-space-4);
  // The same inset the page under it uses, so the bar and the column are one edge rather than
  // two that nearly agree. design/tokens.css.
  padding:       0 var(--dev-inset);
  background:    var(--header-bg, var(--nav-bg));
  border-bottom: 1px solid var(--header-border, var(--border));
  min-width:     0;

  &__burger {
    display:         none;
    align-items:     center;
    justify-content: center;
    width:           var(--dev-control);
    height:          var(--dev-control);
    min-height:      0;
    padding:         0;
    border:          0;
    border-radius:   var(--dev-r-ctl);
    background:      transparent;
    color:           var(--header-btn-text, var(--body-text));
    font-size:       18px;
    cursor:          pointer;
    // What lines up with the heading below is the glyph, not the box a thumb has to hit, so the
    // button hangs half its slack back into the bar's padding and the icon lands on the inset.
    margin-left:     calc((var(--dev-control) - 1em) / -2);

    &:hover { background: var(--accent-btn); }

    // A box of the bar's own, because icon-close and icon-menu are two glyphs of one font and
    // nothing promises they are the same width: this is what stops the row moving as the drawer
    // opens.
    .icon {
      display:         flex;
      align-items:     center;
      justify-content: center;
      width:           1em;
      height:          1em;
      line-height:     1;
    }
  }

  &__brand-wrap { position: relative; flex: 0 0 auto; }

  &__brand {
    display:         flex;
    align-items:     center;
    gap:             var(--dev-space-3);
    padding:         var(--dev-space-2) var(--dev-space-3);
    margin-left:     calc(var(--dev-space-3) * -1);
    border:          0;
    border-radius:   var(--r-sm);
    background:      transparent;
    color:           var(--header-btn-text, var(--body-text));
    font:            inherit;
    text-decoration: none;
    cursor:          pointer;

    &:hover { background: var(--accent-btn); color: var(--link); }
  }

  &__brand-chevron { font-size: 12px; opacity: 0.7; }

  // The dev mark in the menu, at the size the row's icons are - it stands in for the icon-home
  // that read as "some generic home" rather than "this product".
  &__item-logo { width: 16px; height: 16px; flex: 0 0 16px; }

  // The sparkle is drawn at 1em, so it is sized by the row's font rather than by a box of its
  // own; the slot it sits in is the logo's, so both rows' labels start at the same x.
  &__item-mark { width: 16px; flex: 0 0 16px; font-size: 15px; }

  &__logo { width: 22px; height: 22px; }

  &__name {
    font-size:      15px;
    font-weight:    600;
    letter-spacing: 0.01em;
  }

  &__spacer { flex: 1 1 auto; }

  // The list; the surface and the placing are DevPopover's.
  &__menu {
    min-width: 200px;
    padding:   var(--dev-space-2) 0;
  }

  &__who {
    display:       block;
    padding:       var(--dev-space-2) var(--dev-space-4);
    font-size:     11px;
    color:         var(--muted);
    border-bottom: 1px solid var(--border);
    margin-bottom: var(--dev-space-2);
  }

  &__item {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-3);
    // A link and a button the same height: an anchor is content-box unless told, so its padding went on top of the
    // phone's 44 px.
    box-sizing:  border-box;
    width:       100%;
    padding:     var(--dev-space-3) var(--dev-space-4);
    min-height:  0;
    // Rancher's global button rule sets a 40px line-height, which made Back to Rancher twice the height of the
    // links above it; the Live section's rows (LiveMenu.vue) say the same.
    line-height: 1.4;
    border:      0;
    background:  transparent;
    color:       var(--body-text);
    font-size:   13px;
    text-align:  left;
    cursor:      pointer;

    &:hover { background: var(--accent-btn); color: var(--link); }
  }
}

.dev-blocked {
  display:       flex;
  align-items:   flex-start;
  gap:           var(--dev-space-3);
  margin:        var(--dev-space-4) var(--dev-inset) 0;
  padding:       var(--dev-space-4);
  border:        1px solid var(--warning);
  border-radius: var(--r-sm);
  background:    var(--warning-banner-bg, rgba(219, 171, 0, 0.12));
  color:         var(--body-text);
  font-size:     13px;
  line-height:   1.5;

  &--upgrade {
    align-items:  center;
    border-color: var(--dev-accent);
    background:   var(--accent-btn);
  }

  .icon { color: var(--warning); margin-top: 2px; }
  code { word-break: break-all; }

  &__close {
    margin-left: auto;
    min-height:  0;
    padding:     0 var(--dev-space-2);
    border:      0;
    background:  transparent;
    color:       var(--muted);
    font-size:   18px;
    cursor:      pointer;
  }
}

.dev-bootstrap {
  display:         flex;
  align-items:     center;
  justify-content: center;
  padding:         48px var(--dev-space-4);

  &__card {
    width:         100%;
    max-width:     520px;
    padding:       24px;
    border:        1px solid var(--dev-card-border, var(--border));
    border-radius: var(--border-radius);
    background:    var(--dev-card-bg, var(--box-bg));

    h2 {
      margin:    0 0 var(--dev-space-2);
      font-size: 18px;
    }
  }

  &__lede {
    margin:      0 0 var(--dev-space-4);
    font-size:   13px;
    line-height: 1.5;
    color:       var(--muted);
  }

  &__progress {
    margin-bottom: var(--dev-space-4);
  }

  &__progress-meta {
    display:         flex;
    justify-content: space-between;
    font-size:       12px;
    color:           var(--muted);
    margin-bottom:   6px;
  }

  &__bar {
    height:        6px;
    border-radius: 999px;
    background:    var(--border);
    overflow:      hidden;
  }

  &__bar-fill {
    height:        100%;
    border-radius: 999px;
    background:    var(--dev-accent);
    transition:    width 0.25s ease;
  }

  &__steps {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-3);
    margin:         0 0 var(--dev-space-4);
    padding:        0;
    list-style:     none;
  }

  &__step {
    display:     flex;
    align-items: flex-start;
    gap:         var(--dev-space-2);
    font-size:   13px;

    &--ready .dev-bootstrap__dot { color: var(--success); }
    &--failed .dev-bootstrap__dot { color: var(--error); }
    &--failed .dev-bootstrap__detail { color: var(--error); }
    &--running .dev-bootstrap__dot { color: var(--dev-accent); }
  }

  &__info {
    flex:           1 1 auto;
    min-width:      0;
    display:        flex;
    flex-direction: column;
    gap:            2px;
  }

  &__row {
    display:     flex;
    align-items: baseline;
    gap:         var(--dev-space-2);
    flex-wrap:   wrap;
  }

  &__label {
    font-weight: 500;
    color:       var(--body-text);
  }

  &__link {
    margin-left:     auto;
    font-size:       11px;
    font-family:     monospace;
    color:           var(--dev-accent);
    text-decoration: none;

    &:hover { text-decoration: underline; }
  }

  &__dot {
    width:       16px;
    text-align:  center;
    font-weight: 700;
    color:       var(--muted);
    flex-shrink: 0;
  }

  &__detail {
    font-size:   12px;
    line-height: 1.4;
    color:       var(--muted);
  }

  &__actions {
    display:         flex;
    justify-content: flex-end;
  }
}

/*
 * A page with the window to itself.
 *
 * The shell's grid still runs - the terminal drawer is a row of it, and taking that away would
 * cost the drawer on the one page somebody is most likely to want it from - so the nav column
 * is closed rather than removed, and the header row is given no height.
 */
.dev-root--bare {
  /*
   * The nav column closed and the header row given no height. Hiding the header element was
   * not enough: the shell's grid reserves `--header-height` for that row whether or not
   * anything is in it, which is a blank bar across the top of a page that asked for the window.
   */
  .dashboard-content {
    --nav-width: 0px;
    --header-height: 0px;
  }

  .main-layout {
    grid-area: main;
    min-height: 0;
    padding: 0;
    overflow: hidden;
  }
}

.dev-scrim {
  position:   fixed;
  top:        var(--header-height);
  right:      0;
  bottom:     0;
  left:       0;
  z-index:    98;
  background: rgba(0, 0, 0, 0.45);
}

/* ── Phones and narrow windows ──
   The nav column goes to nothing and the sidebar rides over the page instead, so a workspace's
   own pane gets the whole width. Everything here is inside the query: the desktop layout is
   the one above, unchanged. */
@media (max-width: 760px) {
  .dev-root .dashboard-content { --nav-width: 0px; }

  .dev-blocked { margin-top: var(--dev-space-3); }

  .dev-top {
    gap: var(--dev-space-3);

    &__burger { display: flex; }
    // The menu's rows, big enough for a thumb. The popover is teleported out of `.dev-root`, so mobile.css's rules
    // do not reach it; this file's scoped ones do.
    &__item { min-height: 44px; }
  }

  .dev-nav {
    position:   fixed;
    top:        var(--header-height);
    bottom:     0;
    left:       0;
    z-index:    99;
    /*
     * The whole screen, not most of it.
     *
     * 86vw left a 55px strip of the page showing beside the drawer, which is not context - it
     * is a mis-tap waiting to happen, and it cost the nav the width its own rows needed. A
     * drawer that covers the page is also the one that can be closed by covering it again.
     */
    width:      100%;
    transform:  translateX(-102%);
    transition: transform 0.18s ease;
    box-shadow: 0 0 28px rgba(0, 0, 0, 0.45);

    &--open { transform: translateX(0); }
  }
}

@media (prefers-reduced-motion: reduce) {
  .dev-nav { transition: none; }
}
</style>
