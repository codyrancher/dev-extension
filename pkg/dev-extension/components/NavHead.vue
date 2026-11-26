<script>
// The heading on a section of the nav: a glyph, the section's name, and the control that makes
// another one of whatever is in it - or, with `hint`, an info glyph for the card that says how to
// ask the agent for one, which is what the nav's Workspaces and Ranchers headings have now.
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
import {
  UiIcon, UiIconButton, UiLink, UiNavItem, UiSplitButton, UiText,
} from '../ui';

const TONE_MAP = {
  warning: 'attention',
  error:   'error',
  success: 'done',
  info:    'accent',
  muted:   'muted',
};

export default {
  name: 'NavHead',

  components: {
    BrandImage, UiIcon, UiIconButton, UiLink, UiNavItem, UiSplitButton, UiText,
  },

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
    /**
     * The heading shows a card on hover or focus (the caller's HoverCard): it lights under the
     * pointer and ends in an info glyph, so it reads as something to point at.
     */
    hint: {
      type:    Boolean,
      default: false,
    },
    /** That card is up: the heading stays lit, so the card is plainly this heading's. */
    open: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['create'],

  computed: {
    headTone() {
      return TONE_MAP[this.tone] || 'default';
    },
  },
};
</script>

<template>
  <UiNavItem
    as="div"
    compact
    :hint="hint"
    :current="open"
  >
    <template
      v-if="logo || icon"
      #glyph
    >
      <BrandImage
        v-if="logo"
        :file-name="logo"
      />
      <UiIcon
        v-else-if="icon"
        :name="icon"
        size="sm"
        tone="accent"
      />
    </template>
    <template #name>
      <UiText
        size="xs"
        weight="semibold"
        :tone="headTone"
        uppercase
        truncate
      >
        {{ label }}
      </UiText>
    </template>
    <template
      v-if="$slots.default || createLabel || hint"
      #trail
    >
      <slot />
      <UiIcon
        v-if="hint"
        name="icon-info"
        size="sm"
        :tone="open ? 'accent' : 'muted'"
      />
      <UiSplitButton
        v-if="createLabel && createOptions.length"
        :label="createLabel"
        :value="createValue"
        :options="createOptions"
        @pick="$emit('create', $event)"
      >
        <UiIcon
          name="icon-plus"
          size="xs"
        />
      </UiSplitButton>
      <UiLink
        v-else-if="createLabel && createTo"
        :to="createTo"
        :title="createLabel"
        :aria-label="createLabel"
      >
        <UiIcon
          name="icon-plus"
          size="sm"
        />
      </UiLink>
      <UiIconButton
        v-else-if="createLabel"
        icon="icon-plus"
        size="sm"
        :aria-label="createLabel"
        @click="$emit('create')"
      />
    </template>
  </UiNavItem>
</template>
