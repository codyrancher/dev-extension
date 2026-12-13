<script>
/**
 * One press for the usual thing, a caret for the others.
 *
 * A conversation is held with a CLI, and the choice is made when it is created: the pane runs
 * that program for as long as it lives, so there is no changing it afterwards. A plain button
 * would have to mean one of them and send you to Settings for the rest; a menu would make
 * every new conversation a two-step decision when it is the same answer nearly every time.
 * So: the button is the default, and the caret beside it is where the rest live.
 *
 * `options` is `[{ id, label, icon, what }]`. The first is the default unless `value` names
 * another. What it emits is the id, never the index - a list that grows in the middle should not
 * quietly change what the button does.
 *
 * The menu is the one menu (SMenu): one row per choice, the glyph and the name. `what` is the
 * row's tooltip and is not drawn, because a menu that explains each choice in a sentence is a
 * page, and this opens under a 22px button next to the thing being added.
 */
import SMenu from './ui/SMenu.vue';
import { behindDialog, modalStack } from './modal-stack';

export default {
  name: 'SplitButton',

  components: { SMenu },

  props: {
    /** Hover text, drawn as Workbench's own tooltip rather than the browser's native one. */
    title: {
      type:    String,
      default: '',
    },

    /**
     * `[{ id, label, icon, what }]`, the default first.
     *
     * Defaulted rather than required, and read defensively below: a host that passes nothing -
     * or passes a list that failed to import, which is how this component first shipped - gets
     * a plain button that still does the usual thing. A control that throws while rendering
     * disappears entirely, which is a worse answer to a missing list than a missing caret.
     */
    options: {
      type:    Array,
      default: () => [],
    },
    /** Which option the main press runs; the first when empty. */
    value: {
      type:    String,
      default: '',
    },
    /** The main press's accessible name; each option's own label is used in the menu. */
    label: {
      type:    String,
      default: '',
    },
    disabled: {
      type:    Boolean,
      default: false,
    },
    /**
     * The main press's `data-testid`, and the caret's with `-more` after it. A prop rather than an
     * attribute on the component, which would land on the wrapper and leave a test to find the
     * press inside it.
     */
    testid: {
      type:    String,
      default: '',
    },
    /**
     * A class for the main half.
     *
     * The host styles the button, not the wrapper: a host class with a width on it - the tab
     * row's 28px, say - applied to the wrapper squeezes two buttons into one button's box,
     * which inside a scroller clips them out of sight entirely. So the wrapper only ever
     * carries layout, and anything that makes the press look like the host's other controls
     * goes here.
     */
    mainClass: {
      type:    String,
      default: '',
    },
    /**
     * A class for the caret, when the host wants the two halves drawn alike.
     *
     * Beside `mainClass` rather than folded into it, because the two are not always the same
     * question: the tab row's `+` wants a bare glyph beside a bare caret, and the rail's
     * verdict button wants Rancher's own primary on both halves - a blue press next to a grey
     * caret reads as one live control beside one dead one. Empty keeps the component's own
     * look, which is what every host had before this existed.
     */
    moreClass: {
      type:    String,
      default: '',
    },
    /**
     * `primary` or `secondary` to draw both halves as the buttons beside them, `danger` for a destructive
     * action (the secondary's shape in the error color), or '' for this component's own bare look.
     *
     * Drawn from the design system's TOKENS rather than from RcButton. Three ways were tried
     * and this is the one that works. Rancher's older `btn role-secondary` is a different
     * button language - one grey press next to three blue ones, which is what the rail's
     * verdict looked like and what this prop exists to fix. Copying RcButton's own class on to
     * a button of ours gets the class and none of the colour, because its styles are scoped to
     * it. And rendering the halves AS RcButtons through `<component :is>` drew nothing at all:
     * the split button vanished from its Actions row, taking no space whatever.
     *
     * The tokens are the part of the design system that is public, and `--primary` is the same
     * `--primary` the variant classes read. Which leaves this component painting its halves,
     * as it always did - `.split-btn__plain` is the same look under a name, for the hosts that
     * want the bare one.
     */
    variant: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'primary', 'secondary', 'danger'].includes(v),
    },
    /** As wide as its container: the main half takes the room, the caret keeps its size (a card's action row on a phone). */
    block: {
      type:    Boolean,
      default: false,
    },
    /** As wide as its words on a phone too, where a split button otherwise fills its row (a list row's own control). */
    fit: {
      type:    Boolean,
      default: false,
    },
    /** The work the press started is running: a spinner in the main half, both halves aria-disabled and deaf to presses, never drawn disabled (criterion 22). */
    busy: {
      type:    Boolean,
      default: false,
    },
    /** The work finished: a check, and `doneLabel` in place of the label while the caller keeps it set (UiButton's `done`). */
    done: {
      type:    Boolean,
      default: false,
    },
    doneLabel: {
      type:    String,
      default: '',
    },
    /**
     * The caret opens a sheet the host draws (UiActionSheet on a phone) instead of this menu: it emits
     * `more` with itself, so the host can give focus back to it when the sheet closes.
     */
    moreSheet: {
      type:    Boolean,
      default: false,
    },
    /** The caret's accessible name, when the host can say more than "other options" ("More for <subject>"). */
    moreLabel: {
      type:    String,
      default: '',
    },
    /** ── workspace design ── A toolbar's height, 28 (`--dev-control-sm`), for a variant; 32 otherwise. */
    small: {
      type:    Boolean,
      default: false,
    },
    /**
     * The caret's rows, when they are not the face's alternatives (a Next up card, nextup-cards-v3.md §1.1): SMenu's
     * `{ id, label, icon?, divider? }`, dividers kept, drawn as given. The face is never among them, and a row with no
     * glyph gets none (the `icon-dot` filler is for `options`); one with a glyph keeps the slot, so labels line up.
     * Picking a row emits `pick` with its id. With rows here the caret shows whatever `options` holds.
     */
    menu: {
      type:    Array,
      default: () => [],
    },
    /** The menu's width bounds, for `menu`: at least `menuMin` and at most `menuMax` wide, every row one line. */
    menuMin: {
      type:    String,
      default: '',
    },
    menuMax: {
      type:    String,
      default: '',
    },
    /**
     * Only the face cannot be pressed (a primary that waits on a choice, "Choose someone to ask"): it is aria-disabled
     * and deaf to presses, and the caret still opens.
     */
    faceDisabled: {
      type:    Boolean,
      default: false,
    },
    /** A glyph after the face's label (`icon-external-link` for a primary that opens GitHub), outside its ellipsis. */
    rightIcon: {
      type:    String,
      default: '',
    },
    /**
     * Something behind the face is unseen (pulse until seen, the person's rule): the control breathes, a 3px accent
     * halo, until it is hovered, focused or pressed; still under reduced motion, a 1px accent edge.
     */
    pulse: {
      type:    Boolean,
      default: false,
    },
    /** Minimum width of the face button (for example `'136px'` so rows in Settings → Connections align in a column). */
    faceMin: {
      type:    String,
      default: '',
    },
    /** A small count after the face's label (G2); empty or 0 draws none. Include the count in `label` for assistive tech. */
    badge: {
      type:    [String, Number],
      default: '',
    },
    /** The badge's tone: `neutral`, `accent`, `attention` (--status-input), or `danger` (--status-error). */
    badgeTone: {
      type:      String,
      default:   'neutral',
      validator: (v) => ['neutral', 'accent', 'attention', 'danger'].includes(v),
    },
  },

  emits: ['pick', 'more', 'middle'],

  computed: {
    /** Busy, as drawn: idle under an open dialog, which is the sheet its own press opened (modal-stack.ts). */
    spinning() {
      return this.busy && !(modalStack.dialogs > 0 && behindDialog(this.$el));
    },

    /**
     * The look both halves carry: the variant asked for, else this component's own.
     *
     * In THIS block, and that is not a detail. It was declared in a second `computed` above
     * `data`, and an object literal with the same key twice keeps the last one - so `look` was
     * never a computed at all, the template read `undefined`, and `variant="secondary"` drew
     * the bare look. Which is the bug the prop was added to fix, shipped twice.
     */
    look() {
      // `danger` is a destructive action (the person, 2026-11-28: "The delete button should have the destructive
      // color"): the secondary's shape in the error color, as UiButton's `danger` is.
      if (this.variant === 'danger') {
        return 'split-btn__secondary split-btn__danger';
      }

      return ['primary', 'secondary'].includes(this.variant) ? `split-btn__${ this.variant }` : 'split-btn__plain';
    },

    choices() {
      return Array.isArray(this.options) ? this.options.filter((option) => option?.id || option?.divider) : [];
    },

    chosen() {
      return this.choices.find((option) => option.id && option.id === this.value) || this.choices.find((option) => option.id) || {};
    },

    /** The menu's rows: `menu` as given, else the choices, a dot for one with neither a glyph nor a mark of its own. */
    rows() {
      if (this.extra.length) {
        return this.extra;
      }

      return this.choices.map((option) => (option.divider || option.icon || option.mark ? option : { ...option, icon: 'icon-dot' }));
    },

    /** The caret's own rows (`menu`), the rows that are neither a divider nor empty left out when nothing else is there. */
    extra() {
      const rows = Array.isArray(this.menu) ? this.menu.filter((row) => row?.id || row?.divider) : [];

      return rows.some((row) => !row.divider) ? rows : [];
    },

    /** Whether there is a caret: rows of its own, or more than one choice. */
    hasMore() {
      return this.extra.length > 0 || this.choices.length > 1;
    },

    /** Whether a non-empty, non-zero count badge is drawn after the face's label (G2). */
    hasBadge() {
      return this.badge !== '' && this.badge !== null && this.badge !== undefined && this.badge !== 0;
    },
  },

  methods: {
    pick(id) {
      // Busy is not disabled (a row's primary is never drawn disabled, criterion 22): a press while
      // the work runs is heard and does nothing.
      if (this.busy) {
        return;
      }
      this.$emit('pick', id);
    },

    /** The face: its choice, unless it is the one half that cannot be pressed now. */
    pressFace() {
      if (this.faceDisabled) {
        return;
      }
      this.pick(this.chosen.id);
    },

    /**
     * A middle click on the face or on a row of the caret's menu: `middle` with that choice's id, for a host whose
     * choices have something to show on one (the stage buttons' prompt and skill). Mousedown is prevented so the
     * browser's autoscroll never starts.
     */
    middle(id, event) {
      if (id) {
        this.$emit('middle', id, event);
      }
    },

    more(event) {
      if (this.busy) {
        return;
      }
      this.$emit('more', event?.currentTarget || null);
    },
  },
};
</script>

