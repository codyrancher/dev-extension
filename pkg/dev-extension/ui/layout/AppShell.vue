<script>
// Application shell layout: viewport-locked header + collapsible sidebar + full-height main area.
// Integrates cleanly with Rancher's dashboard-root / main-layout grid so nested flex-height views
// (such as workspace conversations and terminals) always receive exact viewport height.
export default {
  name: 'AppShell',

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
};
</script>

<template>
  <div
    class="dashboard-root dev-root ui-shell"
    :class="{ 'ui-shell--bare': bare }"
  >
    <div
      class="dashboard-content ui-shell__content"
      :class="{ 'ui-shell__content--bare': bare }"
    >
      <header
        v-if="!bare && ($slots.header || $slots['mobile-toggle'])"
        class="ui-shell__header"
      >
        <div
          v-if="$slots['mobile-toggle']"
          class="ui-shell__mobile-toggle"
        >
          <slot name="mobile-toggle" />
        </div>
        <slot name="header" />
      </header>

      <aside
        v-if="!bare && $slots.nav"
        class="default-side-nav ui-shell__nav"
        :class="{ 'ui-shell__nav--open': drawerOpen }"
      >
        <slot name="nav" />
      </aside>

      <div
        v-if="drawerOpen"
        class="ui-shell__scrim"
        data-testid="dev-scrim"
        @click="$emit('close-drawer')"
      />

      <main class="main-layout ui-shell__main">
        <slot />
      </main>
    </div>

    <slot name="overlays" />
  </div>
</template>

<style lang="scss" scoped>
.ui-shell {
  height:     100vh;
  min-height: 0;
  overflow:   hidden;

  &--bare {
    --nav-width:     0px;
    --header-height: 0px;
  }

  &__content {
    height:     100%;
    min-height: 0;
  }

  &__header {
    grid-area:     header;
    position:      relative;
    z-index:       100;
    display:       flex;
    align-items:   center;
    gap:           var(--dev-space-4);
    padding:       0 var(--dev-inset) 0 calc(var(--dev-nav-pad-l, 20px) - 8px);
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
  }

  .ui-shell__header {
    padding: 0 var(--dev-inset) 0 var(--dev-space-2);
    gap:     var(--dev-space-2);
  }

  .ui-shell__mobile-toggle {
    display: inline-flex;
  }

  .ui-shell__nav {
    position:                   fixed;
    top:                        var(--header-height, 55px);
    right:                      0;
    bottom:                     0;
    left:                       0;
    z-index:                    100;
    width:                      100%;
    height:                     auto;
    border-right:               0;
    padding-bottom:             env(safe-area-inset-bottom, 0px);
    overflow-y:                 auto;
    -webkit-overflow-scrolling: touch;
    transform:                  translateX(-100%);
    transition:                 transform 0.2s ease;

    &--open {
      transform: translateX(0);
    }
  }
}
</style>
