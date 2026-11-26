<script>
/**
 * Events put to an automation, and what came of each: when, which event, and whether it ran or
 * what stopped it - the constraint, or the reason.
 *
 * One table for the two places that ask that question: an automation's "Did not run on", which is
 * dev-api's record of the events that reached it, and the edit page's "Try it on recent events",
 * which is the same question put to a draft in the browser. They were two lists drawn two ways.
 *
 * Rows are `{ key, at, name, subject, outcome, condition?, reason? }`, in the order given: newest
 * first is the caller's to decide, and no column re-sorts it.
 */
import {
  Row, UiCode, UiTable, UiText
} from '../../ui';
import { OUTCOME_WORDS, stamp } from '../../automations';

const HEADERS = [
  {
    name: 'at', label: 'When', value: 'at', width: 110
  },
  { name: 'event', label: 'Event', value: 'name' },
  { name: 'outcome', label: 'Outcome', value: 'outcome' },
];

export default {
  name: 'EventOutcomes',

  components: {
    Row, UiCode, UiTable, UiText
  },

  props: {
    rows: {
      type:     Array,
      required: true,
    },

    empty: {
      type:    String,
      default: '',
    },
  },

  data() {
    return { HEADERS, OUTCOME_WORDS };
  },

  methods: {
    stamp,

    outcomeTone(outcome) {
      if (outcome === 'run') {
        return 'done';
      }
      if (outcome === 'blocked' || outcome === 'throttled') {
        return 'attention';
      }
      if (outcome === 'error') {
        return 'error';
      }

      return 'muted';
    },
  },
};
</script>

<template>
  <UiTable
    :headers="HEADERS"
    :rows="rows"
    :empty="empty"
  >
    <template #cell:at="{ row }">
      <UiText
        size="sm"
        tone="muted"
      >
        {{ stamp(row.at) }}
      </UiText>
    </template>
    <template #cell:event="{ row }">
      <Row
        gap="2"
        align="center"
        wrap
      >
        <UiCode>{{ row.name }}</UiCode>
        <UiText
          mono
          size="xs"
          tone="muted"
        >
          {{ row.subject }}
        </UiText>
      </Row>
    </template>
    <template #cell:outcome="{ row }">
      <Row
        gap="1"
        align="center"
        wrap
      >
        <UiText
          size="xs"
          weight="semibold"
          :tone="outcomeTone(row.outcome)"
        >
          {{ OUTCOME_WORDS[row.outcome] || row.outcome }}
        </UiText>
        <UiCode v-if="row.condition">
          {{ row.condition }}
        </UiCode>
        <UiText
          v-else-if="row.outcome !== 'run'"
          size="sm"
          tone="muted"
        >
          {{ row.reason }}
        </UiText>
      </Row>
    </template>
  </UiTable>
</template>
