<script>
// Next up: everything waiting on the person, in the order they asked for (the PM's spec, Order v2 and its
// addenda, 2026-11-27): issue and review work first, in five groups, and everything else (the drawer, the
// live build, Dev's own repositories) last, visible but never above them. next-up.mjs decides the items,
// their groups and their order; this draws them and runs what is pressed.
//
// Nothing here leaves My Work. A row's title opens its decision source over the page (NextUpSource), a
// decision opens that source with its control inside, a start starts in one press behind the setup gate,
// and only the caret's last item, "Go to the workspace page", navigates. Nothing writes, starts, sends or
// marks without a press (home/next-up-run.ts): opening, refreshing and reading only read.
import { defineAsyncComponent } from 'vue';
import {
  Box, Grid, Row, Spacer, Stack, StickyBar, UiActionSheet, UiBadge, UiButton, UiChip, UiDecisionStack, UiEmptyState, UiHeading, UiIconButton, UiImage, UiItemCard, UiMenu, UiList, UiSkeleton, UiSplitButton, UiText,
} from '../../../ui';
import { paneCommand } from '../../../conversations';
import {
  agentItems, workspaceItems, mineItems, reviewingItems, otherItems, dependabotItems, jiraItems, nextUp, nextUpRowActions, sourceOf, isAgent, plainLine, factsOf, visibleCount, groupOf, prepLineOf, cardSecondary, CONFIRM_IN_CARD,
  cardContent, cardResolve, cardOnlySecondary, visibleDrafts, CARD_DRAFTS, CARD_CHECKS, CARD_PEOPLE_NARROW, PRESELECT_TOP_REVIEWER, orderSettled, ORDER_HOLD_MS,
} from '../../../next-up.mjs';
import { TRIAGE_ACTIONS, actionForBug } from '../../../jira';
import {
  home, homeRepo, dependabotOf, readDependabot, workspaceOf, prWork, refreshHome,
} from '../../../home/home-data';
import {
  nextUpData, watchNextUp, readContext, followJira, focusChanged, statusesChanged,
} from '../../../home/next-up-data';
import { duty, watchDuty } from '../../../home/interrupt-duty';
import {
  startNextUp, markNextUp, unsnoozeNextUp, undoDoneNextUp, decideNextUp, markDraftsNextUp, fixStuckNextUp,
} from '../../../home/next-up-run';
import { listenForPresses, pressNow } from '../../../home/next-up-presses';
import { workspaceRoute } from '../../../home/run-action';
import { NarrowMixin } from '../../../design/narrow';

const NextUpSource = defineAsyncComponent(() => import('../next-up/NextUpSource.vue'));
const NextUpCardBody = defineAsyncComponent(() => import('../next-up/NextUpCardBody.vue'));

/** How long an outcome row stays before the space it keeps collapses, and how long the collapse takes (resolve-in-card.md §2). */
const OUTCOME_MS = 6000;
const COLLAPSE_MS = 200;
// Loaded on the first press that opens an answer in a card: none is fetched while nobody is asking (AC33).
const InlineChat = defineAsyncComponent(() => import('../../focus/InlineChat.vue'));

/** The state line's color, by task (the designer's §3.3): most of the list is attention, the rest stands out. */
const TONES = {
  'agent-plan': 'asking', 'agent-permission': 'asking', 'agent-question': 'asking', 'agent-stuck': 'error', 'pr-red': 'error', conflicts: 'error', merge: 'done', 'review-post': 'done', 'reviewing-open': 'waiting',
};

/**
 * Whether the first card's button is the page's one filled button (cards-grid.md §5). One flag: the
 * coordinator is still confirming it with the person.
 */
const HERO_FILLED = true;

/** Rows shown per group before "Show all N" (the spec's section 4): group 1 always all. */
const LIMITS = { wide: { agents: Infinity, other: 3, rest: 5 }, narrow: { agents: Infinity, other: 2, rest: 3 } };
/** How long the list holds still while focus is in it, before an update moves it anyway. */
const HOLD_MS = 10_000;

const ago = (when) => {
  const ms = Date.now() - (Date.parse(when || '') || Date.now());
  const min = Math.round(ms / 60_000);

  if (min < 1) {
    return 'just now';
  }
  if (min < 60) {
    return `${ min } min`;
  }
  const h = Math.round(min / 60);

  return h < 48 ? `${ h } h` : `${ Math.round(h / 24) } d`;
};

