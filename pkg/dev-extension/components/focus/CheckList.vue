<script setup lang="ts">
/**
 * The failing checks - and, as a card's surface, what they actually printed.
 *
 * Two places want this and they want it at two sizes: the badge on the facts line opens the names
 * in a popover, and the card whose entire subject is a red build has it as its surface.
 */
import { computed, ref, watch } from 'vue';
import {
  Box, Card, Row, Spacer, Stack, UiButton, UiChip, UiCode, UiLink, UiText,
} from '../../ui';
import SectionHead from './SectionHead.vue';
import AppIcon from '../icons/AppIcon.vue';
import CodeView from '../code/CodeView.vue';
import FileModal from '../code/FileModal.vue';
import { fromText } from '../code/rows';
import type { CodeRow } from '../code/rows';
import { ciFailureDetail, ciFailureLog } from '../../reviews';
import { checkReportFrom } from '../../focus-artifacts';
import type { CardCheck, CheckReport } from '../../focus-artifacts';

const props = withDefaults(defineProps<{
  /** The failures with names. Capped at six by `ciOf`; `failing` is how many there really are. */
  checks: CardCheck[];
  failing: number;
  /** Taking the room, as a card's surface, rather than sizing to its content in a popover. */
  surface?: boolean;
  /** The fact the card's 36px lede already said. See `claimed` in FocusCard. */
  claimed?: string;
  report?: CheckReport | null;
  /** Which pull request, so the other five checks' output can be read when somebody asks. */
  pr?: number;
}>(), {
  surface: false, claimed: '', report: null, pr: 0,
});

const count = () => {
  if (props.checks.length < props.failing) {
    return `first ${ props.checks.length } of ${ props.failing }`;
  }

  return props.claimed === 'checks' ? '' : String(props.failing);
};

const reports = ref<Record<number, CheckReport | null>>({});
const pickedAt = ref(-1);
const pickedName = ref('');
const reading = ref(0);
const failed = ref('');
const whole = ref(false);
const notesOpen = ref(false);

async function read(check: CardCheck) {
  if (!check.id || !props.pr || reports.value[check.id] !== undefined) {
    return;
  }
  reading.value = check.id;
  failed.value = '';
  try {
    const got = checkReportFrom(await ciFailureDetail(props.pr, check.id));

    reports.value = { ...reports.value, [check.id]: got };
  } catch (e) {
    failed.value = (e as Error)?.message || String(e);
  } finally {
    if (reading.value === check.id) {
      reading.value = 0;
    }
  }
}

function pick(at: number) {
  const check = props.checks[at];

  if (!check) {
    return;
  }
  pickedAt.value = at;
  pickedName.value = check.name;
  whole.value = false;
  notesOpen.value = false;
  failed.value = '';
  read(check);
}

watch(() => [props.report, props.checks, props.pr] as const, () => {
  if (props.report?.id) {
    reports.value = { ...reports.value, [props.report.id]: props.report };
  }
  if (pickedAt.value >= 0 && props.checks[pickedAt.value]?.name === pickedName.value) {
    return;
  }

  const first = props.checks.findIndex((check) => check.id && check.id === props.report?.id);
  const at = first >= 0 ? first : props.checks.findIndex((check) => check.id);

  pickedAt.value = at;
  pickedName.value = at >= 0 ? props.checks[at].name : '';
  whole.value = false;
  notesOpen.value = false;
  failed.value = '';
  if (props.surface && at >= 0) {
    read(props.checks[at]);
  }
}, { immediate: true });

const picked = computed(() => (pickedAt.value >= 0 ? props.checks[pickedAt.value] || null : null));
const shown = computed<CheckReport | null>(() => (picked.value?.id ? reports.value[picked.value.id] || null : null));
const said = computed(() => shown.value?.title || picked.value?.detail || '');

const notes = computed(() => {
  const all = shown.value?.annotations || [];

  return notesOpen.value ? all : all.slice(0, 3);
});
const notesHidden = computed(() => Math.max(0, (shown.value?.annotations || []).length - notes.value.length));

const rows = computed<CodeRow[]>(() => {
  const got = shown.value;

  if (!got?.text) {
    return [];
  }
  const hit = new Set(got.hits);

  return fromText(got.text, '', got.at || 1)
    .map((row, i) => (hit.has(i + 1) ? { ...row, marked: true } : row));
});

const where = computed(() => {
  const got = shown.value;

  if (!got || !rows.value.length) {
    return '';
  }
  if (!got.lines || got.lines <= rows.value.length) {
    return `${ rows.value.length } lines`;
  }

  return got.matched
    ? `${ rows.value.length } of ${ got.lines.toLocaleString() } lines, around the failure`
    : `the last ${ rows.value.length } of ${ got.lines.toLocaleString() } lines`;
});

const mark = computed<[number, number] | null>(() => {
  const got = shown.value;

  if (!got?.hits.length || !got.at) {
    return null;
  }

  return [got.at + got.hits[0] - 1, got.at + got.hits[got.hits.length - 1] - 1];
});

