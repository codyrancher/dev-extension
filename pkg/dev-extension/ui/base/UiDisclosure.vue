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
      { 'ui-disclosure--bordered': bordered, 'ui-disclosure--open': open },
    ]"
  >
    <button
      type="button"
      class="ui-disclosure__head"
      :aria-expanded="open ? 'true' : 'false'"
      @click="onToggle"
    >
      <span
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
    min-height:    0;
    margin:        0;
    padding:       2px var(--dev-space-1);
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

  &__chev {
    flex:      0 0 auto;
    font-size: 9px;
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
