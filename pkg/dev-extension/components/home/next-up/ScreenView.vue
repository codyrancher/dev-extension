<script>
// What an errored or stuck agent's terminal shows, read-only, for Next up's sheet (decision-sources.md §2.3):
// the cause in words when it is known, then the pane's last 20 lines with the line that names the problem
// highlighted. A crash, a quota or sign-in wall, or a dialog the chat cannot draw is only legible on the
// screen itself. This reads the pane (GET) and presses nothing in it; the sheet's footer reads it again.
import {
  Box, Stack, UiBanner, UiSkeleton, UiText,
} from '../../../ui';
import { UiCodeLines } from '../../../ui/code';
import { readConversationPlace } from '../../../conversations';
import { screenRows } from './next-up-views.mjs';

/** How many of the pane's lines show (decision-sources.md §2.3). */
const TAIL = 20;

export default {
  name: 'NextUpScreenView',

  components: {
    Box, Stack, UiBanner, UiSkeleton, UiText, UiCodeLines,
  },

  props: {
    /** The conversation whose pane this is. */
    session: {
      type:     String,
      required: true,
    },
    /** The cause in words, when the conversation says it ("Its sign-in expired."). */
    cause: {
      type:    String,
      default: '',
    },
  },

  /** `screen`: what the pane shows, each time it is read, so the sheet can say the fix for what is on it. */
  emits: ['screen'],

  data() {
    return {
      text: '', loading: true, error: '', readAt: '',
    };
  },

  computed: {
    /** The last TAIL lines, moved up to keep the problem's line in them when it is further back. */
    screen() {
      const all = screenRows(this.text);
      const end = all.at >= 0 ? Math.max(Math.min(all.rows.length, all.at + 5), Math.min(all.rows.length, TAIL)) : all.rows.length;
      const start = Math.max(0, end - TAIL);

      return { at: all.at - start, rows: all.rows.slice(start, end) };
    },
  },

  watch: {
    session() {
      this.read();
    },
  },

  mounted() {
    this.read();
  },

  methods: {
    async read() {
      this.loading = true;
      this.error = '';
      try {
        this.text = (await readConversationPlace(this.session, 'screen')).text;
        this.readAt = new Date().toLocaleTimeString();
        this.$emit('screen', this.text);
      } catch (e) {
        this.error = `The screen could not be read: ${ e?.message || e }`;
      } finally {
        this.loading = false;
      }
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-screen"
  >
    <UiText
      v-if="cause"
      size="md"
      weight="semibold"
    >
      {{ cause }}
    </UiText>
    <UiBanner
      v-if="error"
      color="error"
    >
      {{ error }}
    </UiBanner>
    <Stack
      v-if="loading && !text"
      gap="2"
    >
      <UiSkeleton width="90%" />
      <UiSkeleton width="70%" />
      <UiSkeleton width="80%" />
    </Stack>
    <Box
      v-else-if="screen.rows.length"
      tone="terminal"
      radius="card"
      pad="2"
      scroll="x"
    >
      <UiCodeLines
        :rows="screen.rows"
        :wrap="false"
        label="The agent's terminal, its last lines"
      />
    </Box>
    <UiText
      v-else-if="!error"
      as="p"
      size="sm"
    >
      The pane shows nothing: it is not running.
    </UiText>
    <UiText
      v-if="readAt"
      size="sm"
      tone="muted"
    >
      What the terminal showed at {{ readAt }}. Nothing here is pressed in it.
    </UiText>
  </Stack>
</template>
