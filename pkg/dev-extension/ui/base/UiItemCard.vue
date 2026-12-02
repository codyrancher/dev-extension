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
 *
 * `decision` is Next up's card (nextup-cards-v3.md §2): laid out by its own width, not the viewport's (the sidebar
 * may be open or shut), as the `ui-item-card` container. Wide (1280 and over) it is three aligned columns, the
 * title, the info (the excerpt, its `figure` and the `detail` under it) and the action (its split button, 256) at
 * the right edge; medium it is the text beside that 256 action column; under 600, or on a phone, one column with
 * the action across the bottom. The excerpt's `figure` (an avatar, the agent mark) is a 20px column with a
 * hanging indent.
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
      validator: (v) => ['asking', 'attention', 'error', 'done', 'waiting', 'working', 'background', 'muted', 'accent'].includes(v),
    },
    /**
     * A decision card read top to bottom at every width (the Workbench, 2026-12-01): its `lead` a row above the title
     * rather than a column beside it, and its prep line under the title rather than a column of its own on a wide
     * card - so a title has the text's whole width and a card is no taller than its words.
     */
    stacked: {
      type:    Boolean,
      default: false,
    },
    /**
     * A decision card's left edge in its tone's status color (Next up, 2026-12-01: the sidebar's "is this waiting on
     * me?"), breathing while the tone is `working` or `background` (subagents working, the agent stopped: a darker
     * blue), and its border in that color too while the tone is an agent's (`working`, `background`, `asking`). `edgeTitle` is its tooltip: why it is that color.
     */
    edge: {
      type:    Boolean,
      default: false,
    },
    edgeTitle: {
      type:    String,
      default: '',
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
  <!-- The decision card: one inner frame whose grid follows the card's own width (the `ui-item-card` container). -->
  <component
    :is="as"
    v-else-if="layout === 'decision'"
    class="ui-item-card ui-item-card--decision"
    :class="[`ui-item-card--${ tone }`, { 'ui-item-card--no-info': !$slots.excerpt && !$slots.detail, 'ui-item-card--with-detail': !!$slots.detail, 'ui-item-card--with-lead': !!$slots.lead, 'ui-item-card--with-meta': !!$slots.meta, 'ui-item-card--edge': edge, 'ui-item-card--stacked': stacked }]"
  >
    <!-- The left edge: the tone's status color down the card's whole height; its reason on hover. -->
    <span
      v-if="edge"
      v-clean-tooltip="edgeTitle || undefined"
      class="ui-item-card__edge"
      data-testid="ui-item-card-edge"
      aria-hidden="true"
    />
    <span class="ui-item-card__frame">
      <!-- A narrow column left of the title (Next up's issue and pull request); given empty, it still keeps the titles in line. -->
      <span
        v-if="$slots.lead"
        class="ui-item-card__lead"
      >
        <slot name="lead" />
      </span>
      <span class="ui-item-card__body">
        <span class="ui-item-card__title">
          <slot name="title" />
        </span>
        <!-- A line of facts under the title: badges, people, counts (Next up's review state and reviewers). -->
        <span
          v-if="$slots.meta"
          class="ui-item-card__meta"
        >
          <slot name="meta" />
        </span>
        <span
          v-if="$slots.excerpt"
          class="ui-item-card__excerpt"
          :class="{ 'ui-item-card__excerpt--figure': !!$slots.figure }"
        >
          <span
            v-if="$slots.figure"
            class="ui-item-card__figure"
          >
            <slot name="figure" />
          </span>
          <span class="ui-item-card__excerpt-text">
            <slot name="excerpt" />
          </span>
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
        class="ui-item-card__action"
      >
        <slot name="footer" />
      </span>
    </span>
  </component>
  <component
    :is="as"
    v-else
    class="ui-item-card"
    :class="[`ui-item-card--${ layout }`, `ui-item-card--${ tone }`, { 'ui-item-card--hero': hero, 'ui-item-card--flat': flat && !hero, 'ui-item-card--no-detail': !$slots.detail }]"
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
  // An agent's subagents working while it has stopped: running too, a darker blue than `working`.
  &--background { --ui-item-card-tone: var(--status-background); }
  &--muted     { --ui-item-card-tone: var(--muted); }
  // For the person, not waiting on them: the Assistant's answer to their own ask (2026-12-02), in the accent.
  &--accent    { --ui-item-card-tone: var(--dev-accent); }

  /* The first item is not set apart (the person, 2026-11-27: "do this next" stuck out); its host fills its button. */

  /* No detail: no empty row between the text and the button, so one 16px gap rather than two. */
  &--no-detail {
    grid-template-rows:  1fr auto;
    grid-template-areas: "body" "footer";
  }
}

/*
 * On a phone every card is its own row: a one-line title holds one line, not two kept for a row of cards; its
 * button keeps 24px over the 44px touch rule (design/mobile.css, !important), which centered it with a blank band
 * under it; and the card's words sit 16px in from its outer edge, as a decision card's do, so a section's header and
 * "Show all" line up with every card's text (ui/layout/Page.vue `--ui-cards-inset`).
 */
@media (max-width: 760px) {
  .ui-item-card .ui-item-card__title {
    min-height: 0;
  }

  .ui-item-card .ui-item-card__title :deep(button.rc-button.btn) {
    min-height: 24px !important;
  }

  .ui-item-card:not(.ui-item-card--decision):not(.ui-item-card--outcome) {
    padding: calc(16px - 1px);
  }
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
  /* Its text's own height: a medium button's fixed 32px clipped a title's second line. */
  height:           auto !important;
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
 * The decision card (nextup-cards-v3.md §2): Next up's one card per row. The card is the `ui-item-card` container and
 * draws the surface; its frame inside lays the parts out by the card's own width. Padding plus the 1px border are the
 * spec's 16 × 20 (12 × 16 under 600), so a one-line card is 64 tall wide and 94 medium. No lane for a ⋯: the card's
 * one action control is its split button.
 */
.ui-item-card.ui-item-card--decision {
  display:   block;
  padding:   0;
  container: ui-item-card / inline-size;
}

/*
 * The left edge (`edge`): 4px of the tone's status color inside the card's left border, its corners the card's, so a
 * list reads by color down its left side. Waiting and muted take their status colors here (mauve and gray), not the
 * state line's muted text. Working breathes, as the sidebar's working dot does; still under reduced motion.
 */
.ui-item-card.ui-item-card--edge {
  --ui-item-card-edge: var(--ui-item-card-tone);

  position: relative;

  &.ui-item-card--waiting { --ui-item-card-edge: var(--status-waiting); }
  &.ui-item-card--muted   { --ui-item-card-edge: var(--status-idle); }
}

.ui-item-card__edge {
  position:                  absolute;
  top:                       0;
  bottom:                    0;
  left:                      0;
  width:                     4px;
  border-top-left-radius:    inherit;
  border-bottom-left-radius: inherit;
  background:                var(--ui-item-card-edge);
}

.ui-item-card--working .ui-item-card__edge,
.ui-item-card--background .ui-item-card__edge {
  animation: ui-item-card-edge-breathe 1.4s ease-in-out infinite;
}

@keyframes ui-item-card-edge-breathe {
  0%, 100% { opacity: 1; }
  50%      { opacity: 0.4; }
}

@media (prefers-reduced-motion: reduce) {
  .ui-item-card--working .ui-item-card__edge,
  .ui-item-card--background .ui-item-card__edge { animation: none; }
}

/*
 * An agent's tones are outlined as well (the person, 2026-12-01): a card whose agent is working (or its subagents
 * are, `background`), or asking and stopped until it hears back, has its border in the edge's color too, so the live ones stand out from a list read by
 * its edges. Still 1px, so nothing moves when a card turns; the edge alone breathes.
 */
.ui-item-card.ui-item-card--edge.ui-item-card--working,
.ui-item-card.ui-item-card--edge.ui-item-card--background,
.ui-item-card.ui-item-card--edge.ui-item-card--asking {
  border-color: var(--ui-item-card-edge);
}

/* Medium (the card 600 to 1279): the text beside a 256 action column, 20 apart; a one-line card is 78 tall. */
.ui-item-card--decision .ui-item-card__frame {
  display:               grid;
  grid-template-columns: minmax(0, 1fr) var(--dev-card-action, 256px);
  /* One row unless there is detail: an empty second row under a spanning action still took height. */
  grid-template-areas:   "body action";
  align-items:           start;
  column-gap:            var(--dev-space-5);
  row-gap:               0;
  box-sizing:            border-box;
  min-width:             0;
  padding:               calc(16px - 1px) calc(20px - 1px);

  > * { min-width: 0; max-width: 100%; }
}

.ui-item-card--decision.ui-item-card--with-detail .ui-item-card__frame { grid-template-areas: "body action" "detail action"; }

/*
 * The lead column (Next up's issue and pull request): a fixed column left of the body, its first line level with the
 * title's, its rows the card's small text with even-width digits so the numbers line up from card to card.
 */
.ui-item-card--decision.ui-item-card--with-lead .ui-item-card__frame {
  grid-template-columns: var(--dev-card-lead, 148px) minmax(0, 1fr) var(--dev-card-action, 256px);
  grid-template-areas:   "lead body action";
}

.ui-item-card--decision.ui-item-card--with-lead.ui-item-card--with-detail .ui-item-card__frame { grid-template-areas: "lead body action" ". detail action"; }

.ui-item-card--decision .ui-item-card__lead {
  grid-area:            lead;
  display:              flex;
  flex-direction:       column;
  gap:                  2px;
  min-width:            0;
  margin-top:           7px;
  font-size:            var(--dev-font-sm, 12px);
  line-height:          var(--dev-font-sm-lh, 16px);
  font-variant-numeric: tabular-nums;
  white-space:          nowrap;
}

/* The meta line: under the title, its badges and people in one wrapping row, on the title's left edge. */
.ui-item-card--decision .ui-item-card__meta {
  display:     flex;
  flex-wrap:   wrap;
  align-items: center;
  gap:         var(--dev-space-1) var(--dev-space-3);
  min-width:   0;
  margin-top:  var(--dev-space-2);
  font-size:   var(--dev-font-sm, 12px);
  line-height: var(--dev-font-sm-lh, 16px);
  font-weight: 400;
}

.ui-item-card--decision .ui-item-card__body {
  grid-area:      body;
  display:        flex;
  flex-direction: column;
  align-items:    stretch;
  min-width:      0;
}

/*
 * Stacked (`stacked`, the Workbench, 2026-12-01): its own tiers, so the wide three-column one never applies (a
 * container of its own name). Under 600 the phone's; from 600 the lead a row above the title, the body under it, the
 * action beside both; from 1100 the card's state a column of its own (below).
 */
.ui-item-card.ui-item-card--decision.ui-item-card--stacked { container-name: ui-item-card-stacked; }

.ui-item-card--decision.ui-item-card--stacked.ui-item-card--with-lead .ui-item-card__frame {
  grid-template-columns: minmax(0, 1fr) var(--dev-card-action, 256px);
  grid-template-areas:   "lead action" "body action";
}

.ui-item-card--decision.ui-item-card--stacked.ui-item-card--with-lead.ui-item-card--with-detail .ui-item-card__frame {
  grid-template-areas: "lead action" "body action" "detail action";
}

.ui-item-card--decision.ui-item-card--stacked .ui-item-card__lead {
  flex-direction: row;
  flex-wrap:      wrap;
  align-items:    baseline;
  gap:            2px var(--dev-space-4);
  margin-top:     0;
  margin-bottom:  var(--dev-space-1);

  > :deep(*) { flex: 0 0 auto; width: auto; }
}

/* The title: 15/20 600, two lines at most in every tier, 6 down so one line centers on the 32px button. */
.ui-item-card--decision .ui-item-card__title {
  display:    block;
  /* One line's height even while a skeleton bar stands in for the words, so nothing moves when they land. */
  min-height: var(--dev-font-lg-lh, 20px);
  margin-top: 6px;
  overflow:   hidden;
  color:      var(--body-text);
  font-size:  var(--dev-font-lg, 15px);
  font-weight: 600;
  line-height: var(--dev-font-lg-lh, 20px);

  /* The words are the clamp, so their own box is never taller than two lines; the whole text stays in the DOM. */
  > :deep(.ui-text:not(.ui-text--sr-only)) {
    display:            -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow:           hidden;
    font-size:          inherit;
    line-height:        inherit;
    overflow-wrap:      break-word;
  }
}

/*
 * The prep line: 13/18 in the secondary text color, two lines (three on a phone). A figure (an avatar, the agent
 * mark) is a 20px column 6 before the words, top-aligned with the first line, and line 2 starts under line 1's
 * words, not under the figure.
 */
.ui-item-card--decision .ui-item-card__excerpt {
  display:               grid;
  grid-template-columns: minmax(0, 1fr);
  align-items:           start;
  column-gap:            var(--dev-space-3);
  margin-top:            var(--dev-space-1);
  overflow:              visible;
  color:                 var(--dev-text-secondary, var(--muted));
  font-size:             var(--dev-font-md, 13px);
  line-height:           var(--dev-font-md-lh, 18px);
  -webkit-line-clamp:    none;

  &.ui-item-card__excerpt--figure { grid-template-columns: 20px minmax(0, 1fr); }
}

.ui-item-card--decision .ui-item-card__figure {
  display:         flex;
  align-items:     center;
  justify-content: center;
  width:           20px;
  height:          18px;
  overflow:        visible;

  > :deep(*) { flex: 0 0 auto; }
}

.ui-item-card--decision .ui-item-card__excerpt-text {
  display:            -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  min-width:          0;
  min-height:         var(--dev-font-md-lh, 18px);
  overflow:           hidden;
  overflow-wrap:      anywhere;

  /* An @login in the line is the person it names: 600 in the text color. */
  :deep(strong.ui-text) {
    color:       var(--body-text);
    font-size:   inherit;
    font-weight: 600;
    line-height: inherit;
  }
}

.ui-item-card--decision .ui-item-card__detail {
  grid-area:  detail;
  min-width:  0;
  margin-top: var(--dev-space-4);

  :deep(*) { max-width: 100%; overflow-wrap: anywhere; }
}

.ui-item-card--decision .ui-item-card__action {
  grid-area: action;
  display:   block;
  min-width: 0;
}

/*
 * Wide (the card 1280 and over): three aligned columns, title 2fr (at least 320), info 3fr, and the action (256) at
 * the card's right edge, 30 apart, so the only blank is the gutters. The body steps aside (`display: contents`) so the
 * title and the prep line are columns of their own; the detail sits under the prep line.
 */
@container ui-item-card (min-width: 1278px) {
  .ui-item-card--decision .ui-item-card__frame {
    grid-template-columns: minmax(320px, 2fr) minmax(0, 3fr) auto;
    grid-template-areas:   "title info action";
    column-gap:            var(--dev-space-6);
  }

  .ui-item-card--decision.ui-item-card--with-detail .ui-item-card__frame { grid-template-areas: "title info action" ". detail action"; }

  .ui-item-card--decision .ui-item-card__body { display: contents; }

  .ui-item-card--decision .ui-item-card__title { grid-area: title; }

  /* With no prep line and no detail, the title takes both text columns. */
  .ui-item-card--decision.ui-item-card--no-info .ui-item-card__title { grid-column: 1 / 3; }

  .ui-item-card--decision .ui-item-card__excerpt {
    grid-area:  info;
    margin-top: 7px;
  }

  .ui-item-card--decision .ui-item-card__detail { max-width: min(100%, var(--dev-prose-max, 720px)); }

  .ui-item-card--decision .ui-item-card__action { justify-self: end; }

  .ui-item-card--decision.ui-item-card--with-lead .ui-item-card__frame {
    grid-template-columns: var(--dev-card-lead, 148px) minmax(320px, 2fr) minmax(0, 3fr) auto;
    grid-template-areas:   "lead title info action";
  }

  .ui-item-card--decision.ui-item-card--with-lead.ui-item-card--with-detail .ui-item-card__frame { grid-template-areas: "lead title info action" ". . detail action"; }

  .ui-item-card--decision.ui-item-card--with-lead.ui-item-card--no-info .ui-item-card__title { grid-column: 2 / 4; }

  /* The meta line its own row under the title; the lead, the prep line and the action span both rows. */
  .ui-item-card--decision .ui-item-card__meta { grid-area: meta; }

  .ui-item-card--decision.ui-item-card--with-meta .ui-item-card__frame { grid-template-areas: "title info action" "meta info action"; }

  .ui-item-card--decision.ui-item-card--with-meta.ui-item-card--with-detail .ui-item-card__frame { grid-template-areas: "title info action" "meta info action" ". detail action"; }

  .ui-item-card--decision.ui-item-card--with-lead.ui-item-card--with-meta .ui-item-card__frame { grid-template-areas: "lead title info action" "lead meta info action"; }

  .ui-item-card--decision.ui-item-card--with-lead.ui-item-card--with-meta.ui-item-card--with-detail .ui-item-card__frame { grid-template-areas: "lead title info action" "lead meta info action" ". . detail action"; }

  .ui-item-card--decision.ui-item-card--no-info .ui-item-card__meta { grid-column: 1 / 3; }

  .ui-item-card--decision.ui-item-card--with-lead.ui-item-card--no-info .ui-item-card__meta { grid-column: 2 / 4; }
}

/* A phone (the card under 600, or a viewport of 760 or less): one column, the action across the card's foot. */
@mixin decision-phone {
  .ui-item-card--decision .ui-item-card__frame,
  .ui-item-card--decision.ui-item-card--with-detail .ui-item-card__frame {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:   "body" "detail" "action";
    padding:               calc(12px - 1px) calc(16px - 1px);
  }

  .ui-item-card--decision .ui-item-card__title { margin-top: 0; }

  .ui-item-card--decision .ui-item-card__excerpt-text { -webkit-line-clamp: 3; }

  .ui-item-card--decision .ui-item-card__action { margin-top: var(--dev-space-4); }

  /* The references as one row above the title (a stacked card's too: its own rows are a wider card's). */
  .ui-item-card--decision.ui-item-card--with-lead .ui-item-card__frame,
  .ui-item-card--decision.ui-item-card--with-lead.ui-item-card--with-detail .ui-item-card__frame,
  .ui-item-card--decision.ui-item-card--stacked.ui-item-card--with-lead .ui-item-card__frame,
  .ui-item-card--decision.ui-item-card--stacked.ui-item-card--with-lead.ui-item-card--with-detail .ui-item-card__frame {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:   "lead" "body" "detail" "action";
  }

  .ui-item-card--decision .ui-item-card__lead {
    flex-direction: row;
    flex-wrap:      wrap;
    /* On the words' baseline: the parts are not the same height, and centered they sit on two lines' worth. */
    align-items:    baseline;
    gap:            2px var(--dev-space-3);
    margin-top:     0;
    margin-bottom:  var(--dev-space-1);

    /* In a row each part is as wide as its words, in the column's order: repository, issue, pull request. */
    > :deep(*) { flex: 0 0 auto; width: auto; }
  }
}

@container ui-item-card (max-width: 597.98px) {
  @include decision-phone;
}

@container ui-item-card-stacked (max-width: 597.98px) {
  @include decision-phone;
}

/*
 * Stacked and wide (the card 1100 and over; the person, 2026-12-01: "isn't it weird that it doesn't complete all the
 * space?"): the width used rather than capped. What the item is on the left - its references, title and the line under
 * it; where it stands in a column of its own - its board, labels and review (`meta`), level with the references, so
 * the states line up from card to card down the list; the action on the right. The card is as tall as its taller column.
 */
@container ui-item-card-stacked (min-width: 1100px) {
  .ui-item-card--decision.ui-item-card--stacked .ui-item-card__frame,
  .ui-item-card--decision.ui-item-card--stacked.ui-item-card--with-lead .ui-item-card__frame,
  .ui-item-card--decision.ui-item-card--stacked.ui-item-card--with-detail .ui-item-card__frame,
  .ui-item-card--decision.ui-item-card--stacked.ui-item-card--with-lead.ui-item-card--with-detail .ui-item-card__frame {
    /*
     * What it is at most 600 wide, so where it stands stays beside the title on a big screen rather than drifting to
     * the card's middle (the design review's third round: x≈985 at 1920); the rest goes to the state column, whose
     * blank is then before the action column, its own line down the right.
     */
    grid-template-columns: minmax(0, var(--dev-card-what, 600px)) minmax(300px, 1fr) var(--dev-card-action, 256px);
    /* A last free row takes what the state column adds, so the left column's lines stay together. */
    grid-template-rows:    auto auto auto 1fr auto;
    grid-template-areas:   "lead meta action" "title meta action" "excerpt meta action" ". meta action" "detail detail action";
    column-gap:            var(--dev-space-6);
  }

  .ui-item-card--decision.ui-item-card--stacked .ui-item-card__body { display: contents; }

  .ui-item-card--decision.ui-item-card--stacked .ui-item-card__title { grid-area: title; }

  .ui-item-card--decision.ui-item-card--stacked .ui-item-card__meta {
    grid-area:   meta;
    align-self:  start;
    margin-top:  0;
  }

  .ui-item-card--decision.ui-item-card--stacked .ui-item-card__excerpt { grid-area: excerpt; }

  .ui-item-card--decision.ui-item-card--stacked .ui-item-card__detail { grid-area: detail; }
}

@media (max-width: 760px) {
  @include decision-phone;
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

</style>
