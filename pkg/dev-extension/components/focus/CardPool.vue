<script setup lang="ts">
/**
 * Work nobody has taken, as a thing you choose from.
 *
 * This is the one card that is not about something waiting on you - it is for when nothing is,
 * which is exactly when "what should I do next" is the question. So it is a list rather than a
 * single subject: thirty open issues nobody has picked up, with the three things that decide
 * whether one is worth taking.
 *
 * Those three, and why them. **Age**, because an issue filed this week is one somebody still
 * cares about and a two-year-old one usually is not. **Its labels**, because that is how this
 * repository says what part of the product it is and whether it is a bug or a request.
 * **How much has been said on it**, which is the cheapest signal there is of whether it is
 * specified well enough to start: a bug with nine replies has been argued about, one with none
 * may well be a sentence nobody can act on.
 *
 * Picking one assigns it to you on GitHub and starts the fix, which is the whole point - the
 * alternative is three tabs and a workspace you have to name.
 */
import { computed, nextTick, ref } from 'vue';
import {
  Box, Card, Row, Spacer, Stack, UiBadge, UiLink, UiText,
} from '../../ui';
import AppButton from './AppButton.vue';
import SectionHead from './SectionHead.vue';
import { issueTags } from '../../focus-artifacts';
import type { PoolIssue } from '../../focus-artifacts';

const props = defineProps<{ pool: PoolIssue[]; busy?: boolean }>();

const emit = defineEmits<{
  (e: 'take', issue: PoolIssue): void;
  (e: 'ask', issue: PoolIssue): void;
}>();

const openOn = ref<number | null>(null);

function openAt(n: number, event: MouseEvent) {
  openOn.value = openOn.value === n ? null : n;
  if (openOn.value === n) {
    const row = (event.currentTarget as HTMLElement)?.parentElement;

    nextTick(() => row?.scrollIntoView({ block: 'nearest' }));
  }
}

const tags = issueTags;

const shown = computed(() => props.pool);
</script>

<template>
  <Stack gap="3" fill>
    <SectionHead label="Nobody has taken these">
      <Spacer />
      <UiText size="xs" tone="muted">Newest first</UiText>
    </SectionHead>

    <Box fill scroll="y">
      <Stack gap="1">
        <Card
          v-for="(issue, n) in shown"
          :key="issue.number"
          pad="2"
          gap="2"
          :tone="n === openOn ? 'accent' : 'plain'"
        >
          <Card
            as="button"
            type="button"
            row
            interactive
            pad="1"
            gap="2"
            :aria-expanded="n === openOn"
            @click="openAt(n, $event)"
          >
            <UiText size="xs" tone="muted" mono>#{{ issue.number }}</UiText>
            <Row fill>
              <UiText size="sm" :weight="n === openOn ? 'semibold' : 'normal'" truncate>{{ issue.title }}</UiText>
            </Row>
            <UiText size="xs" tone="muted">{{ issue.age }}d</UiText>
            <UiBadge
              size="xs"
              :tone="issue.comments ? 'default' : 'muted'"
              :title="issue.comments ? `${ issue.comments } comments` : 'Nobody has replied to it'"
            >{{ issue.comments }}</UiBadge>
          </Card>

          <Row v-if="n === openOn" gap="2" align="center" wrap>
            <UiBadge v-for="tag in tags(issue)" :key="tag" size="xs" tone="muted">{{ tag }}</UiBadge>
            <UiText v-if="!tags(issue).length" as="em" size="xs" tone="muted">no labels</UiText>
            <Spacer />
            <AppButton
              variant="kind"
              size="sm"
              icon-after="arrow-right"
              :busy="busy"
              @click="emit('take', issue)"
            >Take it and start</AppButton>
            <AppButton variant="quiet" size="sm" icon="sparkle" @click="emit('ask', issue)">
              Is it worth doing?
            </AppButton>
            <UiLink :href="issue.url" external tone="muted">
              <UiText size="xs" tone="muted">On GitHub</UiText>
            </UiLink>
          </Row>
        </Card>
      </Stack>
    </Box>
  </Stack>
</template>
