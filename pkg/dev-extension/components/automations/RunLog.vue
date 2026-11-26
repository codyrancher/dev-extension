<script setup lang="ts">
/**
 * One run of an automation: how it went, and everything it said.
 *
 * A script's is its output, tailed live while it runs - stdout and stderr together, as the
 * wrapper wrote them - with the script and the event it was given below. An agent's is its
 * conversation, the same chat the drawer shows, with the prompt it opened with; its result is the
 * last thing it said. Watched rather than fetched, so a run that is still going keeps moving.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch as vueWatch } from 'vue';
import { watch } from '../../events';
import { runPath, stopRun, duration, stamp } from '../../automations';
import type { RunAnswer } from '../../automations';
import InlineChat from '../focus/InlineChat.vue';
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
import {
  DEV_PRODUCT, BLANK_CLUSTER, WORKSPACE_ROUTE
} from '../../config/constants';

const props = defineProps<{ runId: string }>();
const emit = defineEmits<{ (e: 'event', id: string): void }>();

const answer = ref<RunAnswer | null>(null);
const error = ref('');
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
  stop = watch(runPath(id), (value) => {
    if (value?.error) {
      error.value = value.error;

      return;
    }
    const el = (pre.value as any)?.$el || pre.value; // eslint-disable-line @typescript-eslint/no-explicit-any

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
onBeforeUnmount(() => stop?.());

const run = computed(() => answer.value?.run || null);
const live = computed(() => !!run.value && ['requested', 'starting', 'running', 'waiting'].includes(run.value.state));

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
  if (r.kind === 'script' && typeof r.exitCode === 'number') {
    return r.exitCode === 0 ? 'exit 0' : `${ exitNote(r.exitCode) } (exit ${ r.exitCode })`;
  }

  return r.note || '';
});

const eventJson = computed(() => {
  try {
    return JSON.stringify(JSON.parse(answer.value?.event || '{}'), null, 2);
  } catch {
    return answer.value?.event || '';
  }
});

async function stopIt() {
  stopping.value = true;
  try {
    await stopRun(props.runId);
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    error.value = e?.message || String(e);
  } finally {
    stopping.value = false;
  }
}

function stateTone(state: string) {
  if (state === 'done') {
    return 'done';
  }
  if (state === 'failed') {
    return 'error';
  }
  if (state === 'running' || state === 'starting') {
    return 'accent';
  }
  if (state === 'waiting') {
    return 'attention';
  }

  return 'muted';
}

const factRows = computed(() => {
  const r = run.value;

  if (!r) {
    return [];
  }
  const rows: Array<{ k: string; v: string }> = [
    { k: 'State', v: r.state },
    { k: 'Started', v: `${ stamp(r.startedAt) } · ${ took.value }${ live.value ? ' so far' : '' }` },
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
                :tone="stateTone(run.state)"
              >
                {{ run.state }}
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
              {{ run.state === 'requested' ? 'waiting to start' : '…' }}
            </UiText>
          </template>
        </UiFacts>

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
            <UiButton
              v-if="live"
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
            {{ answer.output || (live ? 'Waiting for output…' : 'It printed nothing.') }}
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
            {{ run.state === 'failed' ? 'No conversation was made.' : 'Opening the conversation…' }}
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
