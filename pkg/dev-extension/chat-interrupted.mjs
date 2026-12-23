// A turn the agent's CLI ended by itself, said the same way in both chats: the drawer's (ChatPane) and the one in a
// workspace's page (InlineChat's ChatTurn).

/** What Continue sends. */
export const CONTINUE_WORDS = 'Continue where you left off.';

/**
 * The line under a turn that ended without the person's Stop (the adapters' `interrupted`; a Stop is `cancelled` and
 * says nothing): after what it said, if it said anything, so a reply cut off partway does not read as finished. Null for
 * every other turn, and for the latest while the conversation is still working on it. Continue is offered on the latest
 * turn, which then has nothing running, unless the socket is reconnecting.
 *
 * @param {{ role?: string, interrupted?: boolean, text?: string }} turn
 * @param {{ latest?: boolean, working?: boolean, reconnecting?: boolean }} [at]
 * @returns {{ words: string, canContinue: boolean } | null}
 */
export function interruptedLine(turn, { latest = false, working = false, reconnecting = false } = {}) {
  if (turn.role !== 'assistant' || !turn.interrupted || (working && latest)) {
    return null;
  }

  return {
    words:       turn.text ? 'Stopped before it finished.' : 'Interrupted before replying.',
    canContinue: latest && !reconnecting,
  };
}

/**
 * Continue pressed: the conversation is asked to carry on, unless it already is or cannot hear it yet.
 *
 * @param {{ working: { value: boolean }, reconnecting: { value: boolean }, draft: { value: string }, send(): unknown }} conversation
 */
export function continueAfterInterrupted(conversation) {
  if (conversation.working.value || conversation.reconnecting.value) {
    return;
  }
  conversation.draft.value = CONTINUE_WORDS;
  conversation.send();
}
