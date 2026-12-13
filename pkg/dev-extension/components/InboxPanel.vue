<script>
// The inbox's list (the notifications spec, 3.2; the designer's notifications-v2.md): what is wrong or new, Blocking
// first, then Needs you, then For your information, with no group headers. Each item is one UiNoticeRow: a severity
// icon, one sentence, and under it at most one action and the word "Dismiss" (Blocking items have none: they leave
// when fixed). Severity and when it began are said, not drawn. A desktop popover has no visible header or close; a
// phone's sheet has its title and one close (`sheet`). Empty, it says "Nothing new." A fix that works says "Done" on
// its action before the item goes.
// "Show dismissed" lists the last 30 days of dismissals, each with Restore. Drawn in the bell's popover on a desktop,
// with its own heading and Close, and in a full-screen dialog on a phone (`sheet`), whose title and close are the
// dialog's (InboxBell.vue).
import {
  Box, Row, Spacer, Stack, UiHeading, UiIconButton, UiList, UiNoticeRow, UiText,
} from '../ui';
import SetupAction from './setup/SetupAction.vue';
import { runVersionAction, updatesView, updates } from '../release-updates';
import {
  inboxState, dismissInboxItem, restoreInboxItem, runInboxAction,
} from '../inbox';
import { inboxRelative, INBOX_GROUPS, INBOX_GROUP_LABEL } from '../inbox-items.mjs';
import { listMembers, OUR_VERSION } from '../api';
import { DEV_PRODUCT, BLANK_CLUSTER, HOOKS_ROUTE, HOOK_EDIT_ROUTE, TOOLS_ROUTE } from '../config/constants';
import { hooksState, openHooksWorkspaceFor } from '../hooks/loader';
import { hookUpgradeInboxItems, hookAdminInboxItems } from '../hooks/ui-state.mjs';
import { subscribeNow } from '../now';

const HOOK_UPGRADE_DISMISSED_KEY = 'dev.hooks.upgradeDismissed';
const HOOK_ADMIN_DISMISSED_KEY = 'dev.hooks.adminNoticeDismissed';

function readDismissedList(storageKey) {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(storageKey) : '';
    const parsed = raw ? JSON.parse(raw) : [];

    return Array.isArray(parsed) ? parsed.filter((s) => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

function writeDismissedList(storageKey, list) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(storageKey, JSON.stringify([...new Set(list)]));
    }
  } catch {
    // Ignore storage quota / privacy-mode errors.
  }
}

function readDismissedHookUpgrades() {
  return readDismissedList(HOOK_UPGRADE_DISMISSED_KEY);
}

function writeDismissedHookUpgrades(list) {
  writeDismissedList(HOOK_UPGRADE_DISMISSED_KEY, list);
}

function stockBellText(member, stock) {
  const name = member.displayName || member.login || member.userId || 'Someone';

  if (stock?.kind === 'stock-owner') {
    return `${ name } has Rancher's Owner role on your workspaces: no Workbench access, but full control of their pods.`;
  }
  if (stock?.kind === 'stock-readonly') {
    return `${ name } has Rancher's Read-only role on your workspaces: no Workbench access, but read access to their pods.`;
  }

  return `${ name } has Rancher's Member role on your workspaces: no Workbench access, but a shell in their pods.`;
}

/** Severity, as the 16px leading icon and the words a screen reader hears before the sentence. */
const SEVERITY = {
  blocking: { icon: 'icon-error', tone: 'error', label: INBOX_GROUP_LABEL.blocking },
  needs:    { icon: 'icon-warning', tone: 'attention', label: INBOX_GROUP_LABEL.needs },
  fyi:      { icon: 'icon-info', tone: 'muted', label: INBOX_GROUP_LABEL.fyi },
};


