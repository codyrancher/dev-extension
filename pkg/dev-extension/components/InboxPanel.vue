<script>
// The inbox's list (the notifications spec, 3.2; the designer's notifications-v2.md): what is wrong or new, Blocking
// first, then Needs you, then For your information, with no group headers. Each item is one UiNoticeRow: a severity
// icon, one sentence, and under it one split button at the right: what it offers, with Dismiss in the caret (Blocking
// items have none: they leave when fixed). It is outlined, and filled only for a Blocking one. Severity and when it began are said, not drawn. A desktop popover has no visible header or close; a
// phone's sheet has its title and one close (`sheet`). Empty, it says "Nothing new." A fix that works says "Done" on
// its action before the item goes.
// "Show dismissed" lists the last 30 days of dismissals, each with Restore. Drawn in the bell's popover on a desktop,
// with its own heading and Close, and in a full-screen dialog on a phone (`sheet`), whose title and close are the
// dialog's (InboxBell.vue).
import {
  Box, Row, Spacer, Stack, UiHeading, UiIconButton, UiList, UiNoticeRow, UiText,
} from '../ui';
import { runVersionAction, updatesView, updates } from '../release-updates';
import {
  inboxState, closeInbox, dismissInboxItem, restoreInboxItem, runInboxAction,
} from '../inbox';
import { inboxRelative, INBOX_GROUP_LABEL } from '../inbox-items.mjs';
import {
  DEV_PRODUCT, BLANK_CLUSTER, HOOKS_ROUTE, TOOLS_ROUTE, WORKSPACES_ROUTE,
} from '../config/constants';
import { openHooksWorkspaceFor } from '../hooks/loader';
import { subscribeNow } from '../now';

/** Severity, as the 16px leading icon and the words a screen reader hears before the sentence. */
const SEVERITY = {
  blocking: { icon: 'icon-error', tone: 'error', label: INBOX_GROUP_LABEL.blocking },
  needs:    { icon: 'icon-warning', tone: 'attention', label: INBOX_GROUP_LABEL.needs },
  fyi:      { icon: 'icon-info', tone: 'muted', label: INBOX_GROUP_LABEL.fyi },
};

