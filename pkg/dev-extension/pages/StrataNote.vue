<script setup lang="ts">
/** One Strata note. The view is keyed by the id, so another note is a fresh editor. */
import { computed } from 'vue';
import { useHostRoute } from '../strata/router';
import { Box, Stack, Row, UiLink, UiIcon, UiText } from '../ui';
import NoteView from '../components/strata/NoteView.vue';
import { DEV_PRODUCT, BLANK_CLUSTER, STRATA_ROUTE } from '../config/constants';

const route = useHostRoute();
const noteId = computed(() => String(route.value.params.id || ''));
const listTo = { name: STRATA_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } };
</script>

<template>
  <Box
    inset
    fill
    max-width="780px"
    center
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
      <NoteView
        :key="noteId"
        :note-id="noteId"
      />
    </Stack>
  </Box>
</template>
