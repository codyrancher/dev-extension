<script setup lang="ts">
/**
 * What the pane is asking, when it is asking something a text box cannot answer.
 *
 * Three shapes, which are the three Claude Code actually puts up: a numbered list with one
 * answer marked, a yes/no, and the login flow (a URL, then a code to paste back). What goes
 * back is keystrokes into the same pane, which is why the options carry a `key`: pressing one
 * of these is pressing the number on a keyboard, and the terminal beside this would have done
 * the same thing.
 *
 * It is drawn above the composer rather than in the log, because it is not something that was
 * said - it is the conversation waiting on you, and a question that scrolled away with the
 * transcript was a conversation that looked idle while it was blocked.
 */
import { ref } from 'vue';
import {
  Card, Row, Stack, UiButton, UiChip, UiCode, UiInput, UiLink, UiText,
} from '../../ui';
import type { ConversationDialog } from '../../chat-conversation';

defineProps<{
  dialog: ConversationDialog;
}>();

const emit = defineEmits<{
  (e: 'choose', option: { key: string }): void;
  (e: 'next'): void;
  (e: 'code', text: string): void;
}>();

const code = ref('');

function sendCode(): void {
  const text = code.value.trim();

  if (text) {
    emit('code', text);
    code.value = '';
  }
}
</script>

<template>
  <Card as="section" tone="accent" pad="3" gap="2">
    <Row v-if="dialog.header || dialog.step" gap="2" align="baseline" wrap>
      <UiText v-if="dialog.step" size="sm" tone="muted">
        {{ dialog.kind === 'review' ? `All ${ dialog.step.of } answered` : `Question ${ dialog.step.at } of ${ dialog.step.of }` }}
      </UiText>
      <UiText v-if="dialog.header" size="sm" weight="semibold">{{ dialog.header }}</UiText>
    </Row>
    <UiCode v-if="dialog.prompt" block>{{ dialog.prompt }}</UiCode>

    <!-- The review screen after the last of several questions: what goes back, then Submit. -->
    <Stack v-if="dialog.kind === 'review'" gap="2">
      <Stack v-for="(a, i) in dialog.answers" :key="i" gap="1">
        <UiText size="sm" tone="muted">{{ a.question }}</UiText>
        <UiText size="sm" weight="semibold">{{ a.answer || 'answered in the terminal' }}</UiText>
      </Stack>
    </Stack>

    <Row v-if="dialog.options.length || dialog.next" gap="2" wrap>
      <UiChip
        v-for="option in dialog.options"
        :key="option.key"
        size="md"
        :selected="!!option.selected"
        :title="option.description || ''"
        :aria-pressed="dialog.press === 'toggle' ? String(option.selected) : undefined"
        @click="emit('choose', option)"
      >
        <UiText v-if="dialog.kind !== 'review'" size="xs" tone="muted" mono>
          {{ dialog.press === 'toggle' ? (option.selected ? '☑' : '☐') : option.key }}
        </UiText>
        <UiText size="sm">{{ option.label }}</UiText>
        <UiText v-if="option.description" size="xs" tone="muted">{{ option.description }}</UiText>
      </UiChip>
      <UiChip v-if="dialog.next" size="md" tone="accent" @click="emit('next')">
        {{ dialog.next }} →
      </UiChip>
    </Row>
    <UiText v-else-if="dialog.kind === 'options'" as="p" size="xs" tone="muted">
      The choices are in the terminal; they show here once they are on its screen.
    </UiText>

    <UiText v-if="dialog.reply" as="p" size="xs" tone="muted">
      {{ dialog.reply === 'feedback' ? 'Or type what should change and send it.' : 'Or type to answer in your own words: the agent is told you want to talk it over, and gets your message.' }}
    </UiText>

    <Row v-if="dialog.kind === 'login' || dialog.kind === 'code'" gap="2" align="center" wrap>
      <UiLink
        v-if="dialog.url"
        :href="dialog.url"
        external
      >
        Open the sign-in page
      </UiLink>
      <Row gap="2" align="center">
        <UiInput
          v-model="code"
          type="text"
          placeholder="Paste the code here"
          @keydown.enter.prevent="sendCode"
        />
        <UiButton variant="secondary" size="small" @click="sendCode">Send</UiButton>
      </Row>
    </Row>
  </Card>
</template>