<template>
  <div
    v-clean-tooltip="title || undefined"
    class="split-btn"
    :class="{ 'split-btn--block': block, 'split-btn--fit': fit, 'split-btn--small': small, 'split-btn--pulse': pulse && !spinning && !disabled }"
  >
    <button
      type="button"
      class="split-btn__main"
      :class="[mainClass, look, { 'split-btn__main--face-disabled': faceDisabled && !disabled, 'split-btn__done': done && !spinning }]"
      :style="!block && faceMin ? { minWidth: faceMin } : undefined"
      :disabled="disabled"
      :aria-disabled="busy || faceDisabled ? 'true' : undefined"
      :aria-label="label || chosen.label"
      :aria-busy="spinning ? 'true' : undefined"
      v-clean-tooltip="title ? undefined : chosen.what || undefined"
      :data-testid="testid || null"
      @click="pressFace"
      @mousedown.middle.prevent
      @auxclick.middle.stop.prevent="middle(chosen.id, $event)"
    >
      <i
        v-if="spinning || done"
        :class="spinning ? 'icon icon-spinner icon-spin' : 'icon icon-checkmark'"
        aria-hidden="true"
      />
      <span class="split-btn__text">
        <span v-if="done && !spinning && doneLabel">{{ doneLabel }}</span>
        <slot v-else>+</slot>
      </span>
      <span
        v-if="hasBadge && !spinning && !done"
        class="split-btn__badge"
        :class="`split-btn__badge--${ badgeTone }`"
        aria-hidden="true"
        data-testid="split-btn-badge"
      >{{ badge }}</span>
      <i
        v-if="rightIcon && !spinning"
        :class="`icon ${ rightIcon } split-btn__right-icon`"
        aria-hidden="true"
      />
    </button>
    <button
      v-if="moreSheet && hasMore"
      type="button"
      class="split-btn__more"
      :class="[moreClass, look, { 'split-btn__done': done && !spinning }]"
      :disabled="disabled"
      :aria-disabled="busy ? 'true' : undefined"
      :aria-label="moreLabel || `${ label || 'More' }: other options`"
      :data-testid="testid ? `${ testid }-more` : null"
      aria-haspopup="dialog"
      @click="more"
    >
      <i class="icon icon-chevron-down" />
    </button>
    <SMenu
      v-else-if="hasMore"
      :items="rows"
      :value="extra.length ? '' : chosen.id"
      :min-width="menuMin"
      :max-width="menuMax"
      @select="pick"
      @aux="middle"
    >
      <template #toggle="{ open, toggle }">
        <button
          type="button"
          class="split-btn__more"
          :class="[moreClass, look, { 'split-btn__done': done && !spinning }]"
          :disabled="disabled"
          :aria-disabled="busy ? 'true' : undefined"
          :aria-label="moreLabel || `${ label || 'More' }: other options`"
          :aria-expanded="open ? 'true' : 'false'"
          :data-testid="testid ? `${ testid }-more` : null"
          aria-haspopup="menu"
          @click="!busy && toggle()"
        >
          <i :class="open ? 'icon icon-chevron-up' : 'icon icon-chevron-down'" />
        </button>
      </template>
    </SMenu>
  </div>
