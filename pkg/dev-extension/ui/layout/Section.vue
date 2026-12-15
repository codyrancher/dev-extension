<script>
// A heading and what it heads: the one way a part of a page gets a title.
//
// There were about twenty, each an h3, an h4 or a span with a class of its own, at anything from
// 10px to 18px. Some had a muted count beside them, some a chevron that opened them, some were
// drawn in a box, and the small uppercase ones were five different letter-spacings of the same
// idea. The choices are props here, so the only headings there are the ones on this list:
//
//   variant  `title`, or `label` for the small uppercase caption over a group of fields
//   boxed    drawn in a Card, which is what the boxes with a title row were
//   collapsible, to, go
//            the head is the control: it opens the body, goes to a route, or says `go` for a
//            way somewhere that is not a route (a dialog). Its role, focus and keys are here,
//            once, rather than on every card that folds.
//   inline   the caption is a column on the left and the things are a row beside it - the
//            workspace page's strips. On a phone the caption goes over them instead.
//
// The head is a div and never a <header>: Rancher styles every bare HEADER as a 48px grid
// (shell assets/styles/global/_layout.scss), which is how two of the old boxes came to be 48px
// tall at the top for no reason anybody chose.
import Card from './Card.vue';
import { NarrowMixin } from '../../design/narrow';
import { SPACE, spaceVar } from '../tokens';

const step = (value) => value === null || SPACE.includes(Number(value));

/** Ids for the descriptions, unique on the page. */
let sectionSeq = 0;

export default {
  name: 'Section',

  components: { Card },

  mixins: [NarrowMixin],

  props: {
    title: {
      type:    String,
      default: '',
    },

    /** An icon class beside the title, `icon-gear`. */
    icon: {
      type:    String,
      default: '',
    },

    /** A count after the title, quieter than it: it is a number about the section, not its name. */
    count: {
      type:    [Number, String],
      default: null,
    },

    /** One muted line under the title: what is in it, said without opening it. */
    meta: {
      type:    String,
      default: '',
    },

    /** h2, h3 or h4, for the outline. The size goes with it. */
    level: {
      type:      [Number, String],
      default:   3,
      validator: (value) => [2, 3, 4].includes(Number(value)),
    },

    variant: {
      type:      String,
      default:   'title',
      validator: (value) => ['title', 'label'].includes(value),
    },

    boxed: {
      type:    Boolean,
      default: false,
    },

    /** The box's surface, when boxed. See Card. */
    tone: {
      type:    String,
      default: 'plain',
    },

    /**
     * The box's inset, when boxed. A section is a block of a page and gets room; an inline one
     * is a line tall and gets a step less.
     */
    pad: {
      type:      [String, Number],
      default:   null,
      validator: step,
    },

    collapsible: {
      type:    Boolean,
      default: false,
    },

    /** Whether a collapsible section is open, for `v-model:open`. Left out, it keeps its own. */
    open: {
      type:    Boolean,
      default: null,
    },

    /** The whole head is a link to this route. */
    to: {
      type:    [String, Object],
      default: null,
    },

    /** The whole head is a press that emits `go`, for a way somewhere that is not a route. */
    go: {
      type:    Boolean,
      default: false,
    },

    inline: {
      type:    Boolean,
      default: false,
    },

    /** The gap between the head and each thing under it, a step on the space scale. */
    gap: {
      type:      [String, Number],
      default:   null,
      validator: step,
    },

    /** A test id for the head, which is the control when the section folds or goes somewhere. */
    headTestid: {
      type:    String,
      default: '',
    },

    /**
     * What the section is, in one sentence: the head's hover text and its accessible description, never drawn, so a
     * full page gains no line (onboarding P4, R11).
     */
    description: {
      type:    String,
      default: '',
    },

    /** Where the `#actions` slot sits on phone (`<= 760px`): `'head'` (default) or `'foot'` (full-width at bottom, G5). */
    phoneActions: {
      type:      String,
      default:   'head',
      validator: (v) => ['head', 'foot'].includes(v),
    },
  },

  emits: ['update:open', 'go'],

  data() {
    sectionSeq += 1;

    return { openHere: false, descriptionId: `dev-section-description-${ sectionSeq }` };
  },

  computed: {
    shown() {
      return this.open === null ? this.openHere : this.open;
    },

    /** Whether the body is drawn: always, unless the section folds and is shut. */
    body() {
      return !this.collapsible || this.shown;
    },

    actionsAtFoot() {
      return this.phoneActions === 'foot' && this.narrow;
    },

    pressable() {
      return this.collapsible || this.go;
    },

    heading() {
      return `h${ Number(this.level) }`;
    },

    gapStep() {
      return this.gap ?? (this.inline ? 5 : 4);
    },

    padStep() {
      return this.pad ?? (this.inline ? 4 : null);
    },

    root() {
      return this.boxed ? Card : 'div';
    },

    rootProps() {
      return this.boxed ? { pad: this.padStep, gap: this.gapStep, tone: this.tone } : {};
    },

    // A box draws its own gap; the head of one that is a control reaches out by its inset.
    rootStyle() {
      return this.boxed
        ? { '--dev-section-pad': this.padStep === null ? 'var(--dev-card-pad)' : spaceVar(this.padStep) }
        : { gap: spaceVar(this.gapStep) };
    },
  },

  methods: {
    press() {
      if (this.collapsible) {
        this.openHere = !this.shown;
        this.$emit('update:open', !this.shown);
      } else if (this.go) {
        this.$emit('go');
      }
    },

    // A press in the actions is that control's, not the head's.
    onClick(event) {
      if (this.pressable && !this.$refs.actions?.contains(event.target)) {
        this.press();
      }
    },

    // Only a key on the head itself: Enter on a button in the actions is that button's.
    onKey(event) {
      if (this.pressable && event.target === event.currentTarget) {
        event.preventDefault();
        this.press();
      }
    },
  },
};
</script>

