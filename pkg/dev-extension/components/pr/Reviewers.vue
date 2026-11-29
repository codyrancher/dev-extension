<script>
// The reviewers of a pull request, as GitHub draws them: the list, a gear that opens a picker,
// and a filter with the repository's collaborators under it.
//
// What this replaces was one text input with a `<datalist>`. A datalist is the browser's
// typeahead, not a menu: it shows no state, so a login already asked looked exactly like one
// never asked; it cannot be browsed, so "who can I ask" had no answer until you had typed a
// letter that happened to match; and it only ever added, so taking a request back meant going to
// GitHub. The thing being copied here is GitHub's own panel, because this column exists so that
// a pull request can be run without opening GitHub, and a reviewer is the commonest reason to.
//
// Presentational apart from the two writes it owns (request and remove). It reports what it did
// through `changed` rather than re-reading the pull request itself: the page that owns the detail
// decides when to read GitHub again. It is the one component that asks GitHub for a reviewer.
//
// `layout="strip"` is the pull request view's people line: "Reviewers", each reviewer with the one
// badge their state is and a Re-request where a review can be asked for again, "Re-request all (N)",
// and the gear that opens the same picker (a bottom sheet on a phone). `rerequest()` opens the one
// dialog that asks several again; the view's header calls it through a ref.
import { requestReviewers, removeReviewers, reviewerPool, topReviewers } from '../../github';
import { requireSetup } from '../../setup-status';
import { NarrowMixin } from '../../design/narrow';
import ask from '../ask';
import {
  Box,
  Card,
  Row,
  Spacer,
  Stack,
  UiBadge,
  UiButton,
  UiCheckbox,
  UiDialog,
  UiIcon,
  UiIconButton,
  UiInput,
  UiLink,
  UiModal,
  UiPopover,
  UiSpinner,
  UiText,
} from '../../ui';

/** GitHub's own ceiling on one pull request, and what its panel says. */
const MAX = 15;

/**
 * The strip's reviewers, each once with the one state their badge says, and whether a review can be
 * asked of them again: their latest verdict asked for changes, commented or was dismissed, they are not
 * asked now, and they are not the viewer. The author is left out (GitHub refuses them a request). A
 * verdict in `reviewed` (the latest, the host's) wins over `approved`. `again` is who this strip asked
 * again before the host's `asked` caught up. Approved first, then the other verdicts, then whoever is
 * asked and has not reviewed.
 */
function reviewerStrip({
  asked = [], approved = [], reviewed = [], author = '', viewer = '', again = []
} = {}) {
  const verdicts = new Map();

  for (const who of approved) {
    if (who && who !== author) {
      verdicts.set(who, 'approved');
    }
  }
  for (const r of reviewed) {
    const who = String(r?.who || '');
    const state = String(r?.state || '').toUpperCase();

    if (who && who !== author) {
      verdicts.set(who, state === 'APPROVED' ? 'approved' : state === 'CHANGES_REQUESTED' ? 'changes' : state === 'DISMISSED' ? 'dismissed' : 'commented');
    }
  }
  const now = new Set([...asked, ...again]);
  const rank = {
    approved: 0, changes: 1, commented: 2, dismissed: 2
  };
  const rows = [...verdicts].map(([who, verdict]) => ({
    who,
    you:      !!viewer && who === viewer,
    reviewed: true,
    verdict,
    state:    now.has(who) ? 'again' : verdict,
    eligible: verdict !== 'approved' && !now.has(who) && who !== viewer,
  })).sort((a, b) => rank[a.verdict] - rank[b.verdict]);

  for (const who of new Set(asked)) {
    if (who && who !== author && !verdicts.has(who)) {
      rows.push({
        who, you: !!viewer && who === viewer, reviewed: false, verdict: '', state: 'awaiting', eligible: false
      });
    }
  }

  return rows;
}

