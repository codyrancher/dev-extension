<script>
// Phase 2 /hooks page (reviews/phase2-plan-design.md §4).
// Non-administrators see UiEmptyState "Hooks are not on for you yet." with no action.
// Administrators see the Phase 2 Hooks summary screen linking to their private hooks workspace.
import { isAdminUser } from '@shell/store/type-map';
import { DEV_PRODUCT, BLANK_CLUSTER } from '../config/constants';
import {
  hooksState,
  refreshMyHooks,
  openHooksWorkspaceFor,
  toggleHooksInTab,
  turnHooksOnForEveryone,
  toggleSingleHook,
  deleteSingleHook,
} from '../hooks/loader';
import {
  hooksMenuView,
  hookDisplayTitle,
  failingHooksOf,
  failingHookRowLabel,
} from '../hooks/ui-state.mjs';
import {
  Page, Row, Section, Stack, UiBadge, UiButton, UiDialog, UiEmptyState, UiList, UiListRow,
  UiQuote, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
} from '../ui';

export default {
  name: 'HooksPage',

  components: {
    Page, Row, Section, Stack, UiBadge, UiButton, UiDialog, UiEmptyState, UiList, UiListRow,
    UiQuote, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
  },

  data() {
    return {
      hooksState,
      busyId:       '',
      confirmDelete: null,
      deleting:     false,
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
      return hooksMenuView(this.hooksState, null);
    },

    statusNotice() {
      const code = this.menuView.code;

      if (code === 'H7') {
        return {
          state: 'idle',
          text:  'Hooks are off on this Rancher.',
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
      const opts = [{ id: 'open-workspace', label: 'Open your hooks workspace' }];

      if (this.menuView.code === 'H5' || this.menuView.code === 'H6') {
        opts.push({ id: 'turn-on-tab', label: 'Turn hooks on in this tab' });
      }
      if (this.menuView.code === 'H7') {
        opts.push({ id: 'turn-on-all', label: 'Turn hooks on for everyone' });
      }

      return opts;
    },

    failingCount() {
      return failingHooksOf(this.hooksState).length;
    },

    sortedHooks() {
      const hooks = Array.isArray(this.hooksState.hooks) ? [...this.hooksState.hooks] : [];
      const statuses = this.hooksState.statuses || {};

      const isFail = (h) => {
        const st = statuses[h.id];

        return Boolean(h.enabled !== false && st && (st.state === 'failed' || (st.state === 'runtime-error' && !st.dismissed)));
      };

      return hooks.sort((a, b) => {
        const fa = isFail(a) ? 0 : 1;
        const fb = isFail(b) ? 0 : 1;

        if (fa !== fb) {
          return fa - fb;
        }

        return hookDisplayTitle(a).localeCompare(hookDisplayTitle(b));
      });
    },
  },

  mounted() {
    if (this.admin && !this.hooksState.ready && !this.hooksState.loading) {
      void refreshMyHooks(false);
    }
  },

  methods: {
    displayTitle(hook) {
      return hookDisplayTitle(hook);
    },

    rowMeta(hook) {
      const v = Number(hook.version || 1);

      if (hook.kind === 'nav') {
        return `Navigation · v${ v }`;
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
      if (hook.enabled === false) {
        return { label: 'Off', tone: 'idle' };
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
      if (hook.enabled === false) {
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
      };
    },

    rowOptions(hook) {
      const opts = [{ id: 'edit-agent', label: 'Edit with your agent' }];
      const st = this.hooksState.statuses?.[hook.id];

      if (hook.kind === 'page' && hook.enabled !== false && (!st || st.state === 'ok') && hook.path) {
        opts.push({ id: 'open-page', label: 'Open the page' });
      }
      opts.push({ id: 'toggle', label: hook.enabled === false ? 'Turn on' : 'Turn off' });
      opts.push({ id: 'delete', label: 'Delete' });

      return opts;
    },

    async onPageAction(id) {
      if (id === 'open-workspace') {
        await openHooksWorkspaceFor('').catch(() => undefined);
      } else if (id === 'turn-on-tab') {
        await toggleHooksInTab(true).catch(() => undefined);
      } else if (id === 'turn-on-all') {
        await turnHooksOnForEveryone().catch(() => undefined);
      }
    },

    async openWorkspace() {
      await openHooksWorkspaceFor('').catch(() => undefined);
    },

    async onRowAction(hook, id) {
      if (id === 'edit-agent') {
        await openHooksWorkspaceFor(hook.id).catch(() => undefined);

        return;
      }
      if (id === 'open-page' && hook.path) {
        this.$router?.push?.(`/${ DEV_PRODUCT }/c/${ BLANK_CLUSTER }/${ hook.path }`);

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
  <Page
    v-if="!admin"
    title="Hooks"
    width="content"
    data-testid="dev-hooks-page-non-admin"
  >
    <UiEmptyState
      icon="icon-code"
      title="Hooks are not on for you yet."
    />
  </Page>

  <Page
    v-else
    title="Hooks"
    lede="Change your own Workbench: replace a page, add one, or change the bar and the menu. Only you see your hooks."
    phone-actions="foot"
    width="content"
    data-testid="dev-hooks-page"
  >
    <template
      v-if="!hooksState.loadError && !hooksState.loading && sortedHooks.length > 0"
      #actions
    >
      <UiSplitButton
        variant="primary"
        :options="pageActions"
        label="Open your hooks workspace"
        testid="dev-hooks-open-workspace"
        @pick="onPageAction"
      >
        Open your hooks workspace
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
          <UiQuote>{{ statusNotice.quote }}</UiQuote>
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

      <Section
        v-else-if="hooksState.loading"
        title="Your hooks"
        boxed
        aria-busy="true"
        data-testid="dev-hooks-loading"
      >
        <Stack gap="3">
          <UiSkeleton width="72%" />
          <UiSkeleton width="58%" />
          <UiSkeleton width="64%" />
        </Stack>
      </Section>

      <UiEmptyState
        v-else-if="sortedHooks.length === 0"
        icon="icon-code"
        title="No hooks yet"
        description="Ask your agent in your hooks workspace to change your bar, menu, or pages, or use the hooks command there."
        data-testid="dev-hooks-empty"
      >
        <template #actions>
          <UiButton
            variant="primary"
            data-testid="dev-hooks-empty-action"
            @click="openWorkspace"
          >
            Open your hooks workspace
          </UiButton>
        </template>
      </UiEmptyState>

      <Section
        v-else
        title="Your hooks"
        boxed
        data-testid="dev-hooks-list-section"
      >
        <template
          v-if="failingCount > 0"
          #meta
        >
          <UiBadge tone="error">
            {{ failingCount }} failing
          </UiBadge>
        </template>

        <UiList>
          <UiListRow
            v-for="hook in sortedHooks"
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
                label="Edit with your agent"
                :testid="`dev-hooks-row-action-${ hook.id }`"
                @pick="(id) => onRowAction(hook, id)"
              >
                Edit with your agent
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
                  <UiQuote mono>
                    {{ rowFailure(hook).quote }}
                  </UiQuote>
                </template>
              </UiStatusLine>
            </template>
          </UiListRow>
        </UiList>
      </Section>
    </Stack>

    <UiDialog
      v-if="confirmDelete"
      :title="`Delete ${ displayTitle(confirmDelete) }?`"
      message="This removes the hook from your Workbench."
      confirm-label="Delete"
      danger
      :busy="deleting"
      @confirm="confirmRemove"
      @cancel="confirmDelete = null"
    />
  </Page>
</template>