</template>

<style lang="scss" scoped>
.split-btn {
  position:    relative;
  display:     inline-flex;
  align-items: stretch;
}

// Unseen: the whole control breathes in the accent until the person reaches it.
.split-btn--pulse {
  border-radius: var(--border-radius, 4px);
  animation:     split-btn-unseen 2.4s ease-in-out var(--dev-unseen-cycles, infinite);

  &:hover,
  &:focus-within {
    animation: none;
  }
}

@keyframes split-btn-unseen {
  0%,
  100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dev-accent) 0%, transparent); }
  50%  { box-shadow: 0 0 0 3px color-mix(in srgb, var(--dev-accent) 45%, transparent); }
}

@media (prefers-reduced-motion: reduce) {
  .split-btn--pulse {
    animation:  none;
    box-shadow: 0 0 0 1px var(--dev-accent);
  }
}

/* `block`: the whole width, the main half growing and wrapping its words rather than spilling. */
.split-btn--block {
  display: flex;
  width:   100%;

  /* A filled button's halves get a divider (the consult's §4): the on-accent ink at 35%. */
  .split-btn__more.split-btn__primary { border-left: 1px solid color-mix(in srgb, var(--primary-text) 35%, transparent); }

  .split-btn__main {
    flex:        1 1 auto;
    min-width:   0;
    // ── workspace design ── an icon and its word apart ("+ New conversation", not "+New conversation").
    gap:         var(--dev-space-3);
    white-space: normal;
  }
}

