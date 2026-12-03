<script>
/**
 * The Workbench's Snoozed section (snooze-reasons.mjs, 2026-12-02: "it does not necessarily make it disappear but goes
 * in a separate section called Snoozed"): after the sections, the cards asleep, under each reason (the most recently
 * used first) and then those snoozed for a while, one row each with Unsnooze. Edit reasons opens the reasons.
 */
import {
  Box, Row, Spacer, Stack, UiBadge, UiButton, UiDot, UiHeading, UiLink, UiList, UiListRow, UiSplitButton, UiText,
} from '../../ui';
import { agoOf } from '../../assistant-feed.mjs';
import { reasonSnoozable } from '../../snooze-reasons.mjs';
import { NarrowMixin } from '../../design/narrow';

export default {
  name: 'SnoozedSection',

  components: {
    Box, Row, Spacer, Stack, UiBadge, UiButton, UiDot, UiHeading, UiLink, UiList, UiListRow, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** snoozedGroups: `{ id, name, items: [{ item, at?, until? }] }` each. */
    groups: {
      type:    Array,
      default: () => [],
    },
    /** A card's title as the Workbench draws it. */
    titleOf: {
      type:    Function,
      default: (item) => item?.title || '',
    },
    /** Whether the person has reasons to edit. */
    editable: {
      type:    Boolean,
      default: false,
    },
    now: {
      type:    Number,
      default: () => Date.now(),
    },
    /** What the last press here did, `{ text, undo? }`, or null: said under the heading, with Undo. */
    note: {
      type:    Object,
      default: null,
    },
  },

  emits: ['unsnooze', 'edit', 'change', 'done'],

  computed: {
    /** Where a row's control goes: beside it on a desktop, under it on a phone. */
    actionsSlot() {
      return this.narrow ? 'detail' : 'actions';
    },

    total() {
      return this.groups.reduce((n, g) => n + g.items.length, 0);
    },

    /** When they come back: on a change for a reason, at their time for a while (the design review: say both when both are here). */
    backSay() {
      const reasons = this.groups.some((g) => g.id !== '~time');
      const timed = this.groups.some((g) => g.id === '~time');

      if (reasons && timed) {
        return 'Each comes back on a new commit, someone else’s comment or review, or when its time is up';
      }

      return reasons ? 'Each comes back on a new commit, or someone else’s comment or review' : 'Each comes back when its time is up';
    },
  },

  methods: {
    /** An agent's question is only ever snoozed for a while: no reason for it. */
    reasonable(item) {
      return reasonSnoozable(item);
    },

    /** A row's caret: its reason (to change, or to give a timed one), then Done. None for an agent's question. */
    rowMenu(item, group) {
      if (!this.reasonable(item)) {
        return [];
      }

      return [
        {
          id: 'change', label: group.id === '~time' ? 'Add a reason…' : 'Change reason…', testid: 'workbench-snoozed-change',
        },
        { id: 'done', label: 'Done', testid: 'workbench-snoozed-done' },
      ];
    },

    pick(item, id) {
      if (id === 'unsnooze') {
        this.$emit('unsnooze', item);
      } else if (id === 'change' || id === 'done') {
        this.$emit(id, item);
      }
    },

    refOf(item) {
      return item?.repo && item?.number ? `${ String(item.repo).replace(/^[^/]+\//, '') }#${ item.number }` : '';
    },

    whenOf(entry) {
      if (entry.until) {
        const until = new Date(entry.until);

        return Number.isNaN(until.getTime()) ? '' : `until ${ until.toLocaleString(undefined, {
          weekday: 'short', hour: 'numeric', minute: '2-digit',
        }) }`;
      }

      return entry.at ? `snoozed ${ agoOf(entry.at, this.now) }` : '';
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    tabindex="-1"
    aria-label="Snoozed"
    data-testid="workbench-section-snoozed"
  >
    <Row
      gap="2"
      align="center"
      wrap
    >
      <UiDot color="var(--status-idle)" />
      <UiHeading :level="3">
        Snoozed
      </UiHeading>
      <UiBadge size="sm">
        {{ total }}
      </UiBadge>
      <UiText
        size="xs"
        tone="muted"
      >
        {{ backSay }}
      </UiText>
      <Spacer />
      <UiButton
        v-if="editable"
        variant="link"
        size="small"
        flush
        data-testid="workbench-snoozed-edit"
        @click="$emit('edit')"
      >
        Edit reasons
      </UiButton>
    </Row>
    <!-- The same row a card's outcome is (✓ what happened, Undo at its end), so both read as one thing (the design review). -->
    <Box
      v-if="note"
      bordered
      radius="card"
      pad="3"
      role="status"
      data-testid="workbench-snoozed-note"
    >
      <Row
        gap="2"
        align="center"
      >
        <UiText size="sm">
          {{ note.text }}
        </UiText>
        <Spacer />
        <UiButton
          v-if="note.undo"
          variant="link"
          size="small"
          flush
          data-testid="workbench-snoozed-undo"
          @click="note.undo($event)"
        >
          Undo
        </UiButton>
      </Row>
    </Box>
    <Stack
      v-for="group in groups"
      :key="group.id"
      gap="2"
      :data-testid="`workbench-snoozed-${ group.id }`"
    >
      <Row
        gap="2"
        align="center"
      >
        <!-- A reason in its color, as on a card; the timed ones as a plain label of the same shape. -->
        <UiBadge
          size="sm"
          :color="group.color || ''"
          data-testid="workbench-snoozed-reason"
        >
          {{ group.name }}
        </UiBadge>
        <UiText
          size="xs"
          tone="muted"
          tabular
        >
          {{ group.items.length }}
        </UiText>
      </Row>
      <UiList
        boxed
        :label="`Snoozed: ${ group.name }`"
      >
        <UiListRow
          v-for="entry in group.items"
          :key="entry.item.key"
          muted
          data-testid="workbench-snoozed-row"
        >
          <template #title>
            <UiText
              size="sm"
              weight="medium"
            >
              {{ titleOf(entry.item) }}
            </UiText>
          </template>
          <!-- The reference is the link to GitHub (a linked title is padded for a finger on a phone and ran into this line). -->
          <template #meta>
            <UiText
              size="xs"
              tone="muted"
            >
              <template v-if="refOf(entry.item) && entry.item.url">
                <UiLink
                  :href="entry.item.url"
                  external
                >{{ refOf(entry.item) }}</UiLink> ·
              </template>
              {{ whenOf(entry) }}
            </UiText>
          </template>
          <!--
            One control per row (the design review's fifth round): Unsnooze, and its caret with the reason (change it, or give
            a timed one one) and Done. Beside the row on a desktop, so every Unsnooze is in one column; under it on a phone.
          -->
          <template #[actionsSlot]>
            <!-- As wide as its words, beside the row or under it (the design review: full-width on a phone, it filled the section). -->
            <Row>
            <UiSplitButton
              v-if="rowMenu(entry.item, group).length"
              variant="secondary"
              small
              fit
              :options="[{ id: 'unsnooze', label: 'Unsnooze' }]"
              value="unsnooze"
              label="Unsnooze"
              :menu="rowMenu(entry.item, group)"
              :more-label="`More for ${ titleOf(entry.item) }`"
              testid="workbench-snoozed-unsnooze"
              @pick="pick(entry.item, $event)"
            >
              Unsnooze
            </UiSplitButton>
            <UiButton
              v-else
              variant="secondary"
              size="small"
              :aria-label="`Unsnooze ${ titleOf(entry.item) }`"
              data-testid="workbench-snoozed-unsnooze"
              @click="$emit('unsnooze', entry.item)"
            >
              Unsnooze
            </UiButton>
            </Row>
          </template>
        </UiListRow>
      </UiList>
    </Stack>
  </Stack>
</template>
