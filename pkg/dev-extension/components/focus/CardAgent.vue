<script setup lang="ts">
/**
 * What the agent is asking, with the answer on the card.
 *
 * This is the highest thing in the queue - an agent has stopped and nothing it is doing can go on
 * until it hears back - and until now the card showed the pull request's description, because
 * that is what `body` resolves to. The one thing needed to answer was the one thing missing.
 *
 * Claude's own UI is regular enough to read (see readPane in chat.ts): a numbered list with a
 * marker on the current choice is a question, `(y/n)` is a confirmation. So when it is asking
 * something with choices, the choices are buttons here, and pressing one sends that key to the
 * pane - which is the whole of what answering means. Nothing is interpreted: the labels are its
 * own words and the key sent is the one it listed.
 *
 * When there is no question - which is what a stalled workspace always is - what it last said
 * stands in, and under that the last few lines of its pane. A stop with neither is still worth
 * drawing as a stop, because the alternative is a card that looks empty.
 */
import { computed } from 'vue';
import {
  Box, Divider, Row, Stack, UiCode, UiText,
} from '../../ui';
import AppButton from './AppButton.vue';
import InlineChat from '../chat/InlineChat.vue';
import { paneCommand } from '../../conversations';
import SectionHead from './SectionHead.vue';
import Markdown from './Markdown.vue';
import type { AgentTurn } from '../../focus-artifacts';

const props = defineProps<{
  agent: AgentTurn;
  busy?: boolean;
  /** The workspace the conversation runs in, so the chat below can be that conversation. */
  workspace?: string;
  /** Whether this card is the one being looked at. A chat off screen reads nothing. */
  live?: boolean;
}>();

const emit = defineEmits<{
  (e: 'answer', value: { key: string; label: string }): void;
  (e: 'open'): void;
}>();

const asking = computed(() => Boolean(props.agent.question || props.agent.options.length));

/**
 * Its own conversation, on the card.
 *
 * This card is the top of the queue because an agent stopped and nothing it is doing can move
 * until it hears back - and the answer to that was a button that left Focus for the workspace
 * page. The conversation it is waiting in is named on the turn (`conversation`, "so a card can
 * open exactly that one"), so it can simply be here. The choice buttons above stay: when the
 * answer is a number in a dialog, pressing it is faster than typing.
 */
const chatCommand = computed(() => (props.workspace && props.agent.conversation
  ? paneCommand(props.workspace, props.agent.conversation)
  : null));

/** What it wants, said plainly, since `options`/`yes-no`/`text` is its vocabulary and not yours. */
const wants = computed(() => ({
  options:  'It is waiting for you to choose',
  'yes-no': 'It is waiting for a yes or a no',
  text:     'It is waiting to be told something',
  login:    'It is waiting for a login',
  code:     'It is waiting for a code',
}[props.agent.wants] || ''));
</script>

<template>
  <Stack gap="3" fill>
    <SectionHead
      :label="asking ? 'It is asking you' : 'Where it stopped'"
      icon="sparkle"
    >
      <UiText v-if="agent.status" size="xs" tone="muted">{{ agent.status }}</UiText>
    </SectionHead>

    <!-- The question, in its own words. -->
    <UiText v-if="agent.question" as="p" size="md">{{ agent.question }}</UiText>

    <!-- Its choices, as the choices. Pressing one sends its key to the pane. -->
    <Row v-if="agent.options.length" gap="2" wrap>
      <AppButton
        v-for="option in agent.options"
        :key="option.key"
        :variant="option.selected ? 'kind' : 'ghost'"
        size="lg"
        :busy="busy"
        @click="emit('answer', { key: option.key, label: option.label })"
      >{{ option.label }}</AppButton>
    </Row>

    <Row v-else-if="agent.wants === 'yes-no'" gap="2" wrap>
      <AppButton variant="kind" size="lg" :busy="busy" @click="emit('answer', { key: 'y', label: 'yes' })">Yes</AppButton>
      <AppButton variant="ghost" size="lg" :busy="busy" @click="emit('answer', { key: 'n', label: 'no' })">No</AppButton>
    </Row>

    <UiText v-if="wants && !agent.options.length" as="p" size="xs" tone="muted">{{ wants }}</UiText>

    <Box v-if="agent.said" fill scroll="y">
      <Markdown :text="agent.said" />
    </Box>

    <!-- Neither: its last lines, so a stop is never a blank card. -->
    <Box v-else-if="!asking && agent.tail" fill scroll="both">
      <UiCode block>{{ agent.tail }}</UiCode>
    </Box>

    <UiText v-else-if="!agent.reachable" as="p" size="sm" tone="muted">
      Its pane could not be read{{ agent.title ? ` - the conversation is ${ agent.title }` : '' }}.
      Ask it something below and the answer comes back here.
    </UiText>

    <UiText v-else-if="!asking && !agent.said" as="p" size="sm" tone="muted">
      Its pane is up but it has not said anything. Say something below to find out what it is doing.
    </UiText>

    <template v-if="agent.conversation && chatCommand">
      <Divider space="2" />
      <InlineChat
        :session="agent.conversation"
        :command="chatCommand"
        :live="live !== false"
        :title="agent.title || 'This conversation'"
      />
    </template>
  </Stack>
</template>
