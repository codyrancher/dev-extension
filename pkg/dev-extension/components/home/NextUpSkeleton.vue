<script>
// Next up while it loads, in the shape it lands in (nextup-cards-v3.md §2.5), each piece where the real one will be,
// so nothing moves when the list arrives: the filter bar's lines in the filter bar's place (`filters`), and in the
// list's place (`list`) the jump bar's line on a wide screen, a section's heading, then the layout's `rows` decision
// cards, each with the real card's lines - its references, its title, its review's two lines, the prep line beside
// its avatar, the button and its workspace's line under it. Next up draws the two parts where its own will be; its
// frame draws `all`, the two in Next up's own column, before Next up's code has loaded (WidgetSkeleton), so the three
// are one picture.
import { NarrowMixin } from '../../design/narrow';
import {
  Box, Row, Stack, StickyBar, UiDecisionStack, UiItemCard, UiList, UiSkeleton, UiText,
} from '../../ui';
import { skeletonRows } from '../../my-work-cache.mjs';

export default {
  name: 'NextUpSkeleton',

  mixins: [NarrowMixin],

  components: {
    Box, Row, Stack, StickyBar, UiDecisionStack, UiItemCard, UiList, UiSkeleton, UiText,
  },

  props: {
    /** `filters` (the filter bar's place), `list` (the list's place), or `all`, the two as Next up's column holds them. */
    part: {
      type:      String,
      default:   'all',
      validator: (v) => ['all', 'filters', 'list'].includes(v),
    },
    /** The filter bar's lines, in `all`: not while GitHub's first read after Connect GitHub fills a list that has none. */
    filters: {
      type:    Boolean,
      default: true,
    },
    /** The widget's `rows` (home-layout.mjs): how many cards stand in for the list. */
    rows: {
      type:    Number,
      default: 5,
    },
  },

  computed: {
    cards() {
      return skeletonRows(this.rows);
    },
  },
};
</script>

<template>
  <!-- Next up's column (NextUpWidget's own Stack, Box and Stack): the filter bar's place, then the list's. -->
  <Stack
    v-if="part === 'all'"
    gap="3"
    aria-busy="true"
  >
    <Box>
      <Stack gap="3">
        <NextUpSkeleton
          v-if="filters"
          part="filters"
        />
        <Stack gap="4">
          <NextUpSkeleton
            part="list"
            :rows="rows"
          />
        </Stack>
      </Stack>
    </Box>
  </Stack>
  <!--
    The filter bar (NextUpFilterBar): the type of work's tabs, then the view, the filter and the two pickers on one line;
    on a phone the tabs are one switcher, the three buttons share a line and the filter field is a line of its own.
  -->
  <Stack
    v-else-if="part === 'filters'"
    gap="2"
    aria-busy="true"
    data-testid="next-up-loading-filters"
  >
    <!-- In a Row, as each line here is: a bar on a line of text would stand a few pixels taller than the control. -->
    <Row>
      <UiSkeleton
        size="control"
        :width="narrow ? '100%' : '50%'"
      />
    </Row>
    <Row
      gap="2"
      :wrap="narrow"
    >
      <UiSkeleton
        size="control"
        :width="narrow ? '28%' : '96px'"
      />
      <UiSkeleton
        v-if="!narrow"
        size="control"
        width="100%"
      />
      <UiSkeleton
        size="control"
        :width="narrow ? '28%' : '128px'"
      />
      <UiSkeleton
        size="control"
        :width="narrow ? '28%' : '112px'"
      />
      <UiSkeleton
        v-if="narrow"
        size="control"
        width="100%"
      />
    </Row>
  </Stack>
  <!-- The list: the jump bar's line (not on a phone), a section's heading and its cards, in the list's own spacing. -->
  <Stack
    v-else
    gap="4"
    aria-busy="true"
    data-testid="next-up-loading"
  >
    <StickyBar
      v-if="!narrow"
      controls
      tone="raised"
    >
      <!-- A line of text's height: the bar is its 32 with its chips inside its padding. -->
      <Row>
        <UiSkeleton width="40%" />
      </Row>
    </StickyBar>
    <Box
      pad="4"
      pad-inline="0"
      :flush-top="!narrow"
    >
      <Stack gap="3">
        <!-- A section's heading, its 20px line. -->
        <Box min-height="20px">
          <Row>
            <UiSkeleton width="30%" />
          </Row>
        </Box>
        <UiList
          grid
          :max-cols="1"
          label="Workbench, loading"
        >
          <UiItemCard
            v-for="n in cards"
            :key="n"
            layout="decision"
            stacked
            tone="muted"
            data-testid="next-up-skeleton"
          >
            <!-- Its references, and when it last changed: one line on a wide card, two on a phone's. -->
            <template #lead>
              <UiText size="xs">
                <UiSkeleton
                  size="meta"
                  :width="narrow ? '220px' : '260px'"
                />
              </UiText>
              <UiText size="xs">
                <UiSkeleton
                  size="meta"
                  width="96px"
                />
              </UiText>
            </template>
            <template #title>
              <UiSkeleton :width="narrow ? '90%' : '60%'" />
              <UiSkeleton
                v-if="narrow"
                width="55%"
              />
            </template>
            <!-- Where it stands: its board's state, then its review and reviewers. -->
            <template #meta>
              <Stack gap="1">
                <!-- A small badge's height. -->
                <Box min-height="18px">
                  <UiSkeleton
                    size="meta"
                    width="56px"
                  />
                </Box>
                <UiText size="xs">
                  <UiSkeleton
                    size="meta"
                    width="200px"
                  />
                </UiText>
              </Stack>
            </template>
            <template #figure>
              <UiSkeleton
                size="meta"
                width="16px"
              />
            </template>
            <template #excerpt>
              <UiSkeleton
                size="meta"
                width="30%"
              />
            </template>
            <template #footer>
              <UiDecisionStack>
                <UiSkeleton
                  size="control"
                  width="100%"
                />
                <template #link>
                  <UiText size="xs">
                    <UiSkeleton
                      size="meta"
                      width="72px"
                    />
                  </UiText>
                </template>
              </UiDecisionStack>
            </template>
          </UiItemCard>
        </UiList>
      </Stack>
    </Box>
  </Stack>
</template>
