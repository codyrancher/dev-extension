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
import DevTable from '../ui/DevTable.vue';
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

  components: { DevTable },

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

  methods: { stamp },
};
</script>

<template>
  <DevTable
    class="event-outcomes"
    :headers="HEADERS"
    :rows="rows"
    :empty="empty"
  >
    <template #cell:at="{ row }">
      <span class="event-outcomes__when">{{ stamp(row.at) }}</span>
    </template>
    <template #cell:event="{ row }">
      <code>{{ row.name }}</code>
      <span class="event-outcomes__subject">{{ row.subject }}</span>
    </template>
    <template #cell:outcome="{ row }">
      <span
        class="event-outcomes__why"
        :class="`event-outcomes__why--${ row.outcome }`"
      >
        <strong>{{ OUTCOME_WORDS[row.outcome] || row.outcome }}</strong>
        <code v-if="row.condition">{{ row.condition }}</code>
        <template v-else-if="row.outcome !== 'run'">{{ row.reason }}</template>
      </span>
    </template>
  </DevTable>
</template>

<style lang="scss" scoped>
.event-outcomes__when { color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }

.event-outcomes__subject {
  margin-left: var(--dev-space-2);
  color:       var(--muted);
  font-family: monospace;
  font-size:   11px;
}

.event-outcomes__why {
  color:         var(--muted);
  overflow-wrap: anywhere;

  strong { margin-right: var(--dev-space-1); font-size: 10px; letter-spacing: 0.04em; text-transform: uppercase; }
  code { border: 0; padding: 0 2px; color: var(--body-text); }

  &--run strong { color: var(--success); }
  &--blocked strong, &--throttled strong { color: var(--warning); }
  &--error strong { color: var(--error); }
}
</style>
