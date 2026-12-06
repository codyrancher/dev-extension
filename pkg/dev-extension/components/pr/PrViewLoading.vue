<script>
// The pull request view while it is read (WorkspacePr): its status line, its tabs on the tab it will open on, and its
// first cards, each where it will be, so the view opens at its final size and nothing moves when the pull request
// lands (the person, 2026-12-06). `part` is the piece drawn: the view draws its own sticky tab bar once its header
// is up, between the status line (`status`) and the cards (`body`); before that, `all` is the three.
import {
  Box, Stack, UiSkeleton, UiTabBar,
} from '../../ui';

export default {
  name: 'PrViewLoading',

  components: {
    Box, Stack, UiSkeleton, UiTabBar,
  },

  props: {
    part: {
      type:      String,
      default:   'all',
      validator: (v) => ['all', 'status', 'body'].includes(v),
    },
    /** The view's tabs (pr-view.mjs prTabs), for `all`. */
    tabs: {
      type:    Array,
      default: () => [],
    },
    /** The tab it opens on, '' while that is not known yet. */
    tab: {
      type:    String,
      default: '',
    },
  },

  emits: ['update:tab'],
};
</script>

<template>
  <Stack
    gap="4"
    aria-busy="true"
    :data-testid="`pr-loading-${ part }`"
  >
    <UiSkeleton
      v-if="part !== 'body'"
      width="45%"
    />
    <UiTabBar
      v-if="part === 'all'"
      :model-value="tab"
      :tabs="tabs"
      size="sm"
      aria-label="Views of the pull request"
      @update:model-value="$emit('update:tab', $event)"
    />
    <!-- A tab's first lines (the walk's summary and its boxes), then two cards a diff's height. -->
    <Stack
      v-if="part !== 'status'"
      gap="3"
    >
      <UiSkeleton
        size="meta"
        width="20%"
      />
      <UiSkeleton
        size="control"
        width="60%"
      />
      <Box
        v-for="n in 2"
        :key="n"
        bordered
        radius="card"
        pad="3"
        min-height="200px"
      >
        <Stack gap="2">
          <UiSkeleton width="50%" />
          <UiSkeleton
            size="meta"
            width="80%"
          />
          <UiSkeleton
            size="meta"
            width="70%"
          />
        </Stack>
      </Box>
    </Stack>
  </Stack>
</template>
