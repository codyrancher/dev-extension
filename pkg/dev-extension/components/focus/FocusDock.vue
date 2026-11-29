<script setup lang="ts">
/**
 * What else is running, behind one status badge in the deck's top-right corner.
 */
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  Box, Card, Divider, Row, Spacer, Stack, UiBadge, UiChip, UiDot, UiText,
} from '../../ui';
import AppIcon from '../icons/AppIcon.vue';
import DevPopover from '../DevPopover.vue';
import { hoverOpen } from '../hover-open';
import type { IconName } from '../icons/icons';
import type { DockRow, DockSection } from './dock';

const props = withDefaults(defineProps<{
  /** What the badge is, for the title and for a screen reader. */
  label: string;
  sections: DockSection[];
  icon?: IconName;
}>(), {
  icon: 'server',
});

const emit = defineEmits<{
  (e: 'open', value: { id: string; section: string }): void;
  (e: 'act', value: { row: DockRow; action: string; section: string }): void;
}>();

const sure = ref('');

function press(section: string, row: DockRow, action: { id: string; danger?: boolean }) {
  const key = `${ section }:${ row.id }:${ action.id }`;

  if (action.danger && sure.value !== key) {
    sure.value = key;

    return;
  }
  sure.value = '';
  emit('act', { row, action: action.id, section });
}

const open = ref(false);
const mark = ref<HTMLElement | null>(null);

const hover = hoverOpen(() => {
  open.value = true;
}, () => {
  open.value = false;
});

onBeforeUnmount(hover.cancel);

const shown = computed(() => props.sections.map((section) => {
  const rows = [...section.rows].sort((a, b) => Number(b.up) - Number(a.up) || a.name.localeCompare(b.name));

  return { ...section, rows, live: rows.filter((row) => row.up).length };
}));

const status = computed<{ tone: 'needs' | 'bad' | 'busy' | 'good' | 'muted'; text: string }>(() => {
  const rows = shown.value.flatMap((section) => section.rows);
  const needs = rows.filter((row) => row.tone === 'needs').length;
  const bad = rows.filter((row) => row.bad || row.tone === 'bad').length;
  const live = rows.filter((row) => row.up).length;

  if (needs) {
    return { tone: 'needs', text: `${ needs } need${ needs === 1 ? 's' : '' } you` };
  }
  if (bad) {
    return { tone: 'bad', text: `${ bad } failing` };
  }
  if (rows.some((row) => row.tone === 'busy')) {
    return { tone: 'busy', text: `${ live } running` };
  }

  return { tone: live ? 'good' : 'muted', text: live ? `${ live } running` : 'Nothing running' };
});

const summary = computed(() => shown.value.map((section) => `${ section.label }: ${ section.live } of ${ section.rows.length } up`).join(' · '));

function uiTone(tone?: string): 'accent' | 'error' | 'working' | 'done' | 'muted' {
  if (tone === 'needs') {
    return 'accent';
  }
  if (tone === 'bad') {
    return 'error';
  }
  if (tone === 'busy') {
    return 'working';
  }

  return tone === 'good' ? 'done' : 'muted';
}
</script>

<template>
  <Box @mouseenter="hover.enter" @mouseleave="hover.leave">
    <UiChip
      ref="mark"
      size="sm"
      :selected="open"
      :title="summary"
      :aria-label="`${ label }: ${ status.text }. ${ summary }`"
      :aria-expanded="open ? 'true' : 'false'"
      @click="hover.cancel(); open = !open"
    >
      <AppIcon :name="icon" :size="15" />
      <UiDot :tone="uiTone(status.tone)" :pulse="status.tone === 'busy'" />
      <UiText size="sm">{{ status.text }}</UiText>
    </UiChip>

    <DevPopover
      focus
      role="dialog"
      :aria-label="label"
      :open="open"
      :anchor="(mark as any)?.$el || mark"
      :holds="false"
      @close="open = false"
      @mouseenter="hover.enter"
      @mouseleave="hover.leave"
    >
      <Box scroll="y" max-width="340px">
        <Stack gap="3">
          <template v-for="(section, idx) in shown" :key="section.key">
            <Divider v-if="idx > 0" />
            <Stack gap="2">
              <Row gap="2" align="baseline">
                <UiText size="sm" weight="semibold">{{ section.label }}</UiText>
                <Spacer />
                <UiText size="xs" tone="muted">{{ section.live }} of {{ section.rows.length }} up</UiText>
              </Row>

              <Stack v-if="section.rows.length" gap="1">
                <Stack v-for="row in section.rows" :key="row.id" gap="1">
                  <Card
                    as="button"
                    type="button"
                    row
                    interactive
                    pad="2"
                    gap="2"
                    :selected="Boolean(section.here && (row.id === section.here || row.name === section.here))"
                    @click="emit('open', { id: row.id, section: section.key })"
                  >
                    <UiDot size="sm" :tone="row.bad ? 'error' : (row.up ? 'done' : 'muted')" />
                    <UiText size="xs" mono truncate>{{ row.name }}</UiText>
                    <UiBadge v-if="section.here && (row.id === section.here || row.name === section.here)" size="xs" tone="accent">this card</UiBadge>
                    <Spacer />
                    <UiText size="xs" :tone="uiTone(row.tone)">{{ row.state }}</UiText>
                  </Card>

                  <Row v-if="row.actions && row.actions.length" gap="1">
                    <UiChip
                      v-for="action in row.actions"
                      :key="action.id"
                      size="xs"
                      :tone="action.danger ? 'error' : 'default'"
                      :selected="sure === `${ section.key }:${ row.id }:${ action.id }`"
                      :title="sure === `${ section.key }:${ row.id }:${ action.id }` ? `${ action.label } — press again` : action.label"
                      @click="press(section.key, row, action)"
                    >
                      <AppIcon :name="(action.icon as never)" :size="12" />
                    </UiChip>
                  </Row>

                  <UiText v-if="row.note" as="p" size="xs" tone="muted">{{ row.note }}</UiText>

                  <Row v-if="section.meters && row.room" gap="3" wrap>
                    <Row v-for="meter in row.room" :key="meter.label" gap="1" align="center" :title="`${ meter.label }: ${ meter.text }`">
                      <UiText size="xs" tone="muted">{{ meter.label }}</UiText>
                      <UiBadge size="xs" tone="done">{{ meter.text }}</UiBadge>
                    </Row>
                  </Row>
                </Stack>
              </Stack>

              <UiText v-else as="p" size="sm" tone="muted">{{ section.empty || 'Nothing here yet.' }}</UiText>
            </Stack>
          </template>
        </Stack>
      </Box>
    </DevPopover>
  </Box>
</template>
