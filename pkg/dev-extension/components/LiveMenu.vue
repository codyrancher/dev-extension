<script>
// The Dev menu's Live section (agents/docs/live-dev/plan.md, "Phase 3b" and "Always on"): the live build's state, switching this
// tab to live and back, opening a live tab, and a newer build ready in a live tab; and the release dev-api's runner is on
// (Phases 5b and 5c: its build, its install by an admin page, the checks after it, a rollback) with the release pin and
// the owner's Clear, which the drawer's Ship view drew until the Live tab went. The owner's alone (decision 5: admins
// only). The build itself is always on (the owner's word, 2026-11-16): dev-api keeps it running on lte-live, so nothing
// here starts, stops or makes an experiment, and nothing here leases it.
//
// A convenience, drawn by whichever product runs in this tab, which in a live tab is the branch's own code and may be
// broken. So everything here that moves a tab is channel.ts's, the same function as the live badge's, and the stable
// gate's badge stays the guaranteed way back. What the section says is live-menu.mjs's, from dev-api's /live as its hub
// pushes it.
//
// Mounted only while the menu is open (the popover renders its content then), so the /live watch it holds lasts as
// long as somebody is looking; an admin's stable tab follows /live anyway (live-feed.ts), so it costs no extra read.
import { isAdminUser } from '@shell/store/type-map';
import { settingsSource } from '../settings-source';
import { watch as watchApi } from '../events';
import { releasePin, OUR_VERSION } from '../api';
import {
  switchToLive, backToStable, openLiveTab, reloadPage,
} from '../channel';
import { liveMenuView, liveTabOf } from '../live-menu.mjs';
import { liveReleaseView } from '../live-release.mjs';
import { readReleaseRecord, clearReleasePin } from '../release-install';
import { LIVE_FEED_EVERY_MS } from '../live-feed.mjs';
import { DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE } from '../config/constants';
import {
  Box, Divider, Row, Stack, UiButton, UiDot, UiIcon, UiMenuItem, UiText,
} from '../ui';

const LIVE_DOT_TONE = {
  live:   'accent',
  ok:     'done',
  busy:   'attention',
  failed: 'error',
};

