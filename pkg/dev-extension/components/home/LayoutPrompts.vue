<script>
// What My Work's Customize offers: prompts to ask an agent with, each copyable and each one press from a
// new conversation that carries the layout's whole reference (home-layout.mjs, layoutPrompt). The card
// beside the button on a desktop and the dialog on a phone are this one component.
import {
  Stack, Row, UiText, UiButton, UiCopyText,
} from '../../ui';

export default {
  name: 'HomeLayoutPrompts',

  components: {
    Stack, Row, UiText, UiButton, UiCopyText,
  },

  props: {
    prompts: {
      type:     Array,
      required: true,
    },
    /** Where the layout is, said once under the prompts. */
    hint: {
      type:    String,
      default: '',
    },
  },

  emits: ['ask'],
};
</script>

<template>
  <Stack
    gap="2"
    data-testid="my-work-customize-card"
  >
    <UiText size="sm">
      To change My Work you can try
      <UiButton
        variant="link"
        size="small"
        data-testid="my-work-prompt-agent"
        @click="$emit('ask', prompts[0])"
      >
        prompting an agent
      </UiButton>
      with:
    </UiText>
    <Row
      v-for="prompt in prompts"
      :key="prompt"
      gap="2"
      align="center"
    >
      <UiCopyText
        :text="prompt"
        mono
        label="Copy the prompt"
        data-testid="my-work-prompt"
      />
      <UiButton
        variant="tertiary"
        size="small"
        min-width="44px"
        :aria-label="`Ask an agent: ${ prompt }`"
        @click="$emit('ask', prompt)"
      >
        Ask
      </UiButton>
    </Row>
    <UiText
      size="xs"
      tone="muted"
    >
      {{ hint }}
    </UiText>
  </Stack>
</template>
