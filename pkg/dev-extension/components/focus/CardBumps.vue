<script setup lang="ts">
/**
 * Every bump nobody has looked at, as one list.
 *
 * Eleven of the deck's thirty-six turns were dependency bumps, and nine of them measured
 * byte-identical geometry - the same head, the same body, the same four buttons, `Merge it /
 * Open the pull request / Is it safe? / Later` - with two pairs that were literally the same
 * bump twice. Turning the same card nine times is how a queue teaches people to stop turning it.
 *
 * So the bumps are built the way the pool of unassigned issues already was: one card, one row
 * each, and the decision on the row. Three things decide a bump and all three fit on a line -
 * which package, the jump, and whether the build is green - and the fourth column is the press.
 * A row is 30px, so eleven of them fit in the body's 290px with the header, and the whole thing
 * is read in one go instead of nine.
 *
 * Every number here comes off the bot's own pull request list and nothing else. That is not an
 * accident of plumbing: the single bump card drew its byline from that list and its check badge
 * from the pull request's check runs, so ten of the eleven showed two different failing counts at
 * once - "6 checks failing" next to "1 failing, 44 passed" - under a button offering to merge.
 */
import { computed } from 'vue';
import {
  Box, Row, Spacer, Stack, UiBadge, UiDot, UiLink, UiText,
} from '../../ui';
import AppButton from './AppButton.vue';
import SectionHead from './SectionHead.vue';
import type { BumpRow } from '../../focus-artifacts';

const props = defineProps<{
  bumps: BumpRow[];
  busy?: boolean;
  /**
   * The fact the card's 36px lede already said. See `claimed` in FocusCard.
   *
   * The lede is `0 of 9 ready to merge`; this head read `9 bumps · 1 green, 1 of them major` under
   * it, and the summary above it read `1 green, 8 not`. CardCommits and CardPool have both dropped
   * their count this way; this was the third list that had not been told.
   */
  claimed?: string;
}>();

const emit = defineEmits<{
  (e: 'merge', row: BumpRow): void;
  (e: 'ask', row: BumpRow): void;
}>();

const green = computed(() => props.bumps.filter((row) => row.state === 'green'));

/**
 * What the primary button will actually take, which is not every green one.
 *
 * The single-bump card has always said "crosses a major - a major version can change or remove
 * what this repository uses, worth reading the changelog before merging", and this card merged a
 * pile without reading. On the live pile the one green row was `ts-node 8.10.2 → 10.9.2`, a major,
 * and it was exactly what "Merge the green ones" merged. See `mergeTheGreenOnes` in Focus.vue,
 * which skips them for the same reason and says which it skipped.
 */
const safe = computed(() => green.value.filter((row) => !row.major));

/** What the row's dot is saying, in words, for the title attribute and for a screen reader. */
function says(row: BumpRow): string {
  if (row.state === 'green') {
    return 'the build is green';
  }

  return row.state === 'failing' ? `${ row.failing } failing` : 'still running';
}

function dotTone(row: BumpRow): 'done' | 'error' | 'attention' | 'muted' {
  if (row.state === 'green') {
    return 'done';
  }
  if (row.state === 'failing') {
    return 'error';
  }

  return row.state === 'pending' ? 'attention' : 'muted';
}
</script>

<template>
  <Stack gap="3" fill>
    <SectionHead
      label="Dependency bumps"
      icon="tasks"
      :count="claimed === 'bumps' ? '' : `${ bumps.length } bumps`"
    >
      <Spacer />
      <UiText size="xs" tone="muted">
        {{ green.length }} green<template v-if="green.length > safe.length">, {{ green.length - safe.length }} of them major</template>
      </UiText>
    </SectionHead>

    <Box fill scroll="y">
      <Stack gap="1">
        <Row
          v-for="row in bumps"
          :key="row.number"
          gap="2"
          align="center"
          :title="`${ row.package } ${ row.from || '?' } → ${ row.to || '?' }${ row.major ? ' (crosses a major)' : '' }`"
        >
          <UiDot :tone="dotTone(row)" :title="says(row)" />
          <Row fill>
            <UiText size="sm" truncate>{{ row.package }}</UiText>
          </Row>
          <UiText size="xs" tone="muted" mono>{{ row.from || '?' }}</UiText>
          <UiText size="xs" tone="muted" aria-hidden="true">→</UiText>
          <UiText size="xs" mono>{{ row.to || '?' }}</UiText>
          <UiBadge v-if="row.major" tone="error" size="xs">major</UiBadge>
          <UiText size="xs" tone="muted">{{ row.age }}d</UiText>

          <UiLink
            :href="row.url"
            external
            tone="muted"
            :title="`Open #${ row.number }`"
          >
            <UiText size="xs" tone="muted" mono>#{{ row.number }}</UiText>
          </UiLink>

          <AppButton
            v-if="row.state === 'green'"
            variant="ghost"
            size="sm"
            :busy="busy"
            @click="emit('merge', row)"
          >Merge</AppButton>
          <AppButton
            v-else
            variant="quiet"
            size="sm"
            icon="sparkle"
            :title="says(row)"
            @click="emit('ask', row)"
          >{{ row.state === 'failing' ? `${ row.failing } failing` : 'running' }}</AppButton>
        </Row>
      </Stack>
    </Box>
  </Stack>
</template>