async function readWholeLog(): Promise<string> {
  const got = shown.value;

  if (!got || !props.pr) {
    return '';
  }
  const data = await ciFailureLog(props.pr, got.id);

  return String(data?.text || '');
}

function shortName(name: string): string {
  const open = name.indexOf('(');
  const inner = open > 0 ? name.slice(open + 1).replace(/\)\s*$/, '').trim() : '';

  return inner || name;
}

const asOutput = computed(() => props.surface && Boolean(picked.value));
</script>

<template>
  <Stack gap="2" :fill="surface">
    <SectionHead
      :label="asOutput ? 'Why it is failing' : 'Failing checks'"
      icon="cross"
      :count="count()"
    >
      <UiCode v-if="asOutput && picked" :title="picked.name">{{ picked.name }}</UiCode>

      <UiLink
        v-if="asOutput && picked?.url"
        :href="picked.url"
        external
        tone="muted"
        :title="`Open ${ picked.name } on GitHub`"
      >
        <Row gap="1" align="center">
          <UiText size="xs" tone="muted">Open the run</UiText>
          <AppIcon name="arrow-right" :size="12" />
        </Row>
      </UiLink>
    </SectionHead>

    <template v-if="asOutput">
      <Box v-if="checks.length > 1" as="nav" scroll="x" aria-label="The failing checks">
        <Row gap="2" align="center">
          <UiChip
            v-for="(check, n) in checks"
            :key="check.name"
            size="xs"
            :tone="n === pickedAt ? 'error' : 'default'"
            :selected="n === pickedAt"
            :title="check.id ? check.name : `${ check.name } — a status rather than a job, with no output to read here`"
            :aria-pressed="n === pickedAt ? 'true' : 'false'"
            @click="pick(n)"
          >
            <UiText size="xs" mono truncate>{{ shortName(check.name) }}</UiText>
          </UiChip>
        </Row>
      </Box>

      <Box fill scroll="y">
        <Stack gap="2">
          <UiText v-if="said" as="p" size="sm">{{ said }}</UiText>

          <Stack v-if="notes.length" gap="1">
            <Row v-for="(note, n) in notes" :key="n" gap="2" align="baseline" wrap>
              <UiText v-if="note.path" size="xs" tone="error" mono>{{ note.path }}{{ note.line ? `:${ note.line }` : '' }}</UiText>
              <UiText size="xs" tone="muted">{{ note.message }}</UiText>
            </Row>

            <Row v-if="notesHidden" justify="start">
              <UiButton variant="tertiary" size="small" @click="notesOpen = true">
                <Row gap="1" align="center">
                  <AppIcon name="chevron-down" :size="12" />
                  <UiText size="xs">and {{ notesHidden }} more</UiText>
                </Row>
              </UiButton>
            </Row>
          </Stack>

          <CodeView
            v-if="rows.length"
            :rows="rows"
            :label="where"
            :expandable="Boolean(shown && shown.lines > rows.length)"
            expand-label="See the whole log"
            @expand="whole = true"
          />

          <UiText v-else-if="reading" as="p" size="sm" tone="muted">Reading what it printed…</UiText>
          <UiText v-else-if="failed" as="p" size="sm" tone="error">{{ failed }}</UiText>
          <UiCode v-else-if="shown?.summary" block>{{ shown.summary }}</UiCode>
          <UiText v-else-if="!picked?.id" as="p" size="sm" tone="muted">
            This one is a status rather than a job, so there is nothing it printed. Open the run to see it.
          </UiText>
          <UiText v-else as="p" size="sm" tone="muted">This check kept no log. Open the run to see what it did.</UiText>
        </Stack>
      </Box>
    </template>

    <Box v-else :fill="surface" :scroll="surface ? 'y' : 'none'">
      <Stack gap="1">
        <template v-for="check in checks" :key="check.name">
          <UiLink
            v-if="check.url"
            :href="check.url"
            external
            tone="default"
          >
            <Card pad="2" gap="1" interactive>
              <Row gap="2" align="center">
                <UiText size="xs" mono>{{ check.name }}</UiText>
                <Spacer />
                <AppIcon name="arrow-right" :size="12" />
              </Row>
              <UiText v-if="check.detail" size="xs" tone="muted">{{ check.detail }}</UiText>
            </Card>
          </UiLink>
          <Card v-else pad="2" gap="1">
            <UiText size="xs" mono>{{ check.name }}</UiText>
            <UiText v-if="check.detail" size="xs" tone="muted">{{ check.detail }}</UiText>
          </Card>
        </template>
      </Stack>
    </Box>

    <FileModal
      v-if="whole && picked"
      :path="picked.name"
      :at="shown?.jobId ? `job ${ shown.jobId }` : 'the job log'"
      :mark="mark"
      :load="readWholeLog"
      @close="whole = false"
    />
  </Stack>
</template>