<template>
  <component
    :is="root"
    v-bind="rootProps"
    class="dev-section"
    :class="[`dev-section--${ variant }`, { 'dev-section--inline': inline, 'dev-section--boxed': boxed, 'dev-section--phone-actions-foot': phoneActions === 'foot' }]"
    :style="rootStyle"
  >
    <component
      :is="to ? 'router-link' : 'div'"
      class="dev-section__head"
      :class="{
        'dev-section__head--press': pressable || to,
        'dev-section__head--open': pressable && body,
      }"
      :to="to || undefined"
      :role="pressable ? 'button' : undefined"
      :tabindex="pressable ? 0 : undefined"
      :aria-expanded="collapsible ? String(shown) : undefined"
      :data-testid="headTestid || undefined"
      v-clean-tooltip="description || undefined"
      :aria-describedby="description ? descriptionId : undefined"
      @click="onClick"
      @keydown.enter="onKey"
      @keydown.space="onKey"
    >
      <i
        v-if="icon"
        class="icon dev-section__icon"
        :class="icon"
      />
      <div class="dev-section__titles">
        <div class="dev-section__line">
          <component
            :is="heading"
            class="dev-section__title"
          >
            <slot name="title">
              {{ title }}
            </slot>
          </component>
          <span
            v-if="count !== null && count !== undefined"
            class="dev-section__count"
          >{{ count }}</span>
          <slot name="badges" />
          <span
            v-if="description"
            :id="descriptionId"
            class="dev-section__description"
          >{{ description }}</span>
        </div>
        <p
          v-if="meta || $slots.meta"
          class="dev-section__meta"
        >
          <slot name="meta">
            {{ meta }}
          </slot>
        </p>
      </div>
      <!-- Its own controls, which are not the head's press. -->
      <div
        v-if="$slots.actions && !actionsAtFoot"
        ref="actions"
        class="dev-section__actions"
      >
        <slot name="actions" />
      </div>
      <i
        v-if="collapsible"
        class="icon dev-section__chevron"
        :class="shown ? 'icon-chevron-up' : 'icon-chevron-down'"
      />
      <i
        v-else-if="to || go"
        class="icon icon-chevron-right dev-section__chevron"
      />
    </component>

    <slot v-if="body" />

    <div
      v-if="$slots.actions && actionsAtFoot && body"
      ref="actions"
      class="dev-section__foot-actions"
    >
      <slot name="actions" />
    </div>
  </component>
