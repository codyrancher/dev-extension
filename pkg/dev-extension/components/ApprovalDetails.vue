<script>
/**
 * A pull request's reviews, whole: who reviewed and how, what they said, and every thread their review
 * left on the diff, with the code it is on and every reply under it - yours and theirs, pending and
 * drafted ones included - as the threads are drawn everywhere else (pr/ThreadCard).
 *
 * Opened from "For review"'s "Approved by …" (2026-11-19), where it showed only each approval's summary
 * line: an approval that said "one non-blocking comment and a nit inline" left the comment and the nit
 * somewhere else. And from a reviewer in the pull request view's header, for that reviewer's reviews
 * (`author`), which is how a request for changes is read in full.
 *
 * The approvals the rail read (`approvals`, approvalsOf) are drawn at once; the reviews, the pull
 * request and its threads' states are read when it opens, and the threads come in under each review as
 * they arrive. Which threads a review left is worked out from the comments' times (reviewThreadRoots).
 */
import {
  Card, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiIcon, UiLink, UiModal, UiRichText, UiSpinner, UiText,
} from '../ui';
import ThreadCard from './pr/ThreadCard.vue';
import { ago } from '../workspace-rail';
import {
  prDetail, prReviews, prThreads, prReviewIds, ghAssetKind, DEFAULT_REPO
} from '../reviews';
import { threads as railThreads, renderBody, assetUrls } from '../workspace-rail';
import { reviewWords, threadStates, reviewThreadRoots } from './pr/pr-view.mjs';
import { requireSetup } from '../setup-status';
import {
  openDiscussions, rememberDiscussion, forgetDiscussion
} from '../open-discussions';

export default {
  name: 'ApprovalDetails',

  components: {
    Card, Row, Spacer, Stack, UiBadge, UiBanner, UiButton, UiIcon, UiLink, UiModal, UiRichText, UiSpinner, UiText, ThreadCard,
  },

  props: {
    /** approvalsOf's answer, newest first: `{ author, body, url, at }`. Drawn until the reviews are read. */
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
    /** The pull request and where it is worked on: what the reviews and their threads are read from. */
    pr: {
      type:    Number,
      default: 0,
    },
    repo: {
      type:    String,
      default: DEFAULT_REPO,
    },
    workspace: {
      type:    String,
      default: '',
    },
    /** One reviewer's reviews, every verdict; without it, the approvals. */
    author: {
      type:    String,
      default: '',
    },
    title: {
      type:    String,
      default: 'Approved',
    },
  },

  emits: ['close', 'shot'],

  data() {
    return {
      detail:     null,
      reviews:    null,
      threadList: [],
      reviewIds:  {},
      kinds:      {},
      readError:  '',
      /** Discussions under the threads here, by the keys every other view keeps them under. */
      discussing: {},
      sessions:   {},
    };
  },

  computed: {
    /** The reviews this dialog is about, newest first, each with the threads it left. */
    shown() {
      if (!this.reviews) {
        return this.approvals.map((a) => ({
          key: a.url || a.at, author: a.author, state: 'APPROVED', body: a.body, url: a.url, at: a.at, threads: [],
        }));
      }
      // With the review each was written in, once GitHub has said (prReviewIds); placed by time until then.
      const comments = (this.detail?.reviewComments || []).map((c) => (this.reviewIds[c.id] ? { ...c, reviewId: this.reviewIds[c.id] } : c));
      const byId = new Map(this.cards.map((c) => [Number(c.id), c]));

      return this.reviews
        .filter((r) => (this.author ? r.author === this.author && r.state !== 'PENDING' : r.state === 'APPROVED'))
        .map((r) => ({
          key:     r.id || r.url, author: r.author, state: r.state, body: String(r.body || '').trim(), url: r.url, at: r.submittedAt,
          threads: reviewThreadRoots(r, this.reviews, comments).map((id) => byId.get(id)).filter(Boolean),
        }))
        .reverse();
    },

    cards() {
      return this.detail ? railThreads(this.detail, 0, this.kinds, true) : [];
    },

    states() {
      return threadStates(this.threadList);
    },

    stillReading() {
      return !!this.pr && !this.reviews && !this.readError;
    },
  },

  async mounted() {
    if (!this.pr) {
      return;
    }
    try {
      const [detail, reviews] = await Promise.all([prDetail(this.pr, this.repo), prReviews(this.pr, this.repo)]);

      this.detail = detail;
      this.reviews = reviews;
      this.readKinds();
    } catch (e) {
      this.readError = `The reviews could not be read from GitHub: ${ e?.message || e }`;
    }
    prThreads(this.pr, this.repo).then((got) => {
      this.threadList = got;
    }).catch(() => { /* drawn without resolved and outdated */ });
    prReviewIds(this.pr, this.repo).then((got) => {
      this.reviewIds = got;
    }).catch(() => { /* a dev-api older than this read: placed by time */ });
    // The discussions already open under these threads, opened here too.
    const open = await openDiscussions(this.repo, this.pr).catch(() => ({}));

    for (const [key, d] of Object.entries(open)) {
      if (/^(gh|rd)\d+$/.test(key)) {
        this.discussing = { ...this.discussing, [key]: true };
        this.sessions = { ...this.sessions, [key]: d.session || '' };
      }
    }
  },

  methods: {
    /**
     * When it was submitted, with its date always: `stamp` gives a time alone for today, which in a
     * list of reviews over days left today's undated beside dated ones.
     */
    stamp(iso) {
      const d = new Date(iso || '');

      return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], {
        year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
      });
    },

    ago,

    words(state) {
      return reviewWords(state);
    },

    bodyHtml(body) {
      return renderBody(body, this.kinds, undefined, this.repo);
    },

    /** What each attachment in the bodies is, so a recording is drawn as one. */
    readKinds() {
      const urls = [...new Set([
        ...(this.reviews || []).flatMap((r) => assetUrls(String(r.body || ''))),
        ...(this.detail?.reviewComments || []).flatMap((c) => assetUrls(String(c.body || ''))),
      ])].slice(0, 40);

      Promise.all(urls.map((u) => ghAssetKind(u))).then((got) => {
        this.kinds = Object.fromEntries(urls.map((u, i) => [u, got[i]]));
      });
    },

    async setDiscussing(key, open) {
      // A new discussion is a conversation with the coding agent; one it had before is only opened again.
      if (open && !this.sessions[key] && !await requireSetup(['agent'], 'Discussing a thread starts a conversation with your coding agent.')) {
        return;
      }
      this.discussing = { ...this.discussing, [key]: open };
      if (open) {
        rememberDiscussion(this.repo, this.pr, key, this.sessions[key] || '');
      } else {
        forgetDiscussion(this.repo, this.pr, key);
      }
    },

    rememberSession(key, session) {
      this.sessions = { ...this.sessions, [key]: session };
      if (this.discussing[key]) {
        rememberDiscussion(this.repo, this.pr, key, session);
      }
    },
  },
};
</script>

