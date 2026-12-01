<script>
// One notice in a short list of things that are wrong or new (the designer's notifications-v2.md): a 16px severity
// icon, one sentence, and under it at most one action and "Dismiss", both words, never an icon that could be read as
// the list's own close. Three distinct type steps so nothing blends: the sentence 14/400 body color, the action
// 13/600 accent, Dismiss 13/400 muted. On a phone the sentence is 15/22 and both words are 44px targets.
//
// The sentence is clamped to two lines with the whole of it in `title`, unless `wrap` asks for all of it. `label` is said before it to a screen reader
// only (its severity), and `description` after it (when it began); neither is drawn. `unread` puts the accent dot on
// the icon's corner and says "New".
let ids = 0;

export default {
  name: 'UiNoticeRow',

  props: {
    /** `li` inside a UiList, `div` anywhere else. */
    as: {
      type:      String,
      default:   'li',
      validator: (v) => ['li', 'div'].includes(v),
    },

    /** A Rancher icon class; empty keeps the column so every sentence starts at one x. */
    icon: {
      type:    String,
      default: '',
    },

    tone: {
      type:      String,
      default:   'muted',
      validator: (v) => ['error', 'attention', 'muted', 'done'].includes(v),
    },

    message: {
      type:    String,
      default: '',
    },

    /** The sentence in the muted color: an empty state's "Nothing new." */
    quietMessage: {
      type:    Boolean,
      default: false,
    },

    /** The whole sentence, wrapped, rather than two lines: one whose last sentence is the fix (Dev's version item). */
    wrap: {
      type:    Boolean,
      default: false,
    },

    /** Said before the sentence, not drawn: its severity. */
    label: {
      type:    String,
      default: '',
    },

    /** Said after it, not drawn: when it began. */
    description: {
      type:    String,
      default: '',
    },

    unread: {
      type:    Boolean,
      default: false,
    },

    /** The one action, a verb; empty for none. */
    action: {
      type:    String,
      default: '',
    },

    /** The action in Dismiss's muted style: a list's own footer ("Show dismissed (3)"). */
    quietAction: {
      type:    Boolean,
      default: false,
    },

    /** The action opens or closes something under the sentence: its aria-expanded. Null when it does not. */
    actionExpanded: {
      type:    Boolean,
      default: null,
    },

    busy: {
      type:    Boolean,
      default: false,
    },

    done: {
      type:    Boolean,
      default: false,
    },

    /** The dismiss word; empty for none. */
    dismiss: {
      type:    String,
      default: '',
    },

    /** Test ids for the two words. */
    actionTestid: {
      type:    String,
      default: '',
    },

    dismissTestid: {
      type:    String,
      default: '',
    },
  },

  emits: ['action', 'dismiss'],

  data() {
    return { uid: ++ids };
  },

  computed: {
    descriptionId() {
      return this.description ? `ui-notice-row-desc-${ this.uid }` : undefined;
    },
  },
};
</script>

<template>
  <component
    :is="as"
    class="ui-notice-row"
    :class="`ui-notice-row--tone-${ tone }`"
    :aria-describedby="descriptionId"
  >
    <span
      class="ui-notice-row__icon"
      :class="{ 'ui-notice-row__icon--unread': unread }"
    >
      <i
        v-if="icon"
        :class="`icon ${ icon }`"
        aria-hidden="true"
      />
    </span>
    <span class="ui-notice-row__body">
      <span
        v-if="message"
        class="ui-notice-row__message"
        :class="{ 'ui-notice-row__message--quiet': quietMessage, 'ui-notice-row__message--wrap': wrap }"
        v-clean-tooltip="message || undefined"
      ><span
        v-if="label || unread"
        class="ui-notice-row__unseen"
      >{{ [unread ? 'New' : '', label].filter(Boolean).join(', ') }}: </span>{{ message }}</span>
      <slot />
      <span
        v-if="action || dismiss"
        class="ui-notice-row__actions"
      >
        <button
          v-if="action"
          type="button"
          class="ui-notice-row__action"
          :class="{ 'ui-notice-row__action--quiet': quietAction }"
          :disabled="busy"
          :aria-busy="busy ? 'true' : undefined"
          :aria-expanded="actionExpanded === null ? undefined : (actionExpanded ? 'true' : 'false')"
          :data-testid="actionTestid || undefined"
          @click="$emit('action', $event)"
        >
          <i
            v-if="busy || done"
            class="icon"
            :class="busy ? 'icon-spinner icon-spin' : 'icon-checkmark'"
            aria-hidden="true"
          />
          {{ done && !busy ? 'Done' : action }}
        </button>
        <button
          v-if="dismiss"
          type="button"
          class="ui-notice-row__dismiss"
          :aria-label="message ? `${ dismiss }: ${ message }` : undefined"
          :data-testid="dismissTestid || undefined"
          @click="$emit('dismiss', $event)"
        >
          {{ dismiss }}
        </button>
      </span>
    </span>
    <span
      v-if="description"
      :id="descriptionId"
      hidden
    >{{ description }}</span>
  </component>
