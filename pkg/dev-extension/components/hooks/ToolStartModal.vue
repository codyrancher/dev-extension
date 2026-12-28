<script>
// Start a user-defined tool hook for one of the caller's own workspaces (`design.md` §6.3, `LH5.3`).
// Zero Cancel button (`N4`): header × and Escape close; footer holds one primary Start button.
import { startTool } from '../../tools';
import { startAnswered } from '../../room';
import {
  Stack, UiButton, UiCombobox, UiField, UiModal, UiResultLine, UiText,
} from '../../ui';

export default {
  name: 'ToolStartModal',

  components: {
    Stack, UiButton, UiCombobox, UiField, UiModal, UiResultLine, UiText,
  },

  props: {
    tool: {
      type:     Object,
      required: true,
    },

    workspaces: {
      type:    Array,
      default: () => [],
    },

    runningWorkspaces: {
      type:    Array,
      default: () => [],
    },

    runningTotal: {
      type:    Number,
      default: 0,
    },

    maxRunning: {
      type:    Number,
      default: 2,
    },
  },

  emits: ['close', 'started'],

  data() {
    const first = Array.isArray(this.workspaces) && this.workspaces.length > 0
      ? String(this.workspaces[0]?.name || this.workspaces[0] || '')
      : '';

    return {
      workspace: first,
      busy:      false,
      error:     '',
    };
  },

  computed: {
    toolLabel() {
      return String(this.tool?.title || this.tool?.label || this.tool?.id || 'Tool');
    },

    toolKind() {
      return String(this.tool?.toolKind || (this.tool?.id ? `u-${ this.tool.id }` : ''));
    },

    leaseMinutes() {
      return Number(this.tool?.lease || 90);
    },

    workspaceOptions() {
      return (this.workspaces || [])
        .map((w) => {
          const name = typeof w === 'string' ? w : String(w?.name || '');

          return name ? { value: name, label: name } : null;
        })
        .filter(Boolean);
    },

    selectedWorkspaceObj() {
      return (this.workspaces || []).find((w) => (typeof w === 'string' ? w : w?.name) === this.workspace) || null;
    },

    alreadyRunningHere() {
      return Boolean(this.workspace && (this.runningWorkspaces || []).includes(this.workspace));
    },

    atCeiling() {
      return !this.alreadyRunningHere && this.runningTotal >= this.maxRunning;
    },

    isSharedWorkspace() {
      const obj = this.selectedWorkspaceObj;

      if (!obj || typeof obj === 'string') {
        return false;
      }

      return Boolean(obj.shared || (Array.isArray(obj.members) && obj.members.length > 0) || Number(obj.memberCount || 0) > 0);
    },

    resultNotice() {
      if (this.alreadyRunningHere) {
        return { tone: 'error', text: `${ this.workspace } already has one.` };
      }
      if (this.atCeiling) {
        const verb = this.runningTotal === 1 ? '1 is running' : `${ this.runningTotal } are running`;

        return { tone: 'error', text: `You can run ${ this.maxRunning } at once, and ${ verb }.` };
      }
      if (this.workspace && this.isSharedWorkspace) {
        return { tone: 'info', text: `The people you share ${ this.workspace } with can open it.` };
      }

      return null;
    },

    canStart() {
      return Boolean(this.workspace && this.toolKind && !this.busy && !this.alreadyRunningHere && !this.atCeiling);
    },
  },

  methods: {
    async start() {
      if (!this.canStart) {
        return;
      }
      this.busy = true;
      this.error = '';
      try {
        // In line or started, this closes: the page's own row says which.
        startAnswered(await startTool(this.workspace, this.toolKind));
        this.$emit('started', { workspace: this.workspace, kind: this.toolKind });
        this.$emit('close');
      } catch (err) {
        this.error = err instanceof Error ? err.message : String(err);
      } finally {
        this.busy = false;
      }
    },
  },
};
</script>

<template>
  <UiModal
    :title="`Start ${ toolLabel }`"
    width="sm"
    :dismissible="!busy"
    testid="dev-tool-start-modal"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="1">
        <UiText size="sm">
          Your {{ toolLabel }}, started for one of your workspaces.
        </UiText>
        <UiText
          size="sm"
          tone="muted"
        >
          Agents in that workspace can use it, and you can open it from here. It stops by itself after {{ leaseMinutes }} minutes unless you add time.
        </UiText>
      </Stack>

      <UiField
        label="Workspace"
        required
      >
        <UiCombobox
          v-model="workspace"
          :options="workspaceOptions"
          placeholder="Choose a workspace"
          aria-label="Workspace"
          input-test-id="dev-tool-start-workspace"
        />
      </UiField>

      <UiResultLine
        v-if="resultNotice"
        :tone="resultNotice.tone"
        data-testid="dev-tool-start-notice"
      >
        {{ resultNotice.text }}
      </UiResultLine>

      <UiResultLine
        v-if="error"
        tone="error"
        data-testid="dev-tool-start-error"
      >
        {{ error }}
      </UiResultLine>
    </Stack>

    <template #footer>
      <UiButton
        variant="primary"
        :disabled="!canStart"
        :loading="busy"
        data-testid="dev-tool-start-submit"
        @click="start"
      >
        Start
      </UiButton>
    </template>
  </UiModal>
</template>
