<script>
/**
 * The workspace's findings section: a review's findings (or a run of threads with replies drafted in them), gone
 * through one at a time, and the one decision they end in. The workspace page's sheets draw it (WorkspaceRail), in
 * the page and in the workspace modal My Work opens, so there is one findings component (the person, 2026-11-27: "My
 * work shouldn't create its own findings component, we should just be using the findings from the workspace").
 *
 * Where you are goes at the top, the decision at the bottom (findings-header.md):
 * - a position row that stays at the top of the sheet's scroller: ‹, a marker per finding (a picker past seven, or
 *   on a phone), ›, then how many are marked good and how many are to go;
 * - each finding with its own Mark good, Edit, Discuss and ⋯ (Delete, which asks first); Mark good shows the next one
 *   to go, with Undo;
 * - in the host sheet's pinned footer (UiModalHead): "Post as" and the verdict, then "Mark N more to post" or
 *   "Post N findings", which asks before it sends anything. Drafted replies end in "Send N replies" the same way.
 *
 * The host passes the section and its `comments` item (the rail's evidence) and keeps the page and the open
 * discussions with the rest of its page (`page`, `discussing`, `sessions`, and their events): deep links and the
 * person's other devices move them.
 *
 * A host with a decision of its own (the pull request view's header, `decision="host"`) gets no footer: it calls
 * `next()`, `decide(verdict)`, `send(how)` and `markAll()` through a ref, reads `tally` (also emitted as it changes),
 * and J, K and N act only while focus is inside this section. With `heading` the position row leads with it ("4
 * drafted replies · 1 marked good · 3 to go"), and on a phone is two rows that stick together.
 */
import {
  updateComment, deleteComment, amendPrComment, sendReplyDrafts, markReplyDraft, DEFAULT_REPO,
} from '../../reviews';
import { readCommentStyle } from '../../comment-style';
import {
  FINDING_VERDICTS, REPLY_SENDS, FINDINGS_SECTIONS, findingsTally, repliesTally, markersOf, markState, nextToGo, countLine, uploadsIn, uploadBlocker, postFindings,
} from '../../review-findings';
import { swipeDirection, isSwipeExcluded } from '../../design/swipe-page.mjs';
import { taskDone } from '../../task-done';
import { NarrowMixin } from '../../design/narrow';
import ask from '../ask';
import ThreadCard from '../pr/ThreadCard.vue';
import CommentDiscussion from '../pr/CommentDiscussion.vue';
import {
  Box, Row, Spacer, Stack, StickyBar, UiActionSheet, UiButton, UiDialog, UiIconButton, UiMenu, UiModalHead, UiPager,
  UiSplitButton, UiText, UiTextarea, UiToast,
} from '../../ui';

/** A verdict in the words a post's label uses: "Ask for changes", "Ship it with comments", "Comments". */
function verdictWords(id) {
  return id === 'postComments' ? 'Comments' : (FINDING_VERDICTS.find((v) => v.id === id)?.label || '');
}

