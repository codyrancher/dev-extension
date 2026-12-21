<script>
// The shell's notice after a machine removal that could not end some of its chats (machine-notice.mjs): dev-api's
// sentence as it is, Try again, and a close. It stays until one of the two is pressed (or another toast takes its
// place: one at a time), since nothing else on any page says those chats are left, and Try again is the only way to
// end them.
import { Row, UiButton, UiIconButton, UiToast } from '../../ui';
import { closeMachineNotice, machineNotice, retryMachineNotice } from '../../machine-notice.mjs';
import { endAgentSession } from '../../agent';

export default {
  name: 'MachineNotice',

  components: {
    Row, UiButton, UiIconButton, UiToast,
  },

  data() {
    return { machineNotice };
  },

  methods: {
    retry() {
      return retryMachineNotice(endAgentSession);
    },

    close() {
      closeMachineNotice();
    },
  },
};
</script>

<template>
  <UiToast
    v-if="machineNotice.toast"
    :key="machineNotice.toast.id"
    :duration="0"
    data-testid="dev-machine-notice"
    @close="close"
  >
    {{ machineNotice.toast.said }}
    <template #action>
      <Row
        gap="2"
        align="center"
      >
        <UiButton
          variant="link"
          size="small"
          data-testid="dev-machine-notice-retry"
          @click="retry"
        >
          Try again
        </UiButton>
        <UiIconButton
          icon="icon-close"
          size="sm"
          aria-label="Dismiss"
          data-testid="dev-machine-notice-close"
          @click="close"
        />
      </Row>
    </template>
  </UiToast>
</template>
