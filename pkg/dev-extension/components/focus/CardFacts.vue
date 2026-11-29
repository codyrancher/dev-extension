<script setup lang="ts">
/**
 * The few facts that decide a security advisory or a dependency bump.
 *
 * Both cards used to show nothing. The advisory's `what` is `Advisory GHSA-…`, which carries no
 * `#number`, so nothing resolved for it and the card drew an empty body under a title. The bump
 * asked for the diff and the checks but not the version change - which is the only thing anybody
 * decides a bump on.
 *
 * So: what it is, what is vulnerable, what fixes it. And for a bump, the jump itself, with a
 * major crossing called out, because that is the difference between a formality and a change that
 * needs reading.
 */
import { computed } from 'vue';
import {
  Box, Grid, Row, Stack, UiBadge, UiCode, UiText,
} from '../../ui';
import SectionHead from './SectionHead.vue';
import AppIcon from '../icons/AppIcon.vue';
import Markdown from './Markdown.vue';
import type { AdvisoryFacts, BumpFacts } from '../../focus-artifacts';

const props = defineProps<{
  advisory?: AdvisoryFacts | null;
  bump?: BumpFacts | null;
  /**
   * The fact the card's lede already said. See `claimed` in FocusCard.
   *
   * `high` at 36px with `HIGH` 40px beside it, on all three advisory cards. The badge was the
   * severity before there was a lede; now one of them says it.
   */
  claimed?: string;
}>();

const tone = computed<'error' | 'attention' | 'muted'>(() => ({
  critical: 'error',
  high:     'error',
  medium:   'attention',
  moderate: 'attention',
  low:      'muted',
}[props.advisory?.severity || ''] || 'muted') as 'error' | 'attention' | 'muted');
</script>

<template>
  <Stack gap="3" fill>
    <template v-if="advisory">
      <SectionHead label="The advisory" icon="clock">
        <UiBadge
          v-if="claimed !== 'severity'"
          :tone="tone"
          size="sm"
        >{{ advisory.severity || 'unrated' }}</UiBadge>
      </SectionHead>

      <Grid cols="2" gap="2" align="center">
        <Row v-if="advisory.packages.length" gap="2" align="center">
          <UiText size="xs" tone="muted">Packages</UiText>
          <UiCode>{{ advisory.packages.join(', ') }}</UiCode>
        </Row>
        <Row v-if="advisory.affected" gap="2" align="center">
          <UiText size="xs" tone="muted">Vulnerable</UiText>
          <UiCode>{{ advisory.affected }}</UiCode>
        </Row>
        <Row v-if="advisory.patched" gap="2" align="center">
          <UiText size="xs" tone="muted">Fixed in</UiText>
          <UiBadge tone="done" size="sm">{{ advisory.patched }}</UiBadge>
        </Row>
        <Row v-if="advisory.alerts" gap="2" align="center">
          <UiText size="xs" tone="muted">Alerts here</UiText>
          <UiCode>{{ advisory.alerts }}</UiCode>
        </Row>
      </Grid>

      <Box v-if="advisory.summary" fill scroll="y">
        <Markdown :text="advisory.summary" dense />
      </Box>
    </template>

    <template v-if="bump">
      <SectionHead label="The bump" icon="clock" />

      <Row gap="2" align="center" wrap>
        <UiCode>{{ bump.from || '?' }}</UiCode>
        <AppIcon name="arrow-right" :size="14" />
        <UiCode>{{ bump.to || '?' }}</UiCode>
        <UiText size="sm" weight="semibold">{{ bump.package }}</UiText>
        <UiBadge v-if="bump.ecosystem" size="xs" tone="muted">{{ bump.ecosystem }}</UiBadge>
        <UiBadge v-if="bump.major" size="xs" tone="error">crosses a major</UiBadge>
      </Row>

      <UiText v-if="bump.major" as="p" size="sm" tone="muted">
        A major version can change or remove what this repository uses. Worth reading the changelog
        before it goes in, which is what the question below is for.
      </UiText>
    </template>
  </Stack>
</template>
