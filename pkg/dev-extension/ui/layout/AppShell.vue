<script>
// Application shell layout: viewport-locked header + collapsible sidebar + full-height main area.
// Integrates cleanly with Rancher's dashboard-root / main-layout grid so nested flex-height views
// (such as workspace conversations and terminals) always receive exact viewport height.
import { pageKeysScroller, pageKeysTop } from './page-keys.mjs';
import { adoptNativeTitles } from '../native-titles';
import { calmAppTooltips } from '../tips';
import { NarrowMixin } from '../../design/narrow';
import { openLayer } from '../../components/layers';
import { modalStack } from '../../components/modal-stack';

export default {
  name: 'AppShell',

  mixins: [NarrowMixin],

  props: {
    /** Hide header and sidebar chrome (full-window mode). */
    bare: {
      type:    Boolean,
      default: false,
    },

    /** Whether the mobile navigation drawer is open. */
    drawerOpen: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['close-drawer'],

  data() {
    /** `lifted`: a phone's open nav, and the top bar, drawn over every dialog up (and until the nav has slid away). */
    return { lifted: false };
  },

  computed: {
    navOpen() {
      return modalStack.navOpen;
    },
  },

  watch: {
    drawerOpen(open) {
      // Before the closed nav is inert, which would drop the focus of a row in it onto the page's body.
      if (!open && this.$refs.nav?.contains(document.activeElement)) {
        this.focusToggle();
      }
      this.lift(open);
    },

    /** A dialog opened from a phone's nav takes its place (DevModal), or closing the dialog would land in the nav. */
    navOpen(open) {
      if (!open && this.closeLayer) {
        // Before the dialog notes where the focus was, for when it closes: a list over the nav goes with the nav.
        this.focusToggle();
        this.$emit('close-drawer');
      }
    },
  },

  created() {
    // Before anything under the shell binds one: no tooltips on a touch screen, none rebuilt for nothing (ui/tips.ts).
    calmAppTooltips(this.$?.appContext?.directives);
  },

  mounted() {
    window.addEventListener('pointerdown', this.onPagePress);
    window.addEventListener('keydown', this.onPageKeyHeard, true);
    this.footerHeight();
    // Browser tooltips from markup Workbench does not write become its own (native-titles.ts).
    this.stopTitles = adoptNativeTitles();
    if (this.drawerOpen) {
      this.lift(true);
    }
  },

  updated() {
    this.footerHeight();
  },

  beforeUnmount() {
    window.removeEventListener('pointerdown', this.onPagePress);
    window.removeEventListener('keydown', this.onPageKeyHeard, true);
    window.removeEventListener('keydown', this.onPageKey);
    this.footerSeen?.disconnect();
    this.stopTitles?.();
    document.documentElement.style.removeProperty('--dev-footer-h');
    clearTimeout(this.liftTimer);
    this.closeLayer?.();
    if (this.closeLayer) {
      modalStack.navOpen = false;
    }
  },

  methods: {
    /** The focus on what opens a phone's nav, the nearest thing to it that stays in sight. */
    focusToggle() {
      this.$refs.toggle?.querySelector('button')?.focus({ preventScroll: true });
    },

    /**
     * A phone's nav shows whatever else is open (the person, 2026-12-17): open, the shell (its top bar and the nav) is
     * drawn over every dialog up, which goes inert under it (DevModal's `covered`), and the nav goes on the layer pile,
     * so Escape closes the nav first and Tab is not kept inside a dialog it covers. The shell is `position: fixed` on a
     * phone, so the nav's own z-index counted only inside it, and dialogs, teleported to the body, were drawn over it.
     */
    lift(open) {
      clearTimeout(this.liftTimer);
      if (open && this.narrow) {
        if (!this.closeLayer) {
          this.closeLayer = openLayer({
            contains: (node) => !!(this.$refs.nav?.contains(node) || this.$refs.header?.contains(node)),
            onKey:    (event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                this.$emit('close-drawer');

                return true;
              }

              // Tab is the page's to move, not a dialog's under the nav to keep.
              return event.key === 'Tab';
            },
          });
        }
        modalStack.navOpen = true;
        this.lifted = true;

        return;
      }
      if (this.closeLayer) {
        this.closeLayer();
        this.closeLayer = null;
        modalStack.navOpen = false;
      }
      // Over the dialogs until the nav has slid away (its transform takes 0.2s), or it would slide out under them.
      this.liftTimer = setTimeout(() => {
        this.lifted = false;
      }, 250);
    },

    /**
     * The footer is the window's last strip, under anything docked at the bottom (the agent panel, DockPanel): its
     * height is said once as `--dev-footer-h` on the document, which DockPanel stands on and the content makes room
     * for, and kept as the footer grows or goes.
     */
    footerHeight() {
      const el = this.$refs.footer;

      if (!el) {
        this.footerSeen?.disconnect();
        this.footerSeen = null;
        document.documentElement.style.removeProperty('--dev-footer-h');

        return;
      }
      const say = () => document.documentElement.style.setProperty('--dev-footer-h', `${ el.offsetHeight }px`);

      say();
      if (!this.footerSeen && typeof ResizeObserver !== 'undefined') {
        this.footerSeen = new ResizeObserver(say);
        this.footerSeen.observe(el);
      }
    },

    /**
     * With nothing focused the browser scrolls from the last press, and the page keys start there too. Only noted:
     * a press outside something is the layer pile's business (layers.ts), and nothing here closes on one.
     */
    onPagePress(event) {
      this.pagePressed = event.target;
    },

    /**
     * Heard first and answered last: each key moves the page's handler to the end of the window's listeners, so
     * every other handler (a pager's keys, a deck's Space) has the key first and can take it.
     */
    onPageKeyHeard() {
      window.removeEventListener('keydown', this.onPageKey);
      window.addEventListener('keydown', this.onPageKey);
    },

    /** End, Home, PageDown, PageUp and Space scroll the page whatever its scroller is (page-keys.mjs). */
    onPageKey(event) {
      const scroller = pageKeysScroller(event, {
        doc:     document,
        view:    window,
        main:    this.$refs.main,
        chrome:  [this.drawerOpen ? null : this.$refs.nav, this.$refs.header],
        pressed: this.pagePressed,
      });

      if (!scroller) {
        return;
      }
      event.preventDefault();
      // A key pressed again while the last one's scroll is still on its way goes on from where that one is going,
      // as the browser's own steps add up.
      const going = this.pageGoing;
      const now = scroller.scrollTop;
      const onItsWay = going && going.el === scroller && Date.now() - going.at < 1500 && now >= Math.min(going.from, going.top) && now <= Math.max(going.from, going.top);
      const top = pageKeysTop(event.key, event.shiftKey, { scrollTop: onItsWay ? going.top : now, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight });
      const still = event.repeat || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      this.pageGoing = {
        el: scroller, from: now, top, at: Date.now()
      };
      scroller.scrollTo({ top, behavior: still ? 'auto' : 'smooth' });
    },
  },
};
</script>

