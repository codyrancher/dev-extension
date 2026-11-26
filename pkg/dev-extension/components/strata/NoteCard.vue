<script setup lang="ts">
/**
 * One note in the list: when it changed, its title, the first five things in it, its labels.
 *
 * The preview is the note's own HTML cut to its first five blocks with something in them, code
 * highlighted, pictures pointed at dev-api, and faded at the bottom when it runs past five lines.
 */
import { computed } from 'vue';
import type { Directive } from 'vue';
import { common, createLowlight } from 'lowlight';
import { toHtml } from 'hast-util-to-html';
import LabelChip from './LabelChip.vue';
import { useLabelsStore } from '../../strata/stores';
import { IMAGE_PATH, imageSrc } from '../../strata/api';
import type { Note } from '../../strata/api';
import { relativeStamp } from '../../strata/dates';
import { parseNoteHtml } from '../../strata/parseHtml';
import {
  Card, Row, Spacer, UiHeading, UiRichText, UiText
} from '../../ui';

const lowlight = createLowlight(common);

const props = defineProps<{ note: Note }>();
const emit = defineEmits<{ (e: 'open'): void; (e: 'label-click', labelId: string): void }>();

const labelsStore = useLabelsStore();

const vOverflow: Directive<HTMLElement> = {
  mounted(el) {
    el.classList.toggle('strata-card__preview--cut', el.scrollHeight > el.clientHeight + 1);
  },
  updated(el) {
    el.classList.toggle('strata-card__preview--cut', el.scrollHeight > el.clientHeight + 1);
  },
};

const preview = computed(() => {
  const html = props.note.content;

  if (!html) {
    return '';
  }
  const div = parseNoteHtml(html);

  let kept = 0;

  for (const child of Array.from(div.children)) {
    const hasContent = child.textContent?.trim() || child.querySelector('img');

    if (!hasContent || kept >= 5) {
      child.remove();
    } else {
      kept++;
    }
  }
  div.querySelectorAll(`img[src^="${ IMAGE_PATH }"]`).forEach((img) => {
    img.setAttribute('src', imageSrc(img.getAttribute('src') || ''));
  });
  div.querySelectorAll('pre code').forEach((code) => {
    try {
      const result = lowlight.highlightAuto(code.textContent || '');

      code.innerHTML = toHtml(result as never);
      code.classList.add('hljs');
    } catch { /* left plain */ }
  });
  // Boxes in a preview are pictures of boxes: the card is the thing that is clicked.
  div.querySelectorAll('input').forEach((input) => input.setAttribute('disabled', ''));

  return div.innerHTML;
});

const labels = computed(() => props.note.label_ids.map((id) => labelsStore.getLabelById(id)).filter(Boolean));
</script>

<template>
  <Card
    as="article"
    interactive
    tone="raised"
    gap="3"
    role="link"
    tabindex="0"
    :aria-label="note.title || 'Untitled note'"
    data-testid="strata-note-card"
    @click="emit('open')"
    @keydown.enter="emit('open')"
  >
    <Row
      gap="4"
      align="baseline"
    >
      <UiHeading
        v-if="note.title"
        :level="3"
      >
        {{ note.title }}
      </UiHeading>
      <Spacer />
      <UiText
        size="sm"
        tone="muted"
        :title="note.updated_at + ' UTC'"
      >
        {{ relativeStamp(note.updated_at) }}
      </UiText>
    </Row>
    <UiRichText
      v-if="note.content"
      v-overflow
      :html="preview"
      max-height="115px"
      fade
    />
    <Row
      v-if="labels.length"
      gap="3"
      wrap
    >
      <LabelChip
        v-for="label in labels"
        :key="label!.id"
        :name="label!.name"
        :color="label!.color"
        @click="emit('label-click', label!.id)"
      />
    </Row>
  </Card>
</template>
