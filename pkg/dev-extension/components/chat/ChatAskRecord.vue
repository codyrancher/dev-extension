<script setup lang="ts">
/**
 * What an answered question, plan or subagent's permission leaves in the history, in place of its card (spec QH3;
 * ask-inline-design.md section 3; the words are chat-ask-record.mjs's). It has no control in it: a plan's and a
 * permission's open to show what was approved or allowed, and that is all. Both skins draw it after the tool rows of
 * the turn its call is in.
 */
import { computed, ref } from 'vue';
import {
  Box, Stack, UiCode, UiDisclosure, UiRichText, UiText,
} from '../../ui';
import { renderMarkdown } from '../../chat';
import type { AskRecord } from '../../chat-conversation';

const props = defineProps<{ record: AskRecord }>();

const planHtml = computed(() => (props.record.plan ? renderMarkdown(props.record.plan) : ''));
/** Whether its plan or command is showing: each record's own, shut until its head is pressed (UiDisclosure only asks). */
const open = ref(false);
</script>

<template>
  <Box
    v-if="record.kind === 'question'"
    bordered
    pad="2"
    data-testid="chat-ask-record"
    data-record="question"
  >
    <Stack gap="2">
      <Stack
        v-for="(pair, i) in record.pairs"
        :key="i"
        gap="1"
      >
        <UiText
          size="sm"
          tone="muted"
        >
          {{ pair.asked }}
        </UiText>
        <UiText
          size="sm"
          :weight="pair.quiet ? 'normal' : 'semibold'"
          :tone="pair.quiet ? 'muted' : 'default'"
        >
          {{ pair.said }}
        </UiText>
      </Stack>
    </Stack>
  </Box>
  <Stack
    v-else
    gap="1"
    data-testid="chat-ask-record"
    :data-record="record.kind"
  >
    <UiDisclosure
      bordered
      :open="open"
      @update:open="(value: boolean) => (open = value)"
    >
      <template #summary>
        <UiText
          size="sm"
          :tone="record.tone || 'default'"
        >
          {{ record.title }}
        </UiText>
        <UiText
          v-if="record.label"
          size="xs"
          tone="muted"
        >
          {{ record.label }}
        </UiText>
      </template>
      <UiRichText
        v-if="planHtml"
        :html="planHtml"
        transcript
      />
      <UiCode
        v-else-if="record.command"
        block
        wrap
      >
        {{ record.command }}
      </UiCode>
    </UiDisclosure>
    <UiText
      v-for="line in record.lines || []"
      :key="line"
      size="sm"
      :tone="/^You said:/.test(line) ? 'default' : 'muted'"
    >
      {{ line }}
    </UiText>
  </Stack>
</template>