<template>
  <div
    class="dashboard-root dev-root ui-shell"
    :class="{ 'ui-shell--bare': bare, 'ui-shell--no-nav': !$slots.nav, 'ui-shell--footer': !bare && !!$slots.footer, 'ui-shell--lifted': lifted }"
  >
    <div
      class="dashboard-content ui-shell__content"
      :class="{ 'ui-shell__content--bare': bare }"
    >
      <header
        v-if="!bare && ($slots.header || $slots['mobile-toggle'])"
        ref="header"
        class="ui-shell__header"
      >
        <div
          v-if="$slots['mobile-toggle']"
          ref="toggle"
          class="ui-shell__mobile-toggle"
        >
          <slot name="mobile-toggle" />
        </div>
        <slot name="header" />
      </header>

      <!-- A phone's closed nav is only slid out of sight: inert, or Tab and the focus would still go to its rows. -->
      <aside
        v-if="!bare && $slots.nav"
        ref="nav"
        class="default-side-nav ui-shell__nav"
        :class="{ 'ui-shell__nav--open': drawerOpen }"
        :inert="(narrow && !drawerOpen) || null"
      >
        <slot name="nav" />
      </aside>

      <div
        v-if="drawerOpen"
        class="ui-shell__scrim"
        data-testid="dev-scrim"
        @click="$emit('close-drawer')"
      />

      <main
        ref="main"
        class="main-layout ui-shell__main"
        :inert="(lifted && drawerOpen) || null"
      >
        <slot />
      </main>
      <footer
        v-if="!bare && $slots.footer"
        ref="footer"
        class="ui-shell__footer"
      >
        <slot name="footer" />
      </footer>
    </div>

    <slot name="overlays" />
  </div>
</template>

