/**
 * The one dialog every agent conversation opens in on a phone (components/ConversationModal.vue), and the parts of it
 * that are not drawing: which one is on screen, whether the back gesture has an entry for it, what its header says,
 * and which conversation's Terminal/Chat switch a header shows.
 *
 * The person, 2026-12-05: "on mobile all conversations and discussions (any agent conversations) open in the same
 * modal component and the terminal/chat toggle needs to go into the header". Before, a phone opened them in four
 * shapes (a sheet with ‹, a dialog with ×, a bottom dock, a box inline in the pull request) and each kept its own
 * history entry, and the switch took a row of its own under every header.
 *
 * Pure, for node tests: every name here starts with `conversationModal`, `conversationHead` or `CONVERSATION_`.
 */

/**
 * The two faces of one conversation, as its switch draws them: `label` on a desktop, `short` on a phone, where the
 * header has a title to keep room for. Terminal first, as the pane's own order always was.
 */
export const CONVERSATION_VIEWS = [
  {
    id: 'terminal', label: '>_', short: '>_', title: 'Terminal'
  },
  {
    id: 'chat', label: '☰ Chat', short: '☰', title: 'Chat'
  },
];

/** The marker a conversation dialog's history entry carries, so a pop can tell it was the one that went. */
export const CONVERSATION_MODAL_HISTORY_KEY = 'devConversationModal';

/**
 * Which conversation dialog is on screen, and whether history holds an entry for it.
 *
 * One at a time: a second opened while one is up takes its place (`replaced` names the one to close) and its history
 * entry with it, so back still goes to the page under them, never to the conversation that was replaced. Tokens are
 * whatever the caller tells its dialogs apart by.
 */
export function conversationModalRegistry() {
  let shown = null;
  let entry = false;
  /** The mark that entry was pushed with (history-entry.mjs), or '' for none. */
  let mark = '';

  return {
    /** The dialog on screen now, or null. */
    get shown() {
      return shown;
    },

    /** Whether history holds this dialog's entry. */
    get entry() {
      return entry;
    },

    /** The mark of that entry: the dialog's own entry is the one that has it, never one with a copy of another's. */
    get mark() {
      return mark;
    },

    /**
     * `token` is coming up: `replaced` is the dialog it takes the place of (to be closed without going back), and
     * `push` whether it puts an entry in history (only when none is there for a conversation already).
     */
    open(token) {
      const replaced = shown !== null && shown !== token ? shown : null;
      const push = !entry;

      shown = token;

      return { replaced, push };
    },

    /** The history entry is there, pushed with `entryMark` (pushState answered): back takes the dialog down from now on. */
    pushed(entryMark = '') {
      entry = true;
      mark = String(entryMark);
    },

    /** Back was pressed: true when that took the entry of `token`, which then closes. */
    popped(token) {
      if (shown !== token || !entry) {
        return false;
      }
      entry = false;
      mark = '';

      return true;
    },

    /**
     * `token` left the screen. `pop` is whether its entry is still in history and has to go with it (closed by its
     * owner, a route change, a phone turned to a desktop's width); never for one that was replaced.
     */
    closed(token) {
      if (shown !== token) {
        return { pop: false };
      }
      const pop = entry;

      shown = null;
      entry = false;
      mark = '';

      return { pop };
    },
  };
}

/**
 * A discussion's header: what it is about, by the file and line a person knows it by ("Discussing:
 * WorkloadVulnerabilities.vue:138"), and the whole place under it when there is more to it than that.
 */
export function conversationModalDiscussionHeading(where) {
  const whole = String(where || '').trim();

  if (!whole) {
    return { title: 'Discussion', about: '' };
  }
  // The last path segment and what follows it (":138", " · the agent's conclusion"): a path's directories go under it.
  const at = whole.search(/\s/);
  const head = at < 0 ? whole : whole.slice(0, at);
  const tail = at < 0 ? '' : whole.slice(at);
  const slash = head.lastIndexOf('/');
  const short = slash < 0 || slash === head.length - 1 ? whole : `${ head.slice(slash + 1) }${ tail }`;

  return { title: `Discussing: ${ short }`, about: short === whole ? '' : whole };
}

/**
 * Which of the panes in a header's view has its switch shown there: the pane of `session` when the header is one
 * conversation's of several (a tab strip, a review's panel), else the newest pane to claim it.
 */
export function conversationHeadShown(claims, session = '') {
  const list = Array.isArray(claims) ? claims : [];

  if (session) {
    return [...list].reverse().find((c) => c && typeof c.session === 'function' && c.session() === session) || null;
  }

  return list[list.length - 1] || null;
}