export default {
  name: 'InboxPanel',

  components: {
    Box, Row, Spacer, Stack, UiHeading, UiIconButton, UiList, UiNoticeRow, UiText,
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
    };
  },

  computed: {
    view() {
      return this.inbox.view;
    },
  },

  mounted() {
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

    /** "Done", or what was done, on the item's own action for two seconds. */
    sayDone(id, said) {
      this.done = { ...this.done, [id]: said };
      setTimeout(() => {
        const { [id]: _gone, ...rest } = this.done;

        this.done = rest;
      }, 2000);
    },

    /**
     * To a page of Workbench's, by its name: an address is taken as one inside the dashboard. The panel closes first: the
     * Back that takes a phone's sheet away would otherwise undo it.
     */
    async goTo(name, query = {}) {
      await closeInbox();
      await this.$router.push({ name, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, query }).catch(() => {});
    },

    async act(item) {
      if (item.action?.id === 'open-members') {
        return this.goTo(WORKSPACES_ROUTE, { open: 'members' });
      }
      if (item.action?.id === 'open-shared') {
        return this.goTo(WORKSPACES_ROUTE, { tab: 'shared' });
      }
      if (item.action?.id === 'open-hook' || item.action?.id === 'open-hooks') {
        return this.goTo(HOOKS_ROUTE);
      }
      if (item.action?.id === 'open-tools') {
        return this.goTo(TOOLS_ROUTE);
      }
      if (item.action?.id === 'read-transcripts') {
        // The list is an entry of its own on a phone: opened before the sheet's is gone, the sheet's Back would take it.
        await closeInbox();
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
          this.sayDone(item.id, true);
        }
      } catch (e) {
        this.errors = { ...this.errors, [item.id]: e?.message || String(e) };
      } finally {
        this.busy = '';
      }
    },

    dismiss(item) {
      // The version item's own road, which a preview of it stops.
      if (item.id === 'dev-version') {
        return this.pickVersion(item, 'dismiss');
      }
      dismissInboxItem(item);
    },

    /** The version item's look: a spinner while something runs, a check once it is in, else its group's, as every other's. */
    look(item) {
      const { icon, tone } = this.severity[item.group];

      if (item.id !== 'dev-version') {
        return { icon, tone };
      }

      return {
        icon: item.spinner ? 'icon-spinner icon-spin' : item.icon || icon,
        tone: item.tone || (item.icon === 'icon-checkmark' ? 'done' : tone),
      };
    },

    /** "Dismiss", where the item has no word of its own for it ("Not now" under an update). */
    dismissWord(item) {
      return item.dismissible && !(item.menu || []).some((row) => row.id === 'dismiss') ? 'Dismiss' : '';
    },

    /** The face, or a row of the caret, on the road of the item's own kind. */
    pick(item, id) {
      if (item.id === 'dev-version') {
        return this.pickVersion(item, id);
      }

      return item.hookUpgrade ? this.pickHookUpgrade(item, id) : this.act(item);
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
          await closeInbox();
        }
        const said = await runVersionAction(id, updatesView(), row);

        if (said) {
          this.sayDone(item.id, said);
        }
      } catch (e) {
        this.errors = { ...this.errors, [item.id]: e?.message || String(e) };
      } finally {
        this.busy = '';
      }
    },

    async pickHookUpgrade(item, id) {
      if (id === 'dismiss') {
        this.dismiss(item);

        return;
      }
      await closeInbox();
      if (id === 'fix-agent') {
        await openHooksWorkspaceFor(item.hookId || '').catch(() => undefined);

        return;
      }
      if (id === 'open-hook' || id === 'open-hooks') {
        await this.goTo(HOOKS_ROUTE);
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
    <Box
      v-if="sheet"
      gutter="wide"
    >
      <Row
        gap="2"
        align="center"
      >
        <UiHeading
          ref="heading"
          :level="3"
          focus-target
          data-testid="dev-inbox-heading"
        >
          Notifications
        </UiHeading>
        <Spacer />
        <UiIconButton
          icon="icon-close"
          size="bar"
          aria-label="Close notifications"
          data-testid="dev-inbox-close"
          @click="$emit('close')"
        />
      </Row>
    </Box>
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
      v-if="!view.shown.length"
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
      <UiNoticeRow
        v-for="item in view.shown"
        :key="item.id"
        split
        :filled="item.group === 'blocking'"
        :icon="look(item).icon"
        :tone="look(item).tone"
        :label="severity[item.group].label"
        :message="item.title"
        :description="since(item)"
        :unread="item.group === 'fyi' && item.unread"
        :wrap="!!(item.wrap || item.hookUpgrade || item.id === 'dev-version')"
        :action="item.action ? item.action.label : ''"
        :action-expanded="item.action && item.action.id === 'notes' ? !!expanded[item.id] : null"
        :menu="item.menu || []"
        :dismiss="dismissWord(item)"
        :busy="busy === item.id || (!!item.action && item.action.id === 'update' && updates.busy === 'update')"
        :done="!!done[item.id]"
        :done-label="typeof done[item.id] === 'string' ? done[item.id] : 'Done'"
        :action-testid="`dev-inbox-action-${ item.id }`"
        :dismiss-testid="`dev-inbox-dismiss-${ item.id }`"
        :data-inbox-item="item.id"
        :data-state="item.id === 'dev-version' ? item.fp : undefined"
        :data-testid="`dev-inbox-item-${ item.id }`"
        @action="pick(item, item.action.id)"
        @pick="(id) => pick(item, id)"
        @dismiss="dismiss(item)"
      >
        <UiText
          v-if="item.sub"
          size="sm"
          :tone="item.subTone === 'attention' ? 'default' : 'muted'"
          data-testid="dev-inbox-version-sub"
        >
          {{ item.sub }}
        </UiText>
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
          :tone="errors[item.id] === item.retried ? 'muted' : 'error'"
          :role="errors[item.id] === item.retried ? 'status' : 'alert'"
        >
          {{ errors[item.id] }}
        </UiText>
      </UiNoticeRow>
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
        split
        action="Restore"
        :data-testid="`dev-inbox-dismissed-${ item.id }`"
        @action="restore(item)"
      />
    </UiList>
  </Stack>
</template>
