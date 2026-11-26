<script setup lang="ts">
// The index of a pull request's comments: every thread, every comment under it, and every one of
// the person's own comments not yet sent, each a press away from where it is on the page.
//
// It answers the three questions somebody opens a pull request with - what is there, what is still
// open, and what of mine is not sent yet - as three filters over one list, so the counts on them are
// the answer before anything is pressed. The entries come from pr-view.mjs `indexEntries`; this only
// draws them and says which was pressed.
import { computed } from 'vue';
import {
  Box, Card, Row, Spacer, Stack, UiBadge, UiChip, UiText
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
}>(), { filter: 'all', current: '', discussions: () => [] });

const emit = defineEmits<{
  (e: 'update:filter', filter: string): void;
  (e: 'pick', entry: Json): void;
  (e: 'reopen', discussion: Json): void;
}>();

const filters = computed(() => [
  { id: 'all', label: 'All', count: props.entries.length },
  { id: 'unresolved', label: 'Unresolved', count: filterEntries(props.entries, 'unresolved').length },
  { id: 'pending', label: 'Pending', count: filterEntries(props.entries, 'pending').length },
]);

const shown = computed(() => filterEntries(props.entries, props.filter));

const EMPTY: Record<string, string> = {
  all:        'Nobody has commented yet.',
  unresolved: 'Every thread on the diff is resolved.',
  pending:    'Nothing of yours is waiting to be sent.',
};
</script>

<template>
  <Stack gap="3">
    <Row
      gap="1"
      wrap
      role="group"
      aria-label="Which comments to list"
    >
      <UiChip
        v-for="f in filters"
        :key="f.id"
        size="xs"
        :selected="filter === f.id"
        :aria-pressed="filter === f.id ? 'true' : 'false'"
        :data-testid="`pr-index-${ f.id }`"
        @click="emit('update:filter', f.id)"
      >
        {{ f.label }} {{ f.count }}
      </UiChip>
    </Row>
    <UiText
      v-if="!shown.length"
      size="sm"
      tone="muted"
    >
      {{ EMPTY[filter] || EMPTY.all }}
    </UiText>
    <Stack
      gap="1"
      role="list"
      aria-label="Comments"
    >
      <!-- A list of buttons: each item holds its button, so the button stays a button to a screen reader. -->
      <Box
        v-for="e in shown"
        :key="e.key"
        role="listitem"
      >
        <Card
          as="button"
          interactive
          pad="2"
          gap="1"
          :selected="current === e.key"
          :aria-current="current === e.key ? 'true' : undefined"
          :data-index-entry="e.key"
          @click="emit('pick', e)"
        >
          <Row
            gap="1"
            align="center"
          >
            <!-- A file's name and line stay and its directory gives way; a label is only a label. -->
            <Box>
              <UiPath
                v-if="e.path"
                :path="e.path"
                mono
                size="xs"
              />
              <UiText
                v-else
                size="xs"
                weight="semibold"
              >
                {{ e.where }}
              </UiText>
            </Box>
            <Spacer />
            <UiBadge
              v-if="e.kind === 'local'"
              size="xs"
              :tone="e.status === 'approved' ? 'done' : 'attention'"
            >
              {{ e.status === 'approved' ? 'yours · good' : 'yours · pending' }}
            </UiBadge>
            <UiBadge
              v-else-if="e.drafts"
              size="xs"
              :tone="e.draftsGood === e.drafts ? 'done' : 'attention'"
              title="Replies drafted for you, marked good / drafted"
            >
              draft {{ e.draftsGood }}/{{ e.drafts }}
            </UiBadge>
            <UiBadge
              v-else-if="e.pending"
              size="xs"
              tone="attention"
              title="A reply of yours in a review you have not submitted"
            >
              pending
            </UiBadge>
            <UiBadge
              v-if="e.resolved"
              size="xs"
              tone="done"
            >
              resolved
            </UiBadge>
            <UiBadge
              v-else-if="e.outdated"
              size="xs"
              tone="muted"
            >
              outdated
            </UiBadge>
          </Row>
          <UiText
            size="xs"
            tone="muted"
            truncate
          >
            {{ e.who }}{{ e.messages > 1 ? ` (+${ e.messages - 1 })` : '' }}: {{ e.preview }}
          </UiText>
        </Card>
      </Box>
    </Stack>
    <Stack
      v-if="discussions.length"
      gap="1"
    >
      <UiText
        size="xs"
        weight="semibold"
        tone="muted"
        uppercase
      >
        Discussions with the agent
      </UiText>
      <Card
        v-for="d in discussions"
        :key="d.key"
        as="button"
        interactive
        pad="2"
        gap="1"
        :title="d.open ? 'Open under its comment: go to it' : 'Open it again under its comment'"
        @click="emit('reopen', d)"
      >
        <Row
          gap="1"
          align="center"
        >
          <Box>
            <UiPath
              v-if="d.path"
              :path="d.path"
              mono
              size="xs"
            />
            <UiText
              v-else
              size="xs"
              weight="semibold"
            >
              {{ d.kind === 'comment' ? 'Review summary' : 'Conversation' }}
            </UiText>
          </Box>
          <UiText
            size="xs"
            tone="muted"
            nowrap
          >
            {{ d.kind }}
          </UiText>
          <Spacer />
          <UiBadge
            size="xs"
            :tone="d.open ? 'accent' : 'muted'"
          >
            {{ d.open ? 'open' : 'reopen' }}
          </UiBadge>
        </Row>
      </Card>
    </Stack>
    <UiText
      size="xs"
      tone="muted"
    >
      J and K go to the next and previous of these, N to the next unresolved, P to the next pending.
    </UiText>
  </Stack>
</template>
