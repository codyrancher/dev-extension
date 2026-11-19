<script>
/**
 * A pull request's approvals, opened from "For review"'s "Approved by …" (2026-11-19): who approved, what
 * they said with it (or that they said nothing), and each approval on GitHub. The chip used to be a link
 * to the first approval with the words only in its hover title, which a phone never shows and a long
 * message did not fit. Read fresh when it opens (WorkspaceRail's openApproval); the words are GitHub
 * markdown, drawn as the pull request panel draws a comment (renderMd escapes any HTML in them).
 */
import DevModal from './DevModal.vue';
import { Banner } from '@components/Banner';
import { renderMd } from './pr/diff';
import { stamp } from '../automations';

export default {
  name: 'ApprovalDetails',

  components: { DevModal, Banner },

  props: {
    /** approvalsOf's answer, newest first: `{ author, body, url, at }`. */
    approvals: {
      type:    Array,
      default: () => [],
    },
    loading: {
      type:    Boolean,
      default: false,
    },
    error: {
      type:    String,
      default: '',
    },
    /** The pull request, for when GitHub lists no approval any more. */
    prUrl: {
      type:    String,
      default: '',
    },
  },

  emits: ['close'],

  methods: { renderMd, stamp },
};
</script>

<template>
  <DevModal
    title="Approved"
    size="medium"
    data-testid="approval-details"
    @close="$emit('close')"
  >
    <div class="approval-details">
      <p
        v-if="loading && !approvals.length"
        class="text-muted"
      >
        <i class="icon icon-spinner icon-spin" /> Reading the approvals…
      </p>
      <Banner
        v-if="error"
        color="error"
        :label="error"
      />
      <p
        v-if="!loading && !error && !approvals.length"
        class="text-muted"
      >
        GitHub lists no approval on this pull request now.
        <a
          v-if="prUrl"
          :href="prUrl"
          target="_blank"
          rel="noopener noreferrer"
        >Open the pull request <i class="icon icon-external-link" /></a>
      </p>
      <article
        v-for="approval in approvals"
        :key="approval.url || approval.at"
        class="approval-details__item"
        data-testid="approval-details-item"
      >
        <!-- A div, not a <header>: Rancher's globals lay every header out as a grid across the width. -->
        <div class="approval-details__head">
          <strong>{{ approval.author || 'Somebody' }}</strong> approved
          <span
            v-if="approval.at"
            class="text-muted"
          >{{ stamp(approval.at) }}</span>
        </div>
        <!-- eslint-disable vue/no-v-html -->
        <div
          v-if="approval.body"
          class="approval-details__body"
          v-html="renderMd(approval.body)"
        />
        <!-- eslint-enable vue/no-v-html -->
        <p
          v-else
          class="text-muted approval-details__none"
        >
          No message.
        </p>
        <a
          v-if="approval.url"
          :href="approval.url"
          target="_blank"
          rel="noopener noreferrer"
          class="approval-details__link"
        >Open the approval on GitHub <i class="icon icon-external-link" /></a>
      </article>
    </div>
    <template #footer>
      <button
        type="button"
        class="btn role-secondary"
        data-testid="approval-details-close"
        @click="$emit('close')"
      >
        Close
      </button>
    </template>
  </DevModal>
</template>

<style lang="scss" scoped>
.approval-details {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-4, 12px);

  p { margin: 0; }

  &__item {
    display:        flex;
    flex-direction: column;
    gap:            var(--dev-space-2, 6px);
    padding:        var(--dev-space-3, 8px) var(--dev-space-4, 12px);
    border:         1px solid var(--border);
    border-radius:  var(--r-md);
  }

  &__head {
    display:     flex;
    flex-wrap:   wrap;
    align-items: baseline;
    gap:         0 6px;
  }

  &__body {
    overflow-wrap: anywhere;
    line-height:   1.5;

    :deep(p) { margin: 0 0 var(--dev-space-2, 6px); }
    :deep(p:last-child) { margin-bottom: 0; }
    :deep(pre) { overflow-x: auto; }
    :deep(img) { max-width: 100%; }
  }

  &__link {
    align-self: flex-start;
    font-size:  13px;
  }
}
</style>
