<script>
// Compact Live toggle in the Workbench menu (admins only).
// Switches the current tab between Stable and Live via channel.ts (`switchToLive` / `backToStable`).
// Shows a single short error line only when Live is in a failed build state or fell back to stable.
import { isAdminUser } from '@shell/store/type-map';
import { settingsSource } from '../settings-source';
import { watch as watchApi } from '../events';
import { switchToLive, backToStable } from '../channel';
import { liveMenuView, liveTabOf } from '../live-menu.mjs';
import { LIVE_FEED_EVERY_MS } from '../live-feed.mjs';
import {
  Box, Stack, UiDot, UiSwitch, UiText,
} from '../ui';

export default {
  name: 'LiveMenu',

  components: {
    Box, Stack, UiDot, UiSwitch, UiText,
  },

  props: {
    liveDiff: { type: Object, default: null },
    /** Optional status/error note from the inlined Live tour control, rendered full-width beneath the switch. */
    tourNote: { type: Object, default: null },
  },

  emits: ['close'],

  data() {
    return {
      record:   undefined,
      tab:      liveTabOf(window),
      stopLive: null,
    };
  },

  computed: {
    admin() {
      if (!this.$store.state?.managementReady) {
        return false;
      }
      try {
        return !!isAdminUser(this.$store.getters);
      } catch (e) {
        return false;
      }
    },

    liveTab() {
      return this.tab.active === 'live';
    },

    view() {
      return liveMenuView({
        admin:  this.admin,
        tab:    this.tab,
        record: this.record,
        off:    (settingsSource.read && !settingsSource.settings.extensionRepo) || String(this.record?.always?.why || '').includes('extensionRepo'),
      });
    },

    switchDisabled() {
      return !this.liveTab && !this.view.actions.includes('switch');
    },

    fallbackReason() {
      return String(window?.__devChannel?.fallback || '');
    },

    liveAvailable() {
      return !this.liveTab && !this.errorLine && Boolean(this.liveDiff?.differs);
    },

    /**
     * Why Live is ahead, under the switch beside its dot. The bell no longer has an item for it, so without this the
     * reason was only in the title button's name, which the eye never reads once the title has pulsed.
     */
    liveWhy() {
      return this.liveAvailable ? String(this.liveDiff?.why || '') : '';
    },

    errorLine() {
      if (this.view.tone === 'failed' && this.view.detail) {
        return this.view.detail;
      }
      if (this.fallbackReason) {
        return `Fell back to stable: ${ this.fallbackReason }`;
      }

      return '';
    },
  },

  watch: {
    admin: {
      immediate: true,
      handler(admin) {
        if (!admin || this.stopLive) {
          return;
        }
        this.stopLive = watchApi('/live', (record) => {
          this.record = record || null;
        }, { every: LIVE_FEED_EVERY_MS });
      },
    },
  },

  beforeUnmount() {
    this.stopLive?.();
  },

  methods: {
    toggleLive(on) {
      if (on) {
        switchToLive();
      } else {
        backToStable();
      }
    },
  },
};
</script>

<template>
  <Box
    v-if="view.show"
    data-testid="dev-menu-live"
    :data-kind="view.kind"
  >
    <Stack gap="1">
      <UiSwitch
        label="Live"
        :model-value="liveTab"
        :disabled="switchDisabled"
        :aria-label="liveAvailable ? 'Live (changes ready)' : undefined"
        :description="liveWhy"
        data-testid="dev-menu-live-switch"
        @update:model-value="toggleLive"
      >
        <template
          v-if="liveAvailable"
          #indicator
        >
          <UiDot
            tone="info"
            data-testid="dev-menu-live-available"
          />
        </template>
        <template
          v-if="liveTab && $slots.tour"
          #action
        >
          <slot name="tour" />
        </template>
      </UiSwitch>
      <Box
        v-if="errorLine"
        gutter
      >
        <UiText
          size="xs"
          tone="error"
          role="alert"
          data-testid="dev-menu-live-error"
        >
          {{ errorLine }}
        </UiText>
      </Box>
      <Box
        v-if="tourNote && tourNote.text"
        gutter
      >
        <UiText
          size="xs"
          :tone="tourNote.tone || 'muted'"
          :role="tourNote.tone === 'error' ? 'alert' : undefined"
          :aria-live="tourNote.tone === 'error' ? undefined : 'polite'"
          :data-testid="tourNote.testid || 'dev-menu-live-tour-note'"
        >
          {{ tourNote.text }}
        </UiText>
      </Box>
    </Stack>
  </Box>
</template>
