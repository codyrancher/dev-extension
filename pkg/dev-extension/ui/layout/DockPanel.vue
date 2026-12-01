<script>
// Fixed, edge-docked, resizable panel container (bottom, left, or right edge of the viewport).
// Owns opaque surface, elevation, resize grip hit-area, and full-height flex column propagation.
export default {
  name: 'DockPanel',

  props: {
    placement: {
      type:      String,
      default:   'bottom',
      validator: (v) => ['bottom', 'left', 'right'].includes(v),
    },

    /** Height (when bottom) or width (when left/right) in pixels. */
    size: {
      type:    Number,
      default: 360,
    },

    dragging: {
      type:    Boolean,
      default: false,
    },

    /**
     * Which band it sits in: `panel`, the agent panel's, over Rancher's header and its own dialogs; or `page`, beside a
     * Rancher page that makes room for it (the App builder), under everything Rancher opens over a page - its slide-in,
     * its dialogs, its menus and tooltips - so a confirm dialog is never cut off by the drawer's edge.
     */
    layer: {
      type:      String,
      default:   'panel',
      validator: (v) => ['panel', 'page'].includes(v),
    },
  },

  emits: ['grab'],

  computed: {
    panelStyle() {
      return this.placement === 'bottom'
        ? { height: `${ this.size }px` }
        : { width: `${ this.size }px` };
    },

    gripEdge() {
      return this.placement === 'bottom' ? 'n' : this.placement === 'left' ? 'e' : 'w';
    },
  },
};
</script>

<template>
  <div
    class="ui-dock-panel"
    :class="[`ui-dock-panel--${ placement }`, `ui-dock-panel--layer-${ layer }`, { 'ui-dock-panel--dragging': dragging }]"
    :style="panelStyle"
  >
    <div
      class="ui-dock-panel__grip"
      :class="`ui-dock-panel__grip--${ gripEdge }`"
      @mousedown="$emit('grab', gripEdge, $event)"
    />
    <slot />
  </div>
</template>

<style lang="scss" scoped>
.ui-dock-panel {
  position:       fixed;
  z-index:        var(--dev-z-panel, 400);
  display:        flex;
  flex-direction: column;
  background:     var(--terminal-bg, var(--body-bg));
  box-shadow:     0 0 18px var(--shadow, var(--border));
  min-height:     0;
  min-width:      0;

  &--dragging {
    user-select: none;
    cursor:      grabbing;
  }

  // Over Rancher's header (14), under its loading veil (51), slide-in (52), dialogs (53), menus (55) and tooltips (57).
  &--layer-page {
    z-index: 50;
  }

  // Standing on a page's footer when it has one (AppShell's `--dev-footer-h`), which stays the window's last strip.
  &--bottom {
    left:       0;
    right:      0;
    bottom:     var(--dev-footer-h, 0px);
    border-top: 1px solid var(--border);
  }

  &--left {
    left:         0;
    top:          0;
    bottom:       var(--dev-footer-h, 0px);
    border-right: 1px solid var(--border);
  }

  &--right {
    right:       0;
    top:         0;
    bottom:      var(--dev-footer-h, 0px);
    border-left: 1px solid var(--border);
  }

  &__grip {
    position: absolute;
    z-index:  2;

    &--n { top: -2px; left: 0; right: 0; height: 5px; cursor: ns-resize; }
    &--e { top: 0; bottom: 0; right: -2px; width: 5px; cursor: ew-resize; }
    &--w { top: 0; bottom: 0; left: -2px; width: 5px; cursor: ew-resize; }
  }

  :deep(.tabbed),
  :deep(.tabbed-container) {
    display:        flex;
    flex-direction: column;
    flex:           1 1 auto;
    min-height:     0;
    min-width:      0;
    max-width:      100%;
  }

  :deep(.tab-container) {
    display:        flex;
    flex-direction: column;
    flex:           1 1 auto;
    min-height:     0;
    min-width:      0;
    max-width:      100%;
    overflow:       hidden;
    padding:        0 !important;

    > section {
      display:        flex;
      flex-direction: column;
      flex:           1 1 auto;
      height:         100%;
      min-height:     0;
    }
  }

  :deep([role='tabpanel']) {
    display:        flex;
    flex-direction: column;
    flex:           1 1 auto;
    min-height:     0;
    min-width:      0;
    max-width:      100%;
    overflow:       hidden;
  }
}

@media (max-width: 760px) {
  .ui-dock-panel {
    top:        auto !important;
    left:       0 !important;
    right:      0 !important;
    bottom:     0 !important;
    width:      100% !important;
    max-width:  100% !important;
    height:     85dvh !important;
    max-height: 85dvh !important;
    border:     0;
    border-top: 1px solid var(--border);

    &__grip {
      display: none;
    }
  }
}
</style>
