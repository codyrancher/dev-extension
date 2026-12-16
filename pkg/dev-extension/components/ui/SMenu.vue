<script>
// The one menu: a control, and a short list of things to do opened from it.
//
// Not Rancher's RcDropdown, for the reason PublishSplit documents: its props come through a
// TypeScript type that `@vue/compiler-sfc` has to resolve against a tsconfig beside the file,
// which for a component inside node_modules is the shell's own, so the alias is unknown and
// the build stops.
//
// There were three of these - this, a tab's caret menu and the split button's - the same list
// drawn three ways and placed by two different sums. The placing, the closing (Escape, a press
// elsewhere, choosing something) and the z-index are DevPopover's; what is here is the rows. A
// host that wants its own control rather than the icon button draws it in the `toggle` slot
// and calls `toggle`, which is what the split button's caret and a tab's caret are.
import CliMark from '../../ui/base/CliMark.vue';
import DevPopover from '../DevPopover.vue';
import SIcon from './SIcon.vue';

export default {
  name: 'SMenu',

  components: {
    CliMark, DevPopover, SIcon
  },

  props: {
    /**
     * `{ id, label, icon?, mark?, note?, what?, description?, danger?, disabled?, divider?, testid?, ariaLabel? }` per
     * line; `ariaLabel` is what a screen reader says for a row whose words lean on its caption. `{ id, caption }` is a
     * caption over the rows after it, small muted words that are not a control (Snooze's two groups, 2026-12-03).
     * `description` is a second line under the label, smaller and muted (what a post records on GitHub).
     * `noFirstFocus` keeps a row out of where focus starts as the menu opens (one that makes something, so a quick
     * Enter does not): the next row takes it, and this one stays where it is.
     * `icon` is an SIcon name or a font class (`icon-edit`); `mark` is a CLI's mark instead of an
     * icon; `what` is the row's tooltip; `testid` its `data-testid`, for a test that drives the
     * menu. A row with no id and no `divider` is dropped, so a list that failed to build draws as a
     * shorter list rather than throwing.
     *
     * An item may also be a row of choices instead of a line of text:
     * `{ id, label?, choices: [{ id, icon, label }], value }` renders them as icon buttons
     * side by side, with `value` marked as the one in force. That shape is here rather than in
     * the one caller because it is how a browser presents a small, mutually exclusive pick -
     * where a panel is docked, which is the first use - and a menu that could not express it
     * would have had that row rendered beside it in a second, differently styled popup.
     */
    items: {
      type:    Array,
      default: () => [],
    },

    /** The row in force, drawn heavier: the split button's current default. */
    value: {
      type:    String,
      default: '',
    },

    /** The trigger's icon when neither slot is used. */
    icon: {
      type:    String,
      default: 'more',
    },

    /**
     * How big that icon is drawn.
     *
     * A prop because a menu is not always on a toolbar: the agent panel puts one at the end of a
     * tab row beside 12px controls, and a 16px glyph there is the one thing on the bar that is a
     * different size from everything else.
     */
    iconSize: {
      type:    [Number, String],
      default: 16,
    },

    label: {
      type:    String,
      default: '',
    },

    /** left | right - which edge of the trigger the list lines up with. */
    align: {
      type:    String,
      default: 'right',
    },

    ariaLabel: {
      type:    String,
      default: 'More actions',
    },

    /**
     * The list's width bounds (a Next up card's caret: 200 to 320, nextup-cards-v3.md §1.1). Empty, it is as wide as
     * its longest row. A row past the most is cut with an ellipsis, never wrapped: every row stays one line.
     */
    minWidth: {
      type:    String,
      default: '',
    },
    maxWidth: {
      type:    String,
      default: '',
    },
  },

  emits: ['select', 'aux'],

  data() {
    return { open: false };
  },

  watch: {
    open(now) {
      if (now) {
        // Once the popover has drawn the list, which is a tick and a placement after `open`: its first row that is not
        // kept out of first focus (`noFirstFocus`).
        this.$nextTick(() => setTimeout(() => {
          const rows = this.menuRows();

          (rows.find((row) => !row.hasAttribute('data-no-first-focus')) || rows[0])?.focus({ preventScroll: true });
        }, 0));
      }
    },
  },

  computed: {
    rows() {
      return Array.isArray(this.items) ? this.items.filter((item) => item?.id || item?.divider) : [];
    },

    /** The bounds are the menu's outer width, its popover's 1px edge on each side included. */
    listStyle() {
      const inner = (width) => (width ? `calc(${ width } - 2px)` : undefined);

      return this.minWidth || this.maxWidth ? { minWidth: inner(this.minWidth), maxWidth: inner(this.maxWidth) } : undefined;
    },

    /** Whether any row has a glyph, so the ones without keep its room and the labels line up. */
    glyphs() {
      return this.rows.some((item) => item.icon || item.mark);
    },
  },

  methods: {
    /** Open it. A host calls this too: a tab's right-click opens the same list as its caret. */
    show() {
      if (this.rows.length) {
        this.open = true;
      }
    },

    close() {
      // Back to the control that opened it when the keyboard was in the list, which is otherwise
      // taken from under it: the caret is where the person was, and a dialog's Tab starts from there.
      const inside = this.menuRows().includes(document.activeElement);

      this.open = false;
      if (inside) {
        this.$el?.querySelector?.('button')?.focus?.({ preventScroll: true });
      }
    },

    /** The rows a key can move to, in order: the list is teleported, so it is found through its popover. */
    menuRows() {
      const panel = this.$refs.popover?.$refs?.panel;

      return panel ? [...panel.querySelectorAll('[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled])')] : [];
    },

    /**
     * The menu from the keyboard (WAI-ARIA's menu button): it opens with the first row focused, the
     * arrows, Home and End move between rows, and Tab or Escape close it back to its control
     * (DevPopover). Before this a menu opened over a dialog could not be reached at all: the list is
     * teleported out of the dialog, and the dialog's Tab trap took focus straight back from it.
     */
    onListKey(event) {
      const rows = this.menuRows();
      const at = rows.indexOf(document.activeElement);
      const to = {
        ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1,
      }[event.key];

      if (to === undefined || !rows.length) {
        return;
      }
      event.preventDefault();
      rows[(to + rows.length) % rows.length].focus();
    },

    toggle() {
      return this.open ? this.close() : this.show();
    },

    choose(item) {
      if (item.disabled || item.divider || item.choices) {
        return;
      }

      this.close();
      this.$emit('select', item.id);
    },

    /** A middle click on a row: said to the host as `aux` (what a row's middle click shows is the host's), menu closed. */
    aux(item, event) {
      if (item.disabled || item.divider || item.choices) {
        return;
      }
      this.close();
      this.$emit('aux', item.id, event);
    },

    /**
     * One of a row of choices.
     *
     * Emits the choice's own id rather than a pair, so a caller handles every selection from
     * this menu in one place and the ids stay the vocabulary - `dock-left` says what it is
     * without needing to know which item it came from.
     */
    chooseOption(item, choice) {
      if (choice.disabled) {
        return;
      }

      this.close();
      this.$emit('select', choice.id);
    },
  },
};
</script>

