<script>
// Inline discussion of one thing on the page: a finding, a reply of yours, a thread on GitHub, a few
// selected lines, or a Jira bug's conclusion. The chat onto a conversation scoped to that one
// thing, opened as soon as Discuss is pressed - and the one discussion panel the product has, so a
// finding, a pull request's thread and a triage conclusion are talked over in exactly the same way.
//
// What the agent needs to know - the comment, the file and line, the routes it may use - is given
// to it quietly (startDiscussion stages it; the pane's hook hands it over with the first prompt),
// so the chat begins with the person's own first message rather than with a paragraph of context
// they never wrote. There used to be an opener box here first, which was the only way to say
// something before that paragraph went in; with the paragraph gone, the chat's own box is it.
//
// The harness ran these in its own container; here each is a conversation in the workspace,
// namespaced like the rest (see conversations.ts) so the Studio's drawer never lists it, and
// drawn by the Studio's own pane (StudioTerminal). Self-contained so several can run side by
// side under different comments. The conversation persists in the agent pod; the panel above
// remembers which conversation belongs to which comment, so closing and reopening reattaches.
import { focusConversation } from '../../chat-focus';
import { Banner } from '@components/Banner';
import StudioTerminal from '../StudioTerminal.vue';
import PrButton from './PrButton.vue';
import {
  startDiscussion, startConclusionDiscussion, discussPrompt, linesPrompt, DEFAULT_REPO
} from '../../reviews';
import { paneCommand, listConversations } from '../../conversations';
import { isNarrow, onNarrowChange } from '../../design/narrow';

/*
 * When the person last pressed anything. A discussion that mounts right after a press was asked for -
 * Discuss - and on a phone it opens full screen at once; one that mounts on its own (open again after a
 * reload, or opened on another device and pushed here) waits as a row until it is opened.
 */
let lastPress = 0;

if (typeof window !== 'undefined') {
  window.addEventListener('click', () => {
    lastPress = Date.now();
  }, true);
}

