<script setup lang="ts">
/**
 * How long ago a turn was said, as words alone. By a clock of its own: a turn is drawn again only when it changes, so
 * its age would stay at "just now", and only an age whose words changed is drawn.
 */
import { computed } from 'vue';
import { useNow } from '../../now';
import { agoCompact } from '../../time-format.mjs';

const props = defineProps<{ at?: string }>();
const now = useNow(15_000);
const said = computed(() => agoCompact(props.at, now.value));
</script>

<template>{{ said }}</template>
