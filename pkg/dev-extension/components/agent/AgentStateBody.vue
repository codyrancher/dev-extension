<script>
// A conversation's body while the person's agent is not up (multi-user phase 3, P3.11; design review 3.2, 4.2, 3.4 and
// 10.1): starting, restarting, waiting for room, failed, waiting to restart, or a workspace on another cluster. Drawn in
// place of the terminal in the drawer's and the rail's tabs and in the phone's ConversationModal. `body` is
// agent-start.mjs's agentStartBody or agentStartDownstream; the face is a split button, full width at the foot on a
// phone with its caret as an action sheet.
import { UiActionSheet, UiEmptyState, UiSplitButton } from '../../ui';
import { NarrowMixin } from '../../design/narrow';

export default {
  name: 'AgentStateBody',

  components: { UiActionSheet, UiEmptyState, UiSplitButton },

  mixins: [NarrowMixin],

  props: {
    /** `{ state, icon, title, description, action, caret }`. */
    body: { type: Object, required: true },
    /** The press in flight: the face is busy ("Restarting…" for Restart now). */
    busy: { type: Boolean, default: false },
  },

  emits: ['pick'],

  data() {
    return { sheet: false };
  },

  computed: {
    caret() {
      return this.body.caret || [];
    },

    busyLabel() {
      return this.body.action?.id === 'restart' ? 'Restarting…' : this.body.action?.label;
    },
  },

  methods: {
    pick(id) {
      this.sheet = false;
      this.$emit('pick', id === this.body.action?.id ? this.body.action : this.caret.find((r) => r.id === id) || { id });
    },
  },
};
</script>

<template>
  <UiEmptyState
    fill
    :state="body.state === 'downstream' ? '' : body.state"
    :icon="body.icon || 'icon-info'"
    :title="body.title"
    :description="body.description"
    data-testid="agent-state-body"
    :data-agent-state="body.state"
  >
    <template
      v-if="body.action"
      #actions
    >
      <UiSplitButton
        :variant="body.action.variant || 'primary'"
        :options="[body.action]"
        :value="body.action.id"
        :label="busy ? busyLabel : body.action.label"
        :menu="caret"
        :busy="busy"
        :block="narrow"
        :more-sheet="narrow"
        :more-label="`More for ${ body.title }`"
        testid="agent-state-face"
        @pick="pick"
        @more="sheet = true"
      >
        {{ busy ? busyLabel : body.action.label }}
      </UiSplitButton>
      <UiActionSheet
        v-if="sheet && caret.length"
        :title="body.title"
        :items="caret"
        @pick="pick"
        @close="sheet = false"
      />
    </template>
  </UiEmptyState>
</template>
