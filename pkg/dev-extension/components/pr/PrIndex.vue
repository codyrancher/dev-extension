<script setup lang="ts">
// The index of a pull request's comments: every thread, every comment under it, and every one of
// the person's own comments not yet sent, each a press away from where it is on the page.
//
// It answers the three questions somebody opens a pull request with - what is there, what is still
// open, and what of mine is not sent yet - as three filters over one list, so the counts on them are
// the answer before anything is pressed. The entries come from pr-view.mjs `indexEntries`; this only
// draws them and says which was pressed.
import { computed, onBeforeUnmount, ref } from 'vue';
import { isNarrow, onNarrowChange } from '../../design/narrow';
import {
  Box, Divider, Stack, UiBadge, UiChip, UiHeading, UiNavItem, UiText
} from '../../ui';
import { UiPath } from '../../ui/code';
import { filterEntries } from './pr-view.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const props = withDefaults(defineProps<{
  entries: Json[];
  filter?: string;
  /** The entry the person was last sent to, drawn as the current one. */
  current?: string;
  /** Discussions with an agent found for this pull request: `{ key, anchor, where, open }`. */
  discussions?: Json[];
  /** The person's last review (pr-view.mjs sinceReviewOf), for the "Since your review" filter; null hides it. */
  since?: Json | null;
  /**
   * Next up's findings sheet (2026-11-27): the list alone. Its tabs and segments already choose what is
   * listed, so no filter chips, no "nothing here" line and no keyboard help.
   */
  compact?: boolean;
}>(), {
  filter: 'all', current: '', discussions: () => [], since: null, compact: false,
});

const emit = defineEmits<{
  (e: 'update:filter', filter: string): void;
  (e: 'pick', entry: Json): void;
  (e: 'reopen', discussion: Json): void;
}>();

// A phone's filter chips are touch targets: the larger chip, at least 44px wide (Next up's findings sheet, 2026-11-27).
const narrow = ref(isNarrow());
const stopNarrow = onNarrowChange((now) => {
  narrow.value = now;
});

onBeforeUnmount(stopNarrow);

const filters = computed(() => [
  { id: 'all', label: 'All', count: props.entries.length },
  { id: 'unresolved', label: 'Unresolved', count: filterEntries(props.entries, 'unresolved').length },
  { id: 'pending', label: 'Pending', count: filterEntries(props.entries, 'pending').length },
  // Next up's findings modal (2026-11-27): what others said after your last review.
  ...(props.since ? [{ id: 'since-review', label: 'Since your review', count: filterEntries(props.entries, 'since-review', props.since).length }] : []),
]);

const shown = computed(() => filterEntries(props.entries, props.filter, props.since));

const EMPTY: Record<string, string> = {
  all:        'Nobody has commented yet.',
  unresolved: 'Every thread on the diff is resolved.',
  pending:    'Nothing of yours is waiting to be sent.',
  'since-review': 'Nobody has said anything since your last review.',
};
</script>

<template>
  <Stack gap="3">
    <Row
      v-if="!compact"
      gap="1"
      wrap
      role="group"
      aria-label="Which comments to list"
    >
      <UiChip
        v-for="f in filters"
        :key="f.id"
        :size="narrow ? 'md' : 'sm'"
        :selected="filter === f.id"
        :aria-pressed="filter === f.id ? 'true' : 'false'"
        :data-testid="`pr-index-${ f.id }`"
        @click="emit('update:filter', f.id)"
      >
        {{ f.label }} {{ f.count }}
      </UiChip>
    </Row>
    <UiText
      v-if="!shown.length && !compact"
      size="sm"
      tone="muted"
    >
      {{ EMPTY[filter] || EMPTY.all }}
    </UiText>
    <!--
      ── workspace design ── Flat rows with a divider between them, not a bordered card per thread inside a
      bordered column: the path in mono 12/16 (its directory gives way first), the latest words 12/16 muted,
      a state as a small badge, and the current row on its own ground with the accent bar.
    -->
    <Stack
      gap="0"
      role="list"
      aria-label="Comments"
    >
      <!-- A list of buttons: each item holds its button, so the button stays a button to a screen reader. -->
      <Box
        v-for="(e, n) in shown"
        :key="e.key"
        role="listitem"
      >
        <Divider v-if="n" />
        <UiNavItem
          as="button"
          tall
          list-row
          :current="current === e.key"
          :aria-current="current === e.key ? 'true' : undefined"
          :data-index-entry="e.key"
          @click="emit('pick', e)"
        >
          <template #name>
            <UiPath
              v-if="e.path"
              :path="e.path"
              mono
              size="sm"
            />
            <UiText
              v-else
              size="sm"
              weight="semibold"
            >
              {{ e.where }}
            </UiText>
          </template>
          <template #detail>
            <UiText
              size="sm"
              tone="muted"
              truncate
            >
              {{ e.who }}{{ e.messages > 1 ? ` (+${ e.messages - 1 })` : '' }}: {{ e.preview }}
            </UiText>
          </template>
          <template #trail>
            <UiBadge
              v-if="e.kind === 'local'"
              size="sm"
              :tone="e.status === 'approved' ? 'done' : 'attention'"
            >
              {{ e.status === 'approved' ? 'yours · good' : 'yours · pending' }}
            </UiBadge>
            <UiBadge
              v-else-if="e.drafts"
              size="sm"
              :tone="e.draftsGood === e.drafts ? 'done' : 'attention'"
              title="Replies drafted for you, marked good / drafted"
            >
              draft {{ e.draftsGood }}/{{ e.drafts }}
            </UiBadge>
            <UiBadge
              v-else-if="e.pending"
              size="sm"
              tone="attention"
              title="A reply of yours in a review you have not submitted"
            >
              pending
            </UiBadge>
            <UiBadge
              v-if="e.resolved"
              size="sm"
              tone="done"
            >
              resolved
            </UiBadge>
            <UiBadge
              v-else-if="e.outdated"
              size="sm"
              tone="muted"
            >
              outdated
            </UiBadge>
          </template>
        </UiNavItem>
      </Box>
    </Stack>
    <Stack
      v-if="discussions.length"
      gap="1"
    >
      <UiHeading :level="5">
        Discussions with the agent
      </UiHeading>
      <Stack gap="0">
        <template
          v-for="(d, n) in discussions"
          :key="d.key"
        >
          <Divider v-if="n" />
          <UiNavItem
            as="button"
            list-row
            :title="d.open ? 'Open under its comment: go to it' : 'Open it again under its comment'"
            @click="emit('reopen', d)"
          >
            <template #name>
              <UiPath
                v-if="d.path"
                :path="d.path"
                mono
                size="sm"
              />
              <UiText
                v-else
                size="sm"
                weight="semibold"
              >
                {{ d.kind === 'comment' ? 'Review summary' : 'Conversation' }}
              </UiText>
            </template>
            <template #trail>
              <UiText
                size="sm"
                tone="muted"
                nowrap
              >
                {{ d.kind }}
              </UiText>
              <UiBadge
                size="sm"
                :tone="d.open ? 'accent' : 'muted'"
              >
                {{ d.open ? 'open' : 'reopen' }}
              </UiBadge>
            </template>
          </UiNavItem>
        </template>
      </Stack>
    </Stack>
    <UiText
      v-if="!compact"
      size="xs"
      tone="muted"
    >
      J and K go to the next and previous of these, N to the next unresolved, P to the next pending.
    </UiText>
  </Stack>
</template>
