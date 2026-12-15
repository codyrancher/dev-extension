/**
 * A Discuss button that says whether its item has a discussion and what that discussion's agent is doing, and the
 * conversation each item's discussion already is.
 *
 * The person, 2026-12-05: "We don't need a separate row for reopening discussions. We should just use the discuss
 * button to toggle the conversation open. The button itself should indicate the status of the conversation and if one
 * exists." Under a finding or a thread, an open discussion drew a row of its own ("Discussion  <file>  Open  ×") that
 * reopened it; the item's own Discuss now does: it starts one when there is none, opens the one there is, and hides it
 * when it is open, and its face carries what the row's reader had to open it to see.
 *
 * Pure, for node tests. The states are read from the conversations document's row (`state`, `event`, `question`,
 * `changedAt`) and the person's read marks, through conversation-unread.mjs, as the rail's and the pull request's
 * markers are: "needs you" only when the agent asked (`input` or a question; never an idle prompt), "new reply" only for
 * an answer the person has not read.
 */
import { conversationUnread } from './conversation-unread.mjs';

/**
 * Each state's face, as the button draws it: `label` its words, `say` what it is in full (its name for a screen reader
 * and its hover text, which carries the label's words), `icon` an RcIcon name, `status` UiButton's soft status color.
 */
export const DISCUSS_FACES = {
  none: {
    label: 'Discuss', say: 'Discuss this with an agent', icon: '', status: ''
  },
  exists: {
    label: 'Discussion', say: 'Discussion with an agent', icon: 'comment', status: ''
  },
  working: {
    label: 'Working', say: 'Discussion: the agent is working', icon: '', status: 'working'
  },
  attention: {
    label: 'Needs you', say: 'Discussion: the agent needs you', icon: 'warning', status: 'attention'
  },
  failed: {
    label: 'Failed', say: 'Discussion: the agent failed with an error', icon: 'error', status: 'error'
  },
  unread: {
    label: 'New reply', say: 'Discussion: a new reply you have not read', icon: 'comment', status: ''
  },
};

/**
 * What one Discuss button shows: `{ state, label, say, title, icon, status, pulse, expanded }`.
 *
 * `session` is the item's conversation ('' for none yet), `open` whether its discussion is on screen, `row` that
 * conversation's row of the conversations document, `discussions` and `since` the person's read marks. An unread reply
 * pulses until the discussion is opened; nothing else does.
 */
export function discussButton({
  session = '', open = false, row = null, discussions = {}, since = 0, now = Date.now()
} = {}) {
  let state = 'none';

  if (session) {
    // Only that conversation's own row: a stale one from another conversation says nothing about this one.
    const own = row && String(row.id || '') === String(session) ? row : null;
    const unread = own ? conversationUnread(own, discussions, since, now) : '';

    if (unread === 'question') {
      state = 'attention';
    } else if (own?.state === 'working') {
      state = 'working';
    } else if (own?.event === 'StopFailure') {
      state = 'failed';
    } else if (unread === 'results') {
      state = 'unread';
    } else {
      state = 'exists';
    }
  }
  const face = DISCUSS_FACES[state];
  const title = state === 'none' ? face.say : `${ face.say }. ${ open ? 'Press to hide it: the conversation keeps running.' : 'Press to open it.' }`;

  return {
    state, label: face.label, say: face.say, title, icon: face.icon, status: face.status, pulse: state === 'unread' && !open, expanded: !!open,
  };
}

/**
 * The conversation each item's discussion already is, by the key its discussion is kept under, from the discussions
 * found by their titles (pr-view.mjs `discussionsFound`): so a press opens that one again rather than starting a
 * second. A finding's id is dev-api's, and dev-api hands a deleted finding's id to the next one filed, so a finding's is
 * taken only from a conversation born after the finding was made (`rows` by id, with `bornAt`; `local` the findings,
 * with `created_at` or `at`). A thread's and a reply's ids are GitHub's, never reused.
 */
export function discussionSessionsKnown(found = [], rows = {}, local = []) {
  const out = {};
  const made = new Map((Array.isArray(local) ? local : []).map((c) => [String(c?.id), Date.parse(c?.created_at || c?.at || '') || 0]));

  for (const d of Array.isArray(found) ? found : []) {
    if (!d?.key || !d.conversation || out[d.key]) {
      continue;
    }
    if (d.kind === 'comment') {
      const row = rows instanceof Map ? rows.get(String(d.conversation)) : rows?.[d.conversation];
      const born = Date.parse(row?.bornAt || '') || 0;
      const at = made.get(String(d.key)) || 0;

      if (!born || !at || born < at) {
        continue;
      }
    }
    out[d.key] = String(d.conversation);
  }

  return out;
}

/**
 * What a press on an item's Discuss does: 'close' an open discussion, 'show' one that is there but not on screen (put
 * back folded after a reload, or its dialog closed on a phone), or 'open' it (starting one only when there is none).
 */
export function discussPress({ discussing = false, shown = false } = {}) {
  if (discussing && shown) {
    return 'close';
  }

  return discussing ? 'show' : 'open';
}
