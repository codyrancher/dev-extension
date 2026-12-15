<script>
// The one action control of a setup or removal card (P2's design 0): a split button, right-aligned at the card's foot
// on a desktop, full width on a phone with its caret as an action sheet, and on both kept in view at the bottom of the
// screen while the card is taller than it (StickyBar): a cold reader who unfolded the object names pressed where the
// button had been. The face is the most likely action; every other one is a caret row. `hint` is the one quiet line left of it ("Setup is blocked by 1 check.").
import {
  Row, Spacer, Stack, StickyBar, UiActionSheet, UiSplitButton, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';

export default {
  name: 'SetupAction',

  components: {
    Row, Spacer, Stack, StickyBar, UiActionSheet, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** `{ id, label }`: what the face does. */
    face: { type: Object, required: true },
    /** The caret's rows: `{ id, label }` and `{ divider: true }`. */
    menu: { type: Array, default: () => [] },
    variant: { type: String, default: 'primary' },
    busy: { type: Boolean, default: false },
    done: { type: Boolean, default: false },
    doneLabel: { type: String, default: '' },
    testid: { type: String, default: '' },
    /** What the control is about, for its accessible name and the sheet's title. */
    about: { type: String, default: '' },
    hint: { type: String, default: '' },
    hintTone: { type: String, default: 'muted' },
    faceMin: { type: String, default: '' },
    /** The face asks to be pressed until it has been once (multi-user P2.13's Finish, design section 5). */
    pulse: { type: Boolean, default: false },
    /** The face is off until something is chosen; the caret still opens (Finish's chooser, design 2.1). */
    faceDisabled: { type: Boolean, default: false },
  },

  emits: ['pick'],

  data() {
    return { sheet: false };
  },

  computed: {
    rows() {
      return this.menu.filter((r) => r.id);
    },
  },

  methods: {
    pick(id) {
      this.sheet = false;
      this.$emit('pick', id);
    },
  },
};
</script>

<template>
  <StickyBar
    v-if="narrow"
    edge="bottom"
    tone="raised"
  >
    <Stack
      gap="2"
    >
      <UiText
        v-if="hint"
        size="sm"
        :tone="hintTone"
        data-testid="dev-setup-hint"
      >
        {{ hint }}
      </UiText>
      <UiSplitButton
        :variant="variant"
        block
        :more-sheet="true"
        :options="[face]"
        :value="face.id"
        :menu="menu"
        :label="about ? `${ face.label }: ${ about }` : face.label"
        :more-label="about ? `More for ${ about }` : 'More'"
        :busy="busy"
        :done="done"
        :done-label="doneLabel"
        :pulse="pulse"
        :face-disabled="faceDisabled"
        :testid="testid"
        @pick="pick"
        @more="sheet = true"
      >
        {{ face.label }}
      </UiSplitButton>
      <UiActionSheet
        v-if="sheet && rows.length"
        :title="about || face.label"
        :items="menu"
        @pick="pick"
        @close="sheet = false"
      />
    </Stack>
  </StickyBar>
  <StickyBar
    v-else
    edge="bottom"
    tone="raised"
  >
    <Row
      gap="3"
      align="center"
    >
      <UiText
        v-if="hint"
        size="sm"
        :tone="hintTone"
        data-testid="dev-setup-hint"
      >
        {{ hint }}
      </UiText>
      <Spacer />
      <UiSplitButton
        :variant="variant"
        :face-min="faceMin || (rows.length ? '136px' : '168px')"
        :options="[face]"
        :value="face.id"
        :menu="menu"
        :label="about ? `${ face.label }: ${ about }` : face.label"
        :more-label="about ? `More for ${ about }` : 'More'"
        :busy="busy"
        :done="done"
        :done-label="doneLabel"
        :pulse="pulse"
        :face-disabled="faceDisabled"
        :testid="testid"
        @pick="pick"
      >
        {{ face.label }}
      </UiSplitButton>
    </Row>
  </StickyBar>
</template>
