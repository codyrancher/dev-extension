<script>
// What changed (onboarding P5, the design's section 3): the releases between two versions, newest first, each with its
// summary and its announcement. Three forms: after an update ("What changed in Dev"), and before one, for an
// administrator (its face installs) or a member (its face copies a note). Opening it only reads.
import {
  Row, Stack, UiModal, UiText,
} from '../../ui';
import ReleaseList from './ReleaseList.vue';
import SetupAction from '../setup/SetupAction.vue';

export default {
  name: 'WhatChangedSheet',

  components: {
    Row, Stack, UiModal, UiText, ReleaseList, SetupAction,
  },

  props: {
    /** `after`, `before` (an administrator) or `member`. */
    form: { type: String, default: 'after' },
    from: { type: String, required: true },
    to: { type: String, required: true },
    releases: { type: Array, required: true },
    busy: { type: Boolean, default: false },
    done: { type: Boolean, default: false },
  },

  emits: ['close', 'pick'],

  computed: {
    title() {
      return this.form === 'after' ? 'What changed in Workbench' : `What Workbench ${ this.to } changes`;
    },

    sub() {
      const n = this.releases.length;

      return `${ this.from } to ${ this.to } · ${ n } release${ n === 1 ? '' : 's' }`;
    },

    face() {
      if (this.form === 'before') {
        return { id: 'update', label: `Update to ${ this.to }` };
      }
      if (this.form === 'member') {
        return { id: 'copy-available', label: 'Copy a note for your administrator' };
      }

      return { id: 'done', label: 'Done' };
    },

    menu() {
      if (this.form === 'before') {
        return [{ id: 'not-now', label: 'Not now' }];
      }

      return this.form === 'after' ? [{ id: 'history', label: 'Version history' }] : [];
    },
  },
};
</script>

<template>
  <UiModal
    :title="title"
    width="md"
    data-testid="what-changed-sheet"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="1">
        <UiText
          size="sm"
          tone="muted"
          data-testid="what-changed-sub"
        >
          {{ sub }}
        </UiText>
        <UiText
          v-if="form === 'member'"
          size="sm"
          tone="muted"
        >
          A Rancher administrator can install it.
        </UiText>
      </Stack>
      <ReleaseList
        :releases="releases"
        label="What changed"
      />
    </Stack>
    <template #footer>
      <Row
        justify="end"
        fill
      >
        <SetupAction
          bare
          :face="face"
          :menu="menu"
          :variant="form === 'before' ? 'primary' : 'secondary'"
          :busy="busy"
          :done="done"
          done-label="Copied"
          about="What changed"
          testid="what-changed-face"
          @pick="(id) => $emit('pick', id)"
        />
      </Row>
    </template>
  </UiModal>
</template>
