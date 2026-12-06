<script>
// Next up while it loads, in the shape it lands in (nextup-cards-v3.md §2.5): the filter bar's lines, a section's
// heading, then three decision cards - the card's links, its title, its prep line and the action's bar - so nothing
// moves when the list arrives. Next up draws it, and so does its frame before Next up's code has loaded
// (WidgetSkeleton), so the two are one picture.
import { NarrowMixin } from '../../design/narrow';
import {
  Stack, UiDecisionStack, UiItemCard, UiList, UiSkeleton,
} from '../../ui';

export default {
  name: 'NextUpSkeleton',

  mixins: [NarrowMixin],

  components: {
    Stack, UiDecisionStack, UiItemCard, UiList, UiSkeleton,
  },

  props: {
    /** The filter bar's lines: not while GitHub's first read after Connect GitHub fills a list that has none. */
    filters: {
      type:    Boolean,
      default: true,
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    aria-busy="true"
    data-testid="next-up-loading"
  >
    <!-- The type of work's tabs, then the view's line; on a phone the filter field is a line of its own. -->
    <Stack
      v-if="filters"
      gap="2"
    >
      <UiSkeleton
        size="control"
        :width="narrow ? '100%' : '50%'"
      />
      <UiSkeleton
        size="control"
        width="100%"
      />
      <UiSkeleton
        v-if="narrow"
        size="control"
        width="100%"
      />
    </Stack>
    <Stack gap="3">
      <UiSkeleton width="30%" />
      <UiList
        grid
        :max-cols="1"
        label="Workbench, loading"
      >
        <UiItemCard
          v-for="n in 3"
          :key="n"
          layout="decision"
          stacked
          tone="muted"
          data-testid="next-up-skeleton"
        >
          <template #lead>
            <UiSkeleton
              size="meta"
              width="45%"
            />
          </template>
          <template #title>
            <UiSkeleton width="60%" />
          </template>
          <template #excerpt>
            <UiSkeleton width="40%" />
          </template>
          <template #footer>
            <UiDecisionStack>
              <UiSkeleton
                size="control"
                width="100%"
              />
            </UiDecisionStack>
          </template>
        </UiItemCard>
      </UiList>
    </Stack>
  </Stack>
</template>
