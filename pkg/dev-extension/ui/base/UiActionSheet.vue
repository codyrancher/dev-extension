<script>
/**
 * A bottom sheet of actions over a dimmed page: a card's caret on a phone (Next up, the designer's
 * guidance of 2026-11-27, §8.2). The item's title, its "why", then one row per action, and Cancel.
 *
 * A row with `children` (Snooze…) swaps the rows in place for its children and a Back row, rather than
 * opening a second sheet over the first: one surface, the thumb in the same place.
 *
 * The host mounts it with v-if; this takes focus to its first row as it opens, keeps Tab inside itself
 * while it is open and returns the focus to the control that opened it. It goes on the
 * shared layer pile (components/layers.ts), so Escape reaches it before anything under it, and it sits
 * above the drawer, any dialog and any popover already open.
 */
import { focusBack, focusPath, keepTab } from '../../components/focus';
import { depthOf, openLayer, pressBegan } from '../../components/layers';
import CliMark from './CliMark.vue';
import UiBadge from './UiBadge.vue';

export default {
  name: 'UiActionSheet',

  components: { CliMark, UiBadge },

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
     * The actions: `{ id, label, icon?, description?, disabled?, children?, pulse?, noFirstFocus? }` (`description` a
     * second line under the label; `noFirstFocus` keeps a row that makes something out of where focus starts as the sheet
     * opens, the next row taking it); a row with children opens them in place. A `disabled` row is drawn and can be
     * reached, so its description (what it waits on) is read out, but a press does nothing. `{ id, divider: true }`
     * is a rule between two groups, as a split button's menu draws one; a row's `caption` names the group it starts,
     * in small muted words over it, not a control (Snooze's "Until it changes" and "For a while", 2026-12-02). A row's
     * `count` is a badge after its label, in its `countTone`; a `note` is small words there (`noteTone: 'asking'` in that
     * color). `mark` is a CLI's mark in place of the icon. A `danger` row (a remove) is in the error color, as a
     * desktop menu draws it.
     */
    items: {
      type:    Array,
      default: () => [],
    },
    /** The row that is the current choice (a section switcher's section shown): marked, and where focus starts. */
    current: {
      type:    String,
      default: '',
    },
    /** The rows are a list of places to go rather than a group of actions: a list, each row an item of it. */
    list: {
      type:    Boolean,
      default: false,
    },
    /** What the rows are, for assistive technology ('Actions' when unset). */
    rowsLabel: {
      type:    String,
      default: '',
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

    /** Whether any row has a glyph (Back has one), so the ones without keep its room and the labels line up. */
    glyphs() {
      return !!this.opened || this.rows.some((row) => row.icon || row.mark);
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
      dismiss:  () => this.$emit('close', 'menu'),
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
          keepTab(e, this.$refs.panel);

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
    this.returnTo = focusPath();
    this.$nextTick(() => this.focusFirst());
  },

  beforeUnmount() {
    this.closeLayer?.();
    focusBack(this.returnTo);
  },

  methods: {
    stops() {
      return [...(this.$refs.panel?.querySelectorAll('button:not([disabled])') || [])];
    },

    /** The current row when there is one, else the first not kept out of first focus. */
    focusFirst() {
      const all = this.stops();
      // A row kept out of where focus starts (`noFirstFocus`: one that makes something) is passed over, the next taking it.
      const stops = all.filter((stop) => !stop.hasAttribute('data-no-first-focus'));

      (stops.find((b) => b.getAttribute('aria-current') === 'true') || stops[0] || all[0])?.focus({ preventScroll: true });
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

    choose(row) {
      if (row.disabled) {
        return;
      }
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
          :role="list && !opened ? 'list' : 'group'"
          :aria-label="opened ? opened.label : (rowsLabel || 'Actions')"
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
            <div
              v-else
              class="ui-action-sheet__item"
              :role="list && !opened ? 'listitem' : undefined"
            >
              <button
                type="button"
                class="ui-action-sheet__row"
                :class="{ 'ui-action-sheet__row--current': !!current && row.id === current, 'ui-action-sheet__row--pulse': !!row.pulse && row.id !== current, 'ui-action-sheet__row--danger': !!row.danger }"
                :data-testid="`ui-action-sheet-${ row.id }`"
                :data-no-first-focus="row.noFirstFocus ? 'true' : null"
                :aria-haspopup="row.children && row.children.length ? 'true' : undefined"
                :aria-label="row.ariaLabel || undefined"
                :aria-disabled="row.disabled ? 'true' : undefined"
                :aria-current="current && row.id === current ? 'true' : undefined"
                @click="choose(row)"
              >
                <CliMark
                  v-if="row.mark"
                  class="ui-action-sheet__icon"
                  :mark="row.mark"
                  :size="16"
                  untitled
                />
                <i
                  v-else-if="glyphs"
                  class="icon ui-action-sheet__icon"
                  :class="row.icon"
                  aria-hidden="true"
                />
                <span class="ui-action-sheet__label">{{ row.label }}<span
                  v-if="row.description"
                  class="ui-action-sheet__description"
                >{{ row.description }}</span></span>
                <span
                  v-if="row.note"
                  class="ui-action-sheet__note"
                  :class="{ 'ui-action-sheet__note--asking': row.noteTone === 'asking' }"
                >{{ row.note }}</span>
                <UiBadge
                  v-if="row.count"
                  size="sm"
                  :tone="row.countTone || 'default'"
                >
                  {{ row.count }}
                </UiBadge>
                <i
                  v-if="current"
                  class="icon icon-checkmark ui-action-sheet__icon ui-action-sheet__check"
                  :class="{ 'ui-action-sheet__check--off': row.id !== current }"
                  aria-hidden="true"
                />
                <i
                  v-if="row.children && row.children.length"
                  class="icon icon-chevron-right ui-action-sheet__icon"
                  aria-hidden="true"
                />
              </button>
            </div>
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

// A phone's top bar stays in reach, as it does over a dialog (DevModal's `belowHeader`): ☰ opens the nav whatever is up.
@media (max-width: 760px) {
  .ui-action-sheet { top: var(--header-height, 55px); }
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
  // Rancher's buttons do not wrap, which cut a row's second line off at the sheet's edge on a phone.
  white-space: normal;
  cursor:      pointer;

  &:hover { background: var(--dev-hover-bg, var(--box-bg)); }

  &:focus-visible {
    outline:        2px solid var(--dev-accent);
    outline-offset: -2px;
  }

  // Waiting on something its second line names: the label muted, no hover, the line itself as legible as ever.
  &[aria-disabled="true"] {
    cursor: not-allowed;

    &:hover { background: none; }

    .ui-action-sheet__label { color: var(--muted); }
  }
}

.ui-action-sheet__icon {
  flex:      0 0 16px;
  color:     var(--muted);
  font-size: 16px;
}

.ui-action-sheet__row--danger,
.ui-action-sheet__row--danger .ui-action-sheet__icon { color: var(--status-error); }

// The current choice (`current`): its label bold and a tick in the accent; the other rows keep the tick's room,
// so every label and badge lines up.
.ui-action-sheet__row--current .ui-action-sheet__label { font-weight: 600; }

// Unseen row (G1): breathes in the accent with a still tint + 1px accent edge under reduced motion.
.ui-action-sheet__row--pulse {
  background-color: color-mix(in srgb, var(--dev-accent) 8%, transparent);
  color:            var(--dev-accent);
  animation:        dev-unseen 2.4s ease-in-out var(--dev-unseen-cycles);

  .ui-action-sheet__label {
    color:       var(--dev-accent);
    font-weight: 600;
  }

  .ui-action-sheet__icon {
    color: var(--dev-accent);
  }

  &:hover,
  &:focus-visible {
    animation: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ui-action-sheet__row--pulse {
    animation:        none;
    background-color: color-mix(in srgb, var(--dev-accent) 14%, transparent);
    box-shadow:       inset 0 0 0 1px var(--dev-accent);
  }
}

.ui-action-sheet__check { color: var(--dev-accent); }

.ui-action-sheet__check--off { visibility: hidden; }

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

.ui-action-sheet__note {
  flex:      0 0 auto;
  color:     var(--muted);
  font-size: 13px;

  &--asking { color: var(--status-asking); }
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
