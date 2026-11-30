<script>
// One row of a list read for decisions: a kind's icon, a title, a place, its state badges, the latest words and an
// age, on one line whose columns line up from row to row, opened in place to its body. A row that goes somewhere
// else instead (`go`) has an arrow where the chevron is and no body. On a phone the line stacks: the title and the
// age, then the place and the badges, then the words.
import { HUES } from '../tokens';
import UiIcon from './UiIcon.vue';
import UiPath from '../code/UiPath.vue';

export default {
  name: 'UiFeedRow',

  components: { UiIcon, UiPath },

  props: {
    open: {
      type:    Boolean,
      default: false,
    },

    /** An icon font class, or `dev-agent`: the kind of row, in its `hue`. */
    icon: {
      type:    String,
      default: '',
    },

    hue: {
      type:      String,
      default:   '',
      validator: (v) => !v || HUES.includes(v),
    },

    title: {
      type:    String,
      default: '',
    },

    /** A file's path and line, drawn as a path that gives way from the front. */
    place: {
      type:    String,
      default: '',
    },

    /** The latest words said, flat. */
    words: {
      type:    String,
      default: '',
    },

    age: {
      type:    String,
      default: '',
    },

    /** The row a key or a link went to: the current row's ground and bar. */
    current: {
      type:    Boolean,
      default: false,
    },

    /** Pressing it goes somewhere else (`go` is emitted) rather than opening it. */
    go: {
      type:    Boolean,
      default: false,
    },

    /** The head's accessible name, when its columns alone would read badly. */
    label: {
      type:    String,
      default: '',
    },
  },

  emits: ['update:open', 'go'],

  methods: {
    press() {
      if (this.go) {
        this.$emit('go');
      } else {
        this.$emit('update:open', !this.open);
      }
    },
  },
};
</script>

<template>
  <div
    class="ui-feed-row"
    :class="{ 'ui-feed-row--open': open && !go, 'ui-feed-row--current': current }"
  >
    <button
      type="button"
      class="ui-feed-row__head"
      :aria-expanded="go ? undefined : (open ? 'true' : 'false')"
      :aria-label="label || undefined"
      @click="press"
    >
      <span
        class="ui-feed-row__chev"
        aria-hidden="true"
      >{{ go ? '→' : open ? '▾' : '▸' }}</span>
      <span class="ui-feed-row__icon">
        <UiIcon
          v-if="icon"
          :name="icon"
          :hue="hue"
          size="sm"
        />
      </span>
      <span class="ui-feed-row__title">{{ title }}</span>
      <span class="ui-feed-row__place">
        <UiPath
          v-if="place"
          :path="place"
          mono
          size="xs"
        />
      </span>
      <span class="ui-feed-row__badges"><slot name="badges" /></span>
      <span class="ui-feed-row__words">{{ words }}</span>
      <span class="ui-feed-row__age">{{ age }}</span>
    </button>
    <div
      v-if="open && !go"
      class="ui-feed-row__body"
    >
      <slot />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.ui-feed-row {
  min-width:     0;
  border:        1px solid transparent;
  border-radius: var(--dev-r-ctl);

  &--open {
    border-color: var(--border);
    background:   var(--dev-card-bg);
  }

  &__head {
    display:               grid;
    // Chevron, icon, title, place, badges, words, age: the same columns in every row of the list.
    grid-template-columns: 12px 16px minmax(0, 18rem) minmax(0, 12rem) minmax(0, 11rem) minmax(0, 1fr) 3.5rem;
    grid-template-areas:   'chev icon title place badges words age';
    align-items:           center;
    column-gap:            var(--dev-space-4);
    width:                 100%;
    min-width:             0;
    // A control row and then some (WCAG 2.5.8): rows read for a decision are pressed often.
    min-height:            40px;
    margin:                0;
    padding:               var(--dev-space-2) var(--dev-space-4);
    border:                0;
    border-radius:         var(--dev-r-ctl);
    background:            transparent;
    color:                 var(--body-text);
    font:                  inherit;
    font-size:             13px;
    line-height:           18px;
    text-align:            left;
    cursor:                pointer;

    &:hover {
      background: var(--dev-row-hover);
    }

    &:focus-visible {
      outline:        var(--dev-focus-ring);
      outline-offset: -2px;
    }
  }

  &--current > &__head {
    background: var(--dev-row-current);
    box-shadow: inset 3px 0 0 var(--dev-accent);
  }

  &__chev {
    grid-area: chev;
    color:     var(--muted);
  }

  &__icon {
    grid-area:   icon;
    display:     inline-flex;
    align-items: center;
  }

  &__title {
    grid-area:     title;
    min-width:     0;
    overflow:      hidden;
    font-weight:   600;
    white-space:   nowrap;
    text-overflow: ellipsis;
  }

  &__place {
    grid-area: place;
    min-width: 0;
    color:     var(--muted);
  }

  &__badges {
    grid-area:   badges;
    display:     flex;
    flex-wrap:   nowrap;
    align-items: center;
    gap:         var(--dev-space-2);
    min-width:   0;
    overflow:    hidden;
  }

  &__words {
    grid-area:     words;
    min-width:     0;
    overflow:      hidden;
    color:         var(--dev-text-secondary);
    white-space:   nowrap;
    text-overflow: ellipsis;
  }

  &__age {
    grid-area:  age;
    color:      var(--muted);
    font-size:  12px;
    text-align: right;
    white-space: nowrap;
  }

  &__body {
    // Under the title's column, so the body reads as the row's own.
    padding: var(--dev-space-2) var(--dev-space-4) var(--dev-space-5) calc(12px + 16px + 2 * var(--dev-space-4) + var(--dev-space-4));
  }

  @media (max-width: 760px) {
    &__head {
      grid-template-columns: 12px 16px minmax(0, 1fr) auto;
      // The title and the age, then the place beside the badges, then the words.
      grid-template-areas:
        'chev icon title  age'
        '.    .    place  badges'
        '.    .    words  words';
      row-gap:     var(--dev-space-1);
      min-height:  44px;
      padding:     var(--dev-space-3) var(--dev-space-3);
    }

    &__badges {
      justify-self: end;
    }

    &__words:empty {
      display: none;
    }

    &__body {
      padding: var(--dev-space-2) var(--dev-space-3) var(--dev-space-4);
    }
  }
}
</style>
