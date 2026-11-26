<script>
/**
 * A pull request's approvals, opened from "For review"'s "Approved by …" (2026-11-19): who approved, what
 * they said with it (or that they said nothing), and each approval on GitHub. The chip used to be a link
 * to the first approval with the words only in its hover title, which a phone never shows and a long
 * message did not fit. Read fresh when it opens (WorkspaceRail's openApproval); the words are GitHub
 * markdown, drawn as the pull request panel draws a comment (renderMd escapes any HTML in them).
 */
import {
  Box, Card, Row, Stack, UiBanner, UiButton, UiIcon, UiLink, UiModal, UiSpinner, UiText,
} from '../ui';
import { renderMd } from './pr/diff';
import { stamp } from '../automations';

export default {
  name: 'ApprovalDetails',

  components: {
    Box, Card, Row, Stack, UiBanner, UiButton, UiIcon, UiLink, UiModal, UiSpinner, UiText,
  },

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
  <UiModal
    title="Approved"
    size="medium"
    data-testid="approval-details"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <UiSpinner
        v-if="loading && !approvals.length"
        size="sm"
        label="Reading the approvals…"
      />
      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />
      <UiText
        v-if="!loading && !error && !approvals.length"
        as="p"
        tone="muted"
      >
        GitHub lists no approval on this pull request now.
        <UiLink
          v-if="prUrl"
          :href="prUrl"
          external
        >
          Open the pull request <UiIcon
            name="icon-external-link"
            size="xs"
          />
        </UiLink>
      </UiText>
      <Card
        v-for="approval in approvals"
        :key="approval.url || approval.at"
        as="article"
        pad="3"
        gap="2"
        data-testid="approval-details-item"
      >
        <Row
          gap="2"
          align="baseline"
          wrap
        >
          <UiText weight="bold">
            {{ approval.author || 'Somebody' }}
          </UiText>
          <UiText>approved</UiText>
          <UiText
            v-if="approval.at"
            tone="muted"
          >
            {{ stamp(approval.at) }}
          </UiText>
        </Row>
        <!-- eslint-disable vue/no-v-html -->
        <Box
          v-if="approval.body"
          v-html="renderMd(approval.body)"
        />
        <!-- eslint-enable vue/no-v-html -->
        <UiText
          v-else
          as="p"
          tone="muted"
        >
          No message.
        </UiText>
        <UiLink
          v-if="approval.url"
          :href="approval.url"
          external
        >
          Open the approval on GitHub <UiIcon
            name="icon-external-link"
            size="xs"
          />
        </UiLink>
      </Card>
    </Stack>
    <template #footer>
      <UiButton
        variant="secondary"
        data-testid="approval-details-close"
        @click="$emit('close')"
      >
        Close
      </UiButton>
    </template>
  </UiModal>
</template>
