<script>
// Picking reviewers for one of the person's PRs, for Next up's sheet (decision-sources.md §2.9): staged, where
// the PR view's Reviewers asks on every tick. A list row is not where a stray tap should reach GitHub, so here
// a tick only stages a name; the sheet's footer calls `request`, which asks once, naming everybody, and then
// asks each of them. The top suggestion starts ticked (next-up.mjs PRESELECT_TOP_REVIEWER), which writes
// nothing.
//
// The suggestions are the ones the rest of Dev makes: who already knows the change (commented,
// reviewed: workspace-rail's reviewersItem sources), who the person asked on their other open PRs (the
// ask-reviewers card's source), who they ask most (github.ts topReviewers), then every collaborator
// (reviewerPool). All reads; nothing is requested until Request is confirmed.
import {
  Stack, UiBadge, UiBanner, UiCheckbox, UiDialog, UiInput, UiList, UiListRow, UiSkeleton, UiText,
} from '../../../ui';
import AskMixin from '../../ask';
import { requestReviewers, reviewerPool, topReviewers } from '../../../github';
import { prDetail, amendPrReviewers } from '../../../reviews';
import { requireSetup } from '../../../home/setup-gate';
import { home } from '../../../home/home-data';
import { PRESELECT_TOP_REVIEWER } from '../../../next-up.mjs';
import {
  reviewerChoices, namesList, askedSentence,
} from './next-up-views.mjs';

/** How many rows show before the filter is the way to the rest; the filter itself only above FILTER_FROM people. */
const SHOWN = 8;
const FILTER_FROM = 8;

