<script setup lang="ts">
/**
 * One run of an automation: how it went, and everything it said.
 *
 * A script's is its output, tailed live while it runs - stdout and stderr together, as the
 * wrapper wrote them - with the script and the event it was given below. An agent's is its
 * conversation, the same chat the drawer shows, with the prompt it opened with; its result is the
 * last thing it said. Watched rather than fetched, so a run that is still going keeps moving.
 */
import {
  computed, nextTick, onBeforeUnmount, onMounted, ref, watch as vueWatch
} from 'vue';
import { watch } from '../../events';
import { runPath, stopRun, duration, stamp } from '../../automations';
import type { RunAnswer } from '../../automations';
import InlineChat from '../chat/InlineChat.vue';
import {
  Box,
  Card,
  Row,
  Section,
  Stack,
  UiButton,
  UiCode,
  UiFacts,
  UiLink,
  UiText,
} from '../../ui';
import { exitNote } from '../../dev-api/automation-rules.mjs';
import { RUN_LIVE_STATES } from '../../automation-run-state.mjs';
import { runLine, runNote, runSaid } from '../../automation-words.mjs';
import { room, takeOut, watchRoom } from '../../room';
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE
} from '../../config/constants';

const props = defineProps<{ runId: string }>();
const emit = defineEmits<{ (e: 'event', id: string): void }>();

const answer = ref<RunAnswer | null>(null);
const error = ref('');
/** Why the last Stop was refused: the log stays, and it is said beside the button. */
const stopError = ref('');
const stopping = ref(false);
const pre = ref<HTMLElement | null>(null);
const show = ref<{ script: boolean; prompt: boolean; event: boolean }>({ script: false, prompt: false, event: false });
let stop: (() => void) | null = null;
/** Whether the output was scrolled to its end, so new lines keep it there and a reader scrolled up is left alone. */
let pinned = true;

function subscribe(id: string) {
  stop?.();
  answer.value = null;
  error.value = '';
  stopError.value = '';
  stop = watch(runPath(id), (value) => {
    if (value?.error) {
      error.value = value.error;

      return;
    }
    const el = (pre.value as any)?.$el || pre.value; // eslint-disable-line @typescript-eslint/no-explicit-any

    error.value = '';
    pinned = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    answer.value = value;
    nextTick(() => {
      const target = (pre.value as any)?.$el || pre.value; // eslint-disable-line @typescript-eslint/no-explicit-any

      if (pinned && target) {
        target.scrollTop = target.scrollHeight;
      }
    });
  }, { every: 2000 });
}

vueWatch(() => props.runId, (id) => subscribe(id), { immediate: true });
let stopRoom: (() => void) | null = null;

onMounted(() => {
  stopRoom = watchRoom();
});
onBeforeUnmount(() => {
  stop?.();
  stopRoom?.();
});

const run = computed(() => answer.value?.run || null);
const live = computed(() => !!run.value && RUN_LIVE_STATES.includes(run.value.state));
/** What it waits in line as, or null: it runs by itself, and until then there is nothing to stop. */
const line = computed(() => runLine(run.value, room.state === 'read' ? room.capacity : null));
const said = computed(() => runSaid(run.value, line.value));

/** A review's workspace: where the review is read. */
const workspaceTo = computed(() => (run.value?.workspace ? {
  name: WORKSPACE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: run.value.workspace },
} : null));
const took = computed(() => (run.value ? duration(run.value) : ''));

const verdict = computed(() => {
  const r = run.value;

  if (!r) {
    return '';
  }
  if (line.value) {
    return runNote(r, line.value);
  }
  if (r.kind === 'script' && typeof r.exitCode === 'number') {
    return r.exitCode === 0 ? 'exit 0' : `${ exitNote(r.exitCode) } (exit ${ r.exitCode })`;
  }

  return runNote(r);
});

const eventJson = computed(() => {
  try {
    return JSON.stringify(JSON.parse(answer.value?.event || '{}'), null, 2);
  } catch {
    return answer.value?.event || '';
  }
});

/** Stop it, or take it out of line while it waits. */
async function stopIt() {
  const waits = line.value;

  stopping.value = true;
  stopError.value = '';
  try {
    await (waits ? takeOut([waits.id]) : stopRun(props.runId));
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    stopError.value = `${ waits ? 'Not taken out of line' : 'Not stopped' }: ${ e?.message || e }`;
  } finally {
    stopping.value = false;
  }
}

const factRows = computed(() => {
  const r = run.value;

  if (!r) {
    return [];
  }
  const rows: Array<{ k: string; v: string }> = [
    { k: 'State', v: said.value.word },
    { k: line.value ? 'In line since' : 'Started', v: line.value ? stamp(r.startedAt) : `${ stamp(r.startedAt) } · ${ took.value }${ live.value ? ' so far' : '' }` },
    { k: 'By', v: r.trigger || '' },
  ];

  if (r.kind === 'agent') {
    rows.push({ k: 'Conversation', v: r.conversation || '…' });
  }
  if (r.kind === 'review' && r.pr) {
    rows.push({ k: 'Pull request', v: `${ r.pr.repo }#${ r.pr.number }` });
  }
  if (r.kind === 'review') {
    rows.push({ k: 'Workspace', v: r.workspace || '' });
  }

  return rows;
});
</script>