export default {
  name: 'InboxPanel',

  components: {
    Box, Row, Spacer, Stack, UiHeading, UiIconButton, UiList, UiNoticeRow, UiText, SetupAction,
  },

  props: {
    /** In the phone's full-screen dialog, which has the title and the close already. */
    sheet: {
      type:    Boolean,
      default: false,
    },

    /** Opened from the keyboard: the heading it focuses shows a ring. After a mouse press it does not. */
    ring: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['close'],

  data() {
    return {
      inbox: inboxState, showDismissed: false, busy: '', done: {}, errors: {}, now: Date.now(), timer: null, expanded: {}, severity: SEVERITY, updates,
      stockMemberItems:      [],
      hooksState,
      dismissedHookUpgrades: readDismissedHookUpgrades(),
      dismissedHookAdmin:    readDismissedList(HOOK_ADMIN_DISMISSED_KEY),
    };
  },

  computed: {
    view() {
      return this.inbox.view;
    },

    hookUpgradeItems() {
      void this.hooksState.versionBump;

      return hookUpgradeInboxItems(this.hooksState, OUR_VERSION, new Set(this.dismissedHookUpgrades));
    },

    hookAdminItems() {
      void this.hooksState.versionBump;

      return hookAdminInboxItems(this.hooksState.adminNotices, new Set(this.dismissedHookAdmin));
    },

    shownItems() {
      const base = this.view.shown || [];
      const ids = new Set(base.map((i) => i.id));
      const extra = [
        ...this.stockMemberItems.filter((i) => !ids.has(i.id)),
        ...this.hookUpgradeItems.filter((i) => !ids.has(i.id)),
        ...this.hookAdminItems.filter((i) => !ids.has(i.id)),
      ];

      if (!extra.length) {
        return base;
      }

      return [...base, ...extra].sort((a, b) => INBOX_GROUPS.indexOf(a.group) - INBOX_GROUPS.indexOf(b.group));
    },

  },

  mounted() {
    this.loadStockMemberItems();
    this.stopClock = subscribeNow(30_000, (t) => {
      this.now = t;
    });
    this.$nextTick(() => {
      this.focusHeading(10);
      if (this.inbox.focusId) {
        this.$el?.querySelector?.(`[data-inbox-item="${ this.inbox.focusId }"]`)?.scrollIntoView?.({ block: 'nearest' });
      }
    });
  },

  beforeUnmount() {
    this.stopClock?.();
  },

  methods: {
    /**
     * Focus in on open. The popover hides its panel for the frame it measures it in, and a hidden element takes no
     * focus, so this tries again on the next frames until the heading has it.
     */
    focusHeading(tries) {
      const heading = this.$refs.heading;

      if (!heading) {
        return;
      }
      if (!heading.focus({ ring: this.ring }) && tries > 0) {
        requestAnimationFrame(() => this.focusHeading(tries - 1));
      }
    },

    /** When it began, said and not drawn (notifications-v2.md, rule 5): "Since 3 minutes ago", or "Ends in 2 hours". */
    since(item) {
      const at = Date.parse(item.at || '');

      if (!at) {
        return '';
      }

      return at > this.now ? `Ends ${ inboxRelative(item.at, this.now) }` : `Since ${ inboxRelative(item.at, this.now) }`;
    },

    async loadStockMemberItems() {
      try {
        const res = await listMembers();
        const items = [];

        for (const m of res?.members || []) {
          for (const s of m.stockRoles || []) {
            items.push({
              id:          `member-stock-${ m.userId }-${ s.bindingName || s.kind }`,
              group:       'needs',
              title:       stockBellText(m, s),
              dismissible: false,
              action:      { id: 'open-members', label: 'Open Members' },
            });
          }
        }
        this.stockMemberItems = items;
      } catch {
        this.stockMemberItems = [];
      }
    },

    async act(item) {
      if (item.action?.id === 'open-members') {
        this.$emit('close');
        this.$router?.push?.({ path: '/dashboard/dev/c/_/workspaces', query: { open: 'members' } }).catch?.(() => {});

        return;
      }
      if (item.action?.id === 'open-shared') {
        this.$emit('close');
        this.$router?.push?.({ path: '/dashboard/dev/c/_/workspaces', query: { tab: 'shared' } }).catch?.(() => {});

        return;
      }
      if (item.action?.id === 'open-hook' && item.hookId) {
        this.$emit('close');
        this.$router?.push?.({
          name:   HOOK_EDIT_ROUTE,
          params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id: item.hookId },
        }).catch?.(() => {});

        return;
      }
      if (item.action?.id === 'open-hooks') {
        this.$emit('close');
        this.$router?.push?.({
          name:   HOOKS_ROUTE,
          params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
        }).catch?.(() => {});

        return;
      }
      if (item.action?.id === 'open-tools') {
        this.$emit('close');
        this.$router?.push?.({
          name:   TOOLS_ROUTE,
          params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
        }).catch?.(() => {});

        return;
      }
      if (item.action?.id === 'read-transcripts') {
        this.$emit('close');
        window.dispatchEvent(new CustomEvent('dev:open-conversations'));

        return;
      }
      if (item.action?.id === 'notes') {
        this.expanded = { ...this.expanded, [item.id]: !this.expanded[item.id] };

        return;
      }
      this.busy = item.id;
      this.errors = { ...this.errors, [item.id]: '' };
      try {
        if (await runInboxAction(item)) {
          this.done = { ...this.done, [item.id]: true };
          setTimeout(() => {
            const { [item.id]: _gone, ...rest } = this.done;

            this.done = rest;
          }, 2000);
        }
      } catch (e) {
        this.errors = { ...this.errors, [item.id]: e?.message || String(e) };
      } finally {
        this.busy = '';
      }
    },

    dismiss(item) {
      if (item?.hookAdminNotice && item.noticeId) {
        this.dismissedHookAdmin = [...new Set([...this.dismissedHookAdmin, item.noticeId])];
        writeDismissedList(HOOK_ADMIN_DISMISSED_KEY, this.dismissedHookAdmin);
        this.hooksState.versionBump++;

        return;
      }
      dismissInboxItem(item);
    },

    /** The version item's icon: a spinner while something runs, a check once it is in, else its group's. */
    versionIcon(item) {
      if (item.spinner) {
        return 'icon-spinner icon-spin';
      }

      return item.icon || this.severity[item.group].icon;
    },

    /**
     * The version item's split button (onboarding P5, the design's 1.1 and 1.2): its face and caret rows run the same
     * road as Settings → Dev version. A press that opens a sheet or another page closes the inbox first.
     */
    async pickVersion(item, id) {
      // A preview (`?update=<id>`) changes what is drawn and nothing else: its presses do nothing.
      if (new URLSearchParams(window.location.search).get('update')) {
        return;
      }
      const row = [item.action, ...(item.menu || [])].find((r) => r && r.id === id) || {};
      const leaves = ['changed', 'history', 'show-progress', 'go-back', 'finish-back', 'update', 'try-again'].includes(id);

      this.busy = item.id;
      this.errors = { ...this.errors, [item.id]: '' };
      try {
        if (leaves) {
          this.$emit('close');
        }
        const said = await runVersionAction(id, updatesView(), row);

        if (said) {
          this.done = { ...this.done, [item.id]: said };
          setTimeout(() => {
            const { [item.id]: _gone, ...rest } = this.done;

            this.done = rest;
          }, 2000);
        }
      } catch (e) {
        this.errors = { ...this.errors, [item.id]: e?.message || String(e) };
      } finally {
        this.busy = '';
      }
    },

    async pickHookUpgrade(item, id) {
      if (id === 'dismiss') {
        const keys = item.grouped && Array.isArray(item.dismissKeys)
          ? [item.dismissKey, ...item.dismissKeys]
          : [item.dismissKey];

        this.dismissedHookUpgrades = [...new Set([...this.dismissedHookUpgrades, ...keys.filter(Boolean)])];
        writeDismissedHookUpgrades(this.dismissedHookUpgrades);

        return;
      }
      this.$emit('close');
      if (id === 'fix-agent') {
        await openHooksWorkspaceFor(item.hookId || '').catch(() => undefined);

        return;
      }
      if (id === 'open-hook' && item.hookId) {
        this.$router?.push?.({
          name:   HOOK_EDIT_ROUTE,
          params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id: item.hookId },
        }).catch?.(() => {});

        return;
      }
      if (id === 'open-hooks') {
        this.$router?.push?.({
          name:   HOOKS_ROUTE,
          params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER },
        }).catch?.(() => {});
      }
    },

    restore(item) {
      restoreInboxItem(item);
    },
  },
};
</script>