/* ── workspace design ── a toolbar's split: 28 tall, 13/18. */
.split-btn--small {
  .split-btn__primary,
  .split-btn__secondary {
    min-height:  var(--dev-control-sm);
    font-size:   var(--dev-font-md);
    line-height: var(--dev-font-md-lh);
    padding:     0 10px;
  }

  .split-btn__more.split-btn__primary,
  .split-btn__more.split-btn__secondary { min-width: 28px; padding: 0 6px; }
}

/* The shape of the halves, which is this component's whatever is drawing them. */
.split-btn__main,
.split-btn__more {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  // ── workspace design ── a glyph and its word apart, whatever the look ("+ New conversation").
  gap:             var(--dev-space-3);
  min-height:      0;
  padding:         0 var(--dev-space-2);
  font:            inherit;
  line-height:     1;
  cursor:          pointer;

  &:disabled { opacity: .5; cursor: default; }
  &[aria-disabled="true"] { cursor: progress; }
}

/* The face's label: no box of its own unless a host gives it one (a card's one-line label with an ellipsis). */
.split-btn__text { display: contents; }

.split-btn__right-icon { flex: 0 0 auto; font-size: 12px; }

/* Small count pill after the face's label (G2), on an opaque tint of its status token for 4.5:1 in both themes. */
.split-btn__badge {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  flex:            0 0 auto;
  min-width:       18px;
  height:          18px;
  padding:         0 5px;
  border-radius:   999px;
  font-size:       var(--dev-font-xs, 11px);
  font-weight:     600;
  line-height:     1;
  box-sizing:      border-box;

  &--neutral {
    background: var(--sortable-table-header-bg);
    color:      var(--body-text);
  }

  &--accent {
    background: color-mix(in srgb, var(--dev-accent) var(--dev-badge-fill, 10%), var(--body-bg));
    color:      var(--dev-accent);
  }

  &--attention {
    background: color-mix(in srgb, var(--status-input, var(--status-attention)) var(--dev-badge-fill, 10%), var(--body-bg));
    color:      var(--status-input, var(--status-attention));
  }

  &--danger {
    background: color-mix(in srgb, var(--status-error, var(--error)) var(--dev-badge-fill, 10%), var(--body-bg));
    color:      var(--status-error, var(--error));
  }
}

