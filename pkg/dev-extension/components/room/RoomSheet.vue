<script>
// The one sheet about a Rancher that is busy or full (designs/capacity/design.md, sections 2, 3 and 5): why, what was
// pressed and its place in line, and what uses the most, with Pause. Mounted once, in the shell; it opens by itself for
// a press that has to wait, once in a busy spell (room.ts), and from Make room, the sidebar's sign and the bell.
//
// Everything pressed is in line already, so closing it loses nothing. While it is open its rows keep their places: only
// the numbers change, and a new row goes to the end.
import {
  Divider, Row, Stack, UiBanner, UiButton, UiDialog, UiDisclosure, UiLinkAction, UiList, UiListRow, UiModal, UiProgressBar, UiSkeleton, UiStatusLine, UiText,
} from '../../ui';
import ask from '../ask';
import SetupAction from '../setup/SetupAction.vue';
import RoomLine from './RoomLine.vue';
import RoomUser from './RoomUser.vue';
import { subscribeNow } from '../../now';
import {
  closeRoom, levelNow, lineLeft, lineNow, linesNow, openRoomPreview, pause, readRoomAgain, room, startNow, takeOut, watchRoom,
} from '../../room';
import {
  ROOM_USERS_UNREAD, roomBar, roomPressedWords, roomSheetAction, roomSheetWords, roomUserKey, roomUsers, roomUsersTurned,
} from '../../room-words.mjs';

/** How long a pause may take to free its room before the sheet asks for another. */
const MAKING_MS = 60_000;
/** The share at which an idle one that had left the reading counts as using something again: at 1% it comes and goes. */
const BACK_SHARE = 2;

