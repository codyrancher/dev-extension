<script>
// The one confirmation of the update road (onboarding P5, the design's 1.1, sign-off deviation 1): shown only after a
// press, and only when the update restarts the agent while conversations are running (or their number cannot be
// read). Its face is the danger variant and names the count; Not now changes nothing.
import { Row, UiModal, UiText } from '../../ui';
import SetupAction from '../setup/SetupAction.vue';

export default {
  name: 'StopConversationsSheet',

  components: { Row, UiModal, UiText, SetupAction },

  props: {
    version: { type: String, required: true },
    /** Running conversations, or null when they could not be counted. */
    count: { type: Number, default: null },
    busy: { type: Boolean, default: false },
  },

  emits: ['close', 'pick'],

  computed: {
    title() {
      if (this.count === null) {
        return `Update to ${ this.version } and stop running conversations?`;
      }

      return `Update to ${ this.version } and stop ${ this.count === 1 ? '1 conversation' : `${ this.count } conversations` }?`;
    },

    body() {
      if (this.count === null) {
        return 'This update restarts the agent. Any conversations running now will stop; each can be resumed from its workspace afterwards.';
      }

      return `This update restarts the agent. ${ this.count === 1 ? 'The 1 conversation running now will stop; it can be resumed from its workspace afterwards.' : `The ${ this.count } conversations running now will stop; each can be resumed from its workspace afterwards.` }`;
    },
  },
};
</script>

<template>
  <UiModal
    :title="title"
    width="sm"
    data-testid="stop-conversations-sheet"
    @close="$emit('close')"
  >
    <UiText as="p">
      {{ body }}
    </UiText>
    <template #footer>
      <Row
        justify="end"
        fill
      >
        <SetupAction
          :face="{ id: 'update', label: 'Update and stop them' }"
          :menu="[{ id: 'not-now', label: 'Not now' }]"
          variant="danger"
          :busy="busy"
          :about="`Updating to ${ version }`"
          testid="stop-conversations-face"
          @pick="(id) => $emit('pick', id)"
        />
      </Row>
    </template>
  </UiModal>
</template>
