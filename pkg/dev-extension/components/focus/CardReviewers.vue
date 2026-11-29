<script setup lang="ts">
/**
 * Who should look at this, with the asking on the row.
 *
 * The state a pull request of yours gets stuck in most quietly: open, green, and nobody asked -
 * so nothing is happening to it and nothing ever will. GitHub shows this as an empty space in the
 * sidebar, which is easy to not see for a week, or for the 928 days the live deck's worst one has
 * been sitting there.
 *
 * **It used to end in an apology.** Measured: 98px of content in a 195px body, the last 72px of it
 * the sentence "Nobody has commented on it either, so there is no obvious person to ask. Open it on
 * GitHub and pick from the reviewers it suggests", under a footer whose primary button was "Open it
 * on GitHub". A surface that restates the button under it is worth less than no surface, and the
 * card whose entire job is "who should review this" could only ever tell you to go and do it
 * somewhere else. `reviewersOf` builds candidates that can exist on this card's own kind of work
 * now; what is left here is to put the press on the row beside the reason.
 *
 * So, in this order and nothing else: who to ask, one press each; then who has it already. Not the
 * diff - you are not reviewing it, you are finding a reviewer - and how long it has been open is
 * the card's lede, set at 36px by FocusCard, rather than a pill in the corner.
 */
import { computed } from 'vue';
import {
  Box, Card, Row, Stack, UiBadge, UiText,
} from '../../ui';
import AppButton from './AppButton.vue';
import AppIcon from '../icons/AppIcon.vue';
import SectionHead from './SectionHead.vue';
import type { Reviewers } from '../../focus-artifacts';

const props = defineProps<{ reviewers: Reviewers; busy?: boolean }>();

const emit = defineEmits<{ (e: 'ask', who: string): void }>();

const silent = computed(() => props.reviewers.asked.filter((who) => !props.reviewers.approved.includes(who)));
const nobody = computed(() => !props.reviewers.asked.length && !props.reviewers.approved.length);

const standing = computed(() => {
  if (!nobody.value) {
    return '';
  }

  return props.reviewers.suggested.length ? 'nobody asked yet' : 'nobody asked, nobody has commented';
});
</script>

<template>
  <Stack gap="3" fill>
    <SectionHead label="Who to ask" icon="tasks" :count="standing" />

    <Box v-if="reviewers.suggested.length" fill scroll="y">
      <Stack gap="1">
        <Card
          v-for="candidate in reviewers.suggested"
          :key="candidate.who"
          pad="2"
        >
          <Row gap="3" align="center">
            <Stack gap="1" fill>
              <UiText size="md" weight="medium" truncate>{{ candidate.who }}</UiText>
              <UiText size="xs" tone="muted" :truncate="reviewers.suggested.length >= 3">{{ candidate.why }}</UiText>
            </Stack>
            <AppButton
              variant="ghost"
              size="sm"
              :busy="busy"
              :title="`Ask ${ candidate.who } for a review`"
              @click="emit('ask', candidate.who)"
            >Ask</AppButton>
          </Row>
        </Card>
      </Stack>
    </Box>

    <Row v-if="reviewers.approved.length" gap="2" align="center" wrap>
      <UiText size="xs" tone="muted">Approved</UiText>
      <UiBadge v-for="who in reviewers.approved" :key="who" tone="done" size="sm">
        <AppIcon name="check" :size="11" />{{ who }}
      </UiBadge>
    </Row>

    <Row v-if="silent.length" gap="2" align="center" wrap>
      <UiText size="xs" tone="muted">Asked, no answer</UiText>
      <UiBadge v-for="who in silent" :key="who" tone="muted" size="sm">{{ who }}</UiBadge>
    </Row>
  </Stack>
</template>