export default {
  name: 'FindingsSection',

  components: {
    Box, Row, Spacer, Stack, StickyBar, UiActionSheet, UiButton, UiDialog, UiIconButton, UiMenu, UiModalHead, UiPager, UiSplitButton, UiText, UiTextarea, UiToast, ThreadCard, CommentDiscussion,
  },

  mixins: [ask, NarrowMixin],

  props: {
    /** The workspace's name. */
    workspace: {
      type:     String,
      required: true,
    },
    pr: {
      type:    Number,
      default: 0,
    },
    repo: {
      type:    String,
      default: DEFAULT_REPO,
    },
    /** The section (`{ id, title }`) and its `comments` item, as the rail composed them. */
    section: {
      type:     Object,
      required: true,
    },
    item: {
      type:     Object,
      required: true,
    },
    /** The verdict preselected: the stage's own (the rail's Actions row), else asking for changes. */
    verdict: {
      type:    String,
      default: '',
    },
    commentStyle: {
      type:    Object,
      default: null,
    },
    /** The item on show, 0-based, as the host keeps it; null for where a section opens (the first with something new). */
    page: {
      type:    Number,
      default: null,
    },
    /** The open discussions and their conversations, as the host keeps them. */
    discussing: {
      type:    Object,
      default: () => ({}),
    },
    sessions: {
      type:    Object,
      default: () => ({}),
    },
    /**
     * The open discussions drawn as their one row until the person opens them, by the same keys as `discussing` (the
     * pull request view's tracker: those put back with the view with nothing new in them). Empty draws each one whole.
     */
    collapsed: {
      type:    Object,
      default: () => ({}),
    },
    /**
     * Offer each thread's own Reply, Quote and Discuss beside its drafted replies' actions. Off in the pull request
     * view's tracker, which is about the drafts: its feed offers the thread's own.
     */
    threadActions: {
      type:    Boolean,
      default: true,
    },
    /** Leads the position row ("4 drafted replies"), which is then drawn even for one item; '' for none. */
    heading: {
      type:    String,
      default: '',
    },
    /**
     * Where the decision is made: 'footer', the host sheet's pinned footer (the workspace's Findings sheet), or
     * 'host', the host's own control, which calls this section's methods through a ref.
     */
    decision: {
      type:      String,
      default:   'footer',
      validator: (v) => ['footer', 'host'].includes(v),
    },
    /** Bound onto the position row, for the host's hooks (`{ 'data-pr-tracker': 'replies' }`). */
    positionAttrs: {
      type:    Object,
      default: () => ({}),
    },
    /** Draw each item's code (ThreadCard `code`); off on a phone, where the excerpt pushed the reply below the fold. */
    code: {
      type:    Boolean,
      default: true,
    },
  },

  emits: ['page', 'discuss', 'discuss-finding', 'session', 'changed', 'refresh', 'posted', 'notice', 'error', 'shot', 'tally'],

  data() {
    return {
      editingId: 0,
      editDraft: '',
      busy:      0,
      posting:   '',
      sending:   '',
      /** A phone's caret: the ways to post as an action sheet. */
      decideSheet: false,
      /** "Marked good · Undo": a finding (`c`), a drafted reply (`draft`), or every finding marked at once (`list`). */
      undo:      null,
      style:     null,
    };
  },

  computed: {
    sec() {
      return this.section;
    },

    it() {
      return this.item;
    },

    items() {
      return this.it?.items || [];
    },

    isFindings() {
      return FINDINGS_SECTIONS.includes(this.sec?.id);
    },

    prNumber() {
      return this.pr;
    },

    paged() {
      return !!this.it?.paged && this.items.length > 1;
    },

    /**
     * The items as they count: a gone draft (its comment no longer on the pull request) is to go whatever its mark,
     * since it can only be discarded, so nothing is ready to send while one is here. Counting only: the cards draw
     * and mark the items themselves.
     */
    counted() {
      return this.items.map((c) => (c.gone ? { ...c, drafts: (c.drafts || []).map((d) => ({ ...d, status: 'pending' })) } : c));
    },

    /** Which item is on show: the host's, else the first with something new, or (findings) the first to go. */
    at() {
      const chosen = this.page;
      const start = chosen ?? Math.max(0, this.isFindings ? nextToGo(this.counted, -1) : this.items.findIndex((c) => c.fresh || (c.drafts && c.drafts.length)));

      return Math.min(Math.max(0, start), Math.max(0, this.items.length - 1));
    },

    shown() {
      return this.paged ? [this.items[this.at]] : this.items;
    },

    /** Each box: its state, and the agent asking the person something in its discussion (`asking` on the item). */
    markers() {
      return markersOf(this.counted).map((m, i) => ({ ...m, asking: !!this.items[i]?.asking }));
    },

    findings() {
      return this.isFindings ? findingsTally(this.counted) : null;
    },

    replies() {
      return this.isFindings ? null : repliesTally(this.counted);
    },

    tally() {
      return this.findings || this.replies;
    },

    /** What changes the tally, as one value: its watcher emits `tally` only when a count moved. */
    tallyKey() {
      const t = this.tally;

      return t ? `${ t.all }/${ t.good }` : '';
    },

    count() {
      return countLine(this.tally, this.narrow);
    },

    /** The position row: always under a heading, else the pager with more than one, the count line with anything to mark. */
    positioned() {
      return !!this.heading || this.paged || !!this.tally;
    },

    host() {
      return this.decision === 'host';
    },

    open() {
      return this.discussing;
    },

    talks() {
      return this.sessions;
    },

    /** The stage's own verdict (the rail's Actions row), else asking for changes. */
    verdictNow() {
      return FINDING_VERDICTS.some((v) => v.id === this.verdict) ? this.verdict : FINDING_VERDICTS[0].id;
    },

    /** The footer's face: on to the next one to go, or post them all with the stage's verdict. */
    decideFace() {
      const t = this.findings;

      if (t?.ready) {
        return { id: `post:${ this.verdictNow }`, label: `Post ${ t.all } finding${ t.all === 1 ? '' : 's' } · ${ verdictWords(this.verdictNow) }` };
      }

      return { id: 'next', label: this.decisionLabel };
    },

    /** Its caret: the three ways to post, each waiting on the rest while any is to go; then the other two. */
    decideMenu() {
      const t = this.findings;

      if (!t) {
        return [];
      }
      if (!t.ready) {
        const left = t.all - t.good;

        return FINDING_VERDICTS.map((v) => ({
          id: `post:${ v.id }`, label: `Post as ${ v.id === 'postComments' ? 'comments' : v.label }`, disabled: true, what: `Mark the other ${ left } good first`,
        }));
      }

      return FINDING_VERDICTS.filter((v) => v.id !== this.verdictNow).map((v) => ({
        id: `post:${ v.id }`, label: `Post ${ t.all } finding${ t.all === 1 ? '' : 's' } · ${ verdictWords(v.id) }`,
      }));
    },


    replySends() {
      return REPLY_SENDS;
    },

    /** "Post 2 findings", or "Mark 1 more to post"; replies: "Send 2 replies", or "Mark 1 more to send". */
    decisionLabel() {
      const t = this.tally;

      if (!t) {
        return '';
      }
      if (this.findings) {
        return t.ready ? `Post ${ t.all } finding${ t.all === 1 ? '' : 's' }` : `Mark ${ t.all - t.good } more to post`;
      }

      return t.ready ? `Send ${ t.all } repl${ t.all === 1 ? 'y' : 'ies' }` : `Mark ${ t.all - t.good } more to send`;
    },

    styleNow() {
      return this.commentStyle || this.style;
    },
  },

  watch: {
    /** The counts for a host that draws them elsewhere (the pull request view's face), as they change. */
    tallyKey: {
      immediate: true,
      handler() {
        this.$emit('tally', this.tally);
      },
    },
  },

  mounted() {
    // A host's section listens on itself (onOwnKeys): two sections in one view must not both take J.
    if (!this.host) {
      this.onKeys = (event) => this.keys(event);
      document.addEventListener('keydown', this.onKeys);
    }
    if (!this.commentStyle) {
      readCommentStyle().then((s) => {
        this.style = s;
      }).catch(() => {});
    }
  },

  beforeUnmount() {
    if (this.onKeys) {
      document.removeEventListener('keydown', this.onKeys);
    }
  },

  methods: {
    /** Something a card changed that only a fresh read draws (a draft discarded): the host reads its column again. */
    refresh() {
      this.$emit('refresh');
    },

    /* ── Where you are ───────────────────────────────────────────────────────────────── */

    go(index, event) {
      const to = Math.min(Math.max(0, index), Math.max(0, this.items.length - 1));

      this.$emit('page', to, event);
    },

    /** The next one to go, going round; with none, the footer's Post. */
    toNextToGo(focus = true) {
      const next = nextToGo(this.counted, this.at);

      if (next < 0) {
        this.$nextTick(() => this.$refs.decide?.$el?.focus?.());

        return;
      }
      this.go(next);
      if (focus) {
        this.$nextTick(() => setTimeout(() => this.focusMark(), 30));
      }
    },

    /**
     * The shown item's Mark good, scrolled into view by the focus: a finding's, else the first drafted reply in it
     * still to go, else a gone draft's Discard.
     */
    focusMark() {
      const card = this.$el?.querySelector?.('[data-pr-tracker-item]') || this.$el;
      const el = card?.querySelector?.('[data-testid="finding-mark-good"]') ||
        card?.querySelector?.('[data-testid="dev-draft-good"][aria-pressed="false"]') ||
        card?.querySelector?.('[data-testid="dev-draft-discard"]');

      el?.focus?.({ preventScroll: false });
    },

    /** A host's section: J, K and N while focus is inside it, and nowhere else. */
    onOwnKeys(event) {
      if (this.host) {
        this.keys(event, true);
      }
    },

    /** J and K, the next and previous; N, the next to go. Not while typing, and only in this section's sheet. */
    keys(event, own = false) {
      if (!this.paged || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) {
        return;
      }
      const t = event.target;

      if (t?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
        return;
      }
      const sheet = this.$el?.closest?.('[role="dialog"]');

      if (!own && (!sheet || !(sheet.contains(t) || t === document.body))) {
        return;
      }
      const key = String(event.key || '').toLowerCase();

      if (key === 'j') {
        this.go(this.at + 1);
      } else if (key === 'k') {
        this.go(this.at - 1);
      } else if (key === 'n') {
        this.toNextToGo();
      } else {
        return;
      }
      event.preventDefault();
    },

    onTouchStart(event) {
      if (!event.touches || event.touches.length !== 1 || isSwipeExcluded(event.target, event.currentTarget)) {
        this.swipe = null;

        return;
      }
      this.swipe = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    },

    onTouchEnd(event) {
      const s = this.swipe;

      this.swipe = null;
      if (!s || !this.paged || !event.changedTouches?.length) {
        return;
      }
      const dir = swipeDirection(event.changedTouches[0].clientX - s.x, event.changedTouches[0].clientY - s.y);

      if (dir) {
        this.go(this.at + dir, event);
      }
    },

    /* ── One finding ─────────────────────────────────────────────────────────────────── */

    /**
     * One local write: run it, and draw its answer into the held pull request (amendPrComment) rather than read it
     * all again. `false` when it failed, which leaves the page as it was.
     */
    async change(c, run) {
      if (this.busy) {
        return false;
      }
      this.busy = c.id;
      try {
        const updated = await run();

        amendPrComment(this.prNumber, c.id, updated?.id ? updated : null, this.repo);
      } catch (e) {
        this.$emit('error', e?.message || String(e));
        this.busy = 0;

        return false;
      }
      this.busy = 0;
      this.$emit('changed');

      return true;
    },

    /** Mark good, and on to the next one to go with Undo; pressed again, unmarked. The card changes first. */
    async markGood(c) {
      const before = c.status;
      const next = before === 'approved' ? 'pending' : 'approved';

      c.status = next;
      if (await this.change(c, () => updateComment(this.prNumber, c.id, { status: next }, this.repo)) === false) {
        c.status = before;

        return;
      }
      if (next === 'approved') {
        this.undo = { c, at: this.at };
        if (this.paged) {
          this.toNextToGo();
        }
      }
    },

    undoMark() {
      const was = this.undo;

      this.undo = null;
      if (!was) {
        return;
      }
      this.go(was.at);
      if (was.list) {
        this.unmarkAll(was.list);
      } else if (was.draft) {
        this.unmarkDraft(was.draft);
      } else {
        this.markGood(was.c);
      }
    },

    /**
     * Every finding still to go marked good (the host's "Mark all N good"), one write each through the same path
     * as a press, then "Marked N good · Undo". Stops at the first write that fails, keeping the ones before it.
     * Answers how many it marked.
     */
    async markAll() {
      if (!this.findings) {
        return 0;
      }
      const marked = [];

      for (const c of this.items.filter((one) => markState(one) === 'todo')) {
        const before = c.status;

        c.status = 'approved';
        if (await this.change(c, () => updateComment(this.prNumber, c.id, { status: 'approved' }, this.repo)) === false) {
          c.status = before;
          break;
        }
        marked.push(c);
      }
      if (marked.length) {
        this.undo = { list: marked, at: this.at };
      }

      return marked.length;
    },

    /** Mark all's Undo: each of them to go again. */
    async unmarkAll(list) {
      for (const c of list) {
        c.status = 'pending';
        if (await this.change(c, () => updateComment(this.prNumber, c.id, { status: 'pending' }, this.repo)) === false) {
          c.status = 'approved';
          break;
        }
      }
    },

    /**
     * A drafted reply marked good in its card (ThreadCard's `marked`): Undo, as for a finding, and on to the next one
     * to go once nothing in the card is; a card with another draft to go focuses that one's Mark good.
     */
    onDraftMarked(c, draft) {
      if (draft?.status !== 'approved') {
        return;
      }
      this.undo = { draft, at: this.at };
      if (markState(c) === 'good') {
        if (this.paged) {
          this.toNextToGo();
        }
      } else {
        this.$nextTick(() => this.focusMark());
      }
    },

    /** A drafted reply's Undo: to go again, put back if dev-api refuses. */
    async unmarkDraft(draft) {
      const before = draft.status;

      draft.status = 'pending';
      try {
        await markReplyDraft(this.prNumber, draft.id, 'pending', this.repo);
        this.$emit('changed');
      } catch (e) {
        draft.status = before;
        this.$emit('error', `The draft was not unmarked: ${ e?.message || e }`);
      }
    },

    startEdit(c) {
      this.editingId = c.id;
      this.editDraft = c.thread?.[0]?.body || c.body || '';
    },

    cancelEdit() {
      this.editingId = 0;
      this.editDraft = '';
    },

    /** Saved, or kept on screen with the error: a failed save never takes the typing with it. */
    async saveEdit(c) {
      const body = this.editDraft.trim();

      if (!body || !await this.change(c, () => updateComment(this.prNumber, c.id, { body }, this.repo))) {
        return;
      }
      this.cancelEdit();
    },

    async onMore(c, id) {
      if (id !== 'delete') {
        return;
      }
      if (!await this.askQuestion({
        title:        'Delete this finding?',
        message:      'It hasn\'t been posted, and deleting it can\'t be undone.',
        confirmLabel: 'Delete',
        danger:       true,
      })) {
        return;
      }
      await this.change(c, () => deleteComment(this.prNumber, c.id, this.repo));
    },

    /* ── Discussions ─────────────────────────────────────────────────────────────────── */

    toggleDiscuss(c) {
      const open = !this.open[c.id];

      this.$emit('discuss-finding', c.id, open);
    },

    onDiscuss(key, open) {
      this.$emit('discuss', key, open);
    },

    onSession(key, session) {
      this.$emit('session', key, session);
    },

    /* ── The decision ────────────────────────────────────────────────────────────────── */

    /** The host's "Go through": the next one to go after the one shown, going round, its Mark good focused. */
    next() {
      this.toNextToGo();
    },

    /**
     * The footer's press: on to the next one to go, or (`post:<verdict>`) post them all, after asking. A host calls
     * it with the verdict's id alone (`decide('requestChanges')`).
     */
    decide(id = '') {
      const post = /^post:(.+)$/.exec(String(id || ''));

      if (!this.tally?.ready) {
        this.toNextToGo();

        return;
      }
      if (this.findings) {
        this.confirmPost(post ? post[1] : FINDING_VERDICTS.some((v) => v.id === id) ? id : this.verdictNow);
      } else {
        this.sendReplies('send');
      }
    },

    /**
     * The host's Send: the drafted replies as one review of yours (`how` a REPLY_SENDS id: 'send', 'sendRerequest',
     * or 'rerequest' for the asking alone), after asking, since nothing sent can be taken back. While any reply is
     * still to go, on to it instead.
     */
    async send(how = 'send') {
      const t = this.replies;

      if (!t || this.sending) {
        return;
      }
      if (how !== 'rerequest' && !t.ready) {
        this.toNextToGo();

        return;
      }
      const question = how === 'rerequest' ? {
        title:        `Re-request review on #${ this.prNumber }?`,
        message:      'GitHub notifies whoever reviewed last and puts it back in their review queue. The replies stay drafted.',
        confirmLabel: 'Re-request review',
      } : {
        title:        `Send ${ t.all } repl${ t.all === 1 ? 'y' : 'ies' } on #${ this.prNumber }?`,
        message:      how === 'sendRerequest' ? 'They go to GitHub as one review of yours, and review is asked for again. There is no unsending them.' : 'They go to GitHub as one review of yours. There is no unsending them.',
        confirmLabel: how === 'sendRerequest' ? 'Send and re-request' : 'Send',
      };

      if (!await this.askQuestion(question)) {
        return;
      }
      await this.sendReplies(how);
    },

    async confirmPost(verdict = this.verdictNow) {
      const n = this.findings.all;
      const words = FINDING_VERDICTS.find((v) => v.id === verdict)?.label || '';
      const blocked = await uploadBlocker(uploadsIn(this.items));

      if (blocked) {
        this.$emit('error', blocked);

        return;
      }

      if (!await this.askQuestion({
        title:        `Post ${ n } finding${ n === 1 ? '' : 's' } to #${ this.prNumber }?`,
        message:      `They go to GitHub as one review: ${ words }. There's no unposting.`,
        confirmLabel: words,
      })) {
        return;
      }
      await this.post(verdict);
    },

    async post(verdict) {
      const event = FINDING_VERDICTS.find((v) => v.id === verdict)?.event;

      if (this.posting || !event || !this.prNumber) {
        return;
      }
      this.posting = verdict;
      try {
        this.$emit('posted', await postFindings(this.prNumber, this.repo, event));
        // (The rail says so to Next up on `posted`, with the Actions row's own posting.)
      } catch (e) {
        this.$emit('error', e?.message || String(e));
      } finally {
        this.posting = '';
      }
    },

    /** Every drafted reply as one review of yours, and or a review asked for again (`how`, a REPLY_SENDS id). */
    async sendReplies(how = 'send') {
      if (this.sending || !this.prNumber) {
        return;
      }
      this.sending = how;
      try {
        const done = await sendReplyDrafts(this.prNumber, this.repo, how === 'send' ? {} : { rerequest: how === 'rerequest' ? 'only' : true });
        const said = [
          done.sent ? `${ done.sent } repl${ done.sent === 1 ? 'y' : 'ies' } sent as one review` : '',
          done.rerequested?.length ? `review asked of ${ done.rerequested.join(', ') } again` : '',
        ].filter(Boolean).join('; ');

        if (done.sent) {
          taskDone({ task: 'replies-sent', workspace: this.workspace, repo: this.repo, number: this.prNumber });
        }
        if (done.rerequested?.length) {
          taskDone({ task: 'reviewers-requested', workspace: this.workspace, repo: this.repo, number: this.prNumber });
        }
        this.$emit('notice', `${ said ? `${ said[0].toUpperCase() }${ said.slice(1) }` : 'Nothing was sent' } on PR #${ this.prNumber }.${ done.rerequestError ? ` The review was not asked for again: ${ done.rerequestError }` : '' }`);
        this.refresh();
      } catch (e) {
        this.$emit('error', e?.message || String(e));
      } finally {
        this.sending = '';
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="findings-section"
    :data-section="sec ? sec.id : null"
    @keydown="onOwnKeys"
  >
    <template v-if="it">
      <!--
        Where you are: at the top of the sheet's scroller while a long finding or its discussion scrolls. Under a
        heading: the heading and the count first, then 20, then the boxes, on a raised box's ground and padded 10 a
        side; on a phone the heading's line, then the boxes on a row of their own, stuck together.
      -->
      <StickyBar
        v-if="positioned"
        controls
        :tone="heading ? 'raised' : ''"
        data-testid="findings-position"
        v-bind="positionAttrs"
      >
        <!-- The row's whole width, and no wider: many boxes wrap (a desktop) or scroll inside it (a phone). -->
        <Box
          fill
          :pad-inline="heading ? 4 : null"
        >
          <Row
            :gap="heading && !narrow ? 5 : 4"
            align="center"
            :wrap="!!heading && narrow"
            row-gap="0"
          >
            <Box
              v-if="heading"
              :min-width="narrow ? '100%' : ''"
            >
              <Row
                gap="2"
                align="baseline"
                data-testid="findings-heading"
              >
                <UiText
                  size="md"
                  weight="semibold"
                  nowrap
                >
                  {{ heading }}
                </UiText>
                <template v-if="count">
                  <UiText
                    :size="narrow ? 'md' : 'sm'"
                    tone="muted"
                  >
                    ·
                  </UiText>
                  <UiText
                    :size="narrow ? 'md' : 'sm'"
                    tone="muted"
                    tabular
                    nowrap
                    data-testid="findings-count"
                  >
                    {{ count }}
                  </UiText>
                </template>
              </Row>
            </Box>
            <UiPager
              v-if="paged"
              :page="at + 1"
              :total="items.length"
              :items="markers"
              :noun="isFindings ? 'finding' : 'thread'"
              @page="(p, ev) => go(p - 1, ev)"
            />
            <UiText
              v-if="count && !heading"
              size="sm"
              tone="muted"
              tabular
              nowrap
              data-testid="findings-count"
            >
              {{ count }}
            </UiText>
          </Row>
        </Box>
      </StickyBar>

      <ThreadCard
        v-for="(c, j) in shown"
        :key="c.id || j"
        :thread="c"
        :bare="!!c.reviewReply"
        :pr="prNumber"
        :repo="repo"
        :workspace="workspace"
        :comment-style="styleNow"
        :discussing="open"
        :sessions="talks"
        :collapsed="collapsed"
        :thread-actions="threadActions"
        :code="code"
        :data-ask="`finding-${ c.id }`"
        :data-pr-tracker-item="paged || j === at ? '' : null"
        @discuss="onDiscuss"
        @session="onSession"
        @marked="(draft) => onDraftMarked(c, draft)"
        @error="$emit('error', $event)"
        @changed="refresh"
        @shot="$emit('shot', $event)"
        @touchstart.passive="onTouchStart"
        @touchend.passive="onTouchEnd"
      >
        <template #local>
          <Stack
            v-if="c.local && editingId === c.id"
            gap="2"
          >
            <UiTextarea
              v-model="editDraft"
              :rows="6"
              aria-label="The finding's text"
            />
            <Row gap="3">
              <UiButton
                size="small"
                variant="primary"
                :busy="busy === c.id"
                data-testid="finding-save"
                @click="saveEdit(c)"
              >
                Save
              </UiButton>
              <UiButton
                size="small"
                variant="tertiary"
                @click="cancelEdit"
              >
                Cancel
              </UiButton>
            </Row>
          </Stack>
          <!--
            This finding's actions, on its text's left edge (inside the same 1px and 6 as the message): Mark good
            the one filled button while it is to go; Delete behind ⋯.
          -->
          <Box
            v-else-if="c.local && !c.answered"
            pad-inline="3"
            bordered="clear"
            data-testid="finding-actions"
          >
            <Stack gap="3">
            <UiButton
              v-if="narrow"
              size="large"
              min-width="100%"
              :variant="c.status === 'approved' ? 'success' : 'primary'"
              left-icon="checkmark"
              :aria-pressed="c.status === 'approved' ? 'true' : 'false'"
              :disabled="busy === c.id"
              data-testid="finding-mark-good"
              @click="markGood(c)"
            >
              {{ c.status === 'approved' ? 'Marked good' : 'Mark good' }}
            </UiButton>
            <Row
              gap="3"
              align="center"
              wrap
            >
              <UiButton
                v-if="!narrow"
                size="small"
                :variant="c.status === 'approved' ? 'success' : 'primary'"
                left-icon="checkmark"
                :aria-pressed="c.status === 'approved' ? 'true' : 'false'"
                :disabled="busy === c.id"
                data-testid="finding-mark-good"
                @click="markGood(c)"
              >
                {{ c.status === 'approved' ? 'Marked good' : 'Mark good' }}
              </UiButton>
              <UiButton
                :size="narrow ? 'large' : 'small'"
                variant="secondary"
                data-testid="finding-edit"
                @click="startEdit(c)"
              >
                Edit
              </UiButton>
              <UiButton
                :size="narrow ? 'large' : 'small'"
                variant="secondary"
                :aria-expanded="open[c.id] ? 'true' : 'false'"
                data-testid="finding-discuss"
                @click="toggleDiscuss(c)"
              >
                Discuss
              </UiButton>
              <UiMenu
                :items="[{ id: 'delete', label: 'Delete finding', icon: 'icon-delete', danger: true, testid: 'finding-delete' }]"
                align="left"
                @select="(id) => onMore(c, id)"
              >
                <template #toggle="{ open: menuOpen, toggle }">
                  <UiIconButton
                    icon="icon-actions"
                    :size="narrow ? 'bar' : 'md'"
                    tone="default"
                    aria-label="More for this finding"
                    :aria-expanded="menuOpen ? 'true' : 'false'"
                    aria-haspopup="menu"
                    data-testid="finding-more"
                    @click="toggle"
                  />
                </template>
              </UiMenu>
            </Row>
            </Stack>
          </Box>
          <CommentDiscussion
            v-if="c.local && open[c.id]"
            :pr="prNumber"
            :repo="repo"
            :workspace="workspace"
            :comment="c"
            :session="talks[c.id] || ''"
            :collapsed="!!collapsed[c.id]"
            @session="onSession(c.id, $event)"
            @close="toggleDiscuss(c)"
          />
        </template>
      </ThreadCard>
    </template>

    <!--
      The decision, in the host sheet's pinned footer, as one split button at its right (the person, 2026-11-27):
      while findings are to go, "Mark N more to post" goes to the next, its caret the three ways to post, each
      waiting on the rest; once none are, "Post N findings · <verdict>" with the stage's verdict, the other two in its
      caret. Every post asks first. Drafted replies end in "Send N replies" the same way.
    -->
    <!-- A host with a decision of its own (decision="host") draws it; this section claims no footer then. -->
    <template v-if="!host">
      <UiModalHead :footer="!!tally">
        <template #footer>
          <Row
            gap="4"
            align="center"
            justify="end"
            fill
            data-testid="findings-foot"
          >
            <UiSplitButton
              v-if="replies && replies.ready"
              ref="decide"
              :options="replySends"
              value="send"
              :label="decisionLabel"
              :busy="!!sending"
              :block="narrow"
              variant="primary"
              testid="dev-replies-send"
              @pick="sendReplies"
            >
              {{ sending ? 'Sending…' : decisionLabel }}
            </UiSplitButton>
            <UiSplitButton
              v-else
              ref="decide"
              :options="[decideFace]"
              :value="decideFace.id"
              :menu="decideMenu"
              :label="decideFace.label"
              :busy="!!posting"
              :block="narrow"
              :more-sheet="narrow"
              :more-label="`Ways to post the ${ findings ? findings.all : '' } findings`"
              :variant="tally && tally.ready ? 'primary' : 'secondary'"
              testid="findings-decide"
              @pick="decide"
              @more="decideSheet = true"
            >
              {{ posting ? 'Posting…' : decideFace.label }}
            </UiSplitButton>
          </Row>
        </template>
      </UiModalHead>
    </template>

    <UiActionSheet
      v-if="decideSheet && decideMenu.length"
      :title="decideFace.label"
      :description="tally && tally.ready ? 'One review on GitHub. There\'s no unposting.' : `Mark the other ${ tally ? tally.all - tally.good : 0 } good first.`"
      :items="decideMenu.map((row) => ({ id: row.id, label: row.disabled ? `${ row.label } (${ row.what })` : row.label, disabled: row.disabled }))"
      @pick="(id) => { decideSheet = false; decide(id); }"
      @close="decideSheet = false"
    />

    <!-- Over the sheet's footer, not on it: the footer holds the decision. -->
    <UiToast
      v-if="undo"
      tone="success"
      offset="bar"
      @close="undo = null"
    >
      <Row
        gap="3"
        align="center"
      >
        <UiText size="sm">
          {{ undo.list && undo.list.length > 1 ? `Marked ${ undo.list.length } good` : 'Marked good' }}
        </UiText>
        <UiButton
          variant="link"
          size="xs"
          data-testid="finding-undo"
          @click="undoMark"
        >
          Undo
        </UiButton>
      </Row>
    </UiToast>

    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Stack>
</template>
