<script>
// What waits in line, one thin row each: its place, what it is and how long it has waited, with its one button on a
// desktop. On a phone a row is one press, which opens its actions: thirteen buttons at full width would be a page of them.
import {
  Row, Stack, UiActionSheet, UiBanner, UiDialog, UiIcon, UiLink, UiLinkAction, UiList, UiListRow, UiNavItem, UiText,
} from '../../ui';
import ask from '../ask';
import RoomAction from './RoomAction.vue';
import { NarrowMixin } from '../../design/narrow';
import { subscribeNow } from '../../now';
import { lineNow, room, roomAct } from '../../room';
import {
  roomAboutWords, roomEntryAction, roomNamed, roomPlace, roomPlaceHint, roomSince, roomWhose,
} from '../../room-words.mjs';
import { BLANK_CLUSTER, DEV_PRODUCT, WORKSPACE_ROUTE } from '../../config/constants';

export default {
  name: 'RoomLine',

  components: {
    RoomAction, Row, Stack, UiActionSheet, UiBanner, UiDialog, UiIcon, UiLink, UiLinkAction, UiList, UiListRow, UiNavItem, UiText,
  },

  mixins: [ask, NarrowMixin],

  props: {
    /** The waiting things, in the order they are drawn. */
    lines: { type: Array, required: true },
    /** How many show before "Show 10 more". */
    first: { type: Number, default: 3 },
    /** What each is about, by its workspace, when the page knows more than the line says ("Menu stays open after Escape"). */
    about: { type: Object, default: () => ({}) },
  },

  data() {
    return {
      all: false, now: Date.now(), error: '',
      /** A phone's pressed row, whose actions are up. */
      picked: null,
    };
  },

  computed: {
    rows() {
      const hint = roomPlaceHint(room.capacity);

      return this.lines.map((given) => {
        const line = lineNow(given);

        return {
          line,
          hint,
          place:  roomPlace(line),
          about:  [roomWhose(line), roomAboutWords(line) || this.about[line.workspace] || line.about || ''].filter(Boolean).join(' · '),
          waited: roomSince(line.since, this.now),
          to:     line.workspace ? {
            name:   WORKSPACE_ROUTE,
            params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: line.workspace },
            // At the chat that waits (workspace-link.mjs), which can be any of the workspace's.
            ...(line.wake ? { query: { open: 'conversation', focus: line.conversation } } : {}),
          } : null,
        };
      });
    },

    shown() {
      return this.all ? this.rows : this.rows.slice(0, this.first);
    },

    /** The pressed row's actions, with the way to its page after what is most likely. */
    sheet() {
      if (!this.picked) {
        return [];
      }
      const action = roomEntryAction(lineNow(this.picked.line));
      const [face, ...menu] = action ? [action.face, ...action.menu] : [];

      return [...(face ? [face] : []), ...(this.picked.to ? [{ id: 'open', label: 'Open it' }] : []), ...menu];
    },
  },

  mounted() {
    this.stopClock = subscribeNow(60_000, (t) => {
      this.now = t;
    });
  },

  beforeUnmount() {
    this.stopClock?.();
  },

  methods: {
    async act(id) {
      const { line, to } = this.picked;

      this.picked = null;
      if (id === 'open') {
        this.$router.push(to);

        return;
      }
      this.error = '';
      try {
        await roomAct(id, line, (question) => this.askText(question));
      } catch (e) {
        this.error = `${ roomNamed(line) }: ${ e?.message || e }`;
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="2"
    data-testid="dev-room-line"
  >
    <UiBanner
      v-if="error"
      color="error"
      closable
      :label="error"
      @close="error = ''"
    />
    <Stack
      v-if="narrow"
      gap="0"
    >
      <UiNavItem
        v-for="row in shown"
        :key="row.line.id"
        as="button"
        tall
        aria-haspopup="dialog"
        data-testid="dev-room-line-row"
        @click="picked = row"
      >
        <template #name>
          <UiText
            tone="waiting"
            tabular
          >
            {{ row.place }}
          </UiText>
          {{ row.line.what }}
          <UiText tone="muted">
            {{ row.about }}
          </UiText>
        </template>
        <template
          v-if="row.waited"
          #detail
        >
          {{ row.waited }}
        </template>
        <template #trail>
          <UiIcon
            name="icon-chevron-right"
            size="sm"
            tone="muted"
          />
        </template>
      </UiNavItem>
    </Stack>
    <UiList
      v-else
      label="In line"
    >
      <UiListRow
        v-for="row in shown"
        :key="row.line.id"
        lead-width="40px"
        data-testid="dev-room-line-row"
      >
        <template #lead>
          <UiText
            tone="waiting"
            tabular
            nowrap
            :title="row.hint"
          >
            {{ row.place }}
          </UiText>
        </template>
        <template #title>
          <Row
            gap="2"
            align="baseline"
          >
            <UiLink
              v-if="row.to"
              :to="row.to"
              tone="default"
            >
              <UiText
                weight="medium"
                nowrap
              >
                {{ row.line.what }}
              </UiText>
            </UiLink>
            <UiText
              v-else
              weight="medium"
            >
              {{ row.line.what }}
            </UiText>
            <UiText
              v-if="row.about"
              tone="muted"
              truncate
            >
              {{ row.about }}
            </UiText>
          </Row>
        </template>
        <template #actions>
          <Row
            gap="3"
            align="center"
          >
            <UiText
              size="sm"
              tone="muted"
              tabular
              nowrap
            >
              {{ row.waited }}
            </UiText>
            <RoomAction
              :line="row.line"
              @failed="error = $event"
            />
          </Row>
        </template>
      </UiListRow>
    </UiList>
    <Row v-if="rows.length > shown.length">
      <UiLinkAction
        data-testid="dev-room-line-more"
        @click="all = true"
      >
        Show {{ rows.length - shown.length }} more
      </UiLinkAction>
    </Row>
    <UiActionSheet
      v-if="picked"
      :title="picked.line.what"
      :description="picked.about"
      :items="sheet"
      @pick="act"
      @close="picked = null"
    />
    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="asking.answer(true, $event)"
      @cancel="asking.answer(false)"
    />
  </Stack>
</template>
