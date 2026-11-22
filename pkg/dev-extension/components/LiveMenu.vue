<script>
// The Dev menu's Live section (docs/live-dev/plan.md, "Phase 3b" and "Always on"): the live build's state, switching this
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

export default {
  name: 'LiveMenu',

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
      pinNote:    '',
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
        admin: this.admin, tab: this.tab, record: this.record, pin: this.pin, release: OUR_VERSION,
      });
    },

    /** The release dev-api's runner is on, from /live's `release`: pushed, so nothing here reads it. */
    release() {
      return liveReleaseView(this.record?.release);
    },

    /** The runner's checks after the install that have not passed: the ones worth the menu's room. */
    failingChecks() {
      return this.release.checks.filter((check) => !check.ok);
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

    /** Live backend status summary when backends are running live or have failed builds. */
    backendNote() {
      const b = this.record?.build?.backends;

      if (!b) {
        return '';
      }
      const failed = Object.entries(b.runtime?.failedBuilds || {});

      if (failed.length) {
        return `Backend live failed (${ failed.map(([k]) => k).join(', ') })`;
      }
      if (b.runtime?.active && b.mode?.channel !== 'stable') {
        return `Backends live (${ b.runtime.active })`;
      }

      return '';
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

    /** The owner's Clear: the pin off, as the person, so installs follow the version order from the next page load. */
    async unpin() {
      if (this.unpinning) {
        return;
      }
      this.unpinning = true;
      this.pinError = '';
      this.pinNote = '';
      try {
        this.pinNote = await clearReleasePin();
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
  <div
    v-if="view.show"
    class="live-menu"
    data-testid="dev-menu-live"
    :data-kind="view.kind"
  >
    <span class="live-menu__head">Live dev</span>
    <div
      class="live-menu__state"
      data-testid="dev-menu-live-state"
    >
      <i
        class="live-menu__dot"
        :class="`live-menu__dot--${ view.tone }`"
      />
      <span class="live-menu__title">{{ view.title }}</span>
    </div>
    <span
      v-if="view.detail"
      class="live-menu__detail"
      data-testid="dev-menu-live-detail"
    >{{ view.detail }}</span>
    <span
      v-if="view.pin"
      class="live-menu__pin"
      :class="{ 'live-menu__pin--stops': view.pinStops }"
      data-testid="dev-menu-live-pin"
      :data-stops="String(view.pinStops)"
    >{{ view.pin }}</span>
    <span
      v-if="fallbackReason"
      class="live-menu__pin live-menu__pin--stops"
      data-testid="dev-menu-live-fallback"
    >Fell back to stable: {{ fallbackReason }}</span>
    <span
      v-if="backendNote"
      class="live-menu__pin"
      data-testid="dev-menu-live-backends"
    >{{ backendNote }}</span>
    <span
      v-if="pinLine"
      class="live-menu__pin live-menu__pin--stops"
      data-testid="dev-menu-live-pin-now"
    >{{ pinLine }}</span>

    <!-- The release the runner is on (Phases 5b and 5c), when there is one: one line, and what is wrong with it. -->
    <div
      v-if="release.state !== 'idle'"
      class="live-menu__release"
      data-testid="dev-menu-live-release"
      :data-state="release.state"
    >
      <div class="live-menu__state">
        <i
          class="live-menu__dot"
          :class="`live-menu__dot--${ release.tone }`"
        />
        <span
          class="live-menu__title"
          data-testid="dev-menu-live-release-title"
          :title="release.title"
        >{{ release.title }}</span>
      </div>
      <span
        v-if="release.detail"
        class="live-menu__detail"
        data-testid="dev-menu-live-release-detail"
      >{{ release.detail }}</span>
      <span
        v-if="release.install"
        class="live-menu__detail"
        data-testid="dev-menu-live-release-install"
      >{{ release.install }}</span>
      <span
        v-for="check in failingChecks"
        :key="check.name"
        class="live-menu__detail"
        data-testid="dev-menu-live-release-check"
        :data-check="check.name"
      >{{ check.label }}: not yet{{ check.said ? ` · ${ check.said }` : '' }}</span>
    </div>
    <button
      v-if="pinNow"
      type="button"
      class="live-menu__item"
      data-testid="dev-menu-live-unpin"
      :disabled="unpinning"
      title="Take the release pin off: installs follow the version order from the next page load"
      @click="unpin"
    >
      <i class="icon icon-close" /> {{ unpinning ? 'Clearing the pin…' : 'Clear the pin' }}
    </button>
    <span
      v-if="pinError"
      class="live-menu__pin live-menu__pin--stops"
      role="alert"
      data-testid="dev-menu-live-pin-error"
    >{{ pinError }}</span>
    <span
      v-else-if="pinNote"
      class="live-menu__pin"
      data-testid="dev-menu-live-pin-note"
    >{{ pinNote }}</span>

    <button
      v-if="has('switch')"
      type="button"
      class="live-menu__item"
      data-testid="dev-menu-live-switch"
      title="This tab runs the live build after one reload. Back to stable, here or on the Live badge, undoes it."
      @click="switchHere"
    >
      <i class="icon icon-refresh" /> Switch this tab to live
    </button>
    <button
      v-if="has('open')"
      type="button"
      class="live-menu__item"
      data-testid="dev-menu-live-open"
      @click="openTab"
    >
      <i class="icon icon-external-link" /> Open live tab
    </button>
    <button
      v-if="has('reload')"
      type="button"
      class="live-menu__item"
      data-testid="dev-menu-live-reload"
      @click="reload"
    >
      <i class="icon icon-refresh" /> #{{ view.ready }} ready · reload
    </button>
    <button
      v-if="has('stable')"
      type="button"
      class="live-menu__item"
      data-testid="dev-menu-live-stable"
      title="This tab goes back to the released build, with one reload"
      @click="toStable"
    >
      <i class="icon icon-chevron-left" /> Back to stable
    </button>
    <router-link
      v-if="has('workspace')"
      :to="workspaceTo"
      class="live-menu__item"
      data-testid="dev-menu-live-workspace"
      @click="$emit('close')"
    >
      <i class="icon icon-folder" /> <span class="live-menu__label">Open {{ view.workspace }}</span>
    </router-link>
  </div>
</template>

<style lang="scss" scoped>
// The menu's own look (pages/DevShell.vue's `.dev-top__item`), restated: the popover is teleported to the body,
// outside `.dev-root`, and a parent's scoped rules do not reach a child component's elements.
.live-menu {
  // A width of its own, whatever it says: the popover is placed (and kept inside the window) from the width it has
  // when it opens, and this section's words change after that as /live is pushed. A section that grew with its
  // words pushed the menu past a phone's right edge (the rig's menu-phone); a long first error wraps instead.
  width:         280px;
  max-width:     100%;
  margin:        var(--dev-space-2) 0;
  padding:       var(--dev-space-2) 0;
  border-top:    1px solid var(--border);
  border-bottom: 1px solid var(--border);

  &__head {
    display:        block;
    padding:        var(--dev-space-2) var(--dev-space-4) 0;
    font-size:      11px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color:          var(--muted);
  }

  &__state {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-3);
    padding:     var(--dev-space-2) var(--dev-space-4);
    font-size:   13px;
    color:       var(--body-text);
    min-width:   0;
  }

  &__title {
    min-width:     0;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
  }

  // The width of the rows' icons, so the title starts where their labels do.
  &__dot {
    flex:          0 0 auto;
    width:         8px;
    height:        8px;
    margin:        0 4px;
    border-radius: 50%;
    background:    var(--muted);

    // The pill's own magenta: the same thing said in the same colour wherever it is said.
    &--live { background: #b5179e; }
    &--ok { background: var(--success); }
    &--busy { background: var(--warning); }
    &--failed { background: var(--error); }
  }

  &__detail {
    display:       block;
    padding:       0 var(--dev-space-4) var(--dev-space-2) calc(var(--dev-space-4) + 16px + var(--dev-space-3));
    font-size:     12px;
    line-height:   1.4;
    color:         var(--muted);
    overflow-wrap: anywhere;
  }

  // The release pin, under the slot's state: the same indent as the detail, in the warning colour while it keeps this
  // tab from installing.
  &__pin {
    display:       block;
    padding:       0 var(--dev-space-4) var(--dev-space-2) calc(var(--dev-space-4) + 16px + var(--dev-space-3));
    font-size:     12px;
    line-height:   1.4;
    color:         var(--muted);
    overflow-wrap: anywhere;

    &--stops { color: var(--warning); }
  }

  &__item {
    display:         flex;
    align-items:     center;
    gap:             var(--dev-space-3);
    box-sizing:      border-box;
    width:           100%;
    padding:         var(--dev-space-3) var(--dev-space-4);
    min-height:      0;
    // Rancher's global button rule sets a 40px line-height, which would make these rows twice the height of the
    // menu's links above them.
    line-height:     1.4;
    border:          0;
    background:      transparent;
    color:           var(--body-text);
    font-size:       13px;
    text-align:      left;
    text-decoration: none;
    cursor:          pointer;

    .icon { width: 16px; flex: 0 0 16px; text-align: center; }

    &:hover:not(:disabled) { background: var(--accent-btn); color: var(--link); }
    &:disabled { opacity: 0.55; cursor: default; }
  }

  &__label {
    min-width:     0;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
  }
}

// A phone: rows big enough for a thumb, and the section no wider than the window allows.
@media (max-width: 760px) {
  .live-menu {
    width: min(280px, calc(100vw - 32px));

    &__item { min-height: 44px; }
  }
}
</style>
