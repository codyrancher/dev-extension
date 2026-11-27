<script>
/**
 * ── workspace design (2026-11-27) ── The workspace page's review links: what came back from the stage
 * (each opens over the page), the static site share, the pull request or issues it is linked to and its
 * CI (each leaves for GitHub), and the approval and reviewers (each opens a dialog).
 *
 * They were a captioned card of their own, "FOR REVIEW", in four looks: a "›" on some, a "↗" on others, a
 * filled chip and red text. Now one look (UiLinkAction): no glyph for what opens over the page, the
 * external mark for what leaves, and a count or a state as a small badge after the label. On a desktop they
 * run after the stage's actions on one row; on a phone they are the last thing on the page, a list of 44px
 * rows, which is why they are a component the rail draws in either place.
 */
import { Row, UiLinkAction, UiSpinner, UiText } from '../ui';
import WorkspaceTools from './WorkspaceTools.vue';
import { linkLabelOf } from '../rail-links.mjs';

export default {
  name: 'WorkspaceLinks',

  components: {
    Row, UiLinkAction, UiSpinner, UiText, WorkspaceTools
  },

  props: {
    /** What came back from the stage: `[{ id, title, parts? }]`. */
    sections: {
      type:    Array,
      default: () => [],
    },
    workspace: {
      type:     Object,
      required: true,
    },
    idleStage: {
      type:    Boolean,
      default: false,
    },
    server: {
      type:    Boolean,
      default: false,
    },
    repo: {
      type:    String,
      default: '',
    },
    /** `[{ key, label, url }]`: the pull request or issues this work is linked to. */
    linked: {
      type:    Array,
      default: () => [],
    },
    /** `{ badge, tone, url, title }` or null. */
    ci: {
      type:    Object,
      default: null,
    },
    /** `{ label, title }` or null. */
    approval: {
      type:    Object,
      default: null,
    },
    /** `{ label, tone, title }` or null. */
    reviewers: {
      type:    Object,
      default: null,
    },
    reading: {
      type:    Boolean,
      default: false,
    },
    /** What to say when there is nothing to link, or '' to say nothing. */
    empty: {
      type:    String,
      default: '',
    },
  },

  emits: ['open', 'approval', 'reviewers', 'notice', 'error'],

  computed: {
    links() {
      return this.sections.map((section) => ({ section, ...linkLabelOf(section.title, section.parts) }));
    },

    nothing() {
      return !!this.workspace.preview && !this.sections.length && !this.linked.length && !this.ci && !this.approval && !this.reviewers;
    },
  },
};
</script>

<template>
  <UiText
    v-if="nothing"
    size="sm"
    tone="muted"
  >
    {{ reading ? 'Reading…' : empty }}
  </UiText>
  <Row
    v-else
    gap="4"
    row-gap="0"
    align="center"
    wrap
    role="group"
    aria-label="For review"
  >
    <UiLinkAction
      v-for="link in links"
      :key="link.section.id"
      :badge="link.badge"
      :badge-tone="link.tone"
      :title="link.section.title"
      :data-section="link.section.id"
      @click="$emit('open', link.section)"
    >
      {{ link.label }}
    </UiLinkAction>
    <!-- The static site share, after the change it serves. -->
    <WorkspaceTools
      v-if="!workspace.preview"
      :workspace="workspace.name"
      :idle-stage="idleStage"
      :server="server"
      :repo="repo"
      @notice="$emit('notice', $event)"
      @error="$emit('error', $event)"
    />
    <UiLinkAction
      v-for="link in linked"
      :key="link.key"
      :href="link.url"
      data-testid="dev-for-review-link"
      :title="`Open ${ link.label } on GitHub`"
    >
      {{ link.label }}
    </UiLinkAction>
    <UiLinkAction
      v-if="ci"
      :href="ci.url || ''"
      :badge="ci.badge"
      :badge-tone="ci.tone || 'default'"
      data-testid="dev-for-review-ci"
      :title="ci.title"
    >
      CI
    </UiLinkAction>
    <UiLinkAction
      v-if="approval"
      :badge="approval.badge"
      badge-tone="done"
      data-testid="dev-for-review-approval"
      :title="approval.title"
      @click="$emit('approval')"
    >
      Approved
    </UiLinkAction>
    <UiLinkAction
      v-if="reviewers"
      :badge="reviewers.badge"
      :badge-tone="reviewers.tone || 'default'"
      data-testid="dev-for-review-reviewers"
      :title="reviewers.title"
      @click="$emit('reviewers')"
    >
      Reviewers
    </UiLinkAction>
    <UiSpinner
      v-if="reading"
      size="sm"
    />
  </Row>
</template>
