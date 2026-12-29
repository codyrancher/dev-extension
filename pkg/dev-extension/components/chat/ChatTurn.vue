<script setup lang="ts">
/**
 * One turn: who said it, what they said, what it did, and what came back.
 *
 * The prototype's shape - your own words on the right in the accent's wash, claude's on the
 * left in a sunk bubble, a quiet line of who and when above each. That shape used to be 155
 * lines of stylesheet over the drawer's chat, keyed on `.mc-chat--skin-loop`. It is a component
 * now, so a turn in an inline chat and a turn in the drawer are two renderings of the same
 * `ConversationTurn` rather than one rendering with a skin over it.
 *
 * `queued`, `inQueue` and `failed` are not this file's judgement: they come from the
 * reconciling in chat-state.mjs, which the verifier runs against a real claude. All this does
 * is say them out loud, because a message that claude has no record of has to be visible as
 * such - that is the whole reason the pending list exists.
 */
import { computed, ref } from 'vue';
import { fullTime, heldBadge, toolGroup } from '../../chat-state.mjs';
import { useNow } from '../../now';
import { agoCompact } from '../../time-format.mjs';
import ChatToolRow from './ChatToolRow.vue';
import ChatAskRecord from './ChatAskRecord.vue';
import ChatHookBlock from './ChatHookBlock.vue';
import SubagentLaunch from './SubagentLaunch.vue';
import CredentialWait from './CredentialWait.vue';
import ToolTime from './ToolTime.vue';
import { linkPaths, renderMarkdown } from '../../chat';
import { hasWorkbenchFence, parseChatBlocks } from '../../chat-blocks.mjs';
import { hasActiveChatHooks } from '../../hooks/loader';
import { credentialWaitsOf } from '../../chat-transcript.mjs';
import { launchRow, LAUNCH_TOOLS } from '../../subagents.mjs';
import { interruptedLine } from '../../chat-interrupted.mjs';
import {
  Box, Row, Spacer, Stack, UiBadge, UiButton, UiCode, UiCopyButton, UiDisclosure, UiImage, UiRichText, UiSplitButton, UiText, UiWorking,
} from '../../ui';
import type { ConversationTurn } from '../../chat-conversation';
import type { HookConversationContext } from '../../hooks/surface';

const props = defineProps<{
  turn: ConversationTurn;
  /** Whether this is the latest turn in the transcript. */
  latest?: boolean;
  /** Show the time it was written. */
  times?: boolean;
  /** Tool input and output open without being asked. */
  toolIo?: boolean;
  /** Thinking open without being asked. */
  thoughts?: boolean;
  /** The Commands row open without being asked. */
  commands?: boolean;
  /** Whose conversation it is: "Claude", "Antigravity". */
  agent?: string;
  /** Everything running beside the conversation (subagents.mjs): a launching call's row says how its subagent is doing. */
  subagents?: any[];
  /** Optional conversation handle for interactive `workbench:<sigil>` chat hooks. */
  conversation?: HookConversationContext | null;
  /** The conversation is working, or waiting on its socket again: what its interrupted line offers (chat-interrupted.mjs). */
  working?: boolean;
  reconnecting?: boolean;
}>();

/** What it said and did, in the order it did, each stretch of calls folded once there are two or more: see toolGroup in chat-state.mjs. */
const blocks = computed(() => (props.turn.blocks || (props.turn.toolRows?.length ? [{ key: props.turn.key, text: '', html: '', rows: props.turn.toolRows, records: [] }] : []))
  .map((block) => ({ ...block, group: toolGroup(block.rows), said: block.text ? segmentsOf(block.text, `${ block.key }:said`) || [{ kind: 'markdown', key: `${ block.key }:said`, html: block.html }] : [] })));
// A credential this turn was refused for, with a way to connect it: the inbox item's copy in place.
const waits = computed(() => (props.turn.role === 'assistant' || props.turn.role === 'note'
  ? credentialWaitsOf(props.turn.text, props.turn.toolRows)
  : []));
const launches = computed(() => (props.subagents?.length ? (props.turn.toolRows || []).filter((t: any) => LAUNCH_TOOLS.includes(t.name)).map((t: any) => ({ call: t, row: launchRow(props.subagents || [], t) })).filter((l: any) => l.row) : []));

/** Followed from the `<details>` itself, so the images a call returned show while it is folded. */
const cmdsOpen = ref<Record<string, boolean>>({});
const cmdsShown = (key: string) => cmdsOpen.value[key] ?? !!props.commands;
const thoughtOpen = ref(!!props.thoughts);
const summaryOpen = ref(false);
const detailOpen = ref(false);

const emit = defineEmits<{
  (e: 'resend', turn: ConversationTurn): void;
  (e: 'discard', turn: ConversationTurn): void;
  /** Continue, under a turn its CLI ended by itself. */
  (e: 'continue'): void;
}>();

