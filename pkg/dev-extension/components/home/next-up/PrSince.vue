<script>
// New commits since the person's review, for Next up's sheet (decision-sources.md §2.4): what changed since
// then, in two tabs. "Since your review" lists the commits after it (short sha, first line) and what the
// author said after it (who, the first two lines); "Code since" is the diff of those commits, read only when
// the tab is opened. The status line says the counts and CI on the head. The decision, starting the
// re-review, is the sheet's footer.
import {
  Box, Row, Stack, UiBanner, UiSkeleton, UiTabBar, UiText,
} from '../../../ui';
import { prDetail, commitsDiff } from '../../../reviews';
import { sinceYourReview } from './next-up-sheets.mjs';
import FileRows from './FileRows.vue';

let made = 0;

export default {
  name: 'NextUpPrSince',

  components: {
    Box, Row, Stack, UiBanner, UiSkeleton, UiTabBar, UiText, FileRows,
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
    /** The queue's copy of the PR, for CI on its head (`checks`). */
    pr: {
      type:    Object,
      default: null,
    },
  },

  data() {
    return {
      since: { since: '', commits: [], replies: [] }, loading: true, error: '', tab: 'since', files: null, filesError: '', id: `next-up-since-${ ++made }`,
    };
  },

  computed: {
    ci() {
      const failing = Number(this.pr?.checks?.failing) || 0;

      return failing ? `CI ${ failing } failing` : (this.pr?.checks?.total ? 'CI passing' : '');
    },

    status() {
      const c = this.since.commits.length;
      const r = this.since.replies.length;

      return [`${ c } commit${ c === 1 ? '' : 's' }`, `${ r } repl${ r === 1 ? 'y' : 'ies' }`, this.ci].filter(Boolean).join(' · ');
    },

    tabs() {
      return [
        { id: 'since', label: 'Since your review' },
        { id: 'code', label: 'Code since' },
      ];
    },
  },

  watch: {
    tab(now) {
      if (now === 'code' && !this.files) {
        this.readCode();
      }
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      const detail = await prDetail(this.number, this.repo).catch((e) => {
        this.error = `#${ this.number } could not be read: ${ e?.message || e }`;

        return null;
      });

      this.since = sinceYourReview(detail);
      this.loading = false;
    },

    async readCode() {
      const shas = this.since.commits.map((c) => c.sha).filter(Boolean);

      if (!shas.length) {
        this.files = [];

        return;
      }
      const got = await commitsDiff(this.number, shas, this.repo).catch((e) => {
        this.filesError = `The code since your review could not be read: ${ e?.message || e }`;

        return null;
      });

      this.files = got?.files || [];
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-since"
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
    <template v-else>
      <UiText
        size="sm"
        tone="muted"
        role="status"
      >
        {{ status }}
      </UiText>
      <UiTabBar
        v-model="tab"
        size="sm"
        :tabs="tabs"
        aria-label="What changed since your review"
        :id-prefix="id"
      />
      <Stack
        v-if="tab === 'since'"
        :id="`${ id }-since`"
        gap="3"
        role="tabpanel"
      >
        <UiText
          v-if="!since.commits.length && !since.replies.length"
          as="p"
          tone="muted"
        >
          Nothing new since your review.
        </UiText>
        <Stack
          v-if="since.commits.length"
          gap="1"
          role="group"
          aria-label="Commits since your review"
        >
          <Row
            v-for="(c, i) in since.commits"
            :key="c.sha"
            gap="2"
            align="baseline"
            :tabindex="i === 0 ? -1 : null"
            :data-next-up-focus="i === 0 ? 'first-commit' : null"
          >
            <UiText
              mono
              size="sm"
              tone="muted"
            >
              {{ c.short }}
            </UiText>
            <UiText
              size="md"
              truncate
              :title="c.line"
            >
              {{ c.line }}
            </UiText>
          </Row>
        </Stack>
        <Stack
          v-if="since.replies.length"
          gap="2"
          role="group"
          aria-label="What the author said since"
        >
          <Stack
            v-for="r in since.replies"
            :key="r.id"
            gap="1"
          >
            <UiText
              size="sm"
              tone="muted"
            >
              @{{ r.author }}{{ r.place ? ` on ${ r.place }` : '' }}
            </UiText>
            <UiText
              size="md"
              tone="secondary"
            >
              {{ r.text }}
            </UiText>
          </Stack>
        </Stack>
      </Stack>
      <Box
        v-else
        :id="`${ id }-code`"
        role="tabpanel"
      >
        <UiBanner
          v-if="filesError"
          color="error"
        >
          {{ filesError }}
        </UiBanner>
        <UiSkeleton
          v-else-if="!files"
          width="80%"
        />
        <UiText
          v-else-if="!files.length"
          as="p"
          tone="muted"
        >
          No code changed since your review.
        </UiText>
        <FileRows
          v-else
          :files="files"
          label="Code since your review"
        />
      </Box>
    </template>
  </Stack>
</template>
