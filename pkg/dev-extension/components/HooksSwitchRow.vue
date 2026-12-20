<script>
// The Hooks switch: in the Workbench menu under Live, and in a phone's drawer, the one place a tab's hooks are turned on
// and off (the person, 2026-12-20, in place of the bar's pill). Under it, one line when there is something to say, and
// the hooks failing, in the error tone, which open Tools at Hooks. Both places draw this, from hooksSwitchView
// (hooks/ui-state.mjs), so the menu and the drawer cannot disagree; the caller switches and opens.
import {
  Stack, UiIcon, UiMenuItem, UiSwitch, UiText,
} from '../ui';

export default {
  name: 'HooksSwitchRow',

  components: {
    Stack, UiIcon, UiMenuItem, UiSwitch, UiText,
  },

  props: {
    /** hooksSwitchView's model: `on`, `disabled`, `note` and `failing`. */
    row: {
      type:     Object,
      required: true,
    },

    /** While this tab's hooks are being switched: the switch says so and takes no second press. */
    busy: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['toggle', 'open'],
};
</script>

<template>
  <Stack gap="1">
    <UiSwitch
      label="Hooks"
      :model-value="row.on"
      :busy="busy"
      :disabled="row.disabled"
      data-testid="dev-hooks-switch"
      @update:model-value="$emit('toggle', $event)"
    />
    <UiText
      v-if="row.note"
      size="xs"
      :tone="row.note.tone"
      data-testid="dev-hooks-note"
    >
      {{ row.note.text }}
    </UiText>
    <UiMenuItem
      v-if="row.failing"
      icon-tone="error"
      data-testid="dev-hooks-failing"
      @click="$emit('open')"
    >
      <template #icon>
        <UiIcon
          name="icon-code"
          size="sm"
          tone="error"
        />
      </template>
      <UiText tone="error">
        {{ row.failing.label }}
      </UiText>
    </UiMenuItem>
  </Stack>
</template>
