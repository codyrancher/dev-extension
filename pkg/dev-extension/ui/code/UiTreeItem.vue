<script>
// One row of a tree: indented by its depth, with a chevron when it has rows under it.
//
// A `treeitem` in the WAI-ARIA tree pattern. The tree's container owns the keyboard (which row is
// focused, what the arrows do), because only it knows the rows around this one; this row says
// what it is - its level, whether it is open, whether it is the current one - and takes focus
// when it is the tree's one tab stop.
export default {
  name: 'UiTreeItem',

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    /** How deep it is: 0 for a row at the top. */
    depth: {
      type:    Number,
      default: 0,
    },

    /** It has rows under it, and so a chevron and an open/closed state. */
    branch: {
      type:    Boolean,
      default: false,
    },

    expanded: {
      type:    Boolean,
      default: false,
    },

    /** The row the view is on: drawn in the accent, and `aria-current`. */
    current: {
      type:    Boolean,
      default: false,
    },

    /** The tree's one tab stop (roving tabindex). */
    tabbable: {
      type:    Boolean,
      default: false,
    },

    /** Quieter, for a directory beside the files it holds. */
    muted: {
      type:    Boolean,
      default: false,
    },
  },

  computed: {
    indent() {
      return { '--ui-tree-depth': String(Math.max(0, this.depth)) };
    },
  },
};
</script>

<template>
  <div
    v-clean-tooltip="title || undefined"
    class="ui-tree-item"
    :class="{ 'ui-tree-item--current': current, 'ui-tree-item--muted': muted, 'ui-tree-item--branch': branch }"
    :style="indent"
    role="treeitem"
    :aria-level="depth + 1"
    :aria-expanded="branch ? String(expanded) : undefined"
    :aria-current="current ? 'true' : undefined"
    :aria-selected="current ? 'true' : 'false'"
    :tabindex="tabbable ? 0 : -1"
  >
    <span
      class="ui-tree-item__chevron"
      aria-hidden="true"
    >
      <i
        v-if="branch"
        class="icon"
        :class="expanded ? 'icon-chevron-down' : 'icon-chevron-right'"
      />
    </span>
    <span
      v-if="$slots.glyph"
      class="ui-tree-item__glyph"
    >
      <slot name="glyph" />
    </span>
    <span class="ui-tree-item__name">
      <slot />
    </span>
    <span
      v-if="$slots.trail"
      class="ui-tree-item__trail"
    >
      <slot name="trail" />
    </span>
  </div>
</template>

<style lang="scss" scoped>
.ui-tree-item {
  display:       flex;
  align-items:   center;
  gap:           var(--dev-space-3);
  min-width:     0;
  min-height:    var(--dev-row-compact, 24px);
  padding:       var(--dev-space-1) var(--dev-space-3) var(--dev-space-1) calc(var(--dev-space-2) + var(--ui-tree-depth, 0) * 14px);
  border-radius: var(--dev-r-ctl);
  color:         var(--body-text);
  font-size:     12px;
  line-height:   1.4;
  cursor:        pointer;
  user-select:   none;
  outline:       none;

  &:hover { background: color-mix(in srgb, var(--body-text) 7%, transparent); }

  &:focus-visible {
    box-shadow: inset 0 0 0 2px var(--dev-accent);
  }

  &--muted { color: var(--muted); }

  // The current row: its ground, its accent bar and its weight (design/tokens.css). A status color written
  // on it (a file's +/- counts) reads at 4.5:1; on the 16% accent wash it had, it was 3.9-4.4:1.
  &--current {
    background:  var(--dev-row-current);
    color:       var(--body-text);
    font-weight: 600;
    box-shadow:  inset 3px 0 0 var(--dev-accent);

    &:hover { background: var(--dev-row-current); }

    &:focus-visible { box-shadow: inset 3px 0 0 var(--dev-accent), inset 0 0 0 2px var(--dev-accent); }
  }
}

.ui-tree-item__chevron {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  flex:            0 0 12px;
  width:           12px;
  color:           var(--muted);
  font-size:       11px;

  .icon { font-size: 11px; }
}

.ui-tree-item__glyph {
  display:     inline-flex;
  align-items: center;
  flex:        0 0 auto;
}

.ui-tree-item__name {
  flex:          1 1 auto;
  min-width:     0;
  overflow:      hidden;
  text-overflow: ellipsis;
  white-space:   nowrap;
}

// What the row says about itself at the end - counts, badges - never wraps and never shrinks.
.ui-tree-item__trail {
  display:     inline-flex;
  align-items: center;
  gap:         var(--dev-space-2);
  flex:        0 0 auto;
  white-space: nowrap;
}
</style>
