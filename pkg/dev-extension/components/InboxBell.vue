<script>
// The inbox's bell, the last control at the right of the Dev bar (the notifications spec, 3.2 and B2): always there,
// with the count of unread Blocking and Needs you items (red when anything is blocking), or, with none of those, a
// neutral count of unread For your information items, and nothing at all when there is nothing to read. It opens the
// panel as a popover on a desktop and a sheet along the bottom on a phone. It pulses while an item is unseen, until the
// panel has been open 800ms (nextup-cards-v3.md §4.3: "This should probably pulse too when there's notifications"); Escape, a press outside, the bell again, the
// sheet's close, Back on a phone and a route change all close it, and focus comes back here. New items are said once
// each: Blocking by an assertive live region, Needs you by a polite one.
import {
  Box, UiIconButton, UiPopover, UiText,
} from '../ui';
import InboxPanel from './InboxPanel.vue';
import {
  inboxState, watchInbox, openInbox, closeInbox, markInboxRead, inboxSheetShown,
} from '../inbox';
import { hooksState } from '../hooks/loader';
import { hookAdminInboxItems } from '../hooks/ui-state.mjs';
import { isNarrow, onNarrowChange } from '../design/narrow';

const HOOK_ADMIN_DISMISSED_KEY = 'dev.hooks.adminNoticeDismissed';

function readDismissedHookAdmin() {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(HOOK_ADMIN_DISMISSED_KEY) : '';
    const parsed = raw ? JSON.parse(raw) : [];

    return new Set(Array.isArray(parsed) ? parsed.filter((s) => typeof s === 'string') : []);
  } catch {
    return new Set();
  }
}

export default {
  name: 'InboxBell',

  components: {
    Box, InboxPanel, UiIconButton, UiPopover, UiText,
  },

  data() {
    return {
      inbox: inboxState, hooksState, narrow: isNarrow(), stopNarrow: null, stop: null, polite: '', assertive: '', said: new Set(),
      /** Whether the last press on the bell was a key: only then does the panel's heading show a focus ring. */
      byKeyboard: false,
      /** From the bell to 8px under the bar it sits in (notifications-v2.md: the panel hangs clear of the bar). */
      gapBelowBar: 8,
    };
  },

  computed: {
    view() {
      return this.inbox.view;
    },

    hookAdminFyiCount() {
      void this.hooksState.versionBump;

      return hookAdminInboxItems(this.hooksState.adminNotices, readDismissedHookAdmin()).length;
    },

    /** Something in the panel has not been seen there yet, and the panel is closed: the bell breathes. */
    pulse() {
      return this.inbox.ready && !this.inbox.open && (this.view.unseen || 0) > 0;
    },

    /** Nothing is counted until the person's marks are read, so a dismissed item never shows for a frame. */
    badge() {
      if (!this.inbox.ready) {
        return 0;
      }

      const fyi = (this.view.fyiUnread || 0) + this.hookAdminFyiCount;
      const n = this.view.badge || fyi || 0;

      return n > 99 ? '99+' : n;
    },

    /** Red with anything blocking; amber for Needs you; neutral when the count is only news. */
    badgeTone() {
      if (this.view.blocking) {
        return 'error';
      }

      return this.view.badge ? 'attention' : 'neutral';
    },

    label() {
      if (!this.inbox.ready) {
        return 'Notifications';
      }
      const { badge: needs, blocking } = this.view;
      const fyi = (this.view.fyiUnread || 0) + this.hookAdminFyiCount;
      const words = ['Notifications'];

      // While it pulses, how many are new comes first: "Notifications, 2 new, 1 needs you, ...".
      if (this.view.unseen) {
        words.push(`${ this.view.unseen } new`);
      }
      if (blocking) {
        words.push('something is blocking');
      }
      if (needs) {
        words.push(`${ needs } need${ needs === 1 ? 's' : '' } you`);
      }
      if (fyi) {
        words.push(`${ fyi } for your information`);
      }

      return words.length > 1 ? words.join(', ') : 'Notifications, nothing new';
    },
  },

  watch: {
    'inbox.open'(open) {
      if (open) {
        // Opened from the bell or from a page (openInbox): either way it hangs under the bar.
        this.measureGap();
        if (this.narrow) {
          inboxSheetShown();
        }
        // Open 800ms (the time a stray press does not last): what it shows is seen, and its FYI items read; Needs you
        // and Blocking keep their count until fixed or dismissed.
        clearTimeout(this.seenTimer);
        this.seenTimer = setTimeout(() => {
          if (this.inbox.open) {
            markInboxRead();
          }
        }, 800);
      } else {
        // Back to the bell, unless the press that closed it put focus on another control (criterion 54). After the
        // press's own focus change, which lands on the body for a press on plain text.
        setTimeout(() => {
          const now = document.activeElement;

          if (!now || now === document.body || now === document.documentElement || !now.isConnected) {
            this.$refs.bell?.$el?.focus?.({ preventScroll: true });
          }
        }, 0);
      }
    },

    // A fix that goes to another page, or a link the person followed, takes the panel away with it.
    '$route.fullPath'() {
      if (this.inbox.open) {
        this.close();
      }
    },
  },

  mounted() {
    this.stopNarrow = onNarrowChange((narrow) => {
      this.narrow = narrow;
    });
    this.stop = watchInbox((view) => this.announce(view));
  },

  beforeUnmount() {
    clearTimeout(this.seenTimer);
    this.stopNarrow?.();
    this.stop?.();
  },

  methods: {
    toggle() {
      if (this.inbox.open) {
        this.close();
      } else {
        openInbox();
      }
    },

    measureGap() {
      const bell = this.$refs.anchor?.$el?.getBoundingClientRect?.();
      const bar = this.$el?.closest?.('header')?.getBoundingClientRect?.();

      this.gapBelowBar = bell && bar ? Math.max(8, Math.round(bar.bottom - bell.bottom + 8)) : 8;
    },

    onKey(event) {
      if (event.key === 'Enter' || event.key === ' ') {
        this.byKeyboard = true;
      }
    },

    onPointer() {
      this.byKeyboard = false;
    },

    /** What every way of closing calls: Escape, a press outside, the sheet's close, Back on a phone. */
    close() {
      closeInbox();
    },

    /** Each new Blocking or Needs you item is said once: what is already there when the page loads is not news. */
    announce(view) {
      if (!this.inbox.ready) {
        return;
      }
      const fresh = view.shown.filter((i) => i.group !== 'fyi' && !this.said.has(`${ i.id }:${ i.fp }`));
      const first = this.said.size === 0 && !this.started;

      this.started = true;
      for (const item of fresh) {
        this.said.add(`${ item.id }:${ item.fp }`);
      }
      if (first) {
        return;
      }
      const blocking = fresh.filter((i) => i.group === 'blocking');
      const needs = fresh.filter((i) => i.group === 'needs');

      if (blocking.length) {
        this.assertive = `New, blocking: ${ blocking.map((i) => i.title).join(' ') }`;
      }
      if (needs.length) {
        this.polite = `New, needs you: ${ needs.map((i) => i.title).join(' ') }`;
      }
    },
  },
};
</script>

