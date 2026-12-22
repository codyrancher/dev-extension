<script>
/**
 * Labelled facts - a label and its value - as one <dl>, for every such list in the product.
 *
 * Two shapes, because these lists are read two ways. `aside` puts the label in a column beside
 * its value: the facts about one thing (a share, a tool, a pull request), read down. `tiles`
 * gives each fact a small box of its own, label over value, fitted across the width: the summary
 * at the top of a run or an event, taken in at a glance. `boxed` draws a border round either.
 *
 * Fed one of two ways. `rows` of `{ k, v, tone? }`, with a `value:<k>` slot for a value that is
 * more than text; `tone` is `ok`, `bad` or `warn`, in the status palette. Or `<dt>`/`<dd>` pairs
 * written into the default slot, each pair in a `<div>` - which `aside` dissolves into its two
 * columns and `tiles` makes the tile - for a list whose rows come and go with v-if.
 *
 * One label style for all of them, small muted capitals: these lists used to carry four between
 * them, and two of the same kind of fact on one page read as different kinds.
 */
export default {
  name: 'Facts',

  props: {
    rows: {
      type:    Array,
      default: null,
    },

    /**
     * ── workspace design ── `strip`: one line of facts that wraps (at most once, in a dialog's header),
     * "label value · label value", 12/16, the label muted and the value in the text color. A row with
     * `bare` keeps its label for a screen reader only ("issue-18062 → master", "+641 −211").
     */
    layout: {
      type:      String,
      default:   'aside',
      validator: (value) => ['aside', 'tiles', 'strip'].includes(value),
    },

    boxed: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <dl
    class="dev-facts"
    :class="[`dev-facts--${ layout }`, { 'dev-facts--boxed': boxed }]"
  >
    <div
      v-for="row in rows || []"
      :key="row.k"
    >
      <dt :class="row.bare ? 'dev-facts__bare' : ''">{{ row.k }}</dt>
      <dd :class="row.tone ? `dev-facts__tone--${ row.tone }` : ''">
        <slot
          :name="`value:${ row.slot || row.k }`"
          :row="row"
        >
          {{ row.v }}
        </slot>
      </dd>
    </div>
    <slot />
  </dl>
</template>

<style lang="scss" scoped>
// `:deep` on the pairs: the ones written into the slot are the caller's elements, not this one's.
.dev-facts {
  display:   grid;
  margin:    0;
  font-size: 13px;

  :deep(dt) {
    color:          var(--muted);
    font-size:      11px;
    font-weight:    400;
    letter-spacing: .05em;
    text-transform: uppercase;
  }

  :deep(dd) {
    min-width:     0;
    margin:        0;
    overflow-wrap: anywhere;
  }

  &--aside {
    grid-template-columns: max-content minmax(0, 1fr);
    align-items:           baseline;
    gap:                   6px 16px;

    > :deep(div) { display: contents; }
  }

  &--tiles {
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap:                   8px 16px;

    :deep(dd) { margin-top: 2px; }
  }

  /* ── workspace design ── one wrapping line: "label value · label value" */
  &--strip {
    // Every fact has its `·` before it, and the strip starts that far to the left with the `·` clipped off: where it
    // wraps, the next line does not start with one either. The 4px after it is the fact's own gap.
    --dev-facts-sep: 19px;

    display:     flex;
    flex-wrap:   wrap;
    align-items: center;
    gap:         2px 0;
    margin-left: calc(-1 * (var(--dev-facts-sep) + 4px));
    clip-path:   inset(-4px -4px -4px var(--dev-facts-sep));
    font-size:   var(--dev-font-sm, 12px);
    line-height: var(--dev-font-sm-lh, 16px);

    > :deep(div) {
      display:     inline-flex;
      align-items: center;
      gap:         4px;
      height:      var(--dev-font-sm-lh, 16px);
      white-space: nowrap;
    }

    > :deep(div)::before {
      content:    '·';
      flex:       none;
      width:      var(--dev-facts-sep);
      text-align: center;
      color:      var(--muted);
    }

    :deep(dt) {
      font-size:      inherit;
      letter-spacing: 0;
      text-transform: none;
    }

    :deep(dd) { display: inline-flex; align-items: center; gap: 4px; color: var(--body-text); overflow-wrap: normal; }

    /* Inline code (a branch) without a box of its own: the line stays 16 tall. */
    :deep(code) { padding: 0; border: 0; background: none; line-height: inherit; }
  }

  &--boxed {
    padding:       12px 14px;
    border:        1px solid var(--border);
    border-radius: var(--dev-r-ctl, 4px);
  }
}

.dev-facts__bare {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}

.dev-facts__tone--ok { color: var(--status-done); }
.dev-facts__tone--bad { color: var(--status-error); }
.dev-facts__tone--warn { color: var(--status-input); }

@media (max-width: 760px) {
  .dev-facts--tiles {
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap:                   8px 12px;
  }

  .dev-facts--aside {
    gap: 6px 12px;
  }
}
</style>