<template>
  <UiModal
    :title="title"
    size="medium"
    data-testid="approval-details"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <UiSpinner
        v-if="(loading || stillReading) && !shown.length"
        size="sm"
        label="Reading the reviews…"
      />
      <UiBanner
        v-if="error || readError"
        color="error"
        :label="error || readError"
      />
      <UiText
        v-if="!loading && !stillReading && !error && !shown.length"
        as="p"
        tone="muted"
      >
        {{ author ? `${ author } has not submitted a review here.` : 'GitHub lists no approval on this pull request now.' }}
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
        v-for="approval in shown"
        :key="approval.key"
        as="article"
        pad="3"
        gap="3"
        data-testid="approval-details-item"
      >
        <Row
          gap="2"
          align="center"
          wrap
        >
          <UiText weight="bold">
            {{ approval.author || 'Somebody' }}
          </UiText>
          <UiBadge
            size="xs"
            :tone="words(approval.state).tone"
          >
            {{ words(approval.state).label }}
          </UiBadge>
          <UiText
            v-if="approval.at"
            tone="muted"
            size="sm"
            :title="approval.at"
          >
            {{ stamp(approval.at) }} · {{ ago(approval.at) }}
          </UiText>
          <Spacer />
          <UiLink
            v-if="approval.url"
            :href="approval.url"
            external
          >
            Open the {{ approval.state === 'APPROVED' ? 'approval' : 'review' }} on GitHub <UiIcon
              name="icon-external-link"
              size="xs"
            />
          </UiLink>
        </Row>
        <UiRichText
          v-if="approval.body"
          :html="bodyHtml(approval.body)"
          @click="$emit('shot', $event)"
        />
        <UiText
          v-else
          as="p"
          tone="muted"
        >
          No message.
        </UiText>
        <Stack
          v-if="approval.threads.length"
          gap="3"
        >
          <UiText
            size="xs"
            weight="semibold"
            tone="muted"
            uppercase
          >
            {{ approval.threads.length }} thread{{ approval.threads.length === 1 ? '' : 's' }} from this review
          </UiText>
          <ThreadCard
            v-for="t in approval.threads"
            :key="t.id"
            :thread="t"
            :pr="pr"
            :repo="repo"
            :workspace="workspace"
            :discussing="discussing"
            :sessions="sessions"
            :state="states[t.id] || null"
            @discuss="setDiscussing"
            @session="rememberSession"
            @error="readError = $event"
            @shot="$emit('shot', $event)"
          />
        </Stack>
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