<template>
  <Stack
    gap="1"
    data-testid="dev-inbox-panel"
  >
    <!-- A phone's sheet: its title and its one close. -->
    <Row
      v-if="sheet"
      gap="2"
      align="center"
    >
      <Box gutter="wide">
        <UiHeading
          ref="heading"
          :level="3"
          focus-target
          data-testid="dev-inbox-heading"
        >
          Notifications
        </UiHeading>
      </Box>
      <Spacer />
      <UiIconButton
        icon="icon-close"
        size="bar"
        aria-label="Close notifications"
        data-testid="dev-inbox-close"
        @click="$emit('close')"
      />
    </Row>
    <!-- A desktop popover has no visible header or close: Escape, a press outside and the bell close it. The heading
         stays, unseen, as where focus goes on open. -->
    <UiText
      v-else
      sr-only
      as="div"
    >
      <UiHeading
        ref="heading"
        :level="2"
        focus-target
        data-testid="dev-inbox-heading"
      >
        Notifications
      </UiHeading>
    </UiText>

    <UiNoticeRow
      v-if="!shownItems.length"
      as="div"
      icon="icon-checkmark"
      tone="done"
      message="Nothing new."
      quiet-message
      data-testid="dev-inbox-empty"
    />
    <UiList
      v-else
      label="Notifications"
    >
      <template
        v-for="item in shownItems"
        :key="item.id"
      >
        <UiNoticeRow
          v-if="item.id === 'dev-version'"
          :icon="versionIcon(item)"
          :tone="item.tone || (item.icon === 'icon-checkmark' ? 'done' : severity[item.group].tone)"
          :label="severity[item.group].label"
          :message="item.title"
          :description="since(item)"
          :unread="item.group === 'fyi' && item.unread"
          wrap
          :data-inbox-item="item.id"
          :data-state="item.fp"
          :data-testid="`dev-inbox-item-${ item.id }`"
        >
          <UiText
            v-if="item.sub"
            size="sm"
            :tone="item.subTone === 'attention' ? 'default' : 'muted'"
            data-testid="dev-inbox-version-sub"
          >
            {{ item.sub }}
          </UiText>
          <SetupAction
            v-if="item.action"
            :face="item.action"
            :menu="item.menu || []"
            :variant="item.action.variant || (item.group === 'needs' || item.action.id === 'update' || item.action.id === 'reload' ? 'primary' : 'secondary')"
            :busy="busy === item.id || (item.action.id === 'update' && updates.busy === 'update')"
            :done="!!done[item.id]"
            :done-label="typeof done[item.id] === 'string' ? done[item.id] : ''"
            about="Workbench's version"
            :testid="`dev-inbox-action-${ item.id }`"
            @pick="(id) => pickVersion(item, id)"
          />
          <UiText
            v-if="errors[item.id]"
            size="sm"
            tone="error"
            role="alert"
          >
            {{ errors[item.id] }}
          </UiText>
        </UiNoticeRow>
        <UiNoticeRow
          v-else-if="item.hookUpgrade"
          :icon="severity[item.group].icon"
          :tone="severity[item.group].tone"
          :label="severity[item.group].label"
          :message="item.title"
          wrap
          :data-inbox-item="item.id"
          :data-testid="`dev-inbox-item-${ item.id }`"
        >
          <SetupAction
            v-if="item.action"
            :face="item.action"
            :menu="item.menu || []"
            variant="primary"
            about="Broken hook"
            :testid="`dev-inbox-action-${ item.id }`"
            @pick="(id) => pickHookUpgrade(item, id)"
          />
        </UiNoticeRow>
        <UiNoticeRow
          v-else
          :icon="severity[item.group].icon"
          :tone="severity[item.group].tone"
          :label="severity[item.group].label"
          :message="item.title"
          :description="since(item)"
          :unread="item.group === 'fyi' && item.unread"
          :action="item.action ? item.action.label : ''"
          :action-expanded="item.action && item.action.id === 'notes' ? !!expanded[item.id] : null"
          :busy="busy === item.id"
          :done="!!done[item.id]"
          :dismiss="item.dismissible ? 'Dismiss' : ''"
          :action-testid="`dev-inbox-action-${ item.id }`"
          :dismiss-testid="`dev-inbox-dismiss-${ item.id }`"
          :data-inbox-item="item.id"
          :data-testid="`dev-inbox-item-${ item.id }`"
          @action="act(item)"
          @dismiss="dismiss(item)"
        >
          <UiText
            v-if="item.action && item.action.id === 'notes' && expanded[item.id]"
            as="p"
            size="sm"
            tone="secondary"
            data-testid="dev-inbox-notes"
          >
            {{ item.notes }}
          </UiText>
          <UiText
            v-if="errors[item.id]"
            size="sm"
            tone="error"
            role="alert"
          >
            {{ errors[item.id] }}
          </UiText>
        </UiNoticeRow>
      </template>
    </UiList>

    <UiNoticeRow
      v-if="view.dismissed.length"
      as="div"
      :action="showDismissed ? 'Hide dismissed' : `Show dismissed (${ view.dismissed.length })`"
      quiet-action
      :action-expanded="showDismissed"
      data-testid="dev-inbox-show-dismissed"
      @action="showDismissed = !showDismissed"
    />
    <UiList
      v-if="showDismissed && view.dismissed.length"
      label="Dismissed"
    >
      <UiNoticeRow
        v-for="item in view.dismissed"
        :key="item.id"
        :icon="severity[item.group].icon"
        :tone="severity[item.group].tone"
        :label="severity[item.group].label"
        :message="item.title"
        quiet-message
        action="Restore"
        :data-testid="`dev-inbox-dismissed-${ item.id }`"
        @action="restore(item)"
      />
    </UiList>
  </Stack>
</template>
