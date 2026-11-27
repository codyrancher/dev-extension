<script>
/**
 * One item of a work list, as a card (Next up's phone view, the designer's guidance of 2026-11-27, §3):
 * a title, a one-line context, a state line (a dot in the status color, its label, the age at the right),
 * optional chips and an excerpt, and the item's action at its foot, the card's whole width, so every
 * card's button lines up in one column. A `hero` is the list's first item, drawn larger.
 *
 * Every child may shrink (`min-width: 0`): the overflow this replaces was a flex child's `min-width:
 * auto` holding a long branch name wider than the card. Titles break at spaces, a token longer than the
 * card breaks inside itself, and the title is clamped at three lines; the full text stays in the DOM, so
 * it is in the accessible name.
 *
 * One component at every width (the person chose cards on desktop too, 2026-11-27; the designer's §13):
 * above 760px it is a row card, the action in a 240px column at the right and one meta line (state · age ·
 * context) under the title, chips left to the hover and the source; at 760px and below it stacks, the
 * action under everything. `layout` forces one or the other; `auto` follows the width.
 */
export default {
  name: 'UiItemCard',

  props: {
    /** `li` inside a UiList, `div` anywhere else. */
    as: {
      type:      String,
      default:   'li',
      validator: (v) => ['li', 'div'].includes(v),
    },
    /** The list's first item, "Do this next": a larger title and an accent surface. */
    hero: {
      type:    Boolean,
      default: false,
    },
    /** `auto` (row above 760px, stack at and below), `stack` (the action under everything) or `row`. */
    layout: {
      type:      String,
      default:   'stack',
      validator: (v) => ['auto', 'stack', 'row', 'decision'].includes(v),
    },
    /**
     * Above 760px, a flat row rather than a card (the person's call on the designer's desktop audit,
     * 2026-11-27): no border or surface of its own, a divider between rows, ~58px. A phone keeps the card.
     */
    flat: {
      type:    Boolean,
      default: false,
    },
    /** The state line's color: one of the product's status tones. */
    tone: {
      type:      String,
      default:   'attention',
      validator: (v) => ['asking', 'attention', 'error', 'done', 'waiting', 'working', 'muted'].includes(v),
    },
    /**
     * Resolved (resolve-in-card.md §2): the card is its 40px outcome row (the `outcome` slot) and keeps the
     * height it had, so nothing below it moves until `gone`.
     */
    outcome: {
      type:    Boolean,
      default: false,
    },
    /** The outcome row's end: the space it kept collapses over 200ms (at once under reduced motion). */
    gone: {
      type:    Boolean,
      default: false,
    },
  },

  data() {
    return { held: 0 };
  },

  watch: {
    // Before the card redraws as its outcome row: its height now is the space the row keeps.
    outcome: {
      flush: 'pre',
      handler(on) {
        this.held = on ? Math.round(this.$el?.getBoundingClientRect?.().height || 0) : 0;
      },
    },
  },
};
</script>

<template>
  <component
    :is="as"
    v-if="outcome"
    class="ui-item-card ui-item-card--outcome"
    :class="{ 'ui-item-card--gone': gone }"
    :style="held ? { height: gone ? '0px' : `${ held }px` } : undefined"
  >
    <span class="ui-item-card__outcome">
      <slot name="outcome" />
    </span>
  </component>
  <component
    :is="as"
    v-else
    class="ui-item-card"
    :class="[`ui-item-card--${ layout }`, `ui-item-card--${ tone }`, { 'ui-item-card--hero': hero, 'ui-item-card--flat': flat && !hero }]"
  >
    <span class="ui-item-card__body">
      <span
        v-if="$slots.eyebrow"
        class="ui-item-card__eyebrow"
      >
        <slot name="eyebrow" />
      </span>
      <span class="ui-item-card__title">
        <slot name="title" />
      </span>
      <span
        v-if="$slots.context"
        class="ui-item-card__context"
      >
        <slot name="context" />
      </span>
      <span
        v-if="$slots.state"
        class="ui-item-card__state"
      >
        <span
          class="ui-item-card__dot"
          aria-hidden="true"
        />
        <span class="ui-item-card__state-label">
          <slot name="state" />
        </span>
      </span>
      <span
        v-if="$slots.age"
        class="ui-item-card__age"
      >
        <slot name="age" />
      </span>
      <span
        v-if="$slots.chips"
        class="ui-item-card__chips"
      >
        <slot name="chips" />
      </span>
      <span
        v-if="$slots.excerpt"
        class="ui-item-card__excerpt"
      >
        <slot name="excerpt" />
      </span>
    </span>
    <span
      v-if="$slots.detail"
      class="ui-item-card__detail"
    >
      <slot name="detail" />
    </span>
    <span
      v-if="$slots.footer"
      class="ui-item-card__footer"
    >
      <slot name="footer" />
    </span>
    <span
      v-if="$slots.menu"
      class="ui-item-card__menu"
    >
      <slot name="menu" />
    </span>
  </component>
