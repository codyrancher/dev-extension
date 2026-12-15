<script>
// Inline discussion of one thing on the page: a finding, a reply of yours, a thread on GitHub, a few
// selected lines, or a Jira bug's conclusion - as CodeDiscussion (components/code), the one discussion
// panel, so a finding, a pull request's thread, a triage conclusion and a run of lines in a diff are
// all talked over in exactly the same way.
//
// What is here is only what a comment's discussion is: what it is called, what the header says it is
// about, and what the agent is told before the person says anything (the comment, the file and line,
// the routes it may use, given quietly). The pane, the reattaching, and the phone's conversation dialog
// with its back gesture are CodeDiscussion's. The item's own Discuss (DiscussButton) shows it when it is
// folded or its dialog is down (`show`) and hears whether it is on screen (`shown`).
//
// The title is load-bearing. It is the only part of a discussion that survives a reload, and the rail
// and the pull request view find which comment a conversation is about by reading it back:
// `Discuss comment|reply|draft|thread #<id>` for a comment (see `title`), the file's path and lines
// for a run of lines (branch-review.mjs, discussionTitle and parseDiscussionTitle), and the bug for a
// Jira conclusion, which is one conversation per bug, picked up again rather than started twice.
import CodeDiscussion from '../code/CodeDiscussion.vue';
import { Box } from '../../ui';
import { discussPrompt, linesPrompt, conclusionPrompt, DEFAULT_REPO } from '../../reviews';
import { discussionTitle } from '../../branch-review.mjs';
import { rowsOfRail } from '../../discussion-anchor.mjs';

/*
 * When the person last pressed anything. A discussion that mounts right after a press was asked for -
 * Discuss - and on a phone it opens full screen at once; one that mounts on its own (open again after a
 * reload, or opened on another device and pushed here) waits, drawn on a desktop and folded on a phone,
 * until its Discuss shows it.
 */
let lastPress = 0;

if (typeof window !== 'undefined') {
  window.addEventListener('click', () => {
    lastPress = Date.now();
  }, true);
}

