<script>
// The heading on a section of the nav: a glyph, the section's name, and the control that makes
// another one of whatever is in it.
//
// There were two of these - the workspace list drew its own, the Ranchers section drew another -
// and they disagreed about the things you notice side by side: the glyph's colour, whether the
// `+` had a border, and whether it was there at all before you moved the pointer over it. This
// is the Ranchers one, which is the one that reads better: the `+` is always visible, bordered,
// and in the same place in every section, so making a thing is never a matter of finding where
// the control hides.
//
// The rule above a section is not this component's: it depends on what the section sits under,
// not on what it is, so a section that needs one draws it itself.
import BrandImage from '@shell/components/BrandImage';
import SplitButton from './SplitButton.vue';

export default {
  name: 'NavHead',

  components: { BrandImage, SplitButton },

  props: {
    /** The section's name. Empty draws the row with only its glyph and its control. */
    label: {
      type:    String,
      default: '',
    },
    /** The glyph, from Rancher's icon font. */
    icon: {
      type:    String,
      default: '',
    },
    /** A brand image instead of a glyph, by file name. */
    logo: {
      type:    String,
      default: '',
    },
    /** A Rancher text tone for the label, for a section that is saying something. */
    tone: {
      type:    String,
      default: '',
    },
    /** What the create control says. No label, no control. */
    createLabel: {
      type:    String,
      default: '',
    },
    /** Where create goes, when it is somewhere rather than something. */
    createTo: {
      type:    [String, Object],
      default: null,
    },
    /**
     * Kinds of thing this section can make, as `[{ id, label, what }]`.
     *
     * With none, the control is the plain `+` it has always been. With some, it is a split
     * button: the press makes the usual kind and the caret offers the rest, and `create` is
     * emitted with the chosen id either way.
     */
    createOptions: {
      type:    Array,
      default: () => [],
    },
    /** Which option the plain press makes; the first when empty. */
    createValue: {
      type:    String,
      default: '',
    },
  },

  emits: ['create'],
};
</script>

<template>
  <div class="dev-nav-head">
    <BrandImage
      v-if="logo"
      class="dev-nav-head__glyph dev-nav-head__logo"
      :file-name="logo"
    />
    <i
      v-else-if="icon"
      class="dev-nav-head__glyph icon"
      :class="icon"
    />
    <span
      class="dev-nav-head__label"
      :class="tone ? `text-${ tone }` : ''"
    >{{ label }}</span>
    <!-- Anything the section wants between its name and its create control. -->
    <slot />
    <SplitButton
      v-if="createLabel && createOptions.length"
      class="dev-nav-head__split"
      main-class="dev-nav-head__add"
      :label="createLabel"
      :value="createValue"
      :options="createOptions"
      @pick="$emit('create', $event)"
    ><i class="icon icon-plus" /></SplitButton>
    <component
      :is="createTo ? 'router-link' : 'button'"
      v-else-if="createLabel"
      class="dev-nav-head__add"
      :to="createTo"
      :type="createTo ? null : 'button'"
      :title="createLabel"
      :aria-label="createLabel"
      @click="createTo ? null : $emit('create')"
    ><i class="icon icon-plus" /></component>
  </div>
</template>

<style lang="scss" scoped>
  .dev-nav-head {
    display:     flex;
    align-items: center;
    // The same row box as everything else in the column, and kept: in the sidebar's column a heading
    // could shrink to its 20px + button, which then touched the rule above it. See NavRow and
    // design/tokens.css.
    flex:        0 0 auto;
    height:      var(--dev-row);
    // The right side clear of the column's edge and of the list's scrollbar under it.
    padding:     0 var(--dev-nav-pad-r) 0 var(--dev-nav-pad-l);

    // Centered in the shared leading glyph rail so section icons share a centerline with status dots.
    &__glyph {
      display:         inline-flex;
      align-items:     center;
      justify-content: center;
      flex:            0 0 var(--dev-row-glyph);
      width:           var(--dev-row-glyph);
      margin-right:    var(--dev-nav-gap);
      color:           var(--dev-accent);
      font-size:       14px;
    }

    &__logo {
      height:     14px;
      object-fit: contain;
    }

    &__label {
      flex:            1 1 auto;
      min-width:       0;
      overflow:        hidden;
      color:           var(--body-text);
      font-size:       12px;
      font-weight:     600;
      letter-spacing:  0.05em;
      text-transform:  uppercase;
      text-overflow:   ellipsis;
      white-space:     nowrap;
      text-decoration: none;
    }

    // The split button's box: layout only, because `__add` below is 20px square and a wrapper
  // wearing that would have to hold two buttons in one button's width.
  &__split {
    flex:        0 0 auto;
    margin-left: var(--dev-space-3);

    // The caret matches the press beside it rather than the menu it opens.
    :deep(.split-btn__more) {
      height:        20px;
      border-color:  var(--border);
      border-radius: 0 var(--dev-r-ctl) var(--dev-r-ctl) 0;
    }

    :deep(.dev-nav-head__add) {
      margin-left: 0;
      border:      1px solid var(--border);
    }
  }

    // Borderless ghost icon button matching the other trailing actions in the nav (search/clear,
    // dismiss, rename) so the entire right rail reads as one quiet column of controls.
    &__add {
      flex:            0 0 var(--dev-nav-action);
      margin:          0 0 0 var(--dev-nav-gap);
      display:         inline-flex;
      align-items:     center;
      justify-content: center;
      box-sizing:      border-box;
      width:           var(--dev-nav-action);
      height:          var(--dev-nav-action);
      min-height:      0;
      padding:         0;
      border:          none;
      border-radius:   var(--dev-r-ctl);
      background:      transparent;
      color:           var(--muted);
      line-height:     1;
      text-decoration: none;
      cursor:          pointer;
      transition:      background 0.12s ease, color 0.12s ease;

      .icon {
        margin:      0;
        font-size:   13px;
        line-height: 1;
      }

      &:hover,
      &:focus-visible {
        color:           var(--dev-accent);
        background:      var(--nav-hover, var(--accent-btn));
        text-decoration: none;
      }
    }
  }
</style>