export default {
  name: 'NextUpReviewerPicker',

  components: {
    Stack, UiBadge, UiBanner, UiCheckbox, UiDialog, UiInput, UiList, UiListRow, UiSkeleton, UiText,
  },

  mixins: [AskMixin],

  props: {
    repo: {
      type:     String,
      required: true,
    },
    number: {
      type:     Number,
      required: true,
    },
    /** The PR's author, whom GitHub refuses a request to. */
    author: {
      type:    String,
      default: '',
    },
    /** Who is asked already, from the queue's copy of the PR. */
    asked: {
      type:    Array,
      default: () => [],
    },
  },

  emits: ['done'],

  data() {
    return {
      detail:    null,
      frequent:  [],
      pool:      [],
      loading:   true,
      picked:    [],
      filter:    '',
      requesting: false,
      error:     '',
      /** Asked by this picker, for a partial failure: they are on it now, whatever the rest did. */
      askedNow:  [],
    };
  },

  computed: {
    stand() {
      return reviewerChoices({
        detail:   this.detail,
        mine:     home.queue.work?.mine || [],
        number:   this.number,
        frequent: this.frequent,
        pool:     this.pool,
        author:   this.author,
        asked:    [...this.asked, ...this.askedNow],
      });
    },

    shown() {
      const needle = this.filter.trim().replace(/^@/, '').toLowerCase();
      const rows = this.stand.choices.filter((c) => !needle || c.who.toLowerCase().includes(needle));

      return needle ? rows : rows.slice(0, SHOWN);
    },

    hidden() {
      return this.filter.trim() ? 0 : Math.max(0, this.stand.choices.length - SHOWN);
    },

    filtered() {
      return this.stand.choices.length > FILTER_FROM;
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      const [detail, frequent, pool] = await Promise.all([
        prDetail(this.number, this.repo).catch(() => null),
        topReviewers(this.repo, 5).catch(() => []),
        reviewerPool(this.repo).catch(() => []),
      ]);

      this.detail = detail;
      this.frequent = frequent || [];
      this.pool = pool || [];
      this.loading = false;
      const top = this.stand.choices.find((c) => c.recommended);

      if (PRESELECT_TOP_REVIEWER && top && !this.picked.length) {
        this.picked = [top.who];
      }
    },

    /** The first suggestion's box, in view and holding the keyboard. */
    land() {
      const row = this.$refs.choices?.[0];
      const el = row?.$el || row;
      const box = el?.querySelector?.('input[type="checkbox"]');

      el?.scrollIntoView?.({ block: 'center' });
      (box || el)?.focus?.({ preventScroll: true });
    },

    namesListOf(logins) {
      return namesList(logins);
    },

    isPicked(who) {
      return this.picked.includes(who);
    },

    /** A tick stages a name and nothing else. */
    toggle(who, on) {
      if (on && !this.picked.includes(who)) {
        if (this.picked.length >= this.stand.room) {
          this.error = `A pull request takes at most ${ this.stand.room + this.stand.asked.length } reviewers.`;

          return;
        }
        this.picked = [...this.picked, who];
      } else if (!on) {
        this.picked = this.picked.filter((name) => name !== who);
      }
      this.error = '';
    },

    async request() {
      if (this.requesting) {
        return;
      }
      if (!this.picked.length) {
        this.land();

        return;
      }
      const logins = [...this.picked];

      if (!await requireSetup(['github'], `Asking for a review on #${ this.number } is done on GitHub as you.`)) {
        return;
      }
      const yes = await this.askQuestion({
        title:        `Ask ${ namesList(logins) } to review #${ this.number }?`,
        message:      `GitHub asks ${ namesList(logins) }, as you, to review ${ this.repo }#${ this.number }.`,
        confirmLabel: 'Request',
      });

      if (!yes) {
        return;
      }
      this.requesting = true;
      this.error = '';
      const refused = {};

      // One request per login, so one refusal (somebody outside the repository) does not take the
      // others down with it.
      for (const login of logins) {
        try {
          const answer = await requestReviewers(this.repo, this.number, [login]);

          if (answer.refused[login]) {
            refused[login] = answer.refused[login];
          } else {
            this.askedNow = [...this.askedNow, login];
          }
        } catch (e) {
          refused[login] = e?.message || String(e);
        }
      }
      this.requesting = false;
      const asked = logins.filter((login) => !refused[login]);

      if (asked.length) {
        amendPrReviewers(this.number, [...this.asked, ...this.askedNow], this.repo);
      }
      this.picked = logins.filter((login) => refused[login]);
      if (Object.keys(refused).length) {
        this.error = `${ Object.entries(refused).map(([who, why]) => `@${ who } could not be asked: ${ why }`).join(' ') }${ asked.length ? ` ${ askedSentence(asked, this.number) }.` : '' }`;

        return;
      }
      this.$emit('done', askedSentence(asked, this.number));
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-reviewers"
  >
    <UiText
      v-if="stand.asked.length || stand.approved.length"
      as="p"
      size="sm"
    >
      <template v-if="stand.asked.length">
        Asked already: {{ namesListOf(stand.asked) }}.
      </template>
      <template v-if="stand.approved.length">
        Approved: {{ namesListOf(stand.approved) }}.
      </template>
    </UiText>
    <UiInput
      v-if="filtered"
      v-model="filter"
      placeholder="Filter by login"
      aria-label="Filter reviewers by login"
    />
    <Stack
      v-if="loading"
      gap="2"
    >
      <UiSkeleton
        v-for="n in 4"
        :key="n"
        size="control"
      />
    </Stack>
    <UiText
      v-else-if="!shown.length"
      as="p"
      size="sm"
    >
      {{ filter ? 'Nobody here matches.' : 'Nobody to suggest: no collaborators could be read for this repository.' }}
    </UiText>
    <UiList
      v-else
      label="People who could review it"
    >
      <UiListRow
        v-for="c in shown"
        ref="choices"
        :key="c.who"
        data-testid="next-up-reviewer-choice"
      >
        <template #title>
          <UiCheckbox
            :model-value="isPicked(c.who)"
            :label="`@${ c.who }`"
            :data-next-up-focus="c === shown[0] ? 'first-suggestion' : null"
            @update:model-value="toggle(c.who, $event)"
          />
        </template>
        <template
          v-if="c.why || c.recommended"
          #meta
        >
          <UiBadge
            v-if="c.recommended"
            size="xs"
            tone="accent"
          >
            Suggested
          </UiBadge>
          <UiText
            v-if="c.why"
            size="xs"
            tone="muted"
          >
            {{ c.why }}
          </UiText>
        </template>
      </UiListRow>
    </UiList>
    <UiText
      v-if="hidden"
      size="xs"
      tone="muted"
    >
      {{ hidden }} more: filter by login to find them.
    </UiText>
    <UiBanner
      v-if="error"
      color="error"
    >
      {{ error }}
    </UiBanner>
    <UiText
      v-if="picked.length"
      size="sm"
      role="status"
    >
      To ask: {{ namesListOf(picked) }}
    </UiText>
    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Stack>
</template>
