<script>
// The rows of setup and of removal (P2's design 1.4 and 2.3): a state glyph, the label, the state and its times
// ("Starting · 48 s, usually 90 s", "Ready · took 1 min 12 s"), what it is downloading and for how long, and with a slow
// or failed row, or a download cut off, the object's name as a link to its page in Rancher and, under the row, what
// happened, the cluster's reason quoted and the fix (R13). No row ever shows a reason without a fix line (R19): a
// failure with no fix is drawn as its reason and the stuck fix.
import {
  Row, Stack, UiButton, UiIcon, UiLink, UiList, UiListRow, UiStatusLine, UiText,
} from '../../ui';
import {
  installRowWords, installRowIsSlow, installRowMessage, installDownloadLine, installDownloadWords,
} from '../../install-messages.mjs';

export default {
  name: 'SetupRows',

  components: {
    Row, Stack, UiButton, UiIcon, UiLink, UiList, UiListRow, UiStatusLine, UiText,
  },

  emits: ['retry'],

  props: {
    /** `{ id, label, status, startedAt, typicalMs, tookMs, href, resourceLabel, failure, doing, downloading, optional, words, said, running }`. */
    rows: { type: Array, required: true },
    now: { type: Number, required: true },
    removal: { type: Boolean, default: false },
    /** A retry is running: the shared browser's own Retry is busy. */
    retrying: { type: Boolean, default: false },
  },

  methods: {
    slow(row) {
      return installRowIsSlow(row, this.now);
    },

    rowState(row) {
      if (row.status === 'ready') {
        return 'ok';
      }
      if (row.status === 'failed') {
        return 'error';
      }
      if (row.status === 'running') {
        return this.under(row) ? 'warn' : 'running';
      }

      // One that waits for a person says so in words of its own.
      return row.said ? 'warn' : 'idle';
    },

    words(row) {
      // What the shared browser's Chromium says, once its pod runs (shared-browser-status.mjs), and what was kept (install-state.ts).
      if (row.said) {
        return row.said;
      }
      if (row.status === 'ready' && row.words) {
        return row.words;
      }
      if (row.status === 'running' && row.downloading && !this.removal && !this.slow(row)) {
        return installDownloadWords(row.downloading);
      }
      let state = row.status === 'pending' ? 'waiting' : row.status;

      if (row.status === 'running') {
        state = this.slow(row) ? 'slow' : 'running';
      }

      return installRowWords({
        state,
        elapsedMs: row.startedAt ? this.now - row.startedAt : 0,
        typicalMs: row.typicalMs,
        tookMs:    row.tookMs,
        removal:   this.removal,
      });
    },

    /** What sits under a row: its failure, its interrupted download, or its stuck line (install-messages.mjs). */
    under(row) {
      return installRowMessage(row, this.now, { removal: this.removal });
    },

    /**
     * The shared browser's own Retry, beside whatever is under its row: setup never waits for it. Not for a Chromium that
     * does not answer: a retry makes what is missing, and its Deployment is there.
     */
    ownRetry(row) {
      return row.optional && !this.removal && !row.said && !!this.under(row);
    },

    second(row) {
      if (row.status !== 'running' || row.said || (this.slow(row) && !this.removal)) {
        return '';
      }
      const doing = installDownloadLine(row.downloading, this.now) || row.doing || '';

      if (row.optional && !this.removal) {
        return doing ? `${ doing }. Workbench opens without waiting for this one.` : 'Workbench opens without waiting for this one.';
      }

      return doing || row.running || '';
    },
  },
};
</script>

<template>
  <UiList data-testid="dev-setup-rows">
    <UiListRow
      v-for="row in rows"
      :key="row.id"
      :state="rowState(row)"
      :data-testid="`dev-setup-row-${ row.id }`"
      :data-status="row.status"
    >
      <template #title>
        <Row
          gap="2"
          align="baseline"
          wrap
        >
          <UiText weight="medium">
            {{ row.label }}
          </UiText>
          <UiText
            size="sm"
            :tone="rowState(row) === 'warn' ? 'attention' : rowState(row) === 'error' ? 'error' : 'muted'"
            data-testid="dev-setup-row-words"
          >
            {{ words(row) }}
          </UiText>
        </Row>
      </template>
      <template
        v-if="second(row)"
        #meta
      >
        <UiText
          size="sm"
          tone="muted"
        >
          {{ second(row) }}
        </UiText>
      </template>
      <template
        v-if="row.href && row.resourceLabel && under(row)"
        #actions
      >
        <UiLink
          :href="row.href"
          external
          :title="`Open ${ row.resourceLabel } in Rancher`"
        >
          <Row
            gap="1"
            align="center"
          >
            <UiText
              size="xs"
              mono
              tone="accent"
            >
              {{ row.resourceLabel }}
            </UiText>
            <UiIcon
              name="icon-external-link"
              size="xs"
              tone="accent"
            />
          </Row>
        </UiLink>
      </template>
      <template
        v-if="under(row)"
        #detail
      >
        <Stack
          v-if="row.status !== 'failed' && !under(row).what"
          gap="1"
          data-testid="dev-setup-row-slow"
        >
          <UiText
            v-if="under(row).quote"
            size="xs"
            tone="muted"
            mono
          >
            {{ under(row).quote }}
          </UiText>
          <UiText size="sm">
            {{ under(row).fix }}
          </UiText>
        </Stack>
        <UiStatusLine
          v-else
          :state="row.status === 'failed' ? 'error' : 'warn'"
          :spoken="''"
          strong
          data-testid="dev-setup-row-failure"
        >
          {{ under(row).what || 'This step failed.' }}
          <template
            v-if="under(row).quote"
            #quote
          >
            {{ under(row).quote }}
          </template>
          <template #fix>
            {{ under(row).fix }}
          </template>
        </UiStatusLine>
        <Row
          v-if="ownRetry(row)"
          justify="end"
        >
          <UiButton
            variant="secondary"
            size="small"
            :busy="retrying"
            data-testid="dev-setup-row-retry"
            @click="$emit('retry', row.id)"
          >
            Retry the shared browser
          </UiButton>
        </Row>
      </template>
    </UiListRow>
  </UiList>
</template>