</template>

<style lang="scss" scoped>
/*
 * The card's parts sit on one grid with one left edge: eyebrow, title, context, state and excerpt all
 * start at the card's padding, and nothing is indented. `min-width: 0` on every child is what keeps a
 * long branch name or path inside the card.
 */
.ui-item-card {
  --ui-item-card-tone: var(--status-attention);

  display:               grid;
  grid-template-columns: minmax(0, 1fr);
  /* The body takes the spare height, so in a grid of cards every action sits at its row's bottom. */
  grid-template-rows:    1fr auto auto;
  grid-template-areas:   "body" "detail" "footer";
  /* cards-grid.md §2: 16 between the text and the button. */
  row-gap:               16px;
  min-width:             0;
  max-width:             100%;
  box-sizing:            border-box;
  padding:               16px;
  border:                1px solid var(--border);
  border-radius:         var(--r-md);
  background:            var(--body-bg);
  box-shadow:            var(--dev-shadow-card, none);
  list-style:            none;

  /* Cards stand apart by the list's gap (UiList grid), never by margins of their own. */

  > * { min-width: 0; max-width: 100%; }

  &--asking    { --ui-item-card-tone: var(--status-asking); }
  &--attention { --ui-item-card-tone: var(--status-attention); }
  &--error     { --ui-item-card-tone: var(--status-error); }
  &--done      { --ui-item-card-tone: var(--status-done); }
  &--waiting   { --ui-item-card-tone: var(--muted); }
  &--working   { --ui-item-card-tone: var(--status-working); }
  &--muted     { --ui-item-card-tone: var(--muted); }

  /* The first item is not set apart (the person, 2026-11-27: "do this next" stuck out); its host fills its button. */
}

.ui-item-card__body {
  grid-area:             body;
  display:               grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-areas:   "eyebrow eyebrow" "title title" "context context" "state age" "chips chips" "excerpt excerpt";
  align-items:           baseline;
  column-gap:            var(--dev-space-3);
  min-width:             0;

  > * { min-width: 0; max-width: 100%; }
}

.ui-item-card__eyebrow {
  grid-area:      eyebrow;
  margin-bottom:  var(--dev-space-1);
  color:          var(--dev-accent);
  font-size:      var(--dev-font-sm, 12px);
  font-weight:    700;
  line-height:    16px;
  letter-spacing: .02em;
}

.ui-item-card__title {
  grid-area:          title;
  display:            -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow:           hidden;
  /* Two lines held even for a one-line title, so the cards in a grid row line up (cards-grid.md §2). */
  min-height:         calc(2 * var(--dev-font-base-lh, 20px));
  color:              var(--body-text);
  font-size:          var(--dev-font-base, 14px);
  font-weight:        600;
  line-height:        var(--dev-font-base-lh, 20px);
  text-align:         start;
  overflow-wrap:      break-word;
  word-break:         normal;

  /* A title that is a button (it opens the item's source) reads as the title it is: no padding, height or centering. */
  :deep(button),
  :deep(button.btn),
  :deep(.rc-button.btn) {
    /* The button is the clamp itself: a button never lets its parent's clamp count its lines. */
    display:            -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: inherit;
    overflow:           hidden;
    width:              100%;
    max-width:          100%;
    height:        auto;
    min-height:    0;
    margin:        0;
    padding:       0;
    border:        0;
    background:    none;
    box-shadow:    none;
    color:         inherit;
    font:          inherit;
    line-height:   inherit;
    text-align:    start;
    white-space:   normal;
    overflow-wrap: break-word;
    cursor:        pointer;
  }
}

