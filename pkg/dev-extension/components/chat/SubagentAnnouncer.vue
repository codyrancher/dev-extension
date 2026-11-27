<script setup lang="ts">
/**
 * Says it, politely, when background work finishes or fails: "pm-cli finished", "3 subagents
 * finished; review failed". Nothing announced a subagent ending, so a screen reader heard of it only
 * by going looking (spec 3.8). At most one announcement in five seconds: what ends in between is
 * said together after, so ten finishing at once are two announcements at most, not ten.
 */
import { onBeforeUnmount, ref, watch } from 'vue';
import { UiText } from '../../ui';
import { endedSince } from '../../subagents.mjs';

const props = defineProps<{ rows: any[] }>();

/** How long after one announcement the next may be made. */
const GAP_MS = 5000;
const said = ref('');
let states: Record<string, string> | null = null;
let queued: string[] = [];
let lastAt = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  timer = null;
  if (!queued.length) {
    return;
  }
  said.value = queued.join('; ');
  queued = [];
  lastAt = Date.now();
}

watch(() => props.rows, (rows) => {
  const next = Object.fromEntries(rows.map((r) => [r.id, r.state]));

  // What had ended before this was drawn is not news.
  if (states) {
    const news = endedSince(states, rows);

    if (news) {
      queued.push(news);
      const wait = Math.max(0, lastAt + GAP_MS - Date.now());

      if (!timer) {
        timer = setTimeout(flush, wait);
      }
    }
  }
  states = next;
}, { immediate: true });

onBeforeUnmount(() => timer && clearTimeout(timer));
</script>

<template>
  <!-- A polite live region, without the status role: the status a box has is its visible row (ChatPane's). -->
  <UiText sr-only aria-live="polite" aria-atomic="true" data-testid="subagent-announcer">{{ said }}</UiText>
</template>
