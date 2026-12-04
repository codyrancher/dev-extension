<script>
/**
 * The Releases page's list: one row per release (version, status, steps done, next date to come), the List view and
 * the timeline's narrow-screen view. The unfinished releases come first, then the finished ones under their own
 * heading (releasesListRows marks them). Pressing a version selects it for the release panel, and its row is drawn as
 * chosen.
 */
import {
  Row, Stack, UiBadge, UiButton, UiHeading, UiRowTable, UiText,
} from '../../ui';
import { releasesBadge } from '../../releases-view.mjs';

export default {
  name: 'ReleasesList',

  components: {
    Row, Stack, UiBadge, UiButton, UiHeading, UiRowTable, UiText,
  },

  props: {
    /** releasesListRows's rows. */
    rows: {
      type:    Array,
      default: () => [],
    },
    selected: {
      type:    String,
      default: '',
    },
  },

  emits: ['select'],

  methods: { releasesBadge },

  data() {
    return {
      // Fixed status and date columns, so the two tables' columns line up.
      columns: ['minmax(140px, 1.2fr)', '110px', 'minmax(100px, 1fr)', '100px'],
      head:    ['Release', 'Status', 'Steps', 'Next date'],
    };
  },

  computed: {
    open() {
      return this.rows.filter((r) => !r.finished).map((r) => ({ ...r, key: r.version }));
    },
    finished() {
      return this.rows.filter((r) => r.finished).map((r) => ({ ...r, key: r.version }));
    },
    groups() {
      return [
        { id: 'open', title: '', rows: this.open },
        { id: 'finished', title: 'Finished', rows: this.finished },
      ].filter((g) => g.rows.length);
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    data-testid="releases-list"
  >
    <Stack
      v-for="(group, i) in groups"
      :key="group.id"
      gap="2"
    >
      <UiHeading
        v-if="group.title"
        :level="2"
        tone="muted"
      >
        {{ group.title }}
      </UiHeading>
      <UiRowTable
        :columns="columns"
        :head="i === 0 ? head : []"
        :rows="group.rows"
        :selected="selected"
        :label="group.title ? `${ group.title } releases` : 'Releases'"
        :data-testid="`releases-list-${ group.id }`"
      >
        <template #cell="{ row, col }">
          <Row
            v-if="col === 0"
            gap="3"
            align="center"
            wrap
          >
            <UiButton
              variant="link"
              size="small"
              flush
              :aria-pressed="row.version === selected ? 'true' : 'false'"
              :data-testid="`releases-list-${ row.version }`"
              @click="$emit('select', row.version)"
            >
              {{ row.version }}
            </UiButton>
            <UiText
              size="xs"
              tone="muted"
            >
              {{ row.month }}
            </UiText>
          </Row>
          <UiBadge
            v-else-if="col === 1"
            v-bind="releasesBadge(row.tone)"
          >
            {{ row.word }}
          </UiBadge>
          <UiText
            v-else-if="col === 2"
            size="sm"
            tabular
          >
            {{ row.stepsDone }}
          </UiText>
          <UiText
            v-else
            size="sm"
            tone="muted"
            nowrap
          >
            {{ row.next }}
          </UiText>
        </template>
      </UiRowTable>
    </Stack>
  </Stack>
</template>