/*
 * The phone's touch rule (44px on every button, design/mobile.css) would center a one-line title in a 44px
 * box, a gap above it that reads as misalignment. The card is the bigger target here; the title keeps 24px,
 * WCAG's minimum, with its text at the top.
 */
.ui-item-card .ui-item-card__title :deep(button.rc-button.btn) {
  min-height:       24px;
  margin:           0;
  padding:          0;
  -webkit-box-pack: start;
}



.ui-item-card__context {
  grid-area:     context;
  margin-top:    var(--dev-space-1);
  overflow:      hidden;
  color:         var(--muted);
  font-size:     var(--dev-font-md, 13px);
  line-height:   var(--dev-font-md-lh, 18px);
  white-space:   nowrap;
  text-overflow: ellipsis;
}

.ui-item-card__state {
  grid-area:   state;
  display:     flex;
  align-items: baseline;
  gap:         var(--dev-space-3);
  margin-top:  var(--dev-space-3);
  min-width:   0;
}

.ui-item-card__dot {
  flex:          0 0 8px;
  align-self:    center;
  width:         8px;
  height:        8px;
  border-radius: 50%;
  background:    var(--ui-item-card-tone);
}

.ui-item-card__state-label {
  flex:          1 1 auto;
  min-width:     0;
  overflow:      hidden;
  color:         var(--ui-item-card-tone);
  font-size:     var(--dev-font-md, 13px);
  font-weight:   600;
  line-height:   var(--dev-font-md-lh, 18px);
  white-space:   nowrap;
  text-overflow: ellipsis;
}

.ui-item-card__age {
  grid-area:            age;
  color:                var(--muted);
  font-size:            var(--dev-font-sm, 12px);
  line-height:          var(--dev-font-sm-lh, 16px);
  white-space:          nowrap;
  font-variant-numeric: tabular-nums;
}

