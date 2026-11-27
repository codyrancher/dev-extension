<script>
// A GitHub issue, for Next up's sheet (decision-sources.md §2.16): what is needed to decide to start it. One
// line of what matters for picking it up (bug or feature, and the milestone while it is current), then the
// body's first section, at most 12 lines, with "Read all". Two reads, both GETs of dev-api's: the issue (title,
// body, labels; github.ts issueBody) and its row as the tracker draws it (milestone; issuesByNumber). It decides
// nothing itself: Start fix is the sheet's footer.
import {
  Row, Stack, UiBanner, UiButton, UiRichText, UiSkeleton, UiText,
} from '../../../ui';
import { issueBody, issuesByNumber } from '../../../github';
import { renderBody } from '../../../workspace-rail';
import { firstSection } from './next-up-sheets.mjs';

/** The kinds a label names, first match wins. */
const KINDS = [[/bug|regression|defect/i, 'Bug'], [/feature|enhancement/i, 'Feature'], [/tech.?debt|chore|refactor/i, 'Tech debt']];

export default {
  name: 'NextUpIssueView',

  components: {
    Row, Stack, UiBanner, UiButton, UiRichText, UiSkeleton, UiText,
  },

  props: {
    repo: {
      type:     String,
      required: true,
    },
    number: {
      type:     Number,
      required: true,
    },
    /** Its workspace, when it has one. */
    workspace: {
      type:    String,
      default: '',
    },
  },

  data() {
    return {
      issue: null, row: null, loading: true, error: '', whole: false,
    };
  },

  computed: {
    body() {
      return String(this.issue?.body || '');
    },

    section() {
      return firstSection(this.body, 12);
    },

    bodyHtml() {
      return renderBody(this.whole ? this.body : this.section.text, {}, undefined, this.repo);
    },

    /** "Bug · v2.14.0", the milestone only while it is not past. */
    line() {
      const labels = this.issue?.labels || [];
      const kind = KINDS.find(([re]) => labels.some((label) => re.test(label)))?.[1] || '';
      const due = Date.parse(this.row?.milestoneDue || '') || 0;
      const milestone = this.row?.milestone && (!due || due >= Date.now()) ? this.row.milestone : '';

      return [kind, milestone, this.workspace ? `in ${ this.workspace }` : ''].filter(Boolean).join(' · ');
    },
  },

  watch: {
    number() {
      this.read();
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      this.error = '';
      const [issue, rows] = await Promise.all([
        issueBody(this.repo, this.number).catch((e) => {
          this.error = `${ this.repo }#${ this.number } could not be read: ${ e?.message || e }`;

          return null;
        }),
        issuesByNumber(this.repo, [this.number]).catch(() => []),
      ]);

      this.issue = issue;
      this.row = rows[0] || null;
      this.loading = false;
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-issue"
  >
    <UiBanner
      v-if="error"
      color="error"
    >
      {{ error }}
    </UiBanner>
    <Stack
      v-if="loading"
      gap="2"
    >
      <UiSkeleton width="40%" />
      <UiSkeleton width="90%" />
      <UiSkeleton width="80%" />
    </Stack>
    <template v-else-if="issue">
      <UiText
        v-if="line"
        size="sm"
        tone="muted"
      >
        {{ line }}
      </UiText>
      <UiRichText
        v-if="body.trim()"
        :html="bodyHtml"
        size="lg"
        data-testid="next-up-issue-body"
      />
      <UiText
        v-else
        as="p"
        tone="muted"
      >
        The issue has no description.
      </UiText>
      <Row
        v-if="section.more && !whole"
        gap="2"
      >
        <UiButton
          variant="link"
          size="small"
          @click="whole = true"
        >
          Read all
        </UiButton>
      </Row>
    </template>
  </Stack>
</template>
