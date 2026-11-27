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
// decides when to read GitHub again.
import { requestReviewers, removeReviewers, reviewerPool, topReviewers } from '../../github';
import { requireSetup } from '../../setup-status';
import {
  Box,
  Card,
  Row,
  Spacer,
  Stack,
  UiBadge,
  UiIcon,
  UiIconButton,
  UiInput,
  UiLink,
  UiPopover,
  UiSpinner,
  UiText,
} from '../../ui';

/** GitHub's own ceiling on one pull request, and what its panel says. */
const MAX = 15;

export default {
  name: 'Reviewers',

  components: {
    Box,
    Card,
    Row,
    Spacer,
    Stack,
    UiBadge,
    UiIcon,
    UiIconButton,
    UiInput,
    UiLink,
    UiPopover,
    UiSpinner,
    UiText,
  },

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
     * `{ who, state }` - reviewed and not approved: `CHANGES_REQUESTED` or `COMMENTED`, their latest
     * verdict. Without these a pull request whose only reviewer asked for changes said nobody had
     * been asked to review it, which is the opposite of where it stands.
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

    /** Render the typeahead picker inline (e.g. inside a modal) rather than behind a gear popover. */
    inline: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['changed', 'error'],

  /** Each row's state, as its icon and its words say it. */
  STATES: {
    approved:  {
      icon: 'icon-checkmark', tone: 'done', title: 'Approved these changes', label: 'approved'
    },
    changes:   {
      icon: 'icon-error', tone: 'error', title: 'Requested changes', label: 'requested changes'
    },
    commented: {
      icon: 'icon-comment', tone: 'muted', title: 'Commented without a verdict', label: 'commented'
    },
    awaiting:  {
      icon: 'icon-dot-open', tone: 'muted', title: 'Has not reviewed yet', label: 'not reviewed yet'
    },
  },

  mounted() {
    if (this.inline) {
      this.loadPool();
      this.$nextTick(() => this.$refs.search?.focus?.());
    }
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

      return [
        ...this.approved.map((who) => ({ who, state: 'approved' })),
        ...this.reviewed.filter((r) => !seen.has(r.who)).map((r) => ({ who: r.who, state: r.state === 'CHANGES_REQUESTED' ? 'changes' : 'commented' })),
        ...this.asked.filter((who) => !seen.has(who) && !verdict(who)).map((who) => ({ who, state: 'awaiting' })),
      ];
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
       * `richard-cox` the panel would show that row and an "ask anyway" row for `ric`. Nothing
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
      const anchor = (this.$refs.block?.$el || this.$refs.block)?.getBoundingClientRect?.();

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
  },
};
</script>

<template>
  <Stack
    ref="block"
    :gap="inline ? 3 : 2"
  >
    <!-- The heading and the one control, as GitHub has them: the gear is the way in. -->
    <Row
      v-if="!inline"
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

    <Row
      v-if="rows.length && inline"
      gap="2"
      wrap
    >
      <Card
        v-for="row in rows"
        :key="row.who"
        row
        pad="1"
        gap="2"
        tone="raised"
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
          <UiText size="xs">
            {{ row.who }}
          </UiText>
        </UiLink>
        <UiIcon
          :name="$options.STATES[row.state].icon"
          size="xs"
          :tone="$options.STATES[row.state].tone"
          :title="$options.STATES[row.state].title"
        />
        <UiIconButton
          v-if="asked.includes(row.who)"
          :icon="busy === row.who ? 'icon-spinner' : 'icon-close'"
          size="sm"
          tone="muted"
          :disabled="!!busy"
          :aria-label="`Stop asking ${ row.who }`"
          @click="toggle(row.who)"
        />
      </Card>
    </Row>
    <Stack
      v-else-if="rows.length"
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
      v-else
      as="p"
      size="sm"
      tone="muted"
    >
      {{ inline ? `No reviewers assigned yet — pick up to ${ max } below.` : 'No reviewers assigned yet' }}
    </UiText>

    <Stack
      v-if="inline"
      gap="3"
      @keydown="onKey"
    >
      <UiInput
        ref="search"
        v-model="filter"
        icon="icon-search"
        placeholder="Search collaborators or type a GitHub handle…"
        aria-label="Filter users"
      />
      <Box
        bordered
        radius="ctl"
        tone="surface"
        pad="2"
        scroll="y"
        role="listbox"
        aria-label="Request reviewers"
      >
        <Box
          v-if="loading && !pool.length"
          pad="3"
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
            <UiBadge
              size="xs"
              tone="muted"
            >
              {{ initial(choice.who) }}
            </UiBadge>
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
            pad="3"
          >
            <UiText
              size="sm"
              tone="muted"
            >
              Nobody here matches “{{ filter }}”.
            </UiText>
          </Box>
        </Stack>
      </Box>
    </Stack>

    <UiPopover
      v-else
      :open="open"
      :anchor="$refs.block?.$el || $refs.block"
      role="listbox"
      aria-label="Request reviewers"
      @close="close"
    >
      <Box
        pad="2"
        max-width="360px"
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
  </Stack>
</template>
