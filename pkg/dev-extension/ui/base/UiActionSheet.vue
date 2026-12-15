<script>
/**
 * A bottom sheet of actions over a dimmed page: a card's caret on a phone (Next up, the designer's
 * guidance of 2026-11-27, §8.2). The item's title, its "why", then one row per action, and Cancel.
 *
 * A row with `children` (Snooze…) swaps the rows in place for its children and a Back row, rather than
 * opening a second sheet over the first: one surface, the thumb in the same place.
 *
 * The host mounts it with v-if and returns focus to the control that opened it on `close`; this takes
 * focus to its first row as it opens and keeps Tab inside itself while it is open. It goes on the
 * shared layer pile (components/layers.ts), so Escape reaches it before anything under it, and it sits
 * above the drawer, any dialog and any popover already open.
 */
import { depthOf, openLayer, pressBegan } from '../../components/layers';

export default {
  name: 'UiActionSheet',

  props: {
    /** What the actions are for: the card's title. Names the dialog. */
    title: {
      type:    String,
      default: '',
    },
    /** Why the item is listed, under the title. */
    description: {
      type:    String,
      default: '',
    },
    /**
     * The actions: `{ id, label, icon?, description?, children?, noFirstFocus? }` (`description` a second line under
     * the label; `noFirstFocus` keeps a row that makes something out of where focus starts as the sheet opens, the
     * next row taking it); a row with children opens them in place. `{ id, divider: true }`
     * is a rule between two groups, as a split button's menu draws one; a row's `caption` names the group it starts,
     * in small muted words over it, not a control (Snooze's "Until it changes" and "For a while", 2026-12-02).
     */
    items: {
      type:    Array,
      default: () => [],
    },
  },

  emits: ['pick', 'close'],

  data() {
    return {
      /** The row whose children are shown, or null for the top rows. */
      opened: null,
      depth:  0,
      uid:    `ui-action-sheet-${ Math.random().toString(36).slice(2, 9) }`,
    };
  },

  computed: {
    rows() {
      return this.opened ? (this.opened.children || []) : this.items;
    },

    /**
     * The popover's tier, not a dialog's. On a desktop a caret's rows are a popover menu; on a phone they are this
     * sheet, and it opens from inside popovers too (the inbox's sheet, whose version item has a caret). On the
     * dialog's tier it sat under the popover it was opened from, unseen, with its scrim darkening the page.
     */
    layerStyle() {
      return this.depth ? { zIndex: `calc(var(--dev-z-popover) + ${ this.depth })` } : null;
    },
  },

  mounted() {
    this.layer = {
      contains: (node) => !!this.$refs.panel?.contains(node),
      onKey:    (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          if (this.opened) {
            this.back();
          } else {
            this.$emit('close', 'escape');
          }

          return true;
        }
        if (e.key === 'Tab') {
          this.keepTab(e);

          return true;
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          this.step(e.key === 'ArrowDown' ? 1 : -1);

          return true;
        }

        return false;
      },
    };
    this.closeLayer = openLayer(this.layer);
    this.depth = depthOf(this.layer);
    this.$nextTick(() => this.focusFirst());
  },

  beforeUnmount() {
    this.closeLayer?.();
  },

  methods: {
    stops() {
      return [...(this.$refs.panel?.querySelectorAll('button:not([disabled])') || [])];
    },

    focusFirst() {
      const stops = this.stops();

      (stops.find((stop) => !stop.hasAttribute('data-no-first-focus')) || stops[0])?.focus({ preventScroll: true });
    },

    /** Arrow keys walk the rows, wrapping, as a menu's do. */
    step(by) {
      const stops = this.stops();

      if (!stops.length) {
        return;
      }
      const at = stops.indexOf(document.activeElement);

      stops[(at + by + stops.length) % stops.length].focus({ preventScroll: true });
    },

    keepTab(e) {
      const stops = this.stops();

      if (!stops.length) {
        e.preventDefault();

        return;
      }
      const first = stops[0];
      const last = stops[stops.length - 1];

      if (e.shiftKey && (document.activeElement === first || !this.$refs.panel.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !this.$refs.panel.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    },

    choose(row) {
      if (row.children?.length) {
        this.opened = row;
        this.$nextTick(() => this.focusFirst());

        return;
      }
      this.$emit('pick', row.id);
    },

    back() {
      this.opened = null;
      this.$nextTick(() => this.focusFirst());
    },

    /** A press on the scrim itself, begun with this sheet on top, closes it. */
    onScrim(e) {
      if (e.target === e.currentTarget && pressBegan(this.layer)) {
        this.$emit('close', 'scrim');
      }
    },
  },
};
</script>

<template>
  <Teleport to="body">
    <div
      class="ui-action-sheet"
      :style="layerStyle"
      data-testid="ui-action-sheet"
      @click="onScrim"
    >
      <div
        ref="panel"
        class="ui-action-sheet__panel"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="`${ uid }-title`"
        :aria-describedby="description ? `${ uid }-why` : undefined"
      >
        <span
          class="ui-action-sheet__grabber"
          aria-hidden="true"
        />
        <div class="ui-action-sheet__head">
          <h2
            :id="`${ uid }-title`"
            class="ui-action-sheet__title"
          >
            {{ title }}
          </h2>
          <p
            v-if="description"
            :id="`${ uid }-why`"
            class="ui-action-sheet__why"
          >
            {{ description }}
          </p>
        </div>
        <div
          class="ui-action-sheet__rows"
          role="group"
          :aria-label="opened ? opened.label : 'Actions'"
        >
          <button
            v-if="opened"
            type="button"
            class="ui-action-sheet__row"
            data-testid="ui-action-sheet-back"
            @click="back"
          >
            <i
              class="icon icon-chevron-left ui-action-sheet__icon"
              aria-hidden="true"
            />
            <span class="ui-action-sheet__label">Back</span>
          </button>
          <template
            v-for="row in rows"
            :key="row.id"
          >
            <div
              v-if="row.caption"
              class="ui-action-sheet__caption"
              :data-testid="`ui-action-sheet-caption-${ row.id }`"
            >
              {{ row.caption }}
            </div>
            <div
              v-if="row.divider"
              role="separator"
              class="ui-action-sheet__divider"
            />
            <button
              v-else
              type="button"
              class="ui-action-sheet__row"
              :data-testid="`ui-action-sheet-${ row.id }`"
              :data-no-first-focus="row.noFirstFocus ? 'true' : null"
              :aria-haspopup="row.children && row.children.length ? 'true' : undefined"
              :aria-label="row.ariaLabel || undefined"
              @click="choose(row)"
            >
              <i
                v-if="row.icon"
                class="icon ui-action-sheet__icon"
                :class="row.icon"
                aria-hidden="true"
              />
              <span class="ui-action-sheet__label">{{ row.label }}<span
                v-if="row.description"
                class="ui-action-sheet__description"
              >{{ row.description }}</span></span>
              <i
                v-if="row.children && row.children.length"
                class="icon icon-chevron-right ui-action-sheet__icon"
                aria-hidden="true"
              />
            </button>
          </template>
        </div>
        <button
          type="button"
          class="ui-action-sheet__row ui-action-sheet__cancel"
          data-testid="ui-action-sheet-cancel"
          @click="$emit('close', 'cancel')"
        >
          <span class="ui-action-sheet__label">Cancel</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style lang="scss" scoped>
.ui-action-sheet {
  position:        fixed;
  inset:           0;
  z-index:         var(--dev-z-popover);
  display:         flex;
  align-items:     flex-end;
  justify-content: center;
  background:      var(--dev-veil);
}

.ui-action-sheet__panel {
  display:        flex;
  flex-direction: column;
  box-sizing:     border-box;
  width:          100%;
  max-width:      560px;
  max-height:     85vh;
  overflow-x:     hidden;
  overflow-y:     auto;
  padding:        var(--dev-space-2) 0 env(safe-area-inset-bottom, 0);
  border-radius:  var(--r-lg) var(--r-lg) 0 0;
  background:     var(--body-bg);
  color:          var(--body-text);
  box-shadow:     var(--dev-shadow-card, none);
}

.ui-action-sheet__grabber {
  align-self:    center;
  flex:          0 0 auto;
  width:         36px;
  height:        4px;
  margin-bottom: var(--dev-space-2);
  border-radius: var(--r-pill);
  background:    var(--border);
}

.ui-action-sheet__head {
  min-width:     0;
  padding:       var(--dev-space-2) 16px var(--dev-space-3);
  border-bottom: 1px solid var(--border);
}

.ui-action-sheet__title {
  margin:        0;
  overflow:      hidden;
  font-size:     15px;
  font-weight:   600;
  line-height:   20px;
  white-space:   nowrap;
  text-overflow: ellipsis;
}

.ui-action-sheet__why {
  display:            -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  overflow:           hidden;
  margin:             var(--dev-space-1) 0 0;
  color:              var(--muted);
  font-size:          13px;
  line-height:        18px;
  overflow-wrap:      anywhere;
}

.ui-action-sheet__rows {
  display:        flex;
  flex-direction: column;
  min-width:      0;
  padding:        var(--dev-space-1) 0;
  border-bottom:  1px solid var(--border);
}

.ui-action-sheet__divider {
  height:     1px;
  margin:     var(--dev-space-1) 16px;
  background: var(--border);
}

.ui-action-sheet__caption {
  padding:        var(--dev-space-2) 16px var(--dev-space-1);
  font-size:      12px;
  font-weight:    600;
  line-height:    16px;
  color:          var(--muted);
}

.ui-action-sheet__row {
  display:     flex;
  align-items: center;
  gap:         12px;
  box-sizing:  border-box;
  width:       100%;
  min-width:   0;
  min-height:  48px;
  padding:     var(--dev-space-2) 16px;
  border:      0;
  background:  none;
  color:       var(--body-text);
  font:        inherit;
  text-align:  start;
  cursor:      pointer;

  &:hover { background: var(--dev-hover-bg, var(--box-bg)); }

  &:focus-visible {
    outline:        2px solid var(--dev-accent);
    outline-offset: -2px;
  }
}

.ui-action-sheet__icon {
  flex:      0 0 16px;
  color:     var(--muted);
  font-size: 16px;
}

.ui-action-sheet__label {
  flex:          1 1 auto;
  min-width:     0;
  font-size:     15px;
  line-height:   20px;
  white-space:   normal;
  text-align:    left;
  overflow-wrap: anywhere;
}

// A row's second line (`description`): what it does, under its label.
.ui-action-sheet__description {
  display:     block;
  margin-top:  2px;
  font-size:   13px;
  line-height: 18px;
  color:       var(--muted);
}

.ui-action-sheet__cancel {
  justify-content: center;

  .ui-action-sheet__label {
    flex:        0 1 auto;
    font-weight: 600;
    text-align:  center;
  }
}
</style>
