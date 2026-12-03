<script>
/**
 * The opening of a story told inside the product (an explainer, a tour of how something works): a small
 * `eyebrow` above it, a `title` at the display size (26/32, 22/28 on a phone), the `lede` under it, and the
 * default slot under that for what proves the claim (a row of UiStats, a button). Drawn on a soft accent wash
 * with one faint glow at its top right, so it reads as the start of something rather than as a card in a list.
 * The title is a real heading at `headingLevel`, so the hero is where a screen reader's heading list starts.
 */
export default {
  name: 'UiHero',

  props: {
    /** A few words above the title, set small and uppercase in the accent (what kind of story this is). */
    eyebrow: {
      type:    String,
      default: '',
    },
    /** The claim, at the display size. */
    title: {
      type:     String,
      required: true,
    },
    /** One or two sentences that back the claim. */
    lede: {
      type:    String,
      default: '',
    },
    /** The title's heading level. */
    headingLevel: {
      type:    Number,
      default: 2,
    },
  },

  computed: {
    headingTag() {
      return `h${ Math.min(6, Math.max(1, this.headingLevel)) }`;
    },
  },
};
</script>

<template>
  <section class="ui-hero">
    <span
      v-if="eyebrow"
      class="ui-hero__eyebrow"
    >{{ eyebrow }}</span>
    <component
      :is="headingTag"
      class="ui-hero__title"
    >
      {{ title }}
    </component>
    <p
      v-if="lede"
      class="ui-hero__lede"
    >
      {{ lede }}
    </p>
    <div
      v-if="$slots.default"
      class="ui-hero__body"
    >
      <slot />
    </div>
  </section>
</template>

<style lang="scss" scoped>
.ui-hero {
  position:      relative;
  overflow:      hidden;
  box-sizing:    border-box;
  padding:       28px 28px 24px;
  border:        1px solid color-mix(in srgb, var(--dev-accent) 22%, transparent);
  border-radius: var(--dev-card-radius);
  background:    linear-gradient(
    135deg,
    color-mix(in srgb, var(--dev-accent) 14%, var(--body-bg)) 0%,
    color-mix(in srgb, var(--dev-accent) 4%, var(--body-bg)) 72%
  );
  isolation:     isolate;

  // The one glow: a circle of the accent fading out, behind the text and never under the pointer.
  &::after {
    position:       absolute;
    top:            -96px;
    right:          -72px;
    z-index:        -1;
    width:          280px;
    height:         280px;
    border-radius:  50%;
    background:     radial-gradient(circle, color-mix(in srgb, var(--dev-accent) 24%, transparent) 0%, transparent 70%);
    content:        '';
    pointer-events: none;
  }
}

:global(body.theme-dark) .ui-hero::after { opacity: 0.4; }

.ui-hero__eyebrow {
  display:        block;
  margin-bottom:  var(--dev-space-3);
  color:          var(--dev-accent);
  font-size:      var(--dev-font-xs);
  font-weight:    600;
  line-height:    var(--dev-font-xs-lh);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.ui-hero__title {
  max-width:   640px;
  margin:      0;
  color:       var(--body-text);
  font-size:   var(--dev-font-display, 26px);
  font-weight: 600;
  line-height: var(--dev-font-display-lh, 32px);
  text-wrap:   balance;
}

.ui-hero__lede {
  max-width:   620px;
  margin:      var(--dev-space-4) 0 0;
  color:       var(--dev-text-secondary, var(--muted));
  font-size:   var(--dev-font-base);
  line-height: var(--dev-font-base-lh);
  text-wrap:   pretty;
}

.ui-hero__body {
  margin-top: var(--dev-space-5);
}

@media (max-width: 760px) {
  .ui-hero { padding: 20px 16px 18px; }

  .ui-hero__title {
    font-size:   var(--dev-font-display-sm, 22px);
    line-height: var(--dev-font-display-sm-lh, 28px);
  }
}
</style>
