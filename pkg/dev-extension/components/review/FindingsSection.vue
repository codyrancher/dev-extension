<script>
/**
 * The pull request view's Conversation tab, as one walk through what needs the person (2026-12-05): every thread that
 * needs them drawn whole in the order it was said, the review's findings and the replies drafted for the threads inside
 * it, the threads that need nothing folded after them, and a box for each thing to go in a strip at the top. The
 * workspace's findings sheet drew this section too, a finding at a time with the decision in its footer, until it went
 * (the person, 2026-12-06: "We shouldn't need the findings modal any longer"): the view is its one host.
 *
 * - each finding with its own Mark good, Edit, Discuss and Delete (behind ⋯ on a desktop, a button of its own on a
 *   phone; it asks first); Mark good goes on to the next one to go, with Undo;
 * - the findings "Ship it without comments" set aside, in a folded "Skipped (N)" row that restores them.
 *
 * The decision is the host's, its header's face: it calls `next()`, `step(by)`, `toGo()`, `goBox(i)`, `land(key)`,
 * `decide(verdict)`, `send(how)`, `markAll()` and `shipWithout()` through a ref, and reads `tally` (also emitted as it
 * changes) and `walk` (where the walk is). The host keeps the open discussions with the rest of its view
 * (`discussing`, `sessions`, and their events): deep links and the person's other devices move them.
 *
 * Three views of the walk, by a switch over the strip (the person, 2026-12-11: "make it easy for me to both see all the
 * comments and quickly go through what's relevant to the review comments I made"; walk.mjs walkMode): Needs you (as
 * above), Yours (the person's threads with something new since their review, a box each, the rest of theirs folded)
 * and All (every thread whole). Every card says whose it is and what happened to it since (walk.mjs headBadges). The
 * view is the host's (`mode`, `update:mode`), which keeps it in the address; a landing the view does not hold moves to
 * one that does (walk.mjs landMode), and the face's presses go through Needs you.
 */
import {
  updateComment, deleteComment, amendPrComment, sendReplyDrafts, markReplyDraft, approveWithNothing, DEFAULT_REPO,
} from '../../reviews';
import { readCommentStyle } from '../../comment-style';
import {
  FINDING_VERDICTS, findingsTally, repliesTally, markState, uploadsIn, uploadBlocker, postFindings,
  isSkipped, shipWithoutQuestion, shipWithoutComments, shippedLine,
} from '../../review-findings';
import { SHIP_WITHOUT, ageShort } from '../pr/pr-view.mjs';
import {
  walkBoxes, walkCounts, nextToGoBox, stepBox, spyIndex, walkTarget, quietLine, threadKey, walkMode, yoursBoxes, yoursCounts, walkSwitch,
  landMode, foldedSummary, headBadges, reviewDay, WALK_MODES,
} from './walk.mjs';
import { attend } from '../../design/attention';
import { postEffectLine, replySendQuestion, REVIEW_NOTE_BOX, REVIEW_NOTE_LINE } from '../../review-post.mjs';
import { taskDone } from '../../task-done';
import { NarrowMixin } from '../../design/narrow';
import ask from '../ask';
import ThreadCard from '../pr/ThreadCard.vue';
import CommentDiscussion from '../pr/CommentDiscussion.vue';
import DiscussButton from '../DiscussButton.vue';
import { discussPress } from '../../discussion-button.mjs';
import {
  Box, Card, Row, Stack, UiAttentionStrip, UiBadge, UiButton, UiDialog, UiDisclosure, UiEmptyState, UiFeedRow, UiIconButton, UiMenu, UiSegmented, UiSkeleton,
  UiText, UiTextarea, UiToast,
} from '../../ui';

/**
 * `?post-preview=marked|own` counts every finding as marked good (and, `own`, on the person's own pull request), so the
 * host's face offers each way to post from this page's own findings, and writes nothing: a capture's way to see them.
 */
const POST_PREVIEW = typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('post-preview') || '');

