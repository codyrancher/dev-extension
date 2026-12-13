<script>
// Live Hooks `/hooks` manager page (`design.md` §3, Phase 5: Navigation, Pages, Tools, Shared code).
// Shows empty-state starter UiFeature tiles, New hook modal, Versions & diff modal, P-7 stock-page
// collision notice, admin-off states (`D10`, `S-12`), and kind-specific Delete dialogs (zero Cancel buttons per N4).
import { isAdminUser } from '@shell/store/type-map';
import { currentUserId, getMyHooksContext, OUR_VERSION } from '../api';
import { DEV_PRODUCT, BLANK_CLUSTER, HOOK_EDIT_ROUTE, TOOLS_ROUTE } from '../config/constants';
import { STOCK_ROUTES } from '../hooks/api-adapter';
import {
  hooksState,
  refreshMyHooks,
  openHooksWorkspaceFor,
  toggleHooksInTab,
  turnHooksOnForEveryone,
  toggleSingleHook,
  deleteSingleHook,
  saveSingleHook,
} from '../hooks/loader';
import { detectStockCollision } from '../hooks/page-lookup.mjs';
import {
  DEFAULT_TOOL_IMAGES,
  checkToolImageAllowed,
  checkUserToolsAccess,
  formatRunningWorkspacesMeta,
} from '../hooks/tool-yaml.mjs';
import {
  chatContextBudgetNotice,
  chatHookInjectLabel,
  chatHookSigilChip,
  hooksMenuView,
  hookDisplayTitle,
  failingHookRowLabel,
  hookDeleteCopy,
  hookStarterTemplate,
} from '../hooks/ui-state.mjs';
import { settingsSource } from '../settings-source';
import { allTools } from '../tools';
import HookNewModal from '../components/hooks/HookNewModal.vue';
import HookPromptHelp from '../components/hooks/HookPromptHelp.vue';
import HookVersionsModal from '../components/hooks/HookVersionsModal.vue';
import {
  Grid, Page, Row, Section, Stack, UiBadge, UiButton, UiDialog, UiEmptyState, UiFeature,
  UiList, UiListRow, UiQuote, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
} from '../ui';

const UNSTABLE_TOOLTIP = 'It uses Workbench\'s own modules, which any release can change. If a release breaks it, the original shows and your inbox says so.';
const STOCK_PATHS = Object.values(STOCK_ROUTES).map((r) => r.path);

