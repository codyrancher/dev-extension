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
 * - each finding with its own Mark good, Edit, Discuss and Delete (behind ⋯ on a desktop, a button of its own on a
 *   phone; it asks first); Mark good shows the next one to go, with Undo;
 * - at the end of the content, above the footer, links to the person's threads on the pull request and to what was
 *   said outside them (`links`, workspace-rail.ts findingsLinks), each pressed through the host (`link`);
 * - in the host sheet's pinned footer (UiModalHead): "Post as" and the verdict, then "Mark N more to post" or
 *   "Post N findings", which asks before it sends anything. Its caret also has "Ship it without comments" (never on
 *   the person's own pull request): an approval with nothing posted, the findings kept as skipped, in a folded
 *   "Skipped (N)" row that restores them. Drafted replies end in "Send N replies" the same way.
 *
 * The host passes the section and its `comments` item (the rail's evidence) and keeps the page and the open
 * discussions with the rest of its page (`page`, `discussing`, `sessions`, and their events): deep links and the
 * person's other devices move them.
 *
 * A host with a decision of its own (the pull request view's header, `decision="host"`) gets no footer: it calls
 * `next()`, `decide(verdict)`, `send(how)`, `markAll()` and `shipWithout()` through a ref, reads `tally` (also emitted as it changes),
 * and J, K and N act only while focus is inside this section. With `heading` the position row leads with it ("4
 * drafted replies · 1 marked good · 3 to go"), and on a phone is two rows that stick together.
 */
import {
  updateComment, deleteComment, amendPrComment, sendReplyDrafts, markReplyDraft, approveWithNothing, DEFAULT_REPO,
} from '../../reviews';
import { readCommentStyle } from '../../comment-style';
import {
  FINDING_VERDICTS, REPLY_SENDS, FINDINGS_SECTIONS, findingsTally, repliesTally, markersOf, markState, nextToGo, uploadsIn, uploadBlocker, postFindings,
  isSkipped, shipWithoutQuestion, shipWithoutComments, shippedLine,
} from '../../review-findings';
import { findingsLinkRows } from '../../rail-links.mjs';
import { SHIP_WITHOUT, ageShort } from '../pr/pr-view.mjs';
import {
  walkBoxes, walkCounts, nextToGoBox, stepBox, spyIndex, walkTarget, quietLine, threadKey,
} from './walk.mjs';
import { attend } from '../../design/attention';
import {
  postEffect, postEffectLine, replySendQuestion, OWN_PR_REASON,
} from '../../review-post.mjs';
import { swipeDirection, isSwipeExcluded } from '../../design/swipe-page.mjs';
import { taskDone } from '../../task-done';
import { NarrowMixin } from '../../design/narrow';
import ask from '../ask';
import ThreadCard from '../pr/ThreadCard.vue';
import CommentDiscussion from '../pr/CommentDiscussion.vue';
import DiscussButton from '../DiscussButton.vue';
import { discussPress } from '../../discussion-button.mjs';
import {
  Box, Divider, Row, Spacer, Stack, StickyBar, UiActionSheet, UiAttentionStrip, UiBadge, UiButton, UiDialog, UiDisclosure, UiFeedRow, UiIconButton,
  UiLinkAction, UiMenu, UiModalHead, UiPager, UiSplitButton, UiText, UiTextarea, UiToast,
} from '../../ui';

/**
 * `?post-preview=marked|own` draws the footer as if every finding were marked good (and, `own`, on the person's own
 * pull request), from this page's own findings and writing nothing: a capture's way to see each way to post.
 */
const POST_PREVIEW = typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('post-preview') || '');

/** A verdict in the words a post's label uses: "Ask for changes", "Ship it with comments", "Comments". */
function verdictWords(id) {
  return id === 'postComments' ? 'Comments' : (FINDING_VERDICTS.find((v) => v.id === id)?.label || '');
}

export default {
  name: 'FindingsSection',

  components: {
    Box, Divider, Row, Spacer, Stack, StickyBar, UiActionSheet, UiAttentionStrip, UiBadge, UiButton, UiDialog, UiDisclosure, UiFeedRow, UiIconButton, UiLinkAction, UiMenu,
    UiModalHead, UiPager, UiSplitButton, UiText, UiTextarea, UiToast, ThreadCard, CommentDiscussion, DiscussButton,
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
    /** The person's own pull request: no "Ship it without comments", since GitHub refuses an approval of your own. */
    own: {
      type:    Boolean,
      default: false,
    },
    /** Your threads and the comments outside them (workspace-rail.ts FindingsLinks); else the item's own `links`. */
    links: {
      type:    Object,
      default: null,
    },
    /**
     * The host's sheet does not scroll (DevModal `fill`, the workspace's Findings sheet): the position row stays at the
     * top, the finding and its discussion scroll in a box of their own, and the links stay at the bottom (the person,
     * 2026-11-28: "Just the comments and code should be scrollable"). Off, the section is as tall as what it holds and
     * its host scrolls it (the pull request view's tracker), the position row sticking and the links at its end.
     */
    pinned: {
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
     * The decision is the host's (`decision="host"`).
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
  },

  /**
   * `posted` is `(notice, task)`: `task` the task-done kind the host tells Next up, 'findings-posted' or, for "Ship it
   * without comments", 'review-submitted'. `link` is `{ section?, focus?, pr }`: a section of the workspace (a host
   * without one goes to `pr`, a focus of the pull request view).
   */
  emits: ['page', 'discuss', 'discuss-finding', 'session', 'changed', 'refresh', 'posted', 'notice', 'error', 'shot', 'tally', 'link', 'walk', 'in-diff'],

  data() {
    return {
      /** Which findings' discussions are on screen (CommentDiscussion `shown`): its Discuss hides those, shows the rest. */
      discussShown: {},
      editingId: 0,
      editDraft: '',
      busy:      0,
      posting:   '',
      sending:   '',
      /** A phone's caret: the ways to post as an action sheet. */
      decideSheet: false,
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

    /** The findings "Ship it without comments" set aside: drawn in their own folded row, never paged through. */
    skippedItems() {
      return this.isFindings || this.walk ? (this.it?.skipped || []).filter(isSkipped) : [];
    },

    /** One line each in the Skipped row: where, and the finding's first words. */
    skippedRows() {
      return this.skippedItems.map((c) => ({ c, where: c.where || 'PR', words: String(c.body || '').replace(/\s+/g, ' ').trim().slice(0, 120) }));
    },

    findings() {
      const t = this.isFindings || this.walk ? findingsTally([...this.counted, ...this.skippedItems]) : null;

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

    /** The footer, while there is something to decide: not once every finding is skipped. */
    footerShown() {
      return !!this.tally && !(this.findings && !this.findings.all);
    },

    /**
     * The links in the sheet's pinned footer, one block with the decision (the person, 2026-11-28: "a cohesive part of
     * the footer, full width"): on its left with the split button on its right, or a phone's row above its button.
     * A host with a decision of its own keeps them at the section's end.
     */
    linksInFoot() {
      return !this.host && this.linkRows.length > 0;
    },

    /** Your threads and Comments (findingsLinkRows); hidden on a phone when hosted in the PR view, where its tab bar is pinned above. */
    linkRows() {
      if (this.host && this.narrow) {
        return [];
      }

      return this.isFindings ? findingsLinkRows(this.links || this.it?.links || null) : [];
    },

    replies() {
      return this.isFindings && !this.walk ? null : repliesTally(this.counted);
    },

    /* ── The walk (`walk`) ── */

    /** One box per thing that needs the person, in the order they are drawn (walk.mjs). */
    boxes() {
      return this.walk ? walkBoxes(this.items, this.skippedItems) : [];
    },

    walkSaid() {
      return walkCounts(this.boxes, this.items);
    },

    /** The thread the current box is in, drawn as the one the person is at. */
    walkThread() {
      return this.boxes[this.walkAt]?.thread || '';
    },

    /** Where the staged review starts: the first finding, under "Your review · staged". */
    firstFinding() {
      return this.walk ? this.items.findIndex((c) => c.local) : -1;
    },

    quietItems() {
      return this.walk ? (this.it?.quiet || []) : [];
    },

    /** "3 threads that need nothing (answered, resolved)". */
    quietSummary() {
      const n = this.quietItems.length;
      const why = [...new Set(this.quietItems.map((c) => ({ answered: 'answered', resolved: 'resolved', bot: 'bots' })[c.walk?.why] || 'settled'))];

      return `${ n } thread${ n === 1 ? '' : 's' } that need${ n === 1 ? 's' : '' } nothing (${ why.join(', ') })`;
    },

    /** Each folded thread's one line, and the look of its kind. */
    quietLines() {
      return this.quietItems.map((c) => {
        const line = quietLine(c);
        const look = c.walk?.why === 'resolved' ? { icon: 'icon-checkmark', hue: 'green' } : c.walk?.why === 'bot' ? { icon: 'icon-quick-action', hue: 'mauve' } : c.review ? { icon: 'icon-show', hue: 'green' } : { icon: 'icon-comment', hue: 'blue' };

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

    /**
     * The position row: always under a heading, else the pager with more than one. No "n marked good · n to go"
     * beside it (the person, 2026-12-01): the boxes already say which are done.
     */
    positioned() {
      return !!this.heading || this.paged;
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

    /** The stage's own verdict (the rail's Actions row), else asking for changes; comments on the person's own PR. */
    verdictNow() {
      if (this.ownPr) {
        return 'postComments';
      }

      return FINDING_VERDICTS.some((v) => v.id === this.verdict) ? this.verdict : FINDING_VERDICTS[0].id;
    },

    /** The ways to post offered: all three, or on the person's own pull request only comments (R27). */
    verdicts() {
      return this.ownPr ? FINDING_VERDICTS.filter((v) => v.id === 'postComments') : FINDING_VERDICTS;
    },

    /** What the face records on GitHub, before it is pressed: the footer's effect line (R27). */
    effectLine() {
      const t = this.findings;

      if (!t?.ready || this.replies?.ready) {
        return this.ownPr && t?.all ? OWN_PR_REASON : '';
      }
      const effect = postEffectLine(this.verdictNow, t.all, this.prNumber);

      return this.ownPr ? `${ OWN_PR_REASON } ${ effect }` : effect;
    },

    /** The footer's face: on to the next one to go, or post them all with the stage's verdict. */
    decideFace() {
      const t = this.findings;

      if (t?.ready) {
        return { id: `post:${ this.verdictNow }`, label: `Post ${ t.all } finding${ t.all === 1 ? '' : 's' } · ${ verdictWords(this.verdictNow) }` };
      }

      return { id: 'next', label: this.decisionLabel };
    },

    /**
     * Its caret: the three ways to post, each waiting on the rest while any is to go; then the other two. Then "Ship it
     * without comments" at any time, unless the pull request is the person's own.
     */
    decideMenu() {
      const t = this.findings;

      if (!t || !t.all) {
        return [];
      }
      const ship = this.ownPr ? [] : [{ id: 'ship-divider', divider: true }, { ...SHIP_WITHOUT, description: postEffect('ship', t.all) }];

      if (!t.ready) {
        const left = t.all - t.good;

        return [...this.verdicts.map((v) => ({
          id: `post:${ v.id }`, label: `Post as ${ v.id === 'postComments' ? 'comments' : v.label }`, disabled: true, what: `Mark the other ${ left } good first`, description: postEffect(v.id, t.all),
        })), ...ship];
      }

      return [...this.verdicts.filter((v) => v.id !== this.verdictNow).map((v) => ({
        id: `post:${ v.id }`, label: `Post ${ t.all } finding${ t.all === 1 ? '' : 's' } · ${ verdictWords(v.id) }`, description: postEffect(v.id, t.all),
      })), ...ship];
    },

    /** The phone's sheet of the caret's rows: a waiting row says what it waits on, a divider stays one. */
    decideSheetRows() {
      return this.decideMenu.map((row) => (row.divider ? { id: row.id, divider: true } : {
        id: row.id, label: row.disabled ? `${ row.label } (${ row.what })` : row.label, disabled: row.disabled, description: row.description,
      }));
    },

    /** "Marked good", "Marked 3 good" or "Restored 2", over Undo. */
    undoSaid() {
      const u = this.undo;

      if (u?.restored) {
        return `Restored ${ u.restored.length }`;
      }

      return u?.list && u.list.length > 1 ? `Marked ${ u.list.length } good` : 'Marked good';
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
    if (this.walk) {
      this.$nextTick(() => this.spyStart());
    }
  },

  beforeUnmount() {
    if (this.onKeys) {
      document.removeEventListener('keydown', this.onKeys);
    }
    this.spyBox?.removeEventListener('scroll', this.onSpy);
    this.spyResize?.disconnect();
    clearTimeout(this.landingTimer);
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
      if (this.walk) {
        const box = nextToGoBox(this.boxes, this.walkAt);

        return box >= 0 ? this.goBox(box) : false;
      }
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
      const card = (this.walk ? this.walkEl(this.boxes[this.walkAt]) : null) || this.$el?.querySelector?.('[data-pr-tracker-item]') || this.$el;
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

    /** The host's "Go through": the box in view when it is still to go, else the next one that is; false with none. */
    toGo() {
      const box = this.boxes[this.walkAt]?.state === 'todo' ? this.walkAt : nextToGoBox(this.boxes, this.walkAt);

      return box >= 0 ? this.goBox(box) : false;
    },

    /**
     * Land on what a key names (walk.mjs walkTarget): a finding, a drafted reply, a thread or a review; false when the
     * walk does not hold it. A folded thread is opened first.
     */
    land(key, said = '') {
      const threads = [...this.items.map((c) => this.keyOf(c)), ...this.quietItems.map((c) => threadKey(c)), ...this.skippedItems.map((c) => `l:${ c.id }`)];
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
        this.undo = { c, at: this.at };
        if (this.paged || this.walk) {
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
      if (!this.walk) {
        this.go(was.at);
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
      // In the walk each drafted reply has a box of its own: on to the next one still to go.
      if (markState(c) === 'good' || this.walk) {
        if (this.paged || this.walk) {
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

    /** The host's "Go through": the next one to go after the one shown, going round, its Mark good focused; false with none. */
    next() {
      return this.toNextToGo() !== false;
    },

    /**
     * The footer's press: on to the next one to go, or (`post:<verdict>`) post them all, after asking. A host calls
     * it with the verdict's id alone (`decide('requestChanges')`).
     */
    decide(id = '') {
      const post = /^post:(.+)$/.exec(String(id || ''));

      if (id === SHIP_WITHOUT.id) {
        this.shipWithout();

        return;
      }
      if (!this.tally?.ready) {
        this.toNextToGo();

        return;
      }
      if (this.findings) {
        this.confirmPost(post ? post[1] : FINDING_VERDICTS.some((v) => v.id === id) ? id : this.verdictNow);
      } else {
        this.send('send');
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
      // What appears on GitHub and that it carries no verdict: a reply send is always a review that comments.
      const question = replySendQuestion(how, t.all, this.prNumber);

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
        // The effect line as the message (signoff 4): what GitHub records, before the one press that cannot be undone.
        message:      `${ postEffectLine(verdict, n, this.prNumber) } There's no unposting.`,
        confirmLabel: words,
      })) {
        return;
      }
      await this.post(verdict);
    },

    async post(verdict) {
      const event = FINDING_VERDICTS.find((v) => v.id === verdict)?.event;

      if (this.posting || !event || !this.prNumber || POST_PREVIEW) {
        return;
      }
      this.posting = verdict;
      try {
        this.$emit('posted', await postFindings(this.prNumber, this.repo, event), 'findings-posted');
        // (The rail says so to Next up on `posted`, with the Actions row's own posting.)
      } catch (e) {
        this.$emit('error', e?.message || String(e));
      } finally {
        this.posting = '';
      }
    },

    /**
     * "Ship it without comments": after asking, an approval on GitHub with no comments and no body
     * (reviews.ts approveWithNothing, which leaves the findings alone), then every finding still in play marked
     * skipped, one write each, kept here to restore and post later. The footer's caret and the pull request view's
     * (through its ref) both run this. Nothing on the person's own pull request, whose approval GitHub refuses.
     */
    async shipWithout() {
      if (this.own || this.shipping || this.posting || !this.prNumber || !(this.isFindings || this.walk)) {
        return;
      }
      const live = this.items.filter((c) => c.local && !c.answered && !isSkipped(c));

      if (!await this.askQuestion(shipWithoutQuestion(this.prNumber, live.length))) {
        return;
      }
      this.shipping = true;
      try {
        const { notice } = await shipWithoutComments(this.prNumber, this.repo, live, {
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
        this.undo = { restored: list.slice(0, done), at: this.at };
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
    :fill="pinned"
    data-testid="findings-section"
    :data-section="sec ? sec.id : null"
    @keydown="onOwnKeys"
  >
    <template v-if="it">
      <!--
        The walk's strip: every box in sight, a summary line over them, ‹ and › at its end; the host's sticky bar
        carries its condensed form once this has scrolled away.
      -->
      <UiAttentionStrip
        v-if="walk && boxes.length"
        ref="grid"
        :items="boxes"
        :current="walkAt"
        :summary="walkSaid.summary"
        label="What needs you on this pull request"
        data-walk-grid
        @go="(i) => goBox(i)"
      />
      <!--
        Where you are: at the top of the sheet's scroller while a long finding or its discussion scrolls. Under a
        heading: the heading first, then 20, then the boxes, on a raised box's ground and padded 10 a
        side; on a phone the heading's line, then the boxes on a row of their own, stuck together.
      -->
      <StickyBar
        v-if="positioned && !(host && narrow && !paged && !shippedSaid)"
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
          </Row>
        </Box>
      </StickyBar>

      <!-- Every finding skipped: approved on GitHub without them, which is what the section says now. -->
      <UiText
        v-if="shippedSaid"
        tone="done"
        data-testid="findings-shipped"
      >
        {{ shippedSaid }}
      </UiText>

      <!--
        The finding, its discussion and the skipped row: in a sheet that does not scroll (`pinned`), the one scroller,
        which a landing or a highlight scrolls (design/attention.ts scrollerOf); else as tall as they are.
      -->
      <Box
        :scroll="pinned ? 'y' : 'none'"
        :fill="pinned"
        data-testid="findings-scroller"
      >
        <Stack gap="3">
          <template
            v-for="(c, j) in shown"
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
            <ThreadCard
              :thread="c"
              :bare="!!c.reviewReply && !c.review"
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
              :data-pr-tracker-item="!walk && (paged || j === at) ? '' : null"
              :data-walk-thread="walk ? keyOf(c) : null"
              @discuss="onDiscuss"
              @session="onSession"
              @marked="(draft) => onDraftMarked(c, draft)"
              @error="$emit('error', $event)"
              @changed="refresh"
              @shot="$emit('shot', $event)"
              @in-diff="$emit('in-diff', c)"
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
            v-if="skippedItems.length"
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
            The walk's threads that need nothing (resolved, answered, a bot's, settled): one folded row after the ones
            that need the person, and inside it each thread one line, opened in place to the whole thread.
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
                    :tone="q.badge === 'resolved' ? 'done' : 'muted'"
                  >
                    {{ q.badge }}
                  </UiBadge>
                </template>
                <ThreadCard
                  :thread="q.card"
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

      <!--
        Your threads, with what came back in them, and what was said outside them since the person's review, drawn as
        the workspace's own links are (UiLinkAction, a pill after each, its title the name and tooltip). In the
        workspace's sheet they are in its pinned footer with the decision (linksInFoot); a host with a decision of its
        own (the pull request view's tracker) has them as the section's last row, under a divider, inside its box.
      -->
      <template v-if="linkRows.length && !linksInFoot">
        <Divider />
        <Box :pad-inline="heading ? 4 : null">
          <Row
            gap="4"
            row-gap="0"
            align="center"
            wrap
            role="group"
            aria-label="On this pull request"
            data-testid="findings-links"
          >
            <UiLinkAction
              v-for="row in linkRows"
              :key="row.id"
              :badge="row.badge"
              :badge-tone="row.tone"
              :title="row.name"
              :aria-label="row.name"
              :data-testid="`findings-link-${ row.id }`"
              @click="$emit('link', row.target)"
            >
              {{ row.label }}
            </UiLinkAction>
          </Row>
        </Box>
      </template>
    </template>

    <!--
      The decision, in the host sheet's pinned footer, as one split button at its right (the person, 2026-11-27):
      while findings are to go, "Mark N more to post" goes to the next, its caret the three ways to post, each
      waiting on the rest; once none are, "Post N findings · <verdict>" with the stage's verdict, the other two in its
      caret. Every post asks first. Drafted replies end in "Send N replies" the same way.
    -->
    <!-- A host with a decision of its own (decision="host") draws it; this section claims no footer then. -->
    <template v-if="!host">
      <UiModalHead :footer="footerShown || linksInFoot">
        <template #footer>
          <Row
            gap="4"
            row-gap="3"
            align="center"
            justify="end"
            fill
            wrap
            data-testid="findings-foot"
          >
            <!-- The links on the footer's left and the decision on its right; on a phone, their row above it. -->
            <Box
              v-if="linksInFoot"
              :fill="!narrow"
              :min-width="narrow ? '100%' : ''"
            >
              <Row
                gap="4"
                row-gap="0"
                align="center"
                wrap
                role="group"
                aria-label="On this pull request"
                data-testid="findings-links"
              >
                <UiLinkAction
                  v-for="row in linkRows"
                  :key="row.id"
                  :badge="row.badge"
                  :badge-tone="row.tone"
                  :title="row.name"
                  :aria-label="row.name"
                  :data-testid="`findings-link-${ row.id }`"
                  @click="$emit('link', row.target)"
                >
                  {{ row.label }}
                </UiLinkAction>
              </Row>
            </Box>
            <!-- What the face records on GitHub, before it is pressed (R27); on the person's own PR, why only comments. -->
            <UiText
              v-if="footerShown && effectLine"
              size="sm"
              tone="muted"
              data-testid="findings-effect"
            >
              {{ effectLine }}
            </UiText>
            <UiSplitButton
              v-if="footerShown && replies && replies.ready"
              ref="decide"
              :options="replySends"
              value="send"
              :label="decisionLabel"
              :busy="!!sending"
              :block="narrow"
              variant="primary"
              testid="dev-replies-send"
              @pick="send"
            >
              {{ sending ? 'Sending…' : decisionLabel }}
            </UiSplitButton>
            <UiSplitButton
              v-else-if="footerShown"
              ref="decide"
              :options="[decideFace]"
              :value="decideFace.id"
              :menu="decideMenu"
              :label="decideFace.label"
              :busy="!!posting || shipping"
              :block="narrow"
              :more-sheet="narrow"
              :more-label="`Ways to post the ${ findings ? findings.all : '' } findings`"
              :variant="tally && tally.ready ? 'primary' : 'secondary'"
              testid="findings-decide"
              @pick="decide"
              @more="decideSheet = true"
            >
              {{ posting ? 'Posting…' : shipping ? 'Approving…' : decideFace.label }}
            </UiSplitButton>
          </Row>
        </template>
      </UiModalHead>
    </template>

    <UiActionSheet
      v-if="decideSheet && decideMenu.length"
      :title="decideFace.label"
      :description="tally && tally.ready ? 'One review on GitHub. There\'s no unposting.' : `Mark the other ${ tally ? tally.all - tally.good : 0 } good first.`"
      :items="decideSheetRows"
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