<template>
  <Box
    ref="anchor"
    data-testid="dev-inbox"
    @keydown="onKey"
    @pointerdown="onPointer"
  >
    <UiIconButton
      ref="bell"
      icon="icon-notify-bell"
      size="bar"
      :badge="badge || ''"
      :badge-tone="badgeTone"
      :pulse="pulse"
      :active="inbox.open"
      :aria-label="label"
      :aria-expanded="inbox.open ? 'true' : 'false'"
      aria-haspopup="dialog"
      data-testid="dev-inbox-bell"
      @click="toggle"
    />
    <UiText
      sr-only
      aria-live="polite"
      data-testid="dev-inbox-live-polite"
    >
      {{ polite }}
    </UiText>
    <UiText
      sr-only
      aria-live="assertive"
      data-testid="dev-inbox-live-assertive"
    >
      {{ assertive }}
    </UiText>
    <!-- A phone: a sheet along the bottom with its title and one close; Back, a press outside and Escape close it too. -->
    <UiPopover
      v-if="narrow"
      sheet
      role="dialog"
      aria-label="Notifications"
      :open="inbox.open"
      :anchor="$refs.anchor?.$el || $refs.anchor"
      data-testid="dev-inbox-sheet"
      @close="close"
    >
      <InboxPanel
        v-if="inbox.open"
        sheet
        :ring="byKeyboard"
        @close="close"
      />
    </UiPopover>
    <!-- A desktop: 360 wide under the bell, scrolling inside past min(70vh, 480px) (notifications-v2.md). -->
    <UiPopover
      v-else
      align="end"
      role="dialog"
      aria-label="Notifications"
      :open="inbox.open"
      :anchor="$refs.anchor?.$el || $refs.anchor"
      width="360px"
      :gap="gapBelowBar"
      data-testid="dev-inbox-popover"
      @close="close"
    >
      <Box
        max-height="min(70vh, 480px)"
        scroll="y"
      >
        <InboxPanel
          v-if="inbox.open"
          :ring="byKeyboard"
          @close="close"
        />
      </Box>
    </UiPopover>
  </Box>
</template>
