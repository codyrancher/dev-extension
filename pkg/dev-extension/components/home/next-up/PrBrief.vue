<script>
// The short PR sheets of Next up (decision-sources.md §2.5, §2.11-§2.14), one `mode` each, all drawn from the
// pull request as dev-api composes it and nothing else of the PR view's:
// - review: who wrote it, its size and CI in one line, then its description's first section;
// - thin: the description as it is now, and the files;
// - conflicts: the files it changes (GitHub does not say which of them conflict);
// - behind: what it is behind and whether updating should go cleanly;
// - merge: approved, checks, conflicts, and unresolved threads only when there are any;
// - rerequest: the reviewers, each with how much was answered since their review;
// - checklist: the description's checklist to tick, and CI;
// - draft: two tabs, the description and the code (reading the draft is its Code tab; the decision is Mark ready).
// Reads only. The decision is the sheet's footer; `block` tells it what stops a merge.
import {
  Box, Row, Stack, UiBanner, UiButton, UiCheckbox, UiIcon, UiRichText, UiSkeleton, UiTabBar, UiText,
} from '../../../ui';
import { prDetail, approvalsOf } from '../../../reviews';
import { renderBody } from '../../../workspace-rail';
import {
  firstSection, mergeLines, mergeBlock, rerequestRows, checklistOf, churn, withoutChecklist,
} from './next-up-sheets.mjs';
import FileRows from './FileRows.vue';

let made = 0;

