<script>
// Finish the update (multi-user phase 2, P2.13 part 3; design 2.1, design review R3-B1): what the one step does, what
// becomes whose, and the press, in every state of its two forms. finish-update.mjs has the words for each state and
// finish-update.ts the run; this draws them. × closes the sheet and a run goes on. The footer is the sheet footer
// ConnectSheet has (the designer's captures review, M1): one split button, full width on a phone with its caret as an
// action sheet; SetupAction is a card's foot, and its raised bar drew a box around the face here.
import {
  Row, Stack, UiActionSheet, UiFacts, UiField, UiLoading, UiModal, UiProgressBar, UiRadioGroup, UiSplitButton, UiStatusLine, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { finishUpdateSheet } from '../../finish-update.mjs';
import {
  finishRun, closeFinish, pressFinish, pressUndo, planFinish, pickFinishPerson,
} from '../../finish-update';

export default {
  name: 'FinishUpdateSheet',

  components: {
    Row, Stack, UiActionSheet, UiFacts, UiField, UiLoading, UiModal, UiProgressBar, UiRadioGroup, UiSplitButton, UiStatusLine, UiText,
  },

  mixins: [NarrowMixin],

  emits: ['go-back'],

  data() {
    return { moreSheet: false };
  },

  computed: {
    sheet() {
      return finishUpdateSheet(finishRun);
    },

    picked: {
      get() {
        return finishRun.picked;
      },
      set(value) {
        pickFinishPerson(value);
      },
    },
  },

  methods: {
    close() {
      closeFinish();
    },

    /** A phone's caret: the rows as an action sheet over the sheet. */
    onMore() {
      this.moreSheet = true;
    },

    pick(id) {
      this.moreSheet = false;
      if (finishRun.preview) {
        return;
      }
      if (id === 'finish') {
        pressFinish();
      } else if (id === 'plan') {
        planFinish();
      } else if (id === 'undo') {
        finishRun.state = 'undo';
      } else if (id === 'undo-confirmed') {
        pressUndo();
      } else if (id === 'go-back') {
        closeFinish();
        // From the Failed caret, or counts-differ's face on R2 (R2-F2).
        this.$emit('go-back', [this.sheet.face, ...this.sheet.caret].find((row) => row?.id === 'go-back'));
      } else if (id === 'close') {
        closeFinish();
      }
    },
  },
};
</script>

<template>
  <UiModal
    :title="sheet.title"
    width="md"
    data-testid="finish-sheet"
    @close="close"
  >
    <Stack gap="4">
      <template
        v-for="(block, i) in sheet.blocks"
        :key="i"
      >
        <UiLoading
          v-if="block.kind === 'loading'"
          :label="block.text"
          inline
          min-height="96px"
          data-testid="finish-loading"
        />
        <UiText
          v-else-if="block.kind === 'text'"
          as="p"
        >
          {{ block.text }}
        </UiText>
        <UiText
          v-else-if="block.kind === 'secondary'"
          as="p"
          tone="secondary"
        >
          {{ block.text }}
        </UiText>
        <UiText
          v-else-if="block.kind === 'heading'"
          as="p"
          weight="semibold"
        >
          {{ block.text }}
        </UiText>
        <UiText
          v-else-if="block.kind === 'muted'"
          as="p"
          size="sm"
          tone="muted"
          data-testid="finish-others"
        >
          {{ block.text }}
        </UiText>
        <UiFacts
          v-else-if="block.kind === 'facts'"
          :rows="block.rows"
          layout="tiles"
          data-testid="finish-tiles"
        />
        <UiProgressBar
          v-else-if="block.kind === 'progress'"
          :value="block.value"
          :max="block.max"
          tone="working"
          data-testid="finish-progress"
        />
        <UiField
          v-else-if="block.kind === 'chooser'"
          :label="block.label"
          :hint="block.hint"
        >
          <UiRadioGroup
            v-model="picked"
            :options="block.options"
            data-testid="finish-chooser"
          />
        </UiField>
        <UiStatusLine
          v-else-if="block.kind === 'status'"
          :state="block.state"
          :strong="!!block.strong"
          data-testid="finish-status"
        >
          {{ block.text }}
          <template
            v-if="block.fix"
            #fix
          >
            {{ block.fix }}
          </template>
        </UiStatusLine>
      </template>
    </Stack>
    <!-- No face, no footer: R2's counts-differ with nowhere to go back to has only × (R2-F2). -->
    <template
      v-if="sheet.face"
      #footer
    >
      <Row
        justify="end"
        fill
      >
        <UiSplitButton
          variant="primary"
          :options="[sheet.face]"
          :value="sheet.face.id"
          :menu="sheet.caret"
          :label="sheet.face.label"
          :busy="sheet.busy"
          :done="sheet.done"
          :done-label="sheet.doneLabel"
          :face-disabled="sheet.faceOff"
          :block="narrow"
          :more-sheet="narrow"
          :more-label="`More for ${ sheet.title }`"
          testid="finish-face"
          @pick="pick"
          @more="onMore"
        >
          {{ sheet.face.label }}
        </UiSplitButton>
      </Row>
    </template>

    <UiActionSheet
      v-if="moreSheet && sheet.caret.length"
      :title="sheet.title"
      :items="sheet.caret"
      @pick="pick"
      @close="moreSheet = false"
    />
  </UiModal>
</template>
