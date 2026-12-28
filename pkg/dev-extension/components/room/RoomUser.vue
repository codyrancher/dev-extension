<script>
// One of what uses this Rancher the most, in the sheet: what it is, what it is doing and its share, with Pause. A phone's
// button is on a line of its own, the width of the screen.
import {
  Row, Spacer, Stack, UiButton, UiListRow, UiText, UiWorking,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { roomPausingWords } from '../../room-words.mjs';

export default {
  name: 'RoomUser',

  components: {
    Row, Spacer, Stack, UiButton, UiListRow, UiText, UiWorking,
  },

  mixins: [NarrowMixin],

  props: {
    /** The row as room-words.mjs roomUserRow words it. */
    row: { type: Object, required: true },
    /** Where its pause is: `{ state: 'pausing' | 'paused' | 'refused', why }`, or null. */
    pausing: { type: Object, default: null },
  },

  emits: ['pause'],

  computed: {
    at() {
      return this.pausing?.state || '';
    },

    said() {
      const tone = { pausing: 'muted', paused: 'done', refused: 'error' }[this.at];

      return tone ? { text: roomPausingWords(this.pausing, { tool: this.row.tool }), tone } : { text: this.row.words, tone: this.row.idle ? 'muted' : 'default' };
    },

    /** On a phone one that is off keeps its line, so that no row below it moves; beside the words nothing would. */
    button() {
      return (!!this.row.press || (this.row.off && this.narrow)) && this.at !== 'paused';
    },
  },
};
</script>

<template>
  <UiListRow :data-testid="`dev-room-user-${ row.key }`">
    <template #title>
      <Row
        gap="2"
        align="center"
      >
        <UiWorking
          v-if="row.working && at !== 'paused'"
          size="sm"
        />
        <UiText weight="medium">
          {{ row.title }}
        </UiText>
        <UiText
          v-if="row.whose"
          tone="muted"
        >
          {{ row.whose }}
        </UiText>
        <Spacer v-if="narrow" />
        <UiText
          v-if="narrow"
          tone="muted"
          tabular
        >
          {{ row.share }}
        </UiText>
      </Row>
    </template>
    <template #meta>
      <UiText
        size="sm"
        :tone="said.tone"
        :role="at ? 'status' : undefined"
      >
        {{ said.text }}
      </UiText>
    </template>
    <template
      v-if="!narrow"
      #actions
    >
      <Row
        gap="3"
        align="center"
      >
        <UiText
          tone="muted"
          tabular
        >
          {{ row.share }}
        </UiText>
        <UiButton
          v-if="button"
          :variant="row.press === 'pause' ? 'secondary' : 'tertiary'"
          size="small"
          :busy="at === 'pausing'"
          :aria-label="`${ row.label } ${ row.title }`"
          data-testid="dev-room-pause"
          @click="$emit('pause')"
        >
          {{ row.label }}
        </UiButton>
      </Row>
    </template>
    <template
      v-if="narrow && button"
      #detail
    >
      <Stack>
        <UiButton
          variant="secondary"
          block
          :disabled="row.off"
          :busy="at === 'pausing'"
          :aria-label="`${ row.label } ${ row.title }`"
          data-testid="dev-room-pause"
          @click="$emit('pause')"
        >
          {{ row.label }}
        </UiButton>
      </Stack>
    </template>
  </UiListRow>
</template>
