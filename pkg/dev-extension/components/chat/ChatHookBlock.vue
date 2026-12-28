<script setup lang="ts">
/**
 * Inline host for one `workbench:<sigil>` conversation hook block (`conversation-hooks/design.md` §1.1).
 *
 * Composes strictly from `ui/` primitives with no component styles or raw HTML. Degrades cleanly to
 * `<UiRichText>` when the sigil is unknown, disabled, or `?dev-hooks=off` is active; shows a
 * streaming spinner placeholder while the fence is unclosed; isolates compile and runtime errors
 * per block with a "Show raw block" disclosure and an "Edit" split button.
 */
import { computed, ref, watch } from 'vue';
import { promptAgentWith } from '../../overlay';
import { deepFreeze } from '../../hooks/api-adapter';
import {
  resolveChatHookBySigil,
  toggleSingleHook,
} from '../../hooks/loader';
import { hookPromptHelp } from '../../hooks/prompt-help.mjs';
import {
  Box, Card, Row, Stack, UiButton, UiCode, UiDisclosure, UiQuote, UiRichText, UiSpinner, UiSplitButton, UiStatusLine, UiText,
} from '../../ui';
import type { HookConversationContext } from '../../hooks/surface';

export interface ChatHookSegment {
  kind:           'hook';
  key:            string;
  sigil:          string;
  raw:            string;
  rawHtml:        string;
  args:           unknown;
  complete:       boolean;
  bytes?:         number;
  parseError?:    string;
  oversized?:     boolean;
  limitExceeded?: boolean;
}

const props = defineProps<{
  segment:       ChatHookSegment;
  turn:          { key: string; at: string; latest: boolean };
  conversation?: HookConversationContext | null;
  richSize?:     string;
  transcript?:   boolean;
}>();

const blockError = ref('');
const rawOpen = ref(false);
const busyAction = ref(false);

const resolved = computed(() => resolveChatHookBySigil(props.segment.sigil));
const hook = computed(() => resolved.value.hook);
const entry = computed(() => resolved.value.entry);
const status = computed(() => resolved.value.status);
const hookTitle = computed(() => String(hook.value?.title || hook.value?.id || props.segment.sigil));

const compileError = computed(() => String(status.value?.error || ''));

const errorActions = [
  { id: 'edit', label: 'Edit with an agent' },
  { id: 'disable', label: 'Turn off' },
];

// Two sources, not one array: a new array is a change each time, and while the message was still being written that
// mounted a failed block again at every word.
watch([() => props.segment.key, () => entry.value?.renderKey || 0], () => {
  blockError.value = '';
});

