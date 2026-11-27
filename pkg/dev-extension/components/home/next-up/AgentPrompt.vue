<script>
// An agent waiting on the person, for Next up's sheet (decision-sources.md §2.1, §2.2): the agent's last
// message, clamped (6 lines above a prompt, 14 for a stopped agent) with "Show more", then the conversation in
// its compact form: the prompt card with its options, and the box, but no transcript, no thinking and no
// command blocks. A stopped agent adds its stage line and two quick replies, which fill the box and never
// send. Earlier turns are drawn only once "Show earlier" (or the header's Full conversation) is pressed.
import { defineAsyncComponent } from 'vue';
import {
  Row, Stack, UiButton, UiChip, UiRichText, UiText,
} from '../../../ui';
import { paneCommand } from '../../../conversations';
import { renderMd } from '../../pr/diff';
import { nextUpData } from '../../../home/next-up-data';
import StageStrip from './StageStrip.vue';
import { quickReplies, latestConversation } from './next-up-sheets.mjs';

const InlineChat = defineAsyncComponent(() => import('../../focus/InlineChat.vue'));

/** One line of the last message, in pixels at 14/20. */
const LINE_PX = 20;

export default {
  name: 'NextUpAgentPrompt',

  components: {
    Row, Stack, UiButton, UiChip, UiRichText, UiText, StageStrip, InlineChat,
  },

  props: {
    item: {
      type:     Object,
      required: true,
    },
    /** The workspace's status, for a stopped agent's stage line and quick replies. */
    status: {
      type:    Object,
      default: null,
    },
    /** Whether the header's ⋯ asked for the whole conversation. */
    full: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['sent', 'chose'],

  data() {
    return { more: false, earlier: false, fill: '' };
  },

  computed: {
    stopped() {
      return ['agent-stopped', 'stalled'].includes(this.item.task);
    },

    session() {
      return this.item.conversation || latestConversation(nextUpData.conversations, this.item.workspace);
    },

    command() {
      return this.item.workspace && this.session ? paneCommand(this.item.workspace, this.session) : null;
    },

    said() {
      return String(this.item.data?.said || this.item.why || '').trim();
    },

    saidHtml() {
      return renderMd(this.said);
    },

    lines() {
      return this.stopped ? 14 : 6;
    },

    clampAt() {
      return this.more ? '' : `${ this.lines * LINE_PX }px`;
    },

    long() {
      return this.said.split('\n').length > this.lines || this.said.length > this.lines * 90;
    },

    /** The transcript, once asked for: then the last message is in it and not drawn again above. */
    transcript() {
      return this.earlier || this.full;
    },

    replies() {
      return this.stopped ? quickReplies(this.status) : [];
    },
  },

  methods: {
    /** A quick reply: into the box, unsent. */
    use(reply) {
      this.fill = '';
      this.$nextTick(() => {
        this.fill = reply.prompt;
      });
    },
  },
};
</script>

<template>
  <Stack
    gap="3"
    data-testid="next-up-agent"
  >
    <StageStrip
      v-if="stopped && status"
      :status="status"
    />
    <Row
      v-if="stopped && !transcript && session"
      gap="2"
    >
      <UiButton
        variant="link"
        size="small"
        data-testid="next-up-agent-earlier"
        @click="earlier = true"
      >
        Show earlier
      </UiButton>
    </Row>
    <Stack
      v-if="said && !transcript"
      gap="1"
      data-testid="next-up-agent-said"
    >
      <UiRichText
        :html="saidHtml"
        size="lg"
        :max-height="clampAt"
        :fade="long && !more"
      />
      <Row
        v-if="long && !more"
        gap="2"
      >
        <UiButton
          variant="link"
          size="small"
          @click="more = true"
        >
          Show more
        </UiButton>
      </Row>
    </Stack>
    <Row
      v-if="replies.length && session"
      gap="2"
      wrap
      role="group"
      aria-label="Quick replies"
    >
      <UiChip
        v-for="reply in replies"
        :key="reply.label"
        size="sm"
        :title="`Put “${ reply.prompt }” in the box`"
        @click="use(reply)"
      >
        {{ reply.label }}
      </UiChip>
    </Row>
    <InlineChat
      v-if="session"
      :session="session"
      :command="command"
      :compact="!transcript"
      :draft-text="fill"
      @sent="$emit('sent', $event)"
      @chose="$emit('chose', $event)"
    />
    <UiText
      v-else
      as="p"
      tone="muted"
    >
      There is no conversation to answer here yet.
    </UiText>
  </Stack>
</template>
