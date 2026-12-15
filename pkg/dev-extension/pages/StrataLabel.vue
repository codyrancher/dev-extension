<script setup lang="ts">
/** One Strata label. The view is keyed by the id, so moving down the tree to another label starts fresh. */
import { computed } from 'vue';
import { useHostRoute } from '../strata/router';
import { Box, Stack, Row, UiLink, UiIcon, UiText } from '../ui';
import LabelView from '../components/strata/LabelView.vue';
import { DEV_PRODUCT, BLANK_CLUSTER, STRATA_ROUTE } from '../config/constants';

const route = useHostRoute();
const labelId = computed(() => String(route.value.params.id || ''));
const listTo = { name: STRATA_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
</script>

<template>
  <Box
    inset
    fill
    scroll="y"
    max-width="1000px"
    center
  >
    <!--
      As tall as the page at least, so "You can't open this label" fills it as a note's does (design review W6), and as
      tall as a long label, so the page still scrolls with its inset below the last section: the filling Stack alone
      shrank to the page, and what overflowed it scrolled with no inset at the end.
    -->
    <Box
      fill
      min-height="auto"
    >
      <Stack
        gap="4"
        fill
      >
        <UiLink
          :to="listTo"
          data-testid="strata-back"
        >
          <Row gap="2">
            <UiIcon
              name="icon-chevron-left"
              size="sm"
            />
            <UiText tone="accent">
              Notes
            </UiText>
          </Row>
        </UiLink>
        <LabelView
          :key="labelId"
          :label-id="labelId"
        />
      </Stack>
    </Box>
  </Box>
</template>
