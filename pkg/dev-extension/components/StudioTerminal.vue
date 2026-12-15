<script>
// A pane onto the agent pod, drawn by the agents extension's own terminal.
//
// This extension shows terminals in three places - a workspace's conversation list, the review
// agent docked over a pull request, a discussion under one review comment - and every one of
// them opens on the same pod, the agent pod, through the same exec subresource and the same
// session cookie. So they are the same component: public-api.ts hands its PodTerminal over on
// `window.__agents` (see conversations.ts, studioApi) and this puts it where it is
// wanted and says what it should run. What is *not* here is a terminal: the socket protocol,
// the reconnect, the image paste and the clickable paths all live in one place, that extension.
//
// `command` is the argv the pane runs, from the Studio's own `agent.command(id)` when it is a
// conversation and spelled out by the caller when it is something else - a kubectl exec into
// a workspace's own pod, say. `session` is the conversation id, for the Studio's default argv.
import { waitForStudio, STUDIO_API_SINCE } from '../conversations';
import {
  Box, Stack, UiBanner, UiSpinner, UiText,
} from '../ui';

export default {
  name: 'StudioTerminal',

  components: {
    Box, Stack, UiBanner, UiSpinner, UiText,
  },

  emits: ['state'],

  props: {
    /** The conversation this pane attaches to; the Studio derives the argv from it. */
    session: {
      type:    String,
      default: '',
    },

    /** What to exec instead, when it is not one of the Studio's own conversations. */
    command: {
      type:    Array,
      default: null,
    },

    /** Handed to the chat: a name for a different look. See ChatPane's `skin`. */
    skin: {
      type:    String,
      default: '',
    },

    /** claude, agy, or a plain shell; left empty when `command` carries the CLI so it is not overridden. */
    mode: {
      type:    String,
      default: '',
    },
  },

  data() {
    return {
      // The Studio's API once its bundle has loaded; null while waiting, false once given up.
      studio:  null,
      waited:  false,
    };
  },

  computed: {
    terminal() {
      return this.studio?.terminal?.component || null;
    },

    argv() {
      if (this.command?.length) {
        return this.command;
      }

      return this.studio && this.session ? this.studio.agent.command(this.session, this.mode || 'claude') : null;
    },

    missing() {
      return this.waited && !this.terminal;
    },

    since() {
      return STUDIO_API_SINCE;
    },
  },

  async mounted() {
    this.studio = await waitForStudio();
    this.waited = true;

    if (!this.studio) {
      this.$emit('state', 'closed');
    }
  },

  methods: {
    onState(state) {
      this.$emit('state', state);
    },
  },
};
</script>

<template>
  <Stack fill>
    <Box
      v-if="missing"
      pad="4"
    >
      <UiBanner color="warning">
        Nothing here draws a terminal yet: install the <UiText weight="bold">agents</UiText> extension, which brings the agent pod and the
        terminal every extension borrows, then reload. ({{ since }} would do as well.)
      </UiBanner>
    </Box>
    <component
      :is="terminal"
      v-else-if="terminal && argv"
      target="agent"
      :session="session || 'agent-1'"
      :command="argv"
      :mode="mode"
      :skin="skin"
      @state="onState"
    />
    <Box
      v-else
      pad="4"
    >
      <UiSpinner label="Waiting for the agent terminal" />
    </Box>
  </Stack>
</template>
