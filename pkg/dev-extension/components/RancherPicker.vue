<script>
// The "where should this run?" modal, asked each time a workspace is started.
//
// It is mounted once, in the sidebar, and registers itself with ranchers.ts so a start deep in
// reviews.ts can open it without threading props through every button that starts work. `pick`
// returns a promise the confirm/cancel resolves: the chosen Rancher's URL ('' for this one), or
// null when the person closes it, which the caller turns into a quiet abort.
//
// A DevModal at its `auto` size: as tall as the list of Ranchers, and the whole screen on a phone.
import {
  Card, Row, Stack, UiBadge, UiButton, UiIcon, UiModal, UiText,
} from '../ui';
import {
  listRanchers, registerRancherPicker, RANCHER_STEPS
} from '../ranchers';

export default {
  name: 'RancherPicker',

  components: {
    Card, Row, Stack, UiBadge, UiButton, UiIcon, UiModal, UiText,
  },

  data() {
    return {
      open: false, ranchers: [], selected: '', loading: false, resolver: null,
    };
  },

  computed: {
    // Every Rancher, each marked with whether it can be picked: this one always, an instance once
    // it is up (it has no address to talk to before then). A non-ready instance is shown, greyed,
    // so it is clear it exists and is on its way rather than missing.
    rows() {
      return this.ranchers.map((rancher) => {
        const ready = rancher.kind === 'host' || rancher.phase === 'ready';

        return {
          value:  rancher.url || '',
          name:   rancher.name,
          host:   (rancher.url || '').replace(/^https?:\/\//, ''),
          kind:   rancher.kind,
          ready,
          detail: ready ? '' : (rancher.detail || RANCHER_STEPS[rancher.step] || 'starting'),
        };
      });
    },

    // Only a ready row that is actually selected can be confirmed - never while the list is still
    // loading (the remembered choice is unvalidated until then), never a stale/gone target.
    canConfirm() {
      return !this.loading && this.rows.some((r) => r.ready && r.value === this.selected);
    },
  },

  mounted() {
    registerRancherPicker(this.pick);
  },

  beforeUnmount() {
    registerRancherPicker(null);
    this.settle(null); // a start awaiting the picker on a closing page is cancelled, not left hanging
  },

  methods: {
    /** Open the modal and resolve with the chosen URL, or null on cancel. See ranchers.ts pickRancher. */
    pick({ store, current }) {
      this.settle(null); // a prior pick still pending (should not happen) is cancelled, never orphaned
      this.loading = true;
      this.open = true;
      this.selected = current || '';
      this.ranchers = [];
      listRanchers(store)
        .then((list) => {
          this.ranchers = list || [];
          // Fall back to this Rancher if the remembered choice is gone or not up any more.
          if (!this.rows.some((r) => r.ready && r.value === this.selected)) {
            this.selected = '';
          }
        })
        .catch(() => { this.ranchers = []; })
        .finally(() => { this.loading = false; });

      return new Promise((resolve) => { this.resolver = resolve; });
    },

    choose(row) {
      if (row.ready) {
        this.selected = row.value;
      }
    },

    /** Resolve the pending pick (if any) and close, without settling twice. */
    settle(value) {
      const resolve = this.resolver;

      this.resolver = null;
      this.open = false;
      resolve?.(value);
    },

    confirm() {
      if (!this.canConfirm) {
        return;
      }
      this.settle(this.selected);
    },

    cancel() {
      this.settle(null);
    },
  },
};
</script>

<template>
  <UiModal
    v-if="open"
    title="Where should this workspace run?"
    @close="cancel"
  >
    <Stack gap="3">
      <UiText
        as="p"
        tone="muted"
      >
        New work runs on the Rancher you pick. This defaults to your last choice.
      </UiText>

      <UiText
        v-if="loading && !rows.length"
        as="div"
        tone="muted"
      >
        Loading Ranchers…
      </UiText>

      <Stack gap="3">
        <Card
          v-for="row in rows"
          :key="row.value + row.name"
          as="button"
          type="button"
          row
          interactive
          tone="raised"
          :selected="row.ready && row.value === selected"
          :disabled="!row.ready"
          @click="choose(row)"
        >
          <UiIcon
            :name="row.ready && row.value === selected ? 'icon-checkmark' : 'icon-dot'"
            size="xs"
            :tone="row.ready && row.value === selected ? 'accent' : 'muted'"
          />
          <Stack gap="1">
            <Row
              gap="2"
              align="center"
            >
              <UiText weight="semibold">
                {{ row.name }}
              </UiText>
              <UiBadge
                v-if="row.kind === 'host'"
                size="xs"
                tone="muted"
              >
                this Rancher
              </UiBadge>
            </Row>
            <UiText
              size="sm"
              tone="muted"
            >
              {{ row.ready ? row.host : row.detail }}
            </UiText>
          </Stack>
        </Card>
      </Stack>
    </Stack>

    <template #footer>
      <UiButton
        variant="primary"
        :disabled="!canConfirm"
        @click="confirm"
      >
        Start here
      </UiButton>
      <UiButton
        variant="secondary"
        @click="cancel"
      >
        Cancel
      </UiButton>
    </template>
  </UiModal>
</template>