export default {
  name: 'RoomSheet',

  components: {
    Divider, RoomLine, RoomUser, Row, SetupAction, Stack, UiBanner, UiButton, UiDialog, UiDisclosure, UiLinkAction, UiList, UiListRow, UiModal, UiProgressBar, UiSkeleton, UiStatusLine, UiText,
  },

  mixins: [ask],

  data() {
    return {
      room,
      now:     Date.now(),
      busy:    false,
      error:   '',
      /** "Show them": the pressed things by name. */
      showing: false,
      /** "Show 4 more": every row of what uses the most. */
      all:     false,
      /** The largest users as they were first drawn, `{ key, idle }`, and what each was when last seen. */
      order:   [],
      seen:    {},
      /** The keys of those that use too little by now to be in the reading. */
      gone:    [],
      /** One of them turned from idle to in use or back, so neither caption is drawn until it is opened again. */
      turned:  false,
      /** Row key -> `{ state, why }` of its pause. */
      pausing: {},
      /** What one was paused for less than MAKING_MS ago, as `none` calls it. */
      freeing: '',
      reading: false,
    };
  },

  computed: {
    open() {
      return this.room.sheet.open;
    },

    /** It was read, and says what is so: not a reading that failed, nor one that says it could not tell. */
    known() {
      return this.room.state === 'read' && !this.room.capacity?.note;
    },

    /** What was started and has no room, when the sheet is about that and not about how busy this Rancher is. */
    none() {
      return this.room.sheet.none;
    },

    eased() {
      return this.known && (this.none ? this.room.sheet.found : levelNow() === 'ok');
    },

    /** A pause for the one thing is on its way, or its room is still being freed. */
    making() {
      return !!this.none && (this.freeing === this.none || Object.values(this.pausing).some((it) => it?.state === 'pausing'));
    },

    level() {
      return levelNow() === 'ok' ? this.room.sheet.level : levelNow();
    },

    words() {
      return roomSheetWords({
        level: this.level, reason: this.known ? this.room.capacity.reason : this.room.sheet.reason, capacity: this.known ? this.room.capacity : null, eased: this.eased, none: this.none, making: this.making,
      });
    },

    bar() {
      return this.known ? roomBar(this.room.capacity) : null;
    },

    unreadWords() {
      return ROOM_USERS_UNREAD;
    },

    /** What was just pressed and still waits. */
    pressed() {
      return this.room.sheet.pressed.filter((line) => !lineLeft(line)).map(lineNow);
    },

    /** What the line under the words is about: what was pressed, else everything of the person's that waits. */
    waiting() {
      return this.pressed.length ? this.pressed : linesNow();
    },

    waitingWords() {
      return this.eased || this.none ? '' : roomPressedWords(this.waiting);
    },

    action() {
      return this.eased ? null : roomSheetAction(this.pressed, this.level);
    },

    /** The keys paused here, or on their way: such a row is neither idle nor in use. */
    paused() {
      return Object.keys(this.pausing).filter((key) => ['pausing', 'paused'].includes(this.pausing[key]?.state));
    },

    /** The reading's rows. With room again it also has what uses nothing, which no longer has to be paused for anybody. */
    listed() {
      const users = this.known ? this.room.capacity.users || [] : [];

      return this.none || levelNow() !== 'ok' ? users : users.filter((user) => user.share > 0 || this.seen[roomUserKey(user)]);
    },

    /** What uses the most, a row that has left the reading kept in its place while the sheet is open. */
    users() {
      const { listed } = this;
      const keys = new Set(listed.map(roomUserKey));
      const left = this.order.filter(({ key }) => !keys.has(key) && this.seen[key]).map(({ key }) => ({ ...this.seen[key], share: 0 }));
      // One with a pause of its own says what became of that.
      const users = [...listed, ...left].map((user) => ({ ...user, gone: this.gone.includes(roomUserKey(user)) && !this.pausing[roomUserKey(user)] }));

      return roomUsers(this.known ? { ...this.room.capacity, users } : null, {
        order: this.order, all: this.all, paused: this.paused, none: this.none, making: this.making, now: this.now,
      });
    },
  },

  watch: {
    open(now) {
      if (now) {
        Object.assign(this, {
          busy: false, error: '', showing: false, all: false, order: [], seen: {}, turned: false, pausing: {}, now: Date.now(),
        });
        this.keepOrder();
      }
    },

    'room.capacity': {
      handler() {
        this.keepOrder();
      },
      deep: true,
    },
  },

  mounted() {
    this.stopRoom = watchRoom();
    this.stopClock = subscribeNow(60_000, (t) => {
      this.now = t;
    });
    openRoomPreview();
  },

  beforeUnmount() {
    this.stopRoom?.();
    this.stopClock?.();
    clearTimeout(this.freed);
  },

  methods: {
    close() {
      closeRoom();
    },

    /** Whether a part's caption is drawn: not once a row turned, nor in the sheet for one thing over what is all paused. */
    captioned(rows) {
      return !this.turned && !(this.none && rows.every((row) => this.paused.includes(row.key)));
    },

    keepOrder() {
      if (!this.open || !this.known) {
        return;
      }
      const users = this.listed;
      const have = new Set(this.order.map(({ key }) => key));
      const now = new Map(users.map((user) => [roomUserKey(user), user]));
      // The reading leaves out what uses next to nothing only while the Rancher is busy, and not when it is short of pods.
      const small = !this.none && levelNow() !== 'ok' && this.room.capacity.reason !== 'pods';
      const isGone = (key) => !now.has(key) || (this.gone.includes(key) && !now.get(key).ask && now.get(key).share < BACK_SHARE);

      this.turned = this.turned || roomUsersTurned(this.room.capacity, { order: this.order, paused: this.paused });
      this.gone = small ? [...have].filter(isGone) : [];
      this.order = [...this.order, ...users.filter((user) => !have.has(roomUserKey(user))).map((user) => ({ key: roomUserKey(user), idle: !user.ask }))];
      this.seen = { ...this.seen, ...Object.fromEntries(users.map((user) => [roomUserKey(user), user])) };
    },

    async again() {
      this.reading = true;
      await readRoomAgain();
      this.reading = false;
    },

    async pick(id) {
      if (id === 'wait') {
        this.close();

        return;
      }
      const ids = this.pressed.map((line) => line.id);

      this.busy = true;
      this.error = '';
      try {
        await (id === 'start' ? startNow(ids[0]) : takeOut(ids));
        this.close();
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.busy = false;
      }
    },

    async pauseOne({ key, user }) {
      const say = (state, why = '') => {
        this.pausing = { ...this.pausing, [key]: state ? { state, why } : null };
      };

      const { none } = this;

      if (this.pausing[key]?.state === 'pausing') {
        return;
      }
      try {
        const done = await pause(user, (question) => this.askText(question), () => say('pausing'));

        say(done ? 'paused' : '');
        if (done) {
          this.freeing = none;
          clearTimeout(this.freed);
          this.freed = setTimeout(() => {
            this.freeing = '';
          }, MAKING_MS);
        }
      } catch (e) {
        say('refused', e?.message || String(e));
      }
    },
  },
};
</script>

