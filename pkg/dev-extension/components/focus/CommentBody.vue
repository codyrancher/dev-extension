<script setup lang="ts">
/**
 * A review comment, as the comment it will be once it is posted.
 */
import { computed } from 'vue';
import {
  Card, Row, Stack, UiText,
} from '../../ui';
import Markdown from './Markdown.vue';
import AppIcon from '../icons/AppIcon.vue';
import type { NoteMedia } from '../../focus-review';

const props = defineProps<{
  body: string;
  media?: NoteMedia[];
  /** A bare `user-attachments` link resolves through the API, which needs the pull request. */
  assetUrl?: (url: string) => string;
}>();

const emit = defineEmits<{ (e: 'open', value: { items: NoteMedia[]; at: number }): void }>();

type Part = { kind: 'text'; text: string } | { kind: 'media'; media: NoteMedia };

/** The marker the agents write, and the shape an uploaded recording takes on GitHub. */
const INLINE = /\[\[attach:([^\]]+)\]\]|^[ \t]*(https:\/\/github\.com\/user-attachments\/assets\/[^\s)]+)[ \t]*$/gm;

const parts = computed<Part[]>(() => {
  const text = String(props.body || '');
  const have = props.media || [];
  const out: Part[] = [];
  const used = new Set<string>();
  let at = 0;
  let found: RegExpExecArray | null;

  INLINE.lastIndex = 0;
  // eslint-disable-next-line no-cond-assign
  while ((found = INLINE.exec(text))) {
    if (found.index > at) {
      out.push({ kind: 'text', text: text.slice(at, found.index) });
    }

    if (found[1]) {
      const name = found[1].trim();
      const item = have.find((entry) => entry.name === name || entry.label === name);

      if (item) {
        used.add(item.src);
        out.push({ kind: 'media', media: item });
      } else {
        out.push({ kind: 'text', text: `\`${ name }\` (missing)` });
      }
    } else if (found[2]) {
      out.push({
        kind:  'media',
        media: {
          kind: 'video', label: 'recording', src: props.assetUrl ? props.assetUrl(found[2]) : found[2], caption: '', name: '',
        },
      });
    }
    at = found.index + found[0].length;
  }

  if (at < text.length) {
    out.push({ kind: 'text', text: text.slice(at) });
  }

  for (const item of have) {
    if (!used.has(item.src)) {
      out.push({ kind: 'media', media: item });
    }
  }

  return out;
});

const shown = computed(() => parts.value.filter((part): part is { kind: 'media'; media: NoteMedia } => part.kind === 'media').map((part) => part.media));

const open = (item: NoteMedia) => emit('open', { items: shown.value, at: Math.max(0, shown.value.indexOf(item)) });
</script>

<template>
  <Stack gap="3">
    <template v-for="(part, n) in parts" :key="n">
      <Markdown v-if="part.kind === 'text'" :text="part.text" dense />

      <Stack v-else gap="1">
        <Card
          as="button"
          type="button"
          interactive
          pad="2"
          gap="2"
          :title="`Open ${ part.media.label }`"
          @click="open(part.media)"
        >
          <component
            :is="part.media.kind === 'video' ? 'video' : 'img'"
            :src="part.media.src"
            :preload="part.media.kind === 'video' ? 'metadata' : undefined"
            :muted="part.media.kind === 'video' ? true : undefined"
            :playsinline="part.media.kind === 'video' ? true : undefined"
            :alt="part.media.kind === 'video' ? undefined : (part.media.caption || part.media.label)"
            :loading="part.media.kind === 'video' ? undefined : 'lazy'"
          />

          <Row gap="2" align="center">
            <AppIcon v-if="part.media.kind === 'video'" name="play" :size="16" />
            <AppIcon name="expand" :size="13" />
            <UiText size="xs" tone="muted">{{ part.media.caption || part.media.label }}</UiText>
          </Row>
        </Card>
      </Stack>
    </template>
  </Stack>
</template>
