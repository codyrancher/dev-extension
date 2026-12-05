<script setup lang="ts">
/**
 * One tool call: what it was, in one line, and what went in and came back if you ask.
 */
import { ref } from 'vue';
import {
  Row, Stack, UiCode, UiDisclosure, UiImage, UiRichText, UiText,
} from '../../ui';
import type { ConversationTurn } from '../../chat-conversation';

const props = defineProps<{
  call: ConversationTurn['toolRows'][number];
  /** Tool input and output open without being asked: the person's preference. */
  toolIo?: boolean;
}>();

const open = ref(!!props.toolIo);

/** A result long enough to be a file is cut: the whole of it belongs in the file viewer. */
const CUT = 6000;
</script>

<template>
  <UiDisclosure
    v-model:open="open"
    bordered
    :tone="call.resultIsError ? 'error' : call.result === undefined ? 'accent' : 'default'"
  >
    <template #summary>
      <UiText
        size="xs"
        weight="semibold"
        mono
        :tone="call.resultIsError ? 'error' : 'default'"
      >
        {{ call.label || call.name }}
      </UiText>
      <!-- The summary carries marked-up paths, which is why it is HTML and not text. -->
      <UiRichText
        inline
        :html="call.summaryHtml"
      />
      <UiText
        v-if="call.result === undefined"
        size="xs"
        tone="accent"
      >
        …
      </UiText>
    </template>
    <Stack gap="1">
      <UiText size="xs" weight="semibold" tone="muted">IN</UiText>
      <UiCode block wrap max-height="240px">{{ JSON.stringify(call.input, null, 2) }}</UiCode>
      <template v-if="call.result !== undefined">
        <UiText size="xs" weight="semibold" tone="muted">OUT</UiText>
        <UiCode block wrap max-height="240px" :copy="call.result" copy-label="Copy output">{{ call.result.slice(0, CUT) }}{{ call.result.length > CUT ? '\n…' : '' }}</UiCode>
      </template>
    </Stack>
  </UiDisclosure>

  <!-- An image the tool returned is worth seeing without opening the row. -->
  <Row v-if="call.images && call.images.length" gap="2" wrap>
    <UiImage
      v-for="(image, i) in call.images"
      :key="i"
      :src="image"
      alt="image the tool returned"
      width="180px"
      height="120px"
      fit="contain"
      radius="xs"
    />
  </Row>
</template>
