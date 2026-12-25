<script setup lang="ts">
/**
 * One tool call: what it was, in one line, and what went in and came back if you ask.
 */
import { ref } from 'vue';
import {
  Row, Stack, UiCode, UiDisclosure, UiIcon, UiImage, UiRichText, UiText, UiWorking,
} from '../../ui';
import ToolTime from './ToolTime.vue';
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
    :tone="call.resultIsError ? 'error' : call.result === undefined && !call.ended ? 'accent' : 'default'"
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
      <!-- Still running: the mark that moves while something works, where a still "…" was. -->
      <UiWorking
        v-if="call.result === undefined && !call.ended && !(call.decided && call.decided.word)"
        size="sm"
        data-testid="chat-tool-running"
      />
      <!-- Its turn ended without its result, which nothing will bring now: how it ended, as the mark (callEnded). -->
      <UiText
        v-if="call.ended"
        size="xs"
        tone="idle"
        nowrap
        data-testid="chat-tool-ended"
      >
        {{ call.ended.word }}
      </UiText>
      <!-- What the person chose when it asked, at its end (QH3): a permission leaves no record of its own. -->
      <template v-if="call.decided && call.decided.word">
        <UiIcon
          v-if="call.decided.check"
          name="icon-checkmark"
          size="xs"
          :tone="call.decided.tone"
        />
        <UiText
          size="xs"
          :tone="call.decided.tone"
          nowrap
          data-testid="chat-tool-decided"
        >
          {{ call.decided.word }}
        </UiText>
      </template>
      <ToolTime :at="call.at" />
    </template>
    <Stack gap="1">
      <UiText size="xs" weight="semibold" tone="muted">IN</UiText>
      <UiCode block wrap max-height="240px">{{ JSON.stringify(call.input, null, 2) }}</UiCode>
      <template v-if="call.result !== undefined">
        <UiText size="xs" weight="semibold" tone="muted">OUT</UiText>
        <UiCode block wrap max-height="240px" :copy="call.result" copy-label="Copy output">{{ call.result.slice(0, CUT) }}{{ call.result.length > CUT ? '\n…' : '' }}</UiCode>
      </template>
      <template v-else-if="call.ended">
        <UiText size="xs" weight="semibold" tone="muted">OUT</UiText>
        <UiText size="xs" tone="muted" data-testid="chat-tool-nothing">Nothing came back.</UiText>
      </template>
    </Stack>
  </UiDisclosure>

  <UiText
    v-if="call.decided && call.decided.label"
    size="xs"
    tone="muted"
  >
    {{ call.decided.label }}
  </UiText>
  <UiText
    v-for="line in (call.decided ? call.decided.lines : [])"
    :key="line"
    size="sm"
    :tone="/^You said:/.test(line) ? 'default' : 'muted'"
  >
    {{ line }}
  </UiText>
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
