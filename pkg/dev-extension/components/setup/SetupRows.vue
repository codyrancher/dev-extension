<script>
// The rows of setup and of removal (P2's design 1.4 and 2.3): a state glyph, the label, the state and its times
// ("Starting · 48 s, usually 90 s", "Ready · took 1 min 12 s"), the object's name as a link to its page in Rancher,
// and under a slow or failed row what happened, the cluster's reason quoted and the fix (R13). No row ever shows a
// reason without a fix line (R19): a failure with no fix is drawn as its reason and the stuck fix.
import {
  Row, Stack, UiButton, UiIcon, UiLink, UiList, UiListRow, UiStatusLine, UiText,
} from '../../ui';
import { installRowWords, installRowSlow, installMessage } from '../../install-messages.mjs';

export default {
  name: 'SetupRows',

  components: {
    Row, Stack, UiButton, UiIcon, UiLink, UiList, UiListRow, UiStatusLine, UiText,
  },

  emits: ['retry'],

  props: {
    /** `{ id, label, status, startedAt, typicalMs, tookMs, href, resourceLabel, failure, doing, optional, words, running }`. */
    rows: { type: Array, required: true },
    now: { type: Number, required: true },
    removal: { type: Boolean, default: false },
    /** A retry is running: the shared browser's own Retry is busy. */
    retrying: { type: Boolean, default: false },
  },

  methods: {
    slow(row) {
      return installRowSlow({ state: row.status, startedAt: row.startedAt, typicalMs: row.typicalMs }, this.now);
    },

    rowState(row) {
      if (row.status === 'ready') {
        return 'ok';
      }
      if (row.status === 'failed') {
        return 'error';
      }
      if (row.status === 'running') {
        return this.slow(row) ? 'warn' : 'running';
      }

      return 'idle';
    },

    words(row) {
      if (row.status === 'ready' && row.words) {
        return row.words;
      }

      return installRowWords({
        state:     row.status === 'running' && this.slow(row) ? 'slow' : (row.status === 'pending' ? 'waiting' : row.status),
        elapsedMs: row.startedAt ? this.now - row.startedAt : 0,
        typicalMs: row.typicalMs,
        tookMs:    row.tookMs,
        removal:   this.removal,
      });
    },

    /** What sits under a row: its failure, its stuck line, or what it is doing. */
    under(row) {
      if (row.status === 'failed') {
        const failure = row.failure?.fix ? row.failure : { ...installMessage('stuck', { object: row.resourceLabel }, row.failure?.quote || row.reason || row.detail || ''), what: row.failure?.what || '' };

        // A row setup does not wait for has its own Retry (below), not setup's.
        return row.optional && !this.removal ? { ...failure, fix: String(failure.fix || '').replace(/Retry setup/g, 'Retry the shared browser') } : failure;
      }
      if (row.status === 'running' && this.slow(row)) {
        return installMessage('stuck', { object: row.resourceLabel }, row.reason || '');
      }

      return null;
    },

    second(row) {
      if (row.status !== 'running' || this.slow(row)) {
        return '';
      }
      if (row.optional && !this.removal) {
        return row.doing ? `${ row.doing }. Workbench opens without waiting for this one.` : 'Workbench opens without waiting for this one.';
      }

      return row.doing || row.running || '';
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
        v-if="row.href && row.resourceLabel"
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
        <UiStatusLine
          :state="row.status === 'failed' ? 'error' : 'warn'"
          :spoken="''"
          strong
          data-testid="dev-setup-row-failure"
        >
          {{ under(row).what || (row.status === 'failed' ? 'This step failed.' : `${ row.label } is taking longer than usual.`) }}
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
          v-if="row.optional && row.status === 'failed' && !removal"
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