.ui-item-card__chips {
  grid-area:  chips;
  display:    flex;
  flex-wrap:  wrap;
  gap:        var(--dev-space-3);
  margin-top: var(--dev-space-3);

  > :deep(*) { min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
}

.ui-item-card__excerpt {
  grid-area:          excerpt;
  display:            -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow:           hidden;
  margin-top:         var(--dev-space-3);
  color:              var(--dev-text-secondary, var(--muted));
  font-size:          var(--dev-font-md, 13px);
  line-height:        var(--dev-font-md-lh, 18px);
  overflow-wrap:      anywhere;
}

.ui-item-card__detail {
  grid-area: detail;
  min-width: 0;

  :deep(*) { max-width: 100%; overflow-wrap: anywhere; }
}

.ui-item-card__footer {
  grid-area: footer;
  display:   block;
  min-width: 0;

  /* 32 tall on a desktop (--dev-control), 44 on a phone (below). */
  :deep(.split-btn--block button) { min-height: 32px; }
  :deep(.split-btn--block .split-btn__more) { flex: 0 0 32px; min-width: 32px; }
  :deep(.split-btn--block .split-btn__main) { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: var(--dev-font-base, 14px); font-weight: 600; }
}

@media (max-width: 760px) {
  .ui-item-card__footer {
    :deep(.split-btn--block button) { min-height: 44px; }
    :deep(.split-btn--block .split-btn__more) { flex: 0 0 44px; min-width: 44px; }
  }
}



/*
 * The row card (the designer's §13): the action in a 240px column, one meta line (state · age · context)
 * under a two-line title, and at most one short line under that. Chips are left to the hover and the source.
 */
@mixin row-card {
  grid-template-columns: minmax(0, 1fr) var(--dev-item-card-action, 240px);
  grid-template-areas:   "body footer" "detail detail";
  align-items:           center;
  column-gap:            var(--dev-space-5);
  row-gap:               var(--dev-space-3);
  padding:               12px 16px;

  & + & { margin-top: var(--dev-space-3); }

  .ui-item-card__body {
    grid-template-columns: auto auto minmax(0, 1fr);
    grid-template-areas:   "eyebrow eyebrow eyebrow" "title title title" "state age context" "excerpt excerpt excerpt";
  }

  .ui-item-card__title { -webkit-line-clamp: 2; font-size: 15px; line-height: 20px; }
  &.ui-item-card--hero .ui-item-card__title { font-size: 17px; line-height: 24px; }

  .ui-item-card__state { margin-top: var(--dev-space-1); }
  .ui-item-card__state-label { flex: 0 1 auto; font-size: 12px; line-height: 16px; }
  .ui-item-card__age,
  .ui-item-card__context { margin-top: var(--dev-space-1); font-size: 12px; line-height: 16px; }
  .ui-item-card__age::before,
  .ui-item-card__context::before { content: '·'; margin-right: var(--dev-space-3); color: var(--muted); }
  .ui-item-card__chips { display: none; }
  .ui-item-card__excerpt { -webkit-line-clamp: 1; margin-top: var(--dev-space-1); font-size: 12px; line-height: 16px; }

  .ui-item-card__footer {
    :deep(.split-btn--block button) { min-height: 32px; }
    :deep(.split-btn--block .split-btn__more) { flex: 0 0 32px; min-width: 32px; }
    :deep(.split-btn--block .split-btn__main) { font-size: 14px; line-height: 20px; }
  }

  &.ui-item-card--hero .ui-item-card__footer :deep(.split-btn--block button) { min-height: 36px; }
}

/*
 * The flat row (desktop.md §2.2): the row card without a card. No border or surface, padding 10px 0, a 1px
 * divider between rows; the title one line at 14/600, the facts line 12, the excerpt one line at 13 (agent
 * rows only, which the host decides by filling it), up to two badges after the facts. The hero stays a card
 * and bleeds into its section's padding, so its text and action line up with the flat rows around it.
 */
@mixin flat-row {
  &.ui-item-card--flat {
    padding:       var(--dev-space-4) 0;
    border:        0;
    border-radius: 0;
    background:    none;
    box-shadow:    none;

    & + .ui-item-card { margin-top: 0; border-top: 1px solid var(--border); }

    &:hover { background: var(--dev-row-hover, transparent); }

    .ui-item-card__title {
      -webkit-line-clamp: 1;
      font-size:          var(--dev-font-base, 14px);
      line-height:        var(--dev-font-base-lh, 20px);
    }
    .ui-item-card__state-label,
    .ui-item-card__age,
    .ui-item-card__context { font-size: var(--dev-font-sm, 12px); line-height: var(--dev-font-sm-lh, 16px); }
    .ui-item-card__excerpt { font-size: var(--dev-font-md, 13px); line-height: var(--dev-font-md-lh, 18px); }
  }

  /* Chips ride the facts line in a row: at most the host's two, after the context. */
  .ui-item-card__body { grid-template-areas: "eyebrow eyebrow eyebrow eyebrow" "title title title title" "state age context chips" "excerpt excerpt excerpt excerpt"; grid-template-columns: auto auto minmax(0, 1fr) auto; }
  .ui-item-card__chips { display: flex; flex-wrap: nowrap; margin-top: var(--dev-space-1); }

  &.ui-item-card--hero {
    margin-inline: -16px;
    padding:       12px 16px;

    .ui-item-card__eyebrow { font-size: var(--dev-font-xs, 11px); font-weight: 600; text-transform: uppercase; letter-spacing: .06em; }
    .ui-item-card__title { font-size: var(--dev-font-xl, 16px); line-height: var(--dev-font-xl-lh, 22px); }
    .ui-item-card__footer :deep(.split-btn--block button) { min-height: 32px; }

    & + .ui-item-card--flat { margin-top: 0; border-top: 0; }
  }
}

.ui-item-card--row { @include row-card; }
.ui-item-card--row.ui-item-card--flat,
.ui-item-card--row.ui-item-card--hero { @include flat-row; }

/* One card at every width (the person, 2026-11-27): `auto` is the stacked card too; only `row` asks for the row. */

/*
 * The decision card (resolve-in-card.md §1): Next up's one card per row, where the item is resolved. A text
 * column of at most 720px and a 300px decision column 24px after it, left-aligned, so the decisions share
 * one x on every card at every width; the ⋯ menu in the top-right corner. A phone stacks them.
 */
.ui-item-card--decision {
  position:              relative;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows:    auto auto auto;
  padding:               16px 20px;

  .ui-item-card__title { -webkit-line-clamp: 2; min-height: 0; padding-right: 32px; font-size: var(--dev-font-lg, 15px); line-height: var(--dev-font-lg-lh, 20px); }
  .ui-item-card__excerpt { -webkit-line-clamp: 1; margin-top: var(--dev-space-1); }
  /* An avatar before the prep line's words sits in the line, not above it (resolve-in-card.md §3: avatar + @name). */
  .ui-item-card__excerpt :deep(.ui-image) { display: inline-block; margin-right: var(--dev-space-3); vertical-align: -5px; }
  .ui-item-card__detail { margin-top: 0; }

  .ui-item-card__menu {
    position: absolute;
    top:      10px;
    right:    10px;
  }

  .ui-item-card__footer :deep(button) { min-height: 44px; }
}

/* A phone (resolve-in-card.md §1, 390): 260 at rest is the budget, so the frame gives back what it can; the ⋯ is 44 there. */
@media (max-width: 760px) {
  .ui-item-card--decision {
    row-gap: var(--dev-space-4);
    padding: 12px 16px;

    .ui-item-card__title { padding-right: 44px; }
    .ui-item-card__menu { top: 4px; right: 4px; }
  }
}

/*
 * The outcome row (resolve-in-card.md §2): the card's place kept at its height while a 40px row at its top
 * says what happened, so nothing below moves under the pointer; `gone` collapses the place over 200ms.
 */
.ui-item-card.ui-item-card--outcome {
  display:    block;
  overflow:   hidden;
  padding:    0;
  border:     0;
  background: none;
  box-shadow: none;
  transition: height 200ms ease, opacity 200ms ease;
}

.ui-item-card--gone { opacity: 0; }

.ui-item-card__outcome {
  display:       flex;
  align-items:   center;
  gap:           var(--dev-space-4);
  box-sizing:    border-box;
  height:        40px;
  padding:       0 12px 0 20px;
  /* On the section's own --box-bg, the card's border is what still says where the row is. */
  border:        1px solid var(--border);
  border-radius: var(--r-md);
  background:    var(--box-bg);
  color:         var(--body-text);
  font-size:     var(--dev-font-md, 13px);
  line-height:   var(--dev-font-md-lh, 18px);

  > :deep(*) { min-width: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .ui-item-card.ui-item-card--outcome { transition: none; }
}

@media (max-width: 760px) {
  .ui-item-card__outcome { height: 44px; padding: 0 8px 0 16px; }
}

@media (min-width: 761px) {
  .ui-item-card--decision {
    grid-template-columns: minmax(0, 720px) 300px;
    grid-template-rows:    auto 1fr;
    grid-template-areas:   "body footer" "detail footer";
    justify-content:       start;
    align-items:           start;
    column-gap:            24px;
    row-gap:               var(--dev-space-4);

    /*
     * The ⋯ keeps a lane of its own in the card's right padding (20 + 32), so the decision column is its full
     * 300 and a confirm's label ("Confirm: Re-request @a on #N") stays on one line: at 1440 the card's inside
     * is 720 + 24 + 300 exactly.
     */
    padding-right: 52px;

    .ui-item-card__footer :deep(button) { min-height: 32px; }
  }
}
</style>
