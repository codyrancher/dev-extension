<script>
// The Dev menu's Live section (docs/live-dev/plan.md, "Phase 3b"): start live dev on an experiment workspace, follow
// its build, switch this tab to live and back, open a live tab, stop it. The owner's alone (decision 5: admins only).
//
// A convenience, drawn by whichever product runs in this tab, which in a live tab is the branch's own code and may be
// broken. So everything here that moves a tab is channel.ts's, the same functions as the pill's, and the stable gate's
// pill stays the guaranteed way back. The slot is started by live-feed.ts's startLiveSlot, the one Start the Tools
// strip uses too, and what the section says is live-menu.mjs's, from dev-api's /live as its hub pushes it.
//
// Mounted only while the menu is open (the popover renders its content then), so the /live watch it holds lasts as
// long as somebody is looking; an admin's stable tab follows /live anyway (live-feed.ts), so it costs no extra read.
import { isAdminUser } from '@shell/store/type-map';
import { watch as watchApi } from '../events';
import {
  listAllWorkspaces, registrarState, releasePin, OUR_VERSION,
} from '../api';
import { startLiveSlot, stopLiveSlot, newLiveExperiment } from '../live-feed';
import {
  switchToLive, backToStable, openLiveTab, reloadPage,
} from '../channel';
import { liveMenuView, liveTabOf } from '../live-menu.mjs';
import { LIVE_FEED_EVERY_MS } from '../live-feed.mjs';
import { DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE } from '../config/constants';

export default {
  name: 'LiveMenu',

  props: {
    /**
     * Drawn in the drawer's Live tab (LivePanel.vue) rather than in the dropdown: the same section, laid out across
     * the tab's width with its moves in a row.
     */
    inline: {
      type:    Boolean,
      default: false,
    },
  },

  /**
   * `close`: something here took the person elsewhere (the experiment's page), so the menu goes. `view` and `record`:
   * what the section says and the /live record it says it from, for the drawer's Live tab, which draws its status dot
   * and reads the build's log and changes from them rather than following /live a second time.
   */
  emits: ['close', 'view', 'record'],

  data() {
    return {
      /** dev-api's /live; undefined until the first record arrives. */
      record:   undefined,
      /** This tab's channel. It changes only with a reload, so it is read once. */
      tab:      liveTabOf(window),
      busy:     '',
      /** The workspace Start was pressed for, until /live says who holds the slot. */
      starting: '',
      error:    '',
      /** New experiment's name, while the field is open. */
      naming:   false,
      name:     '',
      stopLive: null,
      /** The release pin as this page load read it (api.ts releasePin): asked once, for admins, and never again. */
      pin:      null,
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
        admin: this.admin, tab: this.tab, record: this.record, rows: registrarState.list?.workspaces || [], starting: this.starting, pin: this.pin, release: OUR_VERSION,
      });
    },

    /** The experiment's own page. */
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
    view: {
      immediate: true,
      handler(view) {
        this.$emit('view', view);
      },
    },

    admin: {
      immediate: true,
      handler(admin) {
        if (!admin || this.stopLive) {
          return;
        }
        this.stopLive = watchApi('/live', (record) => {
          this.record = record || null;
          if (record?.bound) {
            this.starting = '';
          }
          this.$emit('record', this.record);
        }, { every: LIVE_FEED_EVERY_MS });
        // The experiments come from the registrar, which the sidebar keeps; asked once here in case nothing has yet.
        listAllWorkspaces().catch(() => undefined);
        // The release pin (Phase 5a): the install read it on load, so this is that read's answer, not another request.
        releasePin().then((pin) => {
          this.pin = pin;
        });
      },
    },
  },

  beforeUnmount() {
    this.stopLive?.();
  },

  methods: {
    has(action) {
      return this.view.actions.includes(action);
    },

    async run(what, step) {
      this.busy = what;
      this.error = '';
      try {
        await step();
      } catch (e) {
        this.error = e?.message || String(e);
        this.starting = '';
      } finally {
        this.busy = '';
      }
    },

    /** Start the slot on an experiment: the Tools strip's own Start (live-feed.ts). */
    start(workspace) {
      this.starting = workspace;

      return this.run('start', () => startLiveSlot(workspace));
    },

    openNaming() {
      this.naming = true;
      this.$nextTick(() => this.$refs.name?.focus());
    },

    /** New experiment: the workspace made as the Create Workspace dialog makes one, then the same Start. */
    createAndStart() {
      const typed = this.name.trim();

      if (!typed) {
        return;
      }

      return this.run('new', async() => {
        const made = await newLiveExperiment(this.$store, typed);

        // /live may already have said who holds the slot while the start was answering: then there is nothing to wait for,
        // and a name left here would read as "starting" again once the slot is stopped.
        this.starting = this.record?.bound ? '' : made;
        this.naming = false;
        this.name = '';
      });
    },

    stop() {
      this.starting = '';

      return this.run('stop', () => stopLiveSlot(this.view.workspace));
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
  },
};
</script>

