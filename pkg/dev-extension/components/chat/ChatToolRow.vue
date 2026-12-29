<script setup lang="ts">
/**
 * One tool call: what it was, in one line, and what went in and came back if you ask. Both chats draw it.
 */
import { computed, ref } from 'vue';
import {
  Row, Stack, UiCode, UiDisclosure, UiIcon, UiImage, UiRichText, UiText, UiWorking,
} from '../../ui';
import ToolTime from './ToolTime.vue';
import type { ConversationTurn } from '../../chat-conversation';

const props = withDefaults(defineProps<{
  call: ConversationTurn['toolRows'][number];
  /** Tool input and output open without being asked: the person's preference. */
  toolIo?: boolean;
  /** As the drawer draws it: no edge, what runs marked before its name, and an image that opens large. */
  drawer?: boolean;
  /** Whether it is open, from a host that remembers it while the group around it is closed; else it is its own. */
  open?: boolean;
}>(), { open: undefined });

const emit = defineEmits<{
  (e: 'toggle'): void;
  (e: 'view', image: string): void;
}>();

const own = ref(!!props.toolIo && !props.call.sentBack);
const shown = computed(() => props.open ?? own.value);
const running = computed(() => props.call.result === undefined && !props.call.ended && !props.call.over);

function toggle(): void {
  own.value = !shown.value;
  emit('toggle');
}

/** A result long enough to be a file is cut: the whole of it belongs in the file viewer. */
const CUT = 6000;
</script>

<template>
  <UiDisclosure
    :open="shown"
    :bordered="!drawer"
    :tone="!call.sentBack && call.resultIsError ? 'error' : running ? 'accent' : 'default'"
    @toggle="toggle"
  >
    <template #summary>
      <template v-if="call.sentBack">
        <UiText
          size="xs"
          tone="muted"
          data-testid="chat-tool-sent-back"
        >
          Sent back to Claude to write it more clearly
        </UiText>
        <ToolTime :at="call.at" />
      </template>
      <template v-else>
        <UiWorking
          v-if="drawer && running"
          size="sm"
          data-testid="chat-tool-running"
        />
        <UiText
          size="xs"
          weight="semibold"
          mono
          :nowrap="drawer"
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
          v-if="!drawer && running && !(call.decided && call.decided.word)"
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
    </template>
    <Stack gap="1">
      <UiText size="xs" weight="semibold" tone="muted">IN</UiText>
      <UiCode block wrap :max-height="drawer ? '320px' : '240px'">{{ JSON.stringify(call.input, null, 2) }}</UiCode>
      <template v-if="call.result !== undefined">
        <UiText size="xs" weight="semibold" tone="muted">OUT</UiText>
        <UiCode block wrap :max-height="drawer ? '320px' : '240px'" :copy="call.result" copy-label="Copy output">{{ call.result.slice(0, CUT) }}{{ call.result.length > CUT ? '\n…' : '' }}</UiCode>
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
      v-bind="drawer ? { width: '160px', onClick: () => emit('view', image) } : { width: '180px', height: '120px' }"
    />
  </Row>
</template>
