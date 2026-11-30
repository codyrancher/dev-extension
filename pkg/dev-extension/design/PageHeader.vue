<script>
// The top of a page: its title, one line about it beside the title, and what acts on the whole
// page at the far end.
//
// Four pages wrote this out by hand and drew it three ways - the line beside the title, the line
// under it, and no line at all - so moving between them the title jumped and the page's one
// sentence moved about. Beside it is the one kept: the sentence takes the slack in the row, which
// puts a Refresh or a Create at the right-hand end, where Rancher's own list pages have it.
export default {
  name: 'PageHeader',

  props: {
    /** The h1. */
    title: {
      type:     String,
      required: true,
    },

    /** The line beside it, in the muted colour. `#lede` for one with markup in it. */
    lede: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <!-- A div, not a <header>: Rancher styles every bare header as a grid. -->
  <div class="dev-page-header">
    <h1 class="dev-page-header__title">
      <slot name="title">
        {{ title }}
      </slot>
    </h1>
    <p
      v-if="lede || $slots.lede"
      class="dev-page-header__lede"
    >
      <slot name="lede">
        {{ lede }}
      </slot>
    </p>
    <!-- Anything that belongs on the title row: a Refresh, a Create, a count. -->
    <div
      v-if="$slots.actions"
      class="dev-page-header__actions"
    >
      <slot name="actions" />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.dev-page-header {
  display:               grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items:           center;
  gap:                   var(--dev-space-2) var(--dev-space-4);
  // Align the page title vertically with the top row of the navigation column.
  min-height:            var(--dev-row, 33px);
  margin-bottom:         var(--dev-space-4);
}

.dev-page-header__title {
  grid-column:   1;
  grid-row:      1;
  display:       flex;
  align-items:   center;
  min-height:    26px;
  min-width:     0;
  margin:        0;
  font-size:     20px;
  line-height:   1.3;
  overflow-wrap: anywhere;
}

.dev-page-header__lede {
  grid-column: 1;
  grid-row:    2;
  max-width:   90ch;
  margin:      0;
  color:       var(--muted);
  font-size:   13px;
  line-height: 1.45;
}

.dev-page-header__actions {
  grid-column:  2;
  grid-row:     1;
  align-self:   center;
  justify-self: end;
  display:      flex;
  align-items:  center;
  flex-wrap:    wrap;
  gap:          var(--dev-space-2);
}

.dev-page-header:has(.dev-page-header__lede) .dev-page-header__actions {
  grid-row: 1 / span 2;
}

@media (max-width: 760px) {
  .dev-page-header {
    gap:           var(--dev-space-2) var(--dev-space-3);
    margin-bottom: var(--dev-space-4);
  }

  .dev-page-header__title {
    min-height: 44px;
  }
}
</style>
