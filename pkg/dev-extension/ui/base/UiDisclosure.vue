<script>
// Compact, left-aligned disclosure row with chevron toggle and optional indented body.
// Replaces bulky form buttons for collapsible metadata, thoughts, and tool/command rows.
export default {
  name: 'UiDisclosure',

  props: {
    open: {
      type:    Boolean,
      default: false,
    },

    /** Optional left accent border on the disclosure container. */
    bordered: {
      type:    Boolean,
      default: false,
    },

    /** Indent the expanded content with a hairline left rule. */
    indented: {
      type:    Boolean,
      default: false,
    },

    tone: {
      type:      String,
      default:   'default',
      validator: (v) => ['default', 'accent', 'error'].includes(v),
    },
    /** On the left edge of the text around it, with a full-size chevron: a disclosure inside a block of text. */
    flush: {
      type:    Boolean,
      default: false,
    },
    /** A row of a list a decision is read from (a review thread, a changed file): a control's height, its text at 13/18. */
    row: {
      type:    Boolean,
      default: false,
    },
    /** A bordered disclosure box around its summary and expanded body (Settings → Connections' "Not connected yet (N)"). */
    boxed: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['toggle', 'update:open'],

  methods: {
    onToggle() {
      this.$emit('update:open', !this.open);
      this.$emit('toggle', !this.open);
    },
  },
};
</script>

<template>
  <div
    class="ui-disclosure"
    :class="[
      `ui-disclosure--tone-${ tone }`,
      { 'ui-disclosure--bordered': bordered, 'ui-disclosure--open': open, 'ui-disclosure--flush': flush, 'ui-disclosure--row': row, 'ui-disclosure--boxed': boxed },
    ]"
  >
    <button
      type="button"
      class="ui-disclosure__head"
      :aria-expanded="open ? 'true' : 'false'"
      @click="onToggle"
    >
      <i
        v-if="flush"
        class="icon ui-disclosure__icon"
        :class="open ? 'icon-chevron-down' : 'icon-chevron-right'"
        aria-hidden="true"
      />
      <span
        v-else
        class="ui-disclosure__chev"
        aria-hidden="true"
      >{{ open ? '▾' : '▸' }}</span>
      <span class="ui-disclosure__summary">
        <slot name="summary" />
      </span>
    </button>
    <div
      v-if="open"
      class="ui-disclosure__body"
      :class="{ 'ui-disclosure__body--indented': indented }"
    >
      <slot />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.ui-disclosure {
  flex:       0 0 auto;
  min-width:  0;
  width:      100%;
  font-size:  12px;
  line-height: 1.35;

  &--bordered {
    border-left:  2px solid var(--border);
    padding-left: var(--dev-space-2);
  }

  &--bordered#{&}--tone-accent { border-left-color: var(--dev-accent); }
  &--bordered#{&}--tone-error  { border-left-color: var(--status-error, var(--error)); }

  &__head {
    display:       flex;
    align-items:   baseline;
    gap:           var(--dev-space-2);
    width:         100%;
    min-width:     0;
    // A target at least a control row tall (WCAG 2.5.8): "▸ Thinking" and "▸ 3 commands" were 20.
    min-height:    var(--dev-control-row);
    margin:        0;
    // No left padding: the chevron starts on the text's own rail, not 2px inside it.
    padding:       2px var(--dev-space-1) 2px 0;
    border:        0;
    border-radius: var(--dev-r-xs);
    background:    transparent;
    color:         var(--muted);
    font-size:     12px;
    font-family:   inherit;
    line-height:   1.35;
    text-align:    left;
    box-shadow:    none;
    cursor:        pointer;

    &:hover {
      color:      var(--body-text);
      background: color-mix(in srgb, var(--body-text) 5%, transparent);
    }
  }

  &--flush &__head {
    align-items:  center;
    gap:          var(--dev-space-1);
    width:        auto;
    padding-left: 0;
    padding-right: 0;
    color:        var(--link);

    &:hover {
      background:      transparent;
      color:           var(--link);
      text-decoration: underline;
    }

    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: var(--dev-focus-offset);
    }
  }

  // `row`: 32px at least (44 on a phone), the body text's color and size, the chevron centered on the first line. Its
  // words wrap, left-aligned, rather than run under the edge: a folded row's "· Show" on a phone was off the screen.
  &--row &__head {
    align-items: flex-start;
    min-height:  32px;
    padding:     6px var(--dev-space-1);
    color:       var(--body-text);
    font-size:   var(--dev-font-md);
    line-height: var(--dev-font-md-lh);
    white-space: normal;
    text-align:  left;
  }

  &--row &__summary {
    flex-direction: column;
    align-items:    stretch;
    gap:            2px;
  }

  @media (max-width: 760px) {
    &--row &__head { min-height: 44px; }
  }

  &--boxed {
    border:        1px solid var(--dev-card-border, var(--border));
    border-radius: var(--dev-r-md);
  }

  &--boxed &__head {
    align-items: center;
    min-height:  44px;
    padding:     var(--dev-space-2) var(--dev-space-5);
    color:       var(--link);
    font-size:   var(--dev-font-md);
    font-weight: 500;
    line-height: var(--dev-font-md-lh);

    &:hover {
      color: var(--link);
    }
  }

  &--boxed &__chev {
    color: var(--link);
  }

  &--boxed &__body {
    margin-top: 0;
    padding:    0 var(--dev-space-5);
    border-top: 1px solid var(--dev-card-border, var(--border));
  }

  @media (max-width: 760px) {
    &--boxed &__head,
    &--boxed &__body {
      padding-left:  var(--dev-space-4);
      padding-right: var(--dev-space-4);
    }
  }

  &__icon {
    flex:      0 0 auto;
    font-size: var(--dev-font-sm);
  }

  &__chev {
    flex:      0 0 auto;
    font-size: 12px; /* the chevron at a readable size: 9px was below the type floor (desktop.md §7) */
    color:     var(--muted);
  }

  &__summary {
    display:     flex;
    align-items: baseline;
    gap:         var(--dev-space-2);
    flex:        1 1 auto;
    min-width:   0;
    overflow:    hidden;
  }

  // A phone's head is 44px tall (design/mobile.css): its words stand in the middle of it, with the chevron still on
  // their first line. `align-content` works only on a head that may wrap, and a basis of 0 keeps the words beside it.
  @media (max-width: 760px) {
    &__head    { flex-wrap: wrap; align-content: center; }
    &__summary { flex-basis: 0; }
  }

  &__body {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-1);
    min-width:      0;
    margin-top:     var(--dev-space-1);

    &--indented {
      margin-left:  var(--dev-space-1);
      padding-left: var(--dev-space-3);
      border-left:  1px solid var(--border);
    }
  }
}
</style>