export default {
  name: 'Reviewers',

  components: {
    Box,
    Card,
    Row,
    Spacer,
    Stack,
    UiBadge,
    UiButton,
    UiCheckbox,
    UiDialog,
    UiIcon,
    UiIconButton,
    UiInput,
    UiLink,
    UiModal,
    UiPopover,
    UiSpinner,
    UiText,
  },

  mixins: [ask, NarrowMixin],

  props: {
    repo: {
      type:     String,
      required: true,
    },

    pr: {
      type:     Number,
      required: true,
    },

    /** Requested and not yet reviewed - the ones a request can be taken back from. */
    asked: {
      type:    Array,
      default: () => [],
    },

    /** Has reviewed and approved. Shown with the rest; re-asking one is a fresh request. */
    approved: {
      type:    Array,
      default: () => [],
    },

    /**
     * `{ who, state }` - their latest verdict: `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED` (or
     * `APPROVED`). Without these a pull request whose only reviewer asked for changes, or whose only
     * review was dismissed, said nobody had been asked to review it, which is the opposite of where
     * it stands.
     */
    reviewed: {
      type:    Array,
      default: () => [],
    },

    /** `{ who, why }` - the people who already know this change. Drawn above the rest. */
    suggested: {
      type:    Array,
      default: () => [],
    },

    /** The pull request's author, who GitHub refuses a review request from. Left out entirely. */
    author: {
      type:    String,
      default: '',
    },

    /** '' the list with its gear; 'strip', the pull request view's people line (one line, wrapping in 44 rows on a phone). */
    layout: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'strip'].includes(v),
    },

    /** The person looking, shown as "you" and never offered a re-request of their own review. */
    viewer: {
      type:    String,
      default: '',
    },
  },

  emits: ['changed', 'error', 'asked', 'reviews'],

  /**
   * Each state as the list says it (its icon and words) and as the strip does (one badge, and why a
   * re-request is offered, in the re-request dialog).
   */
  STATES: {
    approved:  {
      icon: 'icon-checkmark', tone: 'done', title: 'Approved these changes', label: 'approved', badge: 'approved', badgeTone: 'done'
    },
    changes:   {
      icon: 'icon-error', tone: 'error', title: 'Requested changes', label: 'requested changes', badge: 'changes requested', badgeTone: 'error', why: 'changes requested'
    },
    commented: {
      icon: 'icon-comment', tone: 'muted', title: 'Commented without a verdict', label: 'commented', badge: 'commented', badgeTone: 'muted', why: 'commented'
    },
    dismissed: {
      icon: 'icon-dot-open', tone: 'muted', title: 'Their review was dismissed', label: 'review dismissed', badge: 'dismissed', badgeTone: 'muted', why: 'review dismissed'
    },
    awaiting:  {
      icon: 'icon-dot-open', tone: 'muted', title: 'Has not reviewed yet', label: 'not reviewed yet', badge: 'requested', badgeTone: 'attention'
    },
    again:     {
      icon: 'icon-dot-open', tone: 'attention', title: 'Reviewed, then asked again', label: 'asked again', badge: 'asked again', badgeTone: 'attention'
    },
  },

  data() {
    return {
      open:   false,
      filter: '',
      /** The repository's collaborators, read when the picker is first opened. */
      pool:   [],
      /** Top 5 reviewers the user most frequently asks (cached weekly in localStorage). */
      frequent: [],
      loading: false,
      /** The login being asked or un-asked right now, so its row can say so and not be pressed twice. */
      busy:   '',
      /** Which row the keyboard is on, as an index into `choices`. */
      active: 0,
      width:  0,
      /** Asked again from the strip, until the host's `asked` says so too: their badge reads "asked again" at once. */
      again:  [],
      /** The re-request dialog: the eligible reviewers, which are checked, and whether the request is out. */
      rerequesting: null,
    };
  },

  computed: {
    /** GitHub's ceiling, for the panel's heading. A constant is not on the component. */
    max() {
      return MAX;
    },

    /**
     * The list above the picker: who has approved, then who is still being waited on.
     *
     * Approved first because it is the answer to the question the list is read for - is this
     * reviewed - and because an approval is a fact where a request is only a hope.
     */
    rows() {
      const verdict = (who) => this.reviewed.find((r) => r.who === who)?.state || '';
      const seen = new Set(this.approved);
      const stateOf = (state) => ({ CHANGES_REQUESTED: 'changes', DISMISSED: 'dismissed', APPROVED: 'approved' }[String(state || '').toUpperCase()] || 'commented');

      return [
        ...this.approved.map((who) => ({ who, state: 'approved' })),
        ...this.reviewed.filter((r) => !seen.has(r.who)).map((r) => ({ who: r.who, state: stateOf(r.state) })),
        ...this.asked.filter((who) => !seen.has(who) && !verdict(who)).map((who) => ({ who, state: 'awaiting' })),
      ];
    },

    strip() {
      return this.layout === 'strip';
    },

    /** The strip's people, each with one state and whether a review can be asked of them again. */
    stripRows() {
      return reviewerStrip({
        asked: this.asked, approved: this.approved, reviewed: this.reviewed, author: this.author, viewer: this.viewer, again: this.again,
      });
    },

    /** Who a review can be asked of again, for "Re-request all (N)" and the host's face. */
    eligible() {
      return this.stripRows.filter((r) => r.eligible).map((r) => r.who);
    },

    /** The re-request dialog's confirm: "Re-request review", or "Re-request 2 reviews". */
    rerequestLabel() {
      const n = this.rerequesting?.picked.length || 0;

      return n > 1 ? `Re-request ${ n } reviews` : 'Re-request review';
    },

    /** Everyone this pull request already involves, for the ticks in the picker. */
    on() {
      return new Set([...this.asked, ...this.approved, ...this.reviewed.map((r) => r.who)]);
    },

    /**
     * The picker's rows: the suggestions first, then everybody else, each matching the filter.
     *
     * The suggestions keep their reason ("already commented on the diff") because that is the
     * part GitHub cannot tell you - its own panel ranks by who owns the files, which on a
     * dashboard this size is most of the team. Anyone already asked stays in the list rather
     * than disappearing from it: the tick beside them is how the panel says they are on it, and
     * pressing them again is how a request comes off.
     */
    choices() {
      const needle = this.filter.trim().replace(/^@/, '').toLowerCase();
      const matches = (who) => !needle || who.toLowerCase().includes(needle);
      const suggested = this.suggested
        .map((s) => ({ who: String(s.who || ''), why: String(s.why || ''), recommended: true }))
        .filter((s) => s.who && s.who !== this.author && matches(s.who));
      const named = new Set(suggested.map((s) => s.who));
      const frequent = this.frequent
        .map((f) => ({
          who:         String(f.who || ''),
          why:         f.count > 1 ? `asked on ${ f.count } PRs` : 'frequently asked',
          recommended: true,
        }))
        .filter((f) => f.who && f.who !== this.author && !named.has(f.who) && matches(f.who));

      for (const f of frequent) {
        named.add(f.who);
      }
      const rest = [...new Set([...this.pool, ...this.asked, ...this.approved])]
        .filter((who) => who && who !== this.author && !named.has(who) && matches(who))
        .sort((a, b) => a.localeCompare(b))
        .map((who) => ({ who, why: '', recommended: false }));

      /*
       * A login nobody here has heard of, offered only once nothing else matches.
       *
       * The field this replaces was free text, and somebody outside the collaborators - another
       * team's reviewer, a bot account - could always be named; losing that would be a step
       * back. But offering it alongside the matches makes a mess of typing: three letters into
       * `reviewer-five` the panel would show that row and an "ask anyway" row for `rev`. Nothing
       * matching is the only moment the typed name is what was meant.
       */
      const typed = this.filter.trim().replace(/^@/, '');
      const unknown = typed && !suggested.length && !frequent.length && !rest.length
        ? [{ who: typed, why: 'not a collaborator - ask anyway', recommended: false }]
        : [];

      return [...suggested, ...frequent, ...rest, ...unknown];
    },

    full() {
      return this.rows.length >= MAX;
    },
  },

  watch: {
    // The highlighted row is an index into a list the filter rewrites, so it goes back to the
    // top with every keystroke: a stale index is the keyboard asking for somebody who is no
    // longer on screen.
    filter() {
      this.active = 0;
    },

    // Once the host says they are asked, its word is the one kept: when they review again, GitHub
    // stops listing them as asked, and their badge goes back to their verdict.
    asked(now) {
      this.again = this.again.filter((who) => !now.includes(who));
    },
  },

  methods: {
    togglePanel() {
      return this.open ? this.close() : this.show();
    },

    /**
     * Open the picker under the gear, right edges together as GitHub's is - not at the block's
     * left edge, which in a wide modal was most of the screen away from what was pressed. Its
     * width follows the block rather than the gear, so the logins have room.
     */
    show() {
      const anchor = this.anchorEl()?.getBoundingClientRect?.();

      if (!anchor) {
        return;
      }
      this.width = Math.max(260, Math.min(360, anchor.width));
      this.filter = '';
      this.active = 0;
      this.open = true;
      this.loadPool();
      this.$nextTick(() => this.$refs.search?.focus?.());
    },

    /** Shut; from Escape, back to the gear, which is where the keyboard was before it opened. */
    close(why) {
      this.open = false;
      if (why === 'escape') {
        (this.$refs.trigger?.$el || this.$refs.trigger)?.focus?.();
      }
    },

    /** The keyboard walks the rows from the filter box; Escape is DevPopover's. */
    onKey(e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const last = this.choices.length - 1;

        if (last < 0) {
          return;
        }
        this.active = Math.min(last, Math.max(0, this.active + (e.key === 'ArrowDown' ? 1 : -1)));
        this.$nextTick(() => (this.$refs.choices?.$el || this.$refs.choices)?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }));

        return;
      }
      if (e.key === 'Enter' && this.choices[this.active]) {
        e.preventDefault();
        this.toggle(this.choices[this.active].who);
      }
    },

    async loadPool() {
      if (!this.frequent.length) {
        topReviewers(this.repo, 5).then((items) => {
          this.frequent = items;
        }).catch(() => {});
      }
      if (this.pool.length || this.loading) {
        return;
      }
      this.loading = true;
      this.pool = await reviewerPool(this.repo).catch(() => []);
      this.loading = false;
    },

    /**
     * Ask somebody, or take the request back - whichever this row is not already.
     *
     * The panel stays open. GitHub's does too, and for the same reason: picking reviewers is
     * usually picking more than one, and a panel that shut after each would have to be reopened
     * between them.
     */
    async toggle(who) {
      const login = String(who || '').trim().replace(/^@/, '');

      if (!login || this.busy) {
        return;
      }
      const remove = this.asked.includes(login);

      if (!remove && this.full) {
        this.$emit('error', `A pull request takes at most ${ MAX } reviewers.`);

        return;
      }
      if (!await requireSetup(['github'], `Asking for a review on #${ this.pr } is done on GitHub as you.`)) {
        return;
      }
      this.busy = login;
      try {
        if (remove) {
          await removeReviewers(this.repo, this.pr, [login]);
        } else {
          const { refused } = await requestReviewers(this.repo, this.pr, [login]);

          if (refused[login]) {
            throw new Error(refused[login]);
          }
        }
        // What the list should now be, so the page it is on can show it without waiting for a
        // read of the whole pull request.
        this.$emit('changed', remove
          ? this.asked.filter((name) => name !== login)
          : [...this.asked, login]);
        if (!remove) {
          // Asked, and GitHub took it: what a "Request reviewers…" card was for (task-done.ts, from the host).
          this.$emit('asked', login);
        }
        this.filter = '';
      } catch (e) {
        this.$emit('error', `${ login } could not be ${ remove ? 'removed' : 'asked' }: ${ e?.message || e }`);
      } finally {
        this.busy = '';
      }
    },

    initial(who) {
      return String(who || '?').slice(0, 1).toUpperCase();
    },

    /** The gear, the strip's anchor for the picker (the list's is the whole block). */
    anchorEl() {
      const el = this.strip ? this.$refs.trigger : this.$refs.block;

      return el?.$el || el || null;
    },

    /**
     * A reviewer's name pressed: their reviews whole (the host's ApprovalDetails), or, for someone asked who
     * has not reviewed, their GitHub profile, which the link goes to by itself.
     */
    openReviews(event, row) {
      if (!row.reviewed) {
        return;
      }
      event.preventDefault();
      this.$emit('reviews', row.who);
    },

    /** One reviewer asked again, after asking the person: "Re-request review from @x?". */
    async rerequestOne(who) {
      if (this.busy) {
        return;
      }
      if (!await this.askQuestion({
        title:        `Re-request review from @${ who }?`,
        message:      `GitHub notifies them and puts #${ this.pr } back in their review queue.`,
        confirmLabel: 'Re-request review',
      })) {
        return;
      }
      if (!await requireSetup(['github'], `Asking for a review on #${ this.pr } is done on GitHub as you.`)) {
        return;
      }
      await this.askAgain([who]);
    },

    /**
     * "Re-request all (N)", and the host's face through a ref: one dialog with every eligible reviewer
     * checked. False when there is nobody to ask again.
     */
    rerequest() {
      const rows = this.stripRows.filter((r) => r.eligible);

      if (!rows.length || this.busy) {
        return false;
      }
      this.rerequesting = { rows, picked: rows.map((r) => r.who), busy: false };

      return true;
    },

    pick(who, on) {
      const d = this.rerequesting;

      if (d) {
        d.picked = on ? [...new Set([...d.picked, who])] : d.picked.filter((name) => name !== who);
      }
    },

    async confirmRerequest() {
      const d = this.rerequesting;

      if (!d || !d.picked.length || d.busy) {
        return;
      }
      if (!await requireSetup(['github'], `Asking for a review on #${ this.pr } is done on GitHub as you.`)) {
        return;
      }
      d.busy = true;
      await this.askAgain([...d.picked]);
      this.rerequesting = null;
    },

    /**
     * One request carrying every login. Whoever GitHub took reads "asked again" at once, and the host hears
     * `changed` and `asked` as it does for a request from the picker; whoever it refused is said in the error
     * line. Answers the logins it took.
     */
    async askAgain(logins) {
      this.busy = logins.length === 1 ? logins[0] : '*';
      try {
        const { refused } = await requestReviewers(this.repo, this.pr, logins);
        const took = logins.filter((who) => !refused[who]);
        const no = logins.filter((who) => refused[who]);

        if (took.length) {
          this.again = [...new Set([...this.again, ...took])];
          this.$emit('changed', [...new Set([...this.asked, ...took])]);
          for (const who of took) {
            this.$emit('asked', who);
          }
        }
        if (no.length) {
          this.$emit('error', no.map((who) => `${ who } could not be asked again: ${ refused[who] }`).join(' '));
        }
        // The pressed Re-request is gone with the request: the keyboard goes to the next one, else the gear.
        this.$nextTick(() => {
          const next = this.$el?.querySelector?.('[data-testid="pr-reviewer-rerequest"]') || this.anchorEl();

          next?.focus?.();
        });

        return took;
      } catch (e) {
        this.$emit('error', `${ logins.join(', ') } could not be asked again: ${ e?.message || e }`);

        return [];
      } finally {
        this.busy = '';
      }
    },
  },
};
</script>

