<script>
// Live Hooks `/hooks` manager page — agent-first with clickable example prompts that open the
// global conversation via `promptAgentWith(...)`. Shows installed hooks across all 5 kinds
// (Navigation, Pages, Chat blocks, Tools, Shared code), agent-sharing & Skill metadata, 16 KiB
// budget notice, Versions modal, P-7 stock-page collision notice, admin-off states, and Delete dialogs.
import { isAdminUser } from '@shell/store/type-map';
import {
  currentUserId, getMyHooksContext, OUR_VERSION,
  readMyHooksRepo, saveMyHooksRepo, pushMyHooksRepo, pullMyHooksRepo,
} from '../api';
import { DEV_PRODUCT, BLANK_CLUSTER, MY_WORK_ROUTE, TOOLS_ROUTE } from '../config/constants';
import { STOCK_ROUTES } from '../hooks/api-adapter';
import {
  hooksState,
  refreshMyHooks,
  toggleHooksInTab,
  turnHooksOnForEveryone,
  toggleSingleHook,
  deleteSingleHook,
} from '../hooks/loader';
import { detectStockCollision } from '../hooks/page-lookup.mjs';
import { hookPromptHelp } from '../hooks/prompt-help.mjs';
import {
  DEFAULT_TOOL_IMAGES,
  checkToolImageAllowed,
  checkUserToolsAccess,
  formatRunningWorkspacesMeta,
} from '../hooks/tool-yaml.mjs';
import {
  chatContextBudgetNotice,
  chatHookSigilChip,
  hookAgentMetaParts,
  hooksMenuView,
  hookDisplayTitle,
  failingHookRowLabel,
  hookDeleteCopy,
} from '../hooks/ui-state.mjs';
import { promptAgentWith } from '../overlay';
import { settingsSource } from '../settings-source';
import { allTools } from '../tools';
import HookPromptHelp from '../components/hooks/HookPromptHelp.vue';
import HookVersionsModal from '../components/hooks/HookVersionsModal.vue';
import {
  Page, Row, Section, Stack, UiBadge, UiButton, UiDialog, UiInput, UiLink,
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

  props: {
    /** Rendered inside Tools' Hooks tab rather than as a standalone Page. */
    embedded: {
      type:    Boolean,
      default: false,
    },
  },

  components: {
    Page, Row, Section, Stack, UiBadge, UiButton, UiDialog, UiInput, UiLink,
    UiList, UiListRow, UiQuote, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
    HookPromptHelp, HookVersionsModal,
  },

  data() {
    return {
      hooksState,
      settingsSource,
      userId:           '',
      runningTools:     [],
      hooksContext:     null,
      busyId:           '',
      promptError:      '',
      versionsHook:     null,
      confirmDelete:    null,
      deleting:         false,
      unstableTooltip:  UNSTABLE_TOOLTIP,
      workbenchVersion: OUR_VERSION,
      repoInput:        '',
      repoState:        null,
      repoBusy:         '',
      repoNotice:       '',
      repoError:        '',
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
          fix:   'None runs until they are back on.',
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
        { id: 'ask-agent', label: 'Ask an agent' },
      ];

      if (this.menuView.code === 'H5' || this.menuView.code === 'H6') {
        opts.push({ id: 'turn-on-tab', label: 'Turn hooks on in this tab' });
      }
      if (this.admin && this.menuView.code === 'H7') {
        opts.push({ id: 'turn-on-all', label: 'Turn hooks on for everyone' });
      }

      return opts;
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

    widgetHooks() {
      return this.sortRows(this.allHooks.filter((h) => h.kind === 'widget'));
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
    'allHooks.length'(len) {
      if (len > 0) {
        void this.refreshChatContext();
      } else {
        this.hooksContext = null;
      }
    },

    'hooksState.versionBump'() {
      if (this.allHooks.length > 0) {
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
    if (this.allHooks.length > 0) {
      void this.refreshChatContext();
    }
    void this.loadHooksRepo();
  },

  methods: {
    async loadHooksRepo() {
      try {
        const res = await readMyHooksRepo();

        this.repoState = res || null;
        this.repoInput = String(res?.repo || '');
      } catch {
        this.repoState = null;
      }
    },

    async onSaveHooksRepo() {
      this.repoBusy = 'save';
      this.repoError = '';
      this.repoNotice = '';
      try {
        const res = await saveMyHooksRepo(this.repoInput.trim());

        this.repoState = res || null;
        this.repoInput = String(res?.repo || '');
        this.repoNotice = this.repoInput ? `Saved ${ this.repoInput }.` : 'Cleared hooks repository.';
      } catch (e) {
        this.repoError = e?.message || String(e);
      } finally {
        this.repoBusy = '';
      }
    },

    async onPushHooksRepo() {
      const repo = this.repoInput.trim();

      if (!repo) {
        this.repoError = 'Enter a private GitHub repository (owner/name) first.';

        return;
      }
      this.repoBusy = 'push';
      this.repoError = '';
      this.repoNotice = '';
      try {
        const res = await pushMyHooksRepo({ repo });

        this.repoState = res?.state || this.repoState;
        this.repoInput = String(res?.repo || repo);
        this.repoNotice = res?.changed
          ? `Pushed ${ res.hookCount } hook${ res.hookCount === 1 ? '' : 's' } to ${ res.repo } (${ String(res.commit || '').slice(0, 7) }).`
          : `Already up to date with ${ res?.repo || repo }.`;
      } catch (e) {
        this.repoError = e?.message || String(e);
      } finally {
        this.repoBusy = '';
      }
    },

    async onPullHooksRepo() {
      const repo = this.repoInput.trim();

      if (!repo) {
        this.repoError = 'Enter a private GitHub repository (owner/name) first.';

        return;
      }
      this.repoBusy = 'pull';
      this.repoError = '';
      this.repoNotice = '';
      try {
        const res = await pullMyHooksRepo({ repo });

        this.repoState = res?.state || this.repoState;
        this.repoInput = String(res?.repo || repo);
        const count = Array.isArray(res?.applied) ? res.applied.length : 0;

        this.repoNotice = `Pulled ${ count } hook${ count === 1 ? '' : 's' } from ${ res?.repo || repo }.`;
        await refreshMyHooks(true);
      } catch (e) {
        this.repoError = e?.message || String(e);
      } finally {
        this.repoBusy = '';
      }
    },
    async refreshChatContext() {
      try {
        this.hooksContext = await getMyHooksContext();
      } catch {
        this.hooksContext = null;
      }
    },

    async sendAgentPrompt(prompt, tag) {
      this.promptError = '';
      try {
        await promptAgentWith(prompt, tag, 'Prompting an agent starts your coding agent.');
      } catch (e) {
        this.promptError = e instanceof Error ? e.message : String(e);
      }
    },

    async runExamplePrompt(example) {
      if (!example?.prompt) {
        return;
      }
      await this.sendAgentPrompt(example.prompt, example.tag || `hooks-${ example.id || 'example' }`);
    },

    async askNewHook(kind = 'hook') {
      const spec = hookPromptHelp({ kind, mode: 'create' });

      await this.sendAgentPrompt(spec.prompt, `hooks-${ spec.tag }`);
    },

    async editHookWithAgent(hook) {
      if (!hook) {
        return;
      }
      const spec = hookPromptHelp({
        kind:   hook.kind || 'hook',
        mode:   'edit',
        hookId: hook.id,
      });

      await this.sendAgentPrompt(spec.prompt, `hooks-edit-${ hook.id }`);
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

    isPersonalToolRunning(hook) {
      const tk = String(hook?.toolKind || (hook?.id ? `u-${ hook.id }` : ''));

      if (!tk) {
        return false;
      }

      return (this.runningTools || []).some((t) => (
        t
        && t.running
        && !t.memberOpenOnly
        && t.kind === tk
        && (t.personal || t.scope === 'personal' || !t.workspace || t.workspace === 'me')
      ));
    },

    runningWorkspacesFor(hook) {
      const tk = String(hook?.toolKind || (hook?.id ? `u-${ hook.id }` : ''));

      if (!tk) {
        return [];
      }
      if (hook?.scope === 'personal') {
        return this.isPersonalToolRunning(hook) ? ['me'] : [];
      }

      return (this.runningTools || [])
        .filter((t) => t && t.running && !t.memberOpenOnly && t.kind === tk && t.workspace)
        .map((t) => String(t.workspace));
    },

    rowMeta(hook) {
      const v = Number(hook.version || 1);
      const agentParts = hookAgentMetaParts(hook);

      if (hook.kind === 'tool') {
        const tk = String(hook.toolKind || `u-${ hook.id }`);
        const parts = [tk];

        if (hook.image) {
          parts.push(String(hook.image));
        }
        if (hook.scope === 'personal') {
          parts.push('Personal', this.isPersonalToolRunning(hook) ? 'Running' : 'Stopped');
        } else {
          const runText = formatRunningWorkspacesMeta(this.runningWorkspacesFor(hook).length);

          if (runText) {
            parts.push(runText);
          }
        }
        parts.push(...agentParts, `v${ v }`);

        return parts.join(' · ');
      }
      if (hook.kind === 'widget') {
        return ['My Work widget', hook.id, ...agentParts, `v${ v }`].join(' · ');
      }
      if (hook.kind === 'chat') {
        return ['Chat block', ...agentParts, `v${ v }`].join(' · ');
      }
      if (hook.kind === 'nav') {
        const form = hook.format === 'code' ? 'as code' : 'as a list';

        return ['Navigation', `v${ v }`, form, ...agentParts].join(' · ');
      }
      if (hook.kind === 'module') {
        return ['Shared code', ...agentParts, `v${ v }`].join(' · ');
      }
      const p = hook.path ? `/${ hook.path }` : '/';
      const base = hook.replaces ? 'Replaces the original' : 'New page';

      return [base, p, ...agentParts, `v${ v }`].join(' · ');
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
          fix:   'Only an administrator can turn it back on.',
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
        { id: 'edit-agent', label: 'Edit with an agent' },
      ];
      const st = this.hooksState.statuses?.[hook.id];

      if (hook.kind === 'page' && hook.enabled !== false && !hook.adminDisabled && !this.hooksState.adminOffBy && (!st || st.state === 'ok') && hook.path) {
        opts.push({ id: 'open-page', label: 'Open the page' });
      } else if (hook.kind === 'widget' && hook.enabled !== false && !hook.adminDisabled && !this.hooksState.adminOffBy && (!st || st.state === 'ok')) {
        opts.push({ id: 'open-my-work', label: 'Open My Work' });
        opts.push({ id: 'add-to-my-work', label: 'Add to My Work' });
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

    async onPageAction(id) {
      if (id === 'ask-agent') {
        await this.askNewHook('hook');
      } else if (id === 'turn-on-tab') {
        await toggleHooksInTab(true).catch(() => undefined);
      } else if (id === 'turn-on-all') {
        await turnHooksOnForEveryone().catch(() => undefined);
      }
    },

    async onRowAction(hook, id) {
      if (id === 'edit-agent') {
        await this.editHookWithAgent(hook);

        return;
      }
      if (id === 'open-page' && hook.path) {
        this.$router?.push?.(`/${ DEV_PRODUCT }/c/${ BLANK_CLUSTER }/${ hook.path }`);

        return;
      }
      if (id === 'open-my-work') {
        this.$router?.push?.({
          name:   MY_WORK_ROUTE,
          params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
        });

        return;
      }
      if (id === 'add-to-my-work') {
        await this.sendAgentPrompt(
          `Add my My Work widget hook ${ hook.id } as a hook-widget entry in my My Work layout.`,
          `hooks-add-widget-${ hook.id }`,
        );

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
  <component
    :is="embedded ? 'Box' : 'Page'"
    v-bind="embedded ? {} : {
      title: 'Hooks',
      lede: 'Change your own Workbench with your agent: replace a page, add one, add a My Work widget, change the bar and the menu, add a tool, or add a chat block. Only you see your hooks.',
      phoneActions: 'foot',
      width: 'content',
    }"
    data-testid="dev-hooks-page"
  >
    <template
      v-if="!embedded && !hooksState.loadError && !hooksState.loading && allHooks.length > 0"
      #actions
    >
      <UiSplitButton
        variant="primary"
        :options="pageActions"
        label="Ask an agent"
        testid="dev-hooks-new-action"
        @pick="onPageAction"
      >
        Ask an agent
      </UiSplitButton>
    </template>

    <Stack gap="4">
      <Row
        v-if="embedded"
        gap="3"
        align="center"
        justify="between"
        wrap
      >
        <UiText
          size="sm"
          tone="muted"
        >
          Change your own Workbench with your agent: replace a page, add one, add a My Work widget, change the bar and the menu, add a tool, or add a chat block. Only you see your hooks.
        </UiText>
        <UiSplitButton
          v-if="!hooksState.loadError && !hooksState.loading && allHooks.length > 0"
          variant="primary"
          :options="pageActions"
          label="Ask an agent"
          testid="dev-hooks-new-action"
          @pick="onPageAction"
        >
          Ask an agent
        </UiSplitButton>
      </Row>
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
          <UiQuote>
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
        v-if="chatBudgetNotice.warn"
        state="warn"
        data-testid="dev-hooks-chat-budget-notice"
      >
        {{ chatBudgetNotice.text }}
      </UiStatusLine>

      <UiStatusLine
        v-if="promptError"
        state="error"
        data-testid="dev-hooks-prompt-error"
      >
        {{ promptError }}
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

          <Stack gap="3">
            <UiText
              size="sm"
              tone="muted"
            >
              Rename, hide, reorder, or add entries in your Workbench bar and menu.
            </UiText>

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
                  label="Edit with an agent"
                  :testid="`dev-hooks-row-action-${ hook.id }`"
                  @pick="(id) => onRowAction(hook, id)"
                >
                  Edit with an agent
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
                    @click="askNewHook('nav')"
                  >
                    Ask an agent
                  </UiButton>
                </template>
              </UiListRow>
            </UiList>
          </Stack>
        </Section>

        <Section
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

          <Stack gap="3">
            <UiText
              size="sm"
              tone="muted"
            >
              Add a new Workbench page at a path you choose, or replace an existing page like My Work.
            </UiText>

            <UiList v-if="pageHooks.length > 0">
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
                  label="Edit with an agent"
                  :testid="`dev-hooks-row-action-${ hook.id }`"
                  @pick="(id) => onRowAction(hook, id)"
                >
                  Edit with an agent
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

            <Row
              v-else
              gap="3"
              align="center"
              justify="between"
              wrap
              data-testid="dev-hooks-pages-empty"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                No custom pages yet.
              </UiText>
              <UiButton
                variant="secondary"
                small
                data-testid="dev-hooks-new-page"
                @click="askNewHook('page')"
              >
                Ask an agent
              </UiButton>
            </Row>
          </Stack>
        </Section>

        <Section
          title="Widgets"
          boxed
          data-testid="dev-hooks-section-widgets"
        >
          <template #badges>
            <HookPromptHelp
              kind="widget"
              mode="create"
              testid="dev-hooks-help-widget"
            />
          </template>
          <template
            v-if="sectionFailCount(widgetHooks) > 0"
            #meta
          >
            <UiBadge tone="error">
              {{ sectionFailCount(widgetHooks) }} failing
            </UiBadge>
          </template>

          <Stack gap="3">
            <UiText
              size="sm"
              tone="muted"
            >
              Add custom cards to your My Work page, arranged through your layout.
            </UiText>

            <UiList v-if="widgetHooks.length > 0">
              <UiListRow
                v-for="hook in widgetHooks"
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
                    label="Edit with an agent"
                    :testid="`dev-hooks-row-action-${ hook.id }`"
                    @pick="(id) => onRowAction(hook, id)"
                  >
                    Edit with an agent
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
              data-testid="dev-hooks-widgets-empty"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                No custom widgets yet.
              </UiText>
              <UiButton
                variant="secondary"
                small
                data-testid="dev-hooks-new-widget"
                @click="askNewHook('widget')"
              >
                Ask an agent
              </UiButton>
            </Row>
          </Stack>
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
            <UiText
              size="sm"
              tone="muted"
            >
              Turn structured blocks from your agent into interactive cards, mock comparisons, or forms inside a conversation.
            </UiText>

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
                    label="Edit with an agent"
                    :testid="`dev-hooks-row-action-${ hook.id }`"
                    @pick="(id) => onRowAction(hook, id)"
                  >
                    Edit with an agent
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
                No chat blocks yet.
              </UiText>
              <UiButton
                variant="secondary"
                small
                data-testid="dev-hooks-new-chat"
                @click="askNewHook('chat')"
              >
                Ask an agent
              </UiButton>
            </Row>
          </Stack>
        </Section>

        <Section
          v-if="canAddTools || toolHooks.length > 0"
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
          <Stack gap="3">
            <UiText
              size="sm"
              tone="muted"
            >
              Register a container image your agents can start on demand for one of your workspaces.
            </UiText>

            <UiList v-if="toolHooks.length > 0">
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
                  label="Edit with an agent"
                  :testid="`dev-hooks-row-action-${ hook.id }`"
                  @pick="(id) => onRowAction(hook, id)"
                >
                  Edit with an agent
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
              data-testid="dev-hooks-tools-empty"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                No custom tools yet.
              </UiText>
              <UiButton
                variant="secondary"
                small
                data-testid="dev-hooks-new-tool"
                @click="askNewHook('tool')"
              >
                Ask an agent
              </UiButton>
            </Row>
          </Stack>
        </Section>

        <Section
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

          <Stack gap="3">
            <UiText
              size="sm"
              tone="muted"
            >
              Share helper functions and reusable blocks across your other hooks.
            </UiText>

            <UiList v-if="moduleHooks.length > 0">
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
                  label="Edit with an agent"
                  :testid="`dev-hooks-row-action-${ hook.id }`"
                  @pick="(id) => onRowAction(hook, id)"
                >
                  Edit with an agent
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
              data-testid="dev-hooks-modules-empty"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                No shared code yet.
              </UiText>
              <UiButton
                variant="secondary"
                small
                data-testid="dev-hooks-new-module"
                @click="askNewHook('module')"
              >
                Ask an agent
              </UiButton>
            </Row>
          </Stack>
        </Section>

        <Section
          title="Repository"
          boxed
          data-testid="dev-hooks-section-repo"
        >
          <Stack gap="3">
            <UiText
              size="sm"
              tone="muted"
            >
              Sync your hooks to a private GitHub repository. If it does not exist yet under your account, pushing creates it as private. Runtime hook storage is never pushed.
            </UiText>

            <Row
              gap="2"
              align="end"
              wrap
            >
              <UiInput
                v-model="repoInput"
                label="Private repository"
                placeholder="owner/dev-extension-hooks-priv"
                :disabled="!!repoBusy"
                data-testid="dev-hooks-repo-input"
              />
              <UiButton
                variant="secondary"
                small
                :busy="repoBusy === 'save'"
                :disabled="!!repoBusy"
                data-testid="dev-hooks-repo-save"
                @click="onSaveHooksRepo"
              >
                Save
              </UiButton>
              <UiButton
                variant="primary"
                small
                :busy="repoBusy === 'push'"
                :disabled="!!repoBusy || !repoInput.trim()"
                data-testid="dev-hooks-repo-push"
                @click="onPushHooksRepo"
              >
                Push hooks
              </UiButton>
              <UiButton
                variant="secondary"
                small
                :busy="repoBusy === 'pull'"
                :disabled="!!repoBusy || !repoInput.trim()"
                data-testid="dev-hooks-repo-pull"
                @click="onPullHooksRepo"
              >
                Pull hooks
              </UiButton>
            </Row>

            <UiStatusLine
              v-if="repoError"
              state="error"
              data-testid="dev-hooks-repo-error"
            >
              {{ repoError }}
            </UiStatusLine>
            <UiStatusLine
              v-else-if="repoNotice"
              state="done"
              data-testid="dev-hooks-repo-notice"
            >
              {{ repoNotice }}
            </UiStatusLine>

            <Row
              v-if="repoState && repoState.repo"
              gap="2"
              align="center"
              wrap
            >
              <UiLink
                :href="`https://github.com/${ repoState.repo }`"
                external
              >
                {{ repoState.repo }}
              </UiLink>
              <UiText
                v-if="repoState.lastCommit"
                size="xs"
                tone="muted"
                mono
              >
                {{ repoState.lastCommit.slice(0, 7) }}
              </UiText>
              <UiText
                v-if="repoState.lastPush"
                size="xs"
                tone="muted"
              >
                Last pushed {{ formatShortDate(repoState.lastPush) }}
              </UiText>
            </Row>
          </Stack>
        </Section>
      </template>
    </Stack>

    <HookVersionsModal
      v-if="versionsHook"
      :hook="versionsHook"
      @close="versionsHook = null"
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
  </component>
</template>