function clonePlain(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

const frozenArgs = computed(() => (
  props.segment.args !== null && props.segment.args !== undefined && typeof props.segment.args === 'object'
    ? deepFreeze(clonePlain(props.segment.args))
    : props.segment.args
));

const turnMeta = computed(() => Object.freeze({
  key:    String(props.turn?.key || ''),
  at:     String(props.turn?.at || ''),
  latest: Boolean(props.turn?.latest),
}));

const scopedConversation = computed<HookConversationContext | null>(() => {
  const base = props.conversation;

  if (!base || !hook.value) {
    return base || null;
  }
  const hookId = hook.value.id;
  const title = hookTitle.value;
  const api = entry.value?.api;

  return Object.freeze({
    get id() {
      return base.id;
    },
    get workspace() {
      return base.workspace;
    },
    get cli() {
      return base.cli;
    },
    get busy() {
      return base.busy;
    },
    send:             base.send,
    uploadAttachment: base.uploadAttachment,
    readFileUrl:      base.readFileUrl,
    openModal:        (opts) => base.openModal({
      ...opts,
      hookId,
      hookTitle: title,
      api,
      conversation: scopedConversation.value,
    } as Parameters<HookConversationContext['openModal']>[0]),
  });
});

function onBlockError(err: Error): void {
  blockError.value = err?.message || String(err);
}

async function editWithAgent(errorDetail = ''): Promise<void> {
  if (!hook.value) {
    return;
  }
  const spec = hookPromptHelp({ kind: 'chat', mode: 'edit', hookId: hook.value.id });
  const detail = String(errorDetail || '').trim();
  const prompt = detail
    ? `Fix my chat block hook ${ hook.value.id }. Error:\n${ detail }`
    : spec.prompt;

  await promptAgentWith(prompt, `hooks-fix-${ hook.value.id }`, 'Prompting an agent starts your coding agent.').catch(() => undefined);
}

async function onErrorAction(actionId: string): Promise<void> {
  if (!hook.value || busyAction.value) {
    return;
  }
  if (actionId === 'edit' || actionId === 'edit-agent') {
    await editWithAgent(blockError.value || compileError.value);

    return;
  }
  busyAction.value = true;
  try {
    if (actionId === 'disable') {
      await toggleSingleHook(hook.value.id, false);
    }
  } finally {
    busyAction.value = false;
  }
}
</script>

<template>
  <!-- Unknown sigil, disabled hook, admin-disabled, or ?dev-hooks=off: standard fenced code block. -->
  <UiRichText
    v-if="!hook"
    :html="segment.rawHtml"
    :size="richSize"
    :transcript="transcript"
    copyable
  />

  <!-- Turn limit exceeded (> 10 blocks in one message). -->
  <Stack
    v-else-if="segment.limitExceeded"
    gap="2"
    data-testid="chat-hook-limit"
  >
    <UiRichText
      :html="segment.rawHtml"
      :size="richSize"
      :transcript="transcript"
      copyable
    />
    <UiStatusLine state="idle">
      Skipped {{ hookTitle }}: a single message can show up to 10 blocks.
    </UiStatusLine>
  </Stack>

  <!-- Payload over 128 KiB. -->
  <Stack
    v-else-if="segment.oversized"
    gap="2"
    data-testid="chat-hook-oversized"
  >
    <UiRichText
      :html="segment.rawHtml"
      :size="richSize"
      :transcript="transcript"
      copyable
    />
    <UiStatusLine state="idle">
      Could not show {{ hookTitle }}: this block is over 128 KiB.
    </UiStatusLine>
  </Stack>

  <!-- Closed fence with invalid JSON. -->
  <Stack
    v-else-if="segment.complete && segment.parseError"
    gap="2"
    data-testid="chat-hook-invalid-json"
  >
    <UiRichText
      :html="segment.rawHtml"
      :size="richSize"
      :transcript="transcript"
      copyable
    />
    <UiStatusLine state="idle">
      Could not show {{ hookTitle }}: the block data is not valid JSON.
    </UiStatusLine>
  </Stack>

  <!-- Compile/mount failure with no last-working version. -->
  <Card
    v-else-if="!entry"
    data-testid="chat-hook-compile-error"
  >
    <Stack gap="3">
      <UiStatusLine state="error">
        {{ hookTitle }} could not start.
      </UiStatusLine>
      <UiQuote
        v-if="compileError"
        mono
      >
        {{ compileError }}
      </UiQuote>
      <UiDisclosure v-model:open="rawOpen">
        <template #summary>
          <UiText
            size="xs"
            tone="muted"
          >
            Show raw block
          </UiText>
        </template>
        <UiCode
          block
          wrap
          max-height="240px"
        >
          {{ segment.raw }}
        </UiCode>
      </UiDisclosure>
      <Row
        v-if="hook"
        justify="end"
      >
        <UiButton
          variant="secondary"
          size="small"
          @click="editWithAgent(compileError)"
        >
          Edit with an agent
        </UiButton>
      </Row>
    </Stack>
  </Card>

  <!-- Unclosed fence mid-stream (unless hook opted into supportsStreaming). -->
  <Card
    v-else-if="!segment.complete && !entry.supportsStreaming"
    data-testid="chat-hook-streaming"
  >
    <Row
      gap="2"
      align="center"
    >
      <UiSpinner size="sm" />
      <UiText
        size="sm"
        tone="muted"
      >
        Loading {{ hookTitle }}…
      </UiText>
    </Row>
  </Card>

  <!-- Runtime error caught by createHookErrorBoundary. -->
  <Card
    v-else-if="blockError"
    data-testid="chat-hook-runtime-error"
  >
    <Stack gap="3">
      <UiStatusLine state="warn">
        {{ hookTitle }} hit an error.
      </UiStatusLine>
      <UiQuote mono>
        {{ blockError }}
      </UiQuote>
      <UiDisclosure v-model:open="rawOpen">
        <template #summary>
          <UiText
            size="xs"
            tone="muted"
          >
            Show raw block
          </UiText>
        </template>
        <UiCode
          block
          wrap
          max-height="240px"
        >
          {{ segment.raw }}
        </UiCode>
      </UiDisclosure>
      <Row justify="end">
        <UiSplitButton
          variant="secondary"
          small
          :busy="busyAction"
          :options="errorActions"
          label="Edit with an agent"
          @pick="onErrorAction"
        >
          Edit with an agent
        </UiSplitButton>
      </Row>
    </Stack>
  </Card>

  <!-- Healthy inline mount wrapped in createHookErrorBoundary. -->
  <Box
    v-else
    :data-hook-scope="entry.id"
    data-testid="chat-hook-mounted"
  >
    <component
      :is="entry.component"
      :key="`${ segment.key }:${ entry.renderKey }`"
      :args="frozenArgs"
      :raw="segment.raw"
      :streaming="!segment.complete"
      :turn="turnMeta"
      :api="entry.api"
      :conversation="scopedConversation"
      :on-block-error="onBlockError"
    />
  </Box>
</template>