export default {
  name: 'CommentDiscussion',

  components: {
    Banner, StudioTerminal, PrButton
  },

  emits: ['close', 'session'],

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
    /** A conversation already opened for this comment - reattach rather than ask for an opener. */
    session: {
      type:    String,
      default: '',
    },
  },

  data() {
    return {
      draft:    this.initialMessage || '',
      starting: false,
      error:    '',
      current:  this.session || '',
      state:    '',
      /** Phone-width, where the discussion is a sheet over the page rather than a box under the comment. */
      narrow:   isNarrow(),
      /** On a phone, whether the sheet is up; with it down the discussion is a row that opens it. */
      sheet:    false,
      /** Whether the sheet put an entry in history, so the phone's back gesture takes it down. */
      sheetInHistory: false,
    };
  },

  computed: {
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
        return `Discuss ${ this.conclusion.bug }`;
      }
      if (this.lines) {
        return `Discuss ${ this.lines.path.split('/').pop() }:${ this.lines.line }`;
      }

      /*
       * "reply" rather than "comment" when it is a GitHub draft, and the word is load-bearing.
       *
       * The title is the only part of a discussion that survives a reload, so the rail recovers
       * which comment a conversation belongs to by parsing it back out (see `asks`). A finding's
       * id and a GitHub comment's id are different stores, and the rail keys the GitHub ones
       * `gh<id>` to keep them apart - so the title has to carry the same distinction, or a
       * question asked inside a draft-reply discussion comes back pointing at a finding that
       * does not exist.
       */
      return `Discuss ${ ({ github: 'reply', draft: 'draft', thread: 'thread' })[this.lives] || 'comment' } #${ this.comment?.id }`;
    },
  },

  mounted() {
    // Straight into the conversation: there is nothing to say before it opens any more. One already there is
    // opened again, and takes the cursor as a new one does (chat-focus.ts).
    if (!this.current) {
      this.start();
    } else {
      focusConversation(this.current);
    }
    this.stopNarrow = onNarrowChange((narrow) => {
      this.narrow = narrow;
      if (!narrow) {
        this.closeSheet();
      }
    });
    window.addEventListener('popstate', this.onSheetPop);
    if (this.narrow && Date.now() - lastPress < 1500) {
      this.openSheet();
    }
  },

  beforeUnmount() {
    this.stopNarrow?.();
    window.removeEventListener('popstate', this.onSheetPop);
    // Closed (×) while it was up: the entry it pushed goes with it, or back would land on nothing.
    if (this.sheetInHistory) {
      this.sheetInHistory = false;
      history.back();
    }
  },

  methods: {
    /**
     * The chat with the whole screen, on a phone, like a conversation opened from the workspace's list:
     * a box 320px tall under a comment is a keyhole there. The same element, made a fixed layer - not a
     * dialog it is moved into - so the conversation is never remounted and keeps its scroll and its draft.
     * It puts an entry in history so the phone's back gesture takes the sheet down; the discussion stays
     * open as a row, and × still closes it.
     */
    openSheet() {
      if (!this.narrow || this.sheet) {
        return;
      }
      this.sheet = true;
      try {
        history.pushState({ ...(history.state || {}), devDiscussionSheet: true }, '');
        this.sheetInHistory = true;
      } catch { /* a browser that will not take the entry still gets a sheet with a back button */ }
    },

    closeSheet() {
      if (!this.sheet) {
        return;
      }
      this.sheet = false;
      if (this.sheetInHistory) {
        this.sheetInHistory = false;
        history.back();
      }
    },

    /** The phone's back gesture, while the sheet is up: down it comes, and the page stays where it was. */
    onSheetPop() {
      if (this.sheet && this.sheetInHistory) {
        this.sheetInHistory = false;
        this.sheet = false;
      }
    },

    async start() {
      if (this.starting) {
        return;
      }

      this.starting = true;
      this.error = '';

      try {
        const message = this.draft.trim();

        if (this.conclusion) {
          const existing = (await listConversations(this.workspace).catch(() => [])).find((c) => c.title === this.title);
          const conversation = existing || await startConclusionDiscussion(this.workspace, this.conclusion.bug, this.conclusion.recommendation, message);

          this.current = conversation.id;
          this.draft = '';
          this.$emit('session', conversation.id);
          focusConversation(conversation.id);

          return;
        }
        const context = this.lines
          ? linesPrompt(this.pr, this.lines, '', this.repo, true)
          : discussPrompt(this.pr, this.comment, '', this.repo, this.lives, true);
        // The file and the line go into the conversation's id as well as into the context, so
        // that coming back to this comment tomorrow - or finding the pane in `tmux ls` - says
        // which line it was about. See conversation-id.mjs.
        const at = this.lines || this.comment || {};
        const conversation = await startDiscussion(this.workspace, this.title, context, {
          path: at.path || '', line: at.line || 0, label: `pr-${ this.pr }-comment`,
        }, message);

        this.current = conversation.id;
        this.draft = '';
        this.$emit('session', conversation.id);
        focusConversation(conversation.id);
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.starting = false;
      }
    },

    /** The argv of one conversation's pane: claude in the workspace's pod, reached through the agent pod. */
    paneFor(id) {
      return paneCommand(this.workspace, id);
    },
  },
};
</script>