</template>

<style lang="scss" scoped>
.ui-notice-row {
  position:              relative;
  display:               grid;
  grid-template-columns: 16px minmax(0, 1fr);
  column-gap:            var(--dev-space-4);
  align-items:           start;
  padding:               var(--dev-space-4) var(--dev-card-pad);
  list-style:            none;

  // Between notices: a hairline from the sentence's x to the right edge.
  & + &::before {
    content:    '';
    position:   absolute;
    top:        0;
    right:      0;
    left:       calc(var(--dev-card-pad) + 16px + var(--dev-space-4));
    border-top: 1px solid var(--border);
  }
}

.ui-notice-row__icon {
  position:    relative;
  display:     flex;
  align-items: center;
  height:      var(--dev-font-base-lh);
  font-size:   16px;

  .icon { margin: 0; font-size: 16px; }

  // Unseen: the accent dot on the icon's top-right corner (the cue that is not only color).
  &--unread::after {
    content:       '';
    position:      absolute;
    top:           0;
    right:         -3px;
    width:         6px;
    height:        6px;
    border-radius: 50%;
    background:    var(--dev-accent);
  }
}

.ui-notice-row--tone-error .ui-notice-row__icon { color: var(--status-error); }
.ui-notice-row--tone-attention .ui-notice-row__icon { color: var(--status-attention); }
.ui-notice-row--tone-muted .ui-notice-row__icon { color: var(--muted); }
.ui-notice-row--tone-done .ui-notice-row__icon { color: var(--status-done); }

.ui-notice-row__body {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-3);
  min-width:      0;
}

.ui-notice-row__message {
  display:            -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow:           hidden;
  color:              var(--body-text);
  font-size:          var(--dev-font-base);
  line-height:        var(--dev-font-base-lh);
  font-weight:        400;
  overflow-wrap:      anywhere;

  &--quiet { color: var(--muted); }
  &--wrap { display: block; -webkit-line-clamp: unset; overflow: visible; }
}

.ui-notice-row__unseen {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}

.ui-notice-row__actions {
  display:     flex;
  align-items: center;
  flex-wrap:   wrap;
  gap:         0 var(--dev-card-pad);
}

.ui-notice-row__action,
.ui-notice-row__dismiss {
  display:     inline-flex;
  align-items: center;
  gap:         var(--dev-space-2);
  min-height:  24px;
  margin:      0;
  padding:     0;
  border:      0;
  background:  transparent;
  box-shadow:  none;
  font-family: inherit;
  font-size:   var(--dev-font-md);
  line-height: var(--dev-font-md-lh);
  cursor:      pointer;

  &:hover:not(:disabled) { text-decoration: underline; }

  &:focus-visible {
    outline:        var(--dev-focus-ring);
    outline-offset: var(--dev-focus-offset);
    border-radius:  var(--dev-r-xs);
  }

  &:disabled { cursor: default; }

  .icon { margin: 0; font-size: var(--dev-font-sm); }
}

.ui-notice-row__action {
  color:       var(--dev-accent);
  font-weight: 600;

  &--quiet {
    color:       var(--muted);
    font-weight: 400;
  }
}

.ui-notice-row__dismiss {
  color:       var(--muted);
  font-weight: 400;
}

// A phone: a roomier row, a larger sentence and both words as 44px targets.
@media (max-width: 760px) {
  .ui-notice-row {
    padding: var(--dev-card-pad);

    & + &::before { left: calc(var(--dev-card-pad) + 16px + var(--dev-space-4)); }
  }

  .ui-notice-row__icon { height: var(--dev-font-xl-lh); }

  .ui-notice-row__message {
    font-size:   var(--dev-font-lg);
    line-height: var(--dev-font-xl-lh);
  }

  .ui-notice-row__actions { gap: 0 var(--dev-space-5); }

  .ui-notice-row__action,
  .ui-notice-row__dismiss { min-height: 44px; }
}
</style>
