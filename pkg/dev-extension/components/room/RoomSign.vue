<script>
// The quiet sign that this Rancher is busy or full (designs/capacity/design.md, section 6): after the footer's meters,
// and over the drawer's on a phone. It is a reading and not news, so its disc is still; a press opens the one sheet.
// Nothing at all is drawn with room, or when nobody can tell: a dev-api from before the reading, or a read that failed.
import {
  UiDot, UiIcon, UiNavItem, UiText,
} from '../../ui';
import { openRoom, room, watchRoom } from '../../room';
import { roomSign } from '../../room-words.mjs';

export default {
  name: 'RoomSign',

  components: {
    UiDot, UiIcon, UiNavItem, UiText,
  },

  props: {
    /** One line along the footer, where a drawer's row says what waits under it. */
    bar: { type: Boolean, default: false },
  },

  data() {
    return { room };
  },

  computed: {
    sign() {
      return this.room.state === 'read' ? roomSign(this.room.capacity) : null;
    },
  },

  mounted() {
    this.stopRoom = watchRoom();
  },

  beforeUnmount() {
    this.stopRoom?.();
  },

  methods: { openRoom },
};
</script>

<template>
  <UiNavItem
    v-if="sign"
    as="button"
    :bar="bar"
    :tall="!bar"
    aria-haspopup="dialog"
    data-testid="dev-room-sign"
    @click="openRoom"
  >
    <template #glyph>
      <UiDot :tone="sign.tone" />
    </template>
    <template #name>
      <UiText
        size="sm"
        :tone="sign.tone"
      >
        {{ bar && sign.count ? `${ sign.text } · ${ sign.count }` : sign.text }}
      </UiText>
    </template>
    <template
      v-if="!bar && sign.count"
      #detail
    >
      <UiText
        size="xs"
        :tone="sign.tone"
      >
        {{ sign.count }}
      </UiText>
    </template>
    <template
      v-if="!bar"
      #trail
    >
      <UiIcon
        name="icon-chevron-right"
        size="sm"
        tone="muted"
      />
    </template>
  </UiNavItem>
</template>