/* Only the face waits (`faceDisabled`): drawn as a disabled half, while the caret beside it stays live. */
.split-btn__main.split-btn__main--face-disabled {
  opacity: .5;
  cursor:  not-allowed;
}

/*
 * One of three looks on every half, and exactly one: the two that match the design system's
 * buttons, and this component's own bare one.
 *
 * Each is a single class plus the scope attribute, which is the specificity `.split-btn__main`
 * carried before any of this - so the hosts that strip the look off from their wrapper
 * (`__new-split`, `dev-nav-head__add`) still win by carrying one more class rather than by
 * which stylesheet the build injected last. See the comment on `__new-split` in WorkspaceRail,
 * which is the bug that rule exists to have fixed.
 */
.split-btn__primary {
  border:     1px solid var(--primary);
  background: var(--primary);
  color:      var(--primary-text);

  &:hover:not(:disabled) { background: var(--primary-hover-bg); }
}

.split-btn__secondary {
  border:     1px solid var(--secondary-border, var(--primary));
  background: var(--secondary, transparent);
  color:      var(--on-secondary, var(--primary));

  &:hover:not(:disabled) { background: var(--secondary-hover, transparent); color: var(--on-secondary, var(--body-text)); }
}

/* A destructive action: the error color on the secondary's shape, tinted under a pointer and a press (UiButton's `danger`). */
.split-btn__secondary.split-btn__danger {
  border-color: var(--status-error, var(--error));
  color:        var(--status-error, var(--error));

  &:hover:not(:disabled) { background: color-mix(in srgb, var(--status-error, var(--error)) 10%, transparent); color: var(--status-error, var(--error)); }
  &:active:not(:disabled) { background: color-mix(in srgb, var(--status-error, var(--error)) 18%, transparent); }
}

