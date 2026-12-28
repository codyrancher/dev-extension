<script>
/** How an automation's last run went, and the way in to it; a card says "Last run" first, where a table's column does. */
import {
  Row, Spacer, UiIcon, UiLink, UiText
} from '../../ui';
import { runLine, runNote, runSaid } from '../../automation-words.mjs';
import { room } from '../../room';
import { stamp } from '../../automations';
import { agoWords } from '../../time-format.mjs';

export default {
  name: 'LastRun',

  components: {
    Row, Spacer, UiIcon, UiLink, UiText
  },

  props: {
    /** The run, or null for an automation that never ran. */
    run: {
      type:    Object,
      default: null,
    },
    now: {
      type:     Number,
      required: true,
    },
    labeled: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['open'],

  computed: {
    line() {
      return runLine(this.run, room.state === 'read' ? room.capacity : null);
    },

    said() {
      return runSaid(this.run, this.line);
    },

    title() {
      return [stamp(this.run.startedAt), this.run.result || runNote(this.run, this.line)].filter(Boolean).join(' · ');
    },
  },

  methods: { agoWords },
};
</script>

<template>
  <UiText
    v-if="!run"
    size="xs"
    tone="muted"
  >
    Never run
  </UiText>
  <UiLink
    v-else
    href="#"
    tone="default"
    :title="title"
    @click.prevent="$emit('open', run.id)"
  >
    <Row
      gap="2"
      align="center"
      wrap
    >
      <UiText
        v-if="labeled"
        size="xs"
        tone="muted"
      >
        Last run
      </UiText>
      <UiText
        size="xs"
        weight="semibold"
        :tone="said.tone"
      >
        {{ said.word }}
      </UiText>
      <UiText
        size="xs"
        tone="muted"
      >
        {{ agoWords(run.startedAt, now) }}
      </UiText>
      <template v-if="labeled">
        <Spacer />
        <UiIcon
          name="icon-chevron-right"
          size="xs"
          tone="muted"
        />
      </template>
    </Row>
  </UiLink>
</template>
