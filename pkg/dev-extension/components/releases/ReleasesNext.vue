<script>
/**
 * The Releases page's next 30 days: every dated milestone from today to a month ahead, across releases, with its
 * state (releases-view.mjs's releasesNext30). Beside the release panel on a wide screen and above the list on a phone,
 * where it would otherwise come after the whole panel.
 */
import {
  Card, Stack, UiBadge, UiHeading, UiRowTable, UiText,
} from '../../ui';
import { releasesBadge } from '../../releases-view.mjs';

export default {
  name: 'ReleasesNext',

  components: {
    Card, Stack, UiBadge, UiHeading, UiRowTable, UiText,
  },

  props: {
    rows: {
      type:    Array,
      default: () => [],
    },
  },

  methods: { releasesBadge },
};
</script>

<template>
  <Card
    pad="5"
    gap="3"
  >
    <Stack gap="1">
      <UiHeading :level="2">
        Next 30 days
      </UiHeading>
      <UiText
        size="sm"
        tone="muted"
      >
        Milestones across releases
      </UiText>
    </Stack>
    <UiRowTable
      v-if="rows.length"
      :columns="['56px', 'minmax(0, 1fr)', 'auto']"
      :rows="rows"
      label="Next 30 days"
    >
      <template #cell="{ row, col }">
        <UiText
          v-if="col === 0"
          weight="semibold"
          nowrap
        >
          {{ row.day }}
        </UiText>
        <Stack
          v-else-if="col === 1"
          gap="1"
        >
          <UiText weight="semibold">
            {{ row.name }}
          </UiText>
          <UiText
            size="xs"
            tone="muted"
          >
            {{ row.version }}
          </UiText>
        </Stack>
        <UiBadge
          v-else
          v-bind="releasesBadge(row.tone)"
        >
          {{ row.word }}
        </UiBadge>
      </template>
    </UiRowTable>
    <UiText
      v-else
      size="sm"
      tone="muted"
    >
      Nothing is dated in the next 30 days.
    </UiText>
  </Card>
</template>