<template>
  <div
    v-if="view.show"
    class="live-menu"
    :class="{ 'live-menu--inline': inline }"
    data-testid="dev-menu-live"
    :data-kind="view.kind"
  >
    <span
      v-if="!inline"
      class="live-menu__head"
    >Live dev</span>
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

    <template v-if="view.kind === 'idle'">
      <button
        v-for="workspace in view.experiments"
        :key="`start:${ workspace }`"
        type="button"
        class="live-menu__item"
        data-testid="dev-menu-live-start"
        :data-workspace="workspace"
        :disabled="!!busy"
        :title="`Build ${ workspace }'s pkg/dev-extension on every save, for tabs you switch to live`"
        @click="start(workspace)"
      >
        <i class="icon icon-play" /> <span class="live-menu__label">{{ workspace }}</span>
      </button>
      <button
        v-if="!naming"
        type="button"
        class="live-menu__item"
        data-testid="dev-menu-live-new"
        :disabled="!!busy"
        @click="openNaming"
      >
        <i class="icon icon-plus" /> New experiment
      </button>
      <form
        v-else
        class="live-menu__form"
        @submit.prevent="createAndStart"
      >
        <input
          ref="name"
          v-model="name"
          class="live-menu__input"
          data-testid="dev-menu-live-new-name"
          placeholder="experiment name"
          aria-label="The new experiment's name"
          autocomplete="off"
          spellcheck="false"
        >
        <button
          type="submit"
          class="live-menu__go"
          data-testid="dev-menu-live-create"
          :disabled="!!busy || !name.trim()"
        >
          {{ busy === 'new' ? 'Making…' : 'Start' }}
        </button>
      </form>
    </template>

    <button
      v-if="has('switch')"
      type="button"
      class="live-menu__item"
      data-testid="dev-menu-live-switch"
      title="This tab runs the live build after one reload. Back to stable, here or on the pill, undoes it."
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
    <button
      v-if="has('stop')"
      type="button"
      class="live-menu__item live-menu__item--danger"
      data-testid="dev-menu-live-stop"
      :disabled="!!busy"
      title="Stop the live build. The live UIPlugin goes with it, and every tab is back to the released bundle alone."
      @click="stop"
    >
      <i class="icon icon-close" /> {{ busy === 'stop' ? 'Stopping…' : 'Stop live dev' }}
    </button>
    <p
      v-if="error"
      class="live-menu__error"
      role="alert"
      data-testid="dev-menu-live-error"
    >
      {{ error }}
    </p>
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

    &--danger { color: var(--error); }
  }

  &__label {
    min-width:     0;
    overflow:      hidden;
    text-overflow: ellipsis;
    white-space:   nowrap;
  }

  &__form {
    display: flex;
    gap:     var(--dev-space-2);
    padding: var(--dev-space-2) var(--dev-space-4);
  }

  &__input {
    flex:          1 1 auto;
    min-width:     0;
    height:        28px;
    min-height:    0;
    padding:       0 var(--dev-space-3);
    line-height:   1.4;
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    background:    var(--input-bg, var(--body-bg));
    color:         var(--body-text);
    font-size:     13px;
  }

  &__go {
    flex:          0 0 auto;
    height:        28px;
    min-height:    0;
    padding:       0 var(--dev-space-4);
    line-height:   1.4;
    border:        0;
    border-radius: var(--dev-r-ctl);
    background:    var(--primary);
    color:         var(--primary-text, #fff);
    font-size:     13px;
    cursor:        pointer;

    &:disabled { opacity: 0.55; cursor: default; }
  }

  &__error {
    margin:        0;
    padding:       var(--dev-space-2) var(--dev-space-4);
    font-size:     12px;
    line-height:   1.4;
    color:         var(--error);
    overflow-wrap: anywhere;
  }
}

// In the drawer's Live tab: the tab's width, no rules above and below (the tab is its own box), and the moves in a
// row of buttons under the title, so the section takes three lines of a drawer docked at the bottom and not ten.
.live-menu--inline {
  width:         auto;
  margin:        0;
  padding:       0;
  border-top:    0;
  border-bottom: 0;
  display:       flex;
  flex-wrap:     wrap;
  align-items:   center;
  gap:           var(--dev-space-2) var(--dev-space-3);

  .live-menu__state {
    padding:   0;
    font-size: 14px;
    flex:      0 1 auto;
  }

  .live-menu__detail {
    padding: 0;
    flex:    1 1 200px;
  }

  .live-menu__pin {
    padding: 0;
    flex:    1 1 100%;
  }

  .live-menu__item {
    width:         auto;
    flex:          0 0 auto;
    padding:       var(--dev-space-1) var(--dev-space-3);
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl);
    font-size:     12px;
  }

  .live-menu__form {
    padding: 0;
    flex:    1 1 260px;
  }

  .live-menu__error {
    flex:    1 1 100%;
    padding: 0;
  }
}

// A phone: rows and the field big enough for a thumb, and the section no wider than the window allows.
@media (max-width: 760px) {
  .live-menu {
    width: min(280px, calc(100vw - 32px));

    &__item { min-height: 44px; }
    &__input,
    &__go { height: 40px; }
  }

  // The drawer's tab is the window's width already; the dropdown's bound is not this variant's.
  .live-menu--inline { width: auto; }
}
</style>
