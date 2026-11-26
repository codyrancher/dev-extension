<script setup lang="ts">
/**
 * The deck before the first read comes back.
 *
 * Drawn as the deck rather than as a loading state: the same frame at the same size in the same
 * place, the same two bands above it, and inside it the shapes a card is actually made of - the
 * chip and the repository, a title of two lines, a byline, a rule, some body, and the row of
 * actions along the bottom. Three grey rectangles told you a rectangle was coming and then the
 * whole layout changed under you; this way the only thing that happens when the cards land is
 * that the words appear.
 */
import {
  Box, Card, Stack, UiSpinner,
} from '../../ui';
</script>

<template>
  <Box fill pad="5" role="status" aria-label="Gathering what needs you">
    <Card pad="6" gap="4">
      <Stack gap="3" align="center">
        <UiSpinner size="lg" label="Gathering what needs you…" />
      </Stack>
    </Card>
  </Box>
</template>
