// How a turn that is over reads, the same in both chats, the drawer's (ChatPane) and the one in a workspace's page
// (InlineChat's ChatTurn): its line when the agent's CLI ended it by itself, and the calls it left without a result
// (designs/machines/reviews/c13-tool-row-ended-designer.md).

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

/** A call's word once its turn ended without its result, and the group line's part for each such call. */
export const CALL_ENDED = {
  stopped:     { word: 'Stopped', part: 'stopped' },
  interrupted: { word: 'Interrupted', part: 'interrupted' },
  completed:   { word: 'No result', part: 'without a result' },
};

/**
 * A call its turn left without a result, once that turn has ended (`end`: a message's `ended`): nothing will finish it,
 * and drawn as running it would spin for ever. Every such call in a turn takes the turn's cause. Null while the turn can
 * still finish it, for a call with a result (an error is one), and for one the person decided, whose word is theirs.
 *
 * @param {unknown} result
 * @param {{ word?: string } | null | undefined} decided
 * @param {'stopped' | 'interrupted' | 'completed' | '' | undefined} end
 * @returns {{ word: string, part: string } | null}
 */
export function callEnded(result, decided, end) {
  return end && result === undefined && !decided?.word ? CALL_ENDED[end] : null;
}

/**
 * Continue pressed: a message, sent as any message is, so never dropped. A chat still connecting or reconnecting holds it
 * until it can go ("1 message will send once connected."), and one still working queues it behind its turn. What the
 * person had typed goes with it, ahead of it, as a hook's message goes after a draft (chat-conversation.ts, hookContext).
 *
 * @param {{ draft: { value: string }, send(): unknown }} conversation
 */
export function continueAfterInterrupted(conversation) {
  const typed = conversation.draft.value.trimEnd();

  conversation.draft.value = typed ? `${ typed }\n${ CONTINUE_WORDS }` : CONTINUE_WORDS;
  conversation.send();
}
