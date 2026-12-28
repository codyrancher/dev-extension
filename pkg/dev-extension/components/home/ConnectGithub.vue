<script>
// GitHub not connected, or disconnected: one quiet line in place of a widget's list (P3, section 7), no error tone.
// Get set up holds the one Connect button; a token that stopped working offers Replace token here.
import { UiNoticeRow } from '../../ui';
import { connectionWidgetLine } from '../../connections.mjs';
import { requireSetup } from '../../setup-status';

export default {
  name: 'HomeConnectGithub',

  components: { UiNoticeRow },

  props: {
    /** home-data.ts serviceState('github'): 'todo' or 'failed'. */
    github: {
      type:     String,
      required: true,
    },
    /** What the widget reads with the token, for the connect sheet. */
    why: {
      type:     String,
      required: true,
    },
  },

  computed: {
    line() {
      return connectionWidgetLine('github', this.github);
    },
  },

  methods: {
    connect() {
      requireSetup(['github'], this.why);
    },
  },
};
</script>

<template>
  <UiNoticeRow
    as="div"
    tone="muted"
    quiet-message
    :message="line"
    :action="github === 'failed' ? 'Replace token' : ''"
    data-testid="home-connect-github"
    @action="connect"
  />
</template>
