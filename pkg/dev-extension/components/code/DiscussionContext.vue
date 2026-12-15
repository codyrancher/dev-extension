<script setup lang="ts">
/**
 * What a discussion is about, at the top of the conversation when the page no longer draws it (discussion-anchor.mjs):
 * the code, drawn as the Conversation tab draws a finding's (CodeView), the comment it answers, and the comment itself
 * as it was when the discussion started, with what happened to it since ("posted since", "resolved since", "deleted
 * since"). For lines, the code; for a file, its path and first lines; for the whole change, its title.
 *
 * It folds (UiDisclosure), open as it is drawn. It is at most about 40% of the view it is in and scrolls by itself,
 * so the conversation under it keeps the rest of the height and only its history scrolls.
 */
import { computed, ref } from 'vue';
import {
  Box, Row, Stack, UiBadge, UiDisclosure, UiRichText, UiSpinner, UiText,
} from '../../ui';
import CodeView from './CodeView.vue';
import type { CodeRow } from './rows';
import { highlightLines, escapeHtml } from '../pr/diff';
import { renderBody } from '../../workspace-rail';
import { anchorWhere, ANCHOR_SINCE_SAID } from '../../discussion-anchor.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const props = withDefaults(defineProps<{
  /** The snapshot, or the pull request's anchor as it is now (discussion-anchor.mjs `anchorShown`). */
  anchor?: Json | null;
  /** What happened to it since the discussion started: 'posted', 'resolved', 'deleted' or ''. */
  since?: string;
  /** One muted line instead, when there is nothing to show. */
  missing?: string;
  /** Still being read. */
  loading?: boolean;
  /** The anchor is the snapshot kept when the discussion started, rather than the pull request as it is now. */
  kept?: boolean;
}>(), {
  anchor: null, since: '', missing: '', loading: false, kept: false,
});

/** Open as it lands: the person came to read what the discussion is about. */
const open = ref(true);

const where = computed(() => anchorWhere(props.anchor) || 'What this discussion is about');
const sinceSaid = computed(() => (ANCHOR_SINCE_SAID as Record<string, string>)[props.since] || '');

/** What the comment is called above its text, by what it is. */
const label = computed(() => ({
  finding:    'The finding',
  draft:      'The drafted reply',
  reply:      'Your reply',
  thread:     'The comment',
  conclusion: 'The agent\'s conclusion',
  change:     'Asked about',
} as Record<string, string>)[props.anchor?.kind] || 'The comment');

const KINDS: Record<string, CodeRow['kind']> = {
  add: 'add', del: 'del', ctx: 'ctx', hunk: 'hunk',
};

/** The snapshot's lines as CodeView draws them, highlighted for the file's language. */
const rows = computed<CodeRow[]>(() => {
  const list: Json[] = Array.isArray(props.anchor?.rows) ? props.anchor.rows : [];
  const html = highlightLines(String(props.anchor?.path || ''), list.map((r) => String(r.x ?? '')));

  return list.map((r, i) => ({
    kind: KINDS[r.k] || 'ctx', old: r.o ?? null, new: r.n ?? null, text: '', html: r.k === 'hunk' ? escapeHtml(String(r.x ?? '')) : html[i], marked: !!r.m,
  }));
});

/** A comment's text as the Conversation tab renders it; the agent's evidence markers named rather than drawn, to keep it short. */
function rendered(text: string): string {
  const named = String(text || '').replace(/\[\[attach:([^\]]+)\]\]/g, (_, name) => `_Attached: ${ String(name).trim() }_`);

  return renderBody(named, {}, undefined, props.anchor?.repo || undefined);
}
</script>

<template>
  <Box
    pad="2"
    gutter="transcript"
    tone="sunk"
    max-height="40%"
    scroll="y"
    :shrink="false"
    data-testid="discussion-context"
  >
    <UiDisclosure
      v-model:open="open"
      row
    >
      <template #summary>
        <Row
          gap="2"
          align="center"
        >
          <UiText
            size="sm"
            weight="semibold"
            nowrap
          >
            About
          </UiText>
          <UiText
            mono
            size="xs"
            tone="accent"
            truncate
            :title="where"
          >
            {{ where }}
          </UiText>
          <UiBadge
            v-if="sinceSaid"
            size="xs"
            tone="attention"
          >
            {{ sinceSaid }}
          </UiBadge>
        </Row>
      </template>
      <Stack gap="2">
        <UiSpinner
          v-if="loading && !anchor"
          size="sm"
          label="Reading what it is about…"
        />
        <UiText
          v-else-if="!anchor"
          as="p"
          size="sm"
          tone="muted"
        >
          {{ missing || 'What this discussion was about could not be read.' }}
        </UiText>
        <template v-else>
          <CodeView
            v-if="rows.length"
            :rows="rows"
            :name="`The code at ${ where }`"
          />
          <Box
            v-if="anchor.replyTo"
            pad="2"
            tone="surface"
            bordered
            radius="ctl"
          >
            <Stack gap="1">
              <UiText
                size="xs"
                tone="muted"
              >
                {{ anchor.replyTo.author ? `@${ anchor.replyTo.author }` : 'The thread' }} wrote
              </UiText>
              <UiRichText
                size="sm"
                :html="rendered(anchor.replyTo.body)"
              />
            </Stack>
          </Box>
          <Box
            v-if="anchor.body"
            pad="2"
            tone="surface"
            bordered
            radius="ctl"
          >
            <Stack gap="1">
              <UiText
                size="xs"
                tone="muted"
              >
                {{ label }}{{ kept ? ', as it was when the discussion started' : '' }}
              </UiText>
              <UiRichText
                size="sm"
                :html="rendered(anchor.body)"
              />
            </Stack>
          </Box>
          <UiText
            v-if="missing"
            as="p"
            size="sm"
            tone="muted"
          >
            {{ missing }}
          </UiText>
        </template>
      </Stack>
    </UiDisclosure>
  </Box>
</template>