function formatShortDate(iso) {
  if (!iso) {
    return '';
  }
  const d = new Date(iso);

  if (Number.isNaN(d.getTime())) {
    return '';
  }

  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default {
  name: 'HooksPage',

  components: {
    Grid, Page, Row, Section, Stack, UiBadge, UiButton, UiDialog, UiEmptyState, UiFeature,
    UiList, UiListRow, UiQuote, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
    HookNewModal, HookPromptHelp, HookVersionsModal,
  },

  data() {
    return {
      hooksState,
      settingsSource,
      userId:           '',
      runningTools:     [],
      hooksContext:     null,
      busyId:           '',
      newModalOpen:     false,
      newModalKind:     'page',
      newModalPath:     '',
      newModalTemplate: '',
      versionsHook:     null,
      confirmDelete:    null,
      deleting:         false,
      unstableTooltip:  UNSTABLE_TOOLTIP,
      workbenchVersion: OUR_VERSION,
    };
  },

  computed: {
    admin() {
      if (!this.$store?.state?.managementReady) {
        return false;
      }
      try {
        return !!isAdminUser(this.$store.getters);
      } catch {
        return false;
      }
    },

    menuView() {
      return hooksMenuView(this.hooksState, null, { admin: this.admin });
    },

    statusNotice() {
      const code = this.menuView.code;

      if (code === 'H7') {
        return {
          state: 'idle',
          text:  this.admin ? 'Hooks are off on this Rancher.' : 'An administrator turned hooks off on this Rancher.',
          fix:   'You can still edit your hooks; none runs until they are back on.',
        };
      }
      if (this.menuView.statusLine) {
        return this.menuView.statusLine;
      }
      if (code === 'H5' && this.menuView.note) {
        return { state: 'idle', text: this.menuView.note };
      }

      return null;
    },

    pageActions() {
      const opts = [
        { id: 'new-hook', label: 'New hook' },
        { id: 'open-workspace', label: 'Open your hooks workspace' },
      ];

      if (this.menuView.code === 'H5' || this.menuView.code === 'H6') {
        opts.push({ id: 'turn-on-tab', label: 'Turn hooks on in this tab' });
      }
      if (this.admin && this.menuView.code === 'H7') {
        opts.push({ id: 'turn-on-all', label: 'Turn hooks on for everyone' });
      }

      return opts;
    },

    emptyActions() {
      return [
        { id: 'new-hook', label: 'New hook' },
        { id: 'ask-agent', label: 'Ask your agent for one' },
      ];
    },

    allHooks() {
      return Array.isArray(this.hooksState.hooks) ? this.hooksState.hooks : [];
    },

    navHooks() {
      return this.sortRows(this.allHooks.filter((h) => h.kind === 'nav'));
    },

    toolsAccess() {
      return checkUserToolsAccess(this.settingsSource.settings, {
        admin:  this.admin,
        userId: this.userId,
        owner:  this.hooksState.lastOwner,
      });
    },

    canAddTools() {
      return this.toolsAccess.allowed;
    },

    allowedToolImages() {
      const list = this.settingsSource.settings?.hooksToolsImages;

      return Array.isArray(list) && list.length > 0 ? list : [...DEFAULT_TOOL_IMAGES];
    },

    pageHooks() {
      return this.sortRows(this.allHooks.filter((h) => h.kind === 'page'));
    },

    chatHooks() {
      return this.sortRows(this.allHooks.filter((h) => h.kind === 'chat'));
    },

    chatBudgetNotice() {
      return chatContextBudgetNotice(this.hooksContext);
    },

    toolHooks() {
      return this.sortRows(this.allHooks.filter((h) => h.kind === 'tool'));
    },

    moduleHooks() {
      return this.sortRows(this.allHooks.filter((h) => h.kind === 'module'));
    },

    deleteDialogCopy() {
      if (!this.confirmDelete) {
        return { title: '', message: '', confirmLabel: 'Delete' };
      }
      const hook = this.confirmDelete;
      const dependents = hook.kind === 'module'
        ? this.allHooks
          .filter((h) => h.id !== hook.id && typeof h.source === 'string' && new RegExp(`['"]\\.\\/${ hook.id }(?:\\.js)?['"]`).test(h.source))
          .map((h) => hookDisplayTitle(h))
        : [];
      const navHook = this.allHooks.find((h) => h.kind === 'nav');
      const inBar = Boolean(hook.kind === 'page' && navHook && typeof navHook.source === 'string' && navHook.source.includes(hook.id));
      const runningWorkspaces = hook.kind === 'tool' ? this.runningWorkspacesFor(hook) : [];

      return hookDeleteCopy(hook, { dependents, inBar, runningWorkspaces });
    },
  },

  watch: {
    'chatHooks.length'(len) {
      if (len > 0) {
        void this.refreshChatContext();
      } else {
        this.hooksContext = null;
      }
    },

    'hooksState.versionBump'() {
      if (this.chatHooks.length > 0) {
        void this.refreshChatContext();
      }
    },
  },

  mounted() {
    if (!this.hooksState.ready && !this.hooksState.loading) {
      void refreshMyHooks(false);
    }
    currentUserId().then((id) => {
      this.userId = id || '';
    }).catch(() => undefined);
    allTools().then((list) => {
      this.runningTools = Array.isArray(list) ? list : [];
    }).catch(() => undefined);
    if (this.chatHooks.length > 0) {
      void this.refreshChatContext();
    }
  },

  methods: {
    async refreshChatContext() {
      try {
        this.hooksContext = await getMyHooksContext();
      } catch {
        this.hooksContext = null;
      }
    },

    chatSigilChip(hook) {
      return chatHookSigilChip(hook?.sigil || hook?.id);
    },
    isHookFailing(hook) {
      const st = this.hooksState.statuses?.[hook.id];

      return Boolean(hook.enabled !== false && st && (st.state === 'failed' || (st.state === 'runtime-error' && !st.dismissed)));
    },

    sortRows(list) {
      return [...list].sort((a, b) => {
        const fa = this.isHookFailing(a) ? 0 : 1;
        const fb = this.isHookFailing(b) ? 0 : 1;

        if (fa !== fb) {
          return fa - fb;
        }

        return hookDisplayTitle(a).localeCompare(hookDisplayTitle(b));
      });
    },

    sectionFailCount(list) {
      return list.filter((h) => this.isHookFailing(h)).length;
    },

    displayTitle(hook) {
      return hookDisplayTitle(hook);
    },

    runningWorkspacesFor(hook) {
      const tk = String(hook?.toolKind || (hook?.id ? `u-${ hook.id }` : ''));

      if (!tk) {
        return [];
      }

      return (this.runningTools || [])
        .filter((t) => t && t.running && !t.memberOpenOnly && t.kind === tk && t.workspace)
        .map((t) => String(t.workspace));
    },

    rowMeta(hook) {
      const v = Number(hook.version || 1);

      if (hook.kind === 'tool') {
        const tk = String(hook.toolKind || `u-${ hook.id }`);
        const parts = [tk];

        if (hook.image) {
          parts.push(String(hook.image));
        }
        const runText = formatRunningWorkspacesMeta(this.runningWorkspacesFor(hook).length);

        if (runText) {
          parts.push(runText);
        }
        parts.push(`v${ v }`);

        return parts.join(' · ');
      }
      if (hook.kind === 'chat') {
        return `Chat block · ${ chatHookInjectLabel(hook.injectContext) } · v${ v }`;
      }
      if (hook.kind === 'nav') {
        const form = hook.format === 'code' ? 'as code' : 'as a list';

        return `Navigation · v${ v } · ${ form }`;
      }
      if (hook.kind === 'module') {
        return `Shared code · v${ v }`;
      }
      const p = hook.path ? `/${ hook.path }` : '/';

      return hook.replaces
        ? `Replaces the original · ${ p } · v${ v }`
        : `New page · ${ p } · v${ v }`;
    },

    rowBadge(hook) {
      if (hook.adminDisabled || this.hooksState.adminOffBy || hook.enabled === false) {
        return { label: 'Off', tone: 'idle' };
      }
      if (hook.kind === 'tool') {
        if (!this.toolsAccess.allowed) {
          return { label: 'Not allowed for you', tone: 'idle' };
        }
        if (hook.image && !checkToolImageAllowed(hook.image, this.allowedToolImages).allowed) {
          return { label: 'Image not allowed', tone: 'error' };
        }

        return { label: 'On', tone: 'done' };
      }
      const st = this.hooksState.statuses?.[hook.id];

      if (st?.state === 'failed') {
        return { label: 'Failed', tone: 'error' };
      }
      if (st?.state === 'runtime-error' && !st.dismissed) {
        return { label: 'Error', tone: 'attention' };
      }

      return { label: 'On', tone: 'done' };
    },

    rowFailure(hook) {
      if (hook.adminDisabled) {
        const by = hook.adminDisabledBy || 'An administrator';
        const onDate = formatShortDate(hook.adminDisabledAt);

        return {
          state: 'idle',
          text:  `${ by } turned it off${ onDate ? ` on ${ onDate }` : '' }.`,
          quote: String(hook.adminDisabledReason || ''),
          fix:   'Only an administrator can turn it back on. You can still edit and save it.',
          mono:  false,
        };
      }
      if (hook.enabled === false) {
        return null;
      }
      if (hook.kind === 'tool') {
        if (!this.toolsAccess.allowed) {
          return {
            state: 'idle',
            text:  this.toolsAccess.clusterOff
              ? 'An administrator turned off people\'s own tools, so it cannot start.'
              : 'An administrator has not let you add tools, so it cannot start.',
            quote: '',
            fix:   '',
            mono:  false,
          };
        }
        if (hook.image) {
          const check = checkToolImageAllowed(hook.image, this.allowedToolImages);

          if (!check.allowed) {
            return {
              state: 'error',
              text:  `Its image is from ${ check.registry }, which is not on this Rancher's list, so it cannot start.`,
              quote: '',
              fix:   '',
              mono:  false,
            };
          }
        }

        return null;
      }
      const st = this.hooksState.statuses?.[hook.id];

      if (!st || (st.state !== 'failed' && !(st.state === 'runtime-error' && !st.dismissed))) {
        return null;
      }

      return {
        state: st.state === 'runtime-error' ? 'warn' : 'error',
        text:  failingHookRowLabel(hook, st),
        quote: String(st.runtimeError || st.error || ''),
        fix:   '',
        mono:  true,
      };
    },

    rowCollision(hook) {
      return detectStockCollision(hook, STOCK_PATHS);
    },

    rowOptions(hook) {
      const opts = [
        { id: 'edit', label: 'Edit' },
        { id: 'edit-agent', label: 'Edit with your agent' },
      ];
      const st = this.hooksState.statuses?.[hook.id];

      if (hook.kind === 'page' && hook.enabled !== false && !hook.adminDisabled && !this.hooksState.adminOffBy && (!st || st.state === 'ok') && hook.path) {
        opts.push({ id: 'open-page', label: 'Open the page' });
      } else if (hook.kind === 'tool') {
        opts.push({ id: 'open-tools', label: 'Open on the Tools page' });
      }
      opts.push({ id: 'versions', label: 'Versions' });
      if (!hook.adminDisabled && !(hook.enabled === false && this.hooksState.adminOffBy)) {
        opts.push({ id: 'toggle', label: hook.enabled === false ? 'Turn on' : 'Turn off' });
      }
      opts.push({ id: 'delete', label: 'Delete' });

      return opts;
    },

    openEditor(hookId) {
      this.$router?.push?.({
        name:   HOOK_EDIT_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id: hookId },
      });
    },

    openNewModal(kind = 'page', initialPath = '', initialTemplate = '') {
      this.newModalKind = kind;
      this.newModalPath = initialPath;
      this.newModalTemplate = initialTemplate;
      this.newModalOpen = true;
    },

    async startNavHook() {
      const existing = this.allHooks.find((h) => h.kind === 'nav');

      if (existing) {
        this.openEditor(existing.id);

        return;
      }
      const source = hookStarterTemplate({ kind: 'nav' });

      await saveSingleHook('nav', {
        kind:    'nav',
        title:   'Bar and menu',
        source,
        savedBy: 'editor',
      });
      this.openEditor('nav');
    },

    async onPageAction(id) {
      if (id === 'new-hook') {
        this.openNewModal('page', '');
      } else if (id === 'open-workspace' || id === 'ask-agent') {
        await openHooksWorkspaceFor('').catch(() => undefined);
      } else if (id === 'turn-on-tab') {
        await toggleHooksInTab(true).catch(() => undefined);
      } else if (id === 'turn-on-all') {
        await turnHooksOnForEveryone().catch(() => undefined);
      }
    },

    async onRowAction(hook, id) {
      if (id === 'edit') {
        this.openEditor(hook.id);

        return;
      }
      if (id === 'edit-agent') {
        await openHooksWorkspaceFor(hook.id).catch(() => undefined);

        return;
      }
      if (id === 'open-page' && hook.path) {
        this.$router?.push?.(`/${ DEV_PRODUCT }/c/${ BLANK_CLUSTER }/${ hook.path }`);

        return;
      }
      if (id === 'open-tools') {
        this.$router?.push?.({
          name:   TOOLS_ROUTE,
          params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
        });

        return;
      }
      if (id === 'versions') {
        this.versionsHook = hook;

        return;
      }
      if (id === 'delete') {
        this.confirmDelete = hook;

        return;
      }
      if (id === 'toggle') {
        this.busyId = hook.id;
        try {
          await toggleSingleHook(hook.id, hook.enabled === false);
        } finally {
          this.busyId = '';
        }
      }
    },

    onCreated({ id }) {
      this.newModalOpen = false;
      this.openEditor(id);
    },

    onOpenVersion({ hookId, version }) {
      this.$router?.push?.({
        name:   HOOK_EDIT_ROUTE,
        params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id: hookId },
        query:  version ? { version: String(version) } : undefined,
      });
    },

    async confirmRemove() {
      if (!this.confirmDelete || this.deleting) {
        return;
      }
      this.deleting = true;
      try {
        await deleteSingleHook(this.confirmDelete.id);
        this.confirmDelete = null;
      } finally {
        this.deleting = false;
      }
    },
  },
};
</script>