<template>
  <Stack
    ref="block"
    gap="2"
    :data-testid="strip ? 'pr-reviewers' : null"
    :data-pr-focus="strip ? 'reviewers' : null"
  >
    <!--
      The pull request view's people line: "Reviewers", each reviewer 10 apart with their parts 4 apart (the name,
      the one badge their state is, Re-request where a review can be asked again), "Re-request all (N)" for two
      or more, and the gear. On a phone the same line wraps in 44 rows, each reviewer one group that never breaks
      and Edit at the right of the row it lands on, so three reviewers take two rows rather than four. The words
      keep the desktop's sizes; the name is a 44 tall target by its `touch`, and the buttons by the phone's floor.
    -->
    <template v-if="strip">
      <Row
        v-if="!narrow"
        gap="4"
        align="center"
        wrap
        row-gap="2"
      >
        <UiText
          size="sm"
          tone="muted"
        >
          Reviewers
        </UiText>
        <UiText
          v-if="!stripRows.length"
          size="sm"
          tone="muted"
        >
          nobody yet
        </UiText>
        <Row
          v-for="row in stripRows"
          :key="row.who"
          gap="2"
          align="center"
          :data-reviewer="row.who"
        >
          <UiBadge
            size="xs"
            tone="muted"
          >
            {{ initial(row.who) }}
          </UiBadge>
          <UiLink
            :href="`https://github.com/${ row.who }`"
            :external="!row.reviewed"
            :title="row.reviewed ? `${ row.who }'s reviews, whole` : `${ row.who } on GitHub`"
            @click="openReviews($event, row)"
          >
            <UiText size="sm">
              {{ row.you ? 'you' : `@${ row.who }` }}
            </UiText>
          </UiLink>
          <UiIcon
            :name="$options.STATES[row.state].icon"
            size="sm"
            :tone="$options.STATES[row.state].tone"
            :label="$options.STATES[row.state].title"
            data-testid="pr-reviewer-state"
          />
          <UiIconButton
            v-if="row.eligible"
            :icon="busy === row.who ? 'icon-spinner' : 'icon-refresh'"
            size="sm"
            tone="muted"
            :disabled="!!busy && busy !== row.who"
            :aria-label="`Re-request review from ${ row.who }`"
            data-testid="pr-reviewer-rerequest"
            @click="rerequestOne(row.who)"
          />
        </Row>
        <UiButton
          v-if="eligible.length > 1"
          variant="link"
          size="small"
          flush
          :disabled="!!busy"
          data-testid="pr-reviewers-rerequest-all"
          @click="rerequest"
        >
          Re-request all ({{ eligible.length }})
        </UiButton>
        <UiIconButton
          ref="trigger"
          icon="icon-gear"
          size="md"
          :tone="open ? 'accent' : 'muted'"
          aria-label="Edit reviewers"
          :aria-expanded="open ? 'true' : 'false'"
          aria-haspopup="listbox"
          data-testid="pr-reviewers-edit"
          @click.stop="togglePanel"
        />
      </Row>
      <Row
        v-else
        gap="4"
        row-gap="0"
        align="center"
        wrap
      >
        <UiText size="md">
          Reviewers
        </UiText>
        <UiText
          v-if="!stripRows.length"
          size="md"
          tone="muted"
        >
          nobody yet
        </UiText>
        <Row
          v-for="row in stripRows"
          :key="row.who"
          gap="2"
          align="center"
          :data-reviewer="row.who"
        >
          <UiBadge
            size="xs"
            tone="muted"
          >
            {{ initial(row.who) }}
          </UiBadge>
          <UiLink
            :href="`https://github.com/${ row.who }`"
            :external="!row.reviewed"
            touch
            @click="openReviews($event, row)"
          >
            <UiText size="md">
              {{ row.you ? 'you' : `@${ row.who }` }}
            </UiText>
          </UiLink>
          <UiIcon
            :name="$options.STATES[row.state].icon"
            size="sm"
            :tone="$options.STATES[row.state].tone"
            :label="$options.STATES[row.state].title"
            data-testid="pr-reviewer-state"
          />
          <UiIconButton
            v-if="row.eligible"
            :icon="busy === row.who ? 'icon-spinner' : 'icon-refresh'"
            size="sm"
            tone="muted"
            :disabled="!!busy && busy !== row.who"
            :aria-label="`Re-request review from ${ row.who }`"
            data-testid="pr-reviewer-rerequest"
            @click="rerequestOne(row.who)"
          />
        </Row>
        <UiButton
          v-if="eligible.length > 1"
          variant="link"
          size="small"
          flush
          :disabled="!!busy"
          data-testid="pr-reviewers-rerequest-all"
          @click="rerequest"
        >
          Re-request all ({{ eligible.length }})
        </UiButton>
        <!-- Edit ends the run at the right, on the first row when it fits and the last row when it does not. -->
        <Row
          fill
          justify="end"
        >
          <UiButton
            ref="trigger"
            variant="tertiary"
            size="small"
            left-icon="gear"
            aria-label="Edit reviewers"
            :aria-expanded="open ? 'true' : 'false'"
            aria-haspopup="listbox"
            data-testid="pr-reviewers-edit"
            @click.stop="togglePanel"
          >
            Edit
          </UiButton>
        </Row>
      </Row>
    </template>

    <!-- The heading and the one control, as GitHub has them: the gear is the way in. -->
    <Row
      v-if="!strip"
      justify="between"
      align="center"
      gap="2"
    >
      <UiText
        size="xs"
        weight="semibold"
        tone="muted"
      >
        Reviewers
      </UiText>
      <UiIconButton
        ref="trigger"
        icon="icon-gear"
        size="sm"
        :tone="open ? 'accent' : 'muted'"
        :aria-label="open ? 'Close the reviewer picker' : 'Request reviewers'"
        :aria-expanded="open ? 'true' : 'false'"
        aria-haspopup="listbox"
        @click.stop="togglePanel"
      />
    </Row>

    <Stack
      v-if="rows.length && !strip"
      gap="1"
    >
      <Row
        v-for="row in rows"
        :key="row.who"
        gap="2"
        align="center"
      >
        <UiBadge
          size="xs"
          tone="muted"
        >
          {{ initial(row.who) }}
        </UiBadge>
        <UiLink
          :href="`https://github.com/${ row.who }`"
          external
          tone="default"
        >
          <UiText
            size="sm"
            truncate
          >
            {{ row.who }}
          </UiText>
        </UiLink>
        <Spacer />
        <UiIcon
          :name="$options.STATES[row.state].icon"
          size="xs"
          :tone="$options.STATES[row.state].tone"
          :title="$options.STATES[row.state].title"
        />
        <UiText
          size="xs"
          :tone="$options.STATES[row.state].tone === 'error' ? 'error' : 'muted'"
        >
          {{ $options.STATES[row.state].label }}{{ asked.includes(row.who) && row.state !== 'awaiting' ? ' · asked again' : '' }}
        </UiText>
        <!--
          Taking a request back, on the row. Only for a request that is outstanding: an approval
          is not a request any more, and GitHub has nothing to remove.
        -->
        <UiIconButton
          v-if="asked.includes(row.who)"
          :icon="busy === row.who ? 'icon-spinner' : 'icon-close'"
          size="sm"
          tone="muted"
          :disabled="!!busy"
          :aria-label="`Stop asking ${ row.who }`"
          @click="toggle(row.who)"
        />
      </Row>
    </Stack>
    <UiText
      v-else-if="!strip"
      as="p"
      size="sm"
      tone="muted"
    >
      Nobody asked yet
    </UiText>

    <!-- The picker: under the gear, or along the bottom of a phone's screen from the strip. -->
    <UiPopover
      :open="open"
      :anchor="anchorEl()"
      :sheet="strip && narrow"
      role="listbox"
      aria-label="Request reviewers"
      @close="close"
    >
      <!-- As a phone's bottom sheet it takes the screen's width, 10 in from each edge, not the popover's 360. -->
      <Box
        :pad="strip && narrow ? 4 : 2"
        :max-width="strip && narrow ? '' : '360px'"
        scroll="y"
        @keydown="onKey"
      >
        <Stack gap="2">
          <UiText
            size="xs"
            tone="muted"
          >
            Request up to {{ max }} reviewers
          </UiText>
          <UiInput
            ref="search"
            v-model="filter"
            placeholder="Type or choose a user"
            aria-label="Filter users"
          />
          <Box
            v-if="loading && !pool.length"
            pad="2"
          >
            <UiSpinner label="Reading the collaborators…" />
          </Box>
          <Stack
            ref="choices"
            gap="1"
          >
            <Card
              v-for="(choice, i) in choices"
              :key="choice.who"
              as="button"
              type="button"
              row
              interactive
              :selected="i === active || on.has(choice.who)"
              pad="2"
              gap="2"
              role="option"
              :data-active="i === active ? 'true' : undefined"
              :aria-selected="on.has(choice.who) ? 'true' : 'false'"
              :disabled="!!busy"
              @mouseenter="active = i"
              @click="toggle(choice.who)"
            >
              <UiIcon
                v-if="busy === choice.who"
                name="icon-spinner"
                size="xs"
                spin
              />
              <UiIcon
                v-else-if="on.has(choice.who)"
                name="icon-checkmark"
                size="xs"
                tone="done"
              />
              <UiText
                size="sm"
                :weight="on.has(choice.who) ? 'semibold' : 'normal'"
                truncate
              >
                {{ choice.who }}
              </UiText>
              <Spacer />
              <UiText
                v-if="choice.why"
                size="xs"
                tone="muted"
                truncate
              >
                {{ choice.why }}
              </UiText>
            </Card>
            <Box
              v-if="!choices.length && !loading"
              pad="2"
            >
              <UiText
                size="xs"
                tone="muted"
              >
                Nobody here matches “{{ filter }}”.
              </UiText>
            </Box>
          </Stack>
        </Stack>
      </Box>
    </UiPopover>

    <!-- Re-request all, and the host's face: one dialog, every eligible reviewer checked, one request. -->
    <UiModal
      v-if="rerequesting"
      :title="`Re-request review on #${ pr }`"
      @close="rerequesting = null"
    >
      <Stack
        gap="3"
        data-testid="pr-rerequest-dialog"
      >
        <Stack
          gap="2"
          role="group"
          aria-label="Who to ask again"
        >
          <UiCheckbox
            v-for="row in rerequesting.rows"
            :key="row.who"
            :model-value="rerequesting.picked.includes(row.who)"
            :label="`@${ row.who } · ${ $options.STATES[row.verdict].why }`"
            :disabled="rerequesting.busy"
            data-testid="pr-rerequest-pick"
            @update:model-value="(on) => pick(row.who, on)"
          />
        </Stack>
        <UiText
          as="p"
          size="sm"
          tone="muted"
        >
          GitHub notifies everyone you pick.
        </UiText>
      </Stack>
      <template #footer>
        <UiButton
          variant="primary"
          :disabled="!rerequesting.picked.length"
          :busy="rerequesting.busy"
          data-testid="pr-rerequest-confirm"
          @click="confirmRerequest"
        >
          {{ rerequestLabel }}
        </UiButton>
        <UiButton
          variant="secondary"
          :disabled="rerequesting.busy"
          @click="rerequesting = null"
        >
          Cancel
        </UiButton>
      </template>
    </UiModal>

    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Stack>
</template>