export default {
  name: 'CommentDiscussion',

  components: { Box, CodeDiscussion },

  emits: ['close', 'session', 'shown'],

  props: {
    /** The pull request; 0 for a Jira conclusion, which is about a bug. */
    pr: {
      type:    Number,
      default: 0,
    },
    repo: {
      type:    String,
      default: DEFAULT_REPO,
    },
    /** The workspace whose conversations this joins. */
    workspace: {
      type:     String,
      required: true,
    },
    /** Either a filed comment, or a bare line range - a conversation about code with nothing filed. */
    comment: {
      type:    Object,
      default: null,
    },
    lines: {
      type:    Object,
      default: null,
    },
    /**
     * A Jira bug's conclusion, `{ bug, recommendation }`: the agent is told what it concluded and
     * given the route that amends it (conclusionPrompt). One conversation per bug, `Discuss <KEY>`,
     * picked up again rather than started twice.
     */
    conclusion: {
      type:    Object,
      default: null,
    },
    /**
     * Where `comment` lives, which decides what the agent is told it may do with it.
     *
     * `local` is a finding in dev-api's store and is the default, because that is what every
     * caller but one has. `github` is a draft reply in the person's unsubmitted review, which
     * the agent cannot write to, and `thread` a thread already on GitHub - see discussPrompt.
     */
    lives: {
      type:    String,
      default: 'local',
    },
    initialMessage: {
      type:    String,
      default: '',
    },
    /** A conversation already opened for this comment - reattach rather than start another. */
    session: {
      type:    String,
      default: '',
    },
    /**
     * Whether it was opened by a press, from a parent that knows: on a phone that puts its sheet up.
     * Left out, it is guessed from the last press, which the press that opened a whole view of
     * discussions also is - so a parent that opens several at once says which were asked for.
     */
    raise: {
      type:    Boolean,
      default: null,
    },
    /**
     * Start folded, the conversation drawn once the person shows it with its Discuss: a discussion put back with the
     * view, with nothing new in it. Going false while it is folded draws it whole.
     */
    collapsed: {
      type:    Boolean,
      default: false,
    },
  },

  data() {
    // Decided once, as it mounts: whether it was opened by a press just now.
    return { pressed: this.raise === null ? Date.now() - lastPress < 1500 : this.raise };
  },

  computed: {
    /**
     * Look for the conversation already called this before starting one: a Jira bug's (one per bug), and a GitHub
     * thread's or reply's, whose ids are GitHub's and never reused, so a second Discuss never starts a second one. Not a
     * finding's: dev-api hands a deleted finding's id to the next one filed.
     */
    reuse() {
      return !!this.conclusion || (!this.lines && ['thread', 'github'].includes(this.lives));
    },

    bug() {
      return String(this.conclusion?.bug || '').toUpperCase();
    },

    where() {
      if (this.conclusion) {
        return `${ this.conclusion.bug } · the agent's conclusion`;
      }
      if (this.lines) {
        return `${ this.lines.path }:${ this.lines.startLine ? `${ this.lines.startLine }-${ this.lines.line }` : this.lines.line }`;
      }

      if (this.comment?.path) {
        return `${ this.comment.path }${ this.comment.line ? `:${ this.comment.line }` : '' }`;
      }

      return 'PR-level';
    },

    title() {
      if (this.conclusion) {
        return `Discuss ${ this.bug }`;
      }
      // The whole path, and " (removed)" for the old side: a file's name alone named two files.
      if (this.lines) {
        return discussionTitle({
          path: this.lines.path, line: this.lines.line, startLine: this.lines.startLine, side: this.lines.side,
        });
      }

      /*
       * "reply" rather than "comment" when it is a GitHub draft, and the word is load-bearing: a
       * finding's id and a GitHub comment's id are different stores, and the rail keys the GitHub
       * ones `gh<id>` to keep them apart - so the title carries the same distinction, or a question
       * asked inside a draft-reply discussion comes back pointing at a finding that does not exist.
       */
      return `Discuss ${ ({ github: 'reply', draft: 'draft', thread: 'thread' })[this.lives] || 'comment' } #${ this.comment?.id }`;
    },

    /** What the agent is told first, quietly: the comment or the lines, and what it may do about them. */
    context() {
      if (this.conclusion) {
        return conclusionPrompt(this.bug, this.conclusion.recommendation || null, '', true);
      }

      return this.lines ? linesPrompt(this.pr, this.lines, '', this.repo, true) : discussPrompt(this.pr, this.comment, '', this.repo, this.lives, true);
    },

    /**
     * The key the column keeps this discussion under, for a link to land on it: a finding's id, `gh<id>` for a reply
     * or thread on GitHub, `rd<id>` for a draft.
     */
    anchorKey() {
      if (this.conclusion || this.lines || !this.comment?.id || !this.pr) {
        return null;
      }
      const prefix = ({ github: 'gh', draft: 'rd', thread: 'gh' })[this.lives] || '';

      return { repo: this.repo, pr: this.pr, key: `${ prefix }${ this.comment.id }` };
    },

    /**
     * What it is about, kept with the conversation when it starts (discussion-anchor.ts): the comment, where it is, and
     * the code the caller drew around it (a finding's card has its hunk; the rest is read from the pull request).
     */
    anchor() {
      if (this.conclusion) {
        return { kind: 'conclusion', bug: this.bug, body: this.conclusion.recommendation?.reason || '' };
      }
      if (this.lines) {
        return {
          kind: 'lines', repo: this.repo, pr: this.pr, path: this.lines.path, line: this.lines.line, startLine: this.lines.startLine, side: this.lines.side,
        };
      }
      const c = this.comment;

      if (!c?.id) {
        return null;
      }

      return {
        kind:      ({ github: 'reply', draft: 'draft', thread: 'thread' })[this.lives] || 'finding',
        repo:      this.repo,
        pr:        this.pr,
        path:      c.path || '',
        line:      c.line || 0,
        startLine: c.start_line || c.startLine || 0,
        side:      c.side || 'RIGHT',
        commentId: c.id,
        author:    c.author || c.who || '',
        body:      c.body || '',
        rows:      rowsOfRail(c.rows || []),
      };
    },

    /** The file and the line go into the conversation's id as well (conversation-id.mjs). */
    from() {
      if (this.conclusion) {
        return { label: `${ this.bug.toLowerCase() }-conclusion` };
      }
      const at = this.lines || this.comment || {};

      return { path: at.path || '', line: at.line || 0, label: `pr-${ this.pr }-comment` };
    },
  },

  methods: {
    /** The item's Discuss, pressed while the discussion is there but not on screen. */
    show() {
      this.$refs.discussion?.show(true);
    },
  },
};
</script>

<template>
  <!--
    In a box of its own, which is what the view finds a discussion by (\`data-discussion\`): the panel
    draws two roots, its box and its phone sheet, and an attribute given to it would land on neither.
  -->
  <Box
    data-discussion
    :data-discussion-key="anchorKey ? anchorKey.key : null"
  >
    <CodeDiscussion
      ref="discussion"
      :workspace="workspace"
      :title="title"
      :where="where"
      :context="context"
      :from="from"
      :initial-message="initialMessage"
      :session="session"
      :reuse="reuse"
      :sheet-on-mount="pressed && !collapsed"
      :collapsed="collapsed"
      :anchor="anchor"
      @session="(id) => $emit('session', id)"
      @close="$emit('close')"
      @shown="(on) => $emit('shown', on)"
    >
      <template #actions>
        <slot name="actions" />
      </template>
    </CodeDiscussion>
  </Box>
</template>
