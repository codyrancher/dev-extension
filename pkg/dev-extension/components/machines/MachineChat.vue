<script>
// A chat tab on a machine (designs/machines/p1-plan.md, C2): PodTerminal's chat for an `m-` conversation, whose CLI runs
// on the machine through agents-api, or is Workbench's own working there, so it is the chat alone, with no Terminal
// face (spec C12). Above it, while the
// machine is not signed in, one line says so and that anything sent waits for it (C8), with the machine card's fix as
// its button when the sign-in needs the person (machine-workspace-page.mjs, machineChatNotice), which the page opens;
// signed in, that its CLI is not signed in on the machine, with a terminal there as its button (C3).
import PodTerminal from '../PodTerminal.vue';
import {
  Box, Row, Stack, UiButton, UiSpinner, UiText,
} from '../../ui';
import { machineChatNotice } from '../../machine-workspace-page.mjs';

export default {
  name: 'MachineChat',

  components: {
    Box, PodTerminal, Row, Stack, UiButton, UiSpinner, UiText,
  },

  props: {
    /** The chat as machineWorkspaceChats gives it: its `id`, the `cli` that holds it and whether that is Workbench's (`ours`). */
    chat: {
      type:     Object,
      required: true,
    },
    /** The machine as `GET /me/machine-workspaces/{name}` answers it: its name, state and detail. */
    machine: {
      type:    Object,
      default: null,
    },
  },

  /** `fix`: the line's button, by machinePageActions' ids (`key`, `password`, `compare`, `check`, `open`), or `terminal`. */
  emits: ['fix'],

  computed: {
    notice() {
      return machineChatNotice(this.machine, this.chat.cli || 'claude', this.chat.ours);
    },
  },
};
</script>

<template>
  <Stack
    fill
    gap="1"
  >
    <Box
      v-if="notice"
      pad="2"
      tone="surface"
      data-testid="machine-chat-notice"
    >
      <Row
        gap="2"
        align="center"
        wrap
      >
        <UiSpinner
          v-if="notice.spinner"
          size="sm"
          :tone="notice.tone"
        />
        <UiText
          size="sm"
          :tone="notice.tone"
          role="status"
        >
          {{ notice.text }}
        </UiText>
        <UiButton
          v-if="notice.button"
          variant="link"
          size="small"
          data-testid="machine-chat-notice-action"
          @click="$emit('fix', notice.action)"
        >
          {{ notice.button }}
        </UiButton>
      </Row>
    </Box>
    <PodTerminal
      :key="chat.id"
      :session="chat.id"
      :mode="chat.cli || ''"
    />
  </Stack>
</template>