/*
 * Done ("Finished", "Undone"): the soft green on a tint of itself, as UiButton's `done` is (design/tokens.css: 4.5:1 or
 * more in both themes), on both halves so the control still reads as one, whatever its look. After every look and the
 * block divider, and one class above each, so none of them shows through.
 */
.split-btn .split-btn__done:not(.split-btn__plain) {
  border-color: var(--status-done, var(--success));
  background:   color-mix(in srgb, var(--status-done, var(--success)) 12%, transparent);
  color:        var(--status-done, var(--success));

  &:hover:not(:disabled),
  &:active:not(:disabled) {
    background: color-mix(in srgb, var(--status-done, var(--success)) 12%, transparent);
    color:      var(--status-done, var(--success));
  }
}

/*
 * RcButton's own metrics, so a split button is the same control as the buttons beside it and
 * not a near miss: see rancher-components/RcButton/RcButton.vue (`button` and `.btn-medium`).
 *
 * It was `--dev-r-ctl` and this file's glyph padding, which came out 30px tall with 4px corners
 * against the row's 32px and 2px - near enough to look like a mistake rather than a choice.
 * `--split-btn-r` is read by the shape rules below, which is where the corners that MEET are
 * flattened; it is declared here because only a variant has anything to say about it.
 */
.split-btn__primary,
.split-btn__secondary {
  --split-btn-r: 2px;

  min-height:  32px;
  padding:     0 12px;
  font-size:   14px;
  line-height: 140%;
  gap:         8px;
}

.split-btn__plain {
  // A control's edge, 3:1 on what it sits on (WCAG 1.4.11, design/tokens.css); `--border` is a divider's.
  border:     1px solid var(--dev-control-border);
  background: transparent;
  color:      var(--muted);

  &:hover:not(:disabled) { color: var(--link); border-color: var(--link); }
}

/* Sized for the one thing the bare look is: a glyph, 22px square, beside a caret. */
.split-btn__main.split-btn__plain { min-width: 22px; font-size: 15px; }
.split-btn__more.split-btn__plain { min-width: 20px; font-size: 10px; }
.split-btn__more.split-btn__primary,
.split-btn__more.split-btn__secondary { min-width: 32px; padding: 0 8px; }

/*
 * One control, so the halves meet: the radius is on the outside edges only.
 *
 * Written from `.split-btn` down, so it outranks the `border` shorthand an RcButton variant
 * sets on the same element - a shorthand puts `border-right-width` back and the two halves
 * come apart into two boxes that happen to touch.
 */
.split-btn .split-btn__main {
  flex:               1 1 auto;
  min-width:          0;
  border-radius:      var(--split-btn-r, var(--dev-r-ctl)) 0 0 var(--split-btn-r, var(--dev-r-ctl));
  border-right-width: 0;

  /* With nothing to choose between there is no caret, so the press is the whole control. */
  &:only-child {
    border-radius:      var(--split-btn-r, var(--dev-r-ctl));
    border-right-width: 1px;
  }
}

.split-btn :deep(.s-menu) {
  display: inline-flex;
  flex:    0 0 auto;
}

.split-btn .split-btn__more {
  flex:          0 0 auto;
  border-radius: 0 var(--split-btn-r, var(--dev-r-ctl)) var(--split-btn-r, var(--dev-r-ctl)) 0;
}

@media (max-width: 760px) {
  .split-btn {
    width: 100%;
  }

  .split-btn.split-btn--fit {
    width:      auto;
    align-self: flex-start;
  }

  .split-btn .split-btn__main {
    min-height: 44px;
    padding:    0 12px;
    font-size:  14px;
  }

  .split-btn .split-btn__more {
    flex:       0 0 44px;
    min-width:  44px;
    min-height: 44px;
    font-size:  14px;
  }
}

</style>
