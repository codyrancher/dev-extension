<script setup lang="ts">
/**
 * Everything running beside a conversation, in one place: its subagents, background shells and
 * Monitors (panelOf, subagents.mjs). Needs you first, then what is working (longest running
 * first), then what is done (the newest five, then the rest on request), then what was stopped
 * and what ended before this turn, both folded. Past fifteen rows a field filters them by name,
 * type or state.
 *
 * It floats under its control - in line, two dozen rows pushed the history and the composer off a
 * phone's screen (2026-11-27) - and is a sheet along the bottom on a phone. Its height is capped at
 * the host's `maxHeight` (60% of the chat's body) and it scrolls inside.
 */
import {
  computed, onBeforeUnmount, ref, watch,
} from 'vue';
import {
  Box, Row, Stack, UiButton, UiDisclosure, UiIcon, UiInput, UiNavItem, UiText,
} from '../../ui';
import DevPopover from '../DevPopover.vue';
import SubagentRow from './SubagentRow.vue';
import { FILTER_FROM, panelOf } from '../../subagents.mjs';

const props = withDefaults(defineProps<{
  open: boolean;
  /** The control it hangs from. */
  anchor: any;
  rows: any[];
  /** When the person's current turn began: what ended before it folds into Earlier. */
  turnAt?: string;
  /** The row whose transcript is on show, '' for the main conversation. */
  current?: string;
  /** A phone: along the bottom of the screen rather than under the control. */
  sheet?: boolean;
  /** At most this tall, a CSS length. */
  maxHeight?: string;
  /** Whether "Main conversation" heads it: a host that can show a subagent's transcript. */
  viewable?: boolean;
  /** The panel's element id, for its control's `aria-controls`. */
  panelId?: string;
  /** Which side of its control it opens on first: `above` for a control just over the composer. */
  side?: 'below' | 'above';
}>(), {
  turnAt: '', current: '', sheet: false, maxHeight: '60vh', viewable: true, panelId: '', side: 'below',
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'view', id: string): void;
}>();

const filter = ref('');
const doneShown = ref(5);
const now = ref(Date.now());
const sections = computed(() => panelOf(props.rows, { filter: filter.value, doneShown: doneShown.value, turnAt: props.turnAt }));
const folded = ref<Record<string, boolean>>({});
const isFolded = (key: string, byDefault: boolean) => folded.value[key] ?? byDefault;

// Elapsed times move while it is open, every second, and not at all while it is shut.
let tick: ReturnType<typeof setInterval> | null = null;

watch(() => props.open, (open) => {
  if (tick) {
    clearInterval(tick);
    tick = null;
  }
  if (open) {
    now.value = Date.now();
    doneShown.value = 5;
    tick = setInterval(() => {
      now.value = Date.now();
    }, 1000);
  }
}, { immediate: true });
onBeforeUnmount(() => tick && clearInterval(tick));

function view(id: string) {
  emit('view', id);
  emit('close');
}
</script>

<template>
  <DevPopover
    :id="panelId || undefined"
    align="start"
    role="dialog"
    aria-label="Background work"
    :open="open"
    :anchor="anchor"
    :side="side"
    :sheet="sheet"
    @close="emit('close')"
  >
    <Box
      pad="1"
      scroll="y"
      :max-height="maxHeight"
      min-width="min(380px, calc(100vw - 32px))"
      max-width="min(600px, calc(100vw - 16px))"
      data-testid="subagent-panel"
    >
      <Stack gap="1">
        <UiInput
          v-if="rows.length > FILTER_FROM"
          v-model="filter"
          icon="icon-search"
          clearable
          placeholder="Filter by name, type or state"
          aria-label="Filter the background work"
          data-testid="subagent-filter"
        />
        <UiNavItem
          v-if="viewable"
          as="button"
          :current="!current"
          data-testid="subagent-main"
          @click="view('main')"
        >
          <template #glyph>
            <UiIcon name="icon-comment" size="sm" tone="muted" />
          </template>
          <template #name>
            <UiText size="sm" weight="semibold">Main conversation</UiText>
          </template>
        </UiNavItem>
        <template v-for="s in sections" :key="s.key">
          <UiDisclosure
            v-if="s.folded"
            :open="!isFolded(s.key, true)"
            :data-testid="`subagent-section-${ s.key }`"
            @toggle="folded[s.key] = !isFolded(s.key, true)"
          >
            <template #summary>
              <UiText size="xs" tone="muted" weight="semibold">{{ s.title }} ({{ s.rows.length }})</UiText>
            </template>
            <Stack gap="1">
              <SubagentRow v-for="r in s.rows" :key="r.id" :row="r" :now="now" :current="current === r.id" :viewable="viewable" @view="view" />
            </Stack>
          </UiDisclosure>
          <Stack v-else gap="1" :data-testid="`subagent-section-${ s.key }`">
            <UiText size="xs" tone="muted" weight="semibold">{{ s.title }} ({{ s.rows.length + s.hidden }})</UiText>
            <SubagentRow v-for="r in s.rows" :key="r.id" :row="r" :now="now" :current="current === r.id" :viewable="viewable" @view="view" />
            <Row v-if="s.hidden">
              <UiButton variant="link" size="small" data-testid="subagent-done-more" @click="doneShown += s.hidden">Show {{ s.hidden }} more</UiButton>
            </Row>
          </Stack>
        </template>
        <UiText v-if="!sections.length" size="sm" tone="muted">{{ filter ? 'Nothing matches.' : 'Nothing is running.' }}</UiText>
      </Stack>
    </Box>
  </DevPopover>
</template>