<template>
  <div
    class="cd"
    :class="{ 'cd--sheet': narrow && sheet, 'cd--row': narrow && !sheet }"
    :role="narrow && sheet ? 'dialog' : null"
    :aria-modal="narrow && sheet ? 'true' : null"
    :aria-label="narrow && sheet ? `Discussion: ${ where }` : null"
  >
    <div class="cd__header">
      <button
        v-if="narrow && sheet"
        type="button"
        class="cd__back"
        aria-label="Back to the page (the discussion stays open)"
        data-testid="discussion-sheet-back"
        @click="closeSheet"
      >
        <i class="icon icon-chevron-left" />
      </button>
      <span class="cd__title">Discussion</span>
      <span class="cd__loc">{{ where }}</span>
      <!-- The conversation's id, on a desk: on a phone it was the line that crowded the location out. -->
      <span
        v-if="current && !narrow"
        class="cd__session"
      >{{ current }}</span>
      <!-- What a caller adds beside the close: a Jira conclusion's Re-read, for one. -->
      <slot name="actions" />
      <PrButton
        v-if="narrow && !sheet"
        variant="primary"
        size="sm"
        data-testid="discussion-sheet-open"
        @click="openSheet"
      >
        Open
      </PrButton>
      <PrButton
        variant="ghost"
        size="mini"
        class="cd__close"
        title="Close discussion (the conversation keeps running)"
        @click="$emit('close')"
      >
        &times;
      </PrButton>
    </div>
    <Banner
      v-if="error"
      color="error"
      :label="error"
      class="cd__error"
    />
    <!-- Hidden rather than removed while a phone's sheet is down, so the conversation is not remounted. -->
    <div
      v-show="!narrow || sheet"
      class="cd__body"
    >
    <div
      v-if="!current"
      class="cd__compose"
    >
      <span
        v-if="starting"
        class="cd__hint"
      >Opening a conversation about {{ conclusion ? 'the conclusion' : lines ? 'these lines' : 'this comment' }}…</span>
      <PrButton
        v-else-if="error"
        variant="primary"
        size="sm"
        @click="start"
      >
        Try again
      </PrButton>
    </div>
    <StudioTerminal
      v-else
      :session="current"
      :command="paneFor(current)"
      class="cd__term"
      @state="state = $event"
    />
    </div>
  </div>
</template>

<style lang="scss" scoped>
  .cd {
    height:         320px;
    display:        flex;
    flex-direction: column;
    margin-top:     var(--dev-space-2);
    border:         1px solid var(--pr-border);
    border-left:    3px solid var(--pr-accent);
    border-radius:  var(--r-sm);
    overflow:       hidden;
    background:     var(--pr-bg);
    max-width:      900px;

    &__header {
      display:       flex;
      align-items:   center;
      gap:           var(--dev-space-3);
      padding:       var(--dev-space-2) var(--dev-space-4);
      background:    var(--pr-bg-2);
      border-bottom: 1px solid var(--pr-border);
      flex-shrink:   0;
      font-size:     12px;
    }

    &__title {
      font-weight:    600;
      color:          var(--pr-text);
      text-transform: uppercase;
      letter-spacing: 0.05em;
      font-size:      10px;
    }

    &__loc {
      font-family:   monospace;
      color:         var(--pr-accent);
      overflow:      hidden;
      text-overflow: ellipsis;
      white-space:   nowrap;
      flex:          1;
      min-width:     0;
    }

    &__session { color: var(--pr-muted); font-family: monospace; font-size: 11px; }

    &__close { font-size: 16px; line-height: 1; padding: 0 var(--dev-space-2); }

    &__error { margin: var(--dev-space-2) var(--dev-space-4); }

    &__compose {
      flex:            1;
      min-height:      0;
      display:         flex;
      align-items:     center;
      justify-content: center;
      gap:             var(--dev-space-3);
      padding:         var(--dev-space-4);
      font-size:       12px;
    }

    &__hint { color: var(--pr-muted); }

    &__term { flex: 1; min-height: 0; }

    &__body {
      flex:           1;
      min-height:     0;
      display:        flex;
      flex-direction: column;
    }

    // A phone's discussion with its sheet down: the header alone, the location and Open and close.
    &--row { height: auto; }

    // And with it up: the whole screen, over the page and the dialog it is in.
    &--sheet {
      position:       fixed;
      inset:          0;
      z-index:        60;
      height:         auto;
      max-width:      none;
      margin:         0;
      border:         0;
      border-radius:  0;
      padding-bottom: env(safe-area-inset-bottom);

      .cd__header { min-height: 52px; padding-left: 0; font-size: 14px; }
      .cd__title { font-size: 11px; }
    }

    &__back {
      display:         inline-flex;
      align-items:     center;
      justify-content: center;
      min-width:       44px;
      min-height:      44px;
      border:          0;
      background:      none;
      color:           var(--pr-text);
      cursor:          pointer;
    }
  }
</style>
