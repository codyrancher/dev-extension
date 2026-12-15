<script>
// The line over My Work's loading lists while the first read after Connect GitHub runs (2026-12-01b, N7): what it waits
// on and how long it has taken so far, so it is seen to move. A screen reader hears the same words once, without the
// seconds: a live region that changed every second would never stop talking.
import { UiText } from '../../ui';
import { home } from '../../home/home-data';
import { queueSyncLine } from '../../my-work-standing.mjs';
import { subscribeNow } from '../../now';

export default {
  name: 'HomeQueueSyncLine',

  components: { UiText },

  data() {
    return { now: Date.now() };
  },

  computed: {
    line() {
      return queueSyncLine({
        standing: home.queue.standing, connectedAt: home.queue.connectedAt, missing: home.queue.work?.missing, now: this.now,
      });
    },

    words() {
      return queueSyncLine({ standing: home.queue.standing, missing: home.queue.work?.missing });
    },
  },

  mounted() {
    this.stopClock = subscribeNow(1000, (t) => {
      this.now = t;
    });
  },

  beforeUnmount() {
    this.stopClock?.();
  },
};
</script>

<template>
  <UiText
    tone="muted"
    aria-hidden="true"
    data-testid="next-up-syncing"
  >
    {{ line }}
  </UiText>
  <UiText
    role="status"
    sr-only
  >
    {{ words }}
  </UiText>
</template>
