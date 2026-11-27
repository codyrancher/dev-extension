<script>
// The unassigned pool, for Next up's sheet (decision-sources.md §2.16): the issues nobody has, as rows of a
// title, at most two labels and their own Start fix. The row is the decision, so the sheet has no footer.
// The list is the queue's own (`unassigned`, which dev-api's poll already reads for the pool repository),
// so opening this reads nothing. Choosing one is the host's: `start` is a fix, which the host gates and
// starts as a card's Start fix does.
import {
  Row, Stack, UiBadge, UiButton, UiEmptyState, UiList, UiListRow, UiText,
} from '../../../ui';
import { home } from '../../../home/home-data';
import { poolRows } from './next-up-views.mjs';
import { POOL_SHOWN } from './next-up-sheets.mjs';

export default {
  name: 'NextUpPoolView',

  components: {
    Row, Stack, UiBadge, UiButton, UiEmptyState, UiList, UiListRow, UiText,
  },

  props: {
    /** The pool's repository (dev-api's MY_WORK_POOL_REPO). */
    repo: {
      type:     String,
      required: true,
    },
  },

  emits: ['start'],

  data() {
    return { all: false };
  },

  computed: {
    rows() {
      return poolRows(home.queue.work?.unassigned || [], this.repo);
    },

    shown() {
      return this.all ? this.rows : this.rows.slice(0, POOL_SHOWN);
    },

    hidden() {
      return this.all ? 0 : Math.max(0, this.rows.length - POOL_SHOWN);
    },

    error() {
      return String(home.queue.work?.unassignedError || '');
    },
  },

  methods: {
    start(issue) {
      this.$emit('start', { repo: issue.repo || this.repo, number: issue.number });
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-pool"
  >
    <UiText
      v-if="error"
      as="p"
      size="sm"
      tone="error"
    >
      {{ error }}
    </UiText>
    <UiEmptyState
      v-if="!rows.length && !error"
      title="Nothing unassigned"
      description="Every open issue in the pool has somebody on it."
    />
    <UiList
      v-else
      :label="`Unassigned issues in ${ repo }`"
    >
      <UiListRow
        v-for="(issue, i) in shown"
        :key="issue.number"
      >
        <template #title>
          {{ issue.title }}
        </template>
        <template
          v-if="(issue.labels || []).length"
          #meta
        >
          <UiBadge
            v-for="label in (issue.labels || []).slice(0, 2)"
            :key="label"
            size="sm"
          >
            {{ label }}
          </UiBadge>
        </template>
        <template #actions>
          <UiButton
            variant="secondary"
            size="small"
            :aria-label="`Start fix: ${ issue.title }`"
            :data-next-up-focus="i === 0 ? 'first-start' : null"
            @click="start(issue)"
          >
            Start fix
          </UiButton>
        </template>
      </UiListRow>
    </UiList>
    <Row
      v-if="hidden"
      gap="2"
    >
      <UiButton
        variant="link"
        size="small"
        @click="all = true"
      >
        Show {{ hidden }} more
      </UiButton>
    </Row>
  </Stack>
</template>