<style lang="scss" scoped>
.ui-shell {
  // The visible height. On a phone `100vh` is the height with the address bar hidden, and this box is absolute
  // (Rancher's `.dashboard-root`), so the page scrolled by the bar's height wherever mobile.css's phone-width cap does
  // not reach: a phone on its side. `vh` stays for a browser without `dvh`; on a desktop the two are the same.
  height:     100vh;
  height:     100dvh;
  min-height: 0;
  overflow:   hidden;

  &--bare {
    --nav-width:     0px;
    --header-height: 0px;
  }

  // No navigation column at all (a host that draws its navigation in the header): the main area takes its width.
  &--no-nav {
    --nav-width: 0px;

    .ui-shell__content:not(.ui-shell__content--bare) {
      grid-template-areas:   'header' 'main';
      grid-template-columns: minmax(0, 1fr);
    }
  }

  // Declare the grid template directly rather than relying on Rancher's `.dashboard-content`, which on Rancher
  // v2.12.3 ships `grid-template-areas: none` and otherwise stretches `.ui-shell__header` to fill the viewport.
  &__content {
    display:               grid;
    grid-template-areas:   'header header' 'nav main';
    grid-template-rows:    var(--header-height, 55px) minmax(0, 1fr);
    grid-template-columns: var(--nav-width, 240px) minmax(0, 1fr);
    height:                100%;
    min-height:            0;

    &--bare {
      grid-template-areas:   'main';
      grid-template-rows:    minmax(0, 1fr);
      grid-template-columns: minmax(0, 1fr);
    }
  }

  &__header {
    grid-area:     header;
    position:      relative;
    z-index:       100;
    display:       flex;
    align-items:   center;
    gap:           var(--dev-space-4);
    padding:       0 calc(var(--dev-inset) - 8px) 0 calc(var(--dev-nav-pad-l, 20px) - 8px);
    border-bottom: 1px solid var(--header-border, var(--border));
    background:    var(--header-bg, var(--nav-bg, var(--body-bg)));
    min-width:     0;
  }

  &__mobile-toggle {
    display:     none;
    align-items: center;
    flex:        0 0 auto;
  }

  &__nav {
    grid-area:      nav;
    display:        flex;
    flex-direction: column;
    height:         100%;
    min-height:     0;
    overflow:       hidden;
    border-right:   1px solid var(--nav-border, var(--border));
    background:     var(--nav-bg, var(--body-bg));
  }

  &__main {
    grid-area:      main;
    display:        flex;
    flex-direction: column;
    min-height:     0;
    min-width:      0;
    overflow:       hidden;
  }

  // The content stops above the footer; a panel docked at the bottom reserves its own height on the root as before.
  // A margin rather than a height: Rancher's `.dashboard-content` grows to fill the root (flex 1 1 auto), which a height
  // does not hold back, and a page then ran the footer's height under a docked panel.
  &--footer .ui-shell__content {
    margin-bottom: var(--dev-footer-h, 0px);
  }

  // The window's last strip (Dev's usage meters), under a panel docked at the bottom and beside one docked to a side.
  &__footer {
    position:      fixed;
    left:          0;
    right:         0;
    bottom:        0;
    z-index:       calc(var(--dev-z-panel, 400) + 1);
    display:       flex;
    align-items:   center;
    gap:           var(--dev-space-5);
    min-height:    32px;
    padding:       var(--dev-space-2) var(--dev-inset);
    border-top:    1px solid var(--header-border, var(--border));
    background:    var(--header-bg, var(--nav-bg, var(--body-bg)));
    min-width:     0;
  }

  &__scrim {
    position:   fixed;
    inset:      0;
    z-index:    99;
    background: color-mix(in srgb, var(--body-bg) 60%, transparent);
  }
}

@media (max-width: 760px) {
  .ui-shell {
    --nav-width: 0px;
    position:    fixed;
    inset:       0;
    overflow:    hidden;
    overflow:    clip;
  }

  .ui-shell__content {
    overflow: hidden;
    overflow: clip;
  }

  .ui-shell__main {
    overscroll-behavior: contain;
  }

  .ui-shell__content:not(.ui-shell__content--bare) {
    grid-template-areas:   'header' 'main';
    grid-template-columns: minmax(0, 1fr);
  }

  .ui-shell__header {
    padding: 0 var(--dev-inset);
    gap:     var(--dev-space-2);
  }

  .ui-shell__mobile-toggle {
    display:     inline-flex;
    margin-left: calc(-1 * var(--dev-inset));
  }

  // Over the agent panel (DockPanel, --dev-z-panel), which a phone docks across most of the screen: the pages menu
  // opened under it, with only its first two rows in reach (the fresh-install loop's P1). Dialogs still come above.
  // A phone's open nav over every dialog (`lift`), under the toasts: the shell is fixed, so its children's z-indexes
  // count only inside it, and it has to be lifted itself.
  .ui-shell--lifted {
    z-index: calc(var(--dev-z-modal, 1200) + 50);
  }

  // The screen's width and height (vw, dvh), as DevModal's, not the layout viewport's that `right: 0` and `bottom: 0`
  // follow: a page under the nav a few pixels too wide widens that viewport (innerWidth 399 on a 390 phone), and the
  // nav ran 9px past the screen's right edge, its usage figures cut off (over the conversations, 2026-12-19).
  .ui-shell__nav {
    position:                   fixed;
    top:                        var(--header-height, 55px);
    left:                       0;
    z-index:                    calc(var(--dev-z-panel, 400) + 2);
    width:                      100vw;
    height:                     calc(100vh - var(--header-height, 55px));
    height:                     calc(100dvh - var(--header-height, 55px));
    border-right:               0;
    padding-bottom:             env(safe-area-inset-bottom, 0px);
    overflow-y:                 auto;
    -webkit-overflow-scrolling: touch;
    transform:                  translateX(-100%);
    transition:                 transform 0.2s ease;

    &--open {
      z-index:   calc(var(--dev-z-modal, 1200) + 50);
      transform: translateX(0);
    }
  }
}
</style>
