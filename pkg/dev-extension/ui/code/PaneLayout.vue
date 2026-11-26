<script>
// A navigator, the thing being looked at, and a docked panel: the shape of a code review.
//
// The navigator (a file tree, an index) is a column on the left. The main area takes the rest.
// The dock (a conversation, details) is a column on the right when there is room for one beside
// a readable main area, and a band under the main area when there is not - so opening it never
// squeezes the thing being read into a strip. Under 760px the navigator leaves the row and comes
// back over the main area while `navOpen` is set, from a toggle the caller draws in the
// `nav-toggle` slot - or anywhere inside the layout, in an element marked `data-pane-narrow`,
// which is only shown at that width.
//
// The widths are the container's, not the window's (a container query): the same layout inside a
// dialog that is narrower than the window lays itself out for the dialog.
export default {
  name: 'PaneLayout',

  props: {
    navWidth: {
      type:    String,
      default: '260px',
    },

    dockWidth: {
      type:    String,
      default: '400px',
    },

    /** Whether the dock is shown at all. */
    dock: {
      type:    Boolean,
      default: false,
    },

    /** At the narrowest, whether the navigator is open over the main area. */
    navOpen: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['close-nav'],

  computed: {
    vars() {
      return { '--ui-pane-nav': this.navWidth, '--ui-pane-dock': this.dockWidth };
    },
  },
};
</script>

<template>
  <div
    class="ui-pane"
    :style="vars"
  >
    <div
      class="ui-pane__grid"
      :class="{ 'ui-pane__grid--dock': dock && $slots.dock, 'ui-pane__grid--nav-open': navOpen }"
    >
      <div class="ui-pane__nav">
        <slot name="nav" />
      </div>
      <div
        v-if="navOpen"
        class="ui-pane__scrim"
        aria-hidden="true"
        @click="$emit('close-nav')"
      />
      <div class="ui-pane__main">
        <div
          v-if="$slots['nav-toggle']"
          class="ui-pane__toggle"
        >
          <slot name="nav-toggle" />
        </div>
        <slot />
      </div>
      <div
        v-if="dock && $slots.dock"
        class="ui-pane__dock"
      >
        <slot name="dock" />
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.ui-pane {
  container-type: inline-size;
  display:        flex;
  flex-direction: column;
  flex:           1 1 0%;
  min-width:      0;
  min-height:     0;
}

.ui-pane__grid {
  position:              relative;
  display:               grid;
  flex:                  1 1 0%;
  min-height:            0;
  grid-template-columns: var(--ui-pane-nav) minmax(0, 1fr);
  grid-template-rows:    minmax(0, 1fr);
  grid-template-areas:   'nav main';
}

.ui-pane__nav,
.ui-pane__main,
.ui-pane__dock {
  display:        flex;
  flex-direction: column;
  min-width:      0;
  min-height:     0;
  overflow:       hidden;
}

.ui-pane__nav {
  grid-area:    nav;
  border-right: 1px solid var(--border);
}

.ui-pane__main { grid-area: main; }

.ui-pane__dock { grid-area: dock; }

.ui-pane__toggle,
.ui-pane__scrim { display: none; }

// Shown only at the narrowest (below): before the container queries, which override it.
.ui-pane :deep([data-pane-narrow]) { display: none; }

// Room for all three: the dock is a column of its own.
@container (min-width: 1180px) {
  .ui-pane__grid--dock {
    grid-template-columns: var(--ui-pane-nav) minmax(0, 1fr) var(--ui-pane-dock);
    grid-template-areas:   'nav main dock';
  }

  .ui-pane__grid--dock .ui-pane__dock { border-left: 1px solid var(--border); }
}

// Not enough room beside the main area: the dock is a band under it, about half - what is docked
// is usually a conversation, which is unreadable in a strip, and what is above it is the code the
// conversation is about.
@container (max-width: 1179px) {
  .ui-pane__grid--dock {
    grid-template-rows:  minmax(0, 1fr) minmax(280px, 48%);
    grid-template-areas: 'nav main' 'nav dock';
  }

  .ui-pane__grid--dock .ui-pane__dock { border-top: 1px solid var(--border); }
}

// A phone, or a dialog as narrow as one: the navigator is a sheet over the main area.
@container (max-width: 760px) {
  .ui-pane__grid,
  .ui-pane__grid--dock {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:   'main';
  }

  // On a phone what is docked opens over the page by itself (a sheet); the band is as tall as
  // what is in it, up to a little under half the screen.
  .ui-pane__grid--dock {
    grid-template-rows:  minmax(0, 1fr) auto;
    grid-template-areas: 'main' 'dock';
  }

  .ui-pane__grid--dock .ui-pane__dock { max-height: 40vh; }

  .ui-pane__nav {
    position:     absolute;
    inset:        0 auto 0 0;
    z-index:      3;
    width:        min(320px, 86%);
    border-right: 1px solid var(--border);
    background:   var(--body-bg);
    box-shadow:   0 8px 28px color-mix(in srgb, var(--body-text) 22%, transparent);
    transform:    translateX(-105%);
    visibility:   hidden;
    transition:   transform .16s ease, visibility .16s;
  }

  .ui-pane__grid--nav-open .ui-pane__nav {
    transform:  none;
    visibility: visible;
  }

  .ui-pane__grid--nav-open .ui-pane__scrim {
    display:    block;
    position:   absolute;
    inset:      0;
    z-index:    2;
    background: color-mix(in srgb, var(--body-text) 18%, transparent);
  }

  .ui-pane__toggle { display: flex; }

  .ui-pane :deep([data-pane-narrow]) { display: flex; }
}


@media (prefers-reduced-motion: reduce) {
  .ui-pane__nav { transition: none; }
}
</style>