<template>
  <Page
    title="Hooks"
    lede="Change your own Workbench: replace a page, add one, change the bar and the menu, add a tool, or add a chat block. Only you see your hooks."
    phone-actions="foot"
    width="content"
    data-testid="dev-hooks-page"
  >
    <template
      v-if="!hooksState.loadError && !hooksState.loading && allHooks.length > 0"
      #actions
    >
      <UiSplitButton
        variant="primary"
        :options="pageActions"
        label="New hook"
        testid="dev-hooks-new-action"
        @pick="onPageAction"
      >
        New hook
      </UiSplitButton>
    </template>

    <Stack gap="4">
      <UiStatusLine
        v-if="statusNotice"
        :state="statusNotice.state"
        data-testid="dev-hooks-status-notice"
      >
        {{ statusNotice.text }}
        <template
          v-if="statusNotice.quote"
          #quote
        >
          <UiQuote :mono="false">
            {{ statusNotice.quote }}
          </UiQuote>
        </template>
        <template
          v-if="statusNotice.fix"
          #fix
        >
          {{ statusNotice.fix }}
        </template>
      </UiStatusLine>

      <UiStatusLine
        v-if="hooksState.loadError"
        state="error"
        strong
        data-testid="dev-hooks-load-error"
      >
        Your hooks could not be read.
        <template #fix>
          Trying again in a moment.
        </template>
      </UiStatusLine>

      <template v-else-if="hooksState.loading">
        <Section
          title="Navigation"
          boxed
          aria-busy="true"
          data-testid="dev-hooks-loading"
        >
          <Stack gap="3">
            <UiSkeleton width="62%" />
          </Stack>
        </Section>
        <Section
          title="Pages"
          boxed
          aria-busy="true"
        >
          <Stack gap="3">
            <UiSkeleton width="72%" />
            <UiSkeleton width="58%" />
          </Stack>
        </Section>
      </template>

      <Stack
        v-else-if="allHooks.length === 0"
        gap="5"
        data-testid="dev-hooks-empty"
      >
        <UiEmptyState
          icon="icon-code"
          title="No hooks yet"
          description="A hook changes your own Workbench, and only yours. Start from one of these, or ask your agent."
        >
          <template #actions>
            <Row
              gap="2"
              align="center"
              justify="center"
            >
              <UiSplitButton
                variant="primary"
                :options="emptyActions"
                label="New hook"
                testid="dev-hooks-empty-action"
                @pick="onPageAction"
              >
                New hook
              </UiSplitButton>
              <HookPromptHelp
                kind="hook"
                mode="create"
                testid="dev-hooks-empty-help"
              />
            </Row>
          </template>
        </UiEmptyState>

        <Grid
          :cols="3"
          gap="4"
          data-testid="dev-hooks-empty-tiles"
        >
          <UiFeature
            icon="icon-list-flat"
            hue="blue"
            title="Your own My Work"
            interactive
            data-testid="dev-hooks-tile-my-work"
            @select="openNewModal('page', 'my-work')"
          >
            Replace My Work with a page you write, using the same widgets.
          </UiFeature>
          <UiFeature
            icon="icon-code"
            hue="green"
            title="A page of your own"
            interactive
            data-testid="dev-hooks-tile-new-page"
            @select="openNewModal('page', '')"
          >
            Add a page at an address you choose, with a place in the bar.
          </UiFeature>
          <UiFeature
            icon="icon-menu"
            hue="violet"
            title="Your bar and menu"
            interactive
            data-testid="dev-hooks-tile-nav"
            @select="startNavHook"
          >
            Rename, hide, move or add entries.
          </UiFeature>
          <UiFeature
            icon="icon-comment"
            hue="teal"
            title="A chat block"
            interactive
            data-testid="dev-hooks-tile-chat"
            @select="openNewModal('chat', '', '')"
          >
            Turn a structured block from your agent into interactive UI in chat.
          </UiFeature>
          <UiFeature
            v-if="canAddTools"
            icon="icon-extension"
            hue="orange"
            title="A tool"
            interactive
            data-testid="dev-hooks-tile-tool"
            @select="openNewModal('tool', '')"
          >
            A container your agents can start for one of your workspaces.
          </UiFeature>
        </Grid>
      </Stack>

      <template v-else>
        <Section
          title="Navigation"
          boxed
          data-testid="dev-hooks-section-nav"
        >
          <template #badges>
            <HookPromptHelp
              kind="nav"
              mode="create"
              testid="dev-hooks-help-nav"
            />
          </template>
          <template
            v-if="sectionFailCount(navHooks) > 0"
            #meta
          >
            <UiBadge tone="error">
              {{ sectionFailCount(navHooks) }} failing
            </UiBadge>
          </template>

          <UiList v-if="navHooks.length > 0">
            <UiListRow
              v-for="hook in navHooks"
              :key="hook.id"
              :data-testid="`dev-hooks-row-${ hook.id }`"
            >
              <template #title>
                <Row
                  gap="2"
                  align="center"
                >
                  <UiBadge :tone="rowBadge(hook).tone">
                    {{ rowBadge(hook).label }}
                  </UiBadge>
                  <UiBadge
                    v-if="hook.unstable"
                    tone="attention"
                    :title="unstableTooltip"
                  >
                    Unstable
                  </UiBadge>
                  <UiText weight="semibold">
                    {{ displayTitle(hook) }}
                  </UiText>
                </Row>
              </template>

              <template #meta>
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ rowMeta(hook) }}
                </UiText>
              </template>

              <template #actions>
                <UiSplitButton
                  variant="secondary"
                  small
                  fit
                  :options="rowOptions(hook)"
                  :disabled="busyId === hook.id"
                  label="Edit"
                  :testid="`dev-hooks-row-action-${ hook.id }`"
                  @pick="(id) => onRowAction(hook, id)"
                >
                  Edit
                </UiSplitButton>
              </template>

              <template
                v-if="rowFailure(hook)"
                #detail
              >
                <UiStatusLine :state="rowFailure(hook).state">
                  {{ rowFailure(hook).text }}
                  <template
                    v-if="rowFailure(hook).quote"
                    #quote
                  >
                    <UiQuote :mono="rowFailure(hook).mono !== false">
                      {{ rowFailure(hook).quote }}
                    </UiQuote>
                  </template>
                  <template
                    v-if="rowFailure(hook).fix"
                    #fix
                  >
                    {{ rowFailure(hook).fix }}
                  </template>
                </UiStatusLine>
              </template>
            </UiListRow>
          </UiList>

          <UiList v-else>
            <UiListRow data-testid="dev-hooks-row-nav-default">
              <template #title>
                <UiText weight="semibold">
                  Bar and menu
                </UiText>
              </template>
              <template #meta>
                <UiText
                  size="sm"
                  tone="muted"
                >
                  Workbench's original bar and menu
                </UiText>
              </template>
              <template #actions>
                <UiButton
                  variant="secondary"
                  small
                  data-testid="dev-hooks-start-nav"
                  @click="startNavHook"
                >
                  Edit
                </UiButton>
              </template>
            </UiListRow>
          </UiList>
        </Section>

        <Section
          v-if="pageHooks.length > 0"
          title="Pages"
          boxed
          data-testid="dev-hooks-section-pages"
        >
          <template #badges>
            <HookPromptHelp
              kind="page"
              mode="create"
              testid="dev-hooks-help-page"
            />
          </template>
          <template
            v-if="sectionFailCount(pageHooks) > 0"
            #meta
          >
            <UiBadge tone="error">
              {{ sectionFailCount(pageHooks) }} failing
            </UiBadge>
          </template>

          <UiList>
            <UiListRow
              v-for="hook in pageHooks"
              :key="hook.id"
              :data-testid="`dev-hooks-row-${ hook.id }`"
            >
              <template #title>
                <Row
                  gap="2"
                  align="center"
                >
                  <UiBadge :tone="rowBadge(hook).tone">
                    {{ rowBadge(hook).label }}
                  </UiBadge>
                  <UiBadge
                    v-if="hook.unstable"
                    tone="attention"
                    :title="unstableTooltip"
                  >
                    Unstable
                  </UiBadge>
                  <UiText weight="semibold">
                    {{ displayTitle(hook) }}
                  </UiText>
                </Row>
              </template>

              <template #meta>
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ rowMeta(hook) }}
                </UiText>
              </template>

              <template #actions>
                <UiSplitButton
                  variant="secondary"
                  small
                  fit
                  :pulse="Boolean(rowCollision(hook))"
                  :options="rowOptions(hook)"
                  :disabled="busyId === hook.id"
                  label="Edit"
                  :testid="`dev-hooks-row-action-${ hook.id }`"
                  @pick="(id) => onRowAction(hook, id)"
                >
                  Edit
                </UiSplitButton>
              </template>

              <template
                v-if="rowFailure(hook) || rowCollision(hook)"
                #detail
              >
                <Stack gap="2">
                  <UiStatusLine
                    v-if="rowCollision(hook)"
                    state="info"
                    :data-testid="`dev-hooks-collision-${ hook.id }`"
                  >
                    Workbench {{ workbenchVersion }} added its own page at /{{ rowCollision(hook).path }}. Yours is still shown.
                  </UiStatusLine>
                  <UiStatusLine
                    v-if="rowFailure(hook)"
                    :state="rowFailure(hook).state"
                  >
                    {{ rowFailure(hook).text }}
                    <template
                      v-if="rowFailure(hook).quote"
                      #quote
                    >
                      <UiQuote :mono="rowFailure(hook).mono !== false">
                        {{ rowFailure(hook).quote }}
                      </UiQuote>
                    </template>
                    <template
                      v-if="rowFailure(hook).fix"
                      #fix
                    >
                      {{ rowFailure(hook).fix }}
                    </template>
                  </UiStatusLine>
                </Stack>
              </template>
            </UiListRow>
          </UiList>
        </Section>

        <Section
          title="Chat blocks"
          boxed
          data-testid="dev-hooks-section-chat"
        >
          <template #badges>
            <HookPromptHelp
              kind="chat"
              mode="create"
              testid="dev-hooks-help-chat"
            />
          </template>
          <template
            v-if="sectionFailCount(chatHooks) > 0 || chatBudgetNotice.warn"
            #meta
          >
            <Row
              gap="2"
              align="center"
            >
              <UiBadge
                v-if="sectionFailCount(chatHooks) > 0"
                tone="error"
              >
                {{ sectionFailCount(chatHooks) }} failing
              </UiBadge>
              <UiBadge
                v-if="chatBudgetNotice.warn"
                tone="attention"
                data-testid="dev-hooks-chat-budget-badge"
              >
                Context over budget
              </UiBadge>
            </Row>
          </template>

          <Stack gap="3">
            <UiStatusLine
              v-if="chatBudgetNotice.warn"
              state="warn"
              data-testid="dev-hooks-chat-budget-notice"
            >
              {{ chatBudgetNotice.text }}
            </UiStatusLine>

            <UiList v-if="chatHooks.length > 0">
              <UiListRow
                v-for="hook in chatHooks"
                :key="hook.id"
                :data-testid="`dev-hooks-row-${ hook.id }`"
              >
                <template #title>
                  <Row
                    gap="2"
                    align="center"
                    wrap
                  >
                    <UiBadge :tone="rowBadge(hook).tone">
                      {{ rowBadge(hook).label }}
                    </UiBadge>
                    <UiBadge
                      v-if="hook.unstable"
                      tone="attention"
                      :title="unstableTooltip"
                    >
                      Unstable
                    </UiBadge>
                    <UiText weight="semibold">
                      {{ displayTitle(hook) }}
                    </UiText>
                    <UiBadge
                      v-if="chatSigilChip(hook)"
                      tone="idle"
                    >
                      <UiText
                        mono
                        size="xs"
                      >
                        {{ chatSigilChip(hook) }}
                      </UiText>
                    </UiBadge>
                  </Row>
                </template>

                <template #meta>
                  <Stack gap="1">
                    <UiText
                      size="sm"
                      tone="muted"
                    >
                      {{ rowMeta(hook) }}
                    </UiText>
                    <UiText
                      v-if="hook.description"
                      size="xs"
                      tone="muted"
                      truncate
                    >
                      {{ hook.description }}
                    </UiText>
                  </Stack>
                </template>

                <template #actions>
                  <UiSplitButton
                    variant="secondary"
                    small
                    fit
                    :options="rowOptions(hook)"
                    :disabled="busyId === hook.id"
                    label="Edit"
                    :testid="`dev-hooks-row-action-${ hook.id }`"
                    @pick="(id) => onRowAction(hook, id)"
                  >
                    Edit
                  </UiSplitButton>
                </template>

                <template
                  v-if="rowFailure(hook)"
                  #detail
                >
                  <UiStatusLine :state="rowFailure(hook).state">
                    {{ rowFailure(hook).text }}
                    <template
                      v-if="rowFailure(hook).quote"
                      #quote
                    >
                      <UiQuote :mono="rowFailure(hook).mono !== false">
                        {{ rowFailure(hook).quote }}
                      </UiQuote>
                    </template>
                    <template
                      v-if="rowFailure(hook).fix"
                      #fix
                    >
                      {{ rowFailure(hook).fix }}
                    </template>
                  </UiStatusLine>
                </template>
              </UiListRow>
            </UiList>

            <Row
              v-else
              gap="3"
              align="center"
              justify="between"
              wrap
              data-testid="dev-hooks-chat-empty"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                No chat blocks yet. Add one to render custom cards, previews, or forms right inside a conversation.
              </UiText>
              <UiButton
                variant="secondary"
                small
                data-testid="dev-hooks-new-chat"
                @click="openNewModal('chat', '', '')"
              >
                New chat block
              </UiButton>
            </Row>
          </Stack>
        </Section>

        <Section
          v-if="toolHooks.length > 0"
          title="Tools"
          boxed
          data-testid="dev-hooks-section-tools"
        >
          <template
            v-if="canAddTools"
            #badges
          >
            <HookPromptHelp
              kind="tool"
              mode="create"
              testid="dev-hooks-help-tool"
            />
          </template>
          <UiList>
            <UiListRow
              v-for="hook in toolHooks"
              :key="hook.id"
              :data-testid="`dev-hooks-row-${ hook.id }`"
            >
              <template #title>
                <Row
                  gap="2"
                  align="center"
                >
                  <UiBadge :tone="rowBadge(hook).tone">
                    {{ rowBadge(hook).label }}
                  </UiBadge>
                  <UiText weight="semibold">
                    {{ displayTitle(hook) }}
                  </UiText>
                </Row>
              </template>

              <template #meta>
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ rowMeta(hook) }}
                </UiText>
              </template>

              <template #actions>
                <UiSplitButton
                  variant="secondary"
                  small
                  fit
                  :options="rowOptions(hook)"
                  :disabled="busyId === hook.id"
                  label="Edit"
                  :testid="`dev-hooks-row-action-${ hook.id }`"
                  @pick="(id) => onRowAction(hook, id)"
                >
                  Edit
                </UiSplitButton>
              </template>

              <template
                v-if="rowFailure(hook)"
                #detail
              >
                <UiStatusLine :state="rowFailure(hook).state">
                  {{ rowFailure(hook).text }}
                  <template
                    v-if="rowFailure(hook).quote"
                    #quote
                  >
                    <UiQuote :mono="rowFailure(hook).mono !== false">
                      {{ rowFailure(hook).quote }}
                    </UiQuote>
                  </template>
                  <template
                    v-if="rowFailure(hook).fix"
                    #fix
                  >
                    {{ rowFailure(hook).fix }}
                  </template>
                </UiStatusLine>
              </template>
            </UiListRow>
          </UiList>
        </Section>

        <Section
          v-if="moduleHooks.length > 0"
          title="Shared code"
          boxed
          data-testid="dev-hooks-section-modules"
        >
          <template #badges>
            <HookPromptHelp
              kind="module"
              mode="create"
              testid="dev-hooks-help-module"
            />
          </template>
          <template
            v-if="sectionFailCount(moduleHooks) > 0"
            #meta
          >
            <UiBadge tone="error">
              {{ sectionFailCount(moduleHooks) }} failing
            </UiBadge>
          </template>

          <UiList>
            <UiListRow
              v-for="hook in moduleHooks"
              :key="hook.id"
              :data-testid="`dev-hooks-row-${ hook.id }`"
            >
              <template #title>
                <Row
                  gap="2"
                  align="center"
                >
                  <UiBadge :tone="rowBadge(hook).tone">
                    {{ rowBadge(hook).label }}
                  </UiBadge>
                  <UiBadge
                    v-if="hook.unstable"
                    tone="attention"
                    :title="unstableTooltip"
                  >
                    Unstable
                  </UiBadge>
                  <UiText weight="semibold">
                    {{ displayTitle(hook) }}
                  </UiText>
                </Row>
              </template>

              <template #meta>
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ rowMeta(hook) }}
                </UiText>
              </template>

              <template #actions>
                <UiSplitButton
                  variant="secondary"
                  small
                  fit
                  :options="rowOptions(hook)"
                  :disabled="busyId === hook.id"
                  label="Edit"
                  :testid="`dev-hooks-row-action-${ hook.id }`"
                  @pick="(id) => onRowAction(hook, id)"
                >
                  Edit
                </UiSplitButton>
              </template>

              <template
                v-if="rowFailure(hook)"
                #detail
              >
                <UiStatusLine :state="rowFailure(hook).state">
                  {{ rowFailure(hook).text }}
                  <template
                    v-if="rowFailure(hook).quote"
                    #quote
                  >
                    <UiQuote :mono="rowFailure(hook).mono !== false">
                      {{ rowFailure(hook).quote }}
                    </UiQuote>
                  </template>
                  <template
                    v-if="rowFailure(hook).fix"
                    #fix
                  >
                    {{ rowFailure(hook).fix }}
                  </template>
                </UiStatusLine>
              </template>
            </UiListRow>
          </UiList>
        </Section>
      </template>
    </Stack>

    <HookNewModal
      v-if="newModalOpen"
      :initial-kind="newModalKind"
      :initial-path="newModalPath"
      :initial-template="newModalTemplate"
      @close="newModalOpen = false"
      @created="onCreated"
    />

    <HookVersionsModal
      v-if="versionsHook"
      :hook="versionsHook"
      @close="versionsHook = null"
      @open-version="onOpenVersion"
    />

    <UiDialog
      v-if="confirmDelete"
      :title="deleteDialogCopy.title"
      :message="deleteDialogCopy.message"
      :confirm-label="deleteDialogCopy.confirmLabel"
      danger
      :busy="deleting"
      @confirm="confirmRemove"
      @cancel="confirmDelete = null"
    />
  </Page>
</template>
