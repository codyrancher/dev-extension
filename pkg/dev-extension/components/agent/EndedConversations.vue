<script>
// The person's conversations that ended with their share of somebody's workspaces (conversation-ended.mjs), under what
// ended them: in the phone's list of conversations, and on the Assistant's tab of the drawer. Each can only be read.
import {
  Row, Spacer, Stack, UiSplitButton, UiText,
} from '../../ui';
import { endedGroups } from '../../conversation-ended.mjs';

export default {
  name: 'EndedConversations',

  components: {
    Row, Spacer, Stack, UiSplitButton, UiText,
  },

  props: {
    /** The ended ones, as endedConversations answers them. */
    sessions: {
      type:     Array,
      required: true,
    },
  },

  emits: ['open'],

  computed: {
    groups() {
      return endedGroups(this.sessions);
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="ended-conversations"
  >
    <Stack
      v-for="group in groups"
      :key="group.label"
      gap="2"
    >
      <!-- A line of its own that wraps: a Divider's label runs off a phone's edge with a long name in it. -->
      <UiText
        as="h3"
        size="sm"
        weight="semibold"
        tone="secondary"
      >
        {{ group.label }}
      </UiText>
      <UiSplitButton
        v-for="s in group.sessions"
        :key="s.id"
        variant="secondary"
        block
        :label="`Read ${ s.title }`"
        :options="[{ id: 'read', label: 'Read' }]"
        :menu="[]"
        value="read"
        :data-testid="`ended-conversation-${ s.id }`"
        @pick="$emit('open', s)"
      >
        <Row
          gap="2"
          align="center"
          fill
        >
          <UiText truncate>
            {{ s.title }}
          </UiText>
          <UiText
            v-if="s.workspace"
            size="sm"
            tone="muted"
            truncate
          >
            {{ s.workspace }}
          </UiText>
          <Spacer />
          <UiText
            size="sm"
            tone="muted"
          >
            Read
          </UiText>
        </Row>
      </UiSplitButton>
    </Stack>
  </Stack>
</template>