export default {
  name: 'NextUpPrBrief',

  components: {
    Box, Row, Stack, UiBanner, UiButton, UiCheckbox, UiIcon, UiRichText, UiSkeleton, UiTabBar, UiText, FileRows,
  },

  props: {
    mode: {
      type:      String,
      required:  true,
      validator: (v) => ['review', 'thin', 'conflicts', 'behind', 'merge', 'rerequest', 'checklist', 'draft'].includes(v),
    },
    repo: {
      type:     String,
      required: true,
    },
    number: {
      type:     Number,
      required: true,
    },
    /** The queue's copy of the PR (author, size, checks, merge state, who is asked). */
    pr: {
      type:    Object,
      default: null,
    },
    /** Whether the person was asked by name (a review's facts line). */
    asked: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['block'],

  data() {
    return {
      detail: null, approvals: [], loading: true, error: '', whole: false, ticks: {}, tab: 'description', id: `next-up-brief-${ ++made }`,
    };
  },

  computed: {
    meta() {
      return this.detail?.meta || {};
    },

    body() {
      return String(this.meta.body || this.pr?.body || '');
    },

    /** The description as these sheets show it: its checklist is only draft-green's to read. */
    prose() {
      return withoutChecklist(this.body);
    },

    files() {
      return this.detail?.files || [];
    },

    /** "@author · +3,844 −26 · 41 files · CI 2 failing · asked of you". */
    facts() {
      const pr = this.pr || {};
      const added = this.files.reduce((n, f) => n + (Number(f.additions) || 0), 0) || pr.stat?.added || 0;
      const removed = this.files.reduce((n, f) => n + (Number(f.deletions) || 0), 0) || pr.stat?.removed || 0;
      const count = this.files.length || pr.stat?.files || 0;
      const failing = Number(pr.checks?.failing) || 0;

      return [
        this.meta.author || pr.author ? `@${ this.meta.author || pr.author }` : '',
        count ? churn(added, removed) : '',
        count ? `${ count } file${ count === 1 ? '' : 's' }` : '',
        failing ? `CI ${ failing } failing` : (pr.checks?.total ? 'CI passing' : ''),
        this.asked ? 'asked of you' : '',
      ].filter(Boolean).join(' · ');
    },

    section() {
      return firstSection(this.prose, 10);
    },

    sectionHtml() {
      return renderBody(this.whole ? this.prose : this.section.text, {}, undefined, this.repo);
    },

    bodyHtml() {
      return renderBody(this.prose, {}, undefined, this.repo);
    },

    merge() {
      return mergeLines({ pr: { ...(this.pr || {}), mergeState: this.pr?.mergeState }, detail: this.detail, approvals: this.approvals });
    },

    approvalSaid() {
      return String(this.approvals[0]?.body || '').trim();
    },

    reviewers() {
      return rerequestRows(this.detail);
    },

    checklist() {
      return checklistOf(this.body).map((row) => ({ ...row, done: this.ticks[row.id] ?? row.done }));
    },

    ciLine() {
      const checks = this.pr?.checks || {};

      if (checks.failing) {
        return `CI ${ checks.failing } failing of ${ checks.total }`;
      }

      return checks.total ? `CI green · ${ checks.total } check${ checks.total === 1 ? '' : 's' }` : 'CI has not run';
    },

    base() {
      return this.meta.baseRef || 'the base branch';
    },

    tabs() {
      return [
        { id: 'description', label: 'Description' },
        { id: 'code', label: 'Code' },
      ];
    },
  },

  watch: {
    merge(now) {
      if (this.mode === 'merge' && !this.loading) {
        this.$emit('block', mergeBlock(now));
      }
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      const [detail, approvals] = await Promise.all([
        prDetail(this.number, this.repo).catch((e) => {
          this.error = `#${ this.number } could not be read: ${ e?.message || e }`;

          return null;
        }),
        this.mode === 'merge' ? approvalsOf(this.number, this.repo).catch(() => []) : Promise.resolve([]),
      ]);

      this.detail = detail;
      this.approvals = approvals || [];
      this.loading = false;
      if (this.mode === 'merge') {
        this.$emit('block', mergeBlock(this.merge));
      }
    },

    tick(row, on) {
      this.ticks = { ...this.ticks, [row.id]: on };
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    :data-testid="`next-up-brief-${ mode }`"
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
      <UiSkeleton width="50%" />
      <UiSkeleton width="90%" />
      <UiSkeleton width="80%" />
    </Stack>

    <!-- A first review: the facts line, then the description's first section. -->
    <template v-else-if="mode === 'review'">
      <UiText
        size="sm"
        tone="muted"
      >
        {{ facts }}
      </UiText>
      <UiRichText
        v-if="prose"
        :html="sectionHtml"
        size="lg"
      />
      <UiText
        v-else
        as="p"
        tone="muted"
      >
        The description is empty.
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
          Read the whole description
        </UiButton>
      </Row>
    </template>

    <!-- A description that says too little: what it says now, and what the change is. -->
    <template v-else-if="mode === 'thin'">
      <UiText
        size="sm"
        tone="muted"
      >
        The description now
      </UiText>
      <UiRichText
        v-if="prose"
        :html="bodyHtml"
        size="lg"
      />
      <UiText
        v-else
        as="p"
      >
        The description is empty.
      </UiText>
      <UiText
        size="sm"
        tone="muted"
      >
        What it changes
      </UiText>
      <FileRows :files="files" />
    </template>

    <template v-else-if="mode === 'conflicts'">
      <UiText as="p">
        It conflicts with {{ base }}. GitHub does not say which files conflict; these are the files it changes.
      </UiText>
      <FileRows :files="files" />
    </template>

    <template v-else-if="mode === 'behind'">
      <UiText as="p">
        {{ meta.headRef || 'The branch' }} is behind {{ base }}: {{ base }} has moved on since it was last updated.
      </UiText>
      <Row
        gap="2"
        align="center"
      >
        <UiIcon
          :name="pr && pr.mergeState === 'DIRTY' ? 'icon-error' : 'icon-checkmark'"
          :tone="pr && pr.mergeState === 'DIRTY' ? 'error' : 'done'"
        />
        <UiText>{{ pr && pr.mergeState === 'DIRTY' ? 'Updating it would conflict' : 'No conflicts expected' }}</UiText>
      </Row>
    </template>

    <!-- Merge: three lines, and the threads only when any are open. -->
    <template v-else-if="mode === 'merge'">
      <Stack
        gap="2"
        role="list"
        aria-label="What a merge needs"
      >
        <Row
          v-for="line in merge"
          :key="line.id"
          gap="2"
          align="center"
          role="listitem"
          :data-testid="`next-up-merge-${ line.id }`"
        >
          <UiIcon
            :name="line.ok ? 'icon-checkmark' : 'icon-error'"
            :tone="line.ok ? 'done' : 'error'"
          />
          <UiText
            size="md"
            :tone="line.ok ? 'default' : 'error'"
          >
            {{ line.text }}
          </UiText>
        </Row>
      </Stack>
      <UiText
        v-if="approvalSaid"
        size="md"
        tone="secondary"
      >
        “{{ approvalSaid.slice(0, 280) }}”
      </UiText>
    </template>

    <template v-else-if="mode === 'rerequest'">
      <UiText
        v-if="!reviewers.length"
        as="p"
        tone="muted"
      >
        Nobody has reviewed it yet.
      </UiText>
      <Stack
        v-else
        gap="2"
        role="list"
        aria-label="Who would be asked again"
      >
        <Row
          v-for="r in reviewers"
          :key="r.who"
          gap="2"
          align="baseline"
          role="listitem"
        >
          <UiText weight="semibold">
            @{{ r.who }}
          </UiText>
          <UiText
            size="sm"
            tone="muted"
          >
            {{ r.answered ? `${ r.answered } answered since their review` : 'nothing answered since their review' }}
          </UiText>
        </Row>
      </Stack>
    </template>

    <!-- A green draft: its own checklist to tick (ticking writes nothing; Mark ready ticks them on GitHub), and CI. -->
    <template v-else-if="mode === 'checklist'">
      <Stack
        v-if="checklist.length"
        gap="1"
        role="group"
        aria-label="The description's checklist"
      >
        <UiCheckbox
          v-for="(row, i) in checklist"
          :key="row.id"
          :model-value="row.done"
          :label="row.text"
          :data-next-up-focus="i === 0 ? 'first-checklist' : null"
          @update:model-value="tick(row, $event)"
        />
      </Stack>
      <UiText
        v-else
        as="p"
        tone="muted"
      >
        The description has no checklist.
      </UiText>
      <UiText size="md">
        {{ ciLine }}
      </UiText>
    </template>

    <!-- The agent's draft: the description, and the code. -->
    <template v-else-if="mode === 'draft'">
      <UiTabBar
        v-model="tab"
        size="sm"
        :tabs="tabs"
        aria-label="The draft"
        :id-prefix="id"
      />
      <Box
        v-if="tab === 'description'"
        :id="`${ id }-description`"
        role="tabpanel"
        tabindex="-1"
        aria-label="The description"
        data-next-up-focus="description"
      >
        <UiRichText
          v-if="prose"
          :html="bodyHtml"
          size="lg"
        />
        <UiText
          v-else
          as="p"
          tone="muted"
        >
          The description is empty.
        </UiText>
      </Box>
      <Box
        v-else
        :id="`${ id }-code`"
        role="tabpanel"
      >
        <FileRows :files="files" />
      </Box>
    </template>
  </Stack>
</template>