<template>
  <UiModal
    v-if="open"
    :title="words.title"
    width="md"
    testid="dev-room-sheet"
    @close="close"
  >
    <Stack gap="5">
      <Stack gap="2">
        <UiText
          v-if="words.what"
          as="p"
        >
          {{ words.what }}
        </UiText>
        <UiText
          as="p"
          tone="muted"
          role="status"
        >
          {{ words.next }}
        </UiText>
      </Stack>

      <Stack
        v-if="waitingWords"
        gap="2"
        data-testid="dev-room-waiting"
      >
        <UiStatusLine state="waiting">
          {{ waitingWords }}
        </UiStatusLine>
        <UiDisclosure
          v-if="waiting.length > 1"
          v-model:open="showing"
        >
          <template #summary>
            Show them
          </template>
          <RoomLine
            :lines="waiting"
            :first="waiting.length"
          />
        </UiDisclosure>
      </Stack>

      <UiBanner
        v-if="error"
        color="error"
        closable
        :label="error"
        @close="error = ''"
      />

      <Stack
        v-if="!none || !eased"
        gap="3"
        data-testid="dev-room-users"
      >
        <Stack gap="2">
          <UiText
            weight="medium"
            role="heading"
            aria-level="3"
          >
            {{ users.heading }}
          </UiText>
          <UiProgressBar
            v-if="bar"
            v-bind="bar"
            label-width="72px"
            value-width="96px"
          />
        </Stack>

        <Stack
          v-if="room.state === 'unread'"
          gap="2"
          aria-busy="true"
        >
          <UiSkeleton
            v-for="n in 3"
            :key="n"
            size="control"
          />
        </Stack>
        <Row
          v-else-if="!known"
          gap="3"
          align="center"
          wrap
          data-testid="dev-room-unread"
        >
          <UiText>{{ unreadWords }}</UiText>
          <UiButton
            variant="secondary"
            size="small"
            :busy="reading"
            @click="again"
          >
            Try again
          </UiButton>
        </Row>
        <template v-else>
          <UiText
            v-if="users.note"
            as="p"
            tone="muted"
          >
            {{ users.note }}
          </UiText>
          <!-- Two lists also without their captions, so that no row is drawn anew under a press: a rule joins them. -->
          <Stack :gap="turned ? '0' : '3'">
            <template
              v-for="part in [{ id: 'idle', label: 'Idle', rows: users.idle }, { id: 'busy', label: 'In use', rows: users.busy }]"
              :key="part.id"
            >
              <Divider v-if="turned && part.id === 'busy' && users.idle.length && users.busy.length" />
              <Stack
                v-if="part.rows.length"
                gap="1"
              >
                <UiText
                  v-if="captioned(part.rows)"
                  size="sm"
                  tone="muted"
                >
                  {{ part.label }}
                </UiText>
                <UiList :label="captioned(part.rows) ? part.label : users.heading">
                  <RoomUser
                    v-for="row in part.rows"
                    :key="row.key"
                    :row="row"
                    :pausing="pausing[row.key]"
                    @pause="pauseOne(row)"
                  />
                </UiList>
              </Stack>
            </template>
          </Stack>
          <Row v-if="users.more">
            <UiLinkAction
              data-testid="dev-room-users-more"
              @click="all = true"
            >
              Show {{ users.more }} more
            </UiLinkAction>
          </Row>
          <UiList
            v-if="users.others || users.rest"
            label="The rest"
          >
            <UiListRow
              v-for="row in [users.others, users.rest].filter(Boolean)"
              :key="row.text"
              muted
            >
              <template #title>
                {{ [row.text, row.share].filter(Boolean).join(' · ') }}
              </template>
            </UiListRow>
          </UiList>
        </template>
      </Stack>
    </Stack>

    <template
      v-if="action"
      #footer
    >
      <Stack fill>
        <SetupAction
          bare
          :face="action.face"
          :menu="action.menu"
          :about="words.title"
          :busy="busy"
          testid="dev-room-sheet-action"
          @pick="pick"
        />
      </Stack>
    </template>
  </UiModal>
  <UiDialog
    v-if="asking"
    v-bind="asking.question"
    @confirm="asking.answer(true, $event)"
    @cancel="asking.answer(false)"
  />
</template>
