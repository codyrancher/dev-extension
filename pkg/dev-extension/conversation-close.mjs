// A workspace conversation's Stop and Close, and the conversations closed from their tab (the fresh-install test of
// 2026-12-01, W6).
//
// Close used to end a conversation outright, with no question: its tab went, and the workspace then said no
// conversation had ever been started there. Now:
//   - "Stop the agent" rests it (POST /conversations/{id}/rest, as an idle one is rested): the agent stops, the tab
//     stays, everything said in it is kept, and Open or a message starts it again where it was;
//   - "Close" rests it as well and takes its tab away, asking first while its agent is running; the person's
//     preferences keep it as closed (`closedConversations`, id to when), and the workspace lists it as
//     "1 closed conversation · Open" until it is opened again.
//
// Plain JavaScript, for WorkspaceRail.vue and tests/conversation-close.test.mjs.

/** `?closed-preview=1`: every conversation of the workspace drawn as closed, for a capture; nothing is written. */
export function closedPreviewOf(search) {
  return new URLSearchParams(String(search || '')).get('closed-preview') === '1';
}

/**
 * When a conversation started, in ms, or 0 when nothing says: its `born` (the generation `sessions.sh new` stamped
 * when its id was handed out), else its `bornAt` (when dev-api first saw that generation), as an ISO time or ms. A
 * document row (dev-api's `/conversations`) is read first, for a list that carries no times of its own (the rail's).
 */
export function conversationStart(conversation, row = null) {
  for (const value of [row?.born, row?.bornAt, conversation?.born, conversation?.bornAt]) {
    const ms = typeof value === 'number' ? value : Date.parse(value || '');

    if (ms > 0) {
      return ms;
    }
  }

  return 0;
}

/**
 * A workspace's conversations split by whether they were closed: `open` in their order, `closed` newest-closed first.
 *
 * A mark from before the conversation started is not its own. An id is handed out again once `end` frees it, so a
 * conversation made under an ended one's id would otherwise inherit that one's Close, and start hidden. One whose
 * start nothing says keeps its mark.
 *
 * @param {object[]} conversations the workspace's own, as the strip lists them
 * @param {Record<string, string>} marks the person's `closedConversations`
 * @param {{ preview?: boolean, rows?: Record<string, object> | null }} [o] `rows`: the conversations document, by id
 */
export function closedOf(conversations, marks, { preview = false, rows = null } = {}) {
  const list = Array.isArray(conversations) ? conversations : [];
  const kept = marks && typeof marks === 'object' ? marks : {};
  const when = (c) => Date.parse(kept[c?.id] || '') || 0;
  const marked = (c) => {
    if (!Object.prototype.hasOwnProperty.call(kept, c?.id)) {
      return false;
    }
    // No start (0) is never later than a mark, so it keeps it; nor is a mark with no time read as older.
    return !(when(c) && when(c) < conversationStart(c, rows?.[c.id]));
  };
  const isClosed = (c) => preview || marked(c);

  return {
    open:   list.filter((c) => !isClosed(c)),
    closed: list.filter(isClosed).sort((a, b) => when(b) - when(a)),
  };
}

/**
 * A conversation just made (+ New, a fork) under an id the person once closed: its mark dropped, so the preferences no
 * longer hold an ended conversation's Close against it. `{ marks, ops }` (the marks without it, and the preferences'
 * write), or null when it has none.
 */
export function unmarkMade(marks, id) {
  if (!id || !marks || typeof marks !== 'object' || !Object.prototype.hasOwnProperty.call(marks, id)) {
    return null;
  }
  const rest = { ...marks };

  delete rest[id];

  return { marks: rest, ops: [{ op: 'delete', path: `closedConversations.${ id }` }] };
}

/** "1 closed conversation", "3 closed conversations". */
export function closedLine(n) {
  const count = Math.max(0, Math.trunc(Number(n)) || 0);

  return `${ count } closed conversation${ count === 1 ? '' : 's' }`;
}

/**
 * The question Close asks, or null when nothing would stop: an agent that is not running loses nothing by its tab
 * closing. `agent` is its state (working, input, idle, finished), `alive` whether its agent is running.
 */
export function closeQuestion(conversation, { alive = false, agent = '' } = {}) {
  if (!alive) {
    return null;
  }
  const title = String(conversation?.title || '').trim() || 'this conversation';

  return {
    title:        `Close ${ title }?`,
    message:      agent === 'working'
      ? 'Its agent is working and stops where it is. Everything said in it is kept, and you can open it again from the closed conversations.'
      : 'Its agent stops and the tab closes. Everything said in it is kept, and you can open it again from the closed conversations.',
    confirmLabel: 'Close conversation',
  };
}

/** The question "Stop the agent" asks while the agent is in the middle of a turn, or null when it is not. */
export function stopQuestion(conversation, { agent = '' } = {}) {
  if (agent !== 'working') {
    return null;
  }

  return {
    title:        'Stop the agent?',
    message:      'It is working and stops where it is. The conversation is kept: open it or send a message to start it again.',
    confirmLabel: 'Stop the agent',
  };
}
