<script>
/**
 * The Workbench's Snoozed section (snooze-reasons.mjs, 2026-12-02: "it does not necessarily make it disappear but goes
 * in a separate section called Snoozed"): after the sections, the cards asleep, under each reason (the most recently
 * used first) and then those snoozed for a while, one row each with Unsnooze. Edit reasons opens the reasons.
 */
import {
  Row, Spacer, Stack, UiBadge, UiButton, UiDot, UiHeading, UiLink, UiList, UiListRow, UiText,
} from '../../ui';
import { agoOf } from '../../assistant-feed.mjs';

export default {
  name: 'SnoozedSection',

  components: {
    Row, Spacer, Stack, UiBadge, UiButton, UiDot, UiHeading, UiLink, UiList, UiListRow, UiText,
  },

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
  },

  emits: ['unsnooze', 'edit'],

  computed: {
    total() {
      return this.groups.reduce((n, g) => n + g.items.length, 0);
    },
  },

  methods: {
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
    gap="3"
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
        Back by itself when someone else comments, reviews or pushes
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
    <Stack
      v-for="group in groups"
      :key="group.id"
      gap="1"
      :data-testid="`workbench-snoozed-${ group.id }`"
    >
      <Row
        gap="2"
        align="center"
      >
        <UiBadge
          v-if="group.id !== '~time'"
          size="sm"
          :color="group.color"
          data-testid="workbench-snoozed-reason"
        >
          {{ group.name }}
        </UiBadge>
        <UiText
          v-else
          size="xs"
          weight="semibold"
          tone="muted"
        >
          {{ group.name }}
        </UiText>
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
          <template #meta>
            <UiText
              size="xs"
              tone="muted"
            >
              <template v-if="refOf(entry.item) && entry.item.url">
                <UiLink
                  :href="entry.item.url"
                  external
                  tone="muted"
                >{{ refOf(entry.item) }}</UiLink> ·
              </template>
              {{ whenOf(entry) }}
            </UiText>
          </template>
          <template #actions>
            <UiButton
              variant="secondary"
              size="small"
              :aria-label="`Unsnooze ${ titleOf(entry.item) }`"
              data-testid="workbench-snoozed-unsnooze"
              @click="$emit('unsnooze', entry.item)"
            >
              Unsnooze
            </UiButton>
          </template>
        </UiListRow>
      </UiList>
    </Stack>
  </Stack>
</template>