export default {
  name: 'LiveMenu',

  components: {
    Box, Divider, Row, Stack, UiButton, UiDot, UiIcon, UiMenuItem, UiText,
  },

  // ── onboarding: live differs from stable (live-differs.mjs), from DevShell, which follows /live whether this is open or not ──
  props: {
    liveDiff: { type: Object, default: null },
  },
  // ── end onboarding ──

  /** `close`: something here took the person elsewhere (the live workspace's page), so the menu goes. */
  emits: ['close'],

  data() {
    return {
      /** dev-api's /live; undefined until the first record arrives. */
      record:   undefined,
      /** This tab's channel. It changes only with a reload, so it is read once. */
      tab:      liveTabOf(window),
      stopLive: null,
      /** The release pin as this page load read it (api.ts releasePin): asked once, for admins, and never again. */
      pin:        null,
      /** The release pin as this section last read it (Phase 5c, release-install.ts), and the owner's Clear. */
      pinRead:    null,
      pinReadFor: '',
      unpinning:  false,
      pinError:   '',
    };
  },

  computed: {
    /**
     * Whether the shell says this person is an admin. The shell's own reactive flag first: before its management
     * store has loaded, isAdminUser's schemaFor throws (the trap 0.3.806's pill fell into), and the flag is what is
     * sure to move when it has. Inside the Dev product the store has loaded before this renders.
     */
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

    view() {
      return liveMenuView({
        admin: this.admin, tab: this.tab, record: this.record, pin: this.pin, release: OUR_VERSION, off: settingsSource.read && !settingsSource.settings.extensionRepo,
      });
    },

    /** The release dev-api's runner is on, from /live's `release`: pushed, so nothing here reads it. */
    release() {
      return liveReleaseView(this.record?.release);
    },

    /** The pin as this section read it, else as the runner last read it; '' with none. */
    pinNow() {
      return this.pinRead ? this.pinRead.pin : String(this.record?.release?.pin?.pin || '');
    },

    /** The pin's line when the load's own read (view.pin) has none to say: a pin set since this page loaded. */
    pinLine() {
      if (this.view.pin || !this.pinNow) {
        return '';
      }

      return this.pinRead ? `Pinned to ${ this.pinRead.pin }${ this.pinRead.reason ? `: ${ this.pinRead.reason }` : '' }${ this.pinRead.at ? ` (${ this.pinRead.at })` : '' }` : this.release.pin;
    },

    /** When the pin is read again: the section opened, and each time the release moves. */
    pinStamp() {
      return this.record === undefined ? '' : `${ this.release.state } ${ this.record?.release?.version || '' } ${ this.record?.release?.pin?.pin || '' }`;
    },

    /** Why this tab automatically fell back from live to stable, if it did. */
    fallbackReason() {
      return String(window?.__devChannel?.fallback || '');
    },

    /** The live workspace's own page. */
    workspaceTo() {
      return {
        name:   WORKSPACE_ROUTE,
        params: {
          product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: this.view.workspace,
        },
      };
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
        // The release pin (Phase 5a): the install read it on load, so this is that read's answer, not another request.
        releasePin().then((pin) => {
          this.pin = pin;
        });
      },
    },

    pinStamp(stamp) {
      if (stamp && this.admin) {
        this.readPin();
      }
    },
  },

  beforeUnmount() {
    this.stopLive?.();
  },

  methods: {
    has(action) {
      return this.view.actions.includes(action);
    },

    // The tab's own moves are channel.ts's, called as they are: each reloads the page, or opens another tab.
    switchHere() {
      switchToLive();
    },

    openTab() {
      openLiveTab();
    },

    toStable() {
      backToStable();
    },

    reload() {
      reloadPage();
    },

    /** The release pin, read as the person (release-install.ts), once per move of the release. */
    async readPin(force = false) {
      const want = this.pinStamp;

      if (!force && want === this.pinReadFor) {
        return;
      }
      this.pinReadFor = want;
      try {
        const read = await readReleaseRecord();

        this.pinRead = { pin: read.pin, reason: read.reason, at: read.at };
      } catch (e) {
        this.pinRead = null;
      }
    },

    liveDotTone(tone) {
      return LIVE_DOT_TONE[tone] || 'muted';
    },

    /** The owner's Clear: the pin off, as the person, so installs follow the version order from the next page load. */
    async unpin() {
      if (this.unpinning) {
        return;
      }
      this.unpinning = true;
      this.pinError = '';
      try {
        await clearReleasePin();
        await this.readPin(true);
      } catch (e) {
        this.pinError = e?.message || String(e);
      } finally {
        this.unpinning = false;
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
      <Divider />
      <Box
        gutter
        pad="2"
      >
        <Stack gap="2">
          <UiText
            size="xs"
            weight="semibold"
            tone="muted"
          >
            Live extension
          </UiText>
          <!-- The build's detail is kept on the row for the Chrome rig, not drawn: the title says enough (2026-11-26). -->
          <Row
            gap="2"
            align="center"
            data-testid="dev-menu-live-state"
            :data-detail="view.detail"
          >
            <UiDot :tone="liveDotTone(view.tone)" />
            <UiText
              size="sm"
              truncate
            >
              {{ view.title }}
            </UiText>
          </Row>
          <!-- ── onboarding: why the stable tab's "Dev" pulses, in words (the notifications spec, 3.4 and criterion 25) ── -->
          <UiText
            v-if="liveDiff && liveDiff.differs && tab.active !== 'live'"
            size="xs"
            data-testid="dev-menu-live-why"
          >
            {{ liveDiff.why }}
          </UiText>
          <!-- ── end onboarding ── -->
          <UiText
            v-if="view.pin && view.pinStops"
            size="xs"
            tone="attention"
            data-testid="dev-menu-live-pin"
            :data-stops="String(view.pinStops)"
          >
            {{ view.pin }}
          </UiText>
          <UiText
            v-if="fallbackReason"
            size="xs"
            tone="attention"
            data-testid="dev-menu-live-fallback"
          >
            Fell back to stable: {{ fallbackReason }}
          </UiText>
          <UiText
            v-if="pinLine"
            size="xs"
            tone="attention"
            data-testid="dev-menu-live-pin-now"
          >
            {{ pinLine }}
          </UiText>

          <Row
            v-if="release.state !== 'idle'"
            gap="2"
            align="center"
            data-testid="dev-menu-live-release"
            :data-state="release.state"
          >
            <UiDot :tone="liveDotTone(release.tone)" />
            <UiText
              size="sm"
              truncate
              data-testid="dev-menu-live-release-title"
              :title="release.title"
            >
              {{ release.title }}
            </UiText>
          </Row>
          <UiButton
            v-if="pinNow"
            variant="tertiary"
            size="small"
            left-icon="icon-close"
            data-testid="dev-menu-live-unpin"
            :disabled="unpinning"
            title="Take the release pin off: installs follow the version order from the next page load"
            @click="unpin"
          >
            {{ unpinning ? 'Clearing the pin…' : 'Clear the pin' }}
          </UiButton>
          <UiText
            v-if="pinError"
            size="xs"
            tone="attention"
            role="alert"
            data-testid="dev-menu-live-pin-error"
          >
            {{ pinError }}
          </UiText>
        </Stack>
      </Box>

      <UiMenuItem
        v-if="has('switch')"
        data-testid="dev-menu-live-switch"
        title="This tab runs Workbench Live after one reload. Back to stable, in this menu, undoes it."
        :pulse="!!(liveDiff && liveDiff.differs)"
        :aria-label="liveDiff && liveDiff.differs ? `Switch this tab to Workbench Live. ${ liveDiff.why }` : undefined"
        @click="switchHere"
      >
        <template #icon>
          <UiIcon
            name="icon-refresh"
            size="xs"
            tone="muted"
          />
        </template>
        Switch this tab to Workbench Live
      </UiMenuItem>
      <UiMenuItem
        v-if="has('open')"
        data-testid="dev-menu-live-open"
        :pulse="!!(liveDiff && liveDiff.differs)"
        :aria-label="liveDiff && liveDiff.differs ? `Open Workbench Live in a new tab. ${ liveDiff.why }` : undefined"
        @click="openTab"
      >
        <template #icon>
          <UiIcon
            name="icon-external-link"
            size="xs"
            tone="muted"
          />
        </template>
        Open Workbench Live in a new tab
      </UiMenuItem>
      <UiMenuItem
        v-if="has('reload')"
        data-testid="dev-menu-live-reload"
        @click="reload"
      >
        <template #icon>
          <UiIcon
            name="icon-refresh"
            size="xs"
            tone="muted"
          />
        </template>
        #{{ view.ready }} ready · reload
      </UiMenuItem>
      <UiMenuItem
        v-if="has('stable')"
        data-testid="dev-menu-live-stable"
        title="This tab goes back to the released build, with one reload"
        @click="toStable"
      >
        <template #icon>
          <UiIcon
            name="icon-chevron-left"
            size="xs"
            tone="muted"
          />
        </template>
        Back to stable
      </UiMenuItem>
      <UiMenuItem
        v-if="has('workspace')"
        :to="workspaceTo"
        data-testid="dev-menu-live-workspace"
        @click="$emit('close')"
      >
        <template #icon>
          <UiIcon
            name="icon-folder"
            size="xs"
            tone="muted"
          />
        </template>
        <UiText truncate>
          Open {{ view.workspace }}
        </UiText>
      </UiMenuItem>
    </Stack>
  </Box>
</template>
