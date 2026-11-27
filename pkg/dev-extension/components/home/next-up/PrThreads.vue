<script>
// Reviewers answered the person, for Next up's sheet (decision-sources.md §2.6): the review's summary when it
// asked for changes, then the unresolved threads as rows at one x with dividers, not boxes: where (mono), who,
// and the comment's first two lines. One press opens a thread's six rows of code under it. There is no
// Resolve: the decision is to let the agent address them (the footer). Three reads: the pull request, its
// threads and its reviews' words.
import {
  Box, Divider, Row, Stack, UiBanner, UiButton, UiDisclosure, UiRichText, UiSkeleton, UiText,
} from '../../../ui';
import { UiCodeLines } from '../../../ui/code';
import { prDetail, prThreads, prReviews } from '../../../reviews';
import { renderMd } from '../../pr/diff';
import { threadRows, clampLines, THREADS_SHOWN } from './next-up-sheets.mjs';

export default {
  name: 'NextUpPrThreads',

  components: {
    Box, Divider, Row, Stack, UiBanner, UiButton, UiDisclosure, UiRichText, UiSkeleton, UiText, UiCodeLines,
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
  },

  data() {
    return {
      rows: [], summary: null, loading: true, error: '', open: '', all: false,
    };
  },

  computed: {
    shown() {
      return this.all ? this.rows : this.rows.slice(0, THREADS_SHOWN);
    },

    hidden() {
      return this.all ? 0 : Math.max(0, this.rows.length - THREADS_SHOWN);
    },

    from() {
      return [...new Set(this.rows.map((r) => r.author).filter(Boolean))];
    },

    status() {
      const n = this.rows.length;

      return `${ n } unresolved${ this.from.length ? ` · from ${ this.from.map((who) => `@${ who }`).join(', ') }` : '' }`;
    },

    summaryHtml() {
      return renderMd(this.summary?.text || '');
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      this.error = '';
      const [detail, threads, reviews] = await Promise.all([
        prDetail(this.number, this.repo).catch(() => null),
        prThreads(this.number, this.repo).catch((e) => {
          this.error = `The threads on #${ this.number } could not be read: ${ e?.message || e }`;

          return [];
        }),
        prReviews(this.number, this.repo).catch(() => []),
      ]);
      const asked = (reviews || []).filter((r) => r.state === 'CHANGES_REQUESTED' && String(r.body || '').trim()).pop();

      this.rows = threadRows(threads, detail);
      this.summary = asked ? { author: asked.author, text: clampLines(asked.body.trim(), 6).text } : null;
      this.loading = false;
    },

    toggle(id) {
      this.open = this.open === id ? '' : id;
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-threads"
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
      <Stack
        v-if="summary"
        gap="1"
      >
        <UiText
          size="sm"
          tone="muted"
        >
          {{ summary.author ? `@${ summary.author }` : 'Someone' }} asked for changes
        </UiText>
        <UiRichText
          :html="summaryHtml"
          size="md"
        />
      </Stack>
      <UiText
        v-if="!rows.length"
        as="p"
        tone="muted"
      >
        Every thread is resolved.
      </UiText>
      <Stack
        v-else
        gap="1"
        role="group"
        aria-label="Unresolved threads"
      >
        <template
          v-for="(t, i) in shown"
          :key="t.id"
        >
          <Divider v-if="i" />
          <UiDisclosure
            row
            :open="open === t.id"
            :data-next-up-focus="i === 0 ? 'thread' : null"
            data-testid="next-up-thread"
            @toggle="toggle(t.id)"
          >
            <template #summary>
              <Row
                gap="2"
                align="center"
              >
                <UiText
                  mono
                  size="sm"
                  truncate
                  :title="t.place"
                >
                  {{ t.place || 'On the pull request' }}
                </UiText>
                <UiText
                  size="sm"
                  tone="muted"
                  nowrap
                >
                  {{ t.author ? `@${ t.author }` : 'Someone' }}
                </UiText>
              </Row>
              <UiText
                size="md"
                tone="secondary"
              >
                {{ t.text }}
              </UiText>
            </template>
            <Box
              v-if="t.code.length"
              scroll="x"
              bordered
              radius="card"
            >
              <UiCodeLines
                :rows="t.code"
                :wrap="false"
                :label="t.place"
              />
            </Box>
            <UiText
              v-else
              size="sm"
              tone="muted"
            >
              No code is attached to this thread.
            </UiText>
          </UiDisclosure>
        </template>
        <Row
          v-if="hidden"
          gap="2"
        >
          <UiButton
            variant="link"
            size="small"
            @click="all = true"
          >
            Show {{ hidden }} more thread{{ hidden === 1 ? '' : 's' }}
          </UiButton>
        </Row>
      </Stack>
    </template>
  </Stack>
</template>