export default {
  name: 'HomeNextUpWidget',

  mixins: [NarrowMixin],

  components: {
    Box, Grid, Row, Spacer, Stack, StickyBar, UiActionSheet, UiBadge, UiButton, UiChip, UiDecisionStack, UiEmptyState, UiHeading, UiIconButton, UiImage, UiItemCard, UiMenu, UiList, UiSkeleton, UiSplitButton, UiText, NextUpSource, NextUpCardBody, InlineChat,
  },

  props: {
    widget: {
      type:     Object,
      required: true,
    },
  },

  data() {
    return {
      data: nextUpData, duty, home,
      /** A stopped agent's quick replies: they fill the box, only Send sends (AC14). */
      QUICK_REPLIES: [{ label: 'Continue', prompt: 'Continue.' }, { label: 'What is left?', prompt: 'What is left to do, in a line or two?' }],
      /** What was done or started this visit, by key: done rows leave at once, started rows say so. */
      cleared: {}, started: {}, busy: '',
      /** The one card whose answer is open (at most one InlineChat, AC32): opened by its press only (A1). */
      expanded: '',
      /** Cards just resolved, each its outcome row a few seconds: `{ label, undo, open, gone }` by key. */
      resolved: {},
      // Resolve in the card (resolve-in-card.md §3): what this visit chose or marked on a card, by key.
      /** Drafted replies marked or unmarked here, `{ [draftId]: status }`, over what was read until it catches up. */
      marks: {},
      /** The reviewer chips chosen, by login (untouched: the top suggestion, PRESELECT_TOP_REVIEWER). */
      picked: {},
      /** Cards whose drafts all show ("N more" pressed). */
      moreDrafts: {},
      /** A card's own note after a step that leaves it in place ("2 marked good · Undo"). */
      noted: {},
      /** The draft whose ✓ is saving, by card key. */
      marking: {},
      // The order right from first paint (criterion 137): the list is drawn once what ranks it has landed.
      /** Whether the list has been drawn (latched: after that only the 6-second outcome rule moves a card). */
      drawn: false,
      /** The hold's end: past ORDER_HOLD_MS the list is drawn whatever is still on its way. */
      orderWaited: false,
      /** Cards asking for the second press of an irreversible decision, by key: the decision. */
      confirming: {},
      /** How many cards one row of the grid holds at this width (280px minimum, 10px gap; three on a phone). */
      perRow: 0,
      HERO_FILLED,
      /** The card whose caret sheet is open on a phone, and the caret to give focus back to. */
      sheetFor: null, sheetFrom: null,

      /** Groups shown whole, and groups whose snoozed rows are shown. */
      whole: {}, snoozedOpen: {},
      /** The list as it was when focus went into it, held still (criterion 29). */
      frozen: null, frozenAt: 0,
      /** What the live regions say: a new agent asking, and "N new" per group. */
      said: '', heard: {},
      open: null, scrollWas: null,
      errors: {},
    };
  },

  mounted() {
    this.measure = () => {
      const width = this.$el?.getBoundingClientRect?.().width || 0;

      // The grid's columns at this width: 280px minimum and a 10px gap (UiList grid), one on a phone.
      this.perRow = this.narrow ? 1 : Math.min(3, Math.max(1, Math.floor((width + 10) / (280 + 10))));
    };
    this.measure();
    // Only what is drawn waits on this timer; nothing reads or writes because of it.
    this.orderTimer = setTimeout(() => {
      this.orderWaited = true;
    }, ORDER_HOLD_MS);
    this.sizer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.measure());
    this.sizer?.observe(this.$el);
    listenForPresses();
    this.stops = [watchNextUp(), watchDuty()];
    if (!dependabotOf(homeRepo()).loaded) {
      readDependabot(homeRepo());
    }
  },

  beforeUnmount() {
    this.sizer?.disconnect();
    this.stops?.forEach((stop) => stop());
    followJira(false);
    clearTimeout(this.holdTimer);
    clearTimeout(this.orderTimer);
  },

  computed: {
    config() {
      return this.widget.config || {};
    },

    work() {
      return home.queue.work || {
        reviewing: [], mine: [], issues: [], assignedPrs: [], unassigned: [],
      };
    },

    scope() {
      const focus = this.data.focus || {};

      return this.config.useFocusScope === false ? { repos: this.config.repos || [], without: this.config.without || [] } : { repos: focus.repos || [], without: focus.without || [] };
    },

    /** Every item every source gives, before order, scope, Done and Snooze (next-up.mjs). */
    items() {
      const statuses = this.data.statuses;
      const context = this.data.context;
      const dependabot = dependabotOf(homeRepo());
      const workspaceOfPr = (pr) => workspaceOf(prWork(pr).context, pr.repo);

      return [
        ...agentItems(this.data.conversations, { statuses, workspaces: home.workspaces }),
        ...workspaceItems({
          statuses, workspaces: home.workspaces, conversations: this.data.conversations, context,
        }),
        ...mineItems(this.work.mine, { workspaceOf: workspaceOfPr, context }),
        ...reviewingItems(this.work.reviewing, this.work.assignedPrs),
        ...otherItems({
          issues: this.work.issues, hasWorkspace: (issue) => !!workspaceOf({ issue: issue.number }, issue.repo), tasks: this.data.focus?.tasks || [], unassigned: this.work.unassigned, poolRepo: homeRepo(),
        }),
        ...dependabotItems({
          groups: dependabot.groups, prs: dependabot.prs, reviews: home.botReviews, repo: homeRepo(),
        }),
        ...jiraItems(home.jira.queue, { triageOf: (bug, cat) => TRIAGE_ACTIONS[actionForBug(bug, cat)]?.label || '', interruptDuty: this.duty.on }),
      ];
    },

    listed() {
      const focus = home.prefs?.focus || {};

      return nextUp(this.items, {
        ...this.scope, hideRules: this.config.hideRules || [], snoozed: focus.snoozed || {}, done: focus.done || {}, interruptDuty: this.duty.on,
      });
    },

    /** The groups as drawn: less what was done this visit, held still while focus is in the list. */
    live() {
      return this.listed.groups.map((group) => ({
        ...group,
        items: group.items.filter((item) => !this.cleared[item.key] || this.cleared[item.key].stamp !== this.stampOf(item)),
      }));
    },

    groups() {
      return this.frozen || this.live;
    },

    flat() {
      return this.groups.flatMap((g) => g.items);
    },

    /** The first two rows and every waiting agent (next-up.mjs visibleCount), or all once asked for. */
    visible() {
      // The first six (two rows' worth at three across) and every waiting agent, in the rank's order.
      const shown = this.whole.all ? [...this.flat] : this.flat.slice(0, visibleCount(this.flat, 3));

      // A card just resolved stays where it was a moment ("Sent", "Done · Undo"), even once the data drops it.
      for (const { item, index } of Object.values(this.resolved)) {
        if (item && !shown.some((one) => one.key === item.key)) {
          shown.splice(Math.min(index, shown.length), 0, item);
        }
      }

      return shown;
    },

    allSnoozed() {
      return this.listed.groups.flatMap((g) => g.snoozed);
    },

    /** How many arrived while focus held the list still. */
    newCount() {
      if (!this.frozen) {
        return 0;
      }
      const held = new Set(this.frozen.flatMap((g) => g.items).map((i) => i.key));

      return this.live.flatMap((g) => g.items).filter((i) => !held.has(i.key)).length;
    },

    hero() {
      return this.flat[0] || null;
    },

    loading() {
      return (!home.queue.work && !this.data.heard) || !this.drawn;
    },

    /** Whether what ranks the list has landed (next-up.mjs orderSettled): until then, skeletons. */
    orderReady() {
      return orderSettled({
        workspacesLoaded: home.workspacesLoaded,
        names:            home.workspaces.map((w) => w.name),
        readFor:          this.data.statusesFor,
        docHeard:         this.data.statusesDoc,
        onShow:           this.onShow.slice(0, 8),
        context:          this.data.context,
        timedOut:         this.orderWaited,
      });
    },

    limits() {
      return this.narrow ? LIMITS.narrow : LIMITS.wide;
    },

    /** The rows on show, whose PRs are read for their drafts, findings and CI verdict (at most 8, next-up-data.ts). */
    onShow() {
      return this.visible.filter((item) => item.number && item.repo).map((item) => ({
        subject: item.subject,
        repo:    item.repo,
        number:  item.number,
        need:    [
          ...(['fix-feedback', 'changes-requested', 'reply-drafts'].includes(item.task) || item.chips?.includes('Changes requested') ? ['drafts'] : []),
          ...(['fix-feedback', 'changes-requested'].includes(item.task) ? ['threads'] : []),
          ...(['review-findings', 'review-post'].includes(item.task) ? ['findings'] : []),
          ...(item.task === 'pr-red' ? ['ci'] : []),
          ...(item.task === 'merge' || (item.task === 'dependabot' && item.data?.kind === 'cleared') ? ['approvals'] : []),
          // Resolve in the card: what a re-review, a re-request and a reviewer pick show.
          ...(item.task === 'review-response' ? ['since'] : []),
          ...(item.task === 'rerequest' ? ['reviews'] : []),
          ...(item.task === 'needs-reviewers' ? ['reviewers'] : []),
        ],
        author: this.prOf(item)?.author || '',
      })).filter((r) => r.need.length);
    },

    /**
     * Each card on show's derived state, worked out once per change rather than per binding (resolve-in-card.md
     * §2: the outcome row within 300ms of the write, with a hundred cards on the page): its prep line, what
     * it shows to resolve it, how many drafts show, the chips chosen, and its own decision and primary.
     */
    cardStates() {
      const out = {};

      for (const item of this.visible) {
        const it = this.withPr(item);
        const ctx = this.data.context[item.subject] || {};
        const marks = this.marks[item.key] || {};
        // This visit's marks over what was read, for the prep line's "M marked good" too.
        const marked = ctx.drafts && Object.keys(marks).length ? { ...ctx, drafts: ctx.drafts.map((d) => (marks[d.id] ? { ...d, status: marks[d.id] } : d)) } : ctx;
        const full = cardContent(it, ctx, { mine: this.work.mine || [], marks });
        // A phone keeps a card inside 260 at rest: one draft at a time, one failing check, two chips.
        const advance = this.narrow && !this.moreDrafts[item.key];
        const content = full && this.narrow ? { ...full, checks: full.checks?.slice(0, CARD_CHECKS.narrow), people: full.people?.slice(0, CARD_PEOPLE_NARROW) } : full;
        const shown = this.moreDrafts[item.key] ? CARD_DRAFTS.expanded : (this.narrow ? CARD_DRAFTS.narrow : CARD_DRAFTS.wide);
        const drafts = content?.drafts ? visibleDrafts(content.drafts, shown, advance) : [];
        const top = content?.people?.[0]?.login;
        const picked = this.picked[item.key] || (PRESELECT_TOP_REVIEWER && top ? [top] : []);
        const decision = cardResolve(it, ctx, {
          content, picked, shown, advance,
        });
        const primary = !this.started[item.key] && decision
          ? { id: decision.id, label: decision.label, external: !!decision.external, disabled: !!decision.disabled }
          : this.actionsOf(item).primary;

        out[item.key] = {
          prep:    prepLineOf(it, marked),
          content,
          shown,
          picked,
          decision,
          primary,
          drafts,
          // Drafts behind "N more" (none on a phone, which steps through them), and where a phone's one stands.
          hidden:  advance ? 0 : Math.max(0, (content?.drafts || []).length - drafts.length),
          place:   advance && (content?.drafts || []).length > 1 ? `${ (content.drafts.indexOf(drafts[0]) + 1) } of ${ content.drafts.length }` : '',
        };
      }

      return out;
    },

    /** A new agent asking, said once (criterion 36). */
    asking() {
      return this.listed.items.filter((item) => isAgent(item) && ['agent-plan', 'agent-permission', 'agent-question'].includes(item.task));
    },

    workspaceNames() {
      return home.workspaces.map((w) => w.name).join('\n');
    },

    /** Why the GitHub half is missing, when it is: then a short list is not a finished one. */
    queueMissing() {
      return !home.queue.work && ['unavailable', 'setup'].includes(home.queue.standing?.state) ? home.queue.standing.note : '';
    },

    /** What is running, for the empty list. */
    runningNow() {
      const n = this.data.conversations.filter((c) => c.state === 'working').length;

      return n ? `${ n } agent${ n === 1 ? ' is' : 's are' } working.` : 'No agent is working either.';
    },

    /** "GitHub as of 2 min ago". */
    githubAge() {
      const at = home.queue.checkedAt || home.queue.standing?.checkedAt;

      return at ? `GitHub as of ${ ago(new Date(at).toISOString()) }${ ago(new Date(at).toISOString()) === 'just now' ? '' : ' ago' }` : '';
    },
  },

  watch: {
    'listed.items': {
      immediate: true,
      handler(items) {
        home.counts = { ...home.counts, [this.widget.id]: items.length };
      },
    },

    orderReady: {
      immediate: true,
      handler(ready) {
        if (ready) {
          this.drawn = true;
        }
      },
    },

    'duty.on': {
      immediate: true,
      handler(on) {
        followJira(on);
      },
    },

    'home.prefs.focus': {
      deep: true,
      handler() {
        focusChanged();
      },
    },

    workspaceNames() {
      statusesChanged();
    },

    onShow: {
      immediate: true,
      handler(rows) {
        if (rows.length) {
          readContext(rows);
        }
      },
    },

    asking(now, before) {
      const was = new Set((before || []).map((i) => i.key));
      const fresh = now.find((i) => !was.has(i.key) && !this.heard[i.key]);

      if (fresh && before) {
        this.heard = { ...this.heard, [fresh.key]: true };
        this.said = `${ fresh.workspace || 'A drawer conversation' } is asking: ${ fresh.needs }.`;
      }
    },
  },

  methods: {
    ago,
    plainLine,

    /** The state line: what the card needs, or that it started, or that an agent outside issue work asks. */
    stateOf(item, group) {
      if (this.started[item.key]) {
        return `Started in ${ this.started[item.key].workspace } · working`;
      }

      return group.id === 'other' && this.isAsking(item) ? `Asking · ${ item.needs }` : item.needs;
    },

    /**
     * The one short line under the meta line, as plain text (the person: too much text per card, 2026-11-27):
     * what an agent said or asked; on a desktop, why it is here for everything else. A phone keeps the why
     * in the caret's sheet.
     */
    excerptOf(item) {
      // Agent rows only, at every width (desktop.md §2.3): the why is in the caret and the source, not at rest.
      return isAgent(item) ? plainLine(item.data?.said || item.data?.question?.header || '') : '';
    },

    /** Reviewers answered: the first unanswered thread's first line, which opens the PR at that thread (AC17). */
    threadOf(item) {
      if (!['fix-feedback', 'changes-requested'].includes(item.task)) {
        return null;
      }
      const threads = (this.data.context[item.subject]?.threads || []).filter((t) => !t.resolved);

      return threads.length ? { id: threads[0].id, line: plainLine(threads[0].body || threads[0].preview || '').slice(0, 120), more: threads.length - 1 } : null;
    },

    openThread(item, thread) {
      this.openSource(item, { ...sourceOf(item), view: 'pr', focus: `t:${ thread.id }` });
    },

    collapse(item) {
      this.expanded = '';
      this.focusAfter(item, false);
    },

    /** Inside an open answer: arrows move between its options, Escape closes it (AC35). */
    onListKey(event) {
      const card = event.target?.closest?.('[data-next-up-key]');

      if (!card || card.dataset.nextUpKey !== this.expanded) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        this.collapse({ key: this.expanded });

        return;
      }
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) {
        return;
      }
      const options = [...card.querySelectorAll('[data-testid="chat-dialog-option"]')];
      const at = options.indexOf(event.target.closest('[data-testid="chat-dialog-option"]'));

      if (options.length && at >= 0) {
        event.preventDefault();
        options[(at + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length].focus();
      }
    },

    /** Retry the GitHub read: one press, the page's own refresh. */
    async retry() {
      this.busy = 'retry';
      await refreshHome(true).catch(() => {});
      this.busy = '';
    },

    // ── The caret's sheet on a phone ──

    openSheet(item, caret) {
      this.sheetFor = item;
      this.sheetFrom = caret || null;
    },

    sheetItems(item) {
      const { menu } = this.actionsOf(item);
      const snoozes = menu.filter((m) => String(m.id).startsWith('snooze'));
      const rest = menu.filter((m) => !String(m.id).startsWith('snooze'));

      return [
        ...(snoozes.length ? [{ id: 'snooze', label: 'Snooze…', icon: 'icon-pause', children: snoozes.map((m) => ({ id: `m${ menu.indexOf(m) }`, label: m.label.replace(/^Snooze /, '') })) }] : []),
        ...rest.map((m) => ({ id: `m${ menu.indexOf(m) }`, label: m.label, icon: m.external ? 'icon-external-link' : '' })),
      ];
    },

    sheetPick(id) {
      const item = this.sheetFor;

      this.closeSheet();
      if (item) {
        this.pick(item, id);
      }
    },

    closeSheet() {
      const back = this.sheetFrom;

      this.sheetFor = null;
      this.sheetFrom = null;
      this.$nextTick(() => back?.focus?.());
    },

    toneOf(item) {
      return this.started[item.key] ? 'working' : (TONES[item.task] || 'attention');
    },

    isAgentItem(item) {
      return isAgent(item);
    },

    isAsking(item) {
      return ['agent-plan', 'agent-permission', 'agent-question'].includes(item.task);
    },

    /** A card's title: the subject in the person's words, its number moved to the context line (§3.3). */
    cardTitle(item) {
      return String(item.title || '').replace(/^#\d+\s+/, '') || item.title;
    },

    /** The facts after state and age: `#n`, the workspace, a review's author, a repository not the default (next-up.mjs). */
    contextOf(item) {
      return factsOf(item);
    },

    commandOf(item) {
      return item.workspace ? paneCommand(item.workspace, item.conversation) : null;
    },

    /** The open answer's first option, or its box, once the chat has drawn it. */
    focusOption(key, tries = 0) {
      setTimeout(() => {
        const card = this.$el?.querySelector?.(`[data-next-up-key="${ CSS.escape(key) }"]`);
        const target = card?.querySelector('[data-testid="chat-dialog-option"], [data-testid="chat-bar-input"] textarea');

        if (target) {
          target.focus();
        } else if (tries < 20 && this.expanded === key) {
          this.focusOption(key, tries + 1);
        }
      }, 150);
    },

    /**
     * The card becomes its outcome row (resolve-in-card.md §2): what happened, with Undo only where it is
     * true and "Open it" for a started agent. It keeps the card's place for six seconds, so nothing below
     * moves; then the place collapses over 200ms (at once under reduced motion) and the cards below move up.
     */
    settle(item, label, undo = null, open = null) {
      const index = Math.max(0, this.visible.findIndex((one) => one.key === item.key));

      clearTimeout(this.outcomeTimers?.[item.key]);
      this.resolved = { ...this.resolved, [item.key]: { label, undo, open, item, index, gone: false } };
      this.outcomeTimers = { ...(this.outcomeTimers || {}), [item.key]: setTimeout(() => this.collapseOutcome(item), OUTCOME_MS) };
    },

    /** The outcome row's end: its place collapses, then the card is gone from the list. */
    collapseOutcome(item) {
      if (!this.resolved[item.key]) {
        return;
      }
      const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

      this.resolved = { ...this.resolved, [item.key]: { ...this.resolved[item.key], gone: true } };
      setTimeout(() => {
        const { [item.key]: _, ...rest } = this.resolved;

        this.resolved = rest;
      }, still ? 0 : COLLAPSE_MS);
    },

    /** Undo a mark (Snooze or Done): the mark taken away, on this press. */
    async undo(item) {
      const undoIt = this.resolved[item.key]?.undo;
      const { [item.key]: _, ...rest } = this.resolved;

      clearTimeout(this.outcomeTimers?.[item.key]);
      this.resolved = rest;
      const { [item.key]: __, ...cleared } = this.cleared;

      this.cleared = cleared;
      await undoIt?.(pressNow());
    },

    /** An answer went in from a card: it leaves the list, and focus goes on to the next one. */
    answered(item) {
      this.expanded = '';
      // An answer cannot be unsent: "Sent", no Undo, then it leaves.
      this.settle(item, '✓ Answer sent');
      this.clear(item);
      this.notice(`Answered ${ item.workspace || 'the drawer conversation' }.`);
      this.focusAfter(item, true);
    },

    /** What a cleared row is compared with: when its source says something new, it comes back. */
    stampOf(item) {
      return `${ item.task }|${ item.changedAt }|${ isAgent(item) ? this.data.conversations.length : '' }`;
    },

    shown(group) {
      // One row of cards, then "Show all N"; agents waiting on you always all (cards-grid.md §1).
      const limit = group.id === 'agents' ? Infinity : (this.perRow || this.limits.rest);

      return this.whole[group.id] ? group.items : group.items.slice(0, limit);
    },

    actionsOf(item) {
      const actions = nextUpRowActions(item);

      if (this.started[item.key]) {
        return { ...actions, primary: { id: 'open-started', label: 'Open it', opens: true } };
      }

      return actions;
    },

    optionsOf(item) {
      const { primary, menu } = this.actionsOf(item);

      return [
        { id: '__primary', label: primary.label },
        // The first line is the facts and the why, not an action (cards-grid.md §4): pressing it does nothing.
        { id: '__facts', label: this.factsLine(item), icon: 'icon-info' },
        ...menu.map((m, i) => ({ id: `m${ i }`, label: m.label, icon: m.external ? 'icon-external-link' : '' })),
      ];
    },

    /** The caret's first line: number · workspace · age, then the why, plain (cards-grid.md §4). */
    factsLine(item) {
      const facts = [factsOf(item), item.at ? ago(item.at) : ''].filter(Boolean).join(' · ');
      const why = plainLine(item.why || '') || item.needs;

      return `${ facts }${ facts && why ? '. ' : '' }${ why }`.slice(0, 200);
    },

    /** A card's prep line, with what was read for it (its approvals). */
    prepOf(item) {
      return this.cardStates[item.key]?.prep ?? prepLineOf(this.withPr(item), this.data.context[item.subject] || {});
    },

    /** The rank's group an item is in, for what its hidden facts say (no group is drawn). */
    groupFor(item) {
      return groupOf(item) || { id: '' };
    },

    /** A card's id for its hidden description: unique on the page. */
    idOf(item) {
      return String(item.key).replace(/[^\w-]/g, '-');
    },

    /**
     * What a card does not draw at rest, said to a screen reader as the title's description: what it needs,
     * how long it has waited, its number, workspace, author and repository.
     */
    hiddenFacts(item, group) {
      return [this.stateOf(item, group), item.at ? `waiting ${ ago(item.at) }` : '', factsOf(item), (item.chips || []).length ? `also ${ item.chips.join(', ') }` : '']
        .filter(Boolean).join('. ');
    },

    ageOf(item) {
      return item.at ? `waiting ${ ago(item.at) }` : '';
    },

    groupTitle(group) {
      return `${ group.title } · ${ group.items.length }`;
    },

    // ── Resolve in the card (resolve-in-card.md §3): each type's content and its decision ──

    /** The PR a card is about, from its own data or the queue's copy (a workspace's review has none of its own). */
    prOf(item) {
      if (item?.data?.pr) {
        return item.data.pr;
      }
      const key = `${ String(item?.repo || '').toLowerCase() }#${ Number(item?.number) }`;

      return item?.number ? [...(this.work.reviewing || []), ...(this.work.mine || []), ...(this.work.assignedPrs || [])]
        .find((pr) => `${ String(pr.repo || '').toLowerCase() }#${ Number(pr.number) }` === key) || null : null;
    },

    /** The item with its PR filled in, for the prep line and the card's content. */
    withPr(item) {
      const pr = this.prOf(item);

      return pr && !item.data?.pr ? { ...item, data: { ...item.data, pr } } : item;
    },

    /** What the card shows to resolve it (next-up.mjs cardContent), with this visit's draft marks over what was read. */
    contentOf(item) {
      const held = this.cardStates[item.key];

      return held ? held.content : cardContent(this.withPr(item), this.data.context[item.subject] || {}, { mine: this.work.mine || [], marks: this.marks[item.key] || {} });
    },

    /** How many drafted replies the card shows: two on a desktop, one on a phone, up to five once "N more" is pressed. */
    draftsShown(item) {
      return this.moreDrafts[item.key] ? CARD_DRAFTS.expanded : (this.narrow ? CARD_DRAFTS.narrow : CARD_DRAFTS.wide);
    },

    /** "N more": in place up to five drafts (480 tall at most); more than that is Look closer's (resolve-in-card.md §1). */
    showMoreDrafts(item) {
      if ((this.contentOf(item)?.drafts || []).length > CARD_DRAFTS.expanded) {
        this.openTitle(item);

        return;
      }
      this.moreDrafts = { ...this.moreDrafts, [item.key]: true };
    },

    /** The reviewers chosen on the chips: untouched, the top suggestion (choosing writes nothing). */
    pickedOf(item) {
      if (this.cardStates[item.key]) {
        return this.cardStates[item.key].picked;
      }
      if (this.picked[item.key]) {
        return this.picked[item.key];
      }
      const top = this.contentOf(item)?.people?.[0]?.login;

      return PRESELECT_TOP_REVIEWER && top ? [top] : [];
    },

    /** A reviewer chip pressed: chosen or not, on the card only (nothing is asked until Request is confirmed). */
    pickReviewer(item, login) {
      const now = this.pickedOf(item);

      this.picked = { ...this.picked, [item.key]: now.includes(login) ? now.filter((who) => who !== login) : [...now, login] };
    },

    /** The decision the card makes itself (next-up.mjs cardResolve), or null. */
    resolveOf(item) {
      if (this.cardStates[item.key]) {
        return this.cardStates[item.key].decision;
      }

      return cardResolve(this.withPr(item), this.data.context[item.subject] || {}, { content: this.contentOf(item), picked: this.pickedOf(item), shown: this.draftsShown(item) });
    },

    /** The card's primary as drawn: its own decision when it has one, else the row's primary (start, answer, open). */
    primaryOf(item) {
      if (this.cardStates[item.key]) {
        return this.cardStates[item.key].primary;
      }
      const decision = this.started[item.key] ? null : this.resolveOf(item);

      return decision ? { id: decision.id, label: decision.label, external: decision.external, disabled: !!decision.disabled } : this.actionsOf(item).primary;
    },

    /** A drafted reply's ✓: marks that one good, or takes the mark off (dev-api's draft mark, nothing posts). */
    async toggleDraft(item, draft) {
      await this.markDrafts(item, [draft.id], draft.good ? 'pending' : 'approved', { quiet: true });
    },

    /**
     * Mark drafts good (or not) from the card: the card stays, its ✓s show it, and its primary becomes Send.
     * "Mark N good" leaves a note with Undo, which takes the marks off again on its own press.
     */
    async markDrafts(item, ids, status, { quiet = false } = {}) {
      if (!ids?.length || this.marking[item.key]) {
        return;
      }
      this.errors = { ...this.errors, [item.key]: '' };
      this.marking = { ...this.marking, [item.key]: ids.length === 1 ? ids[0] : 'all' };
      const done = await markDraftsNextUp(item, ids, status, pressNow()).finally(() => {
        this.marking = { ...this.marking, [item.key]: '' };
      });

      if (!done.ok) {
        if (!done.cancelled) {
          this.errors = { ...this.errors, [item.key]: done.error || 'That did not work.' };
        }

        return;
      }
      this.marks = { ...this.marks, [item.key]: { ...(this.marks[item.key] || {}), ...Object.fromEntries(ids.map((id) => [id, status])) } };
      this.notice(done.message);
      if (!quiet && status === 'approved') {
        clearTimeout(this.noteTimers?.[item.key]);
        this.noted = { ...this.noted, [item.key]: { label: `✓ ${ ids.length } marked good`, ids } };
        this.noteTimers = { ...(this.noteTimers || {}), [item.key]: setTimeout(() => this.dropNote(item), OUTCOME_MS) };
        // The drafts still to mark come into view in place, the way a finding advances (resolve-in-card.md §3).
        const drafts = this.contentOf(item)?.drafts || [];

        if (!this.narrow && drafts.slice(this.draftsShown(item)).some((d) => !d.good)) {
          this.showMoreDrafts(item);
        }
      }
      this.$nextTick(() => this.$el?.querySelector?.(`[data-next-up-key="${ CSS.escape(item.key) }"] [data-testid="next-up-primary"]`)?.focus({ preventScroll: true }));
    },

    dropNote(item) {
      const { [item.key]: _, ...rest } = this.noted;

      this.noted = rest;
    },

    /** The note's Undo: the marks it made, taken off on this press. */
    async undoNote(item) {
      const note = this.noted[item.key];

      clearTimeout(this.noteTimers?.[item.key]);
      this.dropNote(item);
      if (note?.ids?.length) {
        await this.markDrafts(item, note.ids, 'pending', { quiet: true });
      }
    },

    /** "Open it" on a started agent's outcome row: its conversation over My Work. */
    openStarted(item) {
      const s = this.resolved[item.key]?.open || this.started[item.key];

      this.openSource(item, s?.conversation ? { view: 'chat', focus: 'composer' } : sourceOf(item), { conversation: s?.conversation, workspace: s?.workspace });
    },
    /**
     * A stuck agent's fix (next-up-views.mjs stuckFix, home/next-up-run.ts fixStuckNextUp): sign in, restart
     * (the runner asks first, naming the agent) or its terminal. A workspace's terminal is on its page, the
     * one way out of My Work; anything else ends in the outcome row, with no Undo.
     */
    async fixStuck(item, primary) {
      this.errors = { ...this.errors, [item.key]: '' };
      this.busy = item.key;
      const done = await fixStuckNextUp(primary.fix, item, pressNow()).finally(() => {
        this.busy = '';
      });

      if (!done.ok) {
        if (!done.cancelled) {
          this.errors = { ...this.errors, [item.key]: done.error || 'That did not work.' };
        }

        return;
      }
      if (done.navigate) {
        this.$router.push(done.navigate);

        return;
      }
      this.settle(item, `✓ ${ done.message || { 'sign-in': 'Signed in', restart: 'Restarted', terminal: 'Opened' }[primary.fix] || 'Done' }`);
      this.clear(item);
      this.focusAfter(item, true);
    },
    // ── end: resolve in the card ──

    // ── Pressing ──

    pick(item, id) {
      const { primary, menu } = this.actionsOf(item);

      if (id === '__primary') {
        this.runPrimary(item, primary);

        return;
      }
      if (id === '__facts') {
        return;
      }
      const m = menu[Number(String(id).slice(1))];

      if (m) {
        this.runMenu(item, m);
      }
    },

    /** The card's one secondary, if its task has one (next-up.mjs cardSecondary). */
    secondaryOf(item) {
      return cardSecondary(item) || cardOnlySecondary(item);
    },

    /** The ⋯ menu: the facts as its first line, then Snooze, Done and the links (the caret's items). */
    menuOf(item) {
      return this.optionsOf(item).filter((o) => o.id !== '__primary');
    },

    /**
     * A decision made on the card (next-up.mjs cardDecision): an irreversible one asks first, on the card,
     * for 6 seconds; a reversible one acts on this press. Either way the runner checks the press.
     */
    async decide(item, decision) {
      if (decision.disabled) {
        return;
      }
      if (decision.opens) {
        // A secondary that is a place to say something (Ask for changes): its conversation, over My Work.
        this.openSource(item, decision.source || sourceOf(item));

        return;
      }
      if (decision.external) {
        // Written nowhere from here: GitHub's own page, in a new tab, says and does it.
        window.open(decision.url, '_blank', 'noopener');

        return;
      }
      if (decision.id === 'mark-good') {
        await this.markDrafts(item, decision.how.ids, 'approved');

        return;
      }
      if (decision.id === 'show-drafts') {
        this.showMoreDrafts(item);

        return;
      }
      if (decision.irreversible && CONFIRM_IN_CARD) {
        this.confirming = { ...this.confirming, [item.key]: decision };
        clearTimeout(this.confirmTimers?.[item.key]);
        this.confirmTimers = { ...(this.confirmTimers || {}), [item.key]: setTimeout(() => this.cancelConfirm(item), 6000) };

        return;
      }
      await this.runDecision(item, decision);
    },

    /** The second press: the write. */
    async confirmDecision(item) {
      const decision = this.confirming[item.key];

      this.cancelConfirm(item);
      if (decision) {
        await this.runDecision(item, decision);
      }
    },

    cancelConfirm(item) {
      clearTimeout(this.confirmTimers?.[item.key]);
      const { [item.key]: _, ...rest } = this.confirming;

      this.confirming = rest;
    },

    async runDecision(item, decision) {
      this.errors = { ...this.errors, [item.key]: '' };
      this.busy = item.key;
      const done = await decideNextUp(decision.id, item, pressNow(), { ...(decision.how || {}), confirmed: CONFIRM_IN_CARD }).finally(() => {
        this.busy = '';
      });

      if (done.ok) {
        // The outcome row: no Undo, a merge, a send or a request cannot be taken back.
        this.settle(item, `✓ ${ done.message || decision.label }`);
        this.clear(item);
        this.notice(done.message);
        this.focusAfter(item, true);
      } else if (!done.cancelled) {
        this.errors = { ...this.errors, [item.key]: done.error || 'That did not work.' };
      }
    },

    async runPrimary(item, primary) {
      const decision = primary.id === 'open-started' ? null : this.resolveOf(item);

      if (decision) {
        await this.decide(item, decision);

        return;
      }
      if (primary.inline) {
        // One open at a time: opening this one closes any other, and only now does a chat connect (A1).
        this.expanded = this.expanded === item.key ? '' : item.key;
        if (this.expanded) {
          this.focusOption(item.key);
        }

        return;
      }
      if (primary.id === 'fix-stuck') {
        await this.fixStuck(item, primary);

        return;
      }
      if (primary.id === 'open-started') {
        const s = this.started[item.key];

        this.openSource(item, s?.conversation ? { view: 'chat', focus: 'composer' } : sourceOf(item), { conversation: s?.conversation });

        return;
      }
      if (primary.opens) {
        this.openSource(item, sourceOf(item), {}, primary);

        return;
      }
      if (primary.id === 'done') {
        await this.mark(item, { done: true });

        return;
      }
      await this.begin(item, primary);
    },

    async runMenu(item, m) {
      if (m.id === 'open-source') {
        this.openSource(item, m.source || sourceOf(item), {}, this.actionsOf(item).primary);
      } else if (m.id.startsWith('snooze')) {
        await this.mark(item, { snoozeUntil: m.until, label: String(m.label || '').replace(/^Snooze /, '') });
      } else if (m.id === 'done') {
        await this.mark(item, { done: true });
      } else if (m.id === 'url' && item.url) {
        window.open(item.url, '_blank', 'noopener');
      } else if (m.id === 'go-workspace' && item.workspace) {
        this.$router.push(workspaceRoute(item.workspace));
      }
    },

    /** A start: one press, behind the gate, and the row says where it runs. */
    async begin(item, primary) {
      this.errors = { ...this.errors, [item.key]: '' };
      this.busy = item.key;
      const done = await startNextUp(primary.id, item, pressNow()).finally(() => {
        this.busy = '';
      });

      if (!done.ok) {
        if (!done.cancelled) {
          this.errors = { ...this.errors, [item.key]: done.error || 'That did not start.' };
        }

        return;
      }
      this.started = { ...this.started, [item.key]: done };
      this.notice(done.message);
      // The outcome row: where it started and "Open it"; a started agent has no Undo.
      this.settle(item, `✓ Started in ${ done.workspace || 'its workspace' }`, null, done);
      this.clear(item);
      // Address feedback shows the agent working on it, over My Work.
      if (primary.id === 'address-feedback' && done.conversation) {
        this.openSource(item, { view: 'chat', focus: 'composer' }, { conversation: done.conversation, workspace: done.workspace });
      } else {
        this.focusAfter(item, true);
      }
    },

    async mark(item, mark) {
      this.errors = { ...this.errors, [item.key]: '' };
      this.busy = item.key;
      const done = await markNextUp(item, mark, pressNow()).finally(() => {
        this.busy = '';
      });

      if (done.ok) {
        this.settle(item, mark.done ? '✓ Done: off your list until it changes' : `✓ Snoozed ${ mark.label || '' }`.trim(), (press) => (mark.done ? undoDoneNextUp(item, press) : unsnoozeNextUp(item, press)));
        this.clear(item);
        this.notice(done.message);
        this.focusAfter(item, true);
      } else if (!done.cancelled) {
        this.errors = { ...this.errors, [item.key]: done.error || 'That did not work.' };
      }
    },

    async unsnooze(item) {
      await unsnoozeNextUp(item, pressNow());
    },

    /**
     * What a press did, said where it happened (the notifications rules, 2026-11-27: a result shows at the
     * thing that did it, never in a toast): the line over the list, which is a polite live region. A start's
     * row says "Started in … · working" itself, and its primary becomes "Open it".
     */
    notice(text) {
      if (text) {
        this.said = text;
      }
    },

    clear(item) {
      this.cleared = { ...this.cleared, [item.key]: { stamp: this.stampOf(item) } };
    },

    // ── The decision source over My Work ──

    scroller() {
      let el = this.$el?.parentElement;

      while (el && el !== document.body) {
        const style = window.getComputedStyle(el);

        if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight) {
          return el;
        }
        el = el.parentElement;
      }

      return document.scrollingElement;
    },

    /** The row's title: its decision source, over My Work. */
    openTitle(item) {
      this.openSource(item, sourceOf(item), {}, this.actionsOf(item).primary);
    },

    openSource(item, source, extra = {}, primary = null) {
      const scroller = this.scroller();

      this.scrollWas = { el: scroller, top: scroller?.scrollTop || 0 };
      this.open = {
        item: { ...item, ...(extra.conversation ? { conversation: extra.conversation } : {}), ...(extra.workspace && !item.workspace ? { workspace: extra.workspace } : {}) },
        source: extra.conversation ? { view: 'chat', focus: 'composer' } : source,
        primary: primary || this.actionsOf(item).primary,
        row:     home.workspaces.find((w) => w.name === (item.workspace || extra.workspace)) || null,
        status:  this.data.statuses[item.workspace || extra.workspace] || null,
      };
    },

    closed() {
      const item = this.open?.item;

      this.open = null;
      this.restore(item, false);
    },

    sourceDone({ message, started }) {
      const item = this.open?.item;

      this.open = null;
      if (item) {
        if (started) {
          this.started = { ...this.started, [item.key]: started };
        } else {
          // Decided in the sheet: the same outcome row as on the card (resolve-in-card.md §3, Look closer).
          this.settle(item, `✓ ${ message || 'Done' }`);
          this.clear(item);
        }
      }
      this.notice(message);
      this.restore(item, !started);
    },

    sourceStarted(done) {
      const item = this.open?.item;

      if (item) {
        this.started = { ...this.started, [item.key]: done };
      }
    },

    leave() {
      const ws = this.open?.item?.workspace;

      this.open = null;
      // After the modal's history entry is gone, so the workspace page is the next entry, not a replaced one.
      setTimeout(() => ws && this.$router.push(workspaceRoute(ws)), 60);
    },

    /** Back where the person was: the same scroll, and focus on the next row's primary (or this row's). */
    restore(item, next) {
      const was = this.scrollWas;

      this.$nextTick(() => {
        if (was?.el) {
          was.el.scrollTop = was.top;
        }
        this.focusAfter(item, next);
      });
    },

    focusAfter(item, next) {
      if (!item) {
        return;
      }
      // The next card on show after this one that is still a card (not an outcome row), else the one before.
      const keys = this.visible.map((i) => i.key);
      const at = keys.indexOf(item.key);
      const open = (key) => key && key !== item.key && !this.resolved[key];
      const key = next ? (keys.slice(at + 1).find(open) || [...keys.slice(0, Math.max(0, at))].reverse().find(open) || '') : item.key;

      this.$nextTick(() => {
        const row = this.$el?.querySelector?.(`[data-next-up-key="${ CSS.escape(key || '') }"]`);
        const button = row?.querySelector('[data-testid="next-up-primary"]');

        button?.focus({ preventScroll: true });
      });
    },

    // ── Holding still while focus is in the list ──

    focusIn() {
      if (!this.frozen) {
        this.frozen = this.live;
        clearTimeout(this.holdTimer);
        this.holdTimer = setTimeout(() => this.thaw(), HOLD_MS);
      }
    },

    focusOut(event) {
      if (!this.$refs.list?.$el?.contains?.(event.relatedTarget)) {
        this.thaw();
      }
    },

    thaw() {
      clearTimeout(this.holdTimer);
      this.frozen = null;
    },

    newIn(group) {
      if (!this.frozen) {
        return 0;
      }
      const held = new Set((this.frozen.find((g) => g.id === group.id)?.items || []).map((i) => i.key));

      return (this.live.find((g) => g.id === group.id)?.items || []).filter((i) => !held.has(i.key)).length;
    },
  },
};
</script>