/** The line under a turn its CLI ended by itself, or null: the drawer's rule (ChatPane). */
const interrupted = computed(() => interruptedLine(props.turn, { latest: !!props.latest, working: !!props.working, reconnecting: !!props.reconnecting }));

const who = computed(() => {
  switch (props.turn.role) {
  // Kept for a chat at rest: the person's own message never waits, so somebody or something else sent this one.
  case 'user': return props.turn.lined === 'kept' ? 'Sent here' : 'You';
  case 'summary': return 'Summary';
  // The CLI's own lines are claude's "Claude Code", and any other CLI's its own name.
  case 'note': return props.turn.tone === 'error' ? 'Error' : (props.agent || 'Claude') === 'Claude' ? 'Claude Code' : props.agent;
  default: return props.agent || 'Claude';
  }
});

/** Not in the transcript yet: sent and waiting, in claude's queue, or never recorded at all. */
const held = computed(() => !!(props.turn.failed || props.turn.inQueue || props.turn.queued));

/**
 * When it was written.
 *
 * How long ago rather than the wall clock. Reading a conversation, "5m ago" is the question
 * being asked - is this still warm, did the agent stop an hour back - and `05:55 AM` makes a
 * reader do the subtraction against a clock they have to find first. The exact moment is the
 * hover (`exact` below), so nothing is lost, and a timestamp that is only ever read when
 * something looks wrong is the right thing to put behind a hover.
 *
 * A held message has it too, times shown or not. Its state used to stand in this slot instead, so
 * a message stuck at the foot of the log said nothing about whether it was a minute old or a day.
 */
const now = useNow(15_000);
const stamp = computed(() => ((props.times || held.value) && props.turn.at ? agoCompact(props.turn.at, now.value) : ''));

/** What it is waiting on, beside the time, for a message the transcript does not have yet. */
const state = computed(() => {
  if (props.turn.failed) {
    return 'not recorded';
  }
  // Nothing read so far records it, and no complete read has said it is missing: being checked, never "no record".
  if (props.turn.unconfirmed) {
    return 'not confirmed yet';
  }
  if (props.turn.inQueue) {
    return `in ${ props.agent || 'Claude' }'s queue`;
  }

  return props.turn.queued && !props.turn.inLine ? 'sending' : '';
});

/** A structured message's badge (BD-1 to BD-4), the drawer's words: its socket's state, not the transcript check's. */
const badge = computed(() => (props.turn.structured ? heldBadge(props.turn, props.agent || 'Claude', { waking: !!props.turn.waking }) : null));

/** Send again's split button: its face sends again, its caret's one row takes the message off the log. */
function onResendPick(id: string): void {
  if (id === 'remove') {
    emit('discard', props.turn);
  } else {
    emit('resend', props.turn);
  }
}

/** The moment itself, for the hover. */
const exact = computed(() => (props.turn.at ? fullTime(props.turn.at) : ''));

/** A compact's summary is the conversation so far, folded: the first line until it is opened. */
const firstLine = computed(() => (props.turn.text || '').split('\n').find((l) => l.trim()) || '');

/** The person's and the agent's own messages copy whole, as they were written (markdown, not the drawn HTML). */
const copyable = computed(() => (props.turn.role === 'user' || props.turn.role === 'assistant') && !!(props.turn.text || '').trim());

/** Fast-path to `<UiRichText>` when no chat hooks are active or no `workbench:` fence appears. */
const hookSegments = computed(() => segmentsOf(props.turn.said ?? props.turn.text, props.turn.key));

function segmentsOf(text: string, turnKey: string): any[] | null {
  if ((props.turn.role !== 'assistant' && props.turn.role !== 'user') || !hasActiveChatHooks() || !hasWorkbenchFence(text)) {
    return null;
  }

  return parseChatBlocks(text, (md: string) => linkPaths(renderMarkdown(md)), { turnKey });
}
</script>

