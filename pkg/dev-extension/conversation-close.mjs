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
 * A workspace's conversations split by whether they were closed: `open` in their order, `closed` newest-closed first.
 *
 * @param {object[]} conversations the workspace's own, as the strip lists them
 * @param {Record<string, string>} marks the person's `closedConversations`
 * @param {{ preview?: boolean }} [o]
 */
export function closedOf(conversations, marks, { preview = false } = {}) {
  const list = Array.isArray(conversations) ? conversations : [];
  const kept = marks && typeof marks === 'object' ? marks : {};
  const isClosed = (c) => preview || Object.prototype.hasOwnProperty.call(kept, c?.id);
  const when = (c) => Date.parse(kept[c?.id] || '') || 0;

  return {
    open:   list.filter((c) => !isClosed(c)),
    closed: list.filter(isClosed).sort((a, b) => when(b) - when(a)),
  };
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
