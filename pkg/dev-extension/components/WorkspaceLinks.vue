<script>
/**
 * ── workspace design (2026-11-27) ── The workspace page's review links: what came back from the stage
 * (each opens over the page), the static site share, the pull request or issues it is linked to and its
 * CI (each leaves for GitHub), and the approval (which opens a dialog). Reviewers are not one of them: the
 * pull request view's reviewers strip is where they are read and changed (pr-modal design §4.4).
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
    /** What came back from the stage: `[{ id, title, parts?, attention? }]`. */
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
    reading: {
      type:    Boolean,
      default: false,
    },
    /** What to say when there is nothing to link, or '' to say nothing. */
    empty: {
      type:    String,
      default: '',
    },
    /** Caller's role on this workspace (`owner`, `collaborator`, `viewer`, `admin`). */
    role: {
      type:    String,
      default: 'owner',
    },
    ownerDisplayName: {
      type:    String,
      default: '',
    },
    ownerRemoved: {
      type:    Boolean,
      default: false,
    },
    adminView: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['open', 'approval', 'notice', 'error', 'prompt'],

  computed: {
    isViewer() {
      return this.role === 'viewer' || this.ownerRemoved;
    },

    /**
     * Each section as its link: the title's count in parentheses as the badge (linkLabelOf), or, for a section
     * whose title carries none, its `attention` count in the attention tone ("Pull request 3"), with an
     * accessible name that says what the number counts ("Pull request, 3 drafted replies to go").
     */
    links() {
      return this.sections.map((section) => {
        const link = { section, title: section.title, name: undefined, ...linkLabelOf(section.title, section.parts) };
        const attention = section.attention;

        return attention?.count ? {
          ...link, badge: String(attention.count), tone: 'attention', name: `${ link.label }, ${ attention.said }`, title: `${ section.title }: ${ attention.said }`,
        } : link;
      });
    },

    nothing() {
      return (!!this.workspace.preview || this.isViewer) && !this.sections.length && !this.linked.length && !this.ci && !this.approval;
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
  <WorkspaceTools
    v-if="nothing && !workspace.preview"
    :workspace="workspace.name"
    :idle-stage="idleStage"
    :server="server"
    :repo="repo"
    :role="role"
    :owner-display-name="ownerDisplayName"
    :owner-removed="ownerRemoved"
    :admin-view="adminView"
    @notice="$emit('notice', $event)"
    @error="$emit('error', $event)"
    @prompt="$emit('prompt', $event)"
  />
  <Row
    v-if="!nothing"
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
      :title="link.title"
      :aria-label="link.name"
      :data-section="link.section.id"
      @click="$emit('open', link.section)"
    >
      {{ link.label }}
    </UiLinkAction>
    <!-- The static site share and Tools sheet (hidden from bar for Viewers under D14 (a), modal still handles ?open=tools). -->
    <WorkspaceTools
      v-if="!workspace.preview"
      :workspace="workspace.name"
      :idle-stage="idleStage"
      :server="server"
      :repo="repo"
      :role="role"
      :owner-display-name="ownerDisplayName"
      :owner-removed="ownerRemoved"
      :admin-view="adminView"
      @notice="$emit('notice', $event)"
      @error="$emit('error', $event)"
      @prompt="$emit('prompt', $event)"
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
      Checks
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
    <UiSpinner
      v-if="reading"
      size="sm"
    />
  </Row>
</template>