</template>

<style lang="scss" scoped>
// Read by assistive technology as the head's description; the hover text says it to everyone else.
.dev-section__description {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}

.dev-section {
  display:        flex;
  flex-direction: column;
  min-width:      0;
}

.dev-section__head {
  display:     flex;
  align-items: center;
  gap:         var(--dev-space-3);
  min-width:   0;
  color:       inherit;

  &--press {
    margin:          calc(-1 * var(--dev-space-3));
    padding:         var(--dev-space-3);
    border-radius:   var(--r-sm);
    cursor:          pointer;
    text-decoration: none;

    &:hover { background: var(--nav-hover, var(--accent-btn)); }

    // Dev's one ring (design/tokens.css): Rancher's `--outline` is 2.9:1 on dark's page.
    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: -2px;
    }
  }
}

// In a box, the head that is a control is the whole top of the box rather than a patch inside
// it, so the press reaches the box's edges - and when there is nothing under it, it is the box.
.dev-section--boxed > .dev-section__head--press {
  margin:        calc(-1 * var(--dev-section-pad));
  padding:       var(--dev-section-pad);
  border-radius: calc(var(--r-md) - 1px);

  &.dev-section__head--open {
    margin-bottom:              0;
    padding-bottom:             var(--dev-space-3);
    border-bottom-left-radius:  0;
    border-bottom-right-radius: 0;
  }
}

.dev-section__icon {
  flex:        0 0 auto;
  color:       var(--dev-accent);
  font-size:   20px;
  line-height: 1;
}

.dev-section__titles {
  flex:      1 1 auto;
  min-width: 0;
}

.dev-section__line {
  display:     flex;
  align-items: baseline;
  flex-wrap:   wrap;
  gap:         var(--dev-space-1) var(--dev-space-3);
  min-width:   0;
}

.dev-section__title {
  margin:      0;
  min-width:   0;
  font-weight: 600;
  line-height: 1.3;
}

h2.dev-section__title { font-size: 18px; }
h3.dev-section__title { font-size: 15px; }
h4.dev-section__title { font-size: 13px; }

.dev-section__count {
  color:       var(--muted);
  font-size:   12px;
  font-weight: 400;
}

.dev-section__meta {
  max-width: 74ch;
  margin:    var(--dev-space-1) 0 0;
  color:     var(--muted);
  font-size: 12px;
}

.dev-section__actions {
  display:     flex;
  flex:        0 0 auto;
  align-items: center;
  gap:         var(--dev-space-3);
  margin-left: auto;
}

.dev-section__chevron {
  flex:      0 0 auto;
  color:     var(--muted);
  font-size: 16px;
}

// The caption over a group: small, spaced capitals in the muted colour, whatever its level.
.dev-section--label .dev-section__title {
  color:          var(--muted);
  font-size:      11px;
  font-weight:    700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

// Two classes, to outrank Card's own `flex-direction` whichever stylesheet lands last.
.dev-section.dev-section--inline {
  flex-direction: row;
  align-items:    center;

  > .dev-section__head {
    flex: 0 0 96px;
  }
}

@media (max-width: 760px) {
  .dev-section__head {
    flex-wrap: wrap;
    gap:       var(--dev-space-2) var(--dev-space-3);
  }

  .dev-section__actions { flex-wrap: wrap; }

  .dev-section.dev-section--inline {
    flex-direction: column;
    align-items:    stretch;
    gap:            var(--dev-space-3) !important;

    > .dev-section__head { flex: none; }
  }

  .dev-section--phone-actions-foot .dev-section__foot-actions {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-2);
    width:          100%;
    margin-top:     var(--dev-space-3);

    > * {
      width: 100%;
    }
  }
}
</style>
