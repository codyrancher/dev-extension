<script>
// What a Next up card shows to resolve it, under its title and prep line (resolve-in-card.md §3): a review's
// description lead and failing CI, the newest reply since your review, the drafted replies each with its ✓,
// a merge's checks and conflicts, the failing checks each flaky or real, the reviewers to ask as chips.
// next-up.mjs cardContent decides what; this draws it, and its presses are the host's to run (nothing here
// reads or writes).
import {
  Row, Stack, UiBadge, UiButton, UiChip, UiIconButton, UiQuote, UiText,
} from '../../../ui';

export default {
  name: 'NextUpCardBody',

  components: {
    Row, Stack, UiBadge, UiButton, UiChip, UiIconButton, UiQuote, UiText,
  },

  props: {
    /** cardContent's answer. */
    content: {
      type:     Object,
      required: true,
    },
    /** The drafted replies on show (next-up.mjs visibleDrafts). */
    drafts: {
      type:    Array,
      default: () => [],
    },
    /** How many more wait behind "N more" (none on a phone, which steps through them one at a time). */
    hidden: {
      type:    Number,
      default: 0,
    },
    /** A phone's one draft: "2 of 3". */
    place: {
      type:    String,
      default: '',
    },
    /** The reviewers chosen on the chips, by login. */
    picked: {
      type:    Array,
      default: () => [],
    },
    /** A phone: passages a line shorter, so the card stays inside its height budget. */
    narrow: {
      type:    Boolean,
      default: false,
    },
    /** The draft whose ✓ is being saved, by id. */
    busy: {
      type:    [Number, String],
      default: '',
    },
  },

  emits: ['toggle-draft', 'more-drafts', 'pick'],

  computed: {
    /**
     * A reply's lines: two, or one while more drafts wait behind "N more" (and on a phone), so the card at
     * rest stays inside its 240 (260 on a phone) height budget.
     */
    replyLines() {
      return this.narrow || this.hidden ? 1 : 2;
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-card-body"
  >
    <Row
      v-if="content.summary || content.badge"
      gap="3"
      align="center"
    >
      <UiText
        v-if="content.summary"
        truncate
        tone="secondary"
        data-testid="next-up-summary"
      >
        {{ content.summary }}
      </UiText>
      <UiBadge
        v-if="content.badge"
        :tone="content.badge.tone"
        size="sm"
      >
        {{ content.badge.label }}
      </UiBadge>
    </Row>

    <UiQuote
      v-if="content.quote"
      :lines="1"
      :cite="content.quote.who ? `@${ content.quote.who }, the newest reply:` : 'The newest reply:'"
      data-testid="next-up-quote"
    >
      “{{ content.quote.text }}”
    </UiQuote>

    <template v-if="content.drafts">
      <UiQuote
        v-for="draft in drafts"
        :key="draft.id"
        :lines="replyLines"
        data-testid="next-up-draft"
      >
        <template
          v-if="draft.who || draft.said || place"
          #cite
        >
          {{ place ? `${ place } · ` : '' }}{{ draft.who ? `@${ draft.who }` : 'Their comment' }}{{ draft.said ? `: “${ draft.said }”` : '' }}
        </template>
        Reply: {{ draft.reply }}
        <template #trail>
          <UiIconButton
            icon="icon-checkmark"
            size="sm"
            :tone="draft.good ? 'accent' : 'muted'"
            :active="draft.good"
            :disabled="busy === draft.id"
            :aria-pressed="draft.good ? 'true' : 'false'"
            :aria-label="draft.good ? `Marked good: the reply to ${ draft.who ? `@${ draft.who }` : 'this comment' }. Press to unmark` : `Mark good: the reply to ${ draft.who ? `@${ draft.who }` : 'this comment' }`"
            data-testid="next-up-draft-good"
            @click="$emit('toggle-draft', draft)"
          />
        </template>
      </UiQuote>
      <Row v-if="hidden">
        <UiButton
          variant="link"
          size="small"
          data-testid="next-up-drafts-more"
          @click="$emit('more-drafts')"
        >
          {{ hidden }} more
        </UiButton>
      </Row>
    </template>

    <UiText
      v-if="content.line"
      truncate
      tone="secondary"
      data-testid="next-up-line"
    >
      {{ content.line }}
    </UiText>

    <UiQuote
      v-if="content.error"
      mono
      :lines="1"
      data-testid="next-up-error"
    >
      {{ content.error }}
    </UiQuote>

    <UiQuote
      v-for="check in content.checks || []"
      :key="check.name"
      mono
      :lines="1"
      data-testid="next-up-check"
    >
      <template #cite>
        <UiText
          truncate
          size="sm"
          weight="semibold"
        >
          {{ check.name }}
        </UiText>
        <UiBadge
          :tone="check.flaky ? 'attention' : 'error'"
          size="xs"
        >
          {{ check.flaky ? 'flaky' : 'real' }}
        </UiBadge>
      </template>
      {{ check.line || 'Its failing line was not read.' }}
    </UiQuote>

    <Row
      v-if="content.people"
      gap="3"
      wrap
      role="group"
      aria-label="Reviewers to ask"
    >
      <UiChip
        v-for="person in content.people"
        :key="person.login"
        :selected="picked.includes(person.login)"
        :title="person.why"
        :aria-pressed="picked.includes(person.login) ? 'true' : 'false'"
        :aria-label="`@${ person.login }: ${ person.why }`"
        data-testid="next-up-reviewer"
        @click="$emit('pick', person.login)"
      >
        @{{ person.login }}
      </UiChip>
    </Row>
  </Stack>
</template>
