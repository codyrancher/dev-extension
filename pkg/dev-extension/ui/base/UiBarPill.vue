<script>
// A state the person turned on, said in the Dev bar as a pill that opens where it is turned off: interrupt duty's
// "On interrupt duty" (the designer's nextup-mobile.md, section 9). Accent ink on an accent wash, the product's "this
// is on" language, not a status hue. The pill is 28px tall inside a 44px target. On a phone it is the icon alone in a
// 44px square, with `label` kept, unseen, as its name; with a `shortLabel` a phone shows that instead, and only under
// 360px the icon alone. `hint` describes what pressing it does.
let hints = 0;

export default {
  name: 'UiBarPill',

  inheritAttrs: false,

  props: {
    /** The icon before the label, a Rancher icon class. */
    icon: {
      type:    String,
      default: '',
    },

    /** What the pill says on a desktop, and its name when it shows only the icon. */
    label: {
      type:     String,
      required: true,
    },

    /** What it says on a phone; the label when empty. */
    shortLabel: {
      type:    String,
      default: '',
    },

    /** Said after the name: what pressing it does. */
    hint: {
      type:    String,
      default: '',
    },

    /** Semantic tone: '' (accent/on), 'error', 'attention', or 'idle'. */
    tone: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'error', 'attention', 'idle'].includes(v),
    },

    /** Gently pulse until acknowledged; steady under prefers-reduced-motion. */
    pulse: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['click'],

  data() {
    return { hintId: `ui-bar-pill-hint-${ ++hints }` };
  },

  methods: {
    focus() {
      this.$refs.button?.focus?.();
    },
  },
};
</script>

<template>
  <button
    ref="button"
    type="button"
    class="ui-bar-pill"
    :class="[
      shortLabel ? 'ui-bar-pill--short' : 'ui-bar-pill--compact',
      tone ? `ui-bar-pill--tone-${ tone }` : '',
      { 'ui-bar-pill--pulse': pulse },
    ]"
    v-bind="$attrs"
    v-clean-tooltip="hint || undefined"
    :aria-describedby="hint ? hintId : undefined"
    @click="$emit('click', $event)"
  >
    <span class="ui-bar-pill__pill">
      <i
        v-if="icon"
        :class="`icon ${ icon }`"
        aria-hidden="true"
      />
      <span class="ui-bar-pill__label">{{ label }}</span>
      <span
        v-if="shortLabel"
        class="ui-bar-pill__short"
      >{{ shortLabel }}</span>
    </span>
    <!-- Out of the name (aria-hidden), and still the description: aria-describedby reads hidden text. -->
    <span
      v-if="hint"
      :id="hintId"
      class="ui-bar-pill__hint"
      aria-hidden="true"
    >{{ hint }}</span>
  </button>
</template>

<style lang="scss" scoped>
.ui-bar-pill {
  display:     inline-flex;
  align-items: center;
  flex:        0 0 auto;
  height:      44px;
  min-height:  0;
  padding:     8px 0;
  margin:      0;
  border:      none;
  background:  transparent;
  cursor:      pointer;

  &__pill {
    display:       inline-flex;
    align-items:   center;
    gap:           6px;
    height:        28px;
    padding:       0 10px;
    box-sizing:    border-box;
    border:        1px solid var(--dev-pill-on-border);
    border-radius: var(--r-pill);
    background:    var(--dev-pill-on-bg);
    color:         var(--dev-pill-on-ink);
    font-size:     var(--dev-font-md);
    line-height:   var(--dev-font-md-lh);
    font-weight:   600;
    white-space:   nowrap;
    transition:    border-color 0.12s ease;

    .icon { margin: 0; font-size: var(--dev-font-base); }
  }

  &:hover &__pill { border-color: var(--dev-pill-on-ink); }

  &--tone-error &__pill {
    border-color: var(--status-error);
    background:   color-mix(in srgb, var(--status-error) 12%, transparent);
    color:        var(--status-error);
  }

  &--tone-error:hover &__pill { border-color: var(--status-error); }

  &--tone-attention &__pill {
    border-color: var(--status-warn, var(--warning));
    background:   color-mix(in srgb, var(--status-warn, var(--warning)) 12%, transparent);
    color:        var(--status-warn, var(--warning));
  }

  &--tone-attention:hover &__pill { border-color: var(--status-warn, var(--warning)); }

  &--tone-idle &__pill {
    border-color: var(--border);
    background:   var(--box-bg);
    color:        var(--muted);
  }

  &--tone-idle:hover &__pill { border-color: var(--muted); }

  &--pulse &__pill {
    animation: dev-unseen 2.4s ease-in-out var(--dev-unseen-cycles);
  }

  @media (prefers-reduced-motion: reduce) {
    &--pulse &__pill { animation: none; }
  }

  &:focus-visible {
    outline: none;

    .ui-bar-pill__pill {
      outline:        2px solid var(--dev-pill-on-ink);
      outline-offset: 2px;
    }
  }

  &__short { display: none; }

  &__hint {
    position:    absolute;
    width:       1px;
    height:      1px;
    overflow:    hidden;
    clip:        rect(0 0 0 0);
    white-space: nowrap;
  }

  // Too narrow for words: the icon in a 44px square, and the long label kept, unseen, as the name.
  @mixin icon-only {
    width:           44px;
    justify-content: center;

    .ui-bar-pill__pill {
      width:           28px;
      padding:         0;
      justify-content: center;
    }

    .ui-bar-pill__short { display: none; }

    .ui-bar-pill__label {
      display:     inline;
      position:    absolute;
      width:       1px;
      height:      1px;
      overflow:    hidden;
      clip:        rect(0 0 0 0);
      white-space: nowrap;
    }
  }

  @media (max-width: 760px) {
    &--compact { @include icon-only; }
    &--short &__label { display: none; }
    &--short &__short { display: inline; }
  }

  @media (max-width: 359px) {
    &--short { @include icon-only; }
  }
}
</style>