<template>
  <Box
    pad="4"
    scroll="both"
    fill
    data-testid="automation-run-log"
  >
    <Stack gap="3">
      <UiText
        v-if="error"
        as="p"
        tone="error"
      >
        {{ error }}
      </UiText>
      <UiText
        v-else-if="!run"
        as="p"
        tone="muted"
      >
        Reading the run…
      </UiText>
      <template v-else>
        <UiFacts
          layout="tiles"
          :rows="factRows"
        >
          <template #value:State>
            <Row
              gap="2"
              align="baseline"
              wrap
            >
              <UiText
                size="xs"
                weight="semibold"
                :tone="said.tone"
              >
                {{ said.word }}
              </UiText>
              <UiText
                v-if="verdict"
                size="xs"
                tone="muted"
              >
                {{ verdict }}
              </UiText>
            </Row>
          </template>
          <template #value:By>
            <UiButton
              v-if="run.event"
              variant="link"
              size="small"
              :title="run.event.title"
              @click="emit('event', run.event.id)"
            >
              {{ run.event.name }} · {{ run.event.subject }}
            </UiButton>
            <UiText
              v-else
              size="sm"
            >
              {{ run.trigger }}<template v-if="run.context && run.context.name">
                · {{ run.context.event || 'changed' }} {{ run.context.name }}
              </template>
            </UiText>
          </template>
          <template #value:Conversation>
            <UiCode>{{ run.conversation || '…' }}</UiCode>
          </template>
          <template #value:Pull request>
            <UiLink
              v-if="run.pr"
              :href="`https://github.com/${ run.pr.repo }/pull/${ run.pr.number }`"
              external
            >
              {{ run.pr.repo }}#{{ run.pr.number }}
            </UiLink>
          </template>
          <template #value:Workspace>
            <UiLink
              v-if="workspaceTo"
              :to="workspaceTo"
            >
              {{ run.workspace }}
            </UiLink>
            <UiText
              v-else
              size="sm"
              tone="muted"
            >
              {{ run.state === 'requested' || line ? 'waiting to start' : '…' }}
            </UiText>
          </template>
        </UiFacts>

        <Row
          v-if="line"
          gap="2"
          align="center"
          justify="end"
          wrap
        >
          <UiText
            v-if="stopError"
            size="xs"
            tone="error"
            role="alert"
          >
            {{ stopError }}
          </UiText>
          <UiButton
            variant="secondary"
            size="small"
            :loading="stopping"
            data-testid="automation-run-take-out"
            @click="stopIt"
          >
            Take it out of line
          </UiButton>
        </Row>
        <Card
          v-if="run.result"
          tone="accent"
          pad="3"
        >
          <Section
            variant="label"
            level="4"
            title="Result"
            gap="1"
          >
            <UiText
              as="p"
              size="sm"
            >
              {{ run.result }}
            </UiText>
          </Section>
        </Card>

        <Section
          v-if="run.kind === 'script'"
          variant="label"
          level="4"
          title="Output"
          gap="3"
        >
          <template #badges>
            <UiText
              size="xs"
              tone="muted"
            >
              {{ answer.size ? `${ Math.round(answer.size / 1024 * 10) / 10 } KB` : 'nothing yet' }}{{ answer.truncated ? ' · the last 256 KB' : '' }}
            </UiText>
          </template>
          <template #actions>
            <UiText
              v-if="stopError && !line"
              size="xs"
              tone="error"
              role="alert"
            >
              {{ stopError }}
            </UiText>
            <UiButton
              v-if="live && !line"
              variant="secondary"
              size="small"
              :disabled="stopping"
              data-testid="automation-run-stop"
              @click="stopIt"
            >
              {{ stopping ? 'Stopping' : 'Stop' }}
            </UiButton>
          </template>
          <UiCode
            ref="pre"
            block
            data-testid="automation-run-output"
          >
            {{ answer.output || (line ? 'It has not run yet.' : (live ? 'Waiting for output…' : 'It printed nothing.')) }}
          </UiCode>
          <UiButton
            variant="link"
            size="small"
            @click="show.script = !show.script"
          >
            {{ show.script ? '▾' : '▸' }} The script it ran
          </UiButton>
          <UiCode
            v-if="show.script"
            block
          >
            {{ answer.script }}
          </UiCode>
        </Section>

        <UiText
          v-else-if="run.kind === 'review'"
          as="p"
          size="sm"
          tone="muted"
        >
          What My Work's Review button does, started by the in-cluster API: the <UiCode>pr-{{ run.pr ? run.pr.number : '' }}</UiCode> workspace, and the my-pr-full-review skill in a conversation there.
          <template v-if="workspaceTo">
            The review's own panel and its conversation are in
            <UiLink :to="workspaceTo">
              {{ run.workspace }}
            </UiLink>.
          </template>
        </UiText>

        <template v-else>
          <UiButton
            variant="link"
            size="small"
            @click="show.prompt = !show.prompt"
          >
            {{ show.prompt ? '▾' : '▸' }} The prompt it opened with
          </UiButton>
          <UiCode
            v-if="show.prompt"
            block
          >
            {{ answer.prompt }}
          </UiCode>
          <Box
            v-if="run.conversation"
            bordered
            radius="ctl"
            fill
          >
            <InlineChat
              :session="run.conversation"
              :title="run.conversation"
            />
          </Box>
          <UiText
            v-else
            as="p"
            size="sm"
            tone="muted"
          >
            {{ line ? 'Its conversation starts when it runs.' : (run.state === 'failed' || run.state === 'skipped' ? 'No conversation was made.' : 'Opening the conversation…') }}
          </UiText>
        </template>

        <UiButton
          variant="link"
          size="small"
          @click="show.event = !show.event"
        >
          {{ show.event ? '▾' : '▸' }} The event it was given
        </UiButton>
        <UiCode
          v-if="show.event"
          block
        >
          {{ eventJson }}
        </UiCode>
      </template>
    </Stack>
  </Box>
</template>
