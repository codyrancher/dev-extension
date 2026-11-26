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
import LiveMenu from '../components/LiveMenu.vue';
import {
  AppShell, Box, Card, Divider, Row, Spacer, Stack, UiBanner, UiBrandButton, UiButton, UiCode, UiDot, UiHeading, UiIcon, UiIconButton, UiLink, UiMenuItem, UiPopover, UiProgressBar, UiSpinner, UiText
} from '../ui';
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
    WindowManager, ActionMenu, PromptRemove, ModalManager, GrowlManager, DevSidebar, GlobalConversations, ClaudeLogo, FocusMark, VpnLogin, GithubSignin, CreateWorkspaceModal, QuickSetupModal, SecretPromptModal, LiveMenu, AppShell, Box, Card, Divider, Row, Spacer, Stack, UiBanner, UiBrandButton, UiButton, UiCode, UiDot, UiHeading, UiIcon, UiIconButton, UiLink, UiMenuItem, UiPopover, UiProgressBar, UiSpinner, UiText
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
      degradedDismissed: false,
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
      return Object.entries(this.install.problems || {})
        .filter(([, why]) => why && !/^(?:waiting for |starting |restarting |rollout )/i.test(String(why).trim()))
        .map(([what, why]) => ({ what, why }));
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
          <UiBrandButton
            label="Dev"
            :open="menu"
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
                <!--
                  Live dev, for an admin (decision 5): where the always-on build on lte-live stands, and switching this
                  tab to it. Nothing to start or stop. It draws nothing for anyone else; the Live badge is the way back.
                -->
                <LiveMenu @close="menu = false" />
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
        <Spacer />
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
    <UiBanner
      v-if="!blockingSetup && (install.phase === 'upgrading' || (install.phase === 'degraded' && installProblemsList.length && !degradedDismissed))"
      :color="install.phase === 'upgrading' ? 'info' : 'warning'"
      :closable="install.phase === 'degraded'"
      data-testid="dev-upgrade-banner"
      @close="degradedDismissed = true"
    >
      <Row
        gap="3"
        align="center"
        wrap
      >
        <UiSpinner
          v-if="install.phase === 'upgrading'"
          size="sm"
        />
        <UiText>
          <template v-if="install.phase === 'upgrading'">
            Updating cluster services… Some actions may pause briefly until rollout completes.
          </template>
          <template v-else>
            Some cluster services reported an issue ({{ installProblemsList.length }}).
            <template v-if="installProblemsList[0]">
              {{ installProblemsList[0].what }}: {{ installProblemsList[0].why }}
            </template>
          </template>
        </UiText>
        <UiButton
          variant="secondary"
          size="small"
          :disabled="install.retrying"
          @click="retrySetup"
        >
          {{ install.retrying ? 'Retrying…' : 'Retry' }}
        </UiButton>
      </Row>
    </UiBanner>

    <Stack
      v-if="blockingSetup"
      fill
      align="center"
    >
      <Box
        pad="6"
        max-width="560px"
        data-testid="dev-bootstrap-gate"
      >
          <Card
            pad="5"
            gap="4"
            tone="raised"
          >
            <UiHeading :level="2">
              {{ install.phase === 'needs-admin' ? 'Waiting for cluster setup' : 'Setting up Dev Extension…' }}
            </UiHeading>
            <UiText
              v-if="install.phase === 'needs-admin'"
              as="p"
              tone="muted"
            >
              A Rancher administrator needs to open the Dev Extension once to bootstrap its in-cluster services. This page will unlock automatically once setup completes.
            </UiText>
            <Stack
              v-else
              gap="4"
            >
              <UiText
                as="p"
                tone="muted"
              >
                Initializing in-cluster services before opening Quick Start. Nothing can fail while we wait for everything to become healthy.
              </UiText>
              <Row
                justify="between"
                align="center"
              >
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ installReadyCount }} of {{ install.steps.length }} ready
                </UiText>
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ installProgressPct }}%
                </UiText>
              </Row>
              <UiProgressBar :value="installProgressPct" />
              <Stack gap="3">
                <Row
                  v-for="s in install.steps"
                  :key="s.id"
                  gap="2"
                  align="start"
                >
                  <UiDot
                    :tone="s.status === 'ready' ? 'done' : s.status === 'failed' ? 'error' : s.status === 'running' ? 'accent' : 'muted'"
                    :pulse="s.status === 'running'"
                  />
                  <Stack
                    gap="1"
                    fill
                  >
                    <Row
                      gap="2"
                      align="baseline"
                      wrap
                    >
                      <UiText weight="medium">
                        {{ s.label }}
                      </UiText>
                      <Spacer />
                      <UiLink
                        v-if="s.href"
                        :href="s.href"
                        external
                        :title="`Open ${ s.resourceLabel } in Rancher`"
                      >
                        <Row
                          gap="1"
                          align="center"
                        >
                          <UiText
                            size="xs"
                            mono
                            tone="accent"
                          >
                            {{ s.resourceLabel }}
                          </UiText>
                          <UiIcon
                            name="icon-external-link"
                            size="xs"
                            tone="accent"
                          />
                        </Row>
                      </UiLink>
                    </Row>
                    <UiText
                      v-if="s.detail"
                      size="sm"
                      :tone="s.status === 'failed' ? 'error' : 'muted'"
                    >
                      {{ s.detail }}
                    </UiText>
                  </Stack>
                </Row>
              </Stack>
              <Row justify="end">
                <UiButton
                  variant="secondary"
                  size="small"
                  :disabled="install.retrying"
                  @click="retrySetup"
                >
                  {{ install.retrying ? 'Retrying…' : 'Retry setup' }}
                </UiButton>
              </Row>
            </Stack>
          </Card>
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
    </template>
  </AppShell>
</template>