<template>
  <!-- The same frame as every My Work widget (the person, 2026-11-27: Next up must not stick out): no band. -->
  <Stack
    gap="3"
    data-testid="next-up"
  >
    <!--
      The page is one 1200px column now (Page width="content"), so the list needs no width of its own,
      and "GitHub as of …" is in the widget's header (HomeFrame). Off duty, nothing here says so (§9).
    -->
    <Stack gap="3">
      <Stack gap="3">
        <UiText
          role="status"
          aria-live="polite"
          sr-only
        >
          {{ said }}
        </UiText>

        <UiEmptyState
          v-if="!loading && !hero && !queueMissing"
          icon="icon-checkmark"
          title="Nothing needs you right now"
          :description="runningNow"
          data-testid="next-up-nothing"
        />

        <Stack
          v-else
          ref="list"
          gap="4"
          :aria-busy="loading ? 'true' : undefined"
          @focusin="focusIn"
          @focusout="focusOut"
          @keydown="onListKey"
        >
          <!-- One polite, hidden line for the whole list: how many arrived while focus held it still (AC29). -->
          <UiText
            role="status"
            aria-live="polite"
            sr-only
          >
            {{ newCount ? `${ newCount } new` : '' }}
          </UiText>

          <!-- Loading: cards of the card's own shape, so nothing moves when the list lands (the designer's §10). -->
          <UiList
            v-if="loading"
            grid
            min-card="280px"
            :max-cols="3"
            label="Next up, loading"
          >
            <UiItemCard
              v-for="n in 3"
              :key="n"
              tone="muted"
            >
              <template #title>
                <UiSkeleton width="100%" />
                <UiSkeleton width="60%" />
              </template>
              <template #footer>
                <UiSkeleton
                  size="control"
                  width="100%"
                />
              </template>
            </UiItemCard>
          </UiList>

            <!-- GitHub could not be read: said over what was there (the designer's §10), agents still listed. -->
            <UiItemCard
              v-if="queueMissing"
              as="div"
              tone="error"
              data-testid="next-up-queue-missing"
            >
              <template #title>
                Couldn't read GitHub.
              </template>
              <template #excerpt>
                {{ queueMissing }} Agents and workspaces are still listed.
              </template>
              <template #footer>
                <UiSplitButton
                  block
                  variant="secondary"
                  :options="[{ id: 'retry', label: 'Retry' }]"
                  value="retry"
                  label="Retry reading GitHub"
                  :busy="busy === 'retry'"
                  @pick="retry"
                >
                  Retry
                </UiSplitButton>
              </template>
            </UiItemCard>

          <!--
            One ordered list, no groups (the person, 2026-11-27): what needs you next, whatever its source, in
            the rank's order (NEXT_UP_ORDER), the first two rows and every waiting agent, then "Show N more".
          -->
          <!-- One card per row, full width (the person, 2026-11-27): each card is where the item is resolved. -->
          <UiList
            v-if="!loading && flat.length"
            grid
            :max-cols="1"
            label="Next up, in order"
          >
            <!--
              At rest only what performing the action needs (the person, 2026-11-27): the title, the action,
              and an agent's question or last words. The facts are the title's description and the caret's Why.
            -->
            <UiItemCard
              v-for="item in visible"
              :key="item.key"
              layout="decision"
              :tone="toneOf(item)"
              :outcome="!!resolved[item.key]"
              :gone="!!resolved[item.key]?.gone"
              :data-next-up-key="item.key"
              :data-next-up-hero="item === hero ? 'true' : null"
            >
              <!-- The title is not a control: Look closer is the one way in (resolve-in-card.md §1). -->
              <template #title>
                <UiText
                  as="span"
                  weight="semibold"
                  :data-testid="item === hero ? 'next-up-hero-title' : 'next-up-title'"
                >
                  {{ cardTitle(item) }}
                </UiText>
                <UiText
                  :id="`next-up-facts-${ idOf(item) }`"
                  sr-only
                >
                  {{ hiddenFacts(item, groupFor(item)) }}
                </UiText>
              </template>
              <!-- ⋯: Snooze, Done, the links, and the facts the card does not draw as its first line. -->
              <template #menu>
                <UiIconButton
                  v-if="narrow"
                  icon="icon-actions"
                  :aria-label="`More for ${ cardTitle(item) }`"
                  aria-haspopup="dialog"
                  data-testid="next-up-more"
                  @click="openSheet(item, $event.currentTarget)"
                />
                <UiMenu
                  v-else
                  :items="menuOf(item)"
                  value=""
                  @select="pick(item, $event)"
                >
                  <template #toggle="{ open: shown, toggle }">
                    <UiIconButton
                      icon="icon-actions"
                      size="sm"
                      :aria-label="`More for ${ cardTitle(item) }`"
                      aria-haspopup="menu"
                      :aria-expanded="shown ? 'true' : 'false'"
                      data-testid="next-up-more"
                      @click="toggle"
                    />
                  </template>
                </UiMenu>
              </template>
              <!-- One line to prepare for the action, by type (next-up.mjs prepLineOf): a review's author, a merge's approval, an agent's words. -->
              <template
                v-if="prepOf(item)"
                #excerpt
              >
                <UiImage
                  v-if="prepOf(item).avatar"
                  :src="prepOf(item).avatar"
                  alt=""
                  width="20px"
                  height="20px"
                  radius="pill"
                />
                {{ prepOf(item).text }}
              </template>
              <template
                v-if="errors[item.key] || cleared[item.key] || expanded === item.key || contentOf(item) || noted[item.key]"
                #detail
              >
                <!-- What resolves it, by type (next-up.mjs cardContent): the least that decides it, nothing more. -->
                <NextUpCardBody
                  v-if="contentOf(item) && expanded !== item.key"
                  :content="contentOf(item)"
                  :drafts="cardStates[item.key]?.drafts || []"
                  :hidden="cardStates[item.key]?.hidden || 0"
                  :place="cardStates[item.key]?.place || ''"
                  :picked="pickedOf(item)"
                  :narrow="narrow"
                  :busy="marking[item.key] || ''"
                  @toggle-draft="toggleDraft(item, $event)"
                  @more-drafts="showMoreDrafts(item)"
                  @pick="pickReviewer(item, $event)"
                />
                <Row
                  v-if="noted[item.key]"
                  gap="3"
                  align="center"
                  data-testid="next-up-note"
                >
                  <UiText
                    size="sm"
                    tone="secondary"
                  >
                    {{ noted[item.key].label }}
                  </UiText>
                  <UiButton
                    variant="link"
                    size="small"
                    data-testid="next-up-note-undo"
                    @click="undoNote(item)"
                  >
                    Undo
                  </UiButton>
                </Row>
                <UiText
                  v-if="errors[item.key]"
                  size="sm"
                  tone="error"
                  role="alert"
                >
                  {{ errors[item.key] }}
                </UiText>
                <UiText
                  v-if="cleared[item.key]"
                  size="sm"
                  tone="muted"
                >
                  Still waiting: what was read has not caught up yet.
                </UiText>
                <!-- The answer only, never the transcript (the consult's §6): the question, quick replies, the box and Send. -->
                <InlineChat
                  v-if="expanded === item.key"
                  compact
                  :session="item.conversation"
                  :command="commandOf(item)"
                  :shortcuts="item.task === 'agent-stopped' ? QUICK_REPLIES : []"
                  @chose="answered(item)"
                  @sent="answered(item)"
                />
              </template>
              <template #footer>
                <Grid
                  v-if="expanded === item.key"
                  :cols="2"
                  gap="2"
                >
                  <UiButton
                    variant="secondary"
                    @click="openTitle(item)"
                  >
                    Look closer
                  </UiButton>
                  <UiButton
                    variant="secondary"
                    data-testid="next-up-inline-close"
                    @click="collapse(item)"
                  >
                    Close
                  </UiButton>
                </Grid>
                <!--
                  The decision column (resolve-in-card.md §1): the primary first, at most one secondary, Look
                  closer last. An irreversible decision asks on the card itself: a second press, no dialog.
                -->
                <UiDecisionStack v-else>
                  <UiButton
                    v-if="confirming[item.key]"
                    variant="primary"
                    :busy="busy === item.key"
                    data-testid="next-up-confirm"
                    @click="confirmDecision(item)"
                  >
                    {{ confirming[item.key].confirm }}
                  </UiButton>
                  <UiButton
                    v-else
                    :variant="item === hero && HERO_FILLED ? 'primary' : 'secondary'"
                    :busy="busy === item.key || marking[item.key] === 'all'"
                    :disabled="primaryOf(item).disabled"
                    :right-icon="primaryOf(item).external ? 'external-link' : ''"
                    :aria-label="`${ primaryOf(item).label }${ primaryOf(item).external ? ' (opens GitHub in a new tab)' : '' }: ${ cardTitle(item) }`"
                    data-testid="next-up-primary"
                    @click="runPrimary(item, actionsOf(item).primary)"
                  >
                    {{ primaryOf(item).label }}
                  </UiButton>
                  <template
                    v-if="secondaryOf(item) && !confirming[item.key]"
                    #secondary
                  >
                    <UiButton
                      variant="secondary"
                      data-testid="next-up-secondary"
                      @click="decide(item, secondaryOf(item))"
                    >
                      {{ secondaryOf(item).label }}
                    </UiButton>
                  </template>
                  <template #link>
                    <!-- Cancel sits beside Look closer, so asking for the second press grows nothing (§2). -->
                    <UiButton
                      v-if="confirming[item.key]"
                      variant="link"
                      size="small"
                      data-testid="next-up-cancel"
                      @click="cancelConfirm(item)"
                    >
                      Cancel
                    </UiButton>
                    <UiButton
                      variant="link"
                      size="small"
                      right-icon="chevron-right"
                      :aria-label="`Look closer: ${ cardTitle(item) }`"
                      data-testid="next-up-look-closer"
                      @click="openTitle(item)"
                    >
                      Look closer
                    </UiButton>
                  </template>
                </UiDecisionStack>
              </template>
              <!--
                Resolved (resolve-in-card.md §2): the card is a 40px outcome row that says what happened, a polite
                live region, with Undo only where it is true and "Open it" for a started agent. It keeps the
                card's place for six seconds, so nothing below moves under the pointer.
              -->
              <template
                v-if="resolved[item.key]"
                #outcome
              >
                <UiText
                  role="status"
                  aria-live="polite"
                  truncate
                  data-testid="next-up-resolved"
                >
                  {{ resolved[item.key].label }}
                </UiText>
                <Spacer />
                <UiButton
                  v-if="resolved[item.key].open"
                  variant="link"
                  size="small"
                  data-testid="next-up-open-started"
                  @click="openStarted(item)"
                >
                  Open it
                </UiButton>
                <UiButton
                  v-if="resolved[item.key].undo"
                  variant="link"
                  size="small"
                  data-testid="next-up-undo"
                  @click="undo(item)"
                >
                  Undo
                </UiButton>
              </template>
            </UiItemCard>
          </UiList>

          <Row
            v-if="!loading && (flat.length > visible.length || allSnoozed.length)"
            gap="2"
            wrap
          >
            <UiButton
              v-if="flat.length > visible.length"
              variant="link"
              size="small"
              @click="whole = { ...whole, all: true }"
            >
              Show {{ flat.length - visible.length }} more
            </UiButton>
            <UiButton
              v-if="allSnoozed.length"
              variant="link"
              size="small"
              @click="snoozedOpen = { ...snoozedOpen, all: !snoozedOpen.all }"
            >
              {{ allSnoozed.length }} snoozed
            </UiButton>
          </Row>
          <UiList
            v-if="snoozedOpen.all && allSnoozed.length"
            grid
            min-card="280px"
            :max-cols="3"
            label="Next up, snoozed"
          >
            <UiItemCard
              v-for="item in allSnoozed"
              :key="item.key"
              tone="muted"
            >
              <template #title>
                {{ cardTitle(item) }}
              </template>
              <template #footer>
                <UiButton
                  variant="secondary"
                  @click="unsnooze(item)"
                >
                  Unsnooze
                </UiButton>
              </template>
            </UiItemCard>
          </UiList>
        </Stack>
      </Stack>
    </Stack>

    <!-- A phone: the caret's actions and the "why" in a sheet from the bottom (the designer's §8.2). -->
    <UiActionSheet
      v-if="sheetFor"
      :title="cardTitle(sheetFor)"
      :description="sheetFor.why ? plainLine(sheetFor.why) : ''"
      :items="sheetItems(sheetFor)"
      @pick="sheetPick"
      @close="closeSheet"
    />

    <NextUpSource
      v-if="open"
      :item="open.item"
      :source="open.source"
      :primary="open.primary"
      :workspace-row="open.row"
      :status="open.status"
      @close="closed"
      @done="sourceDone"
      @started="sourceStarted"
      @leave="leave"
    />
  </Stack>
</template>