<template>
  <span class="s-menu">
    <slot
      name="toggle"
      :open="open"
      :toggle="toggle"
    >
      <button
        type="button"
        class="s-menu__trigger"
        :class="{ 's-menu__trigger--open': open }"
        :aria-label="ariaLabel"
        :aria-expanded="open ? 'true' : 'false'"
        aria-haspopup="menu"
        @click.stop="toggle"
      >
        <slot name="trigger">
          <SIcon
            :name="icon"
            :size="iconSize"
          />
          <span
            v-if="label"
            class="s-menu__label"
          >{{ label }}</span>
        </slot>
      </button>
    </slot>

    <DevPopover
      ref="popover"
      :open="open"
      :anchor="$el"
      :align="align === 'left' ? 'start' : 'end'"
      @close="close"
    >
      <div
        class="s-menu__list"
        :style="listStyle"
        @keydown="onListKey"
      >
        <template
          v-for="(item, i) in rows"
          :key="item.id || `d${ i }`"
        >
          <div
            v-if="item.divider"
            class="s-menu__divider"
          />
          <div
            v-else-if="item.caption"
            class="s-menu__caption"
            role="presentation"
            :data-testid="item.testid || null"
          >
            {{ item.caption }}
          </div>
          <div
            v-else-if="item.choices"
            class="s-menu__choices"
            role="group"
            :aria-label="item.label || ''"
          >
            <span
              v-if="item.label"
              class="s-menu__choices-label"
            >{{ item.label }}</span>
            <div class="s-menu__choices-row">
              <button
                v-for="choice in item.choices"
                :key="choice.id"
                type="button"
                role="menuitemradio"
                class="s-menu__choice"
                :class="{ 's-menu__choice--on': choice.id === item.value }"
                :aria-checked="choice.id === item.value"
                v-clean-tooltip="choice.label"
                :aria-label="choice.label"
                @click="chooseOption(item, choice)"
              >
                <SIcon
                  :name="choice.icon"
                  :size="16"
                />
              </button>
            </div>
          </div>
          <button
            v-else
            type="button"
            role="menuitem"
            class="s-menu__item"
            :class="{
              's-menu__item--danger': item.danger,
              's-menu__item--disabled': item.disabled,
              's-menu__item--on': value && item.id === value,
            }"
            v-clean-tooltip="item.what || undefined"
            :disabled="item.disabled"
            :aria-label="item.ariaLabel || null"
            :data-testid="item.testid || null"
            :data-no-first-focus="item.noFirstFocus ? 'true' : null"
            @click.stop="choose(item)"
            @mousedown.middle.prevent
            @auxclick.middle.stop.prevent="aux(item, $event)"
          >
            <span
              v-if="glyphs"
              class="s-menu__glyph"
            >
              <CliMark
                v-if="item.mark"
                :mark="item.mark"
                :size="13"
              />
              <SIcon
                v-else-if="item.icon"
                :name="item.icon"
                :size="13"
              />
            </span>
            <span
              class="s-menu__item-label"
              :class="{ 's-menu__item-label--two': item.description }"
            >{{ item.label }}<span
              v-if="item.description"
              class="s-menu__item-description"
            >{{ item.description }}</span></span>
            <span
              v-if="item.note"
              class="s-menu__item-note"
            >{{ item.note }}</span>
          </button>
        </template>
      </div>
    </DevPopover>
  </span>
