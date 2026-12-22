<script>
// Settings → Remove Dev (P2's design 2.1, R25, R32): the last section of Settings, drawn only for an administrator.
// One row, the line that says Rancher's own Uninstall leaves the services running, and one control that opens the
// review sheet, which only reads until its face is pressed. Deep link: …/settings#remove-dev.
import {
  Section, Stack, UiListRow, UiText,
} from '../../ui';
import SetupAction from './SetupAction.vue';
import RemoveDevSheet from './RemoveDevSheet.vue';
import { installState } from '../../install-state';

export default {
  name: 'RemoveDevSection',

  components: {
    Section, Stack, UiListRow, UiText, SetupAction, RemoveDevSheet,
  },

  data() {
    return { install: installState, open: false };
  },

  mounted() {
    if (window.location.hash === '#remove-dev') {
      this.$el?.scrollIntoView?.({ block: 'start' });
    }
  },
};
</script>

<template>
  <Section
    v-if="install.admin === true"
    id="remove-dev"
    variant="label"
    level="4"
    title="Remove Workbench"
    data-testid="settings-remove-dev"
  >
    <UiListRow as="div">
      <template #title>
        <UiText>Remove Workbench's services, workspaces and files from this Rancher.</UiText>
      </template>
      <template #meta>
        <UiText
          size="sm"
          tone="muted"
        >
          Uninstalling the extension on Rancher's Extensions page alone leaves the services running. Remove Workbench here instead.
        </UiText>
      </template>
      <template #actions>
        <SetupAction
          bare
          :face="{ id: 'remove', label: 'Remove Workbench…' }"
          variant="secondary"
          about="Workbench on this Rancher"
          testid="settings-remove-dev-face"
          @pick="open = true"
        />
      </template>
    </UiListRow>
    <RemoveDevSheet
      v-if="open"
      @close="open = false"
    />
  </Section>
</template>