export default {
  name: 'FindingsSection',

  components: {
    Box, Card, Row, Stack, UiAttentionStrip, UiBadge, UiButton, UiDialog, UiDisclosure, UiEmptyState, UiFeedRow, UiIconButton, UiMenu, UiSegmented, UiSkeleton,
    UiText, UiTextarea, UiToast, ThreadCard, CommentDiscussion, DiscussButton,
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
    /** The section (`{ id, title }`) and its `comments` item, as the host composed them. */
    section: {
      type:     Object,
      required: true,
    },
    item: {
      type:     Object,
      required: true,
    },
    /** The verdict preselected: the stage's own (the workspace's Actions row), else asking for changes. */
    verdict: {
      type:    String,
      default: '',
    },
    commentStyle: {
      type:    Object,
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
    /** Draw each item's code (ThreadCard `code`); off on a phone, where the excerpt pushed the reply below the fold. */
    code: {
      type:    Boolean,
      default: true,
    },
    /** The person's own pull request: no "Ship it without comments", since GitHub refuses an approval of your own. */
    own: {
      type:    Boolean,
      default: false,
    },
    /**
     * The conversation's walk (the pull request view's Conversation tab, 2026-12-05: "Findings should really just be
     * what we see instead of conversations"): no pager, every thread that needs the person drawn whole in the order it
     * was said (`item.items`, walk.mjs walkThreads), their staged findings and drafted replies inside, the threads that
     * need nothing folded after them (`item.quiet`), and the skipped findings (`item.skipped`). One box per thing that
     * needs the person (walk.mjs walkBoxes) in a strip at the top; the box of what is in view is current as the list
     * scrolls, and `walk` is emitted as it moves (`{ at, grid }`, the grid in view or not) for the host's sticky bar.
     */
    walk: {
      type:    Boolean,
      default: false,
    },
    /** GitHub's resolved and outdated, by a thread's first comment's id (pr-view.mjs threadStates): the walk's cards draw them. */
    states: {
      type:    Object,
      default: () => ({}),
    },
    /** The discussions opened by a press, which alone put their sheet up on a phone (ThreadCard `raised`). */
    raised: {
      type:    Object,
      default: null,
    },
    /** The walk's view (walk.mjs WALK_MODES): `needs`, `yours` or `all`; the host keeps it and hears `update:mode`. */
    mode: {
      type:    String,
      default: 'needs',
    },
    /** The person's GitHub login: whose threads are "Yours", and whose messages say "You". '' offers no Yours. */
    viewer: {
      type:    String,
      default: '',
    },
    /** When the person last submitted a review here (sinceReview's `at`), '' before their first. */
    since: {
      type:    String,
      default: '',
    },
    /** Whether what Yours is counted from (the threads' states, the files changed since the review) has been read. */
    yoursReady: {
      type:    Boolean,
      default: true,
    },
    /**
     * What could not be read, `{ id, text }` each, one muted line over Yours's list ("so changed code isn't marked"):
     * `files` (the commits since the review) or `states` (resolved or outdated), and Yours's empty state claims no more.
     */
    notes: {
      type:    Array,
      default: () => [],
    },
  },

  /**
   * `posted` is `(notice, task)`: `task` the task-done kind the host tells Next up, 'findings-posted' or, for "Ship it
   * without comments", 'review-submitted'.
   */
  emits: ['discuss', 'discuss-finding', 'session', 'changed', 'refresh', 'posted', 'notice', 'error', 'shot', 'tally', 'walk', 'in-diff', 'update:mode'],

  data() {
    return {
      /** Which findings' discussions are on screen (CommentDiscussion `shown`): its Discuss hides those, shows the rest. */
      discussShown: {},
      editingId: 0,
      editDraft: '',
      busy:      0,
      posting:   '',
      sending:   '',
      /** "Ship it without comments" running: the approval, then each finding marked skipped. */
      shipping:    false,
      skippedOpen: false,
      /** "Marked good · Undo": a finding (`c`), a drafted reply (`draft`), or every finding marked at once (`list`). */
      undo:      null,
      style:     null,
      /** The walk's current box (scroll-spy, or the last one pressed), its grid in view, and the folded threads opened. */
      walkAt:    -1,
      gridShown: true,
      quietOpen: false,
      quietRows: {},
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

    prNumber() {
      return this.pr;
    },

    /**
     * The items as they count: a gone draft (its comment no longer on the pull request) is to go whatever its mark,
     * since it can only be discarded, so nothing is ready to send while one is here. Counting only: the cards draw
     * and mark the items themselves.
     */
    counted() {
      return this.items.map((c) => (c.gone ? { ...c, drafts: (c.drafts || []).map((d) => ({ ...d, status: 'pending' })) } : c));
    },

    /** What the post button says while posting: which upload it is on (the item's `uploading`), so it never looks stuck. */
    postingLabel() {
      const u = this.it?.uploading;

      return u?.of ? `Uploading ${ u.n } of ${ u.of }…` : 'Posting…';
    },

    /** The findings "Ship it without comments" set aside: drawn in their own folded row, never paged through. */
    skippedItems() {
      return this.walk ? (this.it?.skipped || []).filter(isSkipped) : [];
    },

    /** One line each in the Skipped row: where, and the finding's first words. */
    skippedRows() {
      return this.skippedItems.map((c) => ({ c, where: c.where || 'PR', words: String(c.body || '').replace(/\s+/g, ' ').trim().slice(0, 120) }));
    },

    findings() {
      const t = this.walk ? findingsTally([...this.counted, ...this.skippedItems]) : null;

      return t && ['marked', 'own'].includes(POST_PREVIEW) ? { ...t, good: t.all, ready: t.all > 0 } : t;
    },

    /** The person's own pull request (or the `own` preview). */
    ownPr() {
      return this.own || POST_PREVIEW === 'own';
    },

    /** Every finding skipped, none left in play: the approval went, and that is what the section says. */
    shippedSaid() {
      const t = this.findings;

      return t && !t.all && t.skipped ? shippedLine(t.skipped) : '';
    },

    replies() {
      return repliesTally(this.counted);
    },

    /* ── The walk (`walk`) ── */

    /** The view on show: one of walk.mjs WALK_MODES, and never Yours when it is not offered. */
    view() {
      const offered = this.switchOptions.map((o) => o.id);

      return WALK_MODES.includes(this.mode) && (this.mode !== 'yours' || offered.includes('yours')) ? this.mode : 'needs';
    },

    /** The walk's parts, as walk.mjs walkMode takes them. */
    parts() {
      const it = this.it || {};

      return {
        attention: it.attention || this.items, quiet: it.quiet || [], all: it.all || [], gone: it.gone || [], findings: it.findings || [], since: !!this.since,
      };
    },

    /** What the view draws whole (`items`) and folds to one row (`folded`). */
    shown() {
      return this.walk ? walkMode(this.view, this.parts) : { items: this.items, folded: [] };
    },

    shownItems() {
      return this.shown.items;
    },

    /** One box per thing that needs the person, in the order they are drawn (walk.mjs); in Yours one per thread in the pass. */
    boxes() {
      return this.walk ? this.boxesOf(this.view, this.shownItems) : [];
    },

    walkSaid() {
      return walkCounts(this.walk ? walkBoxes(this.items, this.skippedItems) : [], this.items);
    },

    /** What Yours adds up to (walk.mjs yoursCounts): its line, and the switch's count. */
    yoursSaid() {
      return yoursCounts(this.walk ? walkMode('yours', this.parts).items : []);
    },

    /** The strip's line in the view on show: Needs you's names the new threads of yours; Yours's what happened to them. */
    stripParts() {
      return this.view === 'yours' ? this.yoursSaid.summaryParts : this.walkSaid.summaryParts;
    },

    stripSummary() {
      return this.stripParts.map((p) => p.text).join('');
    },

    /** The strip is drawn while it has boxes: none while Yours is read, whose line then says so over its placeholders. */
    stripShown() {
      return this.walk && this.boxes.length > 0 && !this.yoursLoading;
    },

    /**
     * The switch's segments (walk.mjs walkSwitch); none while nothing has been said at all. Yours has no count while it
     * is read, nor before the person's first review, when it lists their threads with nothing marked new.
     */
    switchOptions() {
      const it = this.it || {};
      const threads = (it.all || []).length;

      if (!this.walk || (!threads && !this.items.length && !this.skippedItems.length)) {
        return [];
      }

      return walkSwitch({
        counts: this.walkSaid, yoursCount: this.since && this.yoursReady ? this.yoursSaid.count : null, threads, viewer: this.viewer, own: this.ownPr,
      });
    },

    /** "Dec 9": the day of the person's review, as the since badges and Yours's empty state say it. */
    sinceDay() {
      return reviewDay(this.since);
    },

    /** Two placeholder cards while Yours is read: no count is drawn and then corrected. */
    yoursLoading() {
      return this.walk && this.view === 'yours' && !!this.since && !this.yoursReady;
    },

    /** Yours with nothing in it: why (no threads of theirs, or none with anything new), as an empty state; '' otherwise. */
    yoursEmpty() {
      if (!this.walk || this.view !== 'yours' || this.shownItems.length || this.yoursLoading) {
        return '';
      }

      return this.shown.folded.length ? 'nothing-new' : 'none';
    },

    /** What Yours's empty state says, for each way it is empty. */
    yoursEmptySaid() {
      if (this.yoursEmpty === 'nothing-new') {
        const on = this.sinceDay ? ` on ${ this.sinceDay }` : '';
        const unread = new Set(this.notes.map((n) => n.id));

        // What could not be read is not claimed: without the threads' states only replies are known, without the
        // commits since the review no changed code (the design review, 2026-12-11).
        if (unread.has('states')) {
          return { title: 'No replies on your threads', description: `Nobody has replied since your review${ on }.` };
        }
        if (unread.has('files')) {
          return { title: 'No replies on your threads', description: `Nobody has replied or resolved them since your review${ on }.` };
        }

        return { title: 'None of your threads has anything new', description: `Nobody has replied, changed their code or resolved them since your review${ on }.` };
      }

      return { title: 'You haven\'t commented on this pull request', description: 'Your threads show here once you comment. All has everyone\'s.' };
    },

    /** The thread the current box is in, drawn as the one the person is at. */
    walkThread() {
      return this.boxes[this.walkAt]?.thread || '';
    },

    /** Where the staged review starts: the first finding, under "Your review · staged". */
    firstFinding() {
      return this.walk ? this.shownItems.findIndex((c) => c.local) : -1;
    },

    /** The threads the view folds: Needs you's that need nothing, Yours's of the person's with nothing new. */
    quietItems() {
      return this.walk ? this.shown.folded : [];
    },

    /** "3 threads that need nothing (no reply yet, resolved)", or Yours's "2 of your threads have nothing new". */
    quietSummary() {
      return foldedSummary(this.view, this.quietItems, { empty: !!this.yoursEmpty });
    },

    /** The Skipped row: Needs you's and All's, since findings are not in Yours. */
    skippedShown() {
      return this.view === 'yours' ? [] : this.skippedItems;
    },

    /** Each folded thread's one line, and the look of its kind. */
    quietLines() {
      return this.quietItems.map((c) => {
        const line = quietLine(c, { viewer: this.viewer });
        const why = c.walk?.fold || c.walk?.why;
        const look = why === 'resolved' ? { icon: 'icon-checkmark', hue: 'green' } : why === 'bot' ? { icon: 'icon-quick-action', hue: 'mauve' } : c.review ? { icon: 'icon-show', hue: 'green' } : { icon: 'icon-comment', hue: 'blue' };

        return {
          key: threadKey(c), card: c, ...line, ...look, age: ageShort(line.at),
        };
      });
    },

    tally() {
      return this.findings || this.replies;
    },

    /** What changes the tally, as one value: its watcher emits `tally` only when a count moved. */
    tallyKey() {
      const t = this.tally;

      return t ? `${ t.all }/${ t.good }/${ t.skipped || 0 }` : '';
    },

    walkKey() {
      return `${ this.walkAt }/${ this.gridShown }`;
    },

    open() {
      return this.discussing;
    },

    talks() {
      return this.sessions;
    },

    /** The stage's own verdict (the workspace's Actions row), else asking for changes; comments on the person's own PR. */
    verdictNow() {
      if (this.ownPr) {
        return 'postComments';
      }

      return FINDING_VERDICTS.some((v) => v.id === this.verdict) ? this.verdict : FINDING_VERDICTS[0].id;
    },

    /** "Marked good", "Marked 3 good" or "Restored 2", over Undo. */
    undoSaid() {
      const u = this.undo;

      if (u?.restored) {
        return `Restored ${ u.restored.length }`;
      }

      return u?.list && u.list.length > 1 ? `Marked ${ u.list.length } good` : 'Marked good';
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

    /** The walk's place and its grid, for the host's sticky bar, as they change. */
    walkKey: {
      immediate: true,
      handler() {
        if (this.walk) {
          this.$emit('walk', { at: this.walkAt, grid: this.gridShown });
        }
      },
    },

    /** Items arriving or leaving move what is in view: the spy reads again once they are drawn. */
    'boxes.length'() {
      this.$nextTick(() => this.spy());
    },

    /**
     * Another view: nothing in it is current until the spy says, its folded row starts closed (open in Yours when that is
     * all there is), and All starts with the Skipped row open.
     */
    view(now) {
      this.walkAt = -1;
      this.quietOpen = now === 'yours' && this.yoursEmpty === 'nothing-new';
      this.quietRows = {};
      if (now === 'all' && this.skippedItems.length) {
        this.skippedOpen = true;
      }
      this.$nextTick(() => this.spy());
    },

    /** Yours with nothing new in it: the person's threads under it start open, since they are all it has. */
    yoursEmpty(now) {
      if (now === 'nothing-new') {
        this.quietOpen = true;
      }
    },
  },

  mounted() {
    if (this.yoursEmpty === 'nothing-new') {
      this.quietOpen = true;
    }
    if (this.view === 'all' && this.skippedItems.length) {
      this.skippedOpen = true;
    }
    if (!this.commentStyle) {
      readCommentStyle().then((s) => {
        this.style = s;
      }).catch(() => {});
    }
    if (this.walk) {
      this.$nextTick(() => this.spyStart());
    }
  },

  beforeUnmount() {
    this.spyBox?.removeEventListener('scroll', this.onSpy);
    this.spyResize?.disconnect();
    clearTimeout(this.landingTimer);
  },

  methods: {
    /** Something a card changed that only a fresh read draws (a draft discarded): the host reads its column again. */
    refresh() {
      this.$emit('refresh');
    },

    /* ── The views ───────────────────────────────────────────────────────────────────── */

    /** A view's boxes for what it draws: Yours one per thread in the pass (none before a review), the others as before. */
    boxesOf(mode, items) {
      if (mode === 'yours') {
        return this.since ? yoursBoxes(items) : [];
      }

      return walkBoxes(items, this.skippedItems);
    },

    /** What a view holds, as walk.mjs walkTarget and landMode take it: its boxes and every thread it draws or folds. */
    listsOf(mode) {
      const { items, folded } = walkMode(mode, this.parts);

      return {
        boxes:   this.boxesOf(mode, items),
        threads: [...items.map((c) => this.keyOf(c)), ...folded.map((c) => threadKey(c)), ...(mode === 'yours' ? [] : this.skippedItems.map((c) => `l:${ c.id }`))],
      };
    },

    /** The switch pressed: the host keeps the view (in the address) and gives it back as `mode`. */
    setView(mode) {
      if (mode !== this.view) {
        this.$emit('update:mode', mode);
      }
    },

    /** `then` in Needs you: the face's presses are about what is to go, which Yours does not draw. */
    inNeeds(then) {
      if (this.view !== 'yours') {
        return then();
      }
      this.$emit('update:mode', 'needs');
      this.$nextTick(() => then());

      return true;
    },

    /** A card's head row (walk.mjs headBadges): whose thread, and what happened to it since the person's review. */
    headOf(c) {
      return this.walk ? headBadges(c, { day: this.sinceDay }) : [];
    },

    /* ── Where you are ───────────────────────────────────────────────────────────────── */

    /** The next box still to go after the current one, going round; false with none. */
    toNextToGo() {
      const box = nextToGoBox(this.boxes, this.walkAt);

      return box >= 0 ? this.goBox(box) : false;
    },

    /* ── The walk: the strip, the scroll-spy, landing on a box ──────────────────────────── */

    /** The scroller the walk is read in: the nearest ancestor that scrolls, whether or not it overflows yet. */
    walkScroller() {
      let box = this.$el?.parentElement || null;

      while (box && box !== document.body) {
        if (/(auto|scroll)/.test(getComputedStyle(box).overflowY)) {
          return box;
        }
        box = box.parentElement;
      }

      return null;
    },

    /** Follow the scroller: each scroll and each change of size reads which box is in view, once a frame. */
    spyStart() {
      const box = this.walkScroller();

      if (!box) {
        return;
      }
      this.spyBox = box;
      this.onSpy = () => {
        if (!this.spyQueued) {
          this.spyQueued = true;
          requestAnimationFrame(() => {
            this.spyQueued = false;
            this.spy();
          });
        }
      };
      box.addEventListener('scroll', this.onSpy, { passive: true });
      if (typeof ResizeObserver !== 'undefined' && this.$el) {
        this.spyResize = new ResizeObserver(() => this.onSpy());
        this.spyResize.observe(this.$el);
      }
      this.spy();
    },

    /** The element a box lands on: a finding's or a drafted reply's own box, else its thread's card. */
    walkEl(b) {
      const root = this.$el;

      if (!b || !root?.querySelector) {
        return null;
      }

      return root.querySelector(`[data-walk="${ b.key }"]`) || root.querySelector(`[data-walk-thread="${ b.thread }"]`);
    },

    /**
     * The scroll-spy: the box whose item is the lowest at or above the reading line, a third of the way down the
     * scroller (walk.mjs spyIndex), and whether the grid is still in view under the sticky tabs. A box just pressed
     * stays current while its landing scrolls.
     */
    spy() {
      const box = this.spyBox;

      if (!this.walk || !box) {
        return;
      }
      const r = box.getBoundingClientRect();
      const grid = this.$refs.grid?.$el;

      this.gridShown = !grid || grid.getBoundingClientRect().bottom > r.top + 56;
      if (this.landing) {
        return;
      }
      const tops = this.boxes.map((b) => {
        const el = this.walkEl(b);

        return el && el.offsetParent !== null ? el.getBoundingClientRect().top : null;
      });
      const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
      const at = spyIndex(tops, r.top + r.height / 3, { atEnd, bottom: r.bottom - 40 });

      if (at >= 0) {
        this.walkAt = at;
      }
    },

    /**
     * A box pressed (in the strip, the host's sticky bar, or by J, K and N): its item brought into view under the
     * sticky bars, marked, and its Mark good focused (a gone draft's Discard), said as "Finding 2 of 9: a.vue:12".
     */
    goBox(i, said = '') {
      const b = this.boxes[i];

      if (!b) {
        return false;
      }
      this.walkAt = i;
      if (b.state === 'skipped') {
        this.skippedOpen = true;
      }
      const quiet = this.quietItems.some((c) => threadKey(c) === b.thread);

      if (quiet) {
        this.quietOpen = true;
        this.quietRows = { ...this.quietRows, [b.thread]: true };
      }
      this.landing = true;
      clearTimeout(this.landingTimer);
      this.landingTimer = setTimeout(() => {
        this.landing = false;
      }, 900);
      this.$nextTick(() => setTimeout(() => {
        const el = this.walkEl(b);

        if (!el) {
          return;
        }
        const focus = el.querySelector('[data-testid="finding-mark-good"]') || el.querySelector('[data-testid="dev-draft-good"]') ||
          el.querySelector('[data-testid="dev-draft-discard"]') || el.querySelector('[data-testid="finding-restore"]');
        const kind = b.kind === 'finding' ? 'Finding' : b.kind === 'reply' ? 'Drafted reply' : 'Thread';

        attend(el, { label: said || `${ kind } ${ i + 1 } of ${ this.boxes.length }${ b.name ? `: ${ b.name }` : '' }`, focus });
      }, 30));

      return true;
    },

    /** The box `by` away from the current one, going round: the host's J and K. */
    step(by = 1) {
      return this.goBox(stepBox(this.boxes.length, this.walkAt, by));
    },

    /** The host's "Review": the box in view when it is still to go, else the next one that is; false with none. */
    toGo() {
      return this.inNeeds(() => {
        const box = this.boxes[this.walkAt]?.state === 'todo' ? this.walkAt : nextToGoBox(this.boxes, this.walkAt);

        return box >= 0 ? this.goBox(box) : false;
      });
    },

    /**
     * Land on what a key names (walk.mjs walkTarget): a finding, a drafted reply, a thread or a review; false when the
     * walk does not hold it. A folded thread is opened first.
     */
    land(key, said = '') {
      const lists = Object.fromEntries(this.switchOptions.map((o) => [o.id, this.listsOf(o.id)]));
      const to = this.walk && lists[this.view] ? landMode(key, this.view, lists) : this.view;

      // Another view holds it (walk.mjs landMode): that view, then the landing, once it is drawn.
      if (to !== this.view && walkTarget(key, lists[to])) {
        this.$emit('update:mode', to);
        this.$nextTick(() => this.landHere(key, said));

        return true;
      }

      return this.landHere(key, said);
    },

    /** Land on what a key names in the view on show; false when it does not hold it. A folded thread is opened first. */
    landHere(key, said = '') {
      const threads = [...this.shownItems.map((c) => this.keyOf(c)), ...this.quietItems.map((c) => threadKey(c)), ...this.skippedShown.map((c) => `l:${ c.id }`)];
      const want = walkTarget(key, { boxes: this.boxes, threads });

      if (!want) {
        return false;
      }
      if (want.box >= 0) {
        return this.goBox(want.box, said);
      }
      if (this.quietItems.some((c) => threadKey(c) === want.thread)) {
        this.quietOpen = true;
        this.quietRows = { ...this.quietRows, [want.thread]: true };
      }
      this.$nextTick(() => setTimeout(() => {
        const el = this.$el?.querySelector?.(`[data-walk-thread="${ want.thread }"]`);

        if (el) {
          attend(el, { label: said || 'Thread' });
        }
      }, 30));

      return true;
    },

    /** The key a card is landed on and spied by (walk.mjs threadKey), as its boxes name it. */
    keyOf(c) {
      return c?.walk?.key || threadKey(c);
    },

    /** A folded thread opened or closed in place. */
    setQuietRow(key, open) {
      this.quietRows = { ...this.quietRows, [key]: open };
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
        this.undo = { c };
        this.toNextToGo();
      }
    },

    undoMark() {
      const was = this.undo;

      this.undo = null;
      if (!was) {
        return;
      }
      if (was.restored) {
        this.setSkipped(was.restored, 'skipped');
      } else if (was.list) {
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

      for (const c of this.items.filter((one) => one.local && markState(one) === 'todo')) {
        const before = c.status;

        c.status = 'approved';
        if (await this.change(c, () => updateComment(this.prNumber, c.id, { status: 'approved' }, this.repo)) === false) {
          c.status = before;
          break;
        }
        marked.push(c);
      }
      if (marked.length) {
        this.undo = { list: marked };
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
     * A drafted reply marked good in its card (ThreadCard's `marked`): Undo, as for a finding, and on to the next box
     * still to go, each drafted reply being a box of its own.
     */
    onDraftMarked(c, draft) {
      if (draft?.status !== 'approved') {
        return;
      }
      this.undo = { draft };
      this.toNextToGo();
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

    /** Delete, from ⋯ on a desktop or its own button on a phone: asked first, since it can't be undone. */
    async deleteFinding(c) {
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

    /**
     * A finding's Discuss (DiscussButton): its discussion hidden when it is on screen, shown when it is there folded or
     * with its phone dialog down, and opened otherwise, reattached to the conversation it had (`sessions`) when it had one.
     */
    pressDiscuss(c) {
      const act = discussPress({ discussing: !!this.open[c.id], shown: !!this.discussShown[c.id] });

      if (act === 'show') {
        this.discussionHeld[c.id]?.show();
      } else {
        this.toggleDiscuss(c);
      }
    },

    /** A finding's discussion, as it mounts and goes: what its Discuss shows. */
    holdDiscussion(id, el) {
      if (!this.discussionHeld) {
        this.discussionHeld = {};
      }
      if (el) {
        this.discussionHeld[id] = el;
      } else {
        delete this.discussionHeld[id];
      }
    },

    discussionOnScreen(id, on) {
      this.discussShown = { ...this.discussShown, [id]: on };
    },

    onDiscuss(key, open) {
      this.$emit('discuss', key, open);
    },

    onSession(key, session) {
      this.$emit('session', key, session);
    },

    /* ── The decision ────────────────────────────────────────────────────────────────── */

    /**
     * The host's N: the next one to go after the current box, going round, its Mark good focused; false with none. In
     * Yours, where nothing is to go, the next box.
     */
    next() {
      return this.view === 'yours' ? this.step(1) !== false : this.toNextToGo() !== false;
    },

    /**
     * The host's post (`decide('requestChanges')`, or `post:<verdict>`): on to the next one to go while any is, else
     * post them all, after asking.
     */
    decide(id = '') {
      const post = /^post:(.+)$/.exec(String(id || ''));

      if (id === SHIP_WITHOUT.id) {
        this.shipWithout();

        return;
      }
      if (!this.tally?.ready) {
        this.inNeeds(() => this.toNextToGo());

        return;
      }
      if (this.findings) {
        this.confirmPost(post ? post[1] : FINDING_VERDICTS.some((v) => v.id === id) ? id : this.verdictNow);
      } else {
        this.send('send');
      }
    },

    /**
     * The host's Send: the drafted replies as one review of yours (`how` 'send', 'sendRerequest',
     * or 'rerequest' for the asking alone), after asking, since nothing sent can be taken back. While any reply is
     * still to go, on to it instead.
     */
    async send(how = 'send') {
      const t = this.replies;

      if (!t || this.sending) {
        return;
      }
      if (how !== 'rerequest' && !t.ready) {
        this.inNeeds(() => this.toNextToGo());

        return;
      }
      // What appears on GitHub and that it carries no verdict: a reply send is always a review that comments.
      const question = replySendQuestion(how, t.all, this.prNumber);
      // Asking again alone posts no review, so it has no box; a send has one for the review's top comment.
      const note = how === 'rerequest' ? (await this.askQuestion(question) ? '' : null) : await this.askText(question);

      if (note === null) {
        return;
      }
      await this.sendReplies(how, note);
    },

    async confirmPost(verdict = this.verdictNow) {
      const n = this.findings.all;
      const words = FINDING_VERDICTS.find((v) => v.id === verdict)?.label || '';
      const blocked = await uploadBlocker(uploadsIn(this.items));

      if (blocked) {
        this.$emit('error', blocked);

        return;
      }

      // The effect line as the message (signoff 4): what GitHub records, before the one press that cannot be undone,
      // then the box for what the review says at the top (REVIEW_NOTE_BOX). A cancel is null; an empty box is ''.
      const note = await this.askText({
        title:        `Post ${ n } finding${ n === 1 ? '' : 's' } to #${ this.prNumber }?`,
        message:      `${ postEffectLine(verdict, n, this.prNumber) } There's no unposting. ${ REVIEW_NOTE_LINE }`,
        confirmLabel: words,
        ...REVIEW_NOTE_BOX,
      });

      if (note === null) {
        return;
      }
      await this.post(verdict, note);
    },

    async post(verdict, note = '') {
      const event = FINDING_VERDICTS.find((v) => v.id === verdict)?.event;

      if (this.posting || !event || !this.prNumber || POST_PREVIEW) {
        return;
      }
      this.posting = verdict;
      try {
        this.$emit('posted', await postFindings(this.prNumber, this.repo, event, note), 'findings-posted');
        // (The rail says so to Next up on `posted`, with the Actions row's own posting.)
      } catch (e) {
        this.$emit('error', e?.message || String(e));
      } finally {
        this.posting = '';
      }
    },

    /**
     * "Ship it without comments": after asking, an approval on GitHub with no finding posted and the box's words at
     * the top, if any (reviews.ts approveWithNothing, which leaves the findings alone), then every finding still in play marked
     * skipped, one write each, kept here to restore and post later. The footer's caret and the pull request view's
     * (through its ref) both run this. Nothing on the person's own pull request, whose approval GitHub refuses.
     */
    async shipWithout() {
      if (this.own || this.shipping || this.posting || !this.prNumber || !this.walk) {
        return;
      }
      const live = this.items.filter((c) => c.local && !c.answered && !isSkipped(c));

      const note = await this.askText(shipWithoutQuestion(this.prNumber, live.length));

      if (note === null) {
        return;
      }
      this.shipping = true;
      try {
        const { notice } = await shipWithoutComments(this.prNumber, this.repo, live, {
          note,
          approve: approveWithNothing,
          mark:    (c) => this.change(c, () => updateComment(this.prNumber, c.id, { status: 'skipped' }, this.repo)).then((ok) => ok !== false),
        });

        this.$emit('posted', notice, 'review-submitted');
      } catch (e) {
        this.$emit('error', `Not approved: ${ e?.message || e }`);
      } finally {
        this.shipping = false;
      }
    },

    /**
     * Findings to `status` ('skipped', or 'pending' to restore them), one write each through the same path as a
     * press; stops at the first that fails, keeping the ones before it. Answers how many it changed.
     */
    async setSkipped(list, status) {
      let done = 0;

      for (const c of list) {
        if (await this.change(c, () => updateComment(this.prNumber, c.id, { status }, this.repo)) === false) {
          break;
        }
        done++;
      }

      return done;
    },

    /** Skipped findings back in play, to go through and post: "Restored N · Undo", which skips them again. */
    async restore(list) {
      const done = await this.setSkipped(list, 'pending');

      if (done) {
        this.undo = { restored: list.slice(0, done) };
      }
    },

    /** Every drafted reply as one review of yours, and or a review asked for again (`how`: 'send', 'sendRerequest' or 'rerequest'). */
    async sendReplies(how = 'send', note = '') {
      if (this.sending || !this.prNumber) {
        return;
      }
      this.sending = how;
      try {
        const opts = how === 'send' ? {} : { rerequest: how === 'rerequest' ? 'only' : true };
        const done = await sendReplyDrafts(this.prNumber, this.repo, note.trim() ? { ...opts, body: note.trim() } : opts);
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
  >
    <template v-if="it">
      <!-- The walk's views: what needs the person, their own threads with something new, every thread. A phone's is full width. -->
      <Row
        v-if="walk && switchOptions.length"
        align="center"
        :fill="narrow"
        data-testid="walk-view-row"
      >
        <UiSegmented
          :model-value="view"
          :options="switchOptions"
          :fill="narrow"
          label="Show the conversation's threads"
          testid="walk-view"
          @update:model-value="setView"
        />
      </Row>
      <!--
        The walk's strip: every box in sight, a summary line over them, ‹ and › at its end; the host's sticky bar
        carries its condensed form once this has scrolled away.
      -->
      <UiAttentionStrip
        v-if="stripShown"
        ref="grid"
        :items="boxes"
        :current="walkAt"
        :summary="stripSummary"
        :summary-parts="stripParts"
        :label="view === 'yours' ? 'Your threads with something new' : 'What needs you on this pull request'"
        :view="view === 'yours' ? 'Your threads' : ''"
        data-walk-grid
        @go="(i) => goBox(i)"
      />
      <!-- Yours: what could not be read, and that nothing is new before a first review, each one muted line. -->
      <template v-if="walk && view === 'yours'">
        <UiText
          v-for="note in notes"
          :key="note.id"
          size="sm"
          tone="muted"
          data-testid="walk-yours-note"
        >
          {{ note.text }}
        </UiText>
        <UiText
          v-if="!since && shownItems.length"
          size="sm"
          tone="muted"
          data-testid="walk-yours-first"
        >
          Nothing is marked new until you've submitted a review here.
        </UiText>
        <UiEmptyState
          v-if="yoursEmpty"
          :title="yoursEmptySaid.title"
          :description="yoursEmptySaid.description"
          data-testid="walk-yours-empty"
        />
        <Stack
          v-if="yoursLoading"
          gap="3"
          data-testid="walk-yours-loading"
        >
          <UiText
            size="sm"
            tone="muted"
            role="status"
          >
            Reading what changed since your review…
          </UiText>
          <Card
            v-for="n in 2"
            :key="n"
            pad="3"
            flat
          >
            <Stack gap="2">
              <UiSkeleton
                size="meta"
                width="40%"
              />
              <UiSkeleton width="90%" />
              <UiSkeleton width="70%" />
            </Stack>
          </Card>
        </Stack>
      </template>
      <!-- Every finding skipped: approved on GitHub without them, which is what the section says now. Yours has no findings. -->
      <UiText
        v-if="shippedSaid && view !== 'yours'"
        tone="done"
        data-testid="findings-shipped"
      >
        {{ shippedSaid }}
      </UiText>

      <!-- The threads, their findings and discussions, and the skipped row: as tall as they are, scrolled by the host. -->
      <Box
        v-if="!yoursLoading"
        scroll="none"
        data-testid="findings-scroller"
      >
        <Stack gap="3">
          <template
            v-for="(c, j) in shownItems"
            :key="c.id || j"
          >
            <!-- The walk's staged review: the findings go out together as one review of yours, at the end of the conversation. -->
            <Row
              v-if="walk && j === firstFinding"
              gap="2"
              align="baseline"
              wrap
              data-testid="walk-staged-review"
            >
              <UiText weight="semibold">
                Your review
              </UiText>
              <UiText
                size="sm"
                tone="muted"
              >
                staged, not on GitHub yet
              </UiText>
            </Row>
            <!-- Yours is the quick pass: each card opens on what is new, its code shut and its earlier messages behind a press. -->
            <ThreadCard
              :thread="c"
              :head="headOf(c)"
              :viewer="walk ? viewer : ''"
              :bare="!!c.reviewReply && !c.review"
              :latest="walk && view === 'yours' ? 'new' : false"
              :code-shut="walk && view === 'yours'"
              :pr="prNumber"
              :repo="repo"
              :workspace="workspace"
              :comment-style="styleNow"
              :discussing="open"
              :sessions="talks"
              :collapsed="collapsed"
              :thread-actions="threadActions"
              :code="code"
              :staged="walk"
              :threaded="walk"
              :state="walk && !c.local ? (states[c.id] || null) : null"
              :raised="raised"
              :in-diff="walk && !c.local && !!c.path"
              :selected="walk && walkThread === keyOf(c)"
              :data-ask="`finding-${ c.id }`"
              :data-walk-thread="walk ? keyOf(c) : null"
              @discuss="onDiscuss"
              @session="onSession"
              @marked="(draft) => onDraftMarked(c, draft)"
              @error="$emit('error', $event)"
              @changed="refresh"
              @shot="$emit('shot', $event)"
              @in-diff="$emit('in-diff', c)"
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
                  the one filled button while it is to go; Delete behind ⋯ on a desktop, its own button on a phone.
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
                    <DiscussButton
                      :size="narrow ? 'large' : 'small'"
                      :session="talks[c.id] || ''"
                      :open="!!open[c.id] && !!discussShown[c.id]"
                      data-testid="finding-discuss"
                      @click="pressDiscuss(c)"
                    />
                    <!-- A phone: Delete in sight beside the others (the person, 2026-11-28); a desktop keeps it behind ⋯. -->
                    <UiButton
                      v-if="narrow"
                      size="large"
                      variant="danger"
                      :disabled="busy === c.id"
                      data-testid="finding-delete"
                      @click="deleteFinding(c)"
                    >
                      Delete
                    </UiButton>
                    <UiMenu
                      v-else
                      :items="[{ id: 'delete', label: 'Delete finding', icon: 'icon-delete', danger: true, testid: 'finding-delete' }]"
                      align="left"
                      @select="(id) => id === 'delete' && deleteFinding(c)"
                    >
                      <template #toggle="{ open: menuOpen, toggle }">
                        <UiIconButton
                          icon="icon-actions"
                          size="md"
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
                  :ref="(el) => holdDiscussion(c.id, el)"
                  :pr="prNumber"
                  :repo="repo"
                  :workspace="workspace"
                  :comment="c"
                  :session="talks[c.id] || ''"
                  :collapsed="!!collapsed[c.id]"
                  @session="onSession(c.id, $event)"
                  @shown="(on) => discussionOnScreen(c.id, on)"
                  @close="toggleDiscuss(c)"
                />
              </template>
            </ThreadCard>
          </template>

          <!-- The findings "Ship it without comments" set aside: folded, each one restorable to go through and post. -->
          <UiDisclosure
            v-if="skippedShown.length"
            v-model:open="skippedOpen"
            row
            data-testid="findings-skipped"
          >
            <template #summary>
              Skipped ({{ skippedItems.length }})
            </template>
            <Stack gap="2">
              <Row
                v-for="row in skippedRows"
                :key="row.c.id"
                gap="3"
                align="center"
                :data-walk="walk ? `l:${ row.c.id }` : null"
                data-testid="findings-skipped-item"
              >
                <Box
                  fill
                  min-width="0"
                >
                  <Stack gap="0">
                    <UiText
                      size="sm"
                      weight="medium"
                      truncate
                    >
                      {{ row.where }}
                    </UiText>
                    <UiText
                      size="sm"
                      tone="muted"
                      truncate
                    >
                      {{ row.words }}
                    </UiText>
                  </Stack>
                </Box>
                <UiButton
                  :size="narrow ? 'large' : 'small'"
                  variant="secondary"
                  :disabled="!!busy"
                  :aria-label="`Restore the finding on ${ row.where }`"
                  data-testid="finding-restore"
                  @click="restore([row.c])"
                >
                  Restore
                </UiButton>
              </Row>
              <Row v-if="skippedItems.length > 1">
                <UiButton
                  :size="narrow ? 'large' : 'small'"
                  variant="secondary"
                  :disabled="!!busy"
                  data-testid="findings-restore-all"
                  @click="restore(skippedItems)"
                >
                  Restore all {{ skippedItems.length }}
                </UiButton>
              </Row>
            </Stack>
          </UiDisclosure>

          <!--
            The view's folded threads (Needs you's that need nothing: no reply yet, the person spoke last, resolved, a
            bot's, settled; Yours's of the person's with nothing new): one row after the ones drawn whole, and inside
            it each thread one line, opened in place to the whole thread.
          -->
          <UiDisclosure
            v-if="quietItems.length"
            v-model:open="quietOpen"
            row
            data-testid="walk-quiet"
          >
            <template #summary>
              {{ quietSummary }} · {{ quietOpen ? 'Hide' : 'Show' }}
            </template>
            <Stack gap="1">
              <UiFeedRow
                v-for="q in quietLines"
                :key="q.key"
                :open="!!quietRows[q.key]"
                :icon="q.icon"
                :hue="q.hue"
                :title="q.title"
                :place="q.place"
                :words="q.words"
                :age="q.age"
                :label="[q.title, q.place, q.badge, q.age].filter(Boolean).join(', ')"
                :data-walk-thread="q.key"
                @update:open="(on) => setQuietRow(q.key, on)"
              >
                <template #badges>
                  <UiBadge
                    v-if="q.badge"
                    size="sm"
                    :tone="q.tone || 'muted'"
                  >
                    {{ q.badge }}
                  </UiBadge>
                </template>
                <ThreadCard
                  :thread="q.card"
                  :head="headOf(q.card)"
                  :viewer="viewer"
                  :pr="prNumber"
                  :repo="repo"
                  :workspace="workspace"
                  :comment-style="styleNow"
                  :discussing="open"
                  :sessions="talks"
                  :collapsed="collapsed"
                  :state="states[q.card.id] || null"
                  :raised="raised"
                  :in-diff="!!q.card.path"
                  threaded
                  @discuss="onDiscuss"
                  @session="onSession"
                  @error="$emit('error', $event)"
                  @changed="refresh"
                  @shot="$emit('shot', $event)"
                  @in-diff="$emit('in-diff', q.card)"
                />
              </UiFeedRow>
            </Stack>
          </UiDisclosure>
        </Stack>
      </Box>

    </template>

    <!-- Over the host's footer (offset="bar"), not on it: the footer holds the decision. -->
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
          {{ undoSaid }}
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