<template>
  <!--
    Addressed to the model rather than the person (another agent's message, a background task's
    notice): one muted line saying what it is, its words folded. Never "You", never prose.
  -->
  <Box
    v-if="turn.role === 'note' && turn.tone === 'quiet'"
    as="article"
    pad="1"
    compact
    data-turn-role="note"
    data-turn-tone="quiet"
  >
    <UiDisclosure v-if="turn.detail" v-model:open="detailOpen">
      <template #summary>
        <UiText size="xs" tone="muted" truncate>{{ turn.text }}</UiText>
      </template>
      <UiCode block wrap max-height="320px">{{ turn.detail }}</UiCode>
    </UiDisclosure>
    <UiText v-else size="xs" tone="muted">{{ turn.text }}</UiText>
  </Box>
  <Box
    v-else
    as="article"
    pad="3"
    :tone="turn.failed || turn.tone === 'error' || turn.tone === 'warning' ? 'warning' : turn.role === 'user' ? 'accent' : (turn.role === 'note' || turn.role === 'summary') ? 'transparent' : 'subtle'"
    bordered
    :border-style="(turn.role === 'note' || turn.role === 'summary' || turn.queued) ? 'dashed' : 'solid'"
    radius="card"
    :indent="turn.role === 'user' ? 'end' : 'none'"
    :max-width="turn.role === 'user' ? '78%' : '100%'"
    compact
    :data-turn-role="turn.role"
    data-copy-scope
  >
    <Stack gap="2">
      <Row
        gap="2"
        align="baseline"
        :justify="turn.role === 'user' ? 'end' : 'start'"
        wrap
      >
        <!-- Copy at the end away from who said it: the left of your own message, the right of the agent's. -->
        <template v-if="copyable && turn.role === 'user'">
          <UiCopyButton :text="turn.text" label="Copy message" selects="[data-copy-body]" reveal data-testid="chat-copy-message" />
          <Spacer />
        </template>
        <UiText size="xs" weight="semibold" :tone="turn.tone === 'error' ? 'error' : turn.tone === 'warning' ? 'attention' : 'muted'">{{ who }}</UiText>
        <UiText
          v-if="stamp"
          size="xs"
          tone="muted"
          :title="exact"
        >
          {{ stamp }}
        </UiText>
        <UiBadge
          v-if="badge"
          size="xs"
          :tone="badge.tone"
          :title="badge.title"
          data-testid="chat-turn-held"
        >
          {{ badge.word }}
        </UiBadge>
        <UiText v-else-if="state" size="xs" :tone="turn.failed ? 'error' : 'muted'">{{ state }}</UiText>
        <UiButton
          v-if="turn.failed && !turn.structured"
          variant="link"
          size="small"
          title="Nothing claude writes down mentions this message - not the transcript, not its input queue, not the submit hook. Usually it never reached the agent."
          @click="emit('resend', turn)"
        >
          send again
        </UiButton>
        <!-- Off the log, sending nothing: one that is no longer wanted. See `discard`. -->
        <UiButton
          v-if="turn.failed && !turn.structured"
          variant="link"
          size="small"
          title="Take it off the log, sending nothing"
          @click="emit('discard', turn)"
        >
          remove
        </UiButton>
        <template v-if="copyable && turn.role !== 'user'">
          <Spacer />
          <UiCopyButton :text="turn.text" label="Copy message" selects="[data-copy-body]" reveal data-testid="chat-copy-message" />
        </template>
      </Row>

      <!-- The model's thinking, when the transcript carries it. -->
      <UiDisclosure
        v-if="turn.thinking"
        v-model:open="thoughtOpen"
      >
        <template #summary>
          <UiText size="xs" tone="muted">Thinking</UiText>
        </template>
        <UiCode block wrap max-height="260px">{{ turn.thinking }}</UiCode>
      </UiDisclosure>

      <!--
        What it said and ran, under its thinking: each line of its words over the calls it made next. Two or
        more calls fold into one Commands row whose head says how many, what failed and what is running.
      -->
      <Stack v-for="b in blocks" :key="`block-${ b.key }`" gap="1" data-chat-block>
        <template v-for="seg in b.said" :key="seg.key">
          <UiRichText v-if="seg.kind === 'markdown' && seg.html" :html="seg.html" copyable />
          <ChatHookBlock
            v-else-if="seg.kind === 'hook'"
            :segment="seg"
            :turn="{ key: turn.key, at: turn.at, latest: Boolean(latest) }"
            :conversation="conversation || null"
          />
        </template>
        <UiDisclosure
          v-if="b.group.grouped"
          :open="cmdsShown(b.key)"
          @update:open="(on: boolean) => (cmdsOpen = { ...cmdsOpen, [b.key]: on })"
          indented
        >
          <template #summary>
            <UiText size="xs" tone="muted">{{ b.group.label }}</UiText>
            <UiText v-if="b.group.failed" size="xs" tone="error">{{ b.group.failed }} failed</UiText>
            <UiText v-if="b.group.ended" size="xs" tone="idle" data-testid="chat-group-ended">{{ b.group.ended }}</UiText>
            <template v-if="b.group.running && !cmdsShown(b.key)">
              <UiWorking size="sm" data-testid="chat-group-running" />
              <UiText size="xs" tone="accent" truncate>{{ b.group.running.label || b.group.running.name }}</UiText>
            </template>
            <ToolTime v-if="!cmdsShown(b.key)" :at="b.group.latest" last />
          </template>
          <Stack gap="1">
            <ChatToolRow
              v-for="call in b.rows"
              :key="call.id"
              :call="call"
              :tool-io="toolIo"
            />
          </Stack>
        </UiDisclosure>
        <Row v-if="b.group.grouped && !cmdsShown(b.key) && b.group.images.length" gap="2" wrap>
          <UiImage
            v-for="(image, i) in b.group.images"
            :key="i"
            :src="image"
            alt="image a command returned"
            width="180px"
            height="120px"
            fit="contain"
            radius="xs"
          />
        </Row>
        <ChatToolRow
          v-for="call in (b.group.grouped ? [] : b.rows)"
          :key="call.id"
          :call="call"
          :tool-io="toolIo"
        />
        <ChatAskRecord v-for="record in b.records || []" :key="record.key" :record="record" />
      </Stack>
      <!-- What an answered question or plan left, in place of its row; a subagent's permission, where it was answered. -->
      <ChatAskRecord v-for="record in turn.records || []" :key="record.key" :record="record" />
      <!-- The open card, when it is this turn's question or plan (ChatTurns passes it): where its record goes. -->
      <slot name="ask" />
      <!-- The subagents this turn started, said where they were started and kept live (SubagentLaunch). -->
      <SubagentLaunch v-for="l in launches" :key="`launch-${ l.call.id }`" :row="l.row" :data-launch="l.call.id" />
      <CredentialWait v-for="w in waits" :key="`wait-${ w.service }`" :wait="w" :latest="latest" />

      <!--
        A summary folds; everything else is the body. `UiRichText` styles markdown, links, code
        blocks, paths, and thumbnails consistently with ChatPane.
      -->
      <UiDisclosure
        v-if="turn.role === 'summary'"
        v-model:open="summaryOpen"
      >
        <template #summary>
          <UiText size="xs" tone="muted" truncate>{{ firstLine }}</UiText>
        </template>
        <UiRichText :html="turn.html" copyable />
      </UiDisclosure>
      <Stack
        v-else-if="hookSegments"
        gap="2"
        data-copy-body
      >
        <template
          v-for="seg in hookSegments"
          :key="seg.key"
        >
          <UiRichText
            v-if="seg.kind === 'markdown' && seg.html"
            :html="seg.html"
            copyable
          />
          <ChatHookBlock
            v-else-if="seg.kind === 'hook'"
            :segment="seg"
            :turn="{ key: turn.key, at: turn.at, latest: Boolean(latest) }"
            :conversation="conversation || null"
          />
        </template>
      </Stack>
      <UiRichText
        v-else-if="turn.html"
        :html="turn.html"
        :mono="turn.role === 'note'"
        :copyable="turn.role === 'assistant'"
        data-copy-body
      />
      <Row v-if="interrupted" gap="2" align="center" data-testid="chat-turn-interrupted">
        <UiText size="xs" tone="muted">{{ interrupted.words }}</UiText>
        <UiButton v-if="interrupted.canContinue" variant="link" size="small" data-testid="chat-continue-interrupted" @click="emit('continue')">Continue</UiButton>
      </Row>
      <!-- What a note carries under its line: a background agent's report, a command's output. -->
      <UiDisclosure
        v-if="turn.role === 'note' && turn.detail"
        v-model:open="detailOpen"
      >
        <template #summary>
          <UiText size="xs" tone="muted">Details</UiText>
        </template>
        <UiCode block wrap max-height="320px">{{ turn.detail }}</UiCode>
      </UiDisclosure>

      <Row v-if="turn.images.length" gap="2" wrap>
        <template v-for="(image, i) in turn.images" :key="`${ i }-${ image.slice(0, 40) }`">
          <UiImage
            v-if="image.startsWith('data:')"
            :src="image"
            alt="attached image"
            width="200px"
            height="140px"
            fit="contain"
            radius="xs"
          />
          <UiText v-else size="xs" tone="muted" mono>{{ image }}</UiText>
        </template>
      </Row>

      <!-- Why it was not sent, in agents-api's words, when its ack gave any, as in the drawer. -->
      <UiText v-if="turn.structured && turn.failed && turn.refused" size="sm" tone="error" data-testid="chat-turn-refused">{{ turn.refused }}</UiText>
      <!-- Not sent (BD-4): Send again, with Remove behind its caret, as in the drawer. -->
      <Row v-if="turn.structured && turn.failed" justify="end">
        <UiSplitButton
          variant="secondary"
          small
          :options="[{ id: 'again', label: 'Send again' }]"
          value="again"
          :menu="turn.lined ? [] : [{ id: 'remove', label: 'Remove' }]"
          label="Send again"
          testid="chat-turn-resend"
          @pick="onResendPick"
        >
          Send again
        </UiSplitButton>
      </Row>
    </Stack>
  </Box>
</template>
