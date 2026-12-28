<script>
// Said when a press needed a part of the page that did not load (page-parts.ts, which decides when): Workbench was
// updated since this tab was opened, with Reload page, or the connection failed. It stays until it is closed.
import {
  Row, UiButton, UiIconButton, UiText, UiToast,
} from '../ui';

export default {
  name: 'PagePartNotice',

  components: {
    Row, UiButton, UiIconButton, UiText, UiToast,
  },

  props: {
    words:  { type: String, required: true },
    /** The part went with an update, so a reload brings it. */
    reload: { type: Boolean, default: false },
  },

  emits: ['reload', 'close'],
};
</script>

<template>
  <!-- Over a page's bottom bar, not on it: the bar holds what saves the words a reload would lose. -->
  <UiToast
    :duration="0"
    offset="bar"
    data-testid="page-part-notice"
    @close="$emit('close')"
  >
    <UiText>{{ words }}</UiText>
    <template #action>
      <Row
        gap="2"
        align="center"
      >
        <UiButton
          v-if="reload"
          variant="primary"
          size="small"
          data-testid="page-part-reload"
          @click="$emit('reload')"
        >
          Reload page
        </UiButton>
        <UiIconButton
          icon="icon-close"
          size="sm"
          aria-label="Dismiss"
          data-testid="page-part-close"
          @click="$emit('close')"
        />
      </Row>
    </template>
  </UiToast>
</template>
