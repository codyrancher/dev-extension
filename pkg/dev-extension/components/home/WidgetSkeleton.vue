<script>
// A My Work widget before its code has loaded (home/widgets.ts, each type's chunk): the skeleton the widget itself
// draws while it reads, so the frame is never empty and the switch from this to the widget's own loading is not
// seen. Next up's decision cards (NextUpSkeleton), a work list's cards (WorkList), Get set up's two lines.
import { Stack, UiSkeleton } from '../../ui';
import NextUpSkeleton from './NextUpSkeleton.vue';
import WorkList from './WorkList.vue';

export default {
  name: 'WidgetSkeleton',

  components: {
    Stack, UiSkeleton, NextUpSkeleton, WorkList,
  },

  props: {
    /** The layout's widget (defineAsyncComponent hands its loading component the widget's own props). */
    widget: {
      type:    Object,
      default: null,
    },
  },
};
</script>

<template>
  <NextUpSkeleton
    v-if="widget && widget.type === 'next-up'"
    :rows="widget.config && widget.config.rows"
  />
  <Stack
    v-else-if="widget && widget.type === 'setup'"
    gap="2"
    aria-busy="true"
  >
    <UiSkeleton width="40%" />
    <UiSkeleton
      size="meta"
      width="70%"
    />
  </Stack>
  <Stack
    v-else-if="widget && widget.type === 'hook-widget'"
    gap="2"
    aria-busy="true"
    data-testid="home-hook-widget-loading"
  >
    <UiSkeleton width="45%" />
    <UiSkeleton width="85%" />
    <UiSkeleton
      size="meta"
      width="65%"
    />
  </Stack>
  <WorkList
    v-else
    :rows="[]"
    loading
    :label="(widget && widget.title) || 'Loading'"
  />
</template>