</template>

<style lang="scss" scoped>
.s-menu {
  display: inline-flex;

  &__trigger {
    display:       inline-flex;
    align-items:   center;
    gap:           6px;
    padding:       5px;
    min-height:    0;
    background:    none;
    border:        none;
    border-radius: var(--studio-radius);
    color:         var(--studio-text-secondary);
    cursor:        pointer;

    &:hover,
    &--open {
      background: var(--studio-surface-subtle);
      color:      var(--studio-text);
    }
  }

  &__label { font: var(--studio-caption-12); }
}

/*
 * One row: a glyph, a name, and nothing else. Sized by the longest row rather than by a width of
 * its own - a menu of two names was 220px wide and three lines tall per choice once, which is a
 * panel where a list was wanted. A sentence about a row is its `title`.
 */
.s-menu__list {
  min-width: 160px;
  padding:   var(--dev-space-1) 0;
}

.s-menu__item {
  display:     flex;
  align-items: center;
  gap:         var(--dev-space-3);
  width:       100%;
  min-height:  0;
  padding:     var(--dev-space-2) var(--dev-space-4);
  border:      0;
  background:  transparent;
  color:       var(--body-text);
  font-size:   13px;
  line-height: 18px;
  text-align:  left;
  white-space: nowrap;
  cursor:      pointer;

  &:hover:not(&--disabled) { background: var(--accent-btn); }

  &--danger { color: var(--error); }
  &--on { font-weight: 700; }

  &--disabled {
    opacity: 0.45;
    cursor:  not-allowed;
  }
}

/*
 * One slot for every row's glyph: some are font glyphs and some are drawings, each its own width,
 * and without this each label started wherever its icon happened to end. Dimmer than the name,
 * so a row reads as a word with a mark beside it, and brightened with the row on hover.
 */
.s-menu__glyph {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  flex:            0 0 16px;
  width:           16px;
  height:          16px;
  margin:          0 !important;
  color:           var(--muted);

  :deep(.icon),
  :deep(.s-icon) {
    margin: 0 !important;
  }
}

.s-menu__item:hover .s-menu__glyph { color: var(--body-text); }
.s-menu__item--danger .s-menu__glyph { color: var(--error); }

.s-menu__item-label {
  flex:          1 1 auto;
  min-width:     0;
  overflow:      hidden;
  text-overflow: ellipsis;
}

// A row with a second line (`description`): the label on its line, what it does under it, wrapping.
.s-menu__item-label--two {
  display:        flex;
  flex-direction: column;
  gap:            2px;
  white-space:    normal;
}

.s-menu__item-description {
  font-size:   12px;
  line-height: 16px;
  color:       var(--muted);
}

.s-menu__item-note {
  font-size: 12px;
  color:     var(--muted);
}

// A row of icons rather than a line of words, for a small mutually exclusive pick. Same padding
// as an item so it lines up with the words below it.
.s-menu__choices {
  display:     flex;
  align-items: center;
  gap:         var(--dev-space-3);
  padding:     var(--dev-space-2) var(--dev-space-4);

  &-label {
    flex:      1 1 auto;
    font-size: 13px;
    color:     var(--body-text);
  }

  &-row {
    display: flex;
    gap:     2px;
  }
}

.s-menu__choice {
  display:         flex;
  align-items:     center;
  justify-content: center;
  width:           28px;
  height:          24px;
  padding:         0;
  min-height:      0;
  background:      none;
  border:          none;
  border-radius:   var(--dev-r-ctl);
  color:           var(--muted);
  cursor:          pointer;

  &:hover { background: var(--accent-btn); }

  &--on {
    background: var(--accent-btn);
    color:      var(--body-text);
    box-shadow: inset 0 0 0 1px var(--border);
  }
}

.s-menu__divider {
  height:     1px;
  margin:     var(--dev-space-1) 0;
  background: var(--border);
}

.s-menu__caption {
  padding:     var(--dev-space-1) var(--dev-space-4) 2px;
  font-size:   11px;
  font-weight: 600;
  line-height: 16px;
  color:       var(--muted);
}
</style>
