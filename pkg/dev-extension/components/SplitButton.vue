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

export default {
  name: 'SplitButton',

  components: { SMenu },

  props: {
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
     * `primary` or `secondary` to draw both halves as the buttons beside them, or '' for this
     * component's own bare look.
     *
     * Drawn from the design system's TOKENS rather than from RcButton. Three ways were tried
     * and this is the one that works. Rancher's older `btn role-secondary` is a different
     * button language - one grey press next to three blue ones, which is what the rail's
     * verdict looked like and what this prop exists to fix. Copying RcButton's own class on to
     * a button of ours gets the class and none of the colour, because its styles are scoped to
     * it. And rendering the halves AS RcButtons through `<component :is>` drew nothing at all:
     * an Actions row that had read "Ask for changes ▾ · Focus · …" came back reading
     * "Focus · …", with the control taking no space whatever.
     *
     * The tokens are the part of the design system that is public, and `--primary` is the same
     * `--primary` the variant classes read. Which leaves this component painting its halves,
     * as it always did - `.split-btn__plain` is the same look under a name, for the hosts that
     * want the bare one.
     */
    variant: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'primary', 'secondary'].includes(v),
    },
  },

  emits: ['pick'],

  computed: {
    /**
     * The look both halves carry: the variant asked for, else this component's own.
     *
     * In THIS block, and that is not a detail. It was declared in a second `computed` above
     * `data`, and an object literal with the same key twice keeps the last one - so `look` was
     * never a computed at all, the template read `undefined`, and `variant="secondary"` drew
     * the bare look. Which is the bug the prop was added to fix, shipped twice.
     */
    look() {
      return ['primary', 'secondary'].includes(this.variant) ? `split-btn__${ this.variant }` : 'split-btn__plain';
    },

    choices() {
      return Array.isArray(this.options) ? this.options.filter((option) => option?.id) : [];
    },

    chosen() {
      return this.choices.find((option) => option.id === this.value) || this.choices[0] || {};
    },

    /** The menu's rows: a dot for a choice with neither a glyph nor a mark of its own. */
    rows() {
      return this.choices.map((option) => (option.icon || option.mark ? option : { ...option, icon: 'icon-dot' }));
    },
  },

  methods: {
    pick(id) {
      this.$emit('pick', id);
    },
  },
};
</script>

<template>
  <div class="split-btn">
    <button
      type="button"
      class="split-btn__main"
      :class="[mainClass, look]"
      :disabled="disabled"
      :aria-label="label || chosen.label"
      :title="chosen.what || chosen.label"
      :data-testid="testid || null"
      @click="pick(chosen.id)"
    >
      <slot>+</slot>
    </button>
    <SMenu
      v-if="choices.length > 1"
      :items="rows"
      :value="chosen.id"
      @select="pick"
    >
      <template #toggle="{ open, toggle }">
        <button
          type="button"
          class="split-btn__more"
          :class="[moreClass, look]"
          :disabled="disabled"
          :aria-label="`${ label || 'More' }: other options`"
          :aria-expanded="open ? 'true' : 'false'"
          :data-testid="testid ? `${ testid }-more` : null"
          aria-haspopup="menu"
          @click="toggle"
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

/* The shape of the halves, which is this component's whatever is drawing them. */
.split-btn__main,
.split-btn__more {
  display:         inline-flex;
  align-items:     center;
  justify-content: center;
  min-height:      0;
  padding:         0 var(--dev-space-2);
  font:            inherit;
  line-height:     1;
  cursor:          pointer;

  &:disabled { opacity: .5; cursor: default; }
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
  border:     1px solid var(--border);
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
