/** A chat's frames as its page has them, one page's in order: a state with no turns leaves the ones it has (chat-conversation.ts). */
export function pageTurns() {
  let turns;

  return (frame) => {
    if (frame.kind === 'adapter_state' && !frame.state.waking) {
      turns = frame.state.turns || turns;
      frame.state.turns = turns;
    }

    return frame;
  };
}
