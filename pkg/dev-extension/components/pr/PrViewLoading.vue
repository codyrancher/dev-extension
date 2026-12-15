<script>
// The pull request view while it is read (WorkspacePr): its status line, its tabs on the tab it will open on, and its
// first cards, each where it will be, so the view opens at its final size and nothing moves when the pull request
// lands (the person, 2026-12-06). `part` is the piece drawn: the view draws its own sticky tab bar once its header
// is up, between the status line (`status`) and the cards (`body`); before that, `all` is the three, under the
// dialog's header as the view's own will be: its title, on a phone the "#n · author" line under it, and on a wide
// screen the face's button, so the tabs do not drop when the view's header replaces this one.
import {
  Box, Row, Spacer, Stack, StickyBar, UiModalHead, UiSkeleton, UiTabBar, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';

export default {
  name: 'PrViewLoading',

  mixins: [NarrowMixin],

  components: {
    Box, Row, Spacer, Stack, StickyBar, UiModalHead, UiSkeleton, UiTabBar, UiText,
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
    /** The pull request's number, 0 while it is not known: said where the view's header will say it. */
    number: {
      type:    Number,
      default: 0,
    },
    /** Drawn in place of the whole view (a dialog's body, not inside WorkspacePr): the view's own gutter around it. */
    inset: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:tab'],
};
</script>

<template>
  <Box
    :pad="inset ? 4 : 0"
    aria-busy="true"
    :data-testid="`pr-loading-${ part }`"
  >
    <!-- The dialog's header as the view's will be (WorkspacePr's UiModalHead): its lines and its button's room. -->
    <UiModalHead
      v-if="part === 'all'"
      :label="number ? `Pull request #${ number }` : 'Pull request'"
    >
      <template #title>
        <UiText
          v-if="number && !narrow"
          tone="muted"
        >
          #{{ number }}
        </UiText>
        <UiSkeleton :width="narrow ? '70%' : '40%'" />
      </template>
      <template #subtitle>
        <template v-if="narrow && number">
          #{{ number }}
        </template>
        <UiSkeleton
          v-else-if="narrow"
          size="meta"
          width="30%"
        />
      </template>
      <template #head>
        <UiSkeleton
          v-if="!narrow"
          size="control"
          width="200px"
        />
      </template>
    </UiModalHead>
    <Stack gap="4">
      <!-- The status line, one line of its text. -->
      <UiText
        v-if="part !== 'body'"
        as="div"
      >
        <UiSkeleton width="45%" />
      </UiText>
      <!-- The view's own sticky bar, so the tabs sit where its tabs will. -->
      <StickyBar
        v-if="part === 'all'"
        controls
      >
        <Row
          gap="2"
          align="center"
          :fill="narrow"
        >
          <UiTabBar
            :model-value="tab"
            :tabs="tabs"
            size="sm"
            aria-label="Views of the pull request"
            @update:model-value="$emit('update:tab', $event)"
          />
          <Spacer v-if="!narrow" />
        </Row>
      </StickyBar>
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
  </Box>
</template>
